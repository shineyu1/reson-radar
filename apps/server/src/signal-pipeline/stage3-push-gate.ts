/**
 * Stage 3: Selective Push Gate & Rich Card Formatter (Default-Hold Policy).
 * - Decides WHICH signals in `signal_pool` earn the right to interrupt users on TG/Feishu.
 * - Default policy: ONLY `security_alert` and `confirmed_actionable` (with `verified_zh` translation!)
 *   are pushed automatically. `uncertain_teaser` & `routine_engagement` stay in the website Signal Pool.
 * - Also exports `classifyMilestoneCertainty` so countdown alarms follow the exact same rule!
 */

import type { SignalCertainty } from '@reson/db';
import { formatCleanCardTitleTag } from '../delivery/pod4-push-guard.js';
import { HARD_ACTIONABLE_RE, ROUTINE_ENGAGEMENT_RE, UNCERTAIN_TEASER_RE } from './stage1-rules.js';
import { normalizeTimezonesToUtc8 } from './timezone-normalizer.js';
import type { AnalyzedSignal, ProjectContextSnapshot, PushDecision, PushPolicyConfig, SignalCandidate } from './types.js';

export const DEFAULT_PUSH_POLICY: PushPolicyConfig = Object.freeze({
  version: 'v1-default-hold',
  allowSecurityAlert: true,
  allowConfirmedActionable: true,
  allowUncertainTeaser: false,
  allowRoutineEngagement: false,
  requireVerifiedZh: true,
});

const MILESTONE_ACTIONABLE_RE =
  /\b(tge|mint|claim|airdrop|public\s+sale|ido|ico|launchpad|snapshot|wl\s+claim|whitelist\s+close|staking|pre-?deposit|mainnet\s+launch|token\s+launch)\b|开打|开领|空投|领取|铸造|公售|白单截止|快照|募资|主网上线|开盘|打新/i;
const MILESTONE_TEASER_RE =
  /\b(next\s+stage|next\s+piece|teaser|announcement|ama|space|reveal\s+soon|mystery)\b|下一阶段|拼图|预告|待揭晓|未知|画饼|悬念|社区\s*Space/i;

export function classifyMilestoneCertainty(input: {
  stageKey?: string;
  stageNameZh?: string;
  stageNameEn?: string;
}): SignalCertainty {
  const combined = `${input.stageKey || ''} ${input.stageNameZh || ''} ${input.stageNameEn || ''}`;
  if (MILESTONE_ACTIONABLE_RE.test(combined) && !MILESTONE_TEASER_RE.test(combined)) {
    return 'confirmed_actionable';
  }
  if (MILESTONE_TEASER_RE.test(combined) || UNCERTAIN_TEASER_RE.test(combined)) {
    return 'uncertain_teaser';
  }
  if (ROUTINE_ENGAGEMENT_RE.test(combined)) {
    return 'routine_engagement';
  }
  if (HARD_ACTIONABLE_RE.test(combined)) {
    return 'confirmed_actionable';
  }
  return 'uncertain_teaser';
}

