/**
 * Reson V3 — Discovery Audit Ledger, Source Collection Gap Isolation & Read-Only Hunter Pause Simulator (`<= 260` lines).
 * Implements Constitution V3 Section 6:
 * - Persists all 7 canonical fields (`first_observed_at`, `corroborated_at`, `surfaced_at`,
 *   `qualification_effective_at`, `outcome_status`, `outcome_evidence`, `collection_gap_flag`).
 * - NEVER overwrites `first_observed_at` with `surfaced_at` or later updates.
 * - NEVER backdates `qualification_effective_at` to past records when a hunter is qualified later.
 * - Isolates source collection gaps (`source_collection_gaps`) so unknown != 0 and gaps != hunter failure.
 * - Read-only simulation `simulateHunterPauseCandidates`: active threshold stays `null`, NEVER auto-pauses.
 */

import type { DatabaseSync } from 'node:sqlite';

export type DiscoveryOutcomeStatus =
  | 'pending'
  | 'valid_opened'
  | 'invalid_cancelled'
  | 'invalid_fake'
  | 'silent_archived'
  | 'collection_gap';

export interface DiscoveryAuditRecord {
  project_handle: string;
  hunter_handle: string;
  first_observed_at: string;
  corroborated_at: string | null;
  surfaced_at: string | null;
  qualification_effective_at: string | null;
  outcome_status: DiscoveryOutcomeStatus;
  went_viral: number;
  outcome_evidence: string;
  collection_gap_flag: number;
  created_at: string;
  updated_at: string;
}

export interface SourceCollectionGapRow {
  id: number;
  source_name: string;
  started_at: string;
  ended_at: string | null;
  last_success_at: string | null;
  reason: string;
  created_at: string;
  updated_at: string;
}

