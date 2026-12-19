/**
 * Pure deterministic parsers & helpers for Owner Chief Chat (handles, filters, chains, L4 watch mandates).
 */

import { extractHandleString } from '@reson/core';
import { redactSecrets } from '../redaction.js';
import type { OwnerChiefAction } from './owner-chief-chat.js';

export type OwnerChiefWatchMandateKind = 'spinoff_watch' | 'window_watch' | 'topic_rescope';

export const OWNER_WATCH_MANDATE_KINDS = new Set<string>([
  'spinoff_watch',
  'window_watch',
  'topic_rescope',
]);

const CHAIN_PATTERNS: ReadonlyArray<{ slug: string; re: RegExp }> = [
  { slug: 'giwa', re: /\bgiwa\b/i },
  { slug: 'elysium', re: /\belysium\b/i },
  { slug: 'hyperevm', re: /\bhyperevm\b|\bhyperliquid\b/i },
  { slug: 'megaeth', re: /\bmegaeth\b/i },
  { slug: 'monad', re: /\bmonad\b/i },
  { slug: 'berachain', re: /\bberachain\b|\bbera\b/i },
  { slug: 'robinhood', re: /\brobinhood\b/i },
  { slug: 'canton', re: /\bcanton\b/i },
  { slug: 'abstract', re: /\babstract\b/i },
  { slug: 'arbitrum', re: /\barbitrum\b|\barb\b/i },
  { slug: 'optimism', re: /\boptimism\b/i },
  { slug: 'ethereum', re: /\bethereum\b|以太坊/i },
  { slug: 'solana', re: /\bsolana\b|\bsol\b/i },
  { slug: 'base', re: /\bbase\b/i },
  { slug: 'sui', re: /\bsui\b/i },
  { slug: 'aptos', re: /\baptos\b/i },
  { slug: 'movement', re: /\bmovement\b/i },
  { slug: 'sonic', re: /\bsonic\b/i },
  { slug: 'bsc', re: /\bbsc\b|\bbnb\s*chain\b/i },
  { slug: 'ink', re: /\bink\b(?=\s*(?:链|生态|chain|network|l2))|(?:链|生态)\s*\bink\b/i },
  { slug: 'near', re: /\bnear\b(?=\s*(?:链|生态|chain|network|protocol))/i },
  { slug: 'ton', re: /\bton\b(?=\s*(?:链|生态|chain|network))/i },
  { slug: 'pearl', re: /\bpearl\b(?=\s*(?:链|生态|chain|network))/i },
  { slug: 'zero', re: /\bzero\b(?=\s*(?:链|生态|chain|network))|zero链/i },
];

const KNOWN_CHAIN_TOKENS = new Set<string>([
  'giwa', 'elysium', 'hyperevm', 'hyperliquid', 'megaeth', 'monad', 'berachain', 'bera',
  'robinhood', 'canton', 'abstract', 'arbitrum', 'arb', 'optimism', 'ethereum', 'eth',
  'solana', 'sol', 'base', 'sui', 'aptos', 'movement', 'sonic', 'bsc', 'bnb', 'ink',
  'near', 'ton', 'pearl', 'zero',
]);

const MANDATE_ID_PREFIX_RE = /^(?:mandate|wm|fb|rule|act|goal)_/i;
const SPINOFF_CUE_RE =
  /发新盘|新盘|新合作|合作|孵化|分拆|派生|衍生|子项目|新项目|发新币|子代币|新币|联手|推出新|spinoff|spin-off|incubat|partner/i;
const CANCEL_WATCH_RE =
  /(?:取消|停止|关闭|解除|删掉|删除|撤掉|撤销|结束|暂停)\s*(?:专项)?(?:盯防|盯紧|盯住|监控|改题|watch\s*mandate|mandate)|(?:cancel|stop|remove|delete|disable)\s+(?:watch\s*)?(?:mandate|watching|watch)\b|(?:取消|停止|关闭|解除|删除|撤掉|撤销).{0,8}\b(?:mandate|wm)_[a-zA-Z0-9_-]+\b/i;
const CREATE_WATCH_RE =
  /盯紧|盯住|重点盯|帮我盯|盯防|监控|改题|重点关注|重点看|新盘通知|新合作通知|(?:打新|测试网|窗口|主网|空投|开盘|上线).{0,10}通知我|watch\s*mandate|set\s+(?:a\s+)?watch/i;
const STATUS_ONLY_MONITOR_RE = /^(?:查看|看下|看看|汇报)?(?:当前|一下)?(?:系统)?监控(?:状态|情况|概况|健康|指标)?[？?。!！]?$/i;

export function extractFirstHandle(text: string): string | undefined {
  const m = text.match(/@([a-zA-Z0-9_]{2,32})/) ||
    text.match(/(?:深研|研究|调研|查一下|分析|降权|静音|屏蔽账号|research|analyze|demote|mute)\s+([a-zA-Z][a-zA-Z0-9_]{1,31})/i);
  return m?.[1] ? extractHandleString(m[1]) || undefined : undefined;
}

export function extractWatchHandle(text: string): string | undefined {
  const explicit = text.match(/@([a-zA-Z0-9_]{2,32})/);
  if (explicit?.[1]) return extractHandleString(explicit[1]) || undefined;

  const bare = text.match(/(?:盯紧|盯住|盯防|监控|watch)\s+([a-zA-Z][a-zA-Z0-9_]{1,31})(?!\s*(?:链|生态|公链|chain|network))/i);
  if (!bare?.[1]) return undefined;
  const candidate = extractHandleString(bare[1]);
  if (!candidate || MANDATE_ID_PREFIX_RE.test(candidate) || KNOWN_CHAIN_TOKENS.has(candidate)) {
    return undefined;
  }
  return candidate;
}

