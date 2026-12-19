/**
 * Wave 11 — Calendar Enrichment, Action/Cost Classification, Stale One-Shot Detection & Sorting (<240 lines).
 * Pure domain helpers kept separate from `calendar-utils.ts` so all existing milestone invariants stay untouched.
 */

import { parseRawTimestampMs } from './calendar-utils.js';
import { cleanMilestoneCopy } from './copy-hygiene.js';

export type CalendarActionCategory = 'mint_wl' | 'airdrop_claim' | 'testnet_points' | 'mainnet_tge' | 'other';
export type CalendarCostTier = 'free' | 'gas_only' | 'capital' | 'unknown';

export interface CalendarActionMeta {
  category: CalendarActionCategory;
  label_zh: string;
  label_en: string;
}

export interface CalendarCostMeta {
  cost_tier: CalendarCostTier;
  cost_label_zh: string;
}

const ACTION_RULES: ReadonlyArray<{ re: RegExp; meta: CalendarActionMeta }> = [
  {
    re: /\b(?:mint|nft|whitelist|wl|gtd|fcfs|presale|waitlist)\b|白单|白名单|预售|铸造|抽签/i,
    meta: { category: 'mint_wl', label_zh: 'Mint · 白单', label_en: 'Mint · WL' },
  },
  {
    re: /\b(?:airdrop|claim|snapshot)\b|空投|申领|领取|TGE\s*领币|奖励发放|快照/i,
    meta: { category: 'airdrop_claim', label_zh: '空投 · 申领', label_en: 'Airdrop · Claim' },
  },
  {
    re: /\b(?:testnet|faucet|points?|season\s*\d*|staking|node|quest)\b|测试网|领水|积分|质押|节点|交互|任务|挖矿|早期访问/i,
    meta: { category: 'testnet_points', label_zh: '测试网 · 积分', label_en: 'Testnet · Points' },
  },
  {
    re: /\b(?:mainnet|tge|launch)\b|主网|发币|上线|交易开放|发射|开放交易/i,
    meta: { category: 'mainnet_tge', label_zh: '主网 · 上线', label_en: 'Mainnet · TGE' },
  },
];

const FALLBACK_ACTION: CalendarActionMeta = { category: 'other', label_zh: '生态动态', label_en: 'Eco Event' };

export function classifyCalendarActionType(
  stageName: string,
  stageKey?: string,
  oneLiner?: string,
): CalendarActionMeta {
  const primary = [stageName, stageKey].filter(Boolean).join(' ');
  for (const rule of ACTION_RULES) {
    if (rule.re.test(primary)) return rule.meta;
  }
  if (oneLiner) {
    for (const rule of ACTION_RULES) {
      if (rule.re.test(oneLiner)) return rule.meta;
    }
  }
  return FALLBACK_ACTION;
}

const COST_FREE_RE = /免费\s*Mint|零撸|免费|0\s*成本|\bfree\b/i;
const COST_GAS_RE = /\bgas\b|测试币|领水|\bsepolia\b|\btestnet\b/i;
const COST_CAPITAL_RE = /付费|质押|存入|购买|硬件钱包|\bUSDC\b|\bETH\s*买/i;

function matchCostText(text: string): CalendarCostMeta | null {
  if (!text) return null;
  if (COST_FREE_RE.test(text)) return { cost_tier: 'free', cost_label_zh: '零撸/免费' };
  if (COST_GAS_RE.test(text)) return { cost_tier: 'gas_only', cost_label_zh: '仅 Gas' };
  if (COST_CAPITAL_RE.test(text)) return { cost_tier: 'capital', cost_label_zh: '需资金' };
  return null;
}

