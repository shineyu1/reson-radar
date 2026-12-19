/**
 * Mastra Patrol Agent (`<= 12` steps).
 * Reads `chain_rosters` + `official_anchors` + `entity_links` + `intel_fts` + chain-specific
 * `governance/skills/chains/<slug>.md` (progressive disclosure!), produces a differentiated
 * tiered horizontal leaderboard (NEVER all S-tier!), files gap/blind-spot `agent_tasks`,
 * and writes `warroom_sitreps` via `IntelWriteGate`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { Agent } from '@mastra/core/agent';
import {
  PatrolCycleOutputSchema,
  validateBrainOutput,
  type PatrolCycleContext,
  type PatrolCycleOutput,
} from '@reson/brain-contract';
import { extractHandleString } from '@reson/core';
import type { IntelWriteGate } from '@reson/tools';
import { ROLE_LIMITS, type ResolvedBrainRuntimeConfig } from '../config.js';
import { TurnEvidenceCollector } from '../evidence.js';
import type { MastraGatewayClient } from '../gateway.js';
import { loadRoleSystemPrompt } from '../governance-loader.js';
import { extractJsonObject, sanitizeBilingual, trimToolPayload } from '../payload-trimmer.js';
import { redactError } from '../redaction.js';
import { createDbMastraTools } from '../tools/db-tools.js';
import { enforceTieredRankings, gatherChainSnapshot } from './patrol-helpers.js';

export interface PatrolRunContext {
  config: ResolvedBrainRuntimeConfig;
  gateway: MastraGatewayClient;
  intelDb?: DatabaseSync | null;
  writeGate?: IntelWriteGate | null;
}

const VALID_LINK_TYPES = new Set([
  'same_founder',
  'same_github',
  'same_frontend_fp',
  'same_deployer_funding',
  'ecosystem_sibling',
  'shill_ring',
]);

export async function executePatrolCycle(
  ctx: PatrolRunContext,
  chainSlug: string,
  context: PatrolCycleContext = {},
): Promise<PatrolCycleOutput> {
  const cleanChain = chainSlug.trim().toLowerCase() || 'unknown';
  const nowIso = context.nowIso || new Date(ctx.config.nowFn()).toISOString();
  const collector = new TurnEvidenceCollector(5);

  const snap = gatherChainSnapshot(ctx.intelDb, cleanChain, context);
  const anchorSet = new Set<string>([
    ...(snap.roster?.l1OfficialHandles || []).map((h) => h.toLowerCase()),
    ...(snap.roster?.l2ProtocolHandles || []).map((h) => h.toLowerCase()),
  ]);

  collector.addContractRef({
    sourceType: 'tool_result',
    refId: `patrol_bundle:${cleanChain}:${nowIso}`,
    capturedAt: nowIso,
    excerpt: `Patrol loaded ${snap.dbProjects.length} projects, ${snap.dbLinks.length} links, ${snap.ftsHits.length} FTS hits for ${cleanChain}`,
    toolOk: true,
  });

  const instructions = loadRoleSystemPrompt(ctx.config.governanceDir, 'PATROL', {
    chainSlug: cleanChain,
    skillFilePath: snap.roster?.skillFilePath,
  });
  const dbTools = createDbMastraTools({
    intelDb: ctx.intelDb,
    writeGate: ctx.writeGate,
    collector,
    nowFn: ctx.config.nowFn,
  });

  const compactBundle = trimToolPayload(
    {
      chainSlug: cleanChain,
      roster: snap.roster
        ? {
            displayName: snap.roster.displayName,
            heatTier: snap.roster.heatTier,
            skillFilePath: snap.roster.skillFilePath,
            l1OfficialHandles: snap.roster.l1OfficialHandles.slice(0, 8),
            l2ProtocolHandles: snap.roster.l2ProtocolHandles.slice(0, 12),
          }
        : null,
      officialAnchors: snap.officialAnchors,
      projects: snap.dbProjects.slice(0, 10),
      entityLinks: snap.dbLinks.slice(0, 8),
      ftsHits: snap.ftsHits.slice(0, 5),
      shillClusters: snap.shillClusters.slice(0, 3),
      blindspotCandidates: snap.blindspotCandidates,
    },
    5200,
  );

  const prompt = [
    `Run a horizontal war-room patrol for chain "${cleanChain}" (nowIso=${nowIso}).`,
    `Complete chain bundle ALREADY loaded from intel.db:\n${JSON.stringify(compactBundle)}`,
    `Strict Single-Pass Patrol Instructions:`,
    `1. Synthesize the rich pure-Chinese JSON war-room sitrep, differentiated rankings, blindspotTasks, and discoveredLinks DIRECTLY in ONE pass from the bundle above (do NOT call tools unless a high-impact anomaly genuinely requires cross-checking; never loop tool calls).`,
    `2. Produce a DIFFERENTIATED tiered horizontal ranking across the chain's projects (NEVER give all projects S-tier or identical high scores; clearly distinguish flagship leaders ~85-92, validated challengers ~68-82, and early/unverified ~45-65).`,
    `3. Cross-check against official_anchors (set isOfficialAnchorMatch=true when aligned with official L1/L2 anchors).`,
    `4. Include blind spots / unresearched roster gaps in blindspotTasks and cross-project links in discoveredLinks directly inside the JSON (our persistence hook writes & deduplicates them automatically). ONLY use real X handles already present in blindspotCandidates, roster, or projects from the bundle above — NEVER invent, shorten, or guess X handles from memory (e.g. never invent placeholder names like *_official_handle).`,
    `5. Return ONLY valid pure-Chinese JSON (no English translation fields, concrete dates only, zero internal jargon):`,
    `{"chainSlug":"${cleanChain}","sitrep":{"zh":"..."},"rankings":[{"projectHandle":"...","sector":"...","rank":1,"score":88,"isOfficialAnchorMatch":true,"rationale":{"zh":"..."}}],"discoveredLinks":[{"sourceHandle":"...","targetHandle":"...","linkType":"ecosystem_sibling|same_founder|same_github|same_frontend_fp|same_deployer_funding|shill_ring","confidence":75}],"blindspotTasks":[{"targetHandle":"...","reason":{"zh":"..."},"priority":80}],"shillClusterAlerts":[{"clusterId":"...","handles":["a","b"],"summary":{"zh":"..."}}]}`,
  ].join('\n\n');

  let parsed: Record<string, unknown> | null = null;
  let stepsUsed = 1;
  let toolObservations: unknown[] = [];

  try {
    const llmRun = await ctx.gateway.runWithModelFallback(
      { preferredModel: ctx.config.primaryModel, priority: ROLE_LIMITS.PATROL.priority, maxAttempts: 3, caller: `patrol:${cleanChain}` },
      async ({ model }) => {
        const agent = new Agent({
          id: 'patrol',
          name: 'AlphaRadar Patrol',
          instructions,
          model,
          tools: {
            get_project_context: dbTools.get_project_context,
            search_intel_fts: dbTools.search_intel_fts,
            report_agent_issue: dbTools.report_agent_issue,
          },
        });
        return agent.generate(prompt, {
          maxSteps: ROLE_LIMITS.PATROL.maxSteps,
          abortSignal: AbortSignal.timeout(ROLE_LIMITS.PATROL.timeoutMs),
          modelSettings: { temperature: 0.15, maxOutputTokens: ctx.config.maxOutputTokens },
        });
      },
    );
    parsed = extractJsonObject<Record<string, unknown>>(llmRun.value.text || '');
    stepsUsed = Math.max(1, Math.min(12, llmRun.value.steps?.length ?? 1));
    if (!parsed && Array.isArray(llmRun.value.steps)) {
      for (const st of llmRun.value.steps) {
        const stepObj = st as unknown as { toolResults?: Array<{ toolName?: string; result?: unknown }> };
        for (const tr of stepObj.toolResults || []) {
          toolObservations.push({ tool: tr.toolName || 'tool', result: tr.result });
        }
      }
    }
  } catch (err) {
    console.warn(`[patrol] primary pass failed for ${cleanChain}: ${redactError(err)}`);
    parsed = null;
    stepsUsed = 1;
  }

  // No-tools synthesis pass: if primary exhausted steps on tool calls (empty/non-JSON text),
  // force a clean 1-step tool-free JSON synthesis so large chains (e.g. zero) never fall back to templates!
  if (!parsed) {
    const obsSummary =
      toolObservations.length > 0
        ? trimToolPayload(toolObservations.slice(0, 6), 1800)
        : collector
            .getContractRefs()
            .slice(0, 6)
            .map((r) => r.excerpt)
            .filter(Boolean);
    const synthPrompt = [
      `Synthesize the final horizontal war-room patrol JSON for chain "${cleanChain}" (nowIso=${nowIso}) directly from the verified data below. Tools are disabled — output ONLY valid JSON.`,
      `Chain bundle:\n${JSON.stringify(compactBundle)}`,
      obsSummary ? `Additional tool observations gathered:\n${JSON.stringify(obsSummary)}` : '',
      `Return ONLY valid pure-Chinese JSON matching the exact schema (no English translation fields, differentiated tiered scores NEVER all S-tier, blindspotTasks, discoveredLinks, concrete dates, zero internal jargon):`,
      `{"chainSlug":"${cleanChain}","sitrep":{"zh":"..."},"rankings":[{"projectHandle":"...","sector":"...","rank":1,"score":88,"isOfficialAnchorMatch":true,"rationale":{"zh":"..."}}],"discoveredLinks":[{"sourceHandle":"...","targetHandle":"...","linkType":"ecosystem_sibling|same_founder|same_github|same_frontend_fp|same_deployer_funding|shill_ring","confidence":75}],"blindspotTasks":[{"targetHandle":"...","reason":{"zh":"..."},"priority":80}],"shillClusterAlerts":[{"clusterId":"...","handles":["a","b"],"summary":{"zh":"..."}}]}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const synthRun = await ctx.gateway.runWithModelFallback(
        { preferredModel: ctx.config.primaryModel, priority: ROLE_LIMITS.PATROL.priority, maxAttempts: 3, caller: `patrol-synth:${cleanChain}` },
        async ({ model }) => {
          const synthAgent = new Agent({
            id: 'patrol-synth',
            name: 'AlphaRadar Patrol Synthesis',
            instructions,
            model,
          });
          return synthAgent.generate(synthPrompt, {
            maxSteps: 1,
            abortSignal: AbortSignal.timeout(45_000),
            modelSettings: { temperature: 0.15, maxOutputTokens: ctx.config.maxOutputTokens },
          });
        },
      );
      parsed = extractJsonObject<Record<string, unknown>>(synthRun.value.text || '');
      stepsUsed = Math.max(1, Math.min(12, stepsUsed + 1));
    } catch (err) {
      console.warn(`[patrol] synthesis fallback for ${cleanChain}: ${redactError(err)}`);
    }
  }

  const evidenceRefs = collector.getContractRefs({
    sourceType: 'tool_result',
    refId: `patrol:${cleanChain}:${nowIso}`,
    capturedAt: nowIso,
    excerpt: `Patrol completed for ${cleanChain}`,
    toolOk: true,
  });

  const parsedRankings: PatrolCycleOutput['rankings'] = Array.isArray(parsed?.rankings)
    ? parsed.rankings
        .map((r, idx) => {
          const obj = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
          const handle = extractHandleString(obj.projectHandle) || String(obj.projectHandle || '').trim().toLowerCase();
          if (!handle) return null;
          return {
            projectHandle: handle,
            sector: String(obj.sector || 'ecosystem_core'),
            rank: Number(obj.rank) || idx + 1,
            score: Number.isFinite(Number(obj.score)) ? Number(obj.score) : Math.max(45, 86 - idx * 9),
            isOfficialAnchorMatch: Boolean(obj.isOfficialAnchorMatch || anchorSet.has(handle)),
            rationale: sanitizeBilingual(obj.rationale, nowIso, {
              zh: `${cleanChain} 同赛道横向评估第 ${idx + 1} 名。`,
              en: `Ranked #${idx + 1} in ${cleanChain} sector evaluation.`,
            }),
          };
        })
        .filter((x): x is PatrolCycleOutput['rankings'][number] => x !== null)
    : [];

  const rankings = enforceTieredRankings(parsedRankings, snap.candidateHandles, cleanChain, anchorSet, nowIso);

  const discoveredLinks: PatrolCycleOutput['discoveredLinks'] = Array.isArray(parsed?.discoveredLinks)
    ? parsed.discoveredLinks
        .slice(0, 6)
        .map((item) => {
          const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const src = extractHandleString(obj.sourceHandle);
          const dst = extractHandleString(obj.targetHandle);
          const linkType = String(obj.linkType || 'ecosystem_sibling');
          if (!src || !dst || src === dst || !VALID_LINK_TYPES.has(linkType)) return null;
          return {
            sourceHandle: src,
            targetHandle: dst,
            linkType: linkType as PatrolCycleOutput['discoveredLinks'][number]['linkType'],
            confidence: Math.max(0, Math.min(100, Math.round(Number(obj.confidence ?? 75) || 75))),
            evidenceRef: evidenceRefs[0]!,
          };
        })
        .filter((x): x is PatrolCycleOutput['discoveredLinks'][number] => x !== null)
    : [];

  const groundedBlindspotSet = new Set<string>([
    ...snap.blindspotCandidates.map((h) => h.toLowerCase()),
    ...snap.candidateHandles.map((h) => h.toLowerCase()),
    ...anchorSet,
  ]);
  const PLACEHOLDER_HANDLE_RE = /(?:_official_handle|_handle|_placeholder|^unknown_project|^example_)/i;
  const isValidGroundedHandle = (h: string): boolean => {
    if (!h || h.length > 15 || PLACEHOLDER_HANDLE_RE.test(h)) return false;
    if (groundedBlindspotSet.size === 0) return true;
    return groundedBlindspotSet.has(h.toLowerCase());
  };

  let blindspotTasks: PatrolCycleOutput['blindspotTasks'] = Array.isArray(parsed?.blindspotTasks)
    ? parsed.blindspotTasks
        .slice(0, 5)
        .map((item) => {
          const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const targetHandle = extractHandleString(obj.targetHandle);
          if (!targetHandle || !isValidGroundedHandle(targetHandle)) return null;
          return {
            targetHandle,
            reason: sanitizeBilingual(obj.reason, nowIso, {
              zh: `${cleanChain} 生态清单出现未建档盲区标的 @${targetHandle}，需研究员补齐深挖。`,
              en: `Unresearched ${cleanChain} ecosystem blind-spot protocol @${targetHandle} requires Analyst backfill.`,
            }),
            priority: Math.max(1, Math.min(100, Math.round(Number(obj.priority ?? 80) || 80))),
          };
        })
        .filter((x): x is PatrolCycleOutput['blindspotTasks'][number] => x !== null)
    : [];

  if (blindspotTasks.length === 0 && snap.blindspotCandidates.length > 0) {
    blindspotTasks = snap.blindspotCandidates.slice(0, 2).map((h) => ({
      targetHandle: h,
      reason: {
        zh: `${cleanChain} 生态清单中的 @${h} 尚未完成结构化研报建档，需派单补齐。`,
        en: `Roster protocol @${h} on ${cleanChain} lacks full structured research; backfill required.`,
      },
      priority: 82,
    }));
  }

  const shillClusterAlerts: PatrolCycleOutput['shillClusterAlerts'] = Array.isArray(parsed?.shillClusterAlerts)
    ? parsed.shillClusterAlerts
        .slice(0, 4)
        .map((item, idx) => {
          const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const handles = Array.isArray(obj.handles)
            ? obj.handles.map((h) => String(h || '').trim()).filter(Boolean)
            : [];
          if (handles.length < 2) return null;
          return {
            clusterId: String(obj.clusterId || `cluster_${cleanChain}_${idx + 1}`).trim(),
            handles,
            summary: sanitizeBilingual(obj.summary, nowIso, {
              zh: `检测到 ${cleanChain} 疑似异常协同喊单集群，建议隔离核验。`,
              en: `Detected potential coordinated shill cluster on ${cleanChain}; isolated for verification.`,
            }),
          };
        })
        .filter((x): x is PatrolCycleOutput['shillClusterAlerts'][number] => x !== null)
    : [];

  const sitrep = sanitizeBilingual(parsed?.sitrep, nowIso, {
    zh: `${cleanChain} 生态本轮巡查完成，横向分层评估 ${rankings.length} 个项目，登记 ${blindspotTasks.length} 项盲区补采工单。`,
    en: `Completed ${cleanChain} horizontal patrol ranking ${rankings.length} projects across differentiated tiers and filing ${blindspotTasks.length} blind-spot backfill tasks.`,
  });

  const validated = validateBrainOutput(
    PatrolCycleOutputSchema,
    {
      chainSlug: cleanChain,
      sitrep,
      rankings,
      discoveredLinks,
      blindspotTasks,
      shillClusterAlerts,
      evidenceRefs,
      stepsUsed,
    },
    'runPatrolCycle',
  );

  const allowLegacyBackfill =
    String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test' ||
    process.env.AI_LEGACY_TASKS_ENABLED === '1';
  if (ctx.writeGate) {
    for (const gap of allowLegacyBackfill ? validated.blindspotTasks.slice(0, 3) : []) {
      const h = gap.targetHandle.trim().replace(/^@+/, '').toLowerCase();
      if (!h || collector.createdTaskHandles.has(h)) continue;
      if (ctx.intelDb) {
        const dup = ctx.intelDb
          .prepare(
            `SELECT id FROM agent_tasks
             WHERE status IN ('queued', 'running') AND assigned_role = 'analyst' AND LOWER(target_handle) = ?
             LIMIT 1`,
          )
          .get(h) as { id?: string } | undefined;
        if (dup?.id) {
          collector.createdTaskHandles.add(h);
          continue;
        }
      }
      ctx.writeGate.createTask({
        task_type: 'backfill_research',
        assigned_role: 'analyst',
        target_handle: h,
        chain_slug: cleanChain,
        priority: gap.priority,
        payload: { reason_zh: gap.reason.zh, reason_en: gap.reason.en },
        created_by: 'patrol',
      });
      collector.createdTaskHandles.add(h);
    }
    for (const link of validated.discoveredLinks.slice(0, 3)) {
      const k = `${link.sourceHandle.toLowerCase()}->${link.targetHandle.toLowerCase()}`;
      if (collector.writtenEntityLinks.has(k)) continue;
      await ctx.writeGate.writeEntityLink({
        source_handle: link.sourceHandle,
        target_handle: link.targetHandle,
        link_type: link.linkType,
        confidence: link.confidence,
        discovered_by_agent: 'patrol',
        evidence_ref: [link.evidenceRef],
      });
    }
    if (snap.roster && !collector.wroteSitrep) {
      await ctx.writeGate.writeWarroomSitrep({
        chain_slug: cleanChain,
        summary_zh: validated.sitrep.zh,
        summary_en: validated.sitrep.en,
        rankings: validated.rankings as unknown as Array<Record<string, unknown>>,
        anomalies: validated.shillClusterAlerts as unknown as Array<Record<string, unknown>>,
        blindspots: validated.blindspotTasks as unknown as Array<Record<string, unknown>>,
        generated_by_agent: 'patrol',
        evidence_ref: validated.evidenceRefs,
      });
    }
  }

  return validated;
}
