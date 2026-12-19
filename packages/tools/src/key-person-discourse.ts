/**
 * Wave 19 — Key-Person Action Extractor & Local-Context Anti-Noise Relevance Scorer (<240L).
 * Distinguishes direct replies, pure retweets, quote endorsements, and body @mentions while
 * enforcing ±80-char local-window anti-distant-noise filtering (`防范围偏远噪音`).
 */

import { HARD_INFRA_HANDLES, INFRA_HANDLES } from '@reson/core';
import { normHandle } from './types.js';
import type { XTweetRecord } from './x-fetcher-helpers.js';

export type KeyPersonActionType = 'direct_reply' | 'pure_retweet' | 'quote_endorse' | 'body_mention';

export interface LocalContextRelevanceResult {
  relevanceScore: number;
  localContext: string;
  drop: boolean;
  dropReason?: string;
}

export interface ExtractedKeyPersonAction {
  targetHandle: string;
  actionType: KeyPersonActionType;
  actionWeight: number;
  relevanceScore: number;
  localContext: string;
  drop: boolean;
  dropReason?: string;
}

const VALID_HANDLE_RE = /^[a-z0-9_]{3,20}$/;

const HOSTILE_OR_SCAM_WARNING_RE =
  /\b(?:scam|rug|rugged|honeypot|fake|phishing|spam|blocked|unsubscribe|fraud|drainer|impersonat\w*|beware\s+of)\b|骗局|貔貅|跑路|维权|拉黑|骗子|垃圾盘|钓鱼|仿盘|别碰|收割盘/i;

const PROTOCOL_OR_THESIS_RE =
  /\b(?:bullish|cooking|congrats|congratulations|shipped|shipping|live|testnet|mainnet|backed|building|built|integrated|integrating|alpha|launch(?:ed|ing|pad)?|protocol|product|vault|dex|perps?|lending|staking|airdrop|points?|whitelist|waitlist|sdk|api|github|docs|audit|seed|funding|raised|exciting|impressive|solid|great\s+team|check\s+out|using|trying|love\s+what)\b|看好|上线|交互|实测|格局|支持|牛逼|强推|测试网|主网|积分|空投|白单|白名单|候补|机制|协议|产品|团队|合作|孵化|融资|领投|打新|好用|值得关注/i;

