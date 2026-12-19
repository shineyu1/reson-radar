/**
 * Reson V2 Mastra Analyst Agent (`<= 8` steps, Pure Chinese, Two-Stage Pre-Triage + Controlled Poster Vision OCR).
 * Stage 1 (0-Token Prefetch Sieve) -> Stage 2 (~200-Token Pure-Chinese L1 Triage Gate) ->
 * Stage 3 (Controlled Poster Vision OCR + Heavy Pure-Chinese Multi-Step Analyst).
 */

import type { DatabaseSync } from 'node:sqlite';
import { Agent, type ToolsInput } from '@mastra/core/agent';
import {
  AgentTaskRecordSchema,
  AnalystDecisionOutputSchema,
  validateBrainOutput,
  type AgentTaskRecord,
  type AnalystDecisionOutput,
} from '@reson/brain-contract';
import { extractHandleString } from '@reson/core';
import {
  IntelWriteGate,
  XFetcher,
  detectPromptInjection,
  wrapUntrustedExternalData,
} from '@reson/tools';
import { ROLE_LIMITS, type ResolvedBrainRuntimeConfig } from '../config.js';
import { TurnEvidenceCollector } from '../evidence.js';
import type { MastraGatewayClient } from '../gateway.js';
import { loadRoleSystemPrompt } from '../governance-loader.js';
import { extractJsonObject, trimToolPayload } from '../payload-trimmer.js';
import { createDbMastraTools } from '../tools/db-tools.js';
import { createExternalMastraTools } from '../tools/external-tools.js';
import { runPosterVisionOcr } from '../vision.js';
import {
  buildCompactDbSnapshot,
  buildNormalizedAnalystDecision,
  extractPayloadPostersAndVideos,
  loadCorrelationAndShillPack,
  persistAnalystDecision,
} from './analyst-helpers.js';
import { runL1TriageGate, shouldAutoRunPosterVisionOcr } from './analyst-l1-triage.js';
import {
  applyPod2AnalystGuards,
  isVerifiedZeroChainEvidence,
  loadActiveDynamicRulesBlock,
  loadPod2ProjectSignals,
} from './analyst-pod2-guards.js';
import { preHydrateTargetXForAnalyst } from './analyst-prefetch.js';
import {
  extractLlmResponseDiagnostics,
  recordAnalystLlmJsonSuccess,
} from './analyst-llm-resilience.js';
import {
  buildAnalystInstructions,
  buildAnalystPrimaryPrompt,
  buildPreGateParsedObject,
  runAnalystSanitizedJsonRetry,
} from './analyst-prompt.js';
import { reconcileNonProjectOrDuplicateEntity } from './entity-identity-guard.js';

export interface AnalystRunContext {
  config: ResolvedBrainRuntimeConfig;
  gateway: MastraGatewayClient;
  intelDb?: DatabaseSync | null;
  writeGate?: IntelWriteGate | null;
  xFetcher: XFetcher;
}

