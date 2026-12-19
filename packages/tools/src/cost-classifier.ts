/**
 * Module M4 Pure Engine — Deterministic Participation Cost Classifier.
 * Distinguishes 6 crystal-clear cost modes without confusing fundraising/TVL/airdrop pools
 * with user participation cost.
 */

export type CostDisplayMode =
  | 'free'
  | 'gas_only'
  | 'fixed_price'
  | 'flexible_capital'
  | 'paid_tba'
  | 'undisclosed';

export interface ProjectCostClassifierInput {
  costBreakdown?: Record<string, unknown> | null;
  howToPlayZh?: string;
  howToPlayEn?: string;
  oneLinerZh?: string;
  riskNoteZh?: string;
  riskNoteEn?: string;
  stage?: string;
  poolTier?: string;
}

export interface StructuredCostDisplay {
  mode: CostDisplayMode;
  badge_zh: string;
  badge_en: string;
  headline_zh: string;
  headline_en: string;
  detail_zh: string;
  detail_en: string;
  unit_price_text: string;
  is_locked_capital: boolean;
}

const LOCKED_CAPITAL_RE =
  /锁仓|锁定\s*\d+|质押锁定|不可提前赎回|解锁周期|\b(?:lock[\s-]?up|locked\s+for|vesting\s+period|cliff|stake\s+and\s+lock)\b/i;
const NO_LOCK_RE = /无锁仓|随时赎回|随时提现|no\s+lock[\s-]?up|unlock\s+anytime|instant\s+withdraw/i;

const MACRO_NON_COST_RE =
  /融资|募资|估值|市值|总供应|空投池|空投总量|奖池|奖金池|瓜分|奖金|奖励|总奖|补贴|激励|排行榜|白单池|发行量|总计|累计|万份|亿|\b(?:tvl|fdv|mcap|market\s*cap|valuation|raised|funding|series\s*[a-f]|seed\s*round|prize\s*pool|reward\s*pool|allowlist\s*pool|wl\s*pool|airdrop\s*pool|rewards?|prize|giveaway|raffle|leaderboard|incentive|pool|total\s*supply|grant|bounty|backed\s+by)\b/i;

const USER_COST_CUE_RE =
  /铸造|单价|每份|每张|每个|每枚|门票|公售|售价|价格|定价|起投|最低|入场|盲盒|单抽|购买|购入|需支付|支付|费用|\b(?:mint|fee|price|cost|per\s*(?:nft|mint|unit|ticket|pass|box|seat|item)?|ticket|pass|subscription|entry|pay|buy|purchase|deposit|stake|minimum|min)\b/i;

const TIGHT_EXPLICIT_PRICE_PREFIX_RE =
  /(?:单价|售价|铸造价|公售价|门票(?:价)?|价格|定价|起投|最低|mint\s*price|sale\s*price|unit\s*price|ticket\s*price|entry\s*fee|price(?:\s*is)?)\s*[:：]?\s*$/i;

const TIGHT_PER_UNIT_SUFFIX_RE =
  /^\s*(?:\/\s*(?:份|张|个|枚|次|抽|nft|mint|unit|ticket|pass)|每(?:份|张|个|枚|抽)|per\s+(?:unit|mint|nft|ticket|pass))/i;

const FREE_MINT_CUE_RE = /免费\s*(?:mint|铸造)|\bfree\s+mint\b|\bmint\s+free\b/i;
const PAID_TIER_PRICE_CUE_RE = /公售价|铸造价|单价|售价|付费\s*mint|\b(?:paid\s+mint|mint\s+price|sale\s+price|unit\s+price)\b/i;

const UNIT_ITEM_CUE_RE =
  /\/\s*(?:份|张|个|枚|次|抽|nft|mint|unit|ticket|pass)|每(?:份|张|个|枚|抽)|铸造|门票|盲盒|单抽|单价|\b(?:mint|nft|ticket|pass|per\s+(?:unit|mint|nft|ticket|pass|item))\b/i;

const MIN_THRESHOLD_CUE_RE = /起投|最低|至少|门槛|\b(?:min(?:imum)?|at\s+least|starting\s+at|deposit|stake)\b/i;

