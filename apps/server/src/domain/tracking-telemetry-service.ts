/**
 * Tracking Quantitative Telemetry, Growth & Profile-Change Ledger, and Relative-Date Upcoming Inference (`<= 280L`).
 * Pure read-only aggregation over `follower_snapshots`, `project_bio_diffs`, `profile_changes`, `endorsement_edges`, and `signal_pool`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { chunkArray, DEFAULT_HANDLE_BATCH_SIZE } from './event-loop-yield.js';
import { loadProjectBioDiffs } from './wave21-discover-extras.js';
import { isTrueSilenceZombie } from './project-vitality-policy.js';
import type { ProjectRow } from './project-types.js';
import { resolveLatestValidIso } from './v3-timing-ssot.js';

export type TrackingHeatStatus = 'heating' | 'steady' | 'cooling';

export interface GrowthLedgerEntryDto {
  id: string;
  kind: 'profile_change' | 'follower_milestone';
  field_name?: string;
  label_zh: string;
  label_en: string;
  detail_zh: string;
  detail_en: string;
  old_value?: string;
  new_value?: string;
  followers_from?: number;
  followers_to?: number;
  is_strong: boolean;
  occurred_at: string;
}

export interface UpcomingInferredItemDto {
  id: string;
  title_zh: string;
  title_en: string;
  date_label_zh: string;
  date_label_en: string;
  target_at: string | null;
  is_inferred: boolean;
  source_url: string;
  occurred_at: string;
}

export interface ProjectTrackingTelemetryDto {
  followers_now: number;
  followers_24h_delta: number;
  followers_24h_pct: number;
  followers_7d_delta: number;
  followers_7d_pct: number;
  sparkline_7d: number[];
  smart_total: number;
  smart_delta_24h: number;
  smart_delta_7d: number;
  heat_status: TrackingHeatStatus;
  heat_label_zh: string;
  heat_label_en: string;
  heat_reason_zh: string;
  heat_reason_en: string;
  last_checked_at: string | null;
  growth_ledger: GrowthLedgerEntryDto[];
  upcoming_inferred: UpcomingInferredItemDto[];
}

interface SnapRow { followers: number; captured_at: string; }

function fmtCompactNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-US');
}

function buildDailySparkline(snaps: SnapRow[], fallbackFirst: number, fallbackNow: number): number[] {
  const byDay = new Map<string, number>();
  for (const s of snaps) {
    const day = String(s.captured_at || '').slice(0, 10);
    if (day) byDay.set(day, Number(s.followers || 0));
  }
  const vals = Array.from(byDay.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v).slice(-7);
  if (vals.length >= 2) return vals;
  if (fallbackFirst > 0 && fallbackNow > 0 && fallbackFirst !== fallbackNow) return [fallbackFirst, fallbackNow];
  if (fallbackNow > 0) return [fallbackNow];
  return [];
}

function sampleFollowerMilestones(snaps: SnapRow[], firstFol: number, firstAt: string): GrowthLedgerEntryDto[] {
  const points: Array<{ at: string; fol: number }> = [];
  if (firstFol > 0 && firstAt) points.push({ at: firstAt, fol: firstFol });
  for (const s of snaps) {
    const fol = Number(s.followers || 0);
    if (fol <= 0 || !s.captured_at) continue;
    points.push({ at: s.captured_at, fol });
  }
  points.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  if (points.length < 2) return [];

  const out: GrowthLedgerEntryDto[] = [];
  let prev = points[0]!;
  for (let i = 1; i < points.length; i += 1) {
    const cur = points[i]!;
    const isLast = i === points.length - 1;
    const diff = cur.fol - prev.fol;
    const pct = prev.fol > 0 ? (diff / prev.fol) * 100 : 0;
    const significant =
      Math.abs(pct) >= 12 ||
      (Math.abs(diff) >= 500 && Math.abs(pct) >= 5) ||
      (isLast && Math.abs(pct) >= 3 && Math.abs(diff) >= 20);
    if (!significant) continue;
    const pctStr = prev.fol > 0 ? `${diff >= 0 ? '+' : ''}${Math.round(pct)}%` : '';
    out.push({
      id: `fm-${i}-${cur.at}`,
      kind: 'follower_milestone',
      label_zh: diff >= 0 ? '粉丝增长' : '粉丝回落',
      label_en: diff >= 0 ? 'Followers' : 'Followers Drop',
      detail_zh: `${fmtCompactNum(prev.fol)} → ${fmtCompactNum(cur.fol)}${pctStr ? ` (${pctStr})` : ''}`,
      detail_en: `${fmtCompactNum(prev.fol)} → ${fmtCompactNum(cur.fol)}${pctStr ? ` (${pctStr})` : ''}`,
      followers_from: prev.fol,
      followers_to: cur.fol,
      is_strong: pct >= 50 || diff >= 500,
      occurred_at: cur.at,
    });
    prev = cur;
  }
  return out.slice(-8);
}

function resolveFieldLabel(field: string): { zh: string; en: string; strong: boolean } {
  const f = String(field || '').toLowerCase();
  if (f.includes('pinned')) return { zh: '置顶推文变动', en: 'Pinned Tweet', strong: true };
  if (f.includes('website') || f.includes('url') || f.includes('domain')) return { zh: '官网链接变动', en: 'Website Change', strong: true };
  if (f.includes('cashtag') || f.includes('token') || f.includes('ticker')) return { zh: '代币标识变动', en: 'Ticker Change', strong: true };
  if (f.includes('name') || f.includes('handle')) return { zh: '名称/账号变更', en: 'Name Change', strong: true };
  return { zh: '官推简介变动', en: 'Bio Update', strong: true };
}

function inferRelativeUpcomingFromSignals(intelDb: DatabaseSync, handle: string, nowMs: number): UpcomingInferredItemDto[] {
  const cutoffIso = new Date(nowMs - 14 * 24 * 3600_000).toISOString();
  let rows: Array<{ id: string; title_zh: string; title_en: string; summary_zh: string; raw_text: string; source_url: string; event_occurred_at: string }> = [];
  try {
    rows = intelDb.prepare(`
      SELECT id, title_zh, title_en, summary_zh, raw_text, source_url, COALESCE(event_occurred_at, created_at) AS event_occurred_at
      FROM signal_pool
      WHERE LOWER(project_handle) = LOWER(?) AND COALESCE(event_occurred_at, created_at) >= ?
        AND certainty != 'noise'
      ORDER BY COALESCE(event_occurred_at, created_at) DESC LIMIT 12
    `).all(handle, cutoffIso) as typeof rows;
  } catch { return []; }

  const out: UpcomingInferredItemDto[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const text = `${r.title_zh || ''} ${r.summary_zh || ''} ${r.raw_text || ''}`;
    const baseMs = Date.parse(r.event_occurred_at || '') || nowMs;
    let deltaDays: number | null = null;
    const zhDays = text.match(/(\d{1,2})\s*天(?:后|内|倒计时)/);
    const enDays = text.match(/\bin\s+(\d{1,2})\s+days?\b/i);
    if (zhDays?.[1]) deltaDays = Number(zhDays[1]);
    else if (enDays?.[1]) deltaDays = Number(enDays[1]);
    else if (/明天|\btomorrow\b/i.test(text)) deltaDays = 1;
    else if (/后天/.test(text)) deltaDays = 2;
    else if (/一周后|下周|\bnext\s+week\b|\bin\s+(?:a|1)\s+week\b/i.test(text)) deltaDays = 7;
    else if (/两周后|\bin\s+2\s+weeks?\b/i.test(text)) deltaDays = 14;
    else if (/月底|本月底|\bend\s+of\s+(?:the\s+)?month\b/i.test(text)) {
      const d = new Date(baseMs);
      const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getTime();
      deltaDays = Math.max(1, Math.round((endOfMonth - baseMs) / (24 * 3600_000)));
    }
    if (deltaDays === null || deltaDays < 0 || deltaDays > 45) continue;
    const targetMs = baseMs + deltaDays * 24 * 3600_000;
    if (targetMs <= nowMs) continue;
    const td = new Date(targetMs);
    const mm = String(td.getMonth() + 1).padStart(2, '0');
    const dd = String(td.getDate()).padStart(2, '0');
    const cleanTitle = String(r.title_zh || r.summary_zh || '').replace(/\s+/g, ' ').trim().slice(0, 68);
    if (!cleanTitle) continue;
    const fp = `${mm}-${dd}:${cleanTitle.slice(0, 18)}`;
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push({
      id: `inf-${r.id}`,
      title_zh: cleanTitle,
      title_en: String(r.title_en || cleanTitle).slice(0, 68),
      date_label_zh: `约 ${mm}-${dd} (推算)`,
      date_label_en: `~${mm}/${dd} (est.)`,
      target_at: td.toISOString(),
      is_inferred: true,
      source_url: String(r.source_url || ''),
      occurred_at: String(r.event_occurred_at || ''),
    });
    if (out.length >= 4) break;
  }
  return out;
}

export function evaluateHeatStatus(
  fol24hDelta: number, fol24hPct: number, fol7dPct: number, smart24h: number, smart7d: number,
  opts: { isZombie?: boolean; followersNow?: number } = {},
): { status: TrackingHeatStatus; label_zh: string; label_en: string; reason_zh: string; reason_en: string } {
  if (opts.isZombie) {
    return {
      status: 'cooling', label_zh: '降温', label_en: 'Cooling',
      reason_zh: '项目长期未更新，当前处于降温沉寂状态',
      reason_en: 'Project inactive recently (cooling)',
    };
  }
  const triggersZh: string[] = [];
  const triggersEn: string[] = [];
  if (smart24h >= 1) { triggersZh.push(`24h 新增 ${smart24h} 位聪明钱`); triggersEn.push(`+${smart24h} smart (24h)`); }
  else if (smart7d >= 4) { triggersZh.push(`近 7 天新增 ${smart7d} 位聪明钱`); triggersEn.push(`+${smart7d} smart (7d)`); }
  if (fol24hPct >= 6 && fol24hDelta >= 30) { triggersZh.push(`24h 粉丝涨 +${fol24hPct.toFixed(1)}%`); triggersEn.push(`+${fol24hPct.toFixed(1)}% followers (24h)`); }
  else if (fol7dPct >= 25 && (opts.followersNow ?? 0) >= 200) { triggersZh.push(`7d 粉丝涨 +${fol7dPct.toFixed(1)}%`); triggersEn.push(`+${fol7dPct.toFixed(1)}% followers (7d)`); }

  if (triggersZh.length > 0) {
    return {
      status: 'heating', label_zh: '升温中', label_en: 'Heating',
      reason_zh: `触发升温规则：${triggersZh.join(' · ')}`,
      reason_en: `Triggered: ${triggersEn.join(' · ')}`,
    };
  }
  if (fol24hDelta <= -10 || (fol7dPct <= -3 && smart7d === 0)) {
    return {
      status: 'cooling', label_zh: '降温', label_en: 'Cooling',
      reason_zh: '近期粉丝小幅回落，且无新增聪明钱介入',
      reason_en: 'Followers dipping with no new smart-money inflows',
    };
  }
  return {
    status: 'steady', label_zh: '平稳', label_en: 'Steady',
    reason_zh: '未触发升温规则（粉丝涨跌幅与聪明钱关注平稳）',
    reason_en: 'No surge trigger (followers & smart inflows steady)',
  };
}

export function buildProjectTrackingTelemetry(
  intelDb: DatabaseSync, row: ProjectRow, nowMs = Date.now(),
): ProjectTrackingTelemetryDto {
  const handle = String(row.handle || '').toLowerCase();
  const folNow = Number(row.current_followers ?? row.first_seen_followers ?? 0);
  const folFirst = Number(row.first_seen_followers ?? folNow);
  const fol24hDelta = Number(row.followers_24h_delta || 0);
  const fol24hPct = Number(row.followers_24h_pct || 0);

  let snaps: SnapRow[] = [];
  try {
    snaps = intelDb.prepare(`
      SELECT followers, captured_at FROM follower_snapshots
      WHERE LOWER(project_handle) = ? ORDER BY captured_at ASC LIMIT 240
    `).all(handle) as unknown as SnapRow[];
  } catch { /* minimal test schema */ }

  const cutoff7dMs = nowMs - 7 * 24 * 3600_000;
  const snap7d = snaps.find((s) => (Date.parse(s.captured_at) || 0) >= cutoff7dMs) ?? snaps[0];
  const base7dFol = snap7d ? Number(snap7d.followers || 0) : folFirst;
  const fol7dDelta = base7dFol > 0 && folNow > 0 ? folNow - base7dFol : fol24hDelta;
  const fol7dPct = base7dFol > 0 ? Math.round((fol7dDelta / base7dFol) * 1000) / 10 : fol24hPct;
  const lastSnapAt = snaps.length > 0 ? snaps[snaps.length - 1]!.captured_at : null;
  const lastCheckedAt = resolveLatestValidIso(nowMs, row.last_x_polled_at, row.last_manual_refresh_at, lastSnapAt);

  let smartTotal = 0; let smart24h = Number(row.smart_delta_24h || 0); let smart7d = smart24h;
  try {
    const c24 = new Date(nowMs - 24 * 3600_000).toISOString();
    const c7 = new Date(cutoff7dMs).toISOString();
    const er = intelDb.prepare(`
      SELECT COUNT(DISTINCT LOWER(entity_handle)) AS total,
             COUNT(DISTINCT CASE WHEN first_seen_at >= ? THEN LOWER(entity_handle) END) AS d24,
             COUNT(DISTINCT CASE WHEN first_seen_at >= ? THEN LOWER(entity_handle) END) AS d7
      FROM endorsement_edges WHERE LOWER(target_handle) = ?
    `).get(c24, c7, handle) as { total?: number; d24?: number; d7?: number } | undefined;
    smartTotal = Number(er?.total || 0);
    smart24h = Math.max(smart24h, Number(er?.d24 || 0));
    smart7d = Math.max(smart24h, Number(er?.d7 || 0));
  } catch { /* ignore */ }

  const isZombie = isTrueSilenceZombie(row);
  const heat = evaluateHeatStatus(fol24hDelta, fol24hPct, fol7dPct, smart24h, smart7d, { isZombie, followersNow: folNow });
  const bioDiffs = loadProjectBioDiffs(intelDb, row.handle, 12);
  const diffEntries: GrowthLedgerEntryDto[] = bioDiffs.map((d) => {
    const meta = resolveFieldLabel(d.field_name);
    return {
      id: `bd-${d.id}`, kind: 'profile_change', field_name: d.field_name,
      label_zh: meta.zh, label_en: meta.en,
      detail_zh: d.summary_zh || `${d.old_value || '(空)'} → ${d.new_value || '(空)'}`,
      detail_en: d.summary_en || d.summary_zh || `${d.old_value || '(empty)'} → ${d.new_value || '(empty)'}`,
      old_value: d.old_value || '', new_value: d.new_value || '',
      is_strong: meta.strong, occurred_at: d.detected_at,
    };
  });
  const folMilestones = sampleFollowerMilestones(snaps, folFirst, row.first_seen_at || row.created_at);
  const growthLedger = [...diffEntries, ...folMilestones]
    .sort((a, b) => (Date.parse(b.occurred_at) || 0) - (Date.parse(a.occurred_at) || 0))
    .slice(0, 18);

  return {
    followers_now: folNow, followers_24h_delta: fol24hDelta, followers_24h_pct: fol24hPct,
    followers_7d_delta: fol7dDelta, followers_7d_pct: fol7dPct,
    sparkline_7d: buildDailySparkline(snaps, folFirst, folNow),
    smart_total: smartTotal, smart_delta_24h: smart24h, smart_delta_7d: smart7d,
    heat_status: heat.status, heat_label_zh: heat.label_zh, heat_label_en: heat.label_en,
    heat_reason_zh: heat.reason_zh, heat_reason_en: heat.reason_en,
    last_checked_at: lastCheckedAt, growth_ledger: growthLedger,
    upcoming_inferred: inferRelativeUpcomingFromSignals(intelDb, row.handle, nowMs),
  };
}

