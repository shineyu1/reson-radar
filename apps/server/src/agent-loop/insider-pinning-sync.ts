/**
 * Wave 20 — Pinned Founders & Chain/Exchange Ecosystem Staff Sync (`<210L`).
 * Guarantees active-scan protection (`pinned_immune = 1`, `status = 'active'`, min tier `A`)
 * for verified chain/exchange BD staff, founders, and official ecosystem accounts WITHOUT
 * blindly inflating single-follow power scores to `>=78` (delegates calibrated scoring to
 * `recomputeAllSmartAccountProfilesAndScores`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { classifyWeb3Purity } from '@reson/tools';
import {
  ensureSmartAccountFiveAxisColumns,
  recomputeAllSmartAccountProfilesAndScores,
  recomputeAllSmartAccountProfilesAndScoresAsync,
} from './pod1-scout-profile-sync.js';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';
import { runInTx } from '../scheduler/compounding-jobs-helpers.js';

export interface SyncPinnedInsidersResult {
  pinnedTotal: number;
  unpausedCount: number;
  upgradedToACount: number;
  handlesSample: string[];
}

interface VerifiedInsiderSeed {
  entityType: 'launchpad_exchange' | 'chain_official' | 'founder_builder';
  staffRole?: 'chain_staff_bd';
  orgTitle: string;
}

const VERIFIED_ECOSYSTEM_STAFF: Readonly<Record<string, VerifiedInsiderSeed>> = Object.freeze({
  betty_okx: { entityType: 'launchpad_exchange', staffRole: 'chain_staff_bd', orgTitle: 'Betty.W. · OKX Web3 生态团队' },
  owen_okx: { entityType: 'launchpad_exchange', staffRole: 'chain_staff_bd', orgTitle: 'Owen · OKX Web3 生态负责人' },
  zakk_okx: { entityType: 'launchpad_exchange', staffRole: 'chain_staff_bd', orgTitle: 'OKX Wallet / X Layer / OKX AI 核心负责人 Zakk' },
  star_okx: { entityType: 'founder_builder', orgTitle: 'OKX 创始人兼 CEO Star Xu' },
  okxalphas: { entityType: 'launchpad_exchange', orgTitle: 'OKX 链上猎手与交易员官方社区 OKX Alphas' },
  eudemoniacc: { entityType: 'launchpad_exchange', staffRole: 'chain_staff_bd', orgTitle: 'OKX Web3 增长与 X Layer 生态负责人' },
  yezhang1998: { entityType: 'founder_builder', staffRole: 'chain_staff_bd', orgTitle: 'Ye Zhang · Scroll 联合创始人' },
  sterling_hl: { entityType: 'chain_official', staffRole: 'chain_staff_bd', orgTitle: 'Hyperliquid 生态 BD 负责人（前 Circle 链上负责人）' },
});

const PINNABLE_INSTITUTION_ENTITY_TYPES = new Set([
  'chain_official',
  'launchpad_exchange',
]);
const TRUSTED_FOUNDER_ROLES = new Set(['core_hunter', 'official', 'seed', 'owner_added', 'founder_auto']);

interface InsiderCandidateRow {
  handle: string;
  display_name: string;
  bio: string;
  background_note: string;
  status: string;
  tier: string;
  role: string;
  entity_type: string;
  pinned_immune: number;
  web3_purity: number;
  stored_hits: number;
  staff_role: string;
  slot_type: string;
  org_or_title: string;
  demote_reason: string;
}

function isAutoUnpausableReason(reasonRaw: string): boolean {
  const r = String(reasonRaw || '').trim().toLowerCase();
  return r === '' || r.startsWith('auto_paused_404') || r === 'auto_probation_high_noise';
}

export interface SyncPinnedInsidersOptions {
  skipRecompute?: boolean;
  chunkSize?: number;
  onChunkYield?: () => void;
}

interface PreparedPinnedPlan {
  hasStaffRole: boolean;
  hasDemoteReason: boolean;
  updateSql: string;
  rows: InsiderCandidateRow[];
}

function preparePinnedInsiderPlan(intelDb: DatabaseSync): PreparedPinnedPlan {
  ensureSmartAccountFiveAxisColumns(intelDb);

  const cols = new Set(
    (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) =>
      String(c.name || '').toLowerCase(),
    ),
  );
  const hasStaffRole = cols.has('staff_role');
  const hasSlotType = cols.has('slot_type');
  const has404 = cols.has('consecutive_404_count');
  const hasDemoteReason = cols.has('demote_reason');
  const hasWeb3Purity = cols.has('web3_purity');
  const hasHitCount = cols.has('hit_count');
  const hasDeltaHitCount = cols.has('delta_hit_count');

  const staffSql = hasStaffRole ? `COALESCE(staff_role, '')` : `''`;
  const slotSql = hasSlotType ? `COALESCE(slot_type, 'core')` : `'core'`;
  const demoteSql = hasDemoteReason ? `COALESCE(demote_reason, '')` : `''`;
  const puritySql = hasWeb3Purity ? `COALESCE(web3_purity, 1)` : `1`;
  const hitsSql = hasHitCount && hasDeltaHitCount
    ? `(COALESCE(hit_count, 0) + COALESCE(delta_hit_count, 0))`
    : hasHitCount ? `COALESCE(hit_count, 0)` : `0`;

  const rows = intelDb.prepare(`
    SELECT handle, COALESCE(display_name, '') AS display_name, COALESCE(bio, '') AS bio,
           COALESCE(background_note, '') AS background_note,
           COALESCE(status, 'active') AS status, COALESCE(tier, 'B') AS tier,
           COALESCE(role, '') AS role, COALESCE(entity_type, 'community_hunter') AS entity_type,
           COALESCE(pinned_immune, 0) AS pinned_immune, ${puritySql} AS web3_purity,
           ${hitsSql} AS stored_hits, ${staffSql} AS staff_role,
           ${slotSql} AS slot_type, COALESCE(org_or_title, '') AS org_or_title,
           ${demoteSql} AS demote_reason
    FROM smart_accounts
    WHERE LOWER(COALESCE(status, '')) != 'rejected'
  `).all() as unknown as InsiderCandidateRow[];

  const setClauses = [
    'pinned_immune = 1',
    'status = ?',
    'tier = ?',
    'entity_type = ?',
    'org_or_title = ?',
    'updated_at = ?',
  ];
  if (hasStaffRole) setClauses.push('staff_role = ?');
  if (has404) setClauses.push('consecutive_404_count = 0');
  if (hasDemoteReason) setClauses.push('demote_reason = ?');

  return {
    hasStaffRole,
    hasDemoteReason,
    updateSql: `UPDATE smart_accounts SET ${setClauses.join(', ')} WHERE handle = ?`,
    rows,
  };
}

interface EvaluatedPinnedState {
  pinnedTotal: number;
  unpausedCount: number;
  upgradedToACount: number;
  prioritizedHandles: string[];
  otherHandles: string[];
  pendingWrites: Array<Array<string | number>>;
}

function evaluateOneInsiderRow(
  r: InsiderCandidateRow,
  plan: PreparedPinnedPlan,
  nowIso: string,
  state: EvaluatedPinnedState,
): void {
  const hLower = String(r.handle || '').trim().toLowerCase();
  if (!hLower || isDisabledSmartAccountHandle(hLower)) return;
  if (String(r.slot_type || 'core').trim().toLowerCase() === 'pre_mainnet_watch') return;

  const seed = VERIFIED_ECOSYSTEM_STAFF[hLower];
  const etLower = String(r.entity_type || '').trim().toLowerCase();
  const roleLower = String(r.role || '').trim().toLowerCase();
  const isStaffBd = String(r.staff_role || '').trim().toLowerCase() === 'chain_staff_bd';
  const isFounderAuto = roleLower === 'founder_auto';
  const purity = Number(r.web3_purity ?? 1) === 0
    ? { web3Purity: 0 as const }
    : classifyWeb3Purity({
        handle: hLower,
        displayName: r.display_name,
        bio: r.bio,
        orgOrTitle: r.org_or_title,
        backgroundNote: r.background_note,
        role: roleLower,
        earlyHits: r.stored_hits,
        sampleCount: r.stored_hits,
        verifiedOfficial: etLower === 'chain_official',
        requireWeb3Evidence: true,
      });
  if (!seed && purity.web3Purity === 0) return;

  const isVerifiedFounderEntity =
    etLower === 'founder_builder' &&
    (TRUSTED_FOUNDER_ROLES.has(roleLower) || Number(r.stored_hits || 0) > 0);
  const eligible =
    Boolean(seed) ||
    isStaffBd ||
    isFounderAuto ||
    PINNABLE_INSTITUTION_ENTITY_TYPES.has(etLower) ||
    isVerifiedFounderEntity;
  if (!eligible) return;

  const statusLower = String(r.status || 'active').trim().toLowerCase();
  const canUnpause = statusLower !== 'active' && isAutoUnpausableReason(r.demote_reason);
  const nextStatus = statusLower === 'active' || canUnpause ? 'active' : r.status;
  if (canUnpause) state.unpausedCount += 1;

  const tierUp = String(r.tier || 'B').trim().toUpperCase();
  const nextTier = tierUp === 'S' ? 'S' : 'A';
  if (tierUp !== 'S' && tierUp !== 'A') state.upgradedToACount += 1;

  const nextEntityType =
    seed && (!etLower || etLower === 'community_hunter' || etLower === 'sensor')
      ? seed.entityType
      : seed && hLower === 'eudemoniacc'
        ? seed.entityType
        : r.entity_type || (seed?.entityType ?? 'founder_builder');
  const nextOrgTitle = String(r.org_or_title || '').trim() || seed?.orgTitle || '';
  const nextStaffRole = String(r.staff_role || '').trim() || seed?.staffRole || '';
  const nextDemoteReason = nextStatus === 'active' ? '' : r.demote_reason;

  const needsWrite =
    Number(r.pinned_immune || 0) !== 1 ||
    nextStatus !== r.status ||
    nextTier !== tierUp ||
    nextEntityType !== r.entity_type ||
    nextOrgTitle !== String(r.org_or_title || '') ||
    (plan.hasStaffRole && nextStaffRole !== String(r.staff_role || '')) ||
    (plan.hasDemoteReason && nextDemoteReason !== String(r.demote_reason || ''));

  if (needsWrite) {
    const params: Array<string | number> = [nextStatus, nextTier, nextEntityType, nextOrgTitle, nowIso];
    if (plan.hasStaffRole) params.push(nextStaffRole);
    if (plan.hasDemoteReason) params.push(nextDemoteReason);
    params.push(r.handle);
    state.pendingWrites.push(params);
  }

  state.pinnedTotal += 1;
  if (seed || canUnpause || Number(r.pinned_immune || 0) !== 1) state.prioritizedHandles.push(r.handle);
  else state.otherHandles.push(r.handle);
}

export function syncPinnedFoundersAndEcosystemStaff(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
  opts: SyncPinnedInsidersOptions = {},
): SyncPinnedInsidersResult {
  const plan = preparePinnedInsiderPlan(intelDb);
  const state: EvaluatedPinnedState = {
    pinnedTotal: 0,
    unpausedCount: 0,
    upgradedToACount: 0,
    prioritizedHandles: [],
    otherHandles: [],
    pendingWrites: [],
  };

  for (const r of plan.rows) {
    evaluateOneInsiderRow(r, plan, nowIso, state);
  }

  if (state.pendingWrites.length > 0) {
    const updateStmt = intelDb.prepare(plan.updateSql);
    for (const slice of chunkArray(state.pendingWrites, 80)) {
      runInTx(intelDb, () => {
        for (const params of slice) updateStmt.run(...params);
      });
    }
  }

  if (!opts.skipRecompute) {
    recomputeAllSmartAccountProfilesAndScores(intelDb, nowIso);
  }

  return {
    pinnedTotal: state.pinnedTotal,
    unpausedCount: state.unpausedCount,
    upgradedToACount: state.upgradedToACount,
    handlesSample: [...state.prioritizedHandles, ...state.otherHandles].slice(0, 25),
  };
}

export async function syncPinnedFoundersAndEcosystemStaffAsync(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
  opts: SyncPinnedInsidersOptions = {},
): Promise<SyncPinnedInsidersResult> {
  const plan = preparePinnedInsiderPlan(intelDb);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const state: EvaluatedPinnedState = {
    pinnedTotal: 0,
    unpausedCount: 0,
    upgradedToACount: 0,
    prioritizedHandles: [],
    otherHandles: [],
    pendingWrites: [],
  };
  const evalChunk = Math.max(40, Math.floor(opts.chunkSize ?? 120));
  for (let i = 0; i < plan.rows.length; i += 1) {
    evaluateOneInsiderRow(plan.rows[i]!, plan, nowIso, state);
    if ((i + 1) % evalChunk === 0 && i + 1 < plan.rows.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  if (state.pendingWrites.length > 0) {
    const updateStmt = intelDb.prepare(plan.updateSql);
    const batches = chunkArray(state.pendingWrites, 80);
    for (let i = 0; i < batches.length; i += 1) {
      const slice = batches[i]!;
      runInTx(intelDb, () => {
        for (const params of slice) updateStmt.run(...params);
      });
      if (i + 1 < batches.length) {
        await yieldToEventLoop();
        opts.onChunkYield?.();
      }
    }
  }

  if (!opts.skipRecompute) {
    await recomputeAllSmartAccountProfilesAndScoresAsync(intelDb, nowIso);
  }

  return {
    pinnedTotal: state.pinnedTotal,
    unpausedCount: state.unpausedCount,
    upgradedToACount: state.upgradedToACount,
    handlesSample: [...state.prioritizedHandles, ...state.otherHandles].slice(0, 25),
  };
}
