/**
 * V2.2 Material Update SSOT (`project-material-update.ts`, <= 260L).
 * Strictly enforces the 4 allowed material-update triggers for Inbox Zero auto-resurface:
 *   1. New / updated active milestone or participation window (`project_milestones`)
 *   2. Stage / grade / funding jump (`project_state_transitions` or persisted funding/grade upgrade)
 *   3. Core infra launch from empty -> non-empty (`website_url` / `docs_url` in `project_bio_diffs` or live update)
 *   4. Smart-money burst (`>= 3` distinct active non-watery core smart accounts within 24h)
 *
 * Routine tweets, minor bio tweaks, `projects.updated_at` polling, or +1~2 follows NEVER trigger resurface.
 * Historical timestamps are strictly preserved from real event rows (never synthesized as `now`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { formatMaterialUpdateReasonZh, isDisabledSmartAccountHandle, isDowngradeMaterialReason, isDowngradeVerdictTransition, isInternalSystemReason, isInternalSystemTransition } from '@reson/core';
import { chunkArray, DEFAULT_HANDLE_BATCH_SIZE, yieldToEventLoop } from './event-loop-yield.js';
import { withDbReadCache } from './read-cache.js';
import { loadActiveForegroundHandles } from './v3-list-context.js';

const CLOCK_SKEW_MS = 300_000;
const DAY_MS = 86_400_000;
const GRADE_ORDER: Record<string, number> = { S: 4, A: 3, B: 2, PENDING: 1, C: 0, REJECT: -1 };

export type MaterialUpdateKind = 'milestone_window' | 'stage_grade_funding' | 'infra_launch' | 'smart_surge';

export interface MaterialUpdateCandidate {
  atMs: number;
  atIso: string;
  reasonZh: string;
}

export interface ProjectMaterialUpdateSnapshot {
  last_material_update_at: string | null;
  material_update_reason_zh: string | null;
  lastMaterialUpdateMs: number;
}

export interface BatchMaterialUpdateContext {
  milestoneMap: Map<string, MaterialUpdateCandidate>;
  transitionMap: Map<string, MaterialUpdateCandidate>;
  infraLaunchMap: Map<string, MaterialUpdateCandidate>;
  smartSurgeMap: Map<string, MaterialUpdateCandidate>;
}

function parseBoundedMs(iso: string | null | undefined, capMs: number): number {
  const raw = String(iso || '').trim();
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 && ms <= capMs ? ms : 0;
}

function clipReason(raw: string | null | undefined, fallback: string): string {
  return formatMaterialUpdateReasonZh(raw, 40, fallback);
}

function pickNewer(
  a: MaterialUpdateCandidate | null,
  b: MaterialUpdateCandidate | null,
): MaterialUpdateCandidate | null {
  if (!a) return b;
  if (!b) return a;
  return b.atMs > a.atMs ? b : a;
}

function formatMilestoneReasonZh(stageNameZh?: string | null, stageKey?: string | null): string {
  const name = String(stageNameZh || '').trim();
  const key = String(stageKey || '').trim().toLowerCase();
  if (/whitelist|白单|白名单/i.test(`${name} ${key}`)) return '新增白名单/测试网窗口';
  if (/testnet|测试网|内测|beta/i.test(`${name} ${key}`)) return '新增测试网/内测参与窗口';
  if (/mint|铸造/i.test(`${name} ${key}`)) return '新增 Mint 参与窗口';
  if (/tge|launch|mainnet|主网|开盘/i.test(`${name} ${key}`)) return '新增主网/TGE 关键窗口';
  return name ? clipReason(`新增参与窗口：${name}`, '新增参与窗口') : '新增白名单/测试网窗口';
}

function formatTransitionReasonZh(transitionType: string, reasonZh?: string | null): string {
  const raw = String(reasonZh || '').trim();
  if (raw) return clipReason(raw, '阶段跃升/关键动态');
  if (transitionType === 'milestone_reschedule') return '更新参与窗口时间节点';
  if (transitionType === 'pool_promotion') return '晋级高优精选池';
  if (transitionType === 'verdict_change') return '评级跃升/研判更新';
  if (transitionType === 'stage_unlock') return '阶段跃升/功能解锁';
  return '阶段跃升/重新唤醒';
}

export function recordProjectMaterialUpdate(
  intelDb: DatabaseSync,
  handleRaw: string,
  input: { kind?: MaterialUpdateKind; reasonZh: string; occurredAtIso: string },
): boolean {
  const handle = String(handleRaw || '').trim().replace(/^@+/, '').toLowerCase();
  const atIso = String(input.occurredAtIso || '').trim();
  if (!handle || !atIso || !Number.isFinite(Date.parse(atIso))) return false;
  if (isInternalSystemReason(input.reasonZh) || isDowngradeMaterialReason(input.reasonZh)) return false;
  const reasonZh = clipReason(input.reasonZh, '重要动态更新');
  try {
    const res = intelDb
      .prepare(
        `UPDATE projects
         SET last_material_update_at = ?, material_update_reason_zh = ?
         WHERE LOWER(handle) = ? AND COALESCE(last_material_update_at, '') < ?`,
      )
      .run(atIso, reasonZh, handle, atIso);
    return Number(res.changes || 0) > 0;
  } catch {
    return false;
  }
}

export function detectAndRecordProjectRowMaterialUpdate(
  intelDb: DatabaseSync,
  handle: string,
  before: {
    grade?: string | null;
    stage?: string | null;
    funding_amount_usd?: number | null;
    funding_label_zh?: string | null;
    website_url?: string | null;
    docs_url?: string | null;
  },
  after: {
    grade?: string | null;
    stage?: string | null;
    funding_amount_usd?: number | null;
    funding_label_zh?: string | null;
    website_url?: string | null;
    docs_url?: string | null;
  },
  occurredAtIso: string,
): { recorded: boolean; reasonZh: string | null } {
  const reasons: string[] = [];
  const prevGrade = GRADE_ORDER[String(before.grade || '').toUpperCase()] ?? -1;
  const nextGrade = GRADE_ORDER[String(after.grade || '').toUpperCase()] ?? -1;
  if (nextGrade > prevGrade && nextGrade >= 3) {
    reasons.push(`评级跃升至 ${String(after.grade).toUpperCase()} 级`);
  }
  const prevFund = Number(before.funding_amount_usd || 0);
  const nextFund = Number(after.funding_amount_usd || 0);
  const prevFundLbl = String(before.funding_label_zh || '').trim();
  const nextFundLbl = String(after.funding_label_zh || '').trim();
  if ((nextFund > prevFund && nextFund > 0) || (!prevFundLbl && Boolean(nextFundLbl))) {
    reasons.push('阶段跃升/新增融资');
  }
  const hadSite = Boolean(String(before.website_url || '').trim());
  const hasSite = Boolean(String(after.website_url || '').trim());
  const hadDocs = Boolean(String(before.docs_url || '').trim());
  const hasDocs = Boolean(String(after.docs_url || '').trim());
  if (!hadSite && hasSite && !hadDocs && hasDocs) reasons.push('官网与文档刚上线');
  else if (!hadSite && hasSite) reasons.push('官网刚上线');
  else if (!hadDocs && hasDocs) reasons.push('文档刚上线');

  if (reasons.length === 0) return { recorded: false, reasonZh: null };
  const reasonZh = clipReason(reasons[0], '阶段跃升/新增动态');
  const recorded = recordProjectMaterialUpdate(intelDb, handle, { reasonZh, occurredAtIso });
  return { recorded, reasonZh };
}

export function loadBatchProjectMaterialUpdateContext(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): BatchMaterialUpdateContext {
  if (targetHandles) return loadBatchProjectMaterialUpdateContextUncached(intelDb, nowMs, targetHandles);
  return withDbReadCache(intelDb, 'inbox_material_ctx_v22', 45_000, nowMs, () =>
    loadBatchProjectMaterialUpdateContextUncached(intelDb, nowMs),
  );
}

function processMaterialHandleBatch(
  intelDb: DatabaseSync,
  batch: string[],
  capMs: number,
  capIso: string,
  ctx: BatchMaterialUpdateContext,
): void {
  if (batch.length === 0) return;
  const ph = batch.map(() => '?').join(',');
  try {
    const msRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, stage_key, stage_name_zh,
                COALESCE(NULLIF(updated_at, ''), created_at) AS event_at
         FROM project_milestones
         WHERE LOWER(project_handle) IN (${ph})
           AND LOWER(COALESCE(status, '')) != 'ended'
           AND COALESCE(NULLIF(updated_at, ''), created_at) != ''
           AND COALESCE(NULLIF(updated_at, ''), created_at) <= ?`,
      )
      .all(...batch, capIso) as Array<{ h?: string; stage_key?: string; stage_name_zh?: string; event_at?: string }>;
    for (const r of msRows) {
      if (!r.h) continue;
      const ms = parseBoundedMs(r.event_at, capMs);
      if (ms <= 0) continue;
      const cand: MaterialUpdateCandidate = {
        atMs: ms, atIso: new Date(ms).toISOString(), reasonZh: formatMilestoneReasonZh(r.stage_name_zh, r.stage_key),
      };
      ctx.milestoneMap.set(r.h, pickNewer(ctx.milestoneMap.get(r.h) ?? null, cand)!);
    }
  } catch { /* minimal test schema */ }

  try {
    const trRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, transition_type, from_value, to_value, reason_zh, actor, created_at
         FROM project_state_transitions
         WHERE LOWER(project_handle) IN (${ph})
           AND transition_type IN ('rewake_triggered', 'pool_promotion', 'stage_unlock', 'milestone_reschedule', 'verdict_change')
           AND created_at <= ?
         ORDER BY created_at DESC`,
      )
      .all(...batch, capIso) as Array<{ h?: string; transition_type?: string; from_value?: string; to_value?: string; reason_zh?: string; actor?: string; created_at?: string }>;
    for (const r of trRows) {
      if (!r.h || ctx.transitionMap.has(r.h)) continue;
      if (isInternalSystemTransition(r.actor, r.reason_zh)) continue;
      if (isDowngradeVerdictTransition({ transitionType: r.transition_type, fromValue: r.from_value, toValue: r.to_value, reasonZh: r.reason_zh })) continue;
      const ms = parseBoundedMs(r.created_at, capMs);
      if (ms <= 0) continue;
      ctx.transitionMap.set(r.h, {
        atMs: ms, atIso: new Date(ms).toISOString(), reasonZh: formatTransitionReasonZh(String(r.transition_type || ''), r.reason_zh),
      });
    }
  } catch { /* minimal test schema */ }

  try {
    const infraRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, LOWER(field_name) AS field_name, detected_at
         FROM project_bio_diffs
         WHERE LOWER(project_handle) IN (${ph})
           AND LOWER(field_name) IN ('website_url', 'docs_url', 'website', 'docs', 'both')
           AND TRIM(COALESCE(old_value, '')) = ''
           AND TRIM(COALESCE(new_value, '')) != ''
           AND detected_at <= ?
         ORDER BY detected_at DESC`,
      )
      .all(...batch, capIso) as Array<{ h?: string; field_name?: string; detected_at?: string }>;
    for (const r of infraRows) {
      if (!r.h) continue;
      const ms = parseBoundedMs(r.detected_at, capMs);
      if (ms <= 0) continue;
      const prev = ctx.infraLaunchMap.get(r.h);
      const isDocs = r.field_name === 'docs_url' || r.field_name === 'docs';
      if (!prev) {
        ctx.infraLaunchMap.set(r.h, { atMs: ms, atIso: new Date(ms).toISOString(), reasonZh: isDocs ? '文档刚上线' : '官网刚上线' });
      } else if (Math.abs(prev.atMs - ms) <= 3600_000 && prev.reasonZh !== (isDocs ? '文档刚上线' : '官网刚上线')) {
        prev.reasonZh = '官网与文档刚上线';
      }
    }
  } catch { /* minimal test schema */ }
}

