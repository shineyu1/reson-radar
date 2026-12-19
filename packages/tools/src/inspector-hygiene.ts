/**
 * Project Inspector Data Hygiene Helpers:
 * 1. Top-narrative vs Latest-updates feed decoupling (`stripFeedOverlapFromNarrative`).
 * 2. Real participation gate extraction (`extractParticipationGates`) without false "no gate" fallback.
 * 3. Explicit expired-deadline detection & activity status auto-downgrade (`evaluateProjectActivityStatus`).
 */

import type { StructuredCostDisplay } from './cost-classifier.js';
import { deriveVetoBadges } from './domain-veto-checks.js';

/* -------------------------------------------------------------------------- */
/* 1. Narrative vs Feed Overlap Decoupling                                    */
/* -------------------------------------------------------------------------- */

function escRe(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function coreComparableCopy(raw: string, opts?: { handle?: string; displayName?: string }): string {
  let base = String(raw || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/^(?:\[[^\]]{1,28}\]|【[^】]{1,28}】)\s*/g, '');
  const handle = String(opts?.handle || '').replace(/^@+/, '').trim();
  const displayName = String(opts?.displayName || '').trim();
  if (handle.length >= 2) base = base.replace(new RegExp(`@?${escRe(handle)}`, 'giu'), '');
  if (displayName.length >= 2) base = base.replace(new RegExp(escRe(displayName), 'giu'), '');
  return base.replace(/[\s·•,，。；;：:()（）【】\[\]"'“”‘’!！?？\-_/@]+/g, '').toLowerCase();
}

function charBigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

export function isTextOverlappingAny(
  candidate: string,
  references: ReadonlyArray<string>,
  opts?: { handle?: string; displayName?: string },
): boolean {
  const c = coreComparableCopy(candidate, opts);
  if (c.length < 10) return false;
  const cBigrams = c.length >= 16 ? charBigrams(c) : null;

  for (const ref of references) {
    const f = coreComparableCopy(ref, opts);
    if (f.length < 10) continue;
    if (c === f) return true;
    if (c.length >= 14 && f.includes(c)) return true;
    if (f.length >= 14 && c.includes(f)) return true;
    if (c.length >= 18 && f.length >= 18 && c.slice(0, 18) === f.slice(0, 18)) return true;
    if (cBigrams && f.length >= 16) {
      const fBigrams = charBigrams(f);
      let hit = 0;
      for (const bg of cBigrams) {
        if (fBigrams.has(bg)) hit += 1;
      }
      const denom = Math.min(cBigrams.size, fBigrams.size);
      if (denom > 0 && hit / denom >= 0.68) return true;
    }
  }
  return false;
}

/**
 * Strips sentences (or trailing clauses) from a top-level summary/one-liner that verbatim
 * duplicate any item in "Latest Updates" (`signal_timeline`, `recent_updates`, `tracking_updates`).
 * Never empties a 1-sentence positioning line unless `allowEmpty` is explicitly true.
 */
export function stripFeedOverlapFromNarrative(
  rawText: string,
  feedTexts: ReadonlyArray<string>,
  opts?: { handle?: string; displayName?: string; allowEmpty?: boolean; lang?: 'zh' | 'en' },
): string {
  const clean = String(rawText || '').trim();
  if (!clean || feedTexts.length === 0) return clean;
  const validFeeds = feedTexts.filter((t) => String(t || '').trim().length >= 8);
  if (validFeeds.length === 0) return clean;

  const isEn = opts?.lang === 'en';
  const sentenceSplitRe = isEn ? /(?<=[.!?])\s+|\n+/ : /[。！？!?\n]+/;
  const rawSentences = clean
    .split(sentenceSplitRe)
    .map((s) => s.trim().replace(/^[，,；;·\s]+|[，,；;·。\s]+$/g, ''))
    .filter(Boolean);

  if (rawSentences.length >= 2) {
    const kept = rawSentences.filter((seg) => !isTextOverlappingAny(seg, validFeeds, opts));
    if (kept.length > 0) {
      return isEn ? kept.join('. ').replace(/\.{2,}/g, '.') : `${kept.join('。')}。`;
    }
    if (opts?.allowEmpty) return '';
    return isEn ? rawSentences[0]! : `${rawSentences[0]!}。`;
  }

  // Single-sentence fallback: check semicolon / em-dash separated trailing update clause
  const clauses = clean
    .split(/[；;]+|\s+[—–-]{2,}\s+/)
    .map((s) => s.trim().replace(/[。！？!?]+$/, ''))
    .filter(Boolean);
  if (clauses.length >= 2) {
    const kept = clauses.filter((cl) => !isTextOverlappingAny(cl, validFeeds, opts));
    if (kept.length > 0 && kept.length < clauses.length) {
      return isEn ? kept.join('; ') : `${kept.join('；')}。`;
    }
  }

  if (opts?.allowEmpty && isTextOverlappingAny(clean, validFeeds, opts)) return '';
  return clean;
}

/* -------------------------------------------------------------------------- */
/* 2. Real Participation Gate Extraction                                      */
/* -------------------------------------------------------------------------- */

export type ParticipationGateCode =
  | 'kyc_required'
  | 'geo_restricted'
  | 'lockup_required'
  | 'fcfs_limited'
  | 'invite_required'
  | 'whitelist_required'
  | 'client_required'
  | 'deposit_required'
  | 'staking_required'
  | 'deposit_or_stake'
  | 'capital_required'
  | 'paid_entry'
  | 'gas_only'
  | 'free'
  | 'no_gate';

export interface ParticipationGateItem {
  code: ParticipationGateCode;
  label_zh: string;
  label_en: string;
  tone: 'restrictive' | 'low_friction';
  evidence?: string;
}

export interface ParticipationGateSummary {
  status: 'gated' | 'low_friction' | 'unknown';
  items: ParticipationGateItem[];
  display_zh: string;
  display_en: string;
}

export interface ExtractParticipationGatesInput {
  vetoBadges?: unknown;
  costDisplay?: Pick<StructuredCostDisplay, 'mode' | 'unit_price_text' | 'is_locked_capital'> | null;
  costBreakdown?: Record<string, unknown> | null;
  texts?: ReadonlyArray<string | null | undefined>;
}

const CLAUSE_SPLIT_RE = /[。！？!?\n；;，,]+/;

function findPositiveGateMatch(corpus: string, posRe: RegExp, negRe: RegExp): string | null {
  const clauses = corpus.split(CLAUSE_SPLIT_RE);
  const re = new RegExp(posRe.source, posRe.flags.includes('g') ? posRe.flags : `${posRe.flags}g`);
  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    for (const m of trimmed.matchAll(re)) {
      const idx = m.index ?? 0;
      const win = trimmed.slice(Math.max(0, idx - 20), Math.min(trimmed.length, idx + m[0].length + 20));
      if (negRe.test(win)) continue;
      return m[0].trim();
    }
  }
  return null;
}

function readActiveVetoSet(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const code = String(rec.code || rec.key || '').trim().toLowerCase();
      if (code && (rec.state === 'yes' || rec.required === true)) out.add(code);
    }
    return out;
  }
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const code = k.trim().toLowerCase();
      if (v === 'yes' || v === true) out.add(code);
      else if (v && typeof v === 'object') {
        const rec = v as Record<string, unknown>;
        if (rec.state === 'yes' || rec.required === true) out.add(code);
      }
    }
  }
  return out;
}