export function inferCalendarCostTag(
  stageName: string,
  costBreakdownJson?: string | null,
  howToPlayZh?: string | null,
): CalendarCostMeta {
  const fromStage = matchCostText(String(stageName || ''));
  if (fromStage) return fromStage;

  let parsedCost: Record<string, unknown> | null = null;
  if (costBreakdownJson) {
    try {
      const obj = JSON.parse(costBreakdownJson) as unknown;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsedCost = obj as Record<string, unknown>;
    } catch {
      parsedCost = null;
    }
  }

  const fromHowTo = matchCostText(String(howToPlayZh || ''));
  if (fromHowTo) return fromHowTo;

  if (parsedCost) {
    const tier = String(parsedCost.tier ?? parsedCost.cost_tier ?? '').trim().toLowerCase();
    if (tier === 'free' || tier === 'zero' || tier === 'zero_cost') {
      return { cost_tier: 'free', cost_label_zh: '零撸/免费' };
    }
    if (tier === 'gas_only' || tier === 'gas' || tier === 'testnet') {
      return { cost_tier: 'gas_only', cost_label_zh: '仅 Gas' };
    }
    if (tier === 'capital' || tier === 'paid' || tier === 'deposit' || tier.includes('capital')) {
      return { cost_tier: 'capital', cost_label_zh: '需资金' };
    }
    const costBlob = [parsedCost.label, parsedCost.summary_zh, parsedCost.entry_and_cost_zh]
      .filter((v): v is string => typeof v === 'string')
      .join(' ');
    const fromBlob = matchCostText(costBlob);
    if (fromBlob) return fromBlob;
  }

  return { cost_tier: 'unknown', cost_label_zh: '' };
}

const EXPLICIT_CONTINUOUS_RE = /(持续开放|长期开放|长期进行|进行中|ongoing|live\s*now)/i;
const STALE_ONE_SHOT_RE =
  /(截止|关闭|结束|\bcloses\b|FCFS|限免|免费注册窗口|限时|支付通道开放至|开跑|分会启动|免费\s*Mint|Mint\s*开放|开源|代码库|今日[（(]\d|[（(]今日[）)])/i;

export function isStaleOneShotMilestone(
  row: {
    stage_name_zh?: string;
    stage_name_en?: string;
    stage_key?: string;
    starts_at?: string | null;
    ends_at?: string | null;
  },
  nowMs: number,
): boolean {
  if (row.ends_at && String(row.ends_at).trim()) return false;
  const startMs = parseRawTimestampMs(row.starts_at, nowMs);
  if (startMs === null || startMs > nowMs) return false;

  const ageMs = nowMs - startMs;
  const text = [row.stage_name_zh, row.stage_name_en, row.stage_key].filter(Boolean).join(' ');
  if (ageMs > 6 * 3600_000 && STALE_ONE_SHOT_RE.test(text)) return true;
  if (EXPLICIT_CONTINUOUS_RE.test(text) && ageMs < 180 * 86_400_000) return false;
  if (ageMs > 90 * 86_400_000) return true;
  return false;
}

const TBA_NOISE_RE = /(Series\s*[A-G]|融资|演讲嘉宾|赞助申请|赞助商|API\s*工具包|代码库开源|招聘)/i;
const TBA_ACTIONABLE_CUE_RE = /(Mint|白单|白名单|空投|申领|测试网|积分|主网|发币|TGE|领水|质押|Waitlist|预售)/i;
const PROMO_NON_EXEC_RE =
  /(展位|峰会|区块链周|推荐赛|返现|\bAMA\b|圆桌|直播|Space\s*直播|Meetup|Conference|Summit|Booth|Black\s*Friday)/i;
const LOW_VALUE_CEX_PROMO_RE =
  /(现货交易赛|合约交易赛|交易大赛|交易赛.*奖池|0\s*手续费交易|零手续费交易|推荐好友奖励|邀请好友各得|拉新返佣|\bspot\s+trading\s+competition\b)/i;
const CEX_HANDLE_SET = new Set(['htx_global', 'mexc_official', 'gate_io', 'bitgetglobal', 'kucoincom', 'bingxofficial']);

export function isNonActionableCalendarNoise(stageName: string, stageKey?: string): boolean {
  const text = [stageName, stageKey].filter(Boolean).join(' ');
  return TBA_NOISE_RE.test(text) && !TBA_ACTIONABLE_CUE_RE.test(text);
}

export function isNonExecutableCalendarPromo(stageName: string, stageKey?: string): boolean {
  const text = [stageName, stageKey].filter(Boolean).join(' ');
  return PROMO_NON_EXEC_RE.test(text) && !TBA_ACTIONABLE_CUE_RE.test(text);
}

export function isLowValueCalendarPromo(stageName: string, projectHandle?: string | null): boolean {
  const h = String(projectHandle || '').trim().toLowerCase();
  if (CEX_HANDLE_SET.has(h)) return true;
  return LOW_VALUE_CEX_PROMO_RE.test(String(stageName || ''));
}

export function cleanCalendarStageCopy(raw: string, nowMs: number): string {
  const base = cleanMilestoneCopy(raw, nowMs);
  if (!base) return '';
  let s = base
    .replace(/今日[（(](\d{1,2}月\d{1,2}日)[）)]/g, '$1')
    .replace(/[（(]今日[）)]/g, '')
    .replace(/[（(]\s*预计时间[^）)]*[）)]/gi, '')
    .replace(/[（(]\s*UTC\+8\s*[,，]\s*原[^）)]*[）)]/gi, '');
  let seenBj = false;
  s = s.replace(/[（(]\s*北京(?:时间)?\s*\d{1,2}:\d{2}(?:\s*UTC\+8)?\s*[）)]/gi, (m) => {
    if (seenBj) return '';
    seenBj = true;
    return m;
  });
  if (/北京(?:时间)?\s*\d{1,2}:\d{2}/.test(s.replace(/[（(]\s*北京(?:时间)?\s*\d{1,2}:\d{2}(?:\s*UTC\+8)?\s*[）)]/gi, ''))) {
    s = s.replace(/[（(]\s*北京(?:时间)?\s*\d{1,2}:\d{2}(?:\s*UTC\+8)?\s*[）)]/gi, '');
  }
  return s
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,；;·\s]+|[，,；;·\s]+$/g, '')
    .trim();
}

