/**
 * Wave 8 Route 3 — AI Founder Bio-Diff Watch (`founder-bio-watch.ts`, <230 lines).
 * 0ms exact Bio+Website diff gate -> Mastra AI Bio-Diff Classifier (with deterministic fallback):
 * - `new_project_handle`: creates `projects (observation)` + upserts `project_team_members` & `compounding_founder_graph` + queues `founder_bio_ai_cascade`
 * - `stealth_signal`: marks `profile_changes.is_strong = 1` + schedules `+24h` `teaser_followup` goal
 * - `role_update`: upserts `project_team_members` without creating fake projects
 * - `irrelevant`: logs diff only
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString, isDisabledSmartAccountHandle } from '@reson/core';
import { classifyFounderBioDeterministic, type BioDiffInput, type BioDiffOutput } from '@reson/brain-runtime';
import { AgentGoalRepository, ProjectTeamRepository, type ProjectTeamRole } from '@reson/db';
import { XFetcher, canonicalizeUrlForDiff, classifyWeb3Purity, isCosmeticBioDiff, sanitizeProjectWebsiteUrl } from '@reson/tools';
import {
  checkCatcherNoiseGate,
  hasExistingProjectForDomain,
  loadCatcherNoiseGateContext,
} from './catcher-noise-gate.js';
import { countDistinctSmartResonance, isGateActiveForDb } from '../scheduler/analyst-task-gate.js';
import { isFxNotFoundError, recordFxOutageOrHeal } from '../scheduler/fx-outage-alert.js';
import { isRadarAccountDueForLane, normalizeRadarTier } from './radar-tier-allocator.js';
import { ensurePod1SmartAccountSchema, recordSmartAccountScanOutcome } from './smart-money-lifecycle.js';
import { isEarlyTeaserPipelineEnabled } from '../signal-pipeline/index.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export interface FounderBioBrainLike {
  engineName?: BrainAdapter['engineName'] | string;
  classifyFounderBioChange?: (input: BioDiffInput) => Promise<BioDiffOutput>;
}

export interface FounderBioWatchOptions {
  intelDb: DatabaseSync;
  brain?: FounderBioBrainLike;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxAccounts?: number;
  minGapMs?: number;
  earlyTeaserEnabled?: boolean;
}

export interface FounderBioWatchSummary {
  checkedProfiles: string[];
  bioChangesLogged: number;
  stealthSignals: string[];
  roleUpdates: number;
  discovered: string[];
  tasksEnqueued: number;
  rateLimited: boolean;
  errors: string[];
}

const RATE_LIMIT_RE = /429|rate_limit|rate limit|too many requests/i;

function mapRoleLabelToTeamRole(roleLabelZh: string): ProjectTeamRole {
  if (/联合|联创|co-?founder/i.test(roleLabelZh)) return 'co_founder';
  if (/开发|dev|cto|engineer/i.test(roleLabelZh)) return 'core_dev';
  if (/顾问|advisor/i.test(roleLabelZh)) return 'advisor';
  if (/运营|growth|operator/i.test(roleLabelZh)) return 'operator';
  return 'founder';
}

function queueBioCascadeCandidate(
  intelDb: DatabaseSync,
  existing: Set<string>,
  p: { handle: string; discoverer: string; websiteUrl: string; roleLabelZh: string; rationaleZh: string; freshBio: string; nowIso: string; allowAiTask: boolean },
): boolean {
  const poolTier = p.allowAiTask ? 'observation' : 'parked';
  intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, one_liner_zh, one_liner_en,
        website_url, signal_score, first_seen_at, first_discoverer, version, created_at, updated_at
      ) VALUES (?, ?, ?, 'PENDING', 'new_project', ?, ?, ?, 70, ?, ?, 1, ?, ?)`,
    )
    .run(
      p.handle, p.handle, poolTier,
      `@${p.handle} 由创始人 @${p.discoverer} 简介更新识别（${p.roleLabelZh || '核心成员'}），待共振核验。`,
      `@${p.handle} surfaced via founder @${p.discoverer} bio-diff; pending resonance review.`,
      sanitizeProjectWebsiteUrl(p.websiteUrl), p.nowIso, p.discoverer, p.nowIso, p.nowIso,
    );
  existing.add(p.handle);
  if (!p.allowAiTask) return false;

  const dup = intelDb
    .prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND task_type = 'founder_bio_ai_cascade' AND status IN ('queued', 'running') LIMIT 1`)
    .get(p.handle);
  if (dup) return false;

  const id = `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, 'founder_bio_ai_cascade', 'analyst', ?, '', 78, 'queued', 8, ?, ?, 'founder_bio_watch', ?)`,
    )
    .run(id, p.handle, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify({ founder_handle: p.discoverer, rationale_zh: p.rationaleZh, fresh_bio: p.freshBio.slice(0, 240), website_url: p.websiteUrl }), p.nowIso);
  return true;
}

export async function runFounderBioWatchOnce(opts: FounderBioWatchOptions): Promise<FounderBioWatchSummary> {
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const earlyTeaserEnabled = opts.earlyTeaserEnabled ?? (opts.env ? isEarlyTeaserPipelineEnabled(opts.env) : true);
  const maxAccounts = Math.max(1, Math.min(50, opts.maxAccounts ?? 20));
  const { intelDb } = opts;
  ensurePod1SmartAccountSchema(intelDb);
  const summary: FounderBioWatchSummary = {
    checkedProfiles: [], bioChangesLogged: 0, stealthSignals: [], roleUpdates: 0,
    discovered: [], tasksEnqueued: 0, rateLimited: false, errors: [],
  };

  const targets: Array<{ handle: string; bio: string; src: 'smart' | 'team' }> = [];
  const seen = new Set<string>();
  const smartRows = intelDb
    .prepare(
      `SELECT LOWER(handle) AS handle, COALESCE(bio, '') AS bio,
              COALESCE(radar_tier, '') AS radar_tier, COALESCE(last_bio_scanned_at, '') AS last_bio_scanned_at
       FROM smart_accounts
       WHERE status = 'active'
         AND entity_type = 'founder_builder'
         AND COALESCE(web3_purity, 1) != 0
         AND COALESCE(radar_tier, '') != 'vault_only'
       ORDER BY COALESCE(last_bio_scanned_at, '') ASC
       LIMIT ?`,
    )
    .all(maxAccounts * 3) as Array<{ handle: string; bio: string; radar_tier: string; last_bio_scanned_at: string }>;
  for (const r of smartRows) {
    if (targets.length >= maxAccounts) break;
    if (seen.has(r.handle) || isDisabledSmartAccountHandle(r.handle)) continue;
    const rt = normalizeRadarTier(r.radar_tier);
    if (rt === 'vault_only') continue;
    if (rt && !isRadarAccountDueForLane(rt, r.last_bio_scanned_at, 'bio', nowMs)) continue;
    if (classifyWeb3Purity({ handle: r.handle, bio: r.bio }).web3Purity === 0) continue;
    seen.add(r.handle);
    targets.push({ handle: r.handle, bio: String(r.bio || ''), src: 'smart' });
  }
  if (targets.length < maxAccounts) {
    const teamRows = intelDb
      .prepare(
        `SELECT LOWER(m.person_handle) AS handle, COALESCE(m.bio, '') AS bio
         FROM project_team_members m
         LEFT JOIN smart_accounts sa ON LOWER(sa.handle) = LOWER(m.person_handle)
         WHERE COALESCE(sa.web3_purity, 1) != 0
           AND COALESCE(sa.radar_tier, '') != 'vault_only'
           AND COALESCE(sa.status, 'active') NOT IN ('paused', 'rejected', 'demoted')
         ORDER BY m.updated_at ASC
         LIMIT ?`,
      )
      .all(maxAccounts * 3) as Array<{ handle: string; bio: string }>;
    for (const r of teamRows) {
      if (targets.length >= maxAccounts) break;
      if (seen.has(r.handle) || isDisabledSmartAccountHandle(r.handle)) continue;
      if (classifyWeb3Purity({ handle: r.handle, bio: r.bio }).web3Purity === 0) continue;
      seen.add(r.handle);
      targets.push({ handle: r.handle, bio: String(r.bio || ''), src: 'team' });
    }
  }
  if (targets.length === 0) return summary;

  // Point-lookup prepared statements & lazy noiseGate: avoid 3 unbounded full-table .all() scans every 5m tick
  const projectExistsStmt = intelDb.prepare(`SELECT 1 FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`);
  const smartAccountMetaStmt = intelDb.prepare(
    `SELECT COALESCE(status, '') AS status, COALESCE(entity_type, '') AS entity_type
     FROM smart_accounts WHERE LOWER(handle) = LOWER(?) LIMIT 1`,
  );
  const insertedThisTick = new Set<string>();
  const isExistingProject = (h: string): boolean => insertedThisTick.has(h) || Boolean(projectExistsStmt.get(h));
  const isRejectedOrPersonalHandle = (h: string): boolean => {
    try {
      const row = smartAccountMetaStmt.get(h) as { status?: string; entity_type?: string } | undefined;
      if (!row) return false;
      if (row.status === 'rejected') return true;
      return row.entity_type === 'community_hunter' || row.entity_type === 'founder_builder' || row.entity_type === 'vc_fund';
    } catch {
      return false;
    }
  };
  let noiseGate: ReturnType<typeof loadCatcherNoiseGateContext> | null = null;
  const getNoiseGate = () => (noiseGate ??= loadCatcherNoiseGateContext(intelDb));
  const PERSONAL_BLOG_DOMAIN_RE =
    /(?:^|\.)(substack\.com|medium\.com|mirror\.xyz|notion\.so|notion\.site|github\.io|linktr\.ee|beacons\.ai|carrd\.co|about\.me|wordpress\.com|blogspot\.com|ghost\.io|paragraph\.xyz|paragraph\.com|linkedin\.com|youtube\.com|youtu\.be|spotify\.com|patreon\.com|gumroad\.com)$|^blog\.|\.blog$|\.me$/i;
  const teamRepo = new ProjectTeamRepository(intelDb);
  const goalRepo = new AgentGoalRepository(intelDb);
  const upsertFounderGraph = intelDb.prepare(
    `INSERT INTO compounding_founder_graph (founder_key, project_handle, relation_type, evidence_json, first_seen_at, updated_at)
     VALUES (?, ?, 'founder_bio_link', ?, ?, ?)
     ON CONFLICT(founder_key, project_handle, relation_type) DO UPDATE SET evidence_json = excluded.evidence_json, updated_at = excluded.updated_at`,
  );
  const fetcher = new XFetcher({
    fxBase: opts.env?.FX_API_BASE || undefined,
    twitterApiIoKey: opts.env?.TWITTERAPI_IO_KEY || '',
    fetchFn: opts.fetchFn,
    nowFn: opts.nowFn,
    minGapMs: opts.minGapMs ?? (opts.fetchFn ? 0 : 350),
  });

  let fxAttempted = 0;
  let fxSucceeded = 0;
  let fxNotFoundCount = 0;
  let lastFxError = '';

  for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
    const t = targets[tIdx]!;
    if (tIdx > 0) await yieldToEventLoop();
    try {
      const res = await fetcher.fetchProfile(t.handle);
      fxAttempted += 1;
      if (!res.ok) {
        if (isFxNotFoundError(res.error_code, res.error)) fxNotFoundCount += 1;
        lastFxError = `${res.error_code || ''}:${res.error || ''}`.slice(0, 160);
        if (RATE_LIMIT_RE.test(String(res.error || ''))) {
          summary.rateLimited = true;
          summary.errors.push(`${t.handle}:${res.error}`);
          break;
        }
        if (t.src === 'smart') {
          recordSmartAccountScanOutcome(intelDb, t.handle, false, String(res.error || ''), nowIso, 'last_bio_scanned_at');
        } else {
          intelDb.prepare(`UPDATE project_team_members SET updated_at = ? WHERE LOWER(person_handle) = LOWER(?)`).run(nowIso, t.handle);
        }
        summary.checkedProfiles.push(t.handle);
        if (res.error) summary.errors.push(`${t.handle}:${res.error}`);
        continue;
      }

      fxSucceeded += 1;
      summary.checkedProfiles.push(t.handle);
      const profile = res.data?.profile;
      if (!profile) continue;

      const freshBio = String(profile.bio || '').trim();
      const freshWebsite = String(profile.website || '').trim();
      const oldBio = t.bio.trim();
      const prevWebRow = intelDb
        .prepare(`SELECT new_val FROM profile_changes WHERE LOWER(project_handle) = LOWER(?) AND field_name = 'website' ORDER BY id DESC LIMIT 1`)
        .get(t.handle) as { new_val?: string } | undefined;
      const oldWebsite = String(prevWebRow?.new_val ?? '').trim();

      if (t.src === 'smart') {
        intelDb.prepare(`UPDATE smart_accounts SET bio = ?, last_bio_scanned_at = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?)`).run(freshBio, nowIso, nowIso, t.handle);
        recordSmartAccountScanOutcome(intelDb, t.handle, true, '', nowIso, 'last_bio_scanned_at');
      } else {
        intelDb.prepare(`UPDATE project_team_members SET bio = ?, updated_at = ? WHERE LOWER(person_handle) = LOWER(?)`).run(freshBio, nowIso, t.handle);
      }
      const bioChanged = Boolean(freshBio) && !isCosmeticBioDiff(oldBio, freshBio);
      const webChanged =
        Boolean(freshWebsite) && canonicalizeUrlForDiff(freshWebsite) !== canonicalizeUrlForDiff(oldWebsite);
      if (!bioChanged && !webChanged) continue; // 0ms canonical diff -> 0 Token!

      const knownProjectHandles = (
        intelDb.prepare(`SELECT LOWER(project_handle) AS h FROM project_team_members WHERE LOWER(person_handle) = LOWER(?)`).all(t.handle) as Array<{ h: string }>
      ).map((r) => r.h);
      const bioInput: BioDiffInput = {
        founderHandle: t.handle, founderName: profile.name || undefined,
        oldBio, newBio: freshBio, oldWebsite, newWebsite: freshWebsite, knownProjectHandles,
      };
      let cls: BioDiffOutput;
      try {
        cls = opts.brain?.classifyFounderBioChange
          ? await opts.brain.classifyFounderBioChange(bioInput)
          : classifyFounderBioDeterministic(bioInput);
      } catch {
        cls = classifyFounderBioDeterministic(bioInput);
      }

      const isStrong = cls.verdict === 'new_project_handle' || cls.verdict === 'stealth_signal' ? 1 : 0;
      if (bioChanged) {
        intelDb.prepare(`INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at) VALUES (?, 'bio', ?, ?, ?, ?)`).run(t.handle, oldBio, freshBio, isStrong, nowIso);
      }
      if (webChanged) {
        intelDb.prepare(`INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at) VALUES (?, 'website', ?, ?, ?, ?)`).run(t.handle, oldWebsite, freshWebsite, cls.verdict === 'new_project_handle' ? 1 : 0, nowIso);
      }
      summary.bioChangesLogged += 1;

      const teamRole = mapRoleLabelToTeamRole(cls.roleLabelZh);
      if (cls.verdict === 'new_project_handle') {
        // Iron Law 1: NEVER guess X handles from website domain prefixes; accept ONLY explicit @handle mentions.
        const candidates: Array<{ handle: string; websiteUrl: string }> = [];
        const candSeen = new Set<string>();
        const primaryWeb = cls.discoveredDomains[0] ? `https://${cls.discoveredDomains[0]}` : freshWebsite;
        for (const rawH of cls.discoveredHandles) {
          const h = extractHandleString(rawH);
          if (h && h !== t.handle && !HARD_INFRA_HANDLES.has(h) && !isRejectedOrPersonalHandle(h) && !candSeen.has(h)) {
            candSeen.add(h); candidates.push({ handle: h, websiteUrl: PERSONAL_BLOG_DOMAIN_RE.test(primaryWeb.replace(/^https?:\/\//i, '').split('/')[0] || '') ? '' : primaryWeb });
          }
        }
        for (const item of candidates) {
          if (
            !isExistingProject(item.handle) &&
            !hasExistingProjectForDomain(intelDb, item.websiteUrl) &&
            !checkCatcherNoiseGate(getNoiseGate(), { handle: item.handle, text: freshBio }).suppress
          ) {
            const allowAiTask =
              !isGateActiveForDb(intelDb) ||
              opts.env?.AI_BIO_CASCADE_ENABLED === '1' ||
              countDistinctSmartResonance(intelDb, item.handle) >= 2;
            const queued = queueBioCascadeCandidate(intelDb, insertedThisTick, {
              handle: item.handle, discoverer: t.handle, websiteUrl: item.websiteUrl,
              roleLabelZh: cls.roleLabelZh, rationaleZh: cls.rationaleZh, freshBio, nowIso, allowAiTask,
            });
            if (queued) { summary.tasksEnqueued += 1; summary.discovered.push(item.handle); }
          }
          teamRepo.upsertMember({
            projectHandle: item.handle, personHandle: t.handle, displayName: profile.name || t.handle,
            role: teamRole, roleLabelZh: cls.roleLabelZh || undefined, bio: freshBio, followers: profile.followers || 0,
            confidence: 78, source: 'founder_bio_watch', evidenceUrl: `https://x.com/${t.handle}`, nowIso,
          });
          upsertFounderGraph.run(t.handle, item.handle, JSON.stringify({ role_label_zh: cls.roleLabelZh, rationale_zh: cls.rationaleZh, website_url: item.websiteUrl }), nowIso, nowIso);
        }
      } else if (cls.verdict === 'stealth_signal') {
        if (earlyTeaserEnabled) {
          goalRepo.scheduleGoal({
            dedupKey: `founder_stealth:${t.handle}:${nowIso.slice(0, 10)}`, goalType: 'teaser_followup', targetHandle: t.handle,
            priority: 82, maxAttempts: 4, scheduledFor: new Date(nowMs + 24 * 3600_000).toISOString(),
            payload: { trigger: 'founder_bio_stealth', founder_handle: t.handle, new_bio: freshBio.slice(0, 240), rationale_zh: cls.rationaleZh },
            createdBy: 'founder_bio_watch', nowIso,
          });
        }
        summary.stealthSignals.push(t.handle);
      } else if (cls.verdict === 'role_update') {
        for (const projHandle of knownProjectHandles) {
          teamRepo.upsertMember({
            projectHandle: projHandle, personHandle: t.handle, displayName: profile.name || t.handle,
            role: teamRole, roleLabelZh: cls.roleLabelZh || undefined, bio: freshBio, followers: profile.followers || 0,
            confidence: 70, source: 'founder_bio_watch', evidenceUrl: `https://x.com/${t.handle}`, nowIso,
          });
        }
        summary.roleUpdates += 1;
      }
    } catch (err) {
      summary.errors.push(`${t.handle}:${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (fxAttempted > 0) {
    try {
      recordFxOutageOrHeal(intelDb, {
        sourceJob: 'founder_bio_watch',
        attempted: fxAttempted,
        succeeded: fxSucceeded,
        fxNotFoundCount,
        sampleError: lastFxError,
        nowIso,
      });
    } catch { /* ignore minimal test schema */ }
  }
  return summary;
}
