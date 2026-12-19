/**
 * Lightweight LLM Judge for Launchpad New-Mode Events (~200 tokens/call).
 * Only invoked AFTER Stage-1 0-Token hard filter passes.
 * Strictly classifies whether a post/probe is a genuine PLATFORM-LEVEL new launch mode/mechanism
 * vs. a third-party project/partner/single-token promo (e.g. `Orbio Compute` launching on Pons).
 * Gracefully falls back to deterministic rules when no key is configured or in test mode without `fetchFn`.
 */

import {
  extractJsonObject,
  resolveBrainRuntimeConfig,
} from '@reson/brain-runtime';
import {
  MIGRATION_OR_DEPRECATION_RE,
  NOISE_ROUTINE_CAMPAIGN_RE,
  buildDeterministicModeSummaryZh,
  extractModeNameFromText,
  inferEventStage,
  type ModeEventCandidate,
  type ModeEventConfirmFn,
  type ModeEventConfirmResult,
} from './noise-funnel.js';

export interface CreateLaunchpadModeLlmJudgeOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  timeoutMs?: number;
  liveTimeoutMs?: number;
}

export const DEFAULT_TEASER_JUDGE_TIMEOUT_MS = 12_000;
export const DEFAULT_LIVE_JUDGE_TIMEOUT_MS = 8_000;

export const PLATFORM_MODE_STRONG_RE =
  /\b(?:dlmm\s*pro|v\d\s+pro|launchpad\s+v\d|curve\s+v\d|[a-z0-9._-]+\s+v[2-9](?:\.\d)?|burn\s+mechanism|buyback\s+mode|new\s+mode|new\s+mechanism|launch\s+mode|tax\s+mode|tax\s+token|vault\s*mode|bonding\s+curve|protocol\s+v\d|fee\s+share|creator\s+fee|token\s+template|launch\s+template|tvm|cloudflaremode|poollaunch|tapeout|mayhem|bonkers|openfour|agent\s*id|fair\s*mint|genesis\s+launch|presale\s+mode|staking|myield|rwa|sunset(?:ting)?|clocks?\s+out|deprecat(?:ed|ing|ion)?|factory|migrat(?:e|ion|ing)|block\s*0|anti-?sniper|tcg|4stock|custom\s+quote|launch\s+to\s+seed)\b|新模式|新玩法|新机制|大版本|发币模板|税收模式|销毁机制|回购模式|停工|停用|强制迁移/i;

const DEAD_TEMPLATE_RE = /已正式上线新模式|主打核心协议大版本升级/;
const DIRTY_MODE_NAME_RE = /^(?:my|his|her|our|their|each|every)\s+v\d/i;

const THIRD_PARTY_PROMO_RE =
  /(?:\b(?:introducing|meet|welcome|featuring|spotlight(?:ing)?|presenting)\s+(?:@?[A-Z][A-Za-z0-9._-]*(?:\s+[A-Z][A-Za-z0-9._-]*){0,3})[\s,:—–-]{1,6}(?:is\s+)?launching\s+on\b)|(?:\borbio\s+compute\b)|(?:\b(?:partner\s+spotlight|project\s+spotlight|featured\s+project|ecosystem\s+partner|welcome\s+to\s+our\s+ecosystem|congratulations\s+to\s+@|shoutout\s+to\s+@|volume\s+milestone)\b)/i;

const LAUNCHING_ON_RE = /\blaunching\s+(?:exclusively\s+|first\s+|soon\s+|now\s+)?on\s+@?[A-Za-z0-9._-]+/i;

const TRUNCATED_MODE_PREFIX_RE =
  /^(?:of|to|the|a|an|is|are|in|on|for|at|by|with|from|as|and|or|my|his|her|each|every)\s+[A-Za-z0-9]/i;

const SYSTEM_PROMPT = [
  '你是 Reson 发射台动态真伪裁判与中文摘要专家。只返回严格 JSON，绝不输出多余文本。',
  '判定规则：',
  '- is_real_signal = true：仅当原文是【发射台平台自身】的真实机制/产品变化，包括：',
  '  1) new_mode_live：平台新发币模式/新池子机制/新模板已正式上线；',
  '  2) new_mode_teaser：平台新模式/大版本预告即将推出；',
  '  3) rule_or_migration：平台旧版工厂停工/弃用、强制版本迁移（如 v4 迁 v5）、费率或核心规则变更。',
  '- is_real_signal = false（event_kind = "noise"）：凡属日常周更活动（如 Meme Monday / each week）、社区营销、抽奖、Spaces、单个第三方项目/单币喊单宣发、数据晒单，一律判 false！',
  '文案铁律：',
  '- 严禁把停用/迁移公告胡说成“已上线新模式”！必须100%忠实原意。',
  '- title_zh：简洁准确的中文标题（<= 28 字），例如「V4 工厂 12/17 停工，强制迁移至 V5」或「CloudflareMode」。',
  '- summary_zh：1 句忠实原意的大白话中文总结（<= 100 字），严禁网址、严禁英文直拼、严禁套话。',
  '仅返回严格 JSON：{"is_real_signal":true|false,"event_kind":"new_mode_live"|"new_mode_teaser"|"rule_or_migration"|"noise","title_zh":"...","summary_zh":"..."}',
].join('\n');