export function queryTrackedProjectsByHandles(
  intelDb: DatabaseSync,
  handles: ReadonlyArray<string>,
  orderSql: string,
): ProjectRow[] {
  const unique = Array.from(new Set(handles.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean)));
  if (unique.length === 0) return [];
  const out: ProjectRow[] = [];
  for (const batch of chunkArray(unique, DEFAULT_HANDLE_BATCH_SIZE)) {
    const ph = batch.map(() => '?').join(',');
    const rows = intelDb
      .prepare(`SELECT * FROM projects WHERE LOWER(handle) IN (${ph}) AND pool_tier != 'dropped' ${orderSql}`)
      .all(...batch) as unknown as ProjectRow[];
    out.push(...rows);
  }
  return out;
}

export function enrichTrackingItemsWithSparklines<T extends Record<string, unknown>>(
  intelDb: DatabaseSync, items: T[], nowMs = Date.now(),
): T[] {
  const handles = Array.from(new Set(items.map((it) => String(it.handle || it.project_handle || '').toLowerCase()).filter(Boolean)));
  if (handles.length === 0) return items;
  const cutoff10dIso = new Date(nowMs - 10 * 24 * 3600_000).toISOString();
  const cutoff7dIso = new Date(nowMs - 7 * 24 * 3600_000).toISOString();

  const snapsByHandle = new Map<string, SnapRow[]>();
  const smart7dMap = new Map<string, number>();
  const pollAtByHandle = new Map<string, string | null>();
  for (const batch of chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE)) {
    const placeholders = batch.map(() => '?').join(',');
    try {
      const pRows = intelDb.prepare(`SELECT LOWER(handle) AS h, last_x_polled_at, last_manual_refresh_at FROM projects WHERE LOWER(handle) IN (${placeholders})`).all(...batch) as Array<{ h: string; last_x_polled_at?: string; last_manual_refresh_at?: string }>;
      for (const p of pRows) pollAtByHandle.set(p.h, resolveLatestValidIso(nowMs, p.last_x_polled_at, p.last_manual_refresh_at));
    } catch { /* ignore minimal schema without last_x_polled_at */ }
    try {
      const rows = intelDb.prepare(`
        SELECT LOWER(project_handle) AS h, followers, captured_at
        FROM follower_snapshots
        WHERE LOWER(project_handle) IN (${placeholders}) AND captured_at >= ?
        ORDER BY captured_at ASC
      `).all(...batch, cutoff10dIso) as Array<{ h: string; followers: number; captured_at: string }>;
      for (const r of rows) {
        const list = snapsByHandle.get(r.h) ?? [];
        list.push({ followers: Number(r.followers || 0), captured_at: r.captured_at });
        snapsByHandle.set(r.h, list);
      }
    } catch { /* ignore */ }

    try {
      const eRows = intelDb.prepare(`
        SELECT LOWER(target_handle) AS h, COUNT(DISTINCT LOWER(entity_handle)) AS d7
        FROM endorsement_edges WHERE LOWER(target_handle) IN (${placeholders}) AND first_seen_at >= ?
        GROUP BY LOWER(target_handle)
      `).all(...batch, cutoff7dIso) as Array<{ h: string; d7: number }>;
      for (const r of eRows) smart7dMap.set(r.h, Number(r.d7 || 0));
    } catch { /* ignore */ }
  }

  return items.map((it) => {
    const h = String(it.handle || it.project_handle || '').toLowerCase();
    const snaps = snapsByHandle.get(h) ?? [];
    const folNow = Number(it.followers ?? it.followers_count ?? 0);
    const folFirst = Number(it.first_seen_followers ?? folNow);
    const spark = buildDailySparkline(snaps, folFirst, folNow);
    const d24 = Number(it.followers_24h_delta || 0);
    const pct24 = Number(it.followers_24h_pct || 0);
    const s24 = Number(it.smart_delta_24h || 0);
    const s7 = Math.max(s24, smart7dMap.get(h) ?? 0);
    const base7d = snaps[0]?.followers ?? folFirst;
    const pct7d = base7d > 0 && folNow > 0 ? Math.round(((folNow - base7d) / base7d) * 1000) / 10 : pct24;
    const isZombie = typeof it.zombie_warning === 'boolean'
      ? it.zombie_warning
      : isTrueSilenceZombie({
          pool_tier: it.pool_tier as string | undefined, grade: it.grade as string | undefined,
          health_status: it.health_status as string | undefined, zombie_flagged_at: it.zombie_flagged_at as string | undefined,
          pool_reason_zh: (it.pool_reason_zh ?? it.pool_reason) as string | undefined, pool_reason_en: it.pool_reason_en as string | undefined,
          token_status: it.token_status as string | undefined, sybil_status: it.sybil_status as string | undefined,
          bought_account_score: it.bought_account_score as number | undefined,
        });
    const heat = evaluateHeatStatus(d24, pct24, pct7d, s24, s7, { isZombie, followersNow: folNow });
    return {
      ...it,
      follower_sparkline: spark,
      smart_delta_7d: s7,
      heat_status: heat.status,
      heat_label_zh: heat.label_zh,
      heat_label_en: heat.label_en,
      last_checked_at: resolveLatestValidIso(nowMs, pollAtByHandle.get(h), snaps.length > 0 ? snaps[snaps.length - 1]!.captured_at : null, typeof it.latest_activity_at === 'string' ? it.latest_activity_at : null),
    };
  });
}
