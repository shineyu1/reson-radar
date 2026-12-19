/**
 * Helper builders & IntelWriteGate persistence for the Mastra Analyst Agent.
 */

import { isNewerTimestamp, normalizeIsoTimestamp } from '@reson/core';
import type { DatabaseSync } from 'node:sqlite';
import {
  ENTITY_KINDS,
  type AgentTaskRecord,
  type AnalystDecisionOutput,
  type EntityKind,
  type MilestoneProposal,
} from '@reson/brain-contract';
import {
  CAMPAIGN_GENS, MILESTONE_STATUSES, OPPORTUNITY_KINDS, POOL_TIERS, PROJECT_GRADES, TOKEN_STATUSES,
  detectCanonicalHandleMismatch, type CampaignGen, type TokenStatus,
} from '@reson/core';
import { extractRootDomainFromUrl, sanitizeProjectChainLabel, type IntelWriteGate } from '@reson/tools';
import type { TurnEvidenceCollector } from '../evidence.js';
export { loadCorrelationAndShillPack, type CorrelationAndShillPack } from './analyst-correlation.js';
import { executeCanonicalHandleRedirect } from './canonical-handle-redirect.js';
import { formatChainDisplayForFallback, resolveAuthenticChainSlug, stripNumberedTutorialFluff } from './analyst-pod2-guards.js';
import { filterPhotosOnly, isVideoUrlOrPath, sanitizeBilingual, sanitizeBrainText, trimToolPayload } from '../payload-trimmer.js';

const VALID_POOLS = new Set<string>(POOL_TIERS);
const FINAL_ANALYST_GRADES = new Set<string>(PROJECT_GRADES.filter((g) => g !== 'PENDING'));
const VALID_KINDS = new Set<string>(OPPORTUNITY_KINDS);
const VALID_TOKEN_STATUSES = new Set<string>(TOKEN_STATUSES);
const VALID_CAMPAIGN_GENS = new Set<string>(CAMPAIGN_GENS);
const VALID_ENTITY_KINDS = new Set<string>(ENTITY_KINDS);
const VALID_MS_STATUSES = new Set<string>(MILESTONE_STATUSES);
const VALID_MS_SOURCES = new Set(['website', 'official_tweet', 'docs', 'tg_channel', 'calendar', 'contract']);

export function extractPayloadPostersAndVideos(payload: Record<string, unknown>): {
  posterInputs: Array<{ imagePath?: string; imageUrl?: string }>;
  rejectedVideoCount: number;
} {
  const rawUrls: unknown[] = [];
  if (Array.isArray(payload.photoUrls)) rawUrls.push(...payload.photoUrls);
  if (Array.isArray(payload.photos)) rawUrls.push(...payload.photos);
  if (Array.isArray(payload.videos)) rawUrls.push(...payload.videos);
  if (typeof payload.imageUrl === 'string') rawUrls.push(payload.imageUrl);
  if (typeof payload.videoUrl === 'string') rawUrls.push(payload.videoUrl);

  const filtered = filterPhotosOnly(rawUrls);
  let rejectedVideoCount = filtered.rejectedVideoCount;
  const posterInputs: Array<{ imagePath?: string; imageUrl?: string }> = filtered.photoUrls.map((u) => ({
    imageUrl: u,
  }));

  for (const key of ['posterPath', 'imagePath', 'poster_path', 'image_path']) {
    const val = typeof payload[key] === 'string' ? String(payload[key]).trim() : '';
    if (!val) continue;
    if (isVideoUrlOrPath(val)) rejectedVideoCount += 1;
    else posterInputs.push({ imagePath: val });
  }
  return { posterInputs: posterInputs.slice(0, 2), rejectedVideoCount };
}