const GAS_ONLY_RE =
  /(?:仅|只)(?:需|付|自备|支付)?[^，。；,.!?]{0,14}(?:gas|手续费|矿工费|网络费)|(?:纯|少量|微薄)\s*(?:链上\s*)?gas|gas\s*费|(?:BTC|ETH|SOL|BNB|链上|网络|矿工)\s*手续费|手续费|网络费|矿工费|\b(?:gas[\s-]?only|only\s+(?:pay\s+|need\s+)?(?:[a-z0-9-]+\s+){0,2}gas|minimal\s+gas|on-?chain\s+gas)\b/i;

const FREE_RE =
  /零撸|0\s*撸|零成本|0\s*成本|免费\s*(?:参与|注册|铸造|mint|领|体验|报名)|测试网|领水|填表|登记\s*waitlist|领取白单|白单席位|官推(?:下)?回复|社交任务|\b(?:free\s*(?:mint|to\s*play|entry|access|claim|registration|signup|waitlist)|mint\s*free|zero[\s-]?cost|no[\s-]?cost|testnet|faucet|waitlist\s+signup|wl\s+seat|whitelist\s+seat|reply\s+under\s+the\s+tweet)\b/i;

const CORE_CAPITAL_PRINCIPAL_RE =
  /(?:拆包|买包|开包|开箱|参与|下注|交易|质押|存入|预存|认购|铸造|买卡).{0,12}(?:需|需要|使用|消耗|投入).{0,10}(?:USDC|USDT|USDe|ETH|SOL|BTC|BNB|HYPE|本金|真金|资金)|(?:需|需要)\s*(?:USDC|USDT|ETH|SOL|BTC|BNB)?\s*本金|用\s*(?:USDC|USDT|ETH|SOL|BTC|BNB)\s*(?:拆|买|开|购|存|质押)|(?:单钱包|单号|每人).{0,10}限额.{0,8}\d+[kK]?[uU]|本金磨损|亏损差价|\b(?:requires?\s+(?:usdc|usdt|eth|sol|btc)\s+(?:capital|principal|deposit|to\s+rip|to\s+buy)|real\s+capital\s+required|paid\s+in\s+usdc)\b/gi;

const NEGATIVE_PRINCIPAL_DISCLAIMER_RE =
  /别充本金|勿充本金|不要充本金|零本金|0\s*本金|无需本金|非本金|0\s*成本|零成本|别为刷分付费|无需投入资金|无需支付(?:任何)?(?:资金|费用|gas)|无需购买费用|无需充值|不需要充值|不收费|均免费|资金需求尚未公布|交易资金尚未公布|上线后才涉及资金|上线后的交易资金|上线后交易才涉及资金|后续交易|功能开放后|正式上线后|未来(?:若开放)?|资本投入尚未公布|是否需要[^，。；\n]{0,20}尚未公布|no\s+principal|zero\s+principal/i;

const FREE_WAITLIST_NO_CAPITAL_RE = /无需投入资金|无需支付(?:任何)?(?:资金|费用|gas)|无需购买费用|无需充值|不需要充值|0\s*成本|零成本|不收费|均免费/i;
const EXPLICIT_PRESENT_FREE_RE =
  /当前(?:阶段)?(?:[^，。；]{0,24})?(?:无需充值|不需要充值|无需投入资金|无需购买费用|无需支付(?:任何)?(?:资金|费用|gas)|均免费|不收费)|上线前无需投入资金/i;
const ACTIVE_PRESENT_SPEND_RE = /(?:拆包|买包|开包|开箱|充值|存入|质押)/g;

function hasCoreCapitalPrincipalOverride(text: string): boolean {
  for (const m of text.matchAll(CORE_CAPITAL_PRINCIPAL_RE)) {
    const idx = m.index ?? 0;
    const win = text.slice(Math.max(0, idx - 26), Math.min(text.length, idx + m[0].length + 26));
    if (NEGATIVE_PRINCIPAL_DISCLAIMER_RE.test(win)) continue;
    return true;
  }
  return false;
}

function hasActivePresentPrincipalSpend(text: string): boolean {
  for (const m of text.matchAll(ACTIVE_PRESENT_SPEND_RE)) {
    const idx = m.index ?? 0;
    const win = text.slice(Math.max(0, idx - 20), Math.min(text.length, idx + m[0].length + 20));
    if (NEGATIVE_PRINCIPAL_DISCLAIMER_RE.test(win) || /上线后|未来|尚未公布|勿向|切勿|不建议/.test(win)) continue;
    return true;
  }
  return false;
}

