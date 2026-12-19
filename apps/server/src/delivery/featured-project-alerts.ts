/**
 * Featured Project Pick Alerts (`featured-project-alerts.ts`, <320 lines).
 * Background-worker only: when an S/A project newly enters (or is newly marked) `featured`,
 * enqueue ONE `featured_pick` delivery event for users who explicitly opted in via
 * `alert_prefs.featured_project_alert` (default OFF) and have an enabled Web Browser / Feishu / TG channel.
 * - Never requires the user to track the project (narrow opt-in exception to the tracking gate).
 * - Each project is announced at most once globally (`featured_pick_log`).
 * - Global daily cap (default 3 per UTC+8 day); overflow stays deferred to later ticks/days.
 * - Bounded scans only: watermark + indexed `featured_at` query + LIMIT per tick (no full-table loads).
 */

import type { DatabaseSync } from 'node:sqlite';
import { cleanInspectorSignalSummary } from '../domain/copy-hygiene.js';
import { normalizeCanonicalChain } from '../domain/chain-ecosystem-ssot.js';
import { parseAlertPrefs } from './channels-repo.js';
import type { FeishuCardField } from './feishu-webhook.js';
import { enqueueDeliveryEvent } from './outbox.js';

export const FEATURED_PICK_DAILY_CAP = 3;
export const FEATURED_PICK_MAX_SCAN_PER_TICK = 30;
const FEATURED_PICK_INITIAL_LOOKBACK_MS = 15 * 60_000;
const BJ_OFFSET_MS = 8 * 3_600_000;
const FALLBACK_RECENCY_MS = 7 * 86_400_000;

export interface FeaturedPickTickOptions {
  nowMs?: number;
  maxPerDay?: number;
  maxScan?: number;
  initialLookbackMs?: number;
}

export interface FeaturedPickTickResult {
  audience_users: number;
  candidates: number;
  announced: number;
  enqueued: number;
  skipped_dup: number;
  skipped_cap: number;
  watermark_iso: string;
}

interface FeaturedCandidateRow {
  h: string;
  display_name: string;
  chain_slug: string;
  chain_label: string;
  grade: string;
  one_liner_zh: string;
  one_liner_en: string;
  why_worth_zh: string;
  why_worth_en: string;
  website_url: string;
  ts: string;
}

