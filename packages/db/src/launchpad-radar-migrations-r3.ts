/**
 * Idempotent R3 Migration (`system_kv: v21_lme_rescore_and_zh_r3`) for Launchpad Radar (`intel.db`).
 * 1) Backfills English-truncated `summary_zh` into `raw_text` and rewrites `summary_zh` into clean Chinese.
 * 2) Purges historical third-party single-project/partner promo false positives (e.g. `Orbio Compute`,
 *    `launching on <Platform>`) and dismisses linked `signal_pool` rows.
 * 3) Recovers `launchpad_watch_states` stuck in `degraded` due to historical `FXTWITTER_UNAVAILABLE`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { getLaunchpadById, LAUNCHPAD_WATCHLIST } from '@reson/core';

export const LME_RESCORE_AND_ZH_R3_KV_KEY = 'v21_lme_rescore_and_zh_r3';
export const LME_AVATAR_AND_ZH_R4_KV_KEY = 'v21_lme_avatar_and_zh_r4';
const R3_WINDOW_MS = 14 * 86_400_000;

const PLATFORM_MODE_CUE_RE =
  /\b(?:new\s+mode|launch\s+mode|tax\s+mode|vault\s*mode|bonding\s+curve|protocol\s+v\d|fee\s+share|creator\s+fee|template|upgrade|tvm|cloudflaremode|poollaunch|tapeout|mayhem|bonkers|openfour|agent\s*id|fair\s*mint|staking|myield|rwa)\b|新模式|新玩法|新机制|大版本|发币模板|税收模式/i;

const THIRD_PARTY_PROMO_RE =
  /(?:\b(?:introducing|meet|welcome|featuring|spotlight(?:ing)?|presenting)\s+(?:@?[A-Z][A-Za-z0-9._-]*(?:\s+[A-Z][A-Za-z0-9._-]*){0,3})[\s,:—–-]{1,6}(?:is\s+)?launching\s+on\b)|(?:\borbio\s+compute\b)|(?:\b(?:partner\s+spotlight|project\s+spotlight|featured\s+project|ecosystem\s+partner|welcome\s+to\s+our\s+ecosystem|congratulations\s+to\s+@|shoutout\s+to\s+@)\b)/i;

const LAUNCHING_ON_RE = /\blaunching\s+(?:exclusively\s+|first\s+|soon\s+|now\s+)?on\s+@?[A-Za-z0-9._-]+/i;

const SUMMARY_CUES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:bonding\s+curve|launch\s+curve)\b|联合曲线|内盘/i, '联合曲线发币机制'],
  [/\b(?:tax\s+mode|tax\s+token|fee\s+share|creator\s+fee)\b|税收|分成/i, '自定义税收与创作者分成'],
  [/\b(?:rwa|tokenized\s+stock)\b|实物资产|股票代币/i, 'RWA 资产代币化发射'],
  [/\b(?:agent\s*id|ai\s+agent|agentic)\b|智能体/i, 'AI Agent 专属发币能力'],
  [/\b(?:dynamic\s+liquidity|liquidity|uniswap|pancake|raydium|dex|amm)\b|流动性|毕业迁移/i, '动态流动性与 DEX 交易升级'],
  [/\b(?:fair\s*mint|fair\s*launch|genesis\s+launch)\b|公平发射|打新/i, '公平发射与打新玩法'],
  [/\b(?:vault|staking|yield|myield)\b|金库|质押/i, '金库与质押收益机制'],
  [/\b(?:cloudflare|tvm|sdk|api|template)\b|模板|基础设施/i, '底层模板与协议基础设施升级'],
  [/\b(?:v[2-9](?:\.\d)?|upgrade|protocol\s+v\d)\b|大版本|升级/i, '核心协议大版本升级'],
];

const FX_UNAVAILABLE_ERR_RE = /FXTWITTER_UNAVAILABLE/i;

export interface LaunchpadR3CleanupResult {
  alreadyRan: boolean;
  rewrittenZhEvents: number;
  cleanedPromoEvents: number;
  dismissedSignals: number;
  recoveredFxDegradedStates: number;
}

function isHistoricalThirdPartyPromo(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (THIRD_PARTY_PROMO_RE.test(clean)) return true;
  if (LAUNCHING_ON_RE.test(clean) && !PLATFORM_MODE_CUE_RE.test(clean)) return true;
  return false;
}

function needsZhSummaryRewrite(summaryZh: string): boolean {
  const s = String(summaryZh || '').trim();
  if (!s) return true;
  if (/https?:\/\//i.test(s)) return true;
  const zhCount = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
  const latinWords = s.match(/[A-Za-z]{3,}/g) || [];
  if (zhCount < 6 && latinWords.length >= 3) return true;
  if (/\b[A-Za-z]{3,}(?:\s+[A-Za-z]{2,}){5,}\b/.test(s)) return true;
  return false;
}

function buildCleanZhSummary(
  launchpadId: string,
  modeName: string,
  eventStage: string,
  sourceText: string,
): string {
  const lpName = getLaunchpadById(launchpadId)?.name || launchpadId;
  const stageLabel = eventStage === 'teaser' ? '预告即将推出' : '已正式上线';
  const cues: string[] = [];
  for (const [re, label] of SUMMARY_CUES) {
    if (re.test(sourceText) && !cues.includes(label)) {
      cues.push(label);
      if (cues.length >= 2) break;
    }
  }
  const cleanMode = String(modeName || '').trim() || `${lpName} 新模式`;
  if (cues.length > 0) {
    return `${lpName}${stageLabel}新模式「${cleanMode}」，主打${cues.join('与')}，建议关注官方规则与首批龙头标的。`;
  }
  return `${lpName}${stageLabel}新模式「${cleanMode}」，建议关注官方机制说明与首批上线标的。`;
}

export function runLaunchpadRescoreAndZhR3(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): LaunchpadR3CleanupResult {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const marker = intelDb
    .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
    .get(LME_RESCORE_AND_ZH_R3_KV_KEY) as { value?: string } | undefined;
  if (marker?.value) {
    return {
      alreadyRan: true,
      rewrittenZhEvents: 0,
      cleanedPromoEvents: 0,
      dismissedSignals: 0,
      recoveredFxDegradedStates: 0,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - R3_WINDOW_MS).toISOString();
  const rows = intelDb
    .prepare(`
      SELECT id, launchpad_id, event_stage, mode_name, summary_zh, raw_text, signal_pool_id
      FROM launchpad_mode_events
      WHERE COALESCE(NULLIF(published_at, ''), detected_at) >= ?
    `)
    .all(cutoffIso) as Array<{
      id: string;
      launchpad_id: string;
      event_stage: string;
      mode_name: string;
      summary_zh: string;
      raw_text: string;
      signal_pool_id: string;
    }>;

  const delEventStmt = intelDb.prepare(`DELETE FROM launchpad_mode_events WHERE id = ?`);
  const updateEventStmt = intelDb.prepare(
    `UPDATE launchpad_mode_events SET raw_text = ?, summary_zh = ? WHERE id = ?`,
  );

  let rewrittenZhEvents = 0;
  let cleanedPromoEvents = 0;
  let dismissedSignals = 0;
  const promoSignalIds: string[] = [];
  const rewrittenSignalUpdates: Array<{ id: string; summaryZh: string }> = [];

  for (const row of rows) {
    const combined = `${row.mode_name || ''} ${row.raw_text || ''} ${row.summary_zh || ''}`;
    if (isHistoricalThirdPartyPromo(combined)) {
      delEventStmt.run(row.id);
      cleanedPromoEvents += 1;
      const sigId = String(row.signal_pool_id || '').trim();
      if (sigId) promoSignalIds.push(sigId);
      continue;
    }

    if (!String(row.raw_text || '').trim() && needsZhSummaryRewrite(row.summary_zh)) {
      const originalRaw = String(row.summary_zh || '').trim();
      const nextZh = buildCleanZhSummary(row.launchpad_id, row.mode_name, row.event_stage, originalRaw);
      updateEventStmt.run(originalRaw, nextZh, row.id);
      rewrittenZhEvents += 1;
      const sigId = String(row.signal_pool_id || '').trim();
      if (sigId) rewrittenSignalUpdates.push({ id: sigId, summaryZh: nextZh });
    }
  }

  if (promoSignalIds.length > 0) {
    try {
      const dismissStmt = intelDb.prepare(`
        UPDATE signal_pool
        SET pool_status = 'dismissed',
            push_reason = 'v21_lme_rescore_and_zh_r3',
            updated_at = ?
        WHERE id = ? AND pool_status != 'dismissed'
      `);
      for (const sigId of promoSignalIds) {
        dismissedSignals += Number(dismissStmt.run(nowIso, sigId).changes || 0);
      }
    } catch { /* signal_pool absent in minimal standalone DBs */ }
  }

  if (rewrittenSignalUpdates.length > 0) {
    try {
      const syncZhStmt = intelDb.prepare(
        `UPDATE signal_pool SET summary_zh = ?, updated_at = ? WHERE id = ?`,
      );
      for (const item of rewrittenSignalUpdates) {
        syncZhStmt.run(item.summaryZh, nowIso, item.id);
      }
    } catch { /* signal_pool absent in minimal standalone DBs */ }
  }

  // Recover launchpad_watch_states stuck in degraded due to historical FXTWITTER_UNAVAILABLE cascade
  const degradedStates = intelDb
    .prepare(`SELECT launchpad_id, last_error FROM launchpad_watch_states WHERE health_status = 'degraded'`)
    .all() as Array<{ launchpad_id: string; last_error: string }>;
  const resetStateStmt = intelDb.prepare(`
    UPDATE launchpad_watch_states
    SET health_status = 'ok', last_error = '', updated_at = ?
    WHERE launchpad_id = ?
  `);

  let recoveredFxDegradedStates = 0;
  for (const st of degradedStates) {
    if (FX_UNAVAILABLE_ERR_RE.test(st.last_error || '')) {
      resetStateStmt.run(nowIso, st.launchpad_id);
      recoveredFxDegradedStates += 1;
    }
  }

  intelDb
    .prepare(`
      INSERT INTO system_kv (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    .run(
      LME_RESCORE_AND_ZH_R3_KV_KEY,
      JSON.stringify({
        rewrittenZhEvents,
        cleanedPromoEvents,
        dismissedSignals,
        recoveredFxDegradedStates,
        cutoffIso,
      }),
      nowIso,
    );

  return {
    alreadyRan: false,
    rewrittenZhEvents,
    cleanedPromoEvents,
    dismissedSignals,
    recoveredFxDegradedStates,
  };
}

export interface LaunchpadR4MigrationResult {
  alreadyRan: boolean;
  backfilledAvatars: number;
  rewrittenZhEvents: number;
  syncedSignals: number;
}

const INTRODUCING_CUE_RE = /\bintroducing\s+/i;

function needsRelaxedZhRewrite(summaryZh: string): boolean {
  const s = String(summaryZh || '').trim();
  if (!s) return true;
  if (INTRODUCING_CUE_RE.test(s)) return true;
  const nonWs = s.replace(/\s+/g, '');
  if (!nonWs) return true;
  const latinChars = (nonWs.match(/[A-Za-z]/g) || []).length;
  const latinRatio = latinChars / nonWs.length;
  if (latinRatio >= 0.45 && !s.includes('建议关注官方')) return true;
  return false;
}

/**
 * Idempotent R4 Migration (`system_kv: v21_lme_avatar_and_zh_r4`) for Launchpad Radar (`intel.db`):
 * 1) Backfills `launchpad_watch_states.avatar_url` from `projects.avatar_url` matched by
 *    case-insensitive `x_handle` (inserting idle rows when missing, never overwriting valid avatars).
 * 2) Rewrites mixed-English near-14d `launchpad_mode_events.summary_zh` (containing `Introducing `
 *    or >=45% Latin characters) into clean Chinese while preserving the original text in `raw_text`
 *    when empty, and syncs linked `signal_pool.summary_zh`.
 */
export function runLaunchpadAvatarAndZhR4(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): LaunchpadR4MigrationResult {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const marker = intelDb
    .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
    .get(LME_AVATAR_AND_ZH_R4_KV_KEY) as { value?: string } | undefined;
  if (marker?.value) {
    return { alreadyRan: true, backfilledAvatars: 0, rewrittenZhEvents: 0, syncedSignals: 0 };
  }

  const nowIso = new Date(nowMs).toISOString();
  const cols = intelDb.prepare(`PRAGMA table_info(launchpad_watch_states)`).all() as Array<{ name?: string }>;
  if (!cols.some((c) => String(c.name || '').toLowerCase() === 'avatar_url')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN avatar_url TEXT NOT NULL DEFAULT '';`);
  }

  let backfilledAvatars = 0;
  try {
    const findProjectAvatarStmt = intelDb.prepare(`
      SELECT avatar_url FROM projects
      WHERE LOWER(handle) = LOWER(?) AND COALESCE(TRIM(avatar_url), '') != ''
      LIMIT 1
    `);
    const getWatchStateStmt = intelDb.prepare(
      `SELECT launchpad_id, avatar_url FROM launchpad_watch_states WHERE launchpad_id = ? LIMIT 1`,
    );
    const insertWatchStateStmt = intelDb.prepare(`
      INSERT INTO launchpad_watch_states (
        launchpad_id, last_x_polled_at, last_tweet_id, last_tweet_at,
        last_probe_polled_at, probe_snapshots_json, health_status, last_error, avatar_url, updated_at
      ) VALUES (?, '', '', '', '', '{}', 'idle', '', ?, ?)
    `);
    const updateWatchAvatarStmt = intelDb.prepare(`
      UPDATE launchpad_watch_states
      SET avatar_url = ?, updated_at = ?
      WHERE launchpad_id = ? AND COALESCE(TRIM(avatar_url), '') = ''
    `);

    for (const lp of LAUNCHPAD_WATCHLIST) {
      const handle = String(lp.x_handle || '').trim().replace(/^@+/, '');
      if (!handle) continue;
      const proj = findProjectAvatarStmt.get(handle) as { avatar_url?: string } | undefined;
      const avatarUrl = String(proj?.avatar_url || '').trim();
      if (!avatarUrl) continue;

      const existing = getWatchStateStmt.get(lp.id) as { launchpad_id?: string; avatar_url?: string } | undefined;
      if (!existing) {
        insertWatchStateStmt.run(lp.id, avatarUrl, nowIso);
        backfilledAvatars += 1;
      } else if (!String(existing.avatar_url || '').trim()) {
        const res = updateWatchAvatarStmt.run(avatarUrl, nowIso, lp.id);
        backfilledAvatars += Number(res.changes || 0);
      }
    }
  } catch {
    /* projects table absent in minimal standalone DBs */
  }

  const cutoffIso = new Date(nowMs - R3_WINDOW_MS).toISOString();
  const rows = intelDb
    .prepare(`
      SELECT id, launchpad_id, event_stage, mode_name, summary_zh, raw_text, signal_pool_id
      FROM launchpad_mode_events
      WHERE COALESCE(NULLIF(published_at, ''), detected_at) >= ?
    `)
    .all(cutoffIso) as Array<{
      id: string;
      launchpad_id: string;
      event_stage: string;
      mode_name: string;
      summary_zh: string;
      raw_text: string;
      signal_pool_id: string;
    }>;

  const updateEventStmt = intelDb.prepare(
    `UPDATE launchpad_mode_events SET raw_text = ?, summary_zh = ? WHERE id = ?`,
  );
  let rewrittenZhEvents = 0;
  const rewrittenSignals: Array<{ id: string; summaryZh: string }> = [];

  for (const row of rows) {
    if (!needsRelaxedZhRewrite(row.summary_zh)) continue;
    const originalSummary = String(row.summary_zh || '').trim();
    const existingRaw = String(row.raw_text || '').trim();
    const nextRaw = existingRaw || originalSummary;
    const nextZh = buildCleanZhSummary(row.launchpad_id, row.mode_name, row.event_stage, nextRaw);
    updateEventStmt.run(nextRaw, nextZh, row.id);
    rewrittenZhEvents += 1;
    const sigId = String(row.signal_pool_id || '').trim();
    if (sigId) rewrittenSignals.push({ id: sigId, summaryZh: nextZh });
  }

  let syncedSignals = 0;
  if (rewrittenSignals.length > 0) {
    try {
      const syncSigStmt = intelDb.prepare(
        `UPDATE signal_pool SET summary_zh = ?, updated_at = ? WHERE id = ?`,
      );
      for (const item of rewrittenSignals) {
        syncedSignals += Number(syncSigStmt.run(item.summaryZh, nowIso, item.id).changes || 0);
      }
    } catch {
      /* signal_pool absent in minimal standalone DBs */
    }
  }

  intelDb
    .prepare(`
      INSERT INTO system_kv (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    .run(
      LME_AVATAR_AND_ZH_R4_KV_KEY,
      JSON.stringify({ backfilledAvatars, rewrittenZhEvents, syncedSignals, cutoffIso }),
      nowIso,
    );

  return { alreadyRan: false, backfilledAvatars, rewrittenZhEvents, syncedSignals };
}
