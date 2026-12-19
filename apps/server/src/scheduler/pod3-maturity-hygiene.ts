/**
 * Pod 3 — Unified Project Maturity, Identity Integrity & Anti-Noise Hygiene (`pod3-maturity-hygiene.ts`, <270 lines).
 * Consumes `@reson/core`'s `evaluateProjectMaturityPolicy` + `detectCanonicalHandleMismatch` SSOT
 * so scheduled sweeps and historical backfills enforce the exact same Iron Laws as Catchers & Analyst.
 * NEVER touches `app.db.user_project_states`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { detectCanonicalHandleMismatch, evaluateProjectMaturityPolicy } from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import { recordMatureEntityInRegistry } from '@reson/tools';
import {
  extractDedupRootDomain,
  loadCatcherNoiseGateContext,
} from '../agent-loop/catcher-noise-gate.js';

const DEAD_ACCOUNT_MISMATCH_MS = 180 * 86_400_000;

export interface MaturityHygieneSummary {
  scanned: number;
  dropped_mature_noise_count: number;
  retagged_old_protocol_count: number;
  dropped_handles: string[];
  retagged_handles: string[];
}

interface MaturityCandidateRow {
  handle: string;
  display_name: string;
  pool_tier: string;
  grade: string;
  opportunity_kind: string;
  current_followers: number | null;
  first_seen_followers: number | null;
  account_created_at: string;
  last_tweet_at: string;
  canonical_root_domain: string;
  is_old_protocol_whitelist: number;
  one_liner_zh: string;
  one_liner_en: string;
  campaign_phase_zh: string;
  campaign_phase_en: string;
  campaign_summary_zh: string;
  campaign_summary_en: string;
  how_to_play_zh: string;
  how_to_play_en: string;
  risk_note_zh: string;
  risk_note_en: string;
  token_status?: string;
  funding_verification_status?: string;
  funding_amount_usd?: number | null;
}

interface DomainGroupRow {
  handle: string;
  display_name: string;
  pool_tier: string;
  grade: string;
  current_followers: number | null;
  canonical_root_domain: string;
  one_liner_zh: string;
  one_liner_en: string;
  risk_note_zh: string;
}

function tierRank(tier: string): number {
  const t = tier.toLowerCase();
  return t === 'tracked' ? 4 : t === 'featured' ? 3 : t === 'observation' ? 2 : 1;
}

function gradeRank(grade: string): number {
  const g = grade.toUpperCase();
  return g === 'S' ? 4 : g === 'A' ? 3 : g === 'B' ? 2 : 1;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function prepareMaturityHygieneContext(intelDb: DatabaseSync, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  const { infraHandles } = loadCatcherNoiseGateContext(intelDb);

  let rows: MaturityCandidateRow[] = [];
  const baseSelect = `SELECT handle, COALESCE(display_name, handle) AS display_name,
              COALESCE(pool_tier, 'observation') AS pool_tier,
              COALESCE(grade, 'PENDING') AS grade,
              COALESCE(opportunity_kind, 'new_project') AS opportunity_kind,
              current_followers, first_seen_followers,
              COALESCE(account_created_at, '') AS account_created_at,
              COALESCE(last_tweet_at, '') AS last_tweet_at,
              COALESCE(canonical_root_domain, '') AS canonical_root_domain,
              COALESCE(is_old_protocol_whitelist, 0) AS is_old_protocol_whitelist,
              COALESCE(one_liner_zh, '') AS one_liner_zh,
              COALESCE(one_liner_en, '') AS one_liner_en,
              COALESCE(campaign_phase_zh, '') AS campaign_phase_zh,
              COALESCE(campaign_phase_en, '') AS campaign_phase_en,
              COALESCE(campaign_summary_zh, '') AS campaign_summary_zh,
              COALESCE(campaign_summary_en, '') AS campaign_summary_en,
              COALESCE(how_to_play_zh, '') AS how_to_play_zh,
              COALESCE(how_to_play_en, '') AS how_to_play_en,
              COALESCE(risk_note_zh, '') AS risk_note_zh,
              COALESCE(risk_note_en, '') AS risk_note_en`;
  const whereClause = `FROM projects WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) IN ('S', 'A', 'B')`;
  try {
    rows = intelDb
      .prepare(`${baseSelect}, COALESCE(token_status, 'pre_tge') AS token_status, COALESCE(funding_verification_status, 'unannounced') AS funding_verification_status, funding_amount_usd ${whereClause}`)
      .all() as unknown as MaturityCandidateRow[];
  } catch {
    rows = intelDb.prepare(`${baseSelect} ${whereClause}`).all() as unknown as MaturityCandidateRow[];
  }

  const milestoneTextMap = new Map<string, string>();
  const futureMilestoneSet = new Set<string>();
  try {
    const msRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, stage_name_zh, stage_name_en, time_label_zh, starts_at, ends_at
         FROM project_milestones
         WHERE LOWER(COALESCE(status, '')) != 'ended'`,
      )
      .all() as Array<{
        h?: string; stage_name_zh?: string; stage_name_en?: string;
        time_label_zh?: string; starts_at?: string | null; ends_at?: string | null;
      }>;
    for (const m of msRows) {
      if (!m.h) continue;
      const chunk = `${m.stage_name_zh || ''} ${m.stage_name_en || ''} ${m.time_label_zh || ''}`.trim();
      if (chunk) {
        const prev = milestoneTextMap.get(m.h);
        milestoneTextMap.set(m.h, prev ? `${prev}\n${chunk}` : chunk);
      }
      const sMs = Date.parse(String(m.starts_at || ''));
      const eMs = Date.parse(String(m.ends_at || ''));
      if ((Number.isFinite(sMs) && sMs > nowMs) || (Number.isFinite(eMs) && eMs > nowMs)) {
        futureMilestoneSet.add(m.h);
      }
    }
  } catch { /* minimal legacy schema */ }

  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const dropMatureStmt = intelDb.prepare(
    `UPDATE projects
     SET pool_tier = 'dropped', grade = 'REJECT', opportunity_kind = 'old_protocol_play',
         pool_reason_zh = ?, pool_reason_en = ?, updated_at = ?
     WHERE handle = ?`,
  );
  const dropIdentityStmt = intelDb.prepare(
    `UPDATE projects
     SET pool_tier = 'dropped', grade = 'REJECT',
         pool_reason_zh = ?, pool_reason_en = ?, updated_at = ?
     WHERE handle = ?`,
  );
  const retagStmt = intelDb.prepare(
    `UPDATE projects SET opportunity_kind = 'old_protocol_play', updated_at = ? WHERE handle = ?`,
  );

  const droppedSet = new Set<string>();
  const droppedHandles: string[] = [];
  const retaggedHandles: string[] = [];

  const recordDrop = (
    handle: string,
    fromTier: string,
    reasonZh: string,
    reasonEn: string,
    isMatureNoise: boolean,
  ) => {
    const key = handle.toLowerCase();
    if (droppedSet.has(key)) return;
    if (isMatureNoise) {
      dropMatureStmt.run(reasonZh, reasonEn, nowIso, handle);
      recordMatureEntityInRegistry(intelDb, { handle, reasonZh, source: 'hygiene', nowIso });
    } else dropIdentityStmt.run(reasonZh, reasonEn, nowIso, handle);
    try {
      transitionRepo.record({
        projectHandle: handle,
        transitionType: 'pool_demotion',
        fromValue: fromTier,
        toValue: 'dropped',
        reasonZh,
        reasonEn,
        actor: 'pod3_maturity_hygiene',
        createdAt: nowIso,
      });
    } catch { /* minimal legacy schema */ }
    droppedSet.add(key);
    droppedHandles.push(handle);
  };

  const processCandidateRow = (row: MaturityCandidateRow) => {
    const key = row.handle.toLowerCase();
    // (a) Explicit canonical X handle / entity mismatch in displayName or copy
    const mismatch = detectCanonicalHandleMismatch(
      row.handle,
      `${row.display_name}\n${row.one_liner_zh}\n${row.one_liner_en}\n${row.risk_note_zh}`,
    );
    if (mismatch.mismatched) {
      recordDrop(row.handle, row.pool_tier, mismatch.reasonZh, mismatch.reasonEn, false);
      return;
    }

    // (b) Massive follower collapse (e.g. 30,959 -> 42)
    const firstF = Number(row.first_seen_followers || 0) || 0;
    const curF = Number(row.current_followers || 0) || 0;
    if (firstF >= 1000 && curF > 0 && curF * 5 < firstF) {
      recordDrop(
        row.handle, row.pool_tier,
        `账号粉丝数出现断崖式塌缩（${firstF} → ${curF}，疑似账号错配），已自动淘汰`,
        `Severe follower collapse (${firstF} -> ${curF}, likely handle mismatch); auto-dropped.`,
        false,
      );
      return;
    }

    // (c) Dead / stale account mismatch (>180d without tweets and no active future milestone)
    const lastTwMs = Date.parse(String(row.last_tweet_at || '').trim());
    if (Number.isFinite(lastTwMs) && lastTwMs > 0 && nowMs - lastTwMs > DEAD_ACCOUNT_MISMATCH_MS && !futureMilestoneSet.has(key)) {
      recordDrop(
        row.handle, row.pool_tier,
        `账号最近推文已超 180 天停更（疑似错配死号），已自动淘汰`,
        `Account latest tweet is >180 days old with no active future milestone (likely stale/mismatched handle); auto-dropped.`,
        false,
      );
      return;
    }

    const res = evaluateProjectMaturityPolicy({
      handle: row.handle,
      followers: row.current_followers,
      firstSeenFollowers: row.first_seen_followers,
      accountCreatedAt: row.account_created_at,
      grade: row.grade,
      poolTier: row.pool_tier,
      opportunityKind: row.opportunity_kind,
      oneLiner: `${row.one_liner_zh}\n${row.one_liner_en}`,
      campaignPhase: `${row.campaign_phase_zh}\n${row.campaign_phase_en}`,
      campaignSummary: `${row.campaign_summary_zh}\n${row.campaign_summary_en}`,
      howToPlay: `${row.how_to_play_zh}\n${row.how_to_play_en}`,
      coreRisk: `${row.risk_note_zh}\n${row.risk_note_en}`,
      milestoneText: milestoneTextMap.get(key) || '',
      isOldProtocolWhitelist: Number(row.is_old_protocol_whitelist || 0) === 1,
      tokenStatus: row.token_status,
      fundingStatus: row.funding_verification_status,
      fundingAmountUsd: row.funding_amount_usd,
      extraInfraHandles: infraHandles,
      nowMs,
    });

    if (res.action === 'drop_mature_noise') {
      recordDrop(row.handle, row.pool_tier, res.reasonZh, res.reasonEn, true);
    } else if (res.action === 'keep_old_protocol_play' && row.opportunity_kind.toLowerCase() !== 'old_protocol_play') {
      retagStmt.run(nowIso, row.handle);
      retaggedHandles.push(row.handle);
    }
  };

  const loadDomainGroups = () => {
    const byDomain = new Map<string, DomainGroupRow[]>();
    const domRows = intelDb
      .prepare(
        `SELECT handle, COALESCE(display_name, handle) AS display_name,
                COALESCE(pool_tier, 'observation') AS pool_tier,
                COALESCE(grade, 'PENDING') AS grade,
                current_followers,
                LOWER(COALESCE(canonical_root_domain, '')) AS canonical_root_domain,
                COALESCE(one_liner_zh, '') AS one_liner_zh,
                COALESCE(one_liner_en, '') AS one_liner_en,
                COALESCE(risk_note_zh, '') AS risk_note_zh
         FROM projects
         WHERE COALESCE(pool_tier, 'observation') NOT IN ('dropped', 'parked')
           AND COALESCE(canonical_root_domain, '') != ''`,
      )
      .all() as unknown as DomainGroupRow[];
    for (const r of domRows) {
      if (droppedSet.has(r.handle.toLowerCase())) continue;
      if (!extractDedupRootDomain(r.canonical_root_domain)) continue;
      const list = byDomain.get(r.canonical_root_domain) ?? [];
      list.push(r);
      byDomain.set(r.canonical_root_domain, list);
    }
    return Array.from(byDomain.entries()).filter(([, group]) => group.length > 1);
  };

  let edgeCountStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    edgeCountStmt = intelDb.prepare(
      `SELECT COUNT(DISTINCT LOWER(entity_handle)) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) = LOWER(?)`,
    );
  } catch { /* minimal legacy schema */ }

  const processDomainGroup = (domain: string, group: DomainGroupRow[]) => {
    const ranked = [...group].sort((a, b) => {
      const aMis = detectCanonicalHandleMismatch(a.handle, `${a.display_name}\n${a.one_liner_zh}\n${a.one_liner_en}\n${a.risk_note_zh}`).mismatched ? 1 : 0;
      const bMis = detectCanonicalHandleMismatch(b.handle, `${b.display_name}\n${b.one_liner_zh}\n${b.one_liner_en}\n${b.risk_note_zh}`).mismatched ? 1 : 0;
      if (aMis !== bMis) return aMis - bMis;
      const fDiff = (Number(b.current_followers || 0) || 0) - (Number(a.current_followers || 0) || 0);
      if (fDiff !== 0) return fDiff;
      const tDiff = tierRank(b.pool_tier) - tierRank(a.pool_tier);
      if (tDiff !== 0) return tDiff;
      return gradeRank(b.grade) - gradeRank(a.grade);
    });
    const winner = ranked[0]!;
    const winnerFollowers = Number(winner.current_followers || 0) || 0;
    for (const sibling of ranked.slice(1)) {
      if (sibling.current_followers == null) continue;
      const cur = Number(sibling.current_followers);
      if (!Number.isFinite(cur) || cur <= 0) continue;
      if (!(cur < 500 && winnerFollowers >= Math.max(500, cur * 5))) continue;
      let sibEdges = 0;
      try {
        const er = edgeCountStmt?.get(sibling.handle) as { cnt?: number } | undefined;
        sibEdges = Number(er?.cnt || 0);
      } catch { /* minimal legacy schema */ }
      if (sibEdges >= 5) continue;
      recordDrop(
        sibling.handle, sibling.pool_tier,
        `重复官网域名（${domain}）低粉克隆号，已归并保留主号 @${winner.handle}`,
        `Duplicate canonical domain (${domain}) low-follower clone stub; keeping canonical @${winner.handle}.`,
        false,
      );
    }
  };

  return {
    rows,
    processCandidateRow,
    loadDomainGroups,
    processDomainGroup,
    buildSummary: (): MaturityHygieneSummary => ({
      scanned: rows.length,
      dropped_mature_noise_count: droppedHandles.length,
      retagged_old_protocol_count: retaggedHandles.length,
      dropped_handles: droppedHandles,
      retagged_handles: retaggedHandles,
    }),
  };
}