export function ensureFeaturedPickTables(appDb: DatabaseSync): void {
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS featured_pick_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      watermark_iso TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS featured_pick_log (
      project_handle TEXT PRIMARY KEY,
      announced_at TEXT NOT NULL,
      announced_day TEXT NOT NULL,
      grade TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'announced'
    );
    CREATE INDEX IF NOT EXISTS idx_featured_pick_log_day
      ON featured_pick_log(announced_day, status);
  `);
}

function normalizeHandle(raw: unknown): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

function beijingDayKey(nowMs: number): string {
  return new Date(nowMs + BJ_OFFSET_MS).toISOString().slice(0, 10);
}

/** Enabled Web Browser / Feishu / TG channels whose owner explicitly enabled `featured_project_alert` (default false). */
export function listFeaturedPickAudienceUsers(appDb: DatabaseSync): string[] {
  try {
    const rows = appDb.prepare(`
      SELECT DISTINCT user_id FROM user_delivery_channels
      WHERE enabled = 1
        AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
        AND json_valid(alert_prefs_json) = 1
        AND json_extract(alert_prefs_json, '$.featured_project_alert') = 1
    `).all() as Array<{ user_id?: string }>;
    return rows.map((r) => String(r.user_id || '')).filter(Boolean);
  } catch {
    try {
      const rows = appDb.prepare(`
        SELECT user_id, alert_prefs_json FROM user_delivery_channels
        WHERE enabled = 1 AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
      `).all() as Array<{ user_id?: string; alert_prefs_json?: string }>;
      const users = new Set<string>();
      for (const row of rows) {
        if (!row.user_id) continue;
        if (parseAlertPrefs(row.alert_prefs_json).featured_project_alert === true) users.add(String(row.user_id));
      }
      return Array.from(users);
    } catch {
      return [];
    }
  }
}

function readWatermark(appDb: DatabaseSync): string | null {
  try {
    const row = appDb.prepare(`SELECT watermark_iso FROM featured_pick_state WHERE id = 1`).get() as { watermark_iso?: string } | undefined;
    const iso = String(row?.watermark_iso || '').trim();
    return iso || null;
  } catch {
    return null;
  }
}

function writeWatermark(appDb: DatabaseSync, watermarkIso: string, nowIso: string): void {
  appDb.prepare(`
    INSERT INTO featured_pick_state (id, watermark_iso, updated_at) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET watermark_iso = excluded.watermark_iso, updated_at = excluded.updated_at
  `).run(watermarkIso, nowIso);
}

function collectFeaturedCandidates(
  intelDb: DatabaseSync,
  watermarkIso: string,
  nowMs: number,
  maxScan: number,
): FeaturedCandidateRow[] {
  const byHandle = new Map<string, FeaturedCandidateRow>();
  const selectCols = `
    LOWER(handle) AS h,
    COALESCE(display_name, '') AS display_name,
    COALESCE(chain_slug, '') AS chain_slug,
    COALESCE(chain_label, '') AS chain_label,
    UPPER(COALESCE(grade, '')) AS grade,
    COALESCE(one_liner_zh, '') AS one_liner_zh,
    COALESCE(one_liner_en, '') AS one_liner_en,
    COALESCE(why_worth_zh, '') AS why_worth_zh,
    COALESCE(why_worth_en, '') AS why_worth_en,
    COALESCE(website_url, '') AS website_url
  `;
  // Primary path: indexed `featured_at >= watermark` scan (newly promoted / marked featured).
  try {
    const rows = intelDb.prepare(`
      SELECT ${selectCols}, COALESCE(featured_at, '') AS ts
      FROM projects
      WHERE featured_at >= ? AND featured_at != ''
        AND pool_tier = 'featured'
        AND UPPER(COALESCE(grade, '')) IN ('S', 'A')
      ORDER BY featured_at ASC
      LIMIT ?
    `).all(watermarkIso, maxScan) as unknown as FeaturedCandidateRow[];
    for (const row of rows) {
      const h = normalizeHandle(row.h);
      if (h) byHandle.set(h, { ...row, h });
    }
  } catch {
    return [];
  }
  // Safety net: freshly created/discovered projects inserted directly as `featured` without `featured_at`.
  try {
    const recentCutoffIso = new Date(nowMs - FALLBACK_RECENCY_MS).toISOString();
    const rows = intelDb.prepare(`
      SELECT ${selectCols}, COALESCE(updated_at, '') AS ts
      FROM projects
      WHERE pool_tier = 'featured'
        AND UPPER(COALESCE(grade, '')) IN ('S', 'A')
        AND COALESCE(featured_at, '') = ''
        AND updated_at >= ?
        AND (COALESCE(surfaced_at, '') >= ? OR COALESCE(first_seen_at, '') >= ? OR COALESCE(created_at, '') >= ?)
      ORDER BY updated_at ASC
      LIMIT ?
    `).all(watermarkIso, recentCutoffIso, recentCutoffIso, recentCutoffIso, maxScan) as unknown as FeaturedCandidateRow[];
    const stamp = intelDb.prepare(`UPDATE projects SET featured_at = ? WHERE LOWER(handle) = ? AND COALESCE(featured_at, '') = ''`);
    for (const row of rows) {
      const h = normalizeHandle(row.h);
      const ts = String(row.ts || '');
      if (!h || !ts || byHandle.has(h)) continue;
      byHandle.set(h, { ...row, h, ts });
      try { stamp.run(ts, h); } catch { /* ignore minimal schema */ }
    }
  } catch {
    /* fallback only available when projects has featured_at / surfaced_at */
  }
  return Array.from(byHandle.values())
    .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : (a.grade === 'S' ? -1 : 1)))
    .slice(0, maxScan);
}

function buildFeaturedPickCopy(row: FeaturedCandidateRow) {
  const handle = row.h;
  const name = String(row.display_name || '').trim() || `@${handle}`;
  let chain = String(row.chain_label || '').trim();
  try { chain = normalizeCanonicalChain(row.chain_slug, row.chain_label)?.name || chain; } catch { /* keep raw */ }
  const grade = row.grade === 'S' ? 'S' : 'A';
  const tag = [chain, `${grade}级`].filter(Boolean).join(' · ');
  const oneZh = cleanInspectorSignalSummary(row.one_liner_zh || row.why_worth_zh || '').slice(0, 140);
  const oneEn = cleanInspectorSignalSummary(row.one_liner_en || row.why_worth_en || '').slice(0, 160);
  const titleZh = `✨ 项目精选 · ${name}${tag ? `（${tag}）` : ''}`;
  const titleEn = `✨ Featured Pick · ${name} (${grade}${chain ? ` · ${chain}` : ''})`;
  const summaryZh = oneZh
    ? `新入选精选的 ${grade} 级项目：${oneZh}`
    : `新入选精选的 ${grade} 级项目，进入项目档案查看参与方式。`;
  const summaryEn = oneEn
    ? `Newly featured Grade ${grade} project: ${oneEn}`
    : `Newly featured Grade ${grade} project — open the dossier to explore.`;
  const extraFields: FeishuCardField[] = [
    { label: '精选评级', value: `${grade}级` },
    ...(chain ? [{ label: '所属链', value: chain }] : []),
  ];
  return {
    titleZh,
    titleEn,
    summaryZh,
    summaryEn,
    extraFields,
    actionUrl: String(row.website_url || '').trim() || `https://x.com/${handle}`,
  };
}