export function isLikelyThirdPartyProjectPromo(rawText: string, launchpadName = ''): boolean {
  const clean = String(rawText || '').trim();
  if (!clean) return false;
  if (THIRD_PARTY_PROMO_RE.test(clean)) return true;
  if (LAUNCHING_ON_RE.test(clean)) {
    const lpToken = launchpadName.trim().toLowerCase();
    const mentionsSelfAsLaunchSubject =
      Boolean(lpToken) && new RegExp(`\\b${lpToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(?:v\\d|mode|tvm|staking|vault)`, 'i').test(clean);
    if (!mentionsSelfAsLaunchSubject && !PLATFORM_MODE_STRONG_RE.test(clean)) {
      return true;
    }
  }
  return false;
}

export function evaluateModeCandidateDeterministic(
  candidate: ModeEventCandidate,
): ModeEventConfirmResult {
  const rawText = String(candidate.rawText || '');
  const isSocialChannel =
    candidate.sourceChannel === 'x_official' || candidate.sourceChannel === 'x_founder';
  if (
    isSocialChannel &&
    (NOISE_ROUTINE_CAMPAIGN_RE.test(rawText) ||
      isLikelyThirdPartyProjectPromo(rawText, candidate.launchpad.name) ||
      !PLATFORM_MODE_STRONG_RE.test(rawText))
  ) {
    return {
      confirmed: false,
      mode_name: candidate.heuristicModeName,
      summary_zh: candidate.heuristicSummaryZh,
      event_stage: candidate.heuristicStage,
      event_kind: 'noise',
    };
  }
  const isMigration = MIGRATION_OR_DEPRECATION_RE.test(rawText);
  const rawMode = String(candidate.heuristicModeName || '').trim();
  const safeModeName =
    !rawMode || DIRTY_MODE_NAME_RE.test(rawMode) || (isMigration && /^v\d/i.test(rawMode))
      ? extractModeNameFromText(rawText, `${candidate.launchpad.name} 机制动态`)
      : rawMode;
  const rawSummary = String(candidate.heuristicSummaryZh || '').trim();
  const safeSummaryZh =
    !rawSummary || DEAD_TEMPLATE_RE.test(rawSummary) || (isMigration && rawSummary.includes('新模式'))
      ? buildDeterministicModeSummaryZh(candidate.launchpad.name, safeModeName, candidate.heuristicStage, rawText)
      : rawSummary;

  return {
    confirmed: true,
    mode_name: safeModeName,
    summary_zh: safeSummaryZh,
    event_stage: candidate.heuristicStage,
    event_kind: isMigration
      ? 'rule_or_migration'
      : candidate.heuristicStage === 'teaser'
        ? 'new_mode_teaser'
        : 'new_mode_live',
  };
}