export function enforceProjectMaturityHygiene(
  intelDb: DatabaseSync,
  nowMs: number,
): MaturityHygieneSummary {
  const ctx = prepareMaturityHygieneContext(intelDb, nowMs);
  for (const row of ctx.rows) ctx.processCandidateRow(row);
  try {
    for (const [domain, group] of ctx.loadDomainGroups()) ctx.processDomainGroup(domain, group);
  } catch { /* minimal legacy schema */ }
  return ctx.buildSummary();
}

export async function enforceProjectMaturityHygieneAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  batchSize = 50,
): Promise<MaturityHygieneSummary> {
  const chunk = Math.max(1, Math.floor(batchSize));
  const ctx = prepareMaturityHygieneContext(intelDb, nowMs);
  await yieldTick();
  for (let i = 0; i < ctx.rows.length; i += 1) {
    ctx.processCandidateRow(ctx.rows[i]!);
    if ((i + 1) % chunk === 0) await yieldTick();
  }
  await yieldTick();
  try {
    const groups = ctx.loadDomainGroups();
    for (let i = 0; i < groups.length; i += 1) {
      const [domain, group] = groups[i]!;
      ctx.processDomainGroup(domain, group);
      if ((i + 1) % chunk === 0) await yieldTick();
    }
  } catch { /* minimal legacy schema */ }
  return ctx.buildSummary();
}