const INVITE_POS_RE =
  /邀请码|内测码|推荐码|邀请制|凭邀请|仅限受邀|需(?:要)?邀请|激活码|\b(?:invite[\s-]?code|referral[\s-]?code|invite[\s-]?only|by\s+invite|access\s+code|early\s+access\s+code)\b/gi;
const INVITE_NEG_RE =
  /无需(?:邀请|推荐|内测)|免邀请|不用邀请|无邀请码|不需要邀请|\b(?:no\s+invite(?:\s+code)?|without\s+invite)\b/i;

const WHITELIST_POS_RE =
  /仅限白名单|凭白名单|白名单(?:专属|用户方可|资格方可|优先资格)|需(?:持有|拥有|具备)(?:白名单|NFT|徽章|通行证|Pass|代币|资产)|仅限(?:NFT|徽章|Pass|代币)?持有者|持仓门槛|\b(?:whitelist[\s-]?only|allowlist[\s-]?only|holders?[\s-]?only|token[\s-]?gated|nft[\s-]?gated|requires?\s+(?:an?\s+)?(?:nft|pass|badge|whitelist|allowlist))\b/gi;
const WHITELIST_NEG_RE =
  /无需白名单|免白名单|开放白名单登记|登记白名单|申请白名单|领取白单|公开开放|所有人均可|\b(?:no\s+whitelist|open\s+to\s+(?:all|everyone))\b/i;

const CLIENT_POS_RE =
  /(?:需|需要|须|先|请)?(?:安装|下载|运行|部署)[^，。；;\n]{0,10}(?:桌面端|客户端|桌面应用|桌面软件|节点(?:客户端|软件|程序)?|本地节点|CLI|命令行|浏览器插件|扩展程序|Chrome\s*插件|App|移动端|软件|程序)|桌面端(?:挂机|节点|运行|挖矿|客户端)|\b(?:install|download|run)\s+(?:the\s+)?(?:desktop(?:\s+app|\s+client)?|client|node|cli|extension|plugin|app|software)\b|\bdesktop\s+(?:app|client)\s+(?:required|needed)\b/gi;