const SUPPORT_OR_CONSTRUCTIVE_REPLY_RE =
  /\b(?:bullish|cooking|congrats|congratulations|shipped|live|awesome|amazing|huge|great|nice|clean|solid|excited|exciting|interesting|love|impressed|based|lfg|dm|dms|check|trying|testing|built|building|protocol|testnet|mainnet|alpha|welcome|fire|insane|brilliant|strong|support|proud|well\s+done|let'?s\s+go)\b|看好|恭喜|支持|牛|强|上线|实测|好用|厉害|格局|值得|私信|加油|期待|已冲|测试|体验|不错|很稳/i;

const POSITIVE_CUE_GLOBAL_RE =
  /\b(?:bullish|cooking|congrats|shipped|live|testnet|mainnet|backed|building|integrated|alpha|launch(?:ed|pad)?|protocol|vault|dex|perps?|airdrop|points?|audit|funding|solid)\b|看好|上线|交互|实测|格局|支持|测试网|主网|积分|空投|融资|领投/gi;

function isIgnoredTarget(handle: string, scout: string): boolean {
  if (!handle || !VALID_HANDLE_RE.test(handle) || /^\d+$/.test(handle)) return true;
  if (handle === scout) return true;
  return HARD_INFRA_HANDLES.has(handle) || INFRA_HANDLES.has(handle);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sliceLocalWindow(text: string, targetHandle: string): string {
  const re = new RegExp(`(?:^|[^a-z0-9_])@${escapeRegExp(targetHandle)}(?=[^a-z0-9_]|$)`, 'i');
  const match = re.exec(text);
  if (!match || match.index === undefined) return text.slice(0, 180);
  const atPos = match.index + (match[0].startsWith('@') ? 0 : 1);
  const endPos = atPos + targetHandle.length + 1;
  const start = Math.max(0, atPos - 80);
  const end = Math.min(text.length, endPos + 80);
  return text.slice(start, end).trim().slice(0, 180);
}

export function evaluateLocalContextRelevance(
  fullText: string,
  targetHandle: string,
  totalMentionsInTweet: number,
): LocalContextRelevanceResult {
  const cleanTarget = normHandle(targetHandle);
  const text = String(fullText || '').replace(/\s+/g, ' ').trim();
  const localContext = cleanTarget ? sliceLocalWindow(text, cleanTarget) : text.slice(0, 180);

  if (!localContext) {
    return { relevanceScore: 0, localContext: '', drop: true, dropReason: 'empty_context' };
  }
  if (HOSTILE_OR_SCAM_WARNING_RE.test(localContext)) {
    return { relevanceScore: 0, localContext, drop: true, dropReason: 'negative_or_scam_warning' };
  }

  const mentionCount = Math.max(1, Math.floor(Number(totalMentionsInTweet || 1)));
  if (mentionCount >= 3) {
    const nonHandleText = localContext
      .replace(/@[a-z0-9_]+/gi, '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/[\s,.;:!?()[\]{}|/\\·•—–\-+#&*@"'`~]+/g, '');
    if (nonHandleText.length < 12 || !PROTOCOL_OR_THESIS_RE.test(localContext)) {
      return {
        relevanceScore: 22,
        localContext,
        drop: true,
        dropReason: 'distant_or_rollcall_tag_noise',
      };
    }
  }

  const cueHits = new Set<string>();
  for (const m of localContext.matchAll(POSITIVE_CUE_GLOBAL_RE)) {
    if (m[0]) cueHits.add(m[0].toLowerCase());
  }

  let score = mentionCount >= 3 ? 55 : 58;
  if (mentionCount === 1) score += 10;
  else if (mentionCount === 2) score += 4;
  if (cueHits.size >= 1) score += 12;
  if (cueHits.size >= 2) score += 8;
  if (cueHits.size >= 3) score += 6;

  return {
    relevanceScore: Math.max(55, Math.min(96, score)),
    localContext,
    drop: false,
  };
}

export function extractKeyPersonActionsFromTweet(
  tw: Pick<XTweetRecord, 'author' | 'isOwn' | 'replyingTo' | 'text' | 'quote'>,
  scoutHandle: string,
): ExtractedKeyPersonAction[] {
  const scout = normHandle(scoutHandle);
  const text = String(tw?.text || '').replace(/\s+/g, ' ').trim();
  const snippet = text.slice(0, 180);
  const seenTargets = new Set<string>();
  const actions: ExtractedKeyPersonAction[] = [];

  // 1. Pure retweet (!isOwn && author !== scout)
  if (!tw.isOwn) {
    const rtTarget = normHandle(tw.author);
    if (!isIgnoredTarget(rtTarget, scout)) {
      seenTargets.add(rtTarget);
      actions.push({
        targetHandle: rtTarget,
        actionType: 'pure_retweet',
        actionWeight: 1.25,
        relevanceScore: 82,
        localContext: snippet,
        drop: false,
      });
    }
  }

  // 2. Quote endorsement (quote.author !== scout)
  if (tw.quote?.author) {
    const qTarget = normHandle(tw.quote.author);
    if (!isIgnoredTarget(qTarget, scout) && !seenTargets.has(qTarget)) {
      seenTargets.add(qTarget);
      const neg = HOSTILE_OR_SCAM_WARNING_RE.test(text);
      actions.push({
        targetHandle: qTarget,
        actionType: 'quote_endorse',
        actionWeight: 1.3,
        relevanceScore: neg ? 0 : 86,
        localContext: snippet,
        drop: neg,
        ...(neg ? { dropReason: 'negative_or_scam_warning' } : {}),
      });
    }
  }

  // 3. Direct reply (replyingTo !== scout)
  if (tw.replyingTo) {
    const rTarget = normHandle(tw.replyingTo);
    if (!isIgnoredTarget(rTarget, scout) && !seenTargets.has(rTarget)) {
      seenTargets.add(rTarget);
      const replyBody = text.replace(/^(?:@[a-z0-9_]+\s*)+/i, '').trim();
      const neg = HOSTILE_OR_SCAM_WARNING_RE.test(text);
      const constructive =
        replyBody.length >= 4 &&
        (SUPPORT_OR_CONSTRUCTIVE_REPLY_RE.test(replyBody) ||
          PROTOCOL_OR_THESIS_RE.test(replyBody) ||
          replyBody.length >= 16);
      const drop = neg || !constructive;
      const dropReason = neg
        ? 'negative_or_scam_warning'
        : !constructive
          ? 'thin_or_non_constructive_reply'
          : undefined;
      actions.push({
        targetHandle: rTarget,
        actionType: 'direct_reply',
        actionWeight: 1.35,
        relevanceScore: drop ? (neg ? 0 : 30) : 88,
        localContext: snippet,
        drop,
        ...(dropReason ? { dropReason } : {}),
      });
    }
  }

  // 4. Body @mentions with local-window anti-distant-noise relevance check
  const mentionList: string[] = [];
  const mentionSeen = new Set<string>();
  for (const m of text.matchAll(/(?:^|[^a-z0-9_])@([a-z0-9_]{3,15})(?=[^a-z0-9_]|$)/gi)) {
    const h = normHandle(m[1]);
    if (h && !mentionSeen.has(h)) {
      mentionSeen.add(h);
      mentionList.push(h);
    }
  }
  const totalMentions = mentionList.length;
  for (const mTarget of mentionList) {
    if (isIgnoredTarget(mTarget, scout) || seenTargets.has(mTarget)) continue;
    seenTargets.add(mTarget);
    const rel = evaluateLocalContextRelevance(text, mTarget, totalMentions);
    actions.push({
      targetHandle: mTarget,
      actionType: 'body_mention',
      actionWeight: 0.85,
      relevanceScore: rel.relevanceScore,
      localContext: rel.localContext,
      drop: rel.drop,
      ...(rel.dropReason ? { dropReason: rel.dropReason } : {}),
    });
  }

  return actions;
}