export function runFeaturedProjectAlertsTick(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: FeaturedPickTickOptions = {},
): FeaturedPickTickResult {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dailyCap = Math.max(1, Math.min(10, Math.floor(opts.maxPerDay ?? FEATURED_PICK_DAILY_CAP)));
  const maxScan = Math.max(1, Math.min(60, Math.floor(opts.maxScan ?? FEATURED_PICK_MAX_SCAN_PER_TICK)));
  const lookbackMs = Math.max(0, opts.initialLookbackMs ?? FEATURED_PICK_INITIAL_LOOKBACK_MS);

  ensureFeaturedPickTables(appDb);
  const audience = listFeaturedPickAudienceUsers(appDb);
  const storedWatermark = readWatermark(appDb);
  const watermarkIso = storedWatermark || new Date(nowMs - lookbackMs).toISOString();
  if (!storedWatermark) writeWatermark(appDb, watermarkIso, nowIso);

  const result: FeaturedPickTickResult = {
    audience_users: audience.length,
    candidates: 0,
    announced: 0,
    enqueued: 0,
    skipped_dup: 0,
    skipped_cap: 0,
    watermark_iso: watermarkIso,
  };

  // No opted-in audience: advance watermark cheaply and never scan project rows.
  if (audience.length === 0) {
    writeWatermark(appDb, nowIso, nowIso);
    result.watermark_iso = nowIso;
    return result;
  }

  const candidates = collectFeaturedCandidates(intelDb, watermarkIso, nowMs, maxScan);
  result.candidates = candidates.length;
  if (candidates.length === 0) {
    writeWatermark(appDb, nowIso, nowIso);
    result.watermark_iso = nowIso;
    return result;
  }

  const logged = new Set<string>();
  const ph = candidates.map(() => '?').join(',');
  const logRows = appDb
    .prepare(`SELECT project_handle FROM featured_pick_log WHERE project_handle IN (${ph})`)
    .all(...candidates.map((c) => c.h)) as Array<{ project_handle?: string }>;
  for (const row of logRows) {
    const h = normalizeHandle(row.project_handle);
    if (h) logged.add(h);
  }

  const dayKey = beijingDayKey(nowMs);
  const todayRow = appDb
    .prepare(`SELECT COUNT(*) AS c FROM featured_pick_log WHERE status = 'announced' AND announced_day = ?`)
    .get(dayKey) as { c?: number } | undefined;
  let remaining = Math.max(0, dailyCap - Number(todayRow?.c || 0));
  const logStmt = appDb.prepare(`
    INSERT OR IGNORE INTO featured_pick_log (project_handle, announced_at, announced_day, grade, status)
    VALUES (?, ?, ?, ?, ?)
  `);

  let deferred = false;
  let lastProcessedTs = '';
  let processedAny = false;

  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i]!;
    if (logged.has(cand.h)) {
      result.skipped_dup += 1;
      lastProcessedTs = cand.ts;
      processedAny = true;
      continue;
    }
    if (remaining <= 0) {
      result.skipped_cap += candidates.length - i;
      deferred = true;
      break;
    }
    const copy = buildFeaturedPickCopy(cand);
    const enq = enqueueDeliveryEvent(appDb, {
      dedupKey: `featured_pick:${cand.h}`,
      eventType: 'featured_pick',
      projectHandle: cand.h,
      titleZh: copy.titleZh,
      titleEn: copy.titleEn,
      summaryZh: copy.summaryZh,
      summaryEn: copy.summaryEn,
      actionUrl: copy.actionUrl,
      extraFields: copy.extraFields,
      priority: 60,
      projectGrade: cand.grade,
      intelDb,
      targetUserIds: audience,
      nowMs,
    });
    if (enq.enqueued > 0) {
      logStmt.run(cand.h, nowIso, dayKey, cand.grade, 'announced');
      logged.add(cand.h);
      result.announced += 1;
      result.enqueued += enq.enqueued;
      remaining -= 1;
      lastProcessedTs = cand.ts;
      processedAny = true;
    } else if (enq.reason === 'global_30m_project_cooldown' || enq.reason === 'hard_burst_1m_lock' || enq.reason === 'daily_push_cap_reached') {
      // Retry after the blocking window expires; keep watermark before this candidate.
      deferred = true;
      break;
    } else {
      logStmt.run(cand.h, nowIso, dayKey, cand.grade, 'skipped');
      logged.add(cand.h);
      lastProcessedTs = cand.ts;
      processedAny = true;
    }
  }

  const nextWatermark = deferred ? (processedAny ? lastProcessedTs : watermarkIso) : nowIso;
  writeWatermark(appDb, nextWatermark, nowIso);
  result.watermark_iso = nextWatermark;
  return result;
}
