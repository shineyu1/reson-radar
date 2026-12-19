/**
 * Tracked-Pool Fast-Lane Engine powered by the 3-Stage Modular Signal Pipeline.
 * Stage 1 (0ms RuleFilter) -> Stage 2 (AI Analyzer + Translation Quality Gate) ->
 * SignalPool SSOT (`intel.db`: `signal_pool`) -> Stage 3 (Selective Push Gate, Default-Hold).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter, FastEventInput, FastTriageOutput } from '@reson/brain-contract';
import { detectDeterministicStageTransition } from '@reson/brain-runtime';
import type { SignalCertainty, SignalPoolStatus } from '@reson/db';
import { AGENT_STEP_BUDGETS, sanitizeUserFacingText } from '@reson/core';
import { recordProjectMaterialUpdate } from './project-material-update.js';
import {
  createSignalPipeline,
  isEarlyTeaserPipelineEnabled,
  type PushPolicyConfig,
  type SignalRule,
} from '../signal-pipeline/index.js';
export { isEarlyTeaserPipelineEnabled };

const URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const VIDEO_URL_RE = /\.(?:mp4|m3u8|webm|mov)(?:\?|$)|video\.twimg\.com/i;
const FAST_CONCRETE_DATE_RE =
  /(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b|\d{1,2}月\d{1,2}[日号]|\b\d{1,2}:\d{2}\s*(?:utc|gmt|est|pst|cst|utc\+8)\b)/i;

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'com.cn', 'net.cn', 'com.au', 'co.jp', 'co.kr', 'com.sg', 'com.hk', 'com.tw',
]);

const SOCIAL_HOSTS = new Set([
  'x.com', 'twitter.com', 'mobile.twitter.com', 't.co', 'pic.twitter.com', 'pbs.twimg.com',
]);

export const SAFE_READONLY_REFERENCE_DOMAINS: ReadonlySet<string> = new Set([
  'layerzeroscan.com', 'robinscanner.com', 'etherscan.io', 'basescan.org', 'arbiscan.io',
  'bscscan.com', 'polygonscan.com', 'solscan.io', 'hyperevmscan.io', 'blockscout.com', 'elyscan.live',
  'dexscreener.com', 'defillama.com', 'dune.com', 'tokenterminal.com', 'github.com', 'medium.com', 'mirror.xyz', 'paragraph.xyz', 'substack.com',
  'youtube.com', 'youtu.be', 'discord.gg', 'discord.com', 't.me', 'notion.so', 'gitbook.io',
  'docs.google.com', 'opensea.io', 'pro.opensea.io', 'magiceden.io', 'blur.io', 'zora.co', 'mint.fun',
  'galxe.com', 'zealy.io', 'guild.xyz', 'intract.io', 'layer3.xyz', 'questn.com', 'uniswap.org', 'stargate.finance',
  'linktr.ee', 'link3.to', 'bit.ly', 'tinyurl.com',
]);

function extractUrlHost(rawUrl: string): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

export function extractFastLaneRootDomain(rawUrl: string): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || !host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host === 'localhost') return '';
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) return '';
    const lastTwo = parts.slice(-2).join('.');
    const root = MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3 ? parts.slice(-3).join('.') : lastTwo;
    if (SOCIAL_HOSTS.has(host) || SOCIAL_HOSTS.has(root)) return '';
    return root;
  } catch {
    return '';
  }
}

export function isAllowedReferenceUrl(
  rawUrl: string,
  lockedRoot: string,
  extraAllowedDomains?: ReadonlySet<string>
): boolean {
  const host = extractUrlHost(rawUrl);
  const root = extractFastLaneRootDomain(rawUrl);
  if (!root) return true;
  if (lockedRoot && root === lockedRoot) return true;
  if (SAFE_READONLY_REFERENCE_DOMAINS.has(host) || SAFE_READONLY_REFERENCE_DOMAINS.has(root)) return true;
  if (extraAllowedDomains && (extraAllowedDomains.has(host) || extraAllowedDomains.has(root))) return true;
  return false;
}

export function stripForeignExternalUrls(
  text: string,
  lockedRootDomain: string,
  extraAllowedDomains?: ReadonlySet<string>
): {
  sanitizedText: string;
  strippedUrls: string[];
  foreignDomains: string[];
  allExternalDomains: string[];
} {
  const locked = extractFastLaneRootDomain(lockedRootDomain) || String(lockedRootDomain || '').trim().toLowerCase();
  const strippedUrls: string[] = [];
  const foreignDomains = new Set<string>();
  const allExternalDomains = new Set<string>();

  const sanitizedText = String(text || '').replace(URL_RE, (matchedUrl) => {
    const root = extractFastLaneRootDomain(matchedUrl);
    if (!root) return VIDEO_URL_RE.test(matchedUrl) ? '[video_removed]' : matchedUrl;
    allExternalDomains.add(root);
    if (locked && !isAllowedReferenceUrl(matchedUrl, locked, extraAllowedDomains)) {
      strippedUrls.push(matchedUrl);
      foreignDomains.add(root);
      return `[已拦截非锁定外链: ${root}]`;
    }
    return matchedUrl;
  });

  return {
    sanitizedText,
    strippedUrls,
    foreignDomains: Array.from(foreignDomains),
    allExternalDomains: Array.from(allExternalDomains),
  };
}

export interface IncomingFastEvent {
  eventId?: string;
  projectHandle: string;
  sourceType: FastEventInput['sourceType'];
  text: string;
  parentContextText?: string;
  sourceUrl?: string;
  externalUrls?: string[];
  photoUrls?: string[];
  repliesLocked?: boolean;
  lockedRootDomain?: string;
  capturedAt?: string;
}

export interface FastLaneDecision {
  event_id: string;
  project_handle: string;
  action: 'push_fast' | 'security_alert' | 'enqueue_deep' | 'ignore';
  certainty: SignalCertainty;
  pool_status: SignalPoolStatus;
  signal_pool_id: string | null;
  button_mode: 'claim' | 'inspect';
  push_reason: string;
  security_breaker: boolean;
  stripped_urls: string[];
  foreign_domains: string[];
  replies_locked: boolean;
  prompt_injection_detected: boolean;
  sanitized_text: string;
  clickable_action_url: string | null;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
  enqueued_task_id: string | null;
  triage: FastTriageOutput | null;
  elapsed_ms: number;
}

export interface FastLaneDeps {
  brain: BrainAdapter;
  intelDb?: DatabaseSync | null;
  rules?: readonly SignalRule[];
  pushPolicy?: Partial<PushPolicyConfig>;
  earlyTeaserEnabled?: boolean;
  onDispatchAlert?: (decision: FastLaneDecision) => Promise<void> | void;
  onSecurityIssue?: (issue: { projectHandle: string; summary: string; detail: string }) => Promise<void> | void;
}

export function createFastLaneEngine(deps: FastLaneDeps) {
  const pipeline = createSignalPipeline({
    brain: deps.brain,
    intelDb: deps.intelDb,
    rules: deps.rules,
    pushPolicy: deps.pushPolicy,
    earlyTeaserEnabled: deps.earlyTeaserEnabled,
  });

  function collectAnchorDomains(val: unknown, out: Set<string>): void {
    if (!val) return;
    if (typeof val === 'string') {
      const m = val.match(URL_RE) || (val.includes('.') && !val.includes(' ') ? [val] : []);
      for (const candidate of m) {
        const root = extractFastLaneRootDomain(candidate);
        if (root) out.add(root);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) collectAnchorDomains(item, out);
      return;
    }
    if (typeof val === 'object') {
      for (const v of Object.values(val as Record<string, unknown>)) collectAnchorDomains(v, out);
    }
  }

  function lookupProjectDomainContext(handle: string): { lockedRoot: string; chainAnchorDomains: Set<string> } {
    const chainAnchorDomains = new Set<string>();
    if (!deps.intelDb) return { lockedRoot: '', chainAnchorDomains };
    try {
      const row = deps.intelDb
        .prepare(`SELECT canonical_root_domain, website_url, chain_slug FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as { canonical_root_domain?: string; website_url?: string; chain_slug?: string } | undefined;
      if (!row) return { lockedRoot: '', chainAnchorDomains };
      const lockedRoot = String(row.canonical_root_domain || extractFastLaneRootDomain(row.website_url || '') || '').trim().toLowerCase();
      if (row.chain_slug) {
        const roster = deps.intelDb
          .prepare(`SELECT official_anchors_json FROM chain_rosters WHERE LOWER(slug) = LOWER(?) LIMIT 1`)
          .get(row.chain_slug) as { official_anchors_json?: string } | undefined;
        if (roster?.official_anchors_json) {
          try { collectAnchorDomains(JSON.parse(roster.official_anchors_json), chainAnchorDomains); } catch { /* ignore */ }
        }
      }
      return { lockedRoot, chainAnchorDomains };
    } catch {
      return { lockedRoot: '', chainAnchorDomains };
    }
  }

  function enqueueAnalystTask(handle: string, eventId: string, payload: Record<string, unknown>, nowIso: string): string | null {
    if (!deps.intelDb) return null;
    try {
      const existing = deps.intelDb.prepare(`
        SELECT id FROM agent_tasks
        WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
        LIMIT 1
      `).get(handle) as { id?: string } | undefined;
      if (existing?.id) return existing.id;

      const taskId = `task_fl_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      deps.intelDb.prepare(`
        INSERT INTO agent_tasks (
          id, task_type, assigned_role, target_handle, status, priority,
          max_steps, timeout_ms, payload_json, created_by, created_at
        ) VALUES (?, 'fast_event_deep_check', 'analyst', ?, 'queued', 90, ?, ?, ?, 'fast_lane', ?)
      `).run(
        taskId,
        handle,
        AGENT_STEP_BUDGETS.analyst_deep.maxSteps,
        AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
        JSON.stringify({ event_id: eventId, ...payload }),
        nowIso
      );
      return taskId;
    } catch {
      return null;
    }
  }

  async function processEvent(input: IncomingFastEvent, nowMs = Date.now()): Promise<FastLaneDecision> {
    const t0 = Date.now();
    const nowIso = input.capturedAt || new Date(nowMs).toISOString();
    const handle = String(input.projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
    const eventId = input.eventId || `fl_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const domainCtx = lookupProjectDomainContext(handle);
    const lockedRoot = String(input.lockedRootDomain || domainCtx.lockedRoot || '').trim().toLowerCase();

    const pipeRes = await pipeline.run(
      {
        eventId,
        dedupKey: `fastlane:${handle}:${eventId}`,
        projectHandle: handle,
        sourceType: input.sourceType,
        rawText: input.text,
        parentContextText: input.parentContextText,
        sourceUrl: input.sourceUrl,
        externalUrls: input.externalUrls,
        photoUrls: input.photoUrls,
        repliesLocked: input.repliesLocked,
        lockedRootDomain: lockedRoot,
        extraAllowedDomains: domainCtx.chainAnchorDomains,
        capturedAt: nowIso,
      },
      nowMs,
    );

    const securityBreaker = pipeRes.stage1.securityBreaker || pipeRes.stage2?.certainty === 'security_alert';
    const isDisabledTeaser = deps.earlyTeaserEnabled === false && pipeRes.stage2?.certainty === 'uncertain_teaser';
    const action: FastLaneDecision['action'] = securityBreaker
      ? 'security_alert'
      : pipeRes.stage1.verdict === 'drop' || pipeRes.stage2?.certainty === 'noise' || isDisabledTeaser
        ? 'ignore'
        : pipeRes.stage3.shouldPush
          ? 'push_fast'
          : 'enqueue_deep';

    const resolvedCertainty = pipeRes.stage2?.certainty || 'noise';
    const shouldEnqueueDeepCheck =
      action !== 'ignore' &&
      !securityBreaker &&
      resolvedCertainty !== 'routine_engagement' &&
      (resolvedCertainty === 'confirmed_actionable' ||
        (resolvedCertainty === 'uncertain_teaser' && FAST_CONCRETE_DATE_RE.test(input.text)));

    const enqueuedTaskId = shouldEnqueueDeepCheck
      ? enqueueAnalystTask(
          handle,
          eventId,
          {
            source_type: input.sourceType,
            certainty: resolvedCertainty,
            signal_pool_id: pipeRes.record?.id || null,
            security_breaker: securityBreaker,
            foreign_domains: pipeRes.stage1.foreignDomains,
            replies_locked: Boolean(input.repliesLocked),
            sanitized_text: pipeRes.stage1.sanitizedText.slice(0, 500),
          },
          nowIso
        )
      : null;

    const decision: FastLaneDecision = {
      event_id: eventId,
      project_handle: handle,
      action,
      certainty: pipeRes.stage2?.certainty || 'noise',
      pool_status: pipeRes.stage3.poolStatus,
      signal_pool_id: pipeRes.record?.id || null,
      button_mode: pipeRes.stage3.buttonMode,
      push_reason: pipeRes.stage3.pushReason,
      security_breaker: securityBreaker,
      stripped_urls: pipeRes.stage1.strippedUrls,
      foreign_domains: pipeRes.stage1.foreignDomains,
      replies_locked: Boolean(input.repliesLocked),
      prompt_injection_detected: pipeRes.stage1.promptInjectionDetected,
      sanitized_text: sanitizeUserFacingText(pipeRes.stage1.sanitizedText),
      clickable_action_url: pipeRes.stage3.actionUrl,
      title_zh: pipeRes.stage3.formattedTitleZh,
      title_en: pipeRes.stage3.formattedTitleEn,
      summary_zh: pipeRes.stage3.formattedSummaryZh,
      summary_en: pipeRes.stage3.formattedSummaryEn,
      enqueued_task_id: enqueuedTaskId,
      triage: null,
      elapsed_ms: Date.now() - t0,
    };

    if (deps.intelDb && action !== 'ignore' && (action === 'push_fast' || securityBreaker || resolvedCertainty === 'confirmed_actionable')) {
      recordProjectMaterialUpdate(deps.intelDb, handle, {
        kind: 'stage_grade_funding',
        reasonZh: decision.title_zh || decision.summary_zh || '突发官方动态',
        occurredAtIso: nowIso,
      });
    }
    if (deps.intelDb && input.sourceType === 'tracked_tweet' && !securityBreaker) {
      try {
        const row = deps.intelDb
          .prepare(`SELECT stage, token_status, launch_timing_status FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
          .get(handle) as { stage?: string; token_status?: string; launch_timing_status?: string } | undefined;
        if (row) {
          const stPatch = detectDeterministicStageTransition({
            texts: [input.text, decision.summary_zh],
            currentStage: row.stage,
            currentTokenStatus: row.token_status,
            currentTimingStatus: row.launch_timing_status,
          });
          if (stPatch.matched) {
            deps.intelDb
              .prepare(
                `UPDATE projects
                 SET stage = COALESCE(NULLIF(?, ''), stage),
                     token_status = COALESCE(NULLIF(?, ''), token_status),
                     launch_timing_status = COALESCE(NULLIF(?, ''), launch_timing_status),
                     updated_at = ?
                 WHERE LOWER(handle) = ?`,
              )
              .run(stPatch.stage || '', stPatch.token_status || '', stPatch.launch_timing_status || '', nowIso, handle);
          }
        }
      } catch { /* minimal schema */ }
    }

    if (securityBreaker && deps.onSecurityIssue) {
      await deps.onSecurityIssue({
        projectHandle: handle,
        summary: decision.title_zh,
        detail: `${decision.summary_zh} | stripped=${pipeRes.stage1.strippedUrls.join(', ')}`,
      });
    }
    if (pipeRes.stage3.shouldPush && deps.onDispatchAlert) {
      await deps.onDispatchAlert(decision);
    }

    return decision;
  }

  return { processEvent, pipeline };
}