function loadSmartSurge24hMap(
  intelDb: DatabaseSync,
  cutoff24hIso: string,
  capIso: string,
  capMs: number,
): Map<string, MaterialUpdateCandidate> {
  const smartSurgeMap = new Map<string, MaterialUpdateCandidate>();
  try {
    const sRows = intelDb
      .prepare(`SELECT LOWER(handle) AS h, status, hygiene_tier FROM smart_accounts`)
      .all() as Array<{ h?: string; status?: string; hygiene_tier?: string }>;
    const activeNonWatery = new Set<string>();
    for (const s of sRows) {
      if (!s.h || isDisabledSmartAccountHandle(s.h)) continue;
      if (String(s.status || 'active').toLowerCase() !== 'active') continue;
      if (String(s.hygiene_tier || '').toLowerCase() === 'watery') continue;
      activeNonWatery.add(s.h);
    }
    if (activeNonWatery.size > 0) {
      const surgeRows = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS h, LOWER(entity_handle) AS eh, first_seen_at
           FROM endorsement_edges
           WHERE first_seen_at >= ? AND first_seen_at <= ?`,
        )
        .all(cutoff24hIso, capIso) as Array<{ h?: string; eh?: string; first_seen_at?: string }>;
      const surgeSets = new Map<string, { handles: Set<string>; latestMs: number }>();
      for (const r of surgeRows) {
        if (!r.h || !r.eh || !activeNonWatery.has(r.eh)) continue;
        const ms = parseBoundedMs(r.first_seen_at, capMs);
        if (ms <= 0) continue;
        let bucket = surgeSets.get(r.h);
        if (!bucket) { bucket = { handles: new Set(), latestMs: 0 }; surgeSets.set(r.h, bucket); }
        bucket.handles.add(r.eh);
        if (ms > bucket.latestMs) bucket.latestMs = ms;
      }
      for (const [h, bucket] of surgeSets) {
        if (bucket.handles.size < 3 || bucket.latestMs <= 0) continue;
        smartSurgeMap.set(h, {
          atMs: bucket.latestMs, atIso: new Date(bucket.latestMs).toISOString(),
          reasonZh: `近24h新增${bucket.handles.size}位核心聪明钱`,
        });
      }
    }
  } catch { /* minimal test schema */ }
  return smartSurgeMap;
}

function loadBatchProjectMaterialUpdateContextUncached(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): BatchMaterialUpdateContext {
  const capMs = nowMs + CLOCK_SKEW_MS;
  const capIso = new Date(capMs).toISOString();
  const cutoff24hIso = new Date(nowMs - DAY_MS).toISOString();
  const handles = targetHandles
    ? Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)))
    : loadActiveForegroundHandles(intelDb);
  const ctx: BatchMaterialUpdateContext = {
    milestoneMap: new Map(), transitionMap: new Map(), infraLaunchMap: new Map(),
    smartSurgeMap: loadSmartSurge24hMap(intelDb, cutoff24hIso, capIso, capMs),
  };
  for (const batch of chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE)) {
    processMaterialHandleBatch(intelDb, batch, capMs, capIso, ctx);
  }
  return ctx;
}

export async function loadBatchProjectMaterialUpdateContextAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles: ReadonlyArray<string>,
  opts: { batchSize?: number; onBatchYield?: () => void } = {},
): Promise<BatchMaterialUpdateContext> {
  const capMs = nowMs + CLOCK_SKEW_MS;
  const capIso = new Date(capMs).toISOString();
  const cutoff24hIso = new Date(nowMs - DAY_MS).toISOString();
  const handles = Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)));
  const ctx: BatchMaterialUpdateContext = {
    milestoneMap: new Map(), transitionMap: new Map(), infraLaunchMap: new Map(),
    smartSurgeMap: loadSmartSurge24hMap(intelDb, cutoff24hIso, capIso, capMs),
  };
  const batches = chunkArray(handles, opts.batchSize ?? DEFAULT_HANDLE_BATCH_SIZE);
  for (let i = 0; i < batches.length; i += 1) {
    processMaterialHandleBatch(intelDb, batches[i]!, capMs, capIso, ctx);
    if (i + 1 < batches.length) {
      opts.onBatchYield?.();
      await yieldToEventLoop();
    }
  }
  return ctx;
}

export function resolveProjectMaterialUpdate(
  row: {
    handle: string;
    last_material_update_at?: string | null;
    material_update_reason_zh?: string | null;
  },
  ctx: BatchMaterialUpdateContext,
  nowMs: number,
): ProjectMaterialUpdateSnapshot {
  const h = String(row.handle || '').trim().toLowerCase();
  const capMs = nowMs + CLOCK_SKEW_MS;
  let best: MaterialUpdateCandidate | null = null;

  const persistedMs = parseBoundedMs(row.last_material_update_at, capMs);
  if (
    persistedMs > 0 &&
    !isInternalSystemReason(row.material_update_reason_zh) &&
    !isDowngradeMaterialReason(row.material_update_reason_zh)
  ) {
    best = {
      atMs: persistedMs,
      atIso: new Date(persistedMs).toISOString(),
      reasonZh: clipReason(row.material_update_reason_zh, '阶段跃升/关键动态'),
    };
  }
  best = pickNewer(best, ctx.milestoneMap.get(h) ?? null);
  best = pickNewer(best, ctx.transitionMap.get(h) ?? null);
  best = pickNewer(best, ctx.infraLaunchMap.get(h) ?? null);
  best = pickNewer(best, ctx.smartSurgeMap.get(h) ?? null);

  if (!best) {
    return { last_material_update_at: null, material_update_reason_zh: null, lastMaterialUpdateMs: 0 };
  }
  return {
    last_material_update_at: best.atIso,
    material_update_reason_zh: best.reasonZh,
    lastMaterialUpdateMs: best.atMs,
  };
}

export function loadSingleProjectMaterialUpdate(
  intelDb: DatabaseSync,
  row: {
    handle: string;
    last_material_update_at?: string | null;
    material_update_reason_zh?: string | null;
  },
  nowMs: number,
): ProjectMaterialUpdateSnapshot {
  const ctx = loadBatchProjectMaterialUpdateContext(intelDb, nowMs);
  return resolveProjectMaterialUpdate(row, ctx, nowMs);
}