export function normalizeCalendarTimestampIso(
  raw: string | null | undefined,
  nowMs: number,
): string | null {
  if (!raw || !String(raw).trim()) return null;
  const ms = parseRawTimestampMs(raw, nowMs);
  return ms !== null && Number.isFinite(ms) ? new Date(ms).toISOString() : String(raw).trim();
}

export function computeEffectiveAt(
  startsAt: string | null,
  endsAt: string | null,
  nowMs: number,
): string | null {
  const startMs = parseRawTimestampMs(startsAt, nowMs);
  if (startMs !== null && startMs > nowMs) return new Date(startMs).toISOString();
  const endMs = parseRawTimestampMs(endsAt, nowMs);
  if (endMs !== null && endMs > nowMs) return new Date(endMs).toISOString();
  if (startMs !== null) return new Date(startMs).toISOString();
  if (endMs !== null) return new Date(endMs).toISOString();
  return startsAt || endsAt || null;
}

export function gradeSortRank(grade?: string | null): number {
  const g = String(grade || '').trim().toUpperCase();
  if (g === 'S') return 0;
  if (g === 'A') return 1;
  if (g === 'B') return 2;
  if (g === 'C') return 3;
  return 4;
}

export function sortCalendarItemsChronologically<
  T extends { effective_at?: string | null; starts_at?: string | null; ends_at?: string | null; grade?: string | null },
>(items: T[], nowMs: number): T[] {
  return [...items].sort((a, b) => {
    const aMs = parseRawTimestampMs(a.effective_at || a.starts_at || a.ends_at, nowMs) ?? Number.MAX_SAFE_INTEGER;
    const bMs = parseRawTimestampMs(b.effective_at || b.starts_at || b.ends_at, nowMs) ?? Number.MAX_SAFE_INTEGER;
    if (aMs !== bMs) return aMs - bMs;
    return gradeSortRank(a.grade) - gradeSortRank(b.grade);
  });
}

export function buildCalendarDedupKey(
  handleLower: string,
  startsAt: string | null,
  endsAt: string | null,
  stageKey?: string | null,
  stageName?: string | null,
  nowMs = Date.now(),
): string {
  const dateDay = String(startsAt || endsAt || '').slice(0, 10);
  if (dateDay) return `${handleLower}:${dateDay}`;
  const cleanTitle = cleanCalendarStageCopy(String(stageName || ''), nowMs)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
  const normKey = cleanTitle
    ? cleanTitle.slice(0, 20)
    : String(stageKey || 'tba').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return `${handleLower}:tba:${normKey || 'tba'}`;
}