const FLEXIBLE_CAPITAL_RE =
  /质押|存入|预存|存币|提供流动性|组\s*lp|添加流动性|刷交易量|刷量|交易量|合约交易|永续交易|借贷|金库|收益池|金额自定|丰俭由人|任意金额|需资金|\b(?:stak(?:e|ing)|pre-?deposit|deposit|vault|provide\s+liquidity|add\s+liquidity|lp\b|lending|borrow|trading\s+volume|perp\s+trading|swap\s+volume|yield\s+farm|capital\s+required)\b/i;

const PAID_TBA_EXPLICIT_RE =
  /(?:价格|售价|铸造价|公售价|定价)\s*(?:待定|待公布|暂未公布|未公布|tba|tbd)|(?:付费|收费)\s*(?:mint|铸造|参与|入场|盲盒|通行证|pass)|\b(?:paid\s*(?:mint|sale|entry|pass|ticket|access)|price\s*(?:tba|tbd|unannounced|to\s+be\s+announced))\b/i;

const PAID_SALE_CUE_RE = /公售|预售|付费购买|需购入|打新认购|\b(?:public\s+sale|presale|pre-?sale|community\s+sale|paid\s+mint)\b/i;

const PRICE_TOKEN_RE =
  /(?:\$\s*(?<![.\d])(\d+(?:,\d{3})*(?:\.\d{1,6})?)(?!\s*(?:[KMBTkmbt]\b|万|亿))|(?<![.\d])(\d+(?:,\d{3})*(?:\.\d{1,8})?)\s*(ETH|WETH|SOL|BNB|BTC|SUI|AVAX|MATIC|POL|ARB|OP|USDC|USDT|USDe|USD|美元|美金|元|U(?![a-zA-Z0-9])))/gi;

function formatExtractedPrice(match: RegExpMatchArray): { text: string; usdApprox: number | null } | null {
  if (match[1]) {
    const num = Number(match[1].replace(/,/g, ''));
    if (!Number.isFinite(num) || num <= 0 || num >= 100_000) return null;
    return { text: `$${match[1]}`, usdApprox: num };
  }
  const rawNum = match[2] || '';
  const unitRaw = (match[3] || '').trim();
  const num = Number(rawNum.replace(/,/g, ''));
  if (!Number.isFinite(num) || num <= 0 || num >= 100_000) return null;
  if (/^(?:USD|美元|美金)$/i.test(unitRaw)) return { text: `$${rawNum}`, usdApprox: num };
  if (unitRaw === '元') return { text: `¥${rawNum}`, usdApprox: num / 7 };
  const upperUnit = unitRaw.toUpperCase() === 'USDE' ? 'USDe' : unitRaw.toUpperCase();
  const isUsdStable = upperUnit === 'USDC' || upperUnit === 'USDT' || upperUnit === 'USDe' || upperUnit === 'U';
  return { text: `${rawNum} ${upperUnit}`, usdApprox: isUsdStable ? num : null };
}

const GAS_OR_REWARD_NOISE_RE =
  /gas|手续费|矿工费|充值费|网络费|低费网络|交易费|奖励|返现|赏金|\b(?:gas\s*fee|tx\s*fee|bounty|cashback|rebate|referral\s+reward)\b/i;

function extractUserUnitPrice(text: string): { price: string; isPerUnit: boolean; isMinimum: boolean } | null {
  if (FREE_MINT_CUE_RE.test(text) && !PAID_TIER_PRICE_CUE_RE.test(text)) return null;
  const clauses = text.split(/[。！？!?\n;；]+/).map((s) => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (!USER_COST_CUE_RE.test(clause)) continue;
    const clauseHasMacro = MACRO_NON_COST_RE.test(clause);
    for (const m of clause.matchAll(PRICE_TOKEN_RE)) {
      const idx = m.index ?? 0;
      const endIdx = idx + m[0].length;
      const beforeTight = clause.slice(Math.max(0, idx - 18), idx);
      const afterTight = clause.slice(endIdx, Math.min(clause.length, endIdx + 18));
      const win = clause.slice(Math.max(0, idx - 24), Math.min(clause.length, endIdx + 24));
      if (/^\s*池/.test(afterTight)) continue;
      const isTightUnitPrice = TIGHT_EXPLICIT_PRICE_PREFIX_RE.test(beforeTight) || TIGHT_PER_UNIT_SUFFIX_RE.test(afterTight);
      if (MACRO_NON_COST_RE.test(win)) continue;
      if ((GAS_OR_REWARD_NOISE_RE.test(win) || GAS_OR_REWARD_NOISE_RE.test(clause)) && !isTightUnitPrice) continue;
      if (clauseHasMacro && !isTightUnitPrice) continue;
      const parsed = formatExtractedPrice(m);
      if (!parsed) continue;
      const hasMinCue = MIN_THRESHOLD_CUE_RE.test(beforeTight);
      if (parsed.usdApprox !== null && parsed.usdApprox >= 2000 && !hasMinCue) continue;
      const isPerUnit = UNIT_ITEM_CUE_RE.test(win) || UNIT_ITEM_CUE_RE.test(clause);
      const isMinimum = !isPerUnit && hasMinCue;
      return { price: parsed.text, isPerUnit, isMinimum };
    }
  }
  return null;
}

