/**
 * Stage 2: Pluggable AI Analyzer & Translation Quality Gate.
 * - Enriches input with project identity context from `intel.db` (if available).
 * - Invokes `BrainAdapter.triageFastEvent` (or any injected analyzer).
 * - Strictly detects raw-English / truncated fallbacks (`fallback_raw`) so untranslated
 *   junk is NEVER mistaken for a push-ready Chinese alert!
 * - Resolves final `certainty` conservatively: if uncertain or teaser, defaults to `uncertain_teaser`.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter, FastEventInput, FastTriageOutput } from '@reson/brain-contract';
import type { SignalCertainty, TranslationQuality } from '@reson/db';
import { sanitizeUserFacingText } from '@reson/core';
import { normalizeCanonicalChain } from '../domain/project-detail-helpers.js';
import { HARD_ACTIONABLE_RE, ROUTINE_ENGAGEMENT_RE, UNCERTAIN_TEASER_RE } from './stage1-rules.js';
import type { AnalyzedSignal, ProjectContextSnapshot, RuleFilterResult, SignalCandidate } from './types.js';

const VIDEO_URL_RE = /\.(?:mp4|m3u8|webm|mov)(?:\?|$)|video\.twimg\.com/i;
const CJK_RE = /[\u4e00-\u9fff]/g;
const RAW_FALLBACK_TITLE_RE = /官方重要动态更新|突发动态\s*·/;
const RAW_FALLBACK_SUMMARY_RE = /发布动态：\s*[a-zA-Z0-9]/;
const CLAIM_LIKE_RE = /\b(claim|airdrop\s+claim|mint\s+(?:is\s+)?live|public\s+sale|wl\s+seat)\b|开放领取|开领|空投申领|开铸|公售开启/i;

export function lookupProjectContext(intelDb: DatabaseSync | null | undefined, handle: string): ProjectContextSnapshot | null {
  if (!intelDb || !handle) return null;
  try {
    const row = intelDb
      .prepare(`
        SELECT handle, display_name, chain_label, chain_slug, sub_narrative, sector_narrative,
               grade, pool_tier, one_liner_zh, one_liner_en, how_to_play_zh, risk_note_zh,
               website_url, canonical_root_domain
        FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1
      `)
      .get(handle) as Record<string, string | null> | undefined;
    if (!row) return null;
    const rawSlug = String(row.chain_slug || '').trim().toLowerCase();
    const rawLabel = String(row.chain_label || '').trim();
    const normChain = normalizeCanonicalChain(rawSlug, rawLabel);
    const cleanChain = normChain && !/^(?:zero|unknown|unknown_chain|unannounced)$/i.test(normChain.slug)
      && !/^(?:zero|unknown|unknown_chain|unannounced)$/i.test(normChain.name)
      ? normChain.name
      : '';
    const rawSector = String(row.sub_narrative || row.sector_narrative || '').trim();
    const cleanSector = /^(?:unannounced|unknown|tba|n\/a|-|—)$/i.test(rawSector) ? '' : rawSector;
    return {
      handle: String(row.handle || handle),
      displayName: String(row.display_name || row.handle || handle),
      chainLabel: cleanChain,
      sectorLabel: cleanSector,
      grade: String(row.grade || '').trim(),
      poolTier: String(row.pool_tier || '').trim(),
      oneLinerZh: String(row.one_liner_zh || '').trim(),
      oneLinerEn: String(row.one_liner_en || '').trim(),
      howToPlayZh: String(row.how_to_play_zh || '').trim(),
      riskNoteZh: String(row.risk_note_zh || '').trim(),
      websiteUrl: String(row.website_url || '').trim(),
      lockedRootDomain: String(row.canonical_root_domain || '').trim().toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function evaluateTranslationQuality(
  titleZh: string,
  summaryZh: string,
  rawText: string,
  isSecurityBreaker: boolean
): TranslationQuality {
  if (isSecurityBreaker) return 'verified_zh';
  const sum = String(summaryZh || '').trim();
  if (!sum) return 'pending';
  if (RAW_FALLBACK_SUMMARY_RE.test(sum)) return 'fallback_raw';

  const cjkMatches = sum.match(CJK_RE) || [];
  const latinChars = (sum.match(/[a-zA-Z]/g) || []).length;
  const rawHasMostlyEnglish = ((rawText.match(/[a-zA-Z]/g) || []).length) > 20 && ((rawText.match(CJK_RE) || []).length) < 4;

  // If original tweet was English and our summary still has almost no Chinese or mimics the raw prefix -> fallback_raw
  if (rawHasMostlyEnglish) {
    if (cjkMatches.length < 6) return 'fallback_raw';
    if (latinChars > cjkMatches.length * 2.5 && RAW_FALLBACK_TITLE_RE.test(titleZh)) return 'fallback_raw';
  }
  if (cjkMatches.length < 4 && sum.length > 15) return 'fallback_raw';
  return 'verified_zh';
}

export function resolveFinalCertainty(params: {
  stage1: RuleFilterResult;
  triage: FastTriageOutput | null;
  rawText: string;
  translationQuality: TranslationQuality;
}): SignalCertainty {
  const { stage1, triage, rawText } = params;
  if (stage1.securityBreaker || stage1.promptInjectionDetected) {
    return 'security_alert';
  }
  if (stage1.verdict === 'drop' || triage?.action === 'ignore' || triage?.action === 'security_alert' || triage?.suspectedCompromised) {
    return 'noise';
  }
  // Explicit deterministic routine engagement (daily case, reply contests, AMA) beats generic LLM push_fast
  if (stage1.certaintyHint === 'routine_engagement' && !HARD_ACTIONABLE_RE.test(rawText)) {
    return 'routine_engagement';
  }
  // Explicit vague teaser without hard actionable keywords ALWAYS stays uncertain_teaser!
  if ((stage1.certaintyHint === 'uncertain_teaser' || UNCERTAIN_TEASER_RE.test(rawText)) && !HARD_ACTIONABLE_RE.test(rawText)) {
    return 'uncertain_teaser';
  }
  // Concrete hard actionable trigger + LLM agrees not to ignore
  if (stage1.certaintyHint === 'confirmed_actionable' || HARD_ACTIONABLE_RE.test(rawText)) {
    return 'confirmed_actionable';
  }
  if (ROUTINE_ENGAGEMENT_RE.test(rawText)) {
    return 'routine_engagement';
  }
  // Default-conservative: if LLM asked for enqueue_deep, or didn't match concrete actionable criteria, hold as uncertain_teaser
  if (triage?.action === 'push_fast' && params.translationQuality === 'verified_zh') {
    return 'confirmed_actionable';
  }
  return 'uncertain_teaser';
}

export interface AiAnalyzerDeps {
  brain: BrainAdapter;
  intelDb?: DatabaseSync | null;
  earlyTeaserEnabled?: boolean;
}

export function createAiAnalyzerStage(deps: AiAnalyzerDeps) {
  async function analyze(
    candidate: SignalCandidate,
    stage1: RuleFilterResult,
    projectCtx: ProjectContextSnapshot | null
  ): Promise<{ analyzed: AnalyzedSignal; triage: FastTriageOutput | null; gatewayFailed: boolean; gatewayError: string }> {
    const isObviousVagueTeaser =
      !stage1.securityBreaker &&
      !stage1.promptInjectionDetected &&
      stage1.certaintyHint !== 'routine_engagement' &&
      (stage1.certaintyHint === 'uncertain_teaser' || UNCERTAIN_TEASER_RE.test(candidate.rawText)) &&
      !HARD_ACTIONABLE_RE.test(candidate.rawText);

    if (deps.earlyTeaserEnabled === false && isObviousVagueTeaser) {
      return {
        triage: null,
        gatewayFailed: false,
        gatewayError: '',
        analyzed: {
          certainty: 'uncertain_teaser',
          translationQuality: 'verified_zh',
          titleZh: '',
          titleEn: '',
          summaryZh: '',
          summaryEn: '',
          actionUrl: null,
          isClaimLike: false,
          rawAction: 'ignore',
          stepsUsed: 0,
        },
      };
    }

    const handle = candidate.projectHandle;
    const lockedRoot = candidate.lockedRootDomain || projectCtx?.lockedRootDomain || '';
    const safePhotos = (candidate.photoUrls || []).filter((u) => /^https?:\/\//i.test(u) && !VIDEO_URL_RE.test(u));

    const triageExternalDomains: string[] = [];
    if (lockedRoot && stage1.allExternalDomains.includes(lockedRoot)) {
      triageExternalDomains.push(lockedRoot);
    }
    for (const fd of stage1.foreignDomains) {
      if (!triageExternalDomains.includes(fd)) triageExternalDomains.push(fd);
    }

    // Attach concise project identity & parent thread context so the AI never translates blind
    const contextHeaderParts: string[] = [];
    if (projectCtx) {
      const meta = [projectCtx.chainLabel, projectCtx.sectorLabel, projectCtx.grade ? `${projectCtx.grade}级` : ''].filter(Boolean).join(' · ');
      contextHeaderParts.push(`[项目档案] ${projectCtx.displayName}${meta ? ` (${meta})` : ''}: ${projectCtx.oneLinerZh || projectCtx.oneLinerEn || ''}`);
    }
    if (candidate.parentContextText) {
      contextHeaderParts.push(`[主推前情] ${candidate.parentContextText.slice(0, 320)}`);
    }
    const enrichedText = contextHeaderParts.length > 0
      ? `${contextHeaderParts.join('\n')}\n[本次动态]\n${stage1.sanitizedText}`
      : stage1.sanitizedText;

    const brainInput: FastEventInput = {
      eventId: candidate.eventId,
      projectHandle: handle,
      sourceType: (candidate.sourceType === 'milestone' || candidate.sourceType === 'manual' ? 'tracked_tweet' : candidate.sourceType),
      text: enrichedText.slice(0, 1500),
      ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
      ...(lockedRoot ? { lockedRootDomain: lockedRoot } : {}),
      externalDomains: triageExternalDomains,
      repliesLocked: Boolean(candidate.repliesLocked),
      photoUrls: safePhotos,
      capturedAt: candidate.capturedAt,
    };

    let triage: FastTriageOutput | null = null;
    let gatewayFailed = false;
    let gatewayError = '';
    const invokeTriageWithTimeout = async (input: FastEventInput, timeoutMs: number): Promise<FastTriageOutput> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        return await Promise.race([
          deps.brain.triageFastEvent(input),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`triageFastEvent hard timeout (${Math.round(timeoutMs / 1000)}s)`)), timeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    if (!stage1.securityBreaker && !stage1.promptInjectionDetected) {
      try {
        triage = await invokeTriageWithTimeout(brainInput, 26_000);
      } catch (err) {
        triage = null;
        gatewayFailed = true;
        gatewayError = String((err as Error)?.message || err || 'triageFastEvent failed').slice(0, 300);
      }
    }

    const isPromptInjection = stage1.promptInjectionDetected;
    const hasHighRiskPhishingDomain = stage1.securityBreaker && stage1.foreignDomains.length > 0;
    const effectiveSecurityBreaker = isPromptInjection || hasHighRiskPhishingDomain;

    const replyLockNoteZh = candidate.repliesLocked ? '（且推文已锁评论区）' : '';

    let rawTitleZh = effectiveSecurityBreaker
      ? isPromptInjection
        ? `🚨 安全拦截 · @${handle} 检测到恶意指令注入`
        : `🚨 钓鱼预警 · @${handle} 检测到高危可疑域名 (${stage1.foreignDomains.join(', ')})`
      : sanitizeUserFacingText(triage?.title.zh || '');
    const rawTitleEn = effectiveSecurityBreaker ? '' : '';

    let rawSummaryZh = effectiveSecurityBreaker
      ? isPromptInjection
        ? `外部文本包含恶意隐藏指令特征，系统已自动隔离拦截。`
        : `检测到疑似盗号/钓鱼域名（${stage1.foreignDomains.join(', ')}，官方域名：${lockedRoot || '待核验'}），系统已屏蔽该可疑链接${replyLockNoteZh}，请勿连接钱包签名。`
      : sanitizeUserFacingText(triage?.summary.zh || '');
    const rawSummaryEn = '';

    let translationQuality = evaluateTranslationQuality(rawTitleZh, rawSummaryZh, candidate.rawText, effectiveSecurityBreaker);

    // Targeted compact pure-translation retry when attempt 1 produced untranslated/fallback copy without gateway failure
    if (
      !gatewayFailed &&
      !effectiveSecurityBreaker &&
      triage?.action !== 'ignore' &&
      translationQuality !== 'verified_zh'
    ) {
      const compactInput: FastEventInput = {
        ...brainInput,
        text: `[请直接翻译为简明中文摘要，勿留未译英文]\n${stage1.sanitizedText.slice(0, 900)}`,
      };
      try {
        const retryTriage = await invokeTriageWithTimeout(compactInput, 12_000);
        const retryTitleZh = sanitizeUserFacingText(retryTriage?.title.zh || '');
        const retrySummaryZh = sanitizeUserFacingText(retryTriage?.summary.zh || '');
        const retryQuality = evaluateTranslationQuality(retryTitleZh, retrySummaryZh, candidate.rawText, false);
        if (retryQuality === 'verified_zh') {
          triage = retryTriage;
          rawTitleZh = retryTitleZh;
          rawSummaryZh = retrySummaryZh;
          translationQuality = retryQuality;
        }
      } catch (retryErr) {
        gatewayFailed = true;
        gatewayError = String((retryErr as Error)?.message || retryErr || 'triageFastEvent retry failed').slice(0, 300);
      }
    }
    const certainty = resolveFinalCertainty({
      stage1,
      triage,
      rawText: candidate.rawText,
      translationQuality,
    });

    // Clean Chinese fallback description when AI timed out (explicitly marked as pending translation, NEVER disguised as verified!)
    const safeTitleZh =
      translationQuality === 'verified_zh'
        ? rawTitleZh || `@${handle} 动态更新`
        : certainty === 'uncertain_teaser'
          ? `@${handle} 疑似预告/待定动态（待补译）`
          : certainty === 'routine_engagement'
            ? `@${handle} 日常社区互动动态（待补译）`
            : `@${handle} 官方动态（待补译）`;

    const safeSummaryZh =
      translationQuality === 'verified_zh'
        ? rawSummaryZh
        : `已收录原推文至信号池（AI 翻译暂未完成，请先查看旁附原文核对）。`;

    const safeActionUrl =
      effectiveSecurityBreaker || triage?.stripExternalLinks
        ? null
        : candidate.sourceUrl && /^https?:\/\//i.test(candidate.sourceUrl)
          ? candidate.sourceUrl
          : `https://x.com/${handle}`;

    const rawAction: AnalyzedSignal['rawAction'] = effectiveSecurityBreaker
      ? 'security_alert'
      : certainty === 'confirmed_actionable' && translationQuality === 'verified_zh'
        ? 'push_fast'
        : certainty === 'noise'
          ? 'ignore'
          : 'enqueue_deep';

    return {
      triage,
      gatewayFailed,
      gatewayError,
      analyzed: {
        certainty,
        translationQuality,
        titleZh: safeTitleZh,
        titleEn: rawTitleEn,
        summaryZh: safeSummaryZh,
        summaryEn: rawSummaryEn,
        actionUrl: safeActionUrl,
        isClaimLike: CLAIM_LIKE_RE.test(candidate.rawText) || CLAIM_LIKE_RE.test(safeSummaryZh),
        rawAction,
        stepsUsed: triage?.stepsUsed ?? 1,
      },
    };
  }

  return { analyze };
}