export async function executeAnalystTask(
  ctx: AnalystRunContext,
  rawTask: AgentTaskRecord,
): Promise<AnalystDecisionOutput> {
  const task = AgentTaskRecordSchema.parse(rawTask);
  const nowIso = new Date(ctx.config.nowFn()).toISOString();
  const handle = extractHandleString(task.targetHandle ?? task.payload.handle) || 'unknown_project';
  const dryRun = task.payload.dry_run === true;
  const collector = new TurnEvidenceCollector();

  const payloadJson = JSON.stringify(task.payload ?? {});
  const payloadInj = detectPromptInjection(payloadJson);
  if (payloadInj.autoScamVerdict) collector.promptInjectionDetected = true;

  const { posterInputs: payloadPosters, rejectedVideoCount } = extractPayloadPostersAndVideos(task.payload);
  collector.videosRejectedCount += rejectedVideoCount;

  const dbSnapshot = buildCompactDbSnapshot(ctx.intelDb, handle);
  const existingProject =
    dbSnapshot && dbSnapshot.project && typeof dbSnapshot.project === 'object'
      ? (dbSnapshot.project as Record<string, unknown>)
      : null;
  const dbChainSlug =
    dbSnapshot && typeof (dbSnapshot.project as Record<string, unknown> | null)?.chain_slug === 'string'
      ? String((dbSnapshot.project as Record<string, unknown>).chain_slug).trim().toLowerCase()
      : '';
  const explicitTaskChain = String(task.chainSlug || task.payload.chainSlug || '').trim().toLowerCase();
  const safeDbChain =
    dbChainSlug && (dbChainSlug !== 'zero' || isVerifiedZeroChainEvidence(JSON.stringify(dbSnapshot?.project ?? {})))
      ? dbChainSlug
      : '';
  const chainSlug = explicitTaskChain || safeDbChain || 'unannounced';

  if (dbSnapshot) {
    collector.addContractRef({
      sourceType: 'tool_result',
      refId: `intel_db:snapshot:${handle}`,
      capturedAt: nowIso,
      excerpt: `Loaded intel.db context for @${handle} on ${chainSlug}`,
      toolOk: true,
    });
  }

  const websiteHint =
    (dbSnapshot && typeof (dbSnapshot.project as Record<string, unknown> | null)?.website_url === 'string'
      ? String((dbSnapshot.project as Record<string, unknown>).website_url)
      : '') ||
    (typeof task.payload.websiteUrl === 'string' ? task.payload.websiteUrl : '') ||
    (typeof task.payload.website === 'string' ? task.payload.website : '');
  const correlationPack = loadCorrelationAndShillPack(ctx.intelDb, handle, websiteHint);
  if (correlationPack.briefingBlock) {
    collector.addContractRef({
      sourceType: 'tool_result',
      refId: `intel_db:correlation:${handle}`,
      capturedAt: nowIso,
      excerpt: `Correlation pack for @${handle}: ${correlationPack.scoutMentions.length} scout mentions, ${correlationPack.shillClusters.length} shill clusters, ${correlationPack.entityLinks.length} links, ${correlationPack.siblingProjects.length} siblings`,
      toolOk: true,
    });
  }

  const isLiveStreamlined =
    String(process.env.NODE_ENV || '').trim().toLowerCase() !== 'test' && !dryRun && !payloadInj.autoScamVerdict;
  const runV2Sieves = (isLiveStreamlined || task.payload.enforce_v2_sieve === true) && !payloadInj.autoScamVerdict;

  // Stage-1 Sieve: 0-Token hard-fact pre-fetch & deterministic pre-interception
  const preHydrated = runV2Sieves
    ? await preHydrateTargetXForAnalyst({
        handle,
        taskType: task.taskType || '',
        chainSlug,
        payload: task.payload,
        intelDb: ctx.intelDb,
        xFetcher: ctx.xFetcher,
        collector,
        correlationText: correlationPack.briefingBlock || '',
        payloadText: payloadJson,
        nowIso,
      })
    : {
        fetched: false,
        preGateAction: 'pass' as const,
        shouldAutoReject: false,
        rejectReasonZh: '',
        rejectReasonEn: '',
        extractedSpinoffs: [] as string[],
        photoUrls: [] as string[],
        textCorpus: '',
        promptBlock: '',
      };

  let parsed: Record<string, unknown> | null = null;
  let stepsUsed = 1;
  let llmFailureReason: string | null = null;
  let degradedEmptyJson = false;
  let preOcrSummary = '';
  let preGateStopped = false;

  if (preHydrated.preGateAction !== 'pass') {
    preGateStopped = true;
    const isDrop = preHydrated.preGateAction === 'dropped';
    const isPark = preHydrated.preGateAction === 'parked';
    parsed = buildPreGateParsedObject({
      handle,
      chainSlug,
      poolTier: preHydrated.preGateAction,
      grade: isDrop ? 'REJECT' : 'B',
      reasonZh: preHydrated.rejectReasonZh,
      sectorNarrative: isDrop ? 'non_crypto_or_personal' : isPark ? 'early_unverified' : 'mature_protocol',
      extractedNewHandles: preHydrated.extractedSpinoffs,
      tokenStatus: isPark ? 'pre_tge' : isDrop ? 'no_token' : 'post_tge',
    });
  } else if (runV2Sieves && task.taskType !== 'research_now' && task.payload.skip_l1_triage !== true) {
    // Stage-2 Sieve: ~200-Token pure-Chinese L1 Triage Gate before heavy multi-step Analyst
    const l1 = await runL1TriageGate(ctx.config, ctx.gateway, {
      handle,
      chainSlug,
      nowIso,
      prefetchedBlock: preHydrated.promptBlock,
      payloadSummary: JSON.stringify(trimToolPayload(task.payload, 800)),
      correlationBlock: correlationPack.briefingBlock || '',
    });
    if (!l1.passed) {
      preGateStopped = true;
      parsed = buildPreGateParsedObject({
        handle,
        chainSlug,
        poolTier: l1.isScamOrNonProject ? 'dropped' : 'archived',
        grade: l1.isScamOrNonProject ? 'REJECT' : 'B',
        reasonZh: l1.blockReasonZh,
        sectorNarrative: l1.isScamOrNonProject ? 'non_crypto_or_personal' : 'mature_or_b2b',
        tokenStatus: l1.isPreTgeOrFreshAsset ? 'no_token' : 'post_tge',
      });
    }
  }

  // Controlled Poster Vision OCR (auto-enabled by default when posters exist & text lacks explicit date/rules)
  if (!preGateStopped && !payloadInj.autoScamVerdict) {
    const mergedPosters: Array<{ imagePath?: string; imageUrl?: string }> = [
      ...payloadPosters,
      ...preHydrated.photoUrls
        .filter((u) => !payloadPosters.some((p) => p.imageUrl === u))
        .map((imageUrl) => ({ imageUrl })),
    ].slice(0, 2);
    const ocrCheckText = `${payloadJson}\n${preHydrated.textCorpus}`;
    if (shouldAutoRunPosterVisionOcr({ posterCount: mergedPosters.length, textCorpus: ocrCheckText, taskType: task.taskType || '' })) {
      const ocrSnippets: string[] = [];
      for (const poster of mergedPosters) {
        const ocr = await runPosterVisionOcr(ctx.config, ctx.gateway, { imagePath: poster.imagePath, imageUrl: poster.imageUrl });
        collector.recordToolCall('vision_ocr', ocr.ok);
        if (ocr.ok && ocr.content) {
          const wrappedOcr = wrapUntrustedExternalData(ocr.content, { source: 'poster_vision_ocr' });
          if (wrappedOcr.injection.autoScamVerdict) collector.promptInjectionDetected = true;
          ocrSnippets.push(wrappedOcr.wrapped.slice(0, 1200));
          collector.addContractRef({
            sourceType: 'tool_result',
            ...(poster.imageUrl && /^https?:\/\//i.test(poster.imageUrl) ? { url: poster.imageUrl } : {}),
            refId: `vision_ocr:${handle}:${ocr.modelId}`,
            capturedAt: nowIso,
            excerpt: ocr.content.slice(0, 320),
            toolOk: true,
          });
        }
      }
      if (ocrSnippets.length > 0) preOcrSummary = ocrSnippets.join('\n').slice(0, 2400);
    }
  }

  if (!preGateStopped) {
    const wrappedPayload = wrapUntrustedExternalData(
      JSON.stringify(trimToolPayload(task.payload, 2400)),
      { source: `analyst_task:${task.id}` },
    );
    const baseInstructions = loadRoleSystemPrompt(ctx.config.governanceDir, 'ANALYST', { chainSlug });
    const instructions = buildAnalystInstructions(baseInstructions);

    const extTools = createExternalMastraTools({
      config: ctx.config, gateway: ctx.gateway, intelDb: ctx.intelDb, collector, xFetcher: ctx.xFetcher, dryRun,
    });
    const dbTools = createDbMastraTools({
      intelDb: ctx.intelDb, writeGate: ctx.writeGate, collector, nowFn: ctx.config.nowFn, dryRun,
    });

    const maxSteps = Math.max(1, Math.min(task.maxSteps || ROLE_LIMITS.ANALYST.maxSteps, ROLE_LIMITS.ANALYST.maxSteps));
    const timeoutMs = Math.max(8_000, Math.min(task.timeoutMs || ROLE_LIMITS.ANALYST.timeoutMs, ROLE_LIMITS.ANALYST.timeoutMs));
    const effectiveMaxSteps = isLiveStreamlined && task.taskType !== 'research_now' ? (preHydrated.fetched ? 2 : 3) : maxSteps;
    const dynamicRulesPack = loadActiveDynamicRulesBlock(ctx.intelDb);

    const prompt = buildAnalystPrimaryPrompt({
      handle, taskId: task.id, taskType: task.taskType, chainSlug, nowIso,
      payloadInjDetected: payloadInj.detected, payloadInjAutoScam: payloadInj.autoScamVerdict,
      rejectedVideoCount, dynamicRulesBlock: dynamicRulesPack.promptBlock, dbSnapshot,
      prefetchedBlock: preHydrated.promptBlock, correlationBlock: correlationPack.briefingBlock || '',
      preOcrSummary, wrappedPayload: wrappedPayload.wrapped, effectiveMaxSteps,
    });

    const trackerScope: object = ctx.intelDb ?? ctx.gateway;
    let primaryThrew = false;
    let primaryDiag = extractLlmResponseDiagnostics(null);

    try {
      const llmRun = await ctx.gateway.runWithModelFallback(
        { preferredModel: ctx.config.primaryModel, priority: ROLE_LIMITS.ANALYST.priority, maxAttempts: 3, caller: `analyst:${task.taskType || 'task'}:${task.targetHandle || ''}` },
        async ({ model }) => {
          const activeTools: ToolsInput = payloadInj.autoScamVerdict
            ? { detect_prompt_injection: extTools.detect_prompt_injection }
            : isLiveStreamlined && task.taskType !== 'research_now'
              ? preHydrated.fetched
                ? { check_website: extTools.check_website, probe_public_tg: extTools.probe_public_tg, redirect_canonical_handle: dbTools.redirect_canonical_handle }
                : { fetch_user_tweets: extTools.fetch_user_tweets, fetch_user_profile: extTools.fetch_user_profile, check_website: extTools.check_website, probe_public_tg: extTools.probe_public_tg, redirect_canonical_handle: dbTools.redirect_canonical_handle }
              : {
                  get_project_context: dbTools.get_project_context, query_scout_mentions: dbTools.query_scout_mentions,
                  fetch_user_tweets: extTools.fetch_user_tweets, fetch_user_profile: extTools.fetch_user_profile,
                  check_website: extTools.check_website, check_github: extTools.check_github,
                  check_contract: extTools.check_contract, probe_public_tg: extTools.probe_public_tg,
                  discover_project_team: extTools.discover_project_team, vision_ocr: extTools.vision_ocr,
                  detect_prompt_injection: extTools.detect_prompt_injection, verify_claim_domain: extTools.verify_claim_domain,
                  upsert_project: dbTools.upsert_project, write_project_memory: dbTools.write_project_memory,
                  write_milestone: dbTools.write_milestone, report_agent_issue: dbTools.report_agent_issue,
                  redirect_canonical_handle: dbTools.redirect_canonical_handle,
                };
          const agent = new Agent({ id: 'analyst', name: 'Reson Analyst', instructions, model, tools: activeTools });
          return agent.generate(prompt, {
            maxSteps: payloadInj.autoScamVerdict ? 2 : effectiveMaxSteps,
            abortSignal: AbortSignal.timeout(timeoutMs),
            modelSettings: { temperature: 0.15, maxOutputTokens: Math.max(8192, ctx.config.maxOutputTokens) },
          });
        },
      );
      primaryDiag = extractLlmResponseDiagnostics(llmRun.value);
      parsed = extractJsonObject<Record<string, unknown>>(primaryDiag.text);
      if (parsed === null && primaryDiag.stepTexts.length > 0) {
        for (let i = primaryDiag.stepTexts.length - 1; i >= 0 && parsed === null; i -= 1) {
          parsed = extractJsonObject<Record<string, unknown>>(primaryDiag.stepTexts[i] || '');
        }
      }
      stepsUsed = Math.max(1, Math.min(8, llmRun.value.steps?.length ?? 1));
      if (parsed !== null) {
        recordAnalystLlmJsonSuccess(trackerScope);
      } else {
        llmFailureReason = `llm_invalid_or_empty_json(finish=${primaryDiag.finishReason})`;
        console.warn(
          `[analyst] primary LLM returned invalid/empty JSON for @${handle} ` +
            `(model=${llmRun.modelId}, finishReason=${primaryDiag.finishReason}, steps=${stepsUsed}, snippet=${primaryDiag.snippet}); retrying with sanitized tool-free prompt`,
        );
      }
    } catch (err) {
      primaryThrew = true;
      parsed = null;
      stepsUsed = 1;
      llmFailureReason = err instanceof Error ? err.message : String(err || 'llm_call_failed');
    }

    // Sanitized tool-free structured retry when primary responded without transport failure but returned empty/invalid JSON
    if (parsed === null && !primaryThrew && !payloadInj.autoScamVerdict) {
      const retryOut = await runAnalystSanitizedJsonRetry({
        config: ctx.config, gateway: ctx.gateway, collector, trackerScope, instructions,
        handle, taskType: task.taskType || 'task', chainSlug, nowIso, timeoutMs, stepsUsed,
        dbSnapshot, existingProject, prefetchedBlock: preHydrated.promptBlock,
        correlationBlock: correlationPack.briefingBlock || '', preOcrSummary,
        wrappedPayload: wrappedPayload.wrapped, primaryDiag, initialFailureReason: llmFailureReason,
      });
      parsed = retryOut.parsed;
      stepsUsed = retryOut.stepsUsed;
      llmFailureReason = retryOut.llmFailureReason;
      degradedEmptyJson = retryOut.degradedEmptyJson;
    }
  }

  const injectionHit =
    collector.promptInjectionDetected || payloadInj.autoScamVerdict || parsed?.promptInjectionDetected === true;

  if (parsed === null && !injectionHit && !preGateStopped) {
    const err = new Error(`analyst_llm_failed:@${handle}:${llmFailureReason || 'parsed_null'}`);
    (err as Error & { code?: string; retryable?: boolean }).code = 'ANALYST_LLM_FAILED';
    (err as Error & { code?: string; retryable?: boolean }).retryable = true;
    throw err;
  }

  const evidenceRefs = collector.getContractRefs({
    sourceType: 'tool_result',
    refId: `analyst_task:${task.id}`,
    capturedAt: nowIso,
    excerpt: injectionHit ? 'Prompt injection signature caught during analyst task' : `Analyzed @${handle} on ${chainSlug}`,
    toolOk: true,
  });

  const rawEvidenceCorpus = [
    payloadJson, preOcrSummary, correlationPack.briefingBlock,
    ...evidenceRefs.map((r) => `${r.url || ''} ${r.excerpt || ''}`),
  ].filter(Boolean).join('\n');

  const rawDecision = buildNormalizedAnalystDecision({
    handle, chainSlug, taskChainSlug: explicitTaskChain, nowIso, task, parsed, existingProject,
    injectionHit, preOcrSummary, rawEvidenceCorpus, evidenceRefs, stepsUsed,
  });

  const fetchedProfile = collector.getFetchedProfile(handle);
  const pod2Signals = loadPod2ProjectSignals(
    ctx.intelDb, handle, fetchedProfile?.followers ?? null, collector.getLatestTweetAt(handle),
    fetchedProfile?.createdAt || '', { displayName: fetchedProfile?.displayName, websiteUrl: fetchedProfile?.website },
  );
  const guarded = preGateStopped ? rawDecision : applyPod2AnalystGuards(rawDecision, pod2Signals, nowIso);
  const reconciled = !dryRun && !preGateStopped
    ? reconcileNonProjectOrDuplicateEntity(ctx.intelDb, guarded, pod2Signals, nowIso)
    : { decision: guarded };
  const decision = reconciled.decision;

  if (ctx.writeGate && !dryRun) {
    await persistAnalystDecision(ctx.writeGate, collector, decision, nowIso, {
      llmFallback: parsed === null || degradedEmptyJson,
      hasExistingProject: Boolean(existingProject),
      existingProjectGrade: typeof existingProject?.grade === 'string' ? existingProject.grade : '',
      intelDb: ctx.intelDb,
      rawEvidenceCorpus,
    });
  }

  return validateBrainOutput(AnalystDecisionOutputSchema, decision, 'runAnalystTask');
}