export function classifyProjectCost(input: ProjectCostClassifierInput = {}): StructuredCostDisplay {
  const cb = (input.costBreakdown && typeof input.costBreakdown === 'object' ? input.costBreakdown : {}) as Record<string, unknown>;
  const primaryText = [cb.unit_price_text, cb.unit_price, cb.detail_zh, cb.label_zh, cb.note, input.howToPlayZh, input.howToPlayEn]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join('。 ');
  const fullText = [primaryText, input.oneLinerZh, input.riskNoteZh, input.riskNoteEn, input.stage].filter(Boolean).join('。 ');
  const cbTier = String(cb.tier || '').trim().toLowerCase();
  const isLockedCapital = LOCKED_CAPITAL_RE.test(fullText) && !NO_LOCK_RE.test(fullText);
  const coreCapitalOverride = hasCoreCapitalPrincipalOverride([primaryText, input.riskNoteZh, input.riskNoteEn, input.oneLinerZh].filter(Boolean).join('。 '));

  // 1. Explicit fixed public price (only from user-cost corpus, never fundraising/TVL)
  const explicitUnit = typeof cb.unit_price_text === 'string' && cb.unit_price_text.trim()
    ? { price: cb.unit_price_text.trim(), isPerUnit: true, isMinimum: false }
    : extractUserUnitPrice(primaryText);
  if (explicitUnit) {
    const hasUnit = /\/\s*(?:份|枚|张|个|次|抽|unit|nft|mint|ticket|pass)|\bper\s+(?:unit|nft|mint|ticket|pass)\b/i.test(explicitUnit.price);
    const unitText = explicitUnit.isPerUnit && !hasUnit ? `${explicitUnit.price} / 份` : explicitUnit.isMinimum ? `最低 ${explicitUnit.price}` : explicitUnit.price;
    const headlineEn = explicitUnit.isPerUnit && !hasUnit ? `${explicitUnit.price} / unit` : explicitUnit.isMinimum ? `Min ${explicitUnit.price}` : explicitUnit.price;
    return {
      mode: 'fixed_price', badge_zh: '明码定价', badge_en: 'Fixed Price',
      headline_zh: unitText, headline_en: headlineEn,
      detail_zh: isLockedCapital ? '官方已公布明确参与定价（含锁仓要求）' : '官方已公布明确单价/认购门槛',
      detail_en: isLockedCapital ? 'Official unit price disclosed (with lockup)' : 'Official public unit price disclosed',
      unit_price_text: explicitUnit.price, is_locked_capital: isLockedCapital,
    };
  }

  // 2. Pre-launch free waitlist guard (explicit current-stage free/no-deposit cue, no active present spend & no gas requirement)
  const gasCheckText = primaryText.replace(/无需支付\s*(?:任何)?\s*gas/gi, '');
  const isExplicitPresentFree =
    (cbTier === 'free' && FREE_WAITLIST_NO_CAPITAL_RE.test(primaryText)) ||
    EXPLICIT_PRESENT_FREE_RE.test(primaryText);
  if (
    isExplicitPresentFree &&
    !hasActivePresentPrincipalSpend(primaryText) &&
    !GAS_ONLY_RE.test(gasCheckText)
  ) {
    return {
      mode: 'free', badge_zh: '免费参与', badge_en: 'Free',
      headline_zh: '免费参与', headline_en: 'Free to participate',
      detail_zh: '测试网或白名单登记，无需投入资金',
      detail_en: 'Testnet, waitlist, or free mint with zero capital outlay',
      unit_price_text: '', is_locked_capital: false,
    };
  }

  // 3. Core-Capital Principal Override (real-money core mechanics override pre-stage gas-only badges)
  if (coreCapitalOverride) {
    return {
      mode: 'flexible_capital', badge_zh: '投入自定', badge_en: 'Flexible Capital',
      headline_zh: '需投入资金（金额自定）', headline_en: 'Real capital required (flexible size)',
      detail_zh: isLockedCapital ? '核心玩法需投入资金且涉及锁仓（前期任务可能仅需 Gas）' : '核心玩法需投入资金参与（前期任务可能仅需 Gas）',
      detail_en: isLockedCapital ? 'Core mechanics require real capital with lockup (pre-stage quests/badges may be gas-only)' : 'Core mechanics require real capital (pre-stage quests/badges may be gas-only)',
      unit_price_text: '', is_locked_capital: isLockedCapital,
    };
  }

  // 3. Explicit Paid TBA (paid mint / public sale with unannounced price)
  const hasFlexibleCapital = FLEXIBLE_CAPITAL_RE.test(primaryText) || cbTier === 'capital';
  if (PAID_TBA_EXPLICIT_RE.test(primaryText) || (PAID_SALE_CUE_RE.test(primaryText) && !hasFlexibleCapital)) {
    return {
      mode: 'paid_tba', badge_zh: '价格待公布', badge_en: 'Paid · TBA',
      headline_zh: '需付费参与，价格待公布', headline_en: 'Paid entry, price TBA',
      detail_zh: '需付费参与，官方暂未公布具体价格，建议关注后续公告',
      detail_en: 'Requires payment; official unit price has not been announced yet',
      unit_price_text: '', is_locked_capital: isLockedCapital,
    };
  }

  // 4. Flexible capital (staking / LP / pre-deposit / trading volume — user chooses amount)
  if (hasFlexibleCapital) {
    return {
      mode: 'flexible_capital', badge_zh: '投入自定', badge_en: 'Flexible Capital',
      headline_zh: '需投入资金（金额自定）', headline_en: 'Flexible capital (no fixed price)',
      detail_zh: isLockedCapital ? '需锁仓资金，按投入金额与时长计分' : '按投入金额与时长计分，可自定参与金额',
      detail_en: isLockedCapital ? 'Requires locked capital; scored by amount and duration' : 'Scored by capital amount and duration; choose your own size',
      unit_price_text: '', is_locked_capital: isLockedCapital,
    };
  }

  // 5. Gas-only (no principal required, only on-chain gas / network fee)
  if (cbTier === 'gas_only' || (GAS_ONLY_RE.test(primaryText) && !/测试币|sepolia|faucet|领水/i.test(primaryText))) {
    return {
      mode: 'gas_only', badge_zh: '仅 Gas', badge_en: 'Gas Only',
      headline_zh: '无需本金，仅付少量链上 Gas 费', headline_en: 'No principal, gas / network fee only',
      detail_zh: '无需投入本金，仅支付少量链上交互手续费',
      detail_en: 'Zero principal required; only pay minimal on-chain gas or network fees',
      unit_price_text: '', is_locked_capital: false,
    };
  }

  // 6. Free / zero-cost (testnet, waitlist, free mint, social quests)
  if (cbTier === 'free' || FREE_RE.test(primaryText) || FREE_WAITLIST_NO_CAPITAL_RE.test(primaryText) || FREE_RE.test(input.stage || '')) {
    return {
      mode: 'free', badge_zh: '免费参与', badge_en: 'Free',
      headline_zh: '免费参与', headline_en: 'Free to participate',
      detail_zh: '测试网或白名单登记，无需投入资金',
      detail_en: 'Testnet, waitlist, or free mint with zero capital outlay',
      unit_price_text: '', is_locked_capital: false,
    };
  }

  // 7. Undisclosed (early teaser / no cost info yet)
  return {
    mode: 'undisclosed', badge_zh: '待公布', badge_en: 'Undisclosed',
    headline_zh: '参与费用待公布', headline_en: 'Participation cost undisclosed',
    detail_zh: '项目暂未公布参与成本或定价，持续关注官方公告',
    detail_en: 'Participation cost has not yet been disclosed by the team',
    unit_price_text: '', is_locked_capital: isLockedCapital,
  };
}