const CLIENT_NEG_RE =
  /无需(?:安装|下载)|免(?:安装|下载)|不用(?:安装|下载)|纯网页|网页端即可|\b(?:no\s+(?:install|download)|web[- ]?only|browser[- ]?only)\b/i;

const DEPOSIT_POS_RE =
  /(?:需|需要|先|请)?(?:充值|入金|存入|预存)(?:\s*(?:至少|最低)?\s*[\d.]+\s*(?:SOL|ETH|USDC|USDT|BNB|BTC|SUI|AVAX|USD|U)?)?|\b(?:deposit\s+(?:at\s+least\s+)?(?:\d+|sol|eth|usdc|usdt|bnb|btc|funds?|capital)|fund\s+(?:your\s+)?(?:wallet|account)|top[\s-]?up(?:\s+wallet)?|pre-?deposit\s+required)\b/gi;
const DEPOSIT_NEG_RE =
  /无需(?:充值|入金|存入|存款|投入资金)|不用(?:充值|入金)|不需要(?:充值|入金)|别充|勿充|不要充|切勿向|0\s*本金|零本金|上线后才|未来(?:若开放)?|尚未公布|\b(?:no\s+deposit|zero\s+deposit|without\s+deposit)\b/i;

const STAKE_POS_RE =
  /质押(?:代币|资产|挖矿|节点|生息|锁仓)?|\bstak(?:e|ing)\s+(?:tokens?|assets?|sol|eth|usdc|usdt|bnb|btc|to\s+participate|required)\b|\brequires?\s+staking\b/gi;
const STAKE_NEG_RE =
  /无需质押|不用质押|免质押|不需要质押|不涉及质押|\b(?:no\s+staking|without\s+staking)\b/i;

const EXPLICIT_NO_GATE_POS_RE =
  /无特殊门槛|无门槛|零门槛|免门槛|所有人均可免费|公开零门槛|\b(?:no\s+(?:special\s+)?(?:gate|barrier|requirements?)|permissionless\s+free\s+entry)\b/gi;
const EXPLICIT_NO_GATE_NEG_RE = /并非无门槛|不是无门槛|有门槛/i;

const GAS_ONLY_TEXT_RE =
  /(?:仅|只)(?:需|付|支付)[^，。；;\n]{0,12}(?:gas|手续费|网络费|矿工费)|\bgas[\s-]?only\b/gi;
const FREE_TEXT_RE =
  /免费(?:参与|注册|铸造|mint|体验|测试网|领(?:取|水|卡包)?|报名|开放|使用)|零撸|0\s*撸|零成本|0\s*成本|测试网领水|\b(?:free\s+(?:to\s+play|mint|entry|access|participation|testnet|claim)|zero[\s-]?cost|no[\s-]?cost)\b/gi;
const FREE_NEG_RE = /非免费|不是免费|收费|付费/i;