function normHandle(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

/**
 * Records initial discovery observation `(project_handle, hunter_handle)`.
 * - NEVER overwrites `first_observed_at` on subsequent calls.
 * - Snapshots `qualification_effective_at` from `smart_accounts.trusted_qualified_at` ONLY if already
 *   effective at or before `observedAt` (strictly prevents retroactive qualification backdating).
 */
export function recordDiscoveryObservation(
  intelDb: DatabaseSync,
  input: {
    projectHandle: string;
    hunterHandle: string;
    observedAt?: string;
    qualificationEffectiveAt?: string | null;
    collectionGapFlag?: boolean;
    evidence?: Record<string, unknown>;
    nowMs?: number;
  },
): DiscoveryAuditRecord {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const projectHandle = normHandle(input.projectHandle);
  const hunterHandle = normHandle(input.hunterHandle);
  if (!projectHandle || !hunterHandle) {
    throw new Error('projectHandle and hunterHandle are required');
  }
  const observedAt = String(input.observedAt || nowIso).trim();

  // Resolve qualification_effective_at without retroactive backdating
  let qualIso: string | null = input.qualificationEffectiveAt ?? null;
  if (qualIso === null && input.qualificationEffectiveAt === undefined) {
    try {
      const acc = intelDb
        .prepare(`SELECT signal_role, trusted_qualified_at FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`)
        .get(hunterHandle) as { signal_role?: string; trusted_qualified_at?: string | null } | undefined;
      if (acc?.signal_role === 'trusted_hunter' && acc.trusted_qualified_at) {
        const qMs = Date.parse(acc.trusted_qualified_at);
        const oMs = Date.parse(observedAt);
        if (Number.isFinite(qMs) && (!Number.isFinite(oMs) || qMs <= oMs)) {
          qualIso = acc.trusted_qualified_at;
        }
      }
    } catch { /* minimal schema */ }
  }

  const evidenceJson = JSON.stringify(input.evidence ?? {});
  const gapFlag = input.collectionGapFlag ? 1 : 0;

  intelDb.prepare(`
    INSERT INTO discovery_audit_records (
      project_handle, hunter_handle, first_observed_at, corroborated_at, surfaced_at,
      qualification_effective_at, outcome_status, went_viral, outcome_evidence,
      collection_gap_flag, created_at, updated_at
    ) VALUES (?, ?, ?, NULL, NULL, ?, 'pending', 0, ?, ?, ?, ?)
    ON CONFLICT(project_handle, hunter_handle) DO UPDATE SET
      collection_gap_flag = MAX(discovery_audit_records.collection_gap_flag, excluded.collection_gap_flag),
      updated_at = excluded.updated_at
  `).run(projectHandle, hunterHandle, observedAt, qualIso, evidenceJson, gapFlag, nowIso, nowIso);

  return intelDb
    .prepare(`SELECT * FROM discovery_audit_records WHERE project_handle = ? AND hunter_handle = ?`)
    .get(projectHandle, hunterHandle) as unknown as DiscoveryAuditRecord;
}

export function recordDiscoveryCorroboration(
  intelDb: DatabaseSync,
  projectHandle: string,
  hunterHandle: string,
  corroboratedAt: string,
  nowMs = Date.now(),
): void {
  const nowIso = new Date(nowMs).toISOString();
  intelDb.prepare(`
    UPDATE discovery_audit_records
    SET corroborated_at = COALESCE(corroborated_at, ?), updated_at = ?
    WHERE project_handle = ? AND hunter_handle = ?
  `).run(corroboratedAt, nowIso, normHandle(projectHandle), normHandle(hunterHandle));
}

/**
 * Records first frontend surfacing timestamp.
 * Explicitly NEVER modifies `first_observed_at` or `qualification_effective_at`.
 */
export function recordDiscoverySurfaced(
  intelDb: DatabaseSync,
  projectHandle: string,
  hunterHandle: string,
  surfacedAt: string,
  nowMs = Date.now(),
): void {
  const nowIso = new Date(nowMs).toISOString();
  const normProj = normHandle(projectHandle);
  intelDb.prepare(`
    UPDATE discovery_audit_records
    SET surfaced_at = COALESCE(surfaced_at, ?), updated_at = ?
    WHERE project_handle = ? AND hunter_handle = ?
  `).run(surfacedAt, nowIso, normProj, normHandle(hunterHandle));
  try {
    intelDb.prepare(`
      UPDATE projects
      SET surfaced_at = COALESCE(NULLIF(surfaced_at, ''), ?)
      WHERE LOWER(handle) = ?
    `).run(surfacedAt, normProj);
  } catch { /* minimal schema without surfaced_at */ }
}

export function recordDiscoveryOutcome(
  intelDb: DatabaseSync,
  input: {
    projectHandle: string;
    hunterHandle: string;
    outcomeStatus: DiscoveryOutcomeStatus;
    wentViral?: boolean;
    evidence: Record<string, unknown>;
    nowMs?: number;
  },
): void {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const payload = JSON.stringify({ ...input.evidence, judged_at: nowIso });
  intelDb.prepare(`
    UPDATE discovery_audit_records
    SET outcome_status = ?,
        went_viral = ?,
        outcome_evidence = ?,
        collection_gap_flag = CASE WHEN ? = 'collection_gap' THEN 1 ELSE collection_gap_flag END,
        updated_at = ?
    WHERE project_handle = ? AND hunter_handle = ?
  `).run(
    input.outcomeStatus,
    input.wentViral ? 1 : 0,
    payload,
    input.outcomeStatus,
    nowIso,
    normHandle(input.projectHandle),
    normHandle(input.hunterHandle),
  );
}

export function openSourceCollectionGap(
  intelDb: DatabaseSync,
  input: { sourceName: string; startedAt?: string; lastSuccessAt?: string | null; reason: string; nowMs?: number },
): SourceCollectionGapRow {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const startedAt = input.startedAt || nowIso;
  const res = intelDb.prepare(`
    INSERT INTO source_collection_gaps (source_name, started_at, ended_at, last_success_at, reason, created_at, updated_at)
    VALUES (?, ?, NULL, ?, ?, ?, ?)
  `).run(input.sourceName, startedAt, input.lastSuccessAt ?? null, input.reason, nowIso, nowIso);
  return intelDb
    .prepare(`SELECT * FROM source_collection_gaps WHERE id = ?`)
    .get(Number(res.lastInsertRowid)) as unknown as SourceCollectionGapRow;
}

export function closeSourceCollectionGap(
  intelDb: DatabaseSync,
  sourceName: string,
  endedAt?: string,
  nowMs = Date.now(),
): number {
  const nowIso = new Date(nowMs).toISOString();
  const res = intelDb.prepare(`
    UPDATE source_collection_gaps
    SET ended_at = ?, updated_at = ?
    WHERE source_name = ? AND ended_at IS NULL
  `).run(endedAt || nowIso, nowIso, sourceName);
  return Number(res.changes || 0);
}

export function listSourceCollectionGaps(
  intelDb: DatabaseSync,
  opts: { activeOnly?: boolean; sourceName?: string; limit?: number } = {},
): SourceCollectionGapRow[] {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (opts.activeOnly) where.push('ended_at IS NULL');
  if (opts.sourceName) {
    where.push('source_name = ?');
    params.push(opts.sourceName);
  }
  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
  return intelDb.prepare(`
    SELECT * FROM source_collection_gaps
    WHERE ${where.join(' AND ')}
    ORDER BY started_at DESC, id DESC
    LIMIT ?
  `).all(...params, limit) as unknown as SourceCollectionGapRow[];
}

export function getProjectAuditSummary(intelDb: DatabaseSync, projectHandle: string) {
  const handle = normHandle(projectHandle);
  const records = intelDb.prepare(`
    SELECT * FROM discovery_audit_records
    WHERE project_handle = ?
    ORDER BY first_observed_at ASC
  `).all(handle) as unknown as DiscoveryAuditRecord[];
  const activeGaps = listSourceCollectionGaps(intelDb, { activeOnly: true });
  const hasGap = records.some((r) => Number(r.collection_gap_flag || 0) === 1) || activeGaps.length > 0;
  return {
    project_handle: handle,
    first_observed_at: records[0]?.first_observed_at ?? null,
    first_hunter_handle: records[0]?.hunter_handle ?? null,
    collection_gap_flag: hasGap ? 1 : 0,
    active_source_gaps: activeGaps,
    records,
  };
}

export interface HunterPauseSimulationResult {
  active_threshold: null;
  auto_pause_enabled: false;
  window_days: number;
  sample_size: number;
  thresholds_compared: number[];
  hunters: Array<{
    hunter_handle: string;
    resolved_sample_count: number;
    insufficient_sample: boolean;
    valid_opened_count: number;
    invalid_count: number;
    collection_gap_excluded_count: number;
    would_trigger_at_thresholds: Record<string, boolean>;
  }>;
}

/**
 * Read-only hunter pause simulator (Constitution V3 Section 6).
 * - Only inspects projects surfaced solo by the hunter within `windowDays` AFTER `qualification_effective_at`.
 * - Deduplicated by `(hunter_handle, project_handle)`.
 * - Excludes `pending`, `silent_archived`, and `collection_gap` from failure counts.
 * - `active_threshold` is ALWAYS `null` and NEVER pauses any account.
 */
export function simulateHunterPauseCandidates(
  intelDb: DatabaseSync,
  opts: { windowDays?: number; sampleSize?: number; thresholds?: number[]; nowMs?: number } = {},
): HunterPauseSimulationResult {
  const windowDays = Math.max(1, Math.floor(opts.windowDays ?? 60));
  const sampleSize = Math.max(1, Math.floor(opts.sampleSize ?? 10));
  const thresholds = (opts.thresholds?.length ? opts.thresholds : [6, 7, 8]).map((n) => Math.floor(n));
  const cutoffIso = new Date((opts.nowMs ?? Date.now()) - windowDays * 86_400_000).toISOString();

  const rows = intelDb.prepare(`
    SELECT * FROM discovery_audit_records
    WHERE surfaced_at IS NOT NULL
      AND surfaced_at >= ?
      AND qualification_effective_at IS NOT NULL
      AND first_observed_at >= qualification_effective_at
    ORDER BY surfaced_at DESC
  `).all(cutoffIso) as unknown as DiscoveryAuditRecord[];

  const byHunter = new Map<string, DiscoveryAuditRecord[]>();
  for (const r of rows) {
    const list = byHunter.get(r.hunter_handle) ?? [];
    list.push(r);
    byHunter.set(r.hunter_handle, list);
  }

  const hunters = Array.from(byHunter.entries()).map(([hunter_handle, list]) => {
    const gapExcluded = list.filter((r) => r.collection_gap_flag === 1 || r.outcome_status === 'collection_gap').length;
    const resolved = list
      .filter((r) =>
        r.collection_gap_flag === 0 &&
        (r.outcome_status === 'valid_opened' || r.outcome_status === 'invalid_cancelled' || r.outcome_status === 'invalid_fake'),
      )
      .slice(0, sampleSize);
    const validCount = resolved.filter((r) => r.outcome_status === 'valid_opened').length;
    const invalidCount = resolved.filter((r) => r.outcome_status === 'invalid_cancelled' || r.outcome_status === 'invalid_fake').length;
    const insufficient = resolved.length < sampleSize;
    const wouldTrigger: Record<string, boolean> = {};
    for (const t of thresholds) {
      wouldTrigger[String(t)] = !insufficient && invalidCount >= t;
    }
    return {
      hunter_handle,
      resolved_sample_count: resolved.length,
      insufficient_sample: insufficient,
      valid_opened_count: validCount,
      invalid_count: invalidCount,
      collection_gap_excluded_count: gapExcluded,
      would_trigger_at_thresholds: wouldTrigger,
    };
  });

  return {
    active_threshold: null,
    auto_pause_enabled: false,
    window_days: windowDays,
    sample_size: sampleSize,
    thresholds_compared: thresholds,
    hunters,
  };
}
