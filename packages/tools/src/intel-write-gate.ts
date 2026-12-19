/**
 * IntelWriteGate — THE ONLY authorized write gateway to `intel.db`.
 * Enforces Zod validation, verified `evidence_ref` binding (D1),
 * `PerEntityWriteMutex` + `version` optimistic locking (D2), and milestone invariants.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { MATURE_PROTOCOL_FOLLOWER_FLOOR, evaluatePreTgePurityGate, isNonProtocolEntityKind, isPersonalOrNonPlayableAccount, isSyntheticPlaceholderHandle, normalizeIndependentLaunchpadFlag, normalizeIsoTimestamp, normalizeIsoTimestampOrEmpty, resolveEffectiveFollowers } from '@reson/core';
import { applyOptionalDossierAndV3Fields } from './v3-launchpad-eligibility.js';
import { ensureMatureEntityRegistryTable, evaluateAndRegisterMatureWriteGate } from './mature-entity-registry.js';
import {
  IntelMemoryRepository, OptimisticLockError, PerEntityWriteMutex, applyWave13IntelMigrations, applyWave20IntelMigrations, applyWave22IntelMigrations, applyWave23IntelMigrations, upsertFtsDocument, withTransaction, type ProjectMemoryRecord,
} from '@reson/db';
import { normHandle, okResult, errResult, type ToolResult } from './types.js';
import { detectMilestoneTransitions, detectProjectTransitions, recordProjectTransitionSafe } from './transition-recorder.js';
import { enforceProjectMilestoneCap, extractRootDomainFromUrl, findSemanticDuplicateStageKey, isDatelessSloganMilestone, retireLegacyEventMilestones, sanitizeProjectChainLabel, sanitizeProjectWebsiteUrl, type MilestoneCandidateLike } from './pod3-dossier-hygiene.js';
import { CreateAgentTaskInputSchema, ReportAgentIssueInputSchema, UpdateAgentTaskInputSchema, UpsertProjectInputSchema, WriteEntityLinkInputSchema, WriteMilestoneInputSchema, WriteOpportunityInputSchema, WriteProjectMemoryInputSchema, WriteWarroomSitrepInputSchema } from './intel-write-schemas.js';

export * from './intel-write-schemas.js';

export class IntelWriteGate {
  private readonly db: DatabaseSync;
  readonly memoryRepo: IntelMemoryRepository;
  readonly mutex: PerEntityWriteMutex;

  constructor(intelDb: DatabaseSync, mutex = new PerEntityWriteMutex()) {
    this.db = intelDb;
    this.mutex = mutex;
    applyWave13IntelMigrations(intelDb); applyWave20IntelMigrations(intelDb); applyWave22IntelMigrations(intelDb); applyWave23IntelMigrations(intelDb); ensureMatureEntityRegistryTable(intelDb);
    this.memoryRepo = new IntelMemoryRepository(intelDb, mutex);
  }

  private ensureProjectStub(handle: string, chainSlug: string, nowIso: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO projects (handle, display_name, chain_slug, first_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(handle, handle, chainSlug, nowIso, nowIso, nowIso);
  }

  async writeProjectMemory(rawInput: unknown): Promise<ToolResult<ProjectMemoryRecord>> {
    const parsed = WriteProjectMemoryInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const input = parsed.data;
    const handle = normHandle(input.project_handle);
    if (!handle) return errResult('INVALID_HANDLE', 'Invalid project_handle');
    const nowIso = input.now_iso || new Date().toISOString();
    this.ensureProjectStub(handle, input.chain_slug || '', nowIso);

    try {
      const patch = {
        summaryZh: input.summary_zh,
        summaryEn: input.summary_en,
        livingDocPatch: input.living_doc_patch,
        provenancePatch: input.provenance_patch,
        evidenceRefs: input.evidence_ref as Array<Record<string, unknown>>,
        updatedByAgent: input.updated_by_agent,
        changeNote: input.change_note,
        chainSlug: input.chain_slug,
        nowIso,
      };
      const record = input.merge_on_conflict
        ? await this.memoryRepo.mergeProjectMemory(handle, () => patch)
        : await this.memoryRepo.writeWithOptimisticLock(handle, input.expected_version, patch);
      return okResult(record, []);
    } catch (err) {
      if (err instanceof OptimisticLockError) return errResult('OPTIMISTIC_LOCK_CONFLICT', err.message);
      return errResult('WRITE_GATE_DB_ERROR', String((err as Error)?.message || err));
    }
  }

  async upsertProject(rawInput: unknown): Promise<ToolResult<{ handle: string; version: number }>> {
    const parsed = UpsertProjectInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const input = parsed.data;
    const handle = normHandle(input.handle);
    if (!handle) return errResult('INVALID_HANDLE', 'Invalid project handle');
    const nowIso = input.now_iso || new Date().toISOString();

    const result = await this.mutex.withLock(handle, () =>
      withTransaction(this.db, () => {
        const existing = this.db
          .prepare('SELECT version, pool_tier, grade, current_followers, first_seen_followers, COALESCE(is_old_protocol_whitelist, 0) AS is_old_protocol_whitelist FROM projects WHERE handle = ?')
          .get(handle) as { version?: number; pool_tier?: string; grade?: string; current_followers?: number | null; first_seen_followers?: number | null; is_old_protocol_whitelist?: number } | undefined;
        const nextVersion = Number(existing?.version ?? 0) + 1;
        const curFollowers = input.current_followers ?? null;
        const firstFollowers = input.first_seen_followers ?? curFollowers ?? null;
        const effectiveFollowers = Math.max(resolveEffectiveFollowers(curFollowers, firstFollowers), resolveEffectiveFollowers(existing?.current_followers ?? null, existing?.first_seen_followers ?? null));
        const normalizedKind = effectiveFollowers >= MATURE_PROTOCOL_FOLLOWER_FLOOR && input.opportunity_kind === 'new_project' ? 'old_protocol_play' : input.opportunity_kind;
        const purity = evaluatePreTgePurityGate({
          handle, tokenStatus: input.token_status ?? null, campaignGen: input.campaign_gen ?? null,
          sectorNarrative: input.sector_narrative, accountCreatedAt: input.account_created_at,
          poolTier: input.pool_tier, opportunityKind: normalizedKind, followers: effectiveFollowers,
          isOldProtocolWhitelist: Number(existing?.is_old_protocol_whitelist || 0) === 1,
          oneLinerZh: input.one_liner_zh, oneLinerEn: input.one_liner_en, whyWorthZh: input.why_worth_zh, whyWorthEn: input.why_worth_en,
          howToPlayZh: input.how_to_play_zh, howToPlayEn: input.how_to_play_en, riskNoteZh: input.risk_note_zh, riskNoteEn: input.risk_note_en,
          campaignPhaseZh: input.campaign_phase_zh, campaignSummaryZh: input.campaign_summary_zh,
        });
        const keepTracked = existing?.pool_tier === 'tracked';
        let effectivePoolTier = !purity.allowInMainDiscover ? (keepTracked ? (input.pool_tier === 'featured' ? 'tracked' : input.pool_tier) : purity.enforcedPoolTier) : input.pool_tier;
        let effectiveGrade = input.grade;
        const effectiveKind = purity.enforcedOpportunityKind || normalizedKind;
        const effectivePoolReasonZh = !purity.allowInMainDiscover && !keepTracked ? (input.pool_reason_zh || purity.reasonZh) : input.pool_reason_zh;
        const effectivePoolReasonEn = !purity.allowInMainDiscover && !keepTracked ? (input.pool_reason_en || purity.reasonEn) : input.pool_reason_en;
        const isSynthetic = isSyntheticPlaceholderHandle({ handle, display_name: input.display_name, website_url: input.website_url, entity_kind: input.entity_kind, sector_narrative: input.sector_narrative, one_liner_zh: input.one_liner_zh, one_liner_en: input.one_liner_en, risk_note_zh: input.risk_note_zh, risk_note_en: input.risk_note_en, pool_reason_zh: effectivePoolReasonZh, current_followers: curFollowers, first_seen_followers: firstFollowers, avatar_url: input.avatar_url });
        const entityKindVal = isSynthetic ? 'synthetic_placeholder' : (input.entity_kind ? String(input.entity_kind).trim().toLowerCase() : null);
        const affiliatedVal = String(input.affiliated_project_handle || '').trim().replace(/^@+/, '').toLowerCase();
        const indLaunchpadVal = normalizeIndependentLaunchpadFlag(input.is_independent_launchpad);
        const isNonCryptoGeneric = input.sector_narrative === 'non_crypto_or_personal' || /泛科技|非加密|纯\s*Web2|无\s*Web3\s*参与|non[-_\s]?crypto/i.test(`${effectivePoolReasonZh} ${input.one_liner_zh}`);
        const isPersonalNonPlayable = isPersonalOrNonPlayableAccount({ handle, display_name: input.display_name, website_url: input.website_url, entity_kind: entityKindVal, sector_narrative: input.sector_narrative, one_liner_zh: input.one_liner_zh, one_liner_en: input.one_liner_en, risk_note_zh: input.risk_note_zh, risk_note_en: input.risk_note_en, pool_reason_zh: effectivePoolReasonZh, pool_reason_en: effectivePoolReasonEn });
        if (isSynthetic || isNonProtocolEntityKind(entityKindVal) || (effectivePoolTier === 'archived' && isNonCryptoGeneric) || (!keepTracked && isPersonalNonPlayable)) { effectivePoolTier = 'dropped'; effectiveGrade = 'REJECT'; }
        const matVerdict = !keepTracked && effectivePoolTier !== 'dropped' ? evaluateAndRegisterMatureWriteGate(this.db, { handle, followers: effectiveFollowers, accountCreatedAt: input.account_created_at, tokenStatus: input.token_status ?? null, grade: effectiveGrade, poolTier: effectivePoolTier, opportunityKind: effectiveKind, oneLiner: input.one_liner_zh || input.one_liner_en, campaignPhase: input.campaign_phase_zh, campaignSummary: input.campaign_summary_zh, howToPlay: input.how_to_play_zh || input.how_to_play_en, coreRisk: input.risk_note_zh, isOldProtocolWhitelist: Number(existing?.is_old_protocol_whitelist || 0) === 1 }, nowIso) : null;
        if (matVerdict?.action === 'drop_mature_noise') { effectivePoolTier = 'dropped'; effectiveGrade = 'REJECT'; }
        const sigScore = input.signal_score ?? 0;
        const cleanWebsiteUrl = sanitizeProjectWebsiteUrl(input.website_url);
        const resolvedRootDomain = input.canonical_root_domain || (cleanWebsiteUrl ? extractRootDomainFromUrl(cleanWebsiteUrl) : '');
        const { chain_slug: cleanChainSlug, chain_label: cleanChainLabel } = sanitizeProjectChainLabel(input.chain_label, input.chain_slug);
        this.db
          .prepare(
            `INSERT INTO projects (
              handle, display_name, avatar_url, pool_tier, grade, opportunity_kind,
              chain_slug, chain_label, sector_narrative,
              one_liner_zh, one_liner_en, why_worth_zh, why_worth_en,
              how_to_play_zh, how_to_play_en, risk_note_zh, risk_note_en,
              website_url, canonical_root_domain, frontend_fingerprint, docs_url, github_url,
              contract_address, contract_chain, tg_channel_url, health_status, confidence,
              signal_score, first_seen_followers, current_followers, account_created_at,
              campaign_phase_zh, campaign_phase_en, campaign_summary_zh, campaign_summary_en,
              pool_reason_zh, pool_reason_en, token_status, campaign_gen, entity_kind, affiliated_project_handle, is_independent_launchpad,
              first_seen_at, version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(handle) DO UPDATE SET
              display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE projects.display_name END,
              avatar_url = CASE WHEN excluded.avatar_url != '' THEN excluded.avatar_url ELSE projects.avatar_url END,
              pool_tier = excluded.pool_tier, grade = excluded.grade, opportunity_kind = excluded.opportunity_kind,
              zombie_flagged_at = CASE WHEN excluded.pool_tier IN ('observation', 'featured', 'tracked') THEN '' ELSE projects.zombie_flagged_at END,
              chain_slug = CASE WHEN excluded.chain_slug != '' THEN excluded.chain_slug ELSE projects.chain_slug END,
              chain_label = CASE WHEN excluded.chain_label != '' THEN excluded.chain_label ELSE projects.chain_label END,
              sector_narrative = CASE WHEN excluded.sector_narrative != '' THEN excluded.sector_narrative ELSE projects.sector_narrative END,
              one_liner_zh = excluded.one_liner_zh, one_liner_en = excluded.one_liner_en,
              why_worth_zh = CASE WHEN excluded.why_worth_zh != '' THEN excluded.why_worth_zh ELSE projects.why_worth_zh END,
              why_worth_en = CASE WHEN excluded.why_worth_en != '' THEN excluded.why_worth_en ELSE projects.why_worth_en END,
              how_to_play_zh = CASE WHEN excluded.how_to_play_zh != '' THEN excluded.how_to_play_zh ELSE projects.how_to_play_zh END,
              how_to_play_en = CASE WHEN excluded.how_to_play_en != '' THEN excluded.how_to_play_en ELSE projects.how_to_play_en END,
              risk_note_zh = CASE WHEN excluded.risk_note_zh != '' THEN excluded.risk_note_zh ELSE projects.risk_note_zh END,
              risk_note_en = CASE WHEN excluded.risk_note_en != '' THEN excluded.risk_note_en ELSE projects.risk_note_en END,
              website_url = CASE WHEN excluded.website_url != '' THEN excluded.website_url ELSE projects.website_url END,
              canonical_root_domain = CASE WHEN projects.canonical_root_domain = '' THEN excluded.canonical_root_domain ELSE projects.canonical_root_domain END,
              frontend_fingerprint = CASE WHEN excluded.frontend_fingerprint != '' THEN excluded.frontend_fingerprint ELSE projects.frontend_fingerprint END,
              docs_url = CASE WHEN excluded.docs_url != '' THEN excluded.docs_url ELSE projects.docs_url END,
              github_url = CASE WHEN excluded.github_url != '' THEN excluded.github_url ELSE projects.github_url END,
              contract_address = CASE WHEN excluded.contract_address != '' THEN excluded.contract_address ELSE projects.contract_address END,
              contract_chain = CASE WHEN excluded.contract_chain != '' THEN excluded.contract_chain ELSE projects.contract_chain END,
              tg_channel_url = CASE WHEN excluded.tg_channel_url != '' THEN excluded.tg_channel_url ELSE projects.tg_channel_url END,
              health_status = excluded.health_status, confidence = excluded.confidence,
              signal_score = CASE WHEN excluded.signal_score IS NOT NULL AND excluded.signal_score > 0 THEN excluded.signal_score ELSE projects.signal_score END,
              first_seen_followers = COALESCE(NULLIF(projects.first_seen_followers, 0), NULLIF(excluded.first_seen_followers, 0), NULLIF(excluded.current_followers, 0)),
              current_followers = CASE WHEN excluded.current_followers IS NOT NULL AND excluded.current_followers > 0 THEN excluded.current_followers ELSE projects.current_followers END,
              account_created_at = CASE WHEN projects.account_created_at = '' AND excluded.account_created_at != '' THEN excluded.account_created_at ELSE projects.account_created_at END,
              campaign_phase_zh = CASE WHEN excluded.campaign_phase_zh != '' THEN excluded.campaign_phase_zh ELSE projects.campaign_phase_zh END,
              campaign_phase_en = CASE WHEN excluded.campaign_phase_en != '' THEN excluded.campaign_phase_en ELSE projects.campaign_phase_en END,
              campaign_summary_zh = CASE WHEN excluded.campaign_summary_zh != '' THEN excluded.campaign_summary_zh ELSE projects.campaign_summary_zh END,
              campaign_summary_en = CASE WHEN excluded.campaign_summary_en != '' THEN excluded.campaign_summary_en ELSE projects.campaign_summary_en END,
              pool_reason_zh = CASE WHEN excluded.pool_reason_zh != '' THEN excluded.pool_reason_zh ELSE projects.pool_reason_zh END,
              pool_reason_en = CASE WHEN excluded.pool_reason_en != '' THEN excluded.pool_reason_en ELSE projects.pool_reason_en END,
              token_status = excluded.token_status, campaign_gen = excluded.campaign_gen,
              entity_kind = COALESCE(excluded.entity_kind, projects.entity_kind),
              affiliated_project_handle = CASE WHEN excluded.affiliated_project_handle != '' THEN excluded.affiliated_project_handle ELSE projects.affiliated_project_handle END,
              is_independent_launchpad = COALESCE(excluded.is_independent_launchpad, projects.is_independent_launchpad),
              version = ?, updated_at = excluded.updated_at`
          )
          .run(
            handle, input.display_name || handle, input.avatar_url, effectivePoolTier, effectiveGrade, effectiveKind,
            cleanChainSlug, cleanChainLabel, input.sector_narrative,
            input.one_liner_zh, input.one_liner_en, input.why_worth_zh, input.why_worth_en,
            input.how_to_play_zh, input.how_to_play_en, input.risk_note_zh, input.risk_note_en,
            cleanWebsiteUrl, resolvedRootDomain, input.frontend_fingerprint, input.docs_url, input.github_url,
            input.contract_address, input.contract_chain, input.tg_channel_url, input.health_status, input.confidence,
            sigScore, firstFollowers, curFollowers, normalizeIsoTimestampOrEmpty(input.account_created_at, input.account_created_at),
            input.campaign_phase_zh, input.campaign_phase_en, input.campaign_summary_zh, input.campaign_summary_en,
            effectivePoolReasonZh, effectivePoolReasonEn, purity.effectiveTokenStatus, purity.effectiveCampaignGen,
            entityKindVal, affiliatedVal, indLaunchpadVal, nowIso, nextVersion, nowIso, nowIso, nextVersion
          );
        applyOptionalDossierAndV3Fields(this.db, handle, { stage: input.stage, launch_timing_status: input.launch_timing_status, token_status: purity.effectiveTokenStatus, window_text_zh: input.window_text_zh, cost_breakdown_json: input.cost_breakdown_json, veto_badges_json: input.veto_badges_json, last_researched_at: input.last_researched_at, sector_narrative: input.sector_narrative, is_independent_launchpad: indLaunchpadVal }, nowIso);

        const firstEv = input.evidence_ref[0] as { source_url?: string; url?: string } | undefined;
        for (const tr of detectProjectTransitions(existing, {
          handle, pool_tier: effectivePoolTier, grade: effectiveGrade,
          pool_reason_zh: effectivePoolReasonZh, pool_reason_en: effectivePoolReasonEn,
          source_url: firstEv?.source_url || firstEv?.url || '', created_at: nowIso,
        })) {
          recordProjectTransitionSafe(this.db, tr);
        }

        upsertFtsDocument(this.db, {
          docId: `project:${handle}`, docType: 'project', projectHandle: handle, chainSlug: input.chain_slug,
          title: `${input.display_name || handle} (${handle})`,
          body: `${input.one_liner_zh}\n${input.one_liner_en}\n${input.how_to_play_zh}\n${input.how_to_play_en}`,
        });
        return { handle, version: nextVersion };
      })
    );
    return okResult(result, []);
  }

  async writeOpportunity(rawInput: unknown): Promise<ToolResult<{ id: string; project_handle: string }>> {
    const parsed = WriteOpportunityInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const input = parsed.data;
    const handle = normHandle(input.project_handle);
    if (!handle) return errResult('INVALID_HANDLE', 'Invalid project_handle');
    const id = input.id || `opp_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    const pubIso = input.published_at || nowIso;

    await this.mutex.withLock(handle, () =>
      withTransaction(this.db, () => {
        this.ensureProjectStub(handle, input.chain_slug, nowIso);
        this.db
          .prepare(
            `INSERT INTO opportunities (
              id, project_handle, kind, title_zh, title_en, summary_zh, summary_en,
              action_url, source_tweet_url, chain_slug, grade, pool_tier, signal_score,
              is_security_alert, strip_external_links, evidence_refs_json, published_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              title_zh = excluded.title_zh, title_en = excluded.title_en,
              summary_zh = excluded.summary_zh, summary_en = excluded.summary_en,
              evidence_refs_json = excluded.evidence_refs_json, updated_at = excluded.updated_at`
          )
          .run(
            id, handle, input.kind, input.title_zh, input.title_en, input.summary_zh, input.summary_en,
            input.action_url, input.source_tweet_url, input.chain_slug, input.grade, input.pool_tier, input.signal_score,
            input.is_security_alert ? 1 : 0, input.strip_external_links ? 1 : 0, JSON.stringify(input.evidence_ref),
            pubIso, nowIso, nowIso
          );
        upsertFtsDocument(this.db, {
          docId: `opportunity:${id}`, docType: 'opportunity', projectHandle: handle, chainSlug: input.chain_slug,
          title: `${input.title_zh} | ${input.title_en}`, body: `${input.summary_zh}\n${input.summary_en}`,
        });
      })
    );
    return okResult({ id, project_handle: handle }, []);
  }

  async writeMilestone(rawInput: unknown): Promise<ToolResult<{ project_handle: string; stage_key: string; status: string; skipped?: boolean; skip_reason?: string }>> {
    const parsed = WriteMilestoneInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    const input = parsed.data;
    const handle = normHandle(input.project_handle);
    if (!handle) return errResult('INVALID_HANDLE', 'Invalid project_handle');
    const isDatelessTba = String(input.status || '').trim().toLowerCase() === 'tba' && !String(input.starts_at || '').trim() && !String(input.ends_at || '').trim();
    if (isDatelessSloganMilestone(input) || isDatelessTba) {
      return okResult({ project_handle: handle, stage_key: input.stage_key, status: input.status, skipped: true, skip_reason: isDatelessTba ? 'dateless_tba_milestone' : 'dateless_slogan_milestone' }, []);
    }
    const nowIso = input.now_iso || new Date().toISOString();

    let effectiveStageKey = input.stage_key;
    await this.mutex.withLock(handle, () =>
      withTransaction(this.db, () => {
        this.ensureProjectStub(handle, '', nowIso);
        const openRows = this.db
          .prepare("SELECT stage_key, stage_name_zh, stage_name_en, starts_at, ends_at, status FROM project_milestones WHERE project_handle = ? AND status != 'ended'")
          .all(handle) as unknown as MilestoneCandidateLike[];
        effectiveStageKey = findSemanticDuplicateStageKey(openRows, input) || input.stage_key;
        const prevMs = this.db
          .prepare('SELECT stage_key, starts_at, ends_at, status, stage_name_zh FROM project_milestones WHERE project_handle = ? AND stage_key = ?')
          .get(handle, effectiveStageKey) as { stage_key?: string; starts_at?: string | null; ends_at?: string | null; status?: string; stage_name_zh?: string } | undefined;
        this.db
          .prepare(
            `INSERT INTO project_milestones (
              project_handle, stage_key, stage_name_zh, stage_name_en,
              starts_at, ends_at, previous_starts_at, time_label_zh, time_label_en,
              status, milestone_kind, progress_text_zh, progress_text_en, change_note_zh, change_note_en, stage_order,
              entry_url, source, source_url, evidence_ref_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(project_handle, stage_key) DO UPDATE SET
              stage_name_zh = excluded.stage_name_zh, stage_name_en = excluded.stage_name_en,
              previous_starts_at = COALESCE(excluded.previous_starts_at, CASE WHEN project_milestones.starts_at != excluded.starts_at THEN project_milestones.starts_at ELSE project_milestones.previous_starts_at END),
              starts_at = excluded.starts_at, ends_at = excluded.ends_at,
              time_label_zh = excluded.time_label_zh, time_label_en = excluded.time_label_en,
              status = excluded.status, milestone_kind = excluded.milestone_kind,
              progress_text_zh = CASE WHEN excluded.progress_text_zh != '' THEN excluded.progress_text_zh ELSE project_milestones.progress_text_zh END,
              progress_text_en = CASE WHEN excluded.progress_text_en != '' THEN excluded.progress_text_en ELSE project_milestones.progress_text_en END,
              change_note_zh = CASE WHEN excluded.change_note_zh != '' THEN excluded.change_note_zh ELSE project_milestones.change_note_zh END,
              change_note_en = CASE WHEN excluded.change_note_en != '' THEN excluded.change_note_en ELSE project_milestones.change_note_en END,
              stage_order = CASE WHEN excluded.stage_order > 0 THEN excluded.stage_order ELSE project_milestones.stage_order END,
              entry_url = excluded.entry_url, source = excluded.source, source_url = excluded.source_url,
              evidence_ref_json = excluded.evidence_ref_json, updated_at = excluded.updated_at`
          )
          .run(
            handle, effectiveStageKey, input.stage_name_zh, input.stage_name_en,
            normalizeIsoTimestamp(input.starts_at) ?? input.starts_at ?? null, normalizeIsoTimestamp(input.ends_at) ?? input.ends_at ?? null, normalizeIsoTimestamp(input.previous_starts_at) ?? input.previous_starts_at ?? null,
            input.time_label_zh, input.time_label_en, input.status,
            input.milestone_kind, input.progress_text_zh, input.progress_text_en, input.change_note_zh, input.change_note_en, input.stage_order,
            input.entry_url, input.source, input.source_url, JSON.stringify(input.evidence_ref), nowIso, nowIso
          );
        if ((input.starts_at || input.ends_at) && effectiveStageKey.toLowerCase() !== 'legacy_event') {
          retireLegacyEventMilestones(this.db, handle, nowIso);
        }
        enforceProjectMilestoneCap(this.db, handle, 4, nowIso);
        for (const tr of detectMilestoneTransitions(prevMs, {
          project_handle: handle, stage_key: effectiveStageKey, stage_name_zh: input.stage_name_zh,
          stage_name_en: input.stage_name_en, starts_at: input.starts_at ?? null, ends_at: input.ends_at ?? null,
          change_note_zh: input.change_note_zh, change_note_en: input.change_note_en,
          source_url: input.source_url || input.entry_url || '', created_at: nowIso,
        })) {
          recordProjectTransitionSafe(this.db, tr);
        }
      })
    );
    return okResult({ project_handle: handle, stage_key: effectiveStageKey, status: input.status }, []);
  }

  upsertMilestone(rawInput: unknown) { return this.writeMilestone(rawInput); }
  async writeEntityLink(rawInput: unknown): Promise<ToolResult<{ source_handle: string; target_handle: string; link_type: string }>> {
    const parsed = WriteEntityLinkInputSchema.safeParse(rawInput);
    if (!parsed.success) return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;
    const src = normHandle(input.source_handle), dst = normHandle(input.target_handle), nowIso = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO entity_links (source_handle, target_handle, link_type, confidence, evidence_json, discovered_by_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_handle, target_handle, link_type) DO UPDATE SET
         confidence = excluded.confidence, evidence_json = excluded.evidence_json, updated_at = excluded.updated_at`
    ).run(src, dst, input.link_type, input.confidence, JSON.stringify(input.evidence_ref), input.discovered_by_agent, nowIso, nowIso);
    return okResult({ source_handle: src, target_handle: dst, link_type: input.link_type }, []);
  }
  async writeWarroomSitrep(rawInput: unknown): Promise<ToolResult<{ chain_slug: string; generated_at: string }>> {
    const parsed = WriteWarroomSitrepInputSchema.safeParse(rawInput);
    if (!parsed.success) return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;
    const slug = input.chain_slug.toLowerCase(), nowIso = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO warroom_sitreps (chain_slug, summary_zh, summary_en, rankings_json, anomalies_json, blindspots_json, evidence_refs_json, generated_by_agent, generated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(slug, input.summary_zh, input.summary_en, JSON.stringify(input.rankings), JSON.stringify(input.anomalies), JSON.stringify(input.blindspots), JSON.stringify(input.evidence_ref), input.generated_by_agent, nowIso);
    upsertFtsDocument(this.db, {
      docId: `sitrep:${slug}:${nowIso}`, docType: 'sitrep', projectHandle: slug, chainSlug: slug,
      title: `Warroom Sitrep ${slug}`, body: `${input.summary_zh}\n${input.summary_en}`,
    });
    return okResult({ chain_slug: slug, generated_at: nowIso }, []);
  }
  createTask(rawInput: unknown): ToolResult<{ id: string; status: string }> {
    const parsed = CreateAgentTaskInputSchema.safeParse(rawInput);
    if (!parsed.success) return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;
    if (String(input.task_type || '').trim().toLowerCase() === 'spinoff_partner_extract') {
      return errResult('SPINOFF_PERMANENTLY_DISABLED', 'Task type spinoff_partner_extract is permanently disabled in Reson V2.1');
    }
    const id = input.id || `task_${crypto.randomUUID().slice(0, 12)}`, nowIso = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`
    ).run(id, input.task_type, input.assigned_role, normHandle(input.target_handle), input.chain_slug.toLowerCase(), input.priority, input.max_steps, input.timeout_ms, JSON.stringify(input.payload), input.created_by, nowIso);
    return okResult({ id, status: 'queued' }, []);
  }

  updateTask(rawInput: unknown): ToolResult<{ id: string; status: string }> {
    const parsed = UpdateAgentTaskInputSchema.safeParse(rawInput);
    if (!parsed.success) return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;
    const nowIso = new Date().toISOString();
    const res = this.db.prepare(
      `UPDATE agent_tasks
       SET status = ?, steps_used = COALESCE(?, steps_used), result_json = COALESCE(?, result_json), error_text = COALESCE(?, error_text),
           started_at = CASE WHEN ? = 'running' AND started_at = '' THEN ? ELSE started_at END,
           finished_at = CASE WHEN ? IN ('completed', 'failed', 'cancelled') THEN ? ELSE finished_at END
       WHERE id = ?`
    ).run(input.status, input.steps_used ?? null, input.result ? JSON.stringify(input.result) : null, input.error_text ?? null, input.status, nowIso, input.status, nowIso, input.id);
    if (Number(res.changes) === 0) return errResult('TASK_NOT_FOUND', `Task ${input.id} not found`);
    return okResult({ id: input.id, status: input.status }, []);
  }

  reportIssue(rawInput: unknown): ToolResult<{ id: string; severity: string }> {
    const parsed = ReportAgentIssueInputSchema.safeParse(rawInput);
    if (!parsed.success) return errResult('WRITE_GATE_VALIDATION_FAILED', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;
    const id = input.id || `issue_${crypto.randomUUID().slice(0, 12)}`, nowIso = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO agent_issues (id, severity, source_role, category, project_handle, chain_slug, title, detail_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`
    ).run(id, input.severity, input.source_role, input.category, normHandle(input.project_handle), input.chain_slug.toLowerCase(), input.title, JSON.stringify(input.detail), nowIso);
    return okResult({ id, severity: input.severity }, []);
  }
}