export function extractParticipationGates(input: ExtractParticipationGatesInput = {}): ParticipationGateSummary {
  const corpus = (input.texts || [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .join('\n');

  const activeVetos = readActiveVetoSet(input.vetoBadges);
  if (corpus) {
    const derived = deriveVetoBadges({
      veto_badges_json: typeof input.vetoBadges === 'object' && !Array.isArray(input.vetoBadges) ? JSON.stringify(input.vetoBadges) : '{}',
      how_to_play: corpus,
    });
    for (const item of derived.all) {
      if (item.state === 'yes') activeVetos.add(item.key);
    }
  }

  const restrictive: ParticipationGateItem[] = [];
  const pushRestrictive = (code: ParticipationGateCode, label_zh: string, label_en: string, evidence?: string) => {
    if (restrictive.some((x) => x.code === code)) return;
    restrictive.push({ code, label_zh, label_en, tone: 'restrictive', evidence });
  };

  if (activeVetos.has('kyc_required')) pushRestrictive('kyc_required', '需 KYC', 'KYC Required');
  if (activeVetos.has('geo_restricted')) pushRestrictive('geo_restricted', '地区受限', 'Geo-Restricted');
  if (activeVetos.has('lockup_required') || input.costDisplay?.is_locked_capital) {
    pushRestrictive('lockup_required', '需锁仓', 'Lockup');
  }
  if (activeVetos.has('fcfs_limited')) pushRestrictive('fcfs_limited', '名额有限', 'Limited Cap');

  const inviteHit = corpus ? findPositiveGateMatch(corpus, INVITE_POS_RE, INVITE_NEG_RE) : null;
  if (inviteHit) pushRestrictive('invite_required', '需邀请码', 'Invite Code', inviteHit);

  const wlHit = corpus ? findPositiveGateMatch(corpus, WHITELIST_POS_RE, WHITELIST_NEG_RE) : null;
  if (wlHit) pushRestrictive('whitelist_required', '需白名单/持仓', 'Whitelist / Holder', wlHit);

  const clientHit = corpus ? findPositiveGateMatch(corpus, CLIENT_POS_RE, CLIENT_NEG_RE) : null;
  if (clientHit) pushRestrictive('client_required', '需安装客户端', 'Client Required', clientHit);

  const depositHit = corpus ? findPositiveGateMatch(corpus, DEPOSIT_POS_RE, DEPOSIT_NEG_RE) : null;
  const stakeHit = corpus ? findPositiveGateMatch(corpus, STAKE_POS_RE, STAKE_NEG_RE) : null;
  if (depositHit && stakeHit) {
    pushRestrictive('deposit_or_stake', '需充值/质押', 'Deposit / Stake', `${depositHit} / ${stakeHit}`);
  } else if (depositHit) {
    pushRestrictive('deposit_required', '需充值', 'Deposit Required', depositHit);
  } else if (stakeHit) {
    pushRestrictive('staking_required', '需质押', 'Staking Required', stakeHit);
  } else {
    const mode = input.costDisplay?.mode;
    const unitPrice = String(input.costDisplay?.unit_price_text || '').trim();
    if (mode === 'fixed_price') {
      const priceSuffix = unitPrice && unitPrice.length <= 14 ? ` (${unitPrice})` : '';
      pushRestrictive('paid_entry', `需付费${priceSuffix}`, `Paid${priceSuffix}`);
    } else if (mode === 'paid_tba') {
      pushRestrictive('paid_entry', '需付费参与', 'Paid Entry');
    } else if (mode === 'flexible_capital') {
      pushRestrictive('capital_required', '需投入资金', 'Capital Required');
    }
  }

  if (restrictive.length > 0) {
    const top = restrictive.slice(0, 3);
    return {
      status: 'gated',
      items: top,
      display_zh: top.map((g) => g.label_zh).join(' · '),
      display_en: top.map((g) => g.label_en).join(' · '),
    };
  }

  // Low-friction explicit cues (only when no restrictive gate exists)
  const mode = input.costDisplay?.mode;
  if (mode === 'gas_only' || (corpus && findPositiveGateMatch(corpus, GAS_ONLY_TEXT_RE, /无需支付\s*(?:任何)?\s*gas/i))) {
    const item: ParticipationGateItem = { code: 'gas_only', label_zh: '仅付 Gas', label_en: 'Gas Only', tone: 'low_friction' };
    return { status: 'low_friction', items: [item], display_zh: item.label_zh, display_en: item.label_en };
  }
  if (mode === 'free' || (corpus && findPositiveGateMatch(corpus, FREE_TEXT_RE, FREE_NEG_RE))) {
    const item: ParticipationGateItem = { code: 'free', label_zh: '免费参与', label_en: 'Free', tone: 'low_friction' };
    return { status: 'low_friction', items: [item], display_zh: item.label_zh, display_en: item.label_en };
  }
  if (corpus && findPositiveGateMatch(corpus, EXPLICIT_NO_GATE_POS_RE, EXPLICIT_NO_GATE_NEG_RE)) {
    const item: ParticipationGateItem = { code: 'no_gate', label_zh: '明确无门槛', label_en: 'No Gate', tone: 'low_friction' };
    return { status: 'low_friction', items: [item], display_zh: item.label_zh, display_en: item.label_en };
  }

  // Never fabricate "无特殊门槛" when no explicit gate or free info exists!
  return {
    status: 'unknown',
    items: [],
    display_zh: '待确认',
    display_en: 'TBD',
  };
}

/* -------------------------------------------------------------------------- */
/* 3. Expired Deadline Extraction & Activity Status Auto-Downgrade            */
/* -------------------------------------------------------------------------- */

export interface ParsedTextDeadline {
  rawMatch: string;
  deadlineMs: number;
  iso: string;
  expired: boolean;
  labelZh: string;
  labelEn: string;
}

const EN_MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const EN_MONTH_SHORT = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function buildResolvedDeadline(
  yearOpt: number | null,
  month: number,
  day: number,
  hourOpt: number | null,
  minOpt: number | null,
  isUtc: boolean,
  nowMs: number,
  rawMatch: string,
): ParsedTextDeadline | null {
  if (!Number.isFinite(month) || !Number.isFinite(day) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hourOpt !== null && (hourOpt < 0 || hourOpt > 24)) return null;
  if (minOpt !== null && (minOpt < 0 || minOpt > 59)) return null;

  const bjNowYear = new Date(nowMs + 8 * 3_600_000).getUTCFullYear();
  const tz = isUtc ? 'Z' : '+08:00';
  const hh = hourOpt !== null ? (hourOpt === 24 ? 23 : hourOpt) : 23;
  const mm = hourOpt !== null ? (hourOpt === 24 ? 59 : (minOpt ?? 0)) : 59;
  const ss = hourOpt !== null ? '00' : '59';

  const makeMs = (yr: number): number => {
    const ms = Date.parse(`${yr}-${pad2(month)}-${pad2(day)}T${pad2(hh)}:${pad2(mm)}:${ss}${tz}`);
    if (!Number.isFinite(ms)) return NaN;
    // Validate calendar day (reject Feb 30 etc.)
    const check = new Date(ms + (isUtc ? 0 : 8 * 3_600_000));
    if (check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return NaN;
    return ms;
  };

  let year = yearOpt ?? bjNowYear;
  let ms = makeMs(year);
  if (!Number.isFinite(ms)) return null;

  if (yearOpt === null) {
    const halfYearMs = 180 * 86_400_000;
    if (ms - nowMs > halfYearMs) {
      const prev = makeMs(year - 1);
      if (Number.isFinite(prev)) { year -= 1; ms = prev; }
    } else if (nowMs - ms > halfYearMs) {
      const next = makeMs(year + 1);
      if (Number.isFinite(next)) { year += 1; ms = next; }
    }
  }

  const timePart = hourOpt !== null ? ` ${pad2(hourOpt)}:${pad2(minOpt ?? 0)}` : '';
  const tzPart = isUtc && hourOpt !== null ? ' UTC' : '';
  return {
    rawMatch,
    deadlineMs: ms,
    iso: new Date(ms).toISOString(),
    expired: ms <= nowMs,
    labelZh: `${month}月${day}日${timePart}${tzPart}`,
    labelEn: `${EN_MONTH_SHORT[month]} ${day}${timePart}${tzPart}`,
  };
}

// Pattern A: Chinese date + optional time + explicit deadline suffix ("12 月 2 日 08:00 前", "2026年12月2日截止", "11/30 20:00 结束")
// Guard "前" against ranking phrases like "前 500 名" and never match start labels like "11月1日 08:00 起".
const ZH_SUFFIX_DEADLINE_RE =
  /(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日?|[./-]\s*(\d{1,2})(?!\s*[./-]\s*\d))\s*(?:[（(][^）)]{0,14}[）)])?\s*(?:(UTC|GMT|BJ|北京时间)\s*)?(?:(\d{1,2})\s*[:：]\s*(\d{2})\s*(UTC|GMT|UTC\+8|BJ|北京时间)?)?\s*(?:之前|前(?!\s*\d+\s*(?:名|位|个|份|万|千|k|K|%))|截止|结束|停铸|关闭|到期)/gi;

// Pattern B: Chinese deadline prefix + date ("截止至 12 月 2 日 08:00", "截止：2026-12-02 08:00")
const ZH_PREFIX_DEADLINE_RE =
  /(?:截止(?:时间|日期|至)?|结束(?:时间|于)?|有效期至|截至)\s*[:：]?\s*(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日?|[./-]\s*(\d{1,2})(?!\s*[./-]\s*\d))\s*(?:[（(][^）)]{0,14}[）)])?\s*(?:(UTC|GMT|BJ|北京时间)\s*)?(?:(\d{1,2})\s*[:：]\s*(\d{2})\s*(UTC|GMT|UTC\+8|BJ|北京时间)?)?/gi;

// Guard against "截至 12 月 2 日已有 10 万用户" (stats snapshot, not an event deadline)
const STATS_AS_OF_FOLLOW_RE = /^\s*(?:已有|累计|达成|突破|共|超过|总计|约|TVL|用户|粉丝|交易量|地址)/i;

// Pattern C: English deadline prefix + date ("before Dec 2, 08:00 UTC", "ends 2026-12-02", "deadline: Dec 2")
const EN_DEADLINE_RE =
  /\b(?:before|by|until|ends?(?:\s+on|\s+at)?|closes?(?:\s+on|\s+at)?|deadline\s*:?)\s+(?:(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?|(\d{4})-(\d{1,2})-(\d{1,2}))(?:\s*,?\s*(?:at\s+)?(\d{1,2}):(\d{2})\s*(UTC|GMT|UTC\+8|BJ)?)?/gi;

export function extractTextDeadlines(rawText: string, nowMs = Date.now()): ParsedTextDeadline[] {
  const s = String(rawText || '');
  if (!s.trim()) return [];
  const results: ParsedTextDeadline[] = [];
  const seen = new Set<string>();

  const push = (item: ParsedTextDeadline | null) => {
    if (!item) return;
    const key = `${item.deadlineMs}:${item.rawMatch}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  for (const m of s.matchAll(ZH_SUFFIX_DEADLINE_RE)) {
    const yr = m[1] ? Number(m[1]) : null;
    const mo = Number(m[2]);
    const dy = Number(m[3] || m[4]);
    const hr = m[6] !== undefined ? Number(m[6]) : null;
    const mn = m[7] !== undefined ? Number(m[7]) : null;
    const tzRaw = String(m[5] || m[8] || '').toUpperCase();
    const isUtc = tzRaw === 'UTC' || tzRaw === 'GMT';
    push(buildResolvedDeadline(yr, mo, dy, hr, mn, isUtc, nowMs, m[0].trim()));
  }

  for (const m of s.matchAll(ZH_PREFIX_DEADLINE_RE)) {
    const endIdx = (m.index ?? 0) + m[0].length;
    if (m[0].startsWith('截至') && STATS_AS_OF_FOLLOW_RE.test(s.slice(endIdx, endIdx + 16))) continue;
    const yr = m[1] ? Number(m[1]) : null;
    const mo = Number(m[2]);
    const dy = Number(m[3] || m[4]);
    const hr = m[6] !== undefined ? Number(m[6]) : null;
    const mn = m[7] !== undefined ? Number(m[7]) : null;
    const tzRaw = String(m[5] || m[8] || '').toUpperCase();
    const isUtc = tzRaw === 'UTC' || tzRaw === 'GMT';
    push(buildResolvedDeadline(yr, mo, dy, hr, mn, isUtc, nowMs, m[0].trim()));
  }

  for (const m of s.matchAll(EN_DEADLINE_RE)) {
    let yr: number | null = null;
    let mo = NaN;
    let dy = NaN;
    if (m[1]) {
      mo = EN_MONTHS[m[1].toLowerCase()] ?? NaN;
      dy = Number(m[2]);
      yr = m[3] ? Number(m[3]) : null;
    } else if (m[4]) {
      yr = Number(m[4]);
      mo = Number(m[5]);
      dy = Number(m[6]);
    }
    const hr = m[7] !== undefined ? Number(m[7]) : null;
    const mn = m[8] !== undefined ? Number(m[8]) : null;
    const tzRaw = String(m[9] || '').toUpperCase();
    const isUtc = tzRaw !== 'UTC+8' && tzRaw !== 'BJ';
    push(buildResolvedDeadline(yr, mo, dy, hr, mn, isUtc, nowMs, m[0].trim()));
  }

  return results.sort((a, b) => b.deadlineMs - a.deadlineMs);
}

const ALREADY_ENDED_NOTICE_RE = /(?:前期活动|该活动|活动|节点|窗口).{0,6}已于|\b(?:previous\s+campaign|campaign|stage)\s+ended\s+on\b/i;

export function stripExpiredActivityClauses(
  rawText: string,
  nowMs = Date.now(),
  lang: 'zh' | 'en' = 'zh',
): { cleaned: string; strippedCount: number; latestExpired: ParsedTextDeadline | null } {
  const clean = String(rawText || '').trim();
  if (!clean || ALREADY_ENDED_NOTICE_RE.test(clean)) return { cleaned: clean, strippedCount: 0, latestExpired: null };
  const allDeadlines = extractTextDeadlines(clean, nowMs);
  const expiredList = allDeadlines.filter((d) => d.expired);
  if (expiredList.length === 0) return { cleaned: clean, strippedCount: 0, latestExpired: null };

  const sepRe = lang === 'en' ? /(?<=[.!?;])\s+|\n+|,\s+(?=(?:before|by|until|ends?|closes?|deadline)\b)/i : /[。！？!?\n；;]+/;
  const segments = clean.split(sepRe).map((s) => s.trim()).filter(Boolean);
  const kept: string[] = [];
  let strippedCount = 0;

  for (const seg of segments) {
    const segDls = extractTextDeadlines(seg, nowMs);
    if (segDls.some((d) => d.expired) && !segDls.some((d) => !d.expired)) {
      // Try sub-clause split on Chinese comma so positioning before "，" survives (e.g. "HyperEVM 项目，12 月 2 日 08:00 前注册领卡包")
      if (lang !== 'en' && /[，,]/.test(seg)) {
        const subClauses = seg.split(/[，,]+/).map((c) => c.trim()).filter(Boolean);
        const keptSubs = subClauses.filter((c) => {
          const cDls = extractTextDeadlines(c, nowMs);
          if (cDls.some((d) => d.expired) && !cDls.some((d) => !d.expired)) {
            strippedCount += 1;
            return false;
          }
          return true;
        });
        if (keptSubs.length > 0) kept.push(keptSubs.join('，'));
      } else {
        strippedCount += 1;
      }
    } else {
      kept.push(seg);
    }
  }

  const joined = kept
    .map((s) => s.replace(/[，,；;。.\s]+$/, ''))
    .filter(Boolean)
    .join(lang === 'en' ? '. ' : '。');

  return {
    cleaned: joined ? (lang === 'en' ? `${joined}.` : `${joined}。`) : '',
    strippedCount,
    latestExpired: expiredList[0] ?? null,
  };
}

export type ProjectActivityStatusCode = 'open' | 'watching' | 'ended' | 'needs_update' | 'inactive';

export interface ProjectActivityStatusResult {
  status: ProjectActivityStatusCode;
  label_zh: string;
  label_en: string;
  expired_deadline_at: string | null;
  expired_deadline_label_zh: string | null;
  expired_deadline_label_en: string | null;
  reason_zh: string;
  reason_en: string;
}

export interface EvaluateActivityStatusInput {
  poolTier?: string | null;
  zombieWarning?: boolean;
  calendarBucket?: string | null;
  activeMilestones?: ReadonlyArray<{ status?: string | null; starts_at?: string | null; ends_at?: string | null; stage_name?: string | null; time_label?: string | null }>;
  endedMilestones?: ReadonlyArray<{ status?: string | null; ends_at?: string | null; starts_at?: string | null; stage_name?: string | null; time_label?: string | null }>;
  texts?: ReadonlyArray<string | null | undefined>;
  stage?: string | null;
  latestSignalAt?: string | null;
  nowMs?: number;
}

const EXPLICIT_ENDED_STAGE_RE = /^(?:已结束|已截止|活动结束|停止|停运|已关闭|ended|closed|expired)$/i;
const EXPLICIT_UNSCHEDULED_TBA_RE =
  /暂无参与窗口|暂无明确打新|暂无打新|无明确打新|暂未开放|暂无活动|暂无节点|时间待公布|时间未定|暂未公布|待公布|待更新|规则待更新|等待官方更新|\b(?:coming\s*soon|to\s+be\s+announced|awaiting\s+update|tba|tbd)\b/i;
const ACTIVE_PARTICIPATION_CUE_RE =
  /测试网|领水|水龙头|积分|挖矿|质押|节点|挂机|早期访问|抢先体验|持续开放|持续供应|长期开放|长期进行|主网上线|主网开放|公测|内测|运行中|进行中|开放中|已开放|已上线|免费参与|免费领|注册领|拍卖|公售|预售|申领|空投|铸造|交易|\b(?:testnet|faucet|points?|mining|staking|farming|early\s*access|beta|mainnet|ongoing|live(?:\s*now)?|auction|mint|claim|airdrop|supply)\b/i;

export function isMilestoneExpiredByTextOrDate(
  ms: { status?: string | null; starts_at?: string | null; ends_at?: string | null; stage_name?: string | null; time_label?: string | null },
  nowMs = Date.now(),
): boolean {
  const st = String(ms.status || '').trim().toLowerCase();
  if (st === 'ended' || st === 'cancelled') return true;
  const endMs = ms.ends_at ? Date.parse(ms.ends_at) : NaN;
  if (Number.isFinite(endMs) && endMs <= nowMs) return true;
  if (!Number.isFinite(endMs)) {
    const startMs = ms.starts_at ? Date.parse(ms.starts_at) : NaN;
    if (!Number.isFinite(startMs) || startMs <= nowMs) {
      const txt = `${ms.stage_name || ''} ${ms.time_label || ''}`.trim();
      const dls = extractTextDeadlines(txt, nowMs);
      const relevantDls = Number.isFinite(startMs) ? dls.filter((d) => d.deadlineMs >= startMs) : dls;
      if (relevantDls.length > 0 && relevantDls.every((d) => d.expired)) return true;
    }
  }
  return false;
}

export function evaluateProjectActivityStatus(input: EvaluateActivityStatusInput): ProjectActivityStatusResult {
  const nowMs = input.nowMs ?? Date.now();
  const pool = String(input.poolTier || '').trim().toLowerCase();

  if (input.zombieWarning || pool === 'archived') {
    return {
      status: 'inactive', label_zh: '近期停更', label_en: 'Inactive',
      expired_deadline_at: null, expired_deadline_label_zh: null, expired_deadline_label_en: null,
      reason_zh: '项目近期无活跃更新', reason_en: 'No recent project activity',
    };
  }
  if (pool === 'observation') {
    return {
      status: 'watching', label_zh: '观察中', label_en: 'Watching',
      expired_deadline_at: null, expired_deadline_label_zh: null, expired_deadline_label_en: null,
      reason_zh: '早期观察阶段，等待明确参与窗口', reason_en: 'Early observation stage',
    };
  }

  const realActiveMilestones = (input.activeMilestones || []).filter((m) => !isMilestoneExpiredByTextOrDate(m, nowMs));
  if (realActiveMilestones.length > 0) {
    return {
      status: 'open', label_zh: '可参与', label_en: 'Open',
      expired_deadline_at: null, expired_deadline_label_zh: null, expired_deadline_label_en: null,
      reason_zh: '存在进行中或即将开启的官方节点', reason_en: 'Active or upcoming official milestone',
    };
  }

  const corpus = (input.texts || []).filter((t): t is string => Boolean(t && t.trim())).join('\n');
  const deadlines = extractTextDeadlines(corpus, nowMs);
  const hasFutureTextDeadline = deadlines.some((d) => !d.expired);
  const expiredTextDeadlines = deadlines.filter((d) => d.expired);

  const isConfirmedEnded = (
    m: { status?: string | null; starts_at?: string | null; ends_at?: string | null; stage_name?: string | null; time_label?: string | null },
  ): boolean => {
    const st = String(m.status || '').trim().toLowerCase();
    if (st === 'ended' || st === 'cancelled') return true;
    return isMilestoneExpiredByTextOrDate(m, nowMs);
  };

  const endedMsList = [
    ...(input.endedMilestones || []).filter((m) => isConfirmedEnded(m)),
    ...(input.activeMilestones || []).filter((m) => isMilestoneExpiredByTextOrDate(m, nowMs)),
  ];

  let latestExpiredMs = expiredTextDeadlines[0]?.deadlineMs ?? NaN;
  let latestExpiredLabelZh = expiredTextDeadlines[0]?.labelZh ?? null;
  let latestExpiredLabelEn = expiredTextDeadlines[0]?.labelEn ?? null;

  for (const em of endedMsList) {
    const rawTs = em.ends_at || em.starts_at;
    const ms = rawTs ? Date.parse(rawTs) : NaN;
    if (Number.isFinite(ms) && ms <= nowMs && (!Number.isFinite(latestExpiredMs) || ms > latestExpiredMs)) {
      latestExpiredMs = ms;
      const d = new Date(ms + 8 * 3_600_000);
      latestExpiredLabelZh = `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
      latestExpiredLabelEn = `${EN_MONTH_SHORT[d.getUTCMonth() + 1]} ${d.getUTCDate()}`;
    }
  }

  const latestSignalMs = input.latestSignalAt ? Date.parse(input.latestSignalAt) : NaN;
  const hasNewerPostDeadlineSignal =
    Number.isFinite(latestSignalMs) &&
    Number.isFinite(latestExpiredMs) &&
    latestSignalMs > latestExpiredMs + 6 * 3_600_000;

  const isExpiredCalendar = String(input.calendarBucket || '').trim().toLowerCase() === 'expired';
  const isExplicitEndedStage = EXPLICIT_ENDED_STAGE_RE.test(String(input.stage || '').trim());

  if (!hasFutureTextDeadline && (expiredTextDeadlines.length > 0 || endedMsList.length > 0 || isExpiredCalendar || isExplicitEndedStage)) {
    const expiredIso = Number.isFinite(latestExpiredMs) ? new Date(latestExpiredMs).toISOString() : null;
    if (hasNewerPostDeadlineSignal) {
      return {
        status: 'needs_update',
        label_zh: '待更新',
        label_en: 'Needs Update',
        expired_deadline_at: expiredIso,
        expired_deadline_label_zh: latestExpiredLabelZh,
        expired_deadline_label_en: latestExpiredLabelEn,
        reason_zh: latestExpiredLabelZh ? `前期节点已于 ${latestExpiredLabelZh} 截止，新阶段参与规则待更新` : '前期节点已截止，新阶段规则待更新',
        reason_en: latestExpiredLabelEn ? `Previous stage ended ${latestExpiredLabelEn}; awaiting updated rules` : 'Previous stage ended; awaiting update',
      };
    }
    return {
      status: 'ended',
      label_zh: '已结束',
      label_en: 'Ended',
      expired_deadline_at: expiredIso,
      expired_deadline_label_zh: latestExpiredLabelZh,
      expired_deadline_label_en: latestExpiredLabelEn,
      reason_zh: latestExpiredLabelZh ? `活动已于 ${latestExpiredLabelZh} 截止，暂无新动态` : '已知活动节点均已结束，暂无新进展',
      reason_en: latestExpiredLabelEn ? `Campaign ended on ${latestExpiredLabelEn}; no new updates` : 'All recorded campaign stages have ended',
    };
  }

  if (!hasFutureTextDeadline && corpus && EXPLICIT_UNSCHEDULED_TBA_RE.test(corpus) && !ACTIVE_PARTICIPATION_CUE_RE.test(corpus)) {
    return {
      status: 'needs_update',
      label_zh: '待更新',
      label_en: 'Needs Update',
      expired_deadline_at: null,
      expired_deadline_label_zh: null,
      expired_deadline_label_en: null,
      reason_zh: '暂无进行中活动或明确参与窗口，等待官方更新',
      reason_en: 'No active campaign window yet; awaiting official update',
    };
  }

  return {
    status: 'open', label_zh: '可参与', label_en: 'Open',
    expired_deadline_at: null, expired_deadline_label_zh: null, expired_deadline_label_en: null,
    reason_zh: '当前无已截止标记', reason_en: 'No expired deadline detected',
  };
}