function sanitizeJudgedModeName(raw: unknown, fallback: string): string {
  const s = String(raw || '')
    .replace(/^[\s「《"']+|[\s」》"']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length < 2 || s.length > 48) return fallback;
  if (TRUNCATED_MODE_PREFIX_RE.test(s)) return fallback;
  if (/^(?:new\s+mode|新模式)$/i.test(s)) return fallback;
  return s;
}

function sanitizeJudgedSummaryZh(raw: unknown, fallback: string): string {
  const s = String(raw || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const zhCount = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (zhCount < 10) return fallback;
  return s.slice(0, 140);
}

function shouldSkipLlmCall(
  env: Record<string, string | undefined>,
  explicitFetchFn?: typeof globalThis.fetch,
): boolean {
  if (explicitFetchFn) return false;
  const nodeEnv = String(env.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  if (nodeEnv === 'test') return true;
  const hasAnyKey = Boolean(
    String(env.AI_API_KEY || '').trim() ||
    String(env.DEEPSEEK_API_KEY || '').trim() ||
    String(env.AI_GATEWAY_API_KEY || '').trim(),
  );
  const explicitKeyEmpty = env.AI_API_KEY !== undefined && env.AI_API_KEY.trim() === '';
  if (explicitKeyEmpty && !hasAnyKey && !String(env.AI_BASE_URL || '').trim()) {
    return true;
  }
  return false;
}

export function createLaunchpadModeLlmJudge(
  opts: CreateLaunchpadModeLlmJudgeOptions = {},
): ModeEventConfirmFn {
  const env = opts.env ?? process.env;
  const teaserTimeoutMs = Math.max(500, opts.timeoutMs ?? DEFAULT_TEASER_JUDGE_TIMEOUT_MS);
  const liveTimeoutMs = Math.max(50, opts.liveTimeoutMs ?? DEFAULT_LIVE_JUDGE_TIMEOUT_MS);

  return async (candidate: ModeEventCandidate): Promise<ModeEventConfirmResult | null> => {
    if (shouldSkipLlmCall(env, opts.fetchFn)) {
      return evaluateModeCandidateDeterministic(candidate);
    }

    const cfg = resolveBrainRuntimeConfig({ env, fetchFn: opts.fetchFn });
    const baseUrl = String(cfg.baseUrl || '').trim().replace(/\/+$/, '');
    const apiKey = String(cfg.apiKey || '').trim();
    const model = String(cfg.fastModel || cfg.primaryModel || 'group/group').trim();

    if (!baseUrl || (!apiKey && !opts.fetchFn)) {
      return evaluateModeCandidateDeterministic(candidate);
    }

    const fetchImpl = opts.fetchFn ?? cfg.fetchFn;
    // Dual-speed strategy: `live` events use an ultra-short timeout (2.8s) so sniping is never blocked;
    // `teaser` events use the full timeout (12s) for deeper Chinese mechanism breakdown.
    const effectiveTimeoutMs =
      candidate.heuristicStage === 'live' ? liveTimeoutMs : teaserTimeoutMs;
    const channelLabel =
      candidate.sourceChannel === 'x_founder'
        ? '创始人推文'
        : candidate.sourceChannel === 'x_official'
          ? '官推'
          : '结构探针';
    const userPrompt = [
      `发射台：${candidate.launchpad.name}（链：${candidate.launchpad.chains.join('/')}，已知模式：${candidate.launchpad.known_modes.join(' / ') || '无'}）`,
      `来源：${channelLabel}`,
      `原文：${String(candidate.rawText || '').slice(0, 700)}`,
    ].join('\n');

    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const fetchPromise = fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 240,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      const timeoutPromise = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          ctrl.abort();
          resolve(null);
        }, effectiveTimeoutMs);
      });

      const resp = await Promise.race([fetchPromise, timeoutPromise]);
      if (!resp || !resp.ok) {
        return evaluateModeCandidateDeterministic(candidate);
      }

      const payload = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = String(payload?.choices?.[0]?.message?.content || '').trim();
      const parsed = extractJsonObject(content) as {
        is_real_signal?: unknown;
        event_kind?: unknown;
        title_zh?: unknown;
        is_platform_new_mode?: unknown;
        event_stage?: unknown;
        mode_name?: unknown;
        summary_zh?: unknown;
      } | null;

      if (!parsed) {
        return evaluateModeCandidateDeterministic(candidate);
      }

      const fallbackVerdict = evaluateModeCandidateDeterministic(candidate);
      if (typeof parsed.is_real_signal === 'boolean') {
        const rawKind = String(parsed.event_kind || '').trim().toLowerCase();
        const eventKind: NonNullable<ModeEventConfirmResult['event_kind']> =
          rawKind === 'new_mode_live' || rawKind === 'new_mode_teaser' || rawKind === 'rule_or_migration' || rawKind === 'noise'
            ? rawKind
            : parsed.is_real_signal
              ? (MIGRATION_OR_DEPRECATION_RE.test(candidate.rawText) ? 'rule_or_migration' : 'new_mode_live')
              : 'noise';
        const confirmed = parsed.is_real_signal && eventKind !== 'noise';
        const eventStage =
          eventKind === 'new_mode_teaser'
            ? 'teaser'
            : eventKind === 'new_mode_live'
              ? 'live'
              : parsed.event_stage === 'teaser'
                ? 'teaser'
                : parsed.event_stage === 'live'
                  ? 'live'
                  : inferEventStage(candidate.rawText);
        const modeName = sanitizeJudgedModeName(parsed.title_zh ?? parsed.mode_name, fallbackVerdict.mode_name);
        const summaryZh = sanitizeJudgedSummaryZh(parsed.summary_zh, fallbackVerdict.summary_zh);
        return { confirmed, mode_name: modeName, summary_zh: summaryZh, event_stage: eventStage, event_kind: eventKind };
      }

      if (typeof parsed.is_platform_new_mode !== 'boolean') {
        return fallbackVerdict;
      }

      const eventStage = parsed.event_stage === 'teaser' ? 'teaser' : 'live';
      const modeName = sanitizeJudgedModeName(parsed.mode_name ?? parsed.title_zh, fallbackVerdict.mode_name);
      const summaryZh = sanitizeJudgedSummaryZh(parsed.summary_zh, fallbackVerdict.summary_zh);

      return {
        confirmed: parsed.is_platform_new_mode,
        mode_name: modeName,
        summary_zh: summaryZh,
        event_stage: eventStage,
      };
    } catch {
      return evaluateModeCandidateDeterministic(candidate);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