export function buildRichPushContent(params: {
  candidate: SignalCandidate;
  analyzed: AnalyzedSignal;
  projectCtx: ProjectContextSnapshot | null;
}): {
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
} {
  const { candidate, analyzed, projectCtx } = params;
  const handle = candidate.projectHandle;
  const cleanTag = formatCleanCardTitleTag(projectCtx?.chainLabel, projectCtx?.grade);
  const tagSuffix = cleanTag ? `（${cleanTag}）` : '';

  const prefixZh =
    analyzed.certainty === 'security_alert'
      ? '🚨 安全预警'
      : analyzed.certainty === 'confirmed_actionable'
        ? '🔥 确定动态'
        : analyzed.certainty === 'uncertain_teaser'
          ? '🟡 待定预告'
          : '📌 社区动态';

  const baseTitleZh = normalizeTimezonesToUtc8(analyzed.titleZh.replace(/^[@a-zA-Z0-9_]+\s*/, '').trim() || analyzed.titleZh);
  const rawBuiltTitle = `${prefixZh} · @${handle}${tagSuffix}`;
  const titleZh =
    analyzed.certainty === 'security_alert'
      ? normalizeTimezonesToUtc8(analyzed.titleZh)
      : rawBuiltTitle.length <= 42
        ? rawBuiltTitle
        : `${prefixZh} · @${handle}`.slice(0, 42);

  const linesZh: string[] = [];
  if (projectCtx?.oneLinerZh) {
    linesZh.push(`项目定位：${normalizeTimezonesToUtc8(projectCtx.oneLinerZh)}`);
  }
  const sectorZh = String(projectCtx?.sectorLabel || '').trim();
  if (sectorZh && sectorZh.length <= 18 && /[\u4e00-\u9fff]/.test(sectorZh) && !/unannounced|unknown/i.test(sectorZh)) {
    linesZh.push(`赛道标签：${sectorZh}`);
  }
  linesZh.push(`核心内容：${normalizeTimezonesToUtc8(analyzed.summaryZh || baseTitleZh)}`);
  if (analyzed.certainty === 'confirmed_actionable' && projectCtx?.howToPlayZh) {
    linesZh.push(`参与参考：${normalizeTimezonesToUtc8(projectCtx.howToPlayZh.slice(0, 140))}`);
  }
  if (analyzed.certainty !== 'security_alert' && candidate.rawText) {
    const cleanQuote = candidate.rawText.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (cleanQuote) {
      linesZh.push(`原文摘录：“${cleanQuote}${candidate.rawText.length > 120 ? '…' : ''}”`);
    }
  }

  const linesEn: string[] = [];
  if (projectCtx?.oneLinerEn) {
    linesEn.push(`Project: ${projectCtx.oneLinerEn}`);
  }
  linesEn.push(`Update: ${analyzed.summaryEn || analyzed.titleEn}`);

  return {
    titleZh,
    titleEn: analyzed.titleEn,
    summaryZh: linesZh.join('\n'),
    summaryEn: linesEn.join('\n'),
  };
}

const MAX_TRACKED_TWEET_PUSH_AGE_MS = 36 * 3_600_000;