/**
 * Non-destructive recovery for projects wrongly dropped by duplicate-domain dedup
 * (null/unhydrated followers, >=5 smart-account endorsements, or shared public/aggregator domains).
 */
export function recoverMisdroppedDomainProjects(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): { recovered_count: number; recovered_handles: string[] } {
  const nowIso = new Date(nowMs).toISOString();
  const recovered: string[] = [];
  try {
    const candidates = intelDb
      .prepare(
        `SELECT p.handle, p.current_followers, COALESCE(p.canonical_root_domain, '') AS canonical_root_domain,
                (SELECT COUNT(DISTINCT LOWER(e.entity_handle)) FROM endorsement_edges e WHERE LOWER(e.target_handle) = LOWER(p.handle)) AS edge_cnt
         FROM projects p
         WHERE p.pool_tier = 'dropped'
           AND COALESCE(p.pool_reason_zh, '') LIKE '重复官网域名%'`,
      )
      .all() as Array<{ handle: string; current_followers: number | null; canonical_root_domain: string; edge_cnt: number }>;

    const restoreStmt = intelDb.prepare(
      `UPDATE projects
       SET pool_tier = 'observation', grade = 'PENDING', website_url = '', canonical_root_domain = '',
           pool_reason_zh = '已从串域误杀中恢复，待核验真实官网与研报',
           pool_reason_en = 'Recovered from duplicate-domain false drop; awaiting profile hydration & research.',
           updated_at = ?
       WHERE handle = ?`,
    );
    const transitionRepo = new ProjectTransitionRepository(intelDb);
    for (const c of candidates) {
      const isUnhydrated = c.current_followers == null || Number(c.current_followers) <= 0;
      const isHighResonance = Number(c.edge_cnt || 0) >= 5;
      const isSharedDomain = Boolean(c.canonical_root_domain) && !extractDedupRootDomain(c.canonical_root_domain);
      if (!isUnhydrated && !isHighResonance && !isSharedDomain) continue;
      restoreStmt.run(nowIso, c.handle);
      try {
        transitionRepo.record({
          projectHandle: c.handle, transitionType: 'pool_promotion', fromValue: 'dropped', toValue: 'observation',
          reasonZh: '从重复官网域名误杀中自动恢复', reasonEn: 'Recovered from duplicate-domain false drop',
          actor: 'pod3_maturity_hygiene', createdAt: nowIso,
        });
      } catch { /* minimal legacy schema */ }
      recovered.push(c.handle);
    }
  } catch { /* minimal legacy schema */ }
  return { recovered_count: recovered.length, recovered_handles: recovered };
}