export function extractFilterPattern(text: string): string {
  const quoted = text.match(/[「『"'“]([^」』"'”]{2,80})[」』"'”]/);
  if (quoted?.[1]) return quoted[1].trim();
  return text
    .replace(/^.*?(?:别推|不要推|少推|过滤|屏蔽|不算确认|归入预告|归为预告|filter|block)\s*/i, '')
    .replace(/@[a-zA-Z0-9_]{2,32}/g, ' ')
    .replace(/^(?:这类|这种|关于|包含|带有|所有|全部|一下)\s*/g, '')
    .replace(/(?:这类|这种)?(?:消息|推文|动态|内容|信号|通知|提醒|吧|了|啦|！|!|。|\.)+$/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function extractMandateChainSlug(text: string): string | undefined {
  for (const { slug, re } of CHAIN_PATTERNS) {
    if (re.test(text)) return slug;
  }
  return undefined;
}

export function inferWatchMandateKind(opts: {
  explicitKind?: OwnerChiefWatchMandateKind;
  handle?: string;
  text: string;
}): OwnerChiefWatchMandateKind {
  if (opts.explicitKind) {
    if (!opts.handle && (opts.explicitKind === 'spinoff_watch' || opts.explicitKind === 'window_watch')) {
      return 'topic_rescope';
    }
    return opts.explicitKind;
  }
  if (opts.handle) {
    return SPINOFF_CUE_RE.test(opts.text) ? 'spinoff_watch' : 'window_watch';
  }
  return 'topic_rescope';
}

function extractRescopePattern(msg: string): string {
  const quoted = msg.match(/[「『"'“]([^」』"'”]{2,80})[」』"'”]/);
  if (quoted?.[1]) return quoted[1].trim().slice(0, 120);
  const cleaned = msg
    .replace(/^(?:请|帮我|麻烦|给我)?\s*(?:未来\s*\d+\s*(?:天|日|周|小时|h|d)|近期|这周|本周|接下来)?\s*(?:改题)?\s*(?:重点)?(?:盯紧|盯住|盯防|盯|关注|监控|看)\s*/i, '')
    .replace(/(?:有新动态|有消息|有进展)?(?:马上|立刻|及时)?(?:通知我|提醒我|告诉我|一下|吧|了|啦|！|!|。|\.)+$/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 120);
  return cleaned || msg.slice(0, 120);
}

export function parseCancelWatchMandateIntent(msg: string): { replyZh: string; action: OwnerChiefAction } | null {
  if (!CANCEL_WATCH_RE.test(msg)) return null;
  const idMatch = msg.match(/\b((?:mandate|wm)_[a-zA-Z0-9_-]+)\b|#([a-zA-Z0-9_-]{2,40})/);
  const targetId = idMatch?.[1] || idMatch?.[2];
  const handle = extractWatchHandle(msg);
  const chainSlug = !targetId && !handle ? extractMandateChainSlug(msg) : undefined;
  if (!targetId && !handle && !chainSlug) return null;

  const targetLabel = targetId ? targetId : handle ? `@${handle}` : `${chainSlug} 主题`;
  return {
    replyZh: `好的，已为您取消盯防指令（${targetLabel}）。`,
    action: {
      type: 'cancel_watch_mandate',
      level: 'L1',
      requiresApproval: false,
      ...(targetId ? { targetId } : {}),
      ...(handle ? { handle } : {}),
      ...(chainSlug ? { chainSlug } : {}),
      reasonZh: `按指令取消盯防 ${targetLabel}`,
    },
  };
}

export function parseCreateWatchMandateIntent(msg: string): { replyZh: string; action: OwnerChiefAction } | null {
  if (!CREATE_WATCH_RE.test(msg) || STATUS_ONLY_MONITOR_RE.test(msg)) return null;
  const handle = extractWatchHandle(msg);
  const chainSlug = extractMandateChainSlug(msg);
  const mandateKind = inferWatchMandateKind({ handle, text: msg });
  const instructionZh = redactSecrets(msg).trim().slice(0, 240);
  const quoted = msg.match(/[「『"'“]([^」』"'”]{2,80})[」』"'”]/);
  const pattern = mandateKind === 'topic_rescope'
    ? extractRescopePattern(msg)
    : quoted?.[1] ? quoted[1].trim().slice(0, 120) : undefined;

  if (mandateKind === 'topic_rescope' && !chainSlug && !pattern) return null;
  const kindLabel = mandateKind === 'spinoff_watch'
    ? '关联新盘/合作盯防'
    : mandateKind === 'window_watch'
      ? '关键窗口盯防'
      : '主题改题盯防';
  const scopeLabel = handle ? `@${handle}` : chainSlug ? `${chainSlug.toUpperCase()} / ${pattern}` : pattern;

  return {
    replyZh: `收到，已建立 L1 ${kindLabel}指令（${scopeLabel}），命中条件后将第一时间通知您。`,
    action: {
      type: 'create_watch_mandate',
      level: 'L1',
      requiresApproval: false,
      mandateKind,
      ...(handle ? { handle } : {}),
      ...(chainSlug ? { chainSlug } : {}),
      ...(pattern ? { pattern } : {}),
      instructionZh,
      reasonZh: `建立${kindLabel}：${scopeLabel}`,
    },
  };
}