export function createSelectivePushGate(customPolicy?: Partial<PushPolicyConfig>) {
  const policy: PushPolicyConfig = { ...DEFAULT_PUSH_POLICY, ...customPolicy };

  function evaluate(params: {
    candidate: SignalCandidate;
    analyzed: AnalyzedSignal;
    projectCtx: ProjectContextSnapshot | null;
    nowMs?: number;
  }): PushDecision {
    const { candidate, analyzed, projectCtx } = params;
    const rich = buildRichPushContent({ candidate, analyzed, projectCtx });
    const buttonMode: PushDecision['buttonMode'] = analyzed.isClaimLike ? 'claim' : 'inspect';

    // 0. Iron Law 2 — Hard 36h Freshness Gate BEFORE security alert push approval
    if (candidate.sourceType === 'tracked_tweet' && candidate.capturedAt) {
      const occurredMs = Date.parse(candidate.capturedAt);
      const refNowMs = params.nowMs ?? Date.now();
      if (Number.isFinite(occurredMs) && refNowMs - occurredMs > MAX_TRACKED_TWEET_PUSH_AGE_MS) {
        return {
          shouldPush: false,
          poolStatus: 'held_in_pool',
          pushReason: '历史旧推文（超过 36 小时），仅静默归档不触发实时推送或安全熔断',
          buttonMode: 'inspect',
          formattedTitleZh: rich.titleZh,
          formattedTitleEn: rich.titleEn,
          formattedSummaryZh: rich.summaryZh,
          formattedSummaryEn: rich.summaryEn,
          actionUrl: null,
        };
      }
    }

    // 1. Security alerts ALWAYS push immediately (highest priority)
    if (analyzed.certainty === 'security_alert' && policy.allowSecurityAlert) {
      return {
        shouldPush: true,
        poolStatus: 'pushed',
        pushReason: '安全预警直通放行',
        buttonMode: 'inspect',
        formattedTitleZh: rich.titleZh,
        formattedTitleEn: rich.titleEn,
        formattedSummaryZh: rich.summaryZh,
        formattedSummaryEn: rich.summaryEn,
        actionUrl: null,
      };
    }

    // 2. Noise is dismissed and never pushed
    if (analyzed.certainty === 'noise') {
      return {
        shouldPush: false,
        poolStatus: 'dismissed',
        pushReason: '低信噪比噪音，已自动过滤',
        buttonMode,
        formattedTitleZh: rich.titleZh,
        formattedTitleEn: rich.titleEn,
        formattedSummaryZh: rich.summaryZh,
        formattedSummaryEn: rich.summaryEn,
        actionUrl: analyzed.actionUrl,
      };
    }

    // 3. Uncertain teaser -> HOLD IN POOL by default (visible on website, zero phone spam!)
    if (analyzed.certainty === 'uncertain_teaser' && !policy.allowUncertainTeaser) {
      return {
        shouldPush: false,
        poolStatus: 'held_in_pool',
        pushReason: '不确定预告/待核实信号，已暂存信号池（网站可见，不外推）',
        buttonMode: 'inspect',
        formattedTitleZh: rich.titleZh,
        formattedTitleEn: rich.titleEn,
        formattedSummaryZh: rich.summaryZh,
        formattedSummaryEn: rich.summaryEn,
        actionUrl: analyzed.actionUrl,
      };
    }

    // 4. Routine engagement -> HOLD IN POOL by default
    if (analyzed.certainty === 'routine_engagement' && !policy.allowRoutineEngagement) {
      return {
        shouldPush: false,
        poolStatus: 'held_in_pool',
        pushReason: '日常互动/运营动态，已暂存信号池（默认不外推）',
        buttonMode: 'inspect',
        formattedTitleZh: rich.titleZh,
        formattedTitleEn: rich.titleEn,
        formattedSummaryZh: rich.summaryZh,
        formattedSummaryEn: rich.summaryEn,
        actionUrl: analyzed.actionUrl,
      };
    }

    // 5. Translation Quality Gate: NEVER push raw truncated English!
    if (policy.requireVerifiedZh && analyzed.translationQuality !== 'verified_zh') {
      return {
        shouldPush: false,
        poolStatus: 'pending_retranslate',
        pushReason: 'AI 中文翻译未达质检标准，已暂存信号池等待补译，拦截英文原推直发',
        buttonMode,
        formattedTitleZh: rich.titleZh,
        formattedTitleEn: rich.titleEn,
        formattedSummaryZh: rich.summaryZh,
        formattedSummaryEn: rich.summaryEn,
        actionUrl: analyzed.actionUrl,
      };
    }

    // 6. Confirmed actionable (or explicitly policy-enabled teaser/routine) + verified Chinese translation -> ALLOW PUSH!
    if (
      (analyzed.certainty === 'confirmed_actionable' && policy.allowConfirmedActionable) ||
      (analyzed.certainty === 'uncertain_teaser' && policy.allowUncertainTeaser) ||
      (analyzed.certainty === 'routine_engagement' && policy.allowRoutineEngagement)
    ) {
      return {
        shouldPush: true,
        poolStatus: 'pushed',
        pushReason:
          analyzed.certainty === 'confirmed_actionable'
            ? '确定可行动信号且中文翻译质检通过，放行推送'
            : '命中 Owner 策略白名单且中文翻译质检通过，放行推送',
        buttonMode,
        formattedTitleZh: rich.titleZh,
        formattedTitleEn: rich.titleEn,
        formattedSummaryZh: rich.summaryZh,
        formattedSummaryEn: rich.summaryEn,
        actionUrl: analyzed.actionUrl,
      };
    }

    // Default-Hold safety fallback
    return {
      shouldPush: false,
      poolStatus: 'held_in_pool',
      pushReason: '未命中自动外推白名单，默认沉淀至信号池',
      buttonMode,
      formattedTitleZh: rich.titleZh,
      formattedTitleEn: rich.titleEn,
      formattedSummaryZh: rich.summaryZh,
      formattedSummaryEn: rich.summaryEn,
      actionUrl: analyzed.actionUrl,
    };
  }

  return { policy, evaluate };
}