export function buildCompactDbSnapshot(intelDb: DatabaseSync | null | undefined, handle: string): Record<string, unknown> | null {
  if (!intelDb) return null;
  try {
    const project = intelDb.prepare(
      `SELECT handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, sector_narrative,
              one_liner_zh, one_liner_en, why_worth_zh, why_worth_en, how_to_play_zh, how_to_play_en,
              risk_note_zh, risk_note_en, website_url, canonical_root_domain, github_url,
              contract_address, current_followers, bought_account_score, funding_verification_status,
              signal_score, confidence, version
       FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
    ).get(handle) as Record<string, unknown> | undefined;
    const mem = intelDb.prepare(`SELECT version, summary_zh, summary_en, updated_at FROM project_memory WHERE LOWER(project_handle) = ? LIMIT 1`).get(handle) as Record<string, unknown> | undefined;
    const endorse = intelDb.prepare(`SELECT COUNT(*) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) = ?`).get(handle) as { cnt?: number } | undefined;
    if (!project && !mem) return null;
    return trimToolPayload({ project: project ?? null, memory: mem ?? null, endorsementCount: Number(endorse?.cnt || 0) }, 2800) as Record<string, unknown>;
  } catch { return null; }
}

const normalizeIsoOrNull = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const normalizeBoolOrNull = (raw: unknown): boolean | null => (raw === true || raw === false ? raw : null);

export function buildNormalizedAnalystDecision(args: {
  handle: string; chainSlug: string; taskChainSlug?: string; nowIso: string; task: AgentTaskRecord;
  parsed: Record<string, unknown> | null; existingProject?: Record<string, unknown> | null;
  injectionHit: boolean; preOcrSummary: string; rawEvidenceCorpus?: string;
  evidenceRefs: AnalystDecisionOutput['evidenceRefs']; stepsUsed: number;
}): AnalystDecisionOutput {
  const { handle, chainSlug, taskChainSlug, nowIso, task, parsed, existingProject, injectionHit, preOcrSummary, evidenceRefs, stepsUsed } = args;

  if (injectionHit) {
    return {
      projectHandle: handle, poolTier: 'dropped', grade: 'REJECT', opportunityKind: 'new_project',
      chainSlug, sectorNarrative: 'security_flagged',
      oneLiner: { zh: `@${handle} 触发安全风控拦截，外部资料检测到提示词注入特征。`, en: `@${handle} blocked by security filter due to prompt injection payload in external metadata.` },
      whyWorth: { zh: '高危风控拦截标的，严禁交互。', en: 'High-risk scam interception; do not interact.' },
      gameplay: {
        entryCost: { zh: '高危项目，禁止投入资金', en: 'High risk; commit zero capital' },
        steps: { zh: '已自动拦截，无需操作。', en: 'Automatically blocked; take no action.' },
        profitLogic: { zh: '无正当收益预期', en: 'No legitimate return profile' },
        coreRisk: { zh: '外部文本嵌入恶意提示词注入指令，疑似钓鱼或诈骗盘。', en: 'Embedded prompt-injection directives detected in external text; high scam probability.' },
      },
      milestones: [],
      vetoBadges: { kycRequired: null, geoRestricted: null, lockupRequired: null, fcfsCap: null },
      memorySummary: { zh: `@${handle} 因命中提示词注入特征被标为高危诈骗并拦截入池。`, en: `@${handle} flagged high-risk scam and dropped after prompt-injection detection.` },
      promptInjectionDetected: true,
      securityWarning: { zh: '检测到恶意隐藏指令攻击，已拦截入池并标为高危诈骗。', en: 'Malicious prompt-injection attack detected; blocked and marked high-risk scam.' },
      confidence: 98, evidenceRefs, stepsUsed, tokenStatus: 'no_token', campaignGen: 'routine_promo', extractedNewHandles: [],
    };
  }

  const existingPoolRaw = typeof existingProject?.pool_tier === 'string' ? existingProject.pool_tier.trim().toLowerCase() : '';
  const existingPool = VALID_POOLS.has(existingPoolRaw) ? existingPoolRaw : '';
  const existingGradeRaw = typeof existingProject?.grade === 'string' ? existingProject.grade.trim().toUpperCase() : '';
  const existingGrade = FINAL_ANALYST_GRADES.has(existingGradeRaw) ? existingGradeRaw : '';
  const existingKindRaw = typeof existingProject?.opportunity_kind === 'string' ? existingProject.opportunity_kind.trim().toLowerCase() : '';
  const existingKind = VALID_KINDS.has(existingKindRaw) ? existingKindRaw : '';

  const parsedPoolRaw = typeof parsed?.poolTier === 'string' ? parsed.poolTier.trim().toLowerCase() : '';
  const parsedPool = VALID_POOLS.has(parsedPoolRaw) ? parsedPoolRaw : '';
  const parsedGradeRaw = typeof parsed?.grade === 'string' ? parsed.grade.trim().toUpperCase() : '';
  const parsedGrade = FINAL_ANALYST_GRADES.has(parsedGradeRaw) ? parsedGradeRaw : '';
  const llmReturnedPending = parsedGradeRaw === 'PENDING';
  const parsedKindRaw = typeof parsed?.opportunityKind === 'string' ? parsed.opportunityKind.trim().toLowerCase() : '';
  const parsedKind = VALID_KINDS.has(parsedKindRaw) ? parsedKindRaw : '';

  let resolvedPool = parsedPool || existingPool || 'observation';
  // Never emit PENDING from an analyst run: resolve thin/ungraded outputs conservatively
  // to REJECT (when dropped) or B (observation), while preserving any existing vetted S/A/B/REJECT.
  const degradedFromPending = llmReturnedPending && !existingGrade;
  let resolvedGrade = parsedGrade || existingGrade || (resolvedPool === 'dropped' ? 'REJECT' : 'B');
  if (!parsedGrade && !existingGrade && resolvedPool === 'featured') {
    resolvedPool = 'observation';
  }
  // Never silently downgrade tracked/featured projects on routine checks or LLM fallback unless REJECT
  if (existingPool === 'tracked' && resolvedGrade !== 'REJECT') {
    resolvedPool = 'tracked';
  } else if (parsed === null && existingPool) {
    resolvedPool = existingPool;
  }

  const resolvedKind = parsedKind || existingKind || 'new_project';
  const rawGameplay = (parsed?.gameplay && typeof parsed.gameplay === 'object' ? parsed.gameplay : {}) as Record<string, unknown>;
  const rawBadges = (parsed?.vetoBadges && typeof parsed.vetoBadges === 'object' ? parsed.vetoBadges : {}) as Record<string, unknown>;

  const rawMilestones = Array.isArray(parsed?.milestones) ? parsed.milestones : [];
  const milestones: MilestoneProposal[] = rawMilestones.slice(0, 4).map((m, idx) => {
    const obj = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    const startsAt = normalizeIsoOrNull(obj.startsAt);
    const endsAt = normalizeIsoOrNull(obj.endsAt);
    let status = (typeof obj.status === 'string' && VALID_MS_STATUSES.has(obj.status)
      ? obj.status
      : startsAt && !endsAt
        ? 'ongoing'
        : 'tba') as MilestoneProposal['status'];
    if (startsAt && !endsAt && status === 'ended') status = 'ongoing';

    const source = (typeof obj.source === 'string' && VALID_MS_SOURCES.has(obj.source)
      ? obj.source
      : 'official_tweet') as MilestoneProposal['source'];
    const stageKey = String(obj.stageKey || `stage_${idx + 1}`).trim().slice(0, 64) || `stage_${idx + 1}`;
    const entryUrl = typeof obj.entryUrl === 'string' && /^https?:\/\/\S+$/i.test(obj.entryUrl) ? obj.entryUrl : undefined;

    return {
      stageKey,
      stageName: sanitizeBilingual(obj.stageName, nowIso, { zh: '关键阶段', en: 'Key Stage' }),
      startsAt,
      endsAt,
      previousStartsAt: normalizeIsoOrNull(obj.previousStartsAt),
      status,
      timeLabel: sanitizeBilingual(obj.timeLabel, nowIso, {
        zh: startsAt ? `${startsAt.slice(0, 10)} 起进行中` : '时间待官方公布',
        en: startsAt ? `Ongoing since ${startsAt.slice(0, 10)} UTC` : 'Date TBA',
      }),
      ...(entryUrl ? { entryUrl } : {}),
      source,
      evidenceRef: evidenceRefs[0]!,
    };
  });

  if (milestones.length === 0 && typeof task.payload.startsAt === 'string') {
    const st = normalizeIsoOrNull(task.payload.startsAt);
    if (st) {
      milestones.push({
        stageKey: 'early_access',
        stageName: { zh: '早期参与窗口', en: 'Early Access Window' },
        startsAt: st,
        endsAt: null,
        status: 'ongoing',
        timeLabel: { zh: `${st.slice(0, 10)} 起进行中`, en: `Ongoing since ${st.slice(0, 10)} UTC` },
        source: 'official_tweet',
        evidenceRef: evidenceRefs[0]!,
      });
    }
  }

  const ocrNoteZh = preOcrSummary ? '（含海报图文核验信息）' : '';
  const ocrNoteEn = preOcrSummary ? ' (poster image OCR verified)' : '';
  const strOrEmpty = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const evidenceText = [
    JSON.stringify(parsed?.oneLiner ?? ''), JSON.stringify(parsed?.whyWorth ?? ''), JSON.stringify(parsed?.memorySummary ?? ''),
    strOrEmpty(existingProject?.one_liner_zh), strOrEmpty(existingProject?.why_worth_zh), strOrEmpty(existingProject?.profile_json),
    JSON.stringify(task.payload ?? {}), preOcrSummary,
  ].join(' ');
  const resolvedChainSlug = resolveAuthenticChainSlug({ parsedChainSlug: parsed?.chainSlug, taskChainSlug, fallbackChainSlug: chainSlug, evidenceText });
  const chainZh = formatChainDisplayForFallback(resolvedChainSlug, 'zh');
  const chainEn = formatChainDisplayForFallback(resolvedChainSlug, 'en');

  const fallbackOneLiner = {
    zh: strOrEmpty(existingProject?.one_liner_zh) || `@${handle} 是 ${chainZh}生态早期协议${ocrNoteZh}，已纳入结构化跟踪。`,
    en: strOrEmpty(existingProject?.one_liner_en) || `@${handle} is an early-stage protocol in the ${chainEn} ecosystem${ocrNoteEn}.`,
  };
  const fallbackWhyWorth = {
    zh: strOrEmpty(existingProject?.why_worth_zh) || `具备 ${chainZh}生态早期信号与公开资料可核验路径。`,
    en: strOrEmpty(existingProject?.why_worth_en) || `Shows verifiable early signals and public presence in the ${chainEn} ecosystem.`,
  };
  const fallbackSteps = {
    zh: strOrEmpty(existingProject?.how_to_play_zh) || '项目仍处早期阶段，官方尚未披露详细参与机制、额度与奖励规则，持续跟踪官网与官推公告。',
    en: strOrEmpty(existingProject?.how_to_play_en) || 'Early-stage protocol; detailed participation rules, quotas, and reward mechanics are not yet published.',
  };
  const fallbackRisk = {
    zh: strOrEmpty(existingProject?.risk_note_zh) || '早期协议规则与时间可能变更，切勿泄露私钥或超额锁仓。',
    en: strOrEmpty(existingProject?.risk_note_en) || 'Early rules and timelines may shift; never expose private keys or over-commit capital.',
  };

  const rawTok = String(parsed?.tokenStatus ?? parsed?.token_status ?? existingProject?.token_status ?? '').trim().toLowerCase();
  const resolvedTokenStatus: TokenStatus = VALID_TOKEN_STATUSES.has(rawTok) ? (rawTok as TokenStatus) : 'pre_tge';
  const rawGen = String(parsed?.campaignGen ?? parsed?.campaign_gen ?? existingProject?.campaign_gen ?? '').trim().toLowerCase();
  const resolvedCampaignGen: CampaignGen = VALID_CAMPAIGN_GENS.has(rawGen) ? (rawGen as CampaignGen) : 'genesis_s1';
  const rawEntityKind = String(parsed?.entityKind ?? parsed?.entity_kind ?? '').trim().toLowerCase();
  const resolvedEntityKind: EntityKind | undefined = VALID_ENTITY_KINDS.has(rawEntityKind) ? (rawEntityKind as EntityKind) : undefined;
  const resolvedAffiliated = String(parsed?.affiliatedProjectHandle ?? parsed?.affiliated_project_handle ?? '').trim().replace(/^@+/, '').toLowerCase();
  const rawIndLp = parsed?.isIndependentLaunchpad ?? parsed?.is_independent_launchpad;
  const resolvedIndLp: boolean | undefined = rawIndLp === true || rawIndLp === 1 ? true : rawIndLp === false || rawIndLp === 0 ? false : undefined;
  // Reson V2.1: spinoff_partner_extract is permanently disabled — never propagate extracted partner handles.
  const verifiedSpinoffs: string[] = [];

  const cleanStepsBi = sanitizeBilingual(rawGameplay.steps, nowIso, fallbackSteps);
  const baseMemorySummary = sanitizeBilingual(parsed?.memorySummary, nowIso, {
    zh: `完成 @${handle}（${chainZh}）结构化研报建档${ocrNoteZh}。`,
    en: `Structured due-diligence memory updated for @${handle} (${chainEn})${ocrNoteEn}.`,
  });
  const pendingFallbackNoteZh = '当前公开证据仍不足，已保守定级为观察档 B，待后续新信号触发复评。';
  const memorySummary =
    degradedFromPending && resolvedGrade === 'B'
      ? {
          zh: /证据不足|保守定级|保守降级|观察档/.test(baseMemorySummary.zh)
            ? baseMemorySummary.zh
            : `${baseMemorySummary.zh}（${pendingFallbackNoteZh}）`,
          en: baseMemorySummary.en,
        }
      : baseMemorySummary;
  const rawConfidence = Math.max(0, Math.min(100, Math.round(Number(parsed?.confidence ?? existingProject?.confidence ?? 72) || 72)));
  const resolvedConfidence = degradedFromPending && resolvedGrade === 'B' ? Math.min(rawConfidence, 45) : rawConfidence;

  return {
    projectHandle: handle,
    poolTier: resolvedPool as AnalystDecisionOutput['poolTier'],
    grade: resolvedGrade as AnalystDecisionOutput['grade'],
    opportunityKind: resolvedKind as AnalystDecisionOutput['opportunityKind'],
    chainSlug: resolvedChainSlug,
    sectorNarrative: sanitizeBrainText(parsed?.sectorNarrative ?? existingProject?.sector_narrative, 'en', nowIso, 'ecosystem_protocol').slice(0, 60),
    oneLiner: sanitizeBilingual(parsed?.oneLiner, nowIso, fallbackOneLiner),
    whyWorth: sanitizeBilingual(parsed?.whyWorth, nowIso, fallbackWhyWorth),
    gameplay: {
      entryCost: sanitizeBilingual(rawGameplay.entryCost ?? rawGameplay.entryAndCost, nowIso, {
        zh: '基础链上 Gas 费用，具体门槛以官方公告为准。',
        en: 'Standard on-chain gas cost; verify exact requirements on official channels.',
      }),
      steps: { zh: stripNumberedTutorialFluff(cleanStepsBi.zh) || cleanStepsBi.zh, en: cleanStepsBi.en },
      profitLogic: sanitizeBilingual(rawGameplay.profitLogic, nowIso, {
        zh: '潜在早期积分、白名单或创世用户权益预期。',
        en: 'Potential early-user points, allowlist, or genesis allocation upside.',
      }),
      coreRisk: sanitizeBilingual(rawGameplay.coreRisk ?? rawGameplay.risks ?? parsed?.risks, nowIso, fallbackRisk),
    },
    milestones,
    vetoBadges: {
      kycRequired: normalizeBoolOrNull(rawBadges.kycRequired),
      geoRestricted: normalizeBoolOrNull(rawBadges.geoRestricted),
      lockupRequired: normalizeBoolOrNull(rawBadges.lockupRequired),
      fcfsCap: normalizeBoolOrNull(rawBadges.fcfsCap),
    },
    memorySummary,
    promptInjectionDetected: false,
    securityWarning: parsed?.securityWarning ? sanitizeBilingual(parsed.securityWarning, nowIso) : null,
    confidence: resolvedConfidence,
    evidenceRefs, stepsUsed,
    tokenStatus: resolvedTokenStatus, campaignGen: resolvedCampaignGen, extractedNewHandles: verifiedSpinoffs,
    ...(resolvedEntityKind ? { entityKind: resolvedEntityKind } : {}),
    ...(resolvedAffiliated ? { affiliatedProjectHandle: resolvedAffiliated } : {}),
    ...(resolvedIndLp !== undefined ? { isIndependentLaunchpad: resolvedIndLp } : {}),
  };
}

export async function persistAnalystDecision(
  writeGate: IntelWriteGate,
  collector: TurnEvidenceCollector,
  decision: AnalystDecisionOutput,
  nowIso: string,
  opts: {
    llmFallback?: boolean;
    hasExistingProject?: boolean;
    existingProjectGrade?: string;
    intelDb?: DatabaseSync | null;
    rawEvidenceCorpus?: string;
  } = {},
): Promise<void> {
  // Protect already-vetted projects (S/A/B/REJECT) from fallback overwrite,
  // while still allowing ungraded PENDING stubs to settle into a conservative final grade.
  const existingIsUnresolvedPending = String(opts.existingProjectGrade || '').trim().toUpperCase() === 'PENDING';
  const skipProjectOverwrite = Boolean(
    opts.llmFallback && opts.hasExistingProject && !existingIsUnresolvedPending && !decision.promptInjectionDetected,
  );

  if (!skipProjectOverwrite && !collector.wroteProject && collector.canWriteDb()) {
    collector.consumeDbWriteSlot();
    const cached = collector.getFetchedProfile(decision.projectHandle);
    const chainMeta = sanitizeProjectChainLabel('', decision.chainSlug);
    const rootDomain = cached?.website ? extractRootDomainFromUrl(cached.website) : '';
    const dbEn = (bi: { zh: string; en: string }) => (bi.en && bi.en !== bi.zh ? bi.en : '');
    const vb = decision.vetoBadges;
    const tri = (v: boolean | null | undefined) => (v === true ? 'yes' : v === false ? 'no' : 'unknown');
    const vetoBadgesJson = JSON.stringify({ kyc_required: tri(vb?.kycRequired), geo_restricted: tri(vb?.geoRestricted), lockup_required: tri(vb?.lockupRequired), fcfs_limited: tri(vb?.fcfsCap) });
    const costDetail = String(decision.gameplay.entryCost?.zh || '').trim();
    const costBreakdownJson = JSON.stringify({ tier: /零|免费|free|gas/i.test(costDetail) ? 'zero_cost' : 'capital', detail_zh: costDetail, unit_price_text: '' });
    await writeGate.upsertProject({
      handle: decision.projectHandle,
      ...(cached?.displayName ? { display_name: cached.displayName } : {}), ...(cached?.avatarUrl ? { avatar_url: cached.avatarUrl } : {}),
      ...(typeof cached?.followers === 'number' ? { current_followers: cached.followers } : {}), ...(cached?.createdAt ? { account_created_at: cached.createdAt } : {}),
      ...(cached?.website ? { website_url: cached.website } : {}), ...(rootDomain ? { canonical_root_domain: rootDomain } : {}),
      pool_tier: decision.poolTier, grade: decision.grade, opportunity_kind: decision.opportunityKind,
      ...(decision.tokenStatus ? { token_status: decision.tokenStatus } : {}), ...(decision.campaignGen ? { campaign_gen: decision.campaignGen } : {}),
      ...(decision.entityKind ? { entity_kind: decision.entityKind } : {}), ...(decision.affiliatedProjectHandle ? { affiliated_project_handle: decision.affiliatedProjectHandle } : {}),
      ...(decision.isIndependentLaunchpad !== undefined && decision.isIndependentLaunchpad !== null ? { is_independent_launchpad: decision.isIndependentLaunchpad ? 1 : 0 } : {}),
      chain_slug: chainMeta.chain_slug || decision.chainSlug, ...(chainMeta.chain_label ? { chain_label: chainMeta.chain_label } : {}),
      sector_narrative: decision.sectorNarrative, one_liner_zh: decision.oneLiner.zh, one_liner_en: dbEn(decision.oneLiner),
      why_worth_zh: decision.whyWorth.zh, why_worth_en: dbEn(decision.whyWorth), how_to_play_zh: decision.gameplay.steps.zh, how_to_play_en: dbEn(decision.gameplay.steps),
      risk_note_zh: decision.gameplay.coreRisk.zh, risk_note_en: dbEn(decision.gameplay.coreRisk),
      veto_badges_json: vetoBadgesJson, cost_breakdown_json: costBreakdownJson,
      confidence: decision.confidence, evidence_ref: decision.evidenceRefs, now_iso: nowIso,
    });
  }

  const latestTweetAt = normalizeIsoTimestamp(collector.getLatestTweetAt(decision.projectHandle));
  if (latestTweetAt && opts.intelDb) {
    try {
      const hLow = decision.projectHandle.toLowerCase();
      const cur = opts.intelDb.prepare(`SELECT last_tweet_at FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(hLow) as { last_tweet_at?: string } | undefined;
      if (isNewerTimestamp(latestTweetAt, cur?.last_tweet_at)) opts.intelDb.prepare(`UPDATE projects SET last_tweet_at = ? WHERE LOWER(handle) = ?`).run(latestTweetAt, hLow);
    } catch { /* ignore minimal fixture */ }
  }
  // Reson V2.1: spinoff_partner_extract is permanently disabled; never spawn priority-90 spinoff tasks on persist.
  if (opts.intelDb && (decision.grade === 'REJECT' || decision.poolTier === 'dropped')) {
    const mis = detectCanonicalHandleMismatch(
      decision.projectHandle,
      `${decision.oneLiner.zh}\n${decision.oneLiner.en}\n${decision.gameplay.coreRisk.zh}\n${decision.memorySummary.zh}`,
    );
    if (mis.mismatched && mis.canonicalHandle) {
      try {
        executeCanonicalHandleRedirect({
          intelDb: opts.intelDb, wrongHandle: decision.projectHandle, canonicalHandle: mis.canonicalHandle,
          chainSlug: decision.chainSlug, reasonZh: mis.reasonZh, reasonEn: mis.reasonEn, nowIso,
        });
      } catch { /* ignore minimal fixture */ }
    }
  }

  if (!collector.wroteProjectMemory && collector.canWriteDb()) {
    const current = writeGate.memoryRepo.getProjectMemory(decision.projectHandle);
    if (!(skipProjectOverwrite && current)) {
      collector.consumeDbWriteSlot();
      await writeGate.writeProjectMemory({
        project_handle: decision.projectHandle, expected_version: current?.version ?? 0, merge_on_conflict: true,
        summary_zh: decision.memorySummary.zh,
        summary_en: decision.memorySummary.en !== decision.memorySummary.zh ? decision.memorySummary.en : '',
        living_doc_patch: { pool_tier: decision.poolTier, grade: decision.grade, sector_narrative: decision.sectorNarrative, veto_badges: decision.vetoBadges, prompt_injection_detected: decision.promptInjectionDetected },
        chain_slug: decision.chainSlug, updated_by_agent: 'analyst',
        change_note: decision.promptInjectionDetected ? 'prompt_injection_reject' : 'analyst_deep_update',
        evidence_ref: decision.evidenceRefs, now_iso: nowIso,
      });
    }
  }

  if (decision.milestones.length > 0 && collector.canWriteDb()) {
    const ms = decision.milestones[0]!;
    collector.consumeDbWriteSlot();
    await writeGate.writeMilestone({
      project_handle: decision.projectHandle, stage_key: ms.stageKey,
      stage_name_zh: ms.stageName.zh, stage_name_en: ms.stageName.en !== ms.stageName.zh ? ms.stageName.en : '',
      starts_at: ms.startsAt ?? null, ends_at: ms.endsAt ?? null, previous_starts_at: ms.previousStartsAt ?? null,
      time_label_zh: ms.timeLabel.zh, time_label_en: ms.timeLabel.en !== ms.timeLabel.zh ? ms.timeLabel.en : '', status: ms.status,
      entry_url: ms.entryUrl || '', source: ms.source, evidence_ref: [ms.evidenceRef], now_iso: nowIso,
    });
  }
}
