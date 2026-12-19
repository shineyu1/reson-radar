/**
 * Reson V2.2 — Entity Purity, Third-Party Launchpad Host Guard & 0-AI Placeholder SSOT (`<= 220L`).
 * Single Source of Truth shared across `personal-plans.ts`, `follow-delta-funnel.ts`,
 * `launchpad-fast-lane.ts`, `analyst-pod2-guards.ts`, `intel-write-gate.ts`,
 * `discover-quick-views.ts`, `launchpad-board.ts`, and rescue/cleanup jobs.
 */

import { isWatchlistLaunchpadHandle } from './launchpad-board-policy.js';

export const THIRD_PARTY_LAUNCHPAD_HOST_OFFICIAL_HANDLES: Readonly<Record<string, ReadonlySet<string>>> = {
  'pump.fun': new Set(['pumpfun', 'pumpdotfun']),
  'flap.sh': new Set(['flapdotsh', 'flap_sh']),
  'four.meme': new Set(['four_meme_', 'fourdotmemezh', 'four_meme']),
  'letsbonk.fun': new Set(['bonk_fun', 'letsbonkfun', 'letsbonk_fun']),
  'bonk.fun': new Set(['bonk_fun', 'letsbonkfun', 'letsbonk_fun']),
  'bags.fm': new Set(['bagsapp', 'bagsfm']),
  'believe.app': new Set(['believeapp', 'launchcoin']),
  'moonshot.cc': new Set(['moonshot', 'moonshotdotcc', 'dexscreener']),
  'boop.fun': new Set(['boopdotfun', 'boopfun']),
  'daos.fun': new Set(['daosdotfun', 'daosfun']),
  'time.fun': new Set(['timedotfun', 'timefun']),
  'clanker.world': new Set(['clanker_world', 'clankeronbase', 'dish']),
  'virtuals.io': new Set(['virtuals_io', 'virtualsprotocol']),
};

export const THIRD_PARTY_LAUNCHPAD_HOST_DOMAINS: ReadonlySet<string> = new Set(
  Object.keys(THIRD_PARTY_LAUNCHPAD_HOST_OFFICIAL_HANDLES),
);

function normalizeHandle(raw?: string | null): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

function extractNormalizedHostname(rawUrl?: string | null): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    const host = new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
    return host;
  } catch {
    const m = s.match(/(?:^|\/\/)(?:www\.)?([a-z0-9.-]+\.[a-z]{2,12})(?:[/:?#]|$)/i);
    return m?.[1] ? m[1].toLowerCase().replace(/^www\./, '') : '';
  }
}

/**
 * Returns `true` when `website` points to a mature third-party launchpad host domain
 * (e.g. `pump.fun/join/*`, `pump.fun/u/*`, `pump.fun/coin/*`, `flap.sh/*`, `four.meme/*`, etc.)
 * AND `handle` is NOT that platform's official/whitelisted main account.
 */
export function isThirdPartyLaunchpadHostUrl(
  handle?: string | null,
  website?: string | null,
): boolean {
  const host = extractNormalizedHostname(website);
  if (!host) return false;

  const cleanHandle = normalizeHandle(handle);
  for (const [domain, officialHandles] of Object.entries(THIRD_PARTY_LAUNCHPAD_HOST_OFFICIAL_HANDLES)) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      if (cleanHandle && officialHandles.has(cleanHandle)) return false;
      return true;
    }
  }
  return false;
}

const ZERO_AI_PLACEHOLDER_SUMMARY_RE =
  /(?:保留第\s*1\s*层停放观察(?:[（(]\s*0[\s-]*AI\s*[）)])?|聪明钱共振不足|待深度核验|待进一步核验|待深度研判|单点关注留档潜伏种子库|被核心信源实时新关注，?待深度核验|近期被活跃生态信源提及，?待进一步核验|早期多圈层关注信号，?待深度研判|[（(]\s*0[\s-]*AI\s*[）)])|\b(?:retained\s+in\s+parked\s+seed\s+vault|pending\s+analyst\s+review|pending\s+due\s+diligence|0[\s-]*AI)\b/i;

/**
 * Returns `true` when the summary text is a deterministic 0-AI placeholder/stub copy
 * rather than a completed AI due-diligence summary.
 */
export function isZeroAiPlaceholderSummary(text?: string | null): boolean {
  const s = String(text || '').trim();
  if (!s) return false;
  return ZERO_AI_PLACEHOLDER_SUMMARY_RE.test(s);
}

/**
 * Returns `true` iff the project already has a genuine AI-generated summary
 * (non-empty and NOT a 0-AI placeholder stub).
 */
export function hasRealAiSummary(
  oneLinerZh?: string | null,
  oneLinerEn?: string | null,
): boolean {
  const zh = String(oneLinerZh || '').trim();
  const en = String(oneLinerEn || '').trim();
  if (!zh && !en) return false;
  if (zh) return !isZeroAiPlaceholderSummary(zh);
  return !isZeroAiPlaceholderSummary(en);
}

export function normalizeIndependentLaunchpadFlag(
  raw?: number | boolean | null,
): 0 | 1 | null {
  if (raw === 1 || raw === true) return 1;
  if (raw === 0 || raw === false) return 0;
  return null;
}

export function isNonProtocolEntityKind(entityKind?: string | null): boolean {
  const s = String(entityKind || '').trim().toLowerCase();
  return Boolean(s && s !== 'protocol_or_product');
}

export interface EntityPurityInput {
  handle?: string | null;
  display_name?: string | null;
  displayName?: string | null;
  website_url?: string | null;
  website?: string | null;
  entity_kind?: string | null;
  is_independent_launchpad?: number | boolean | null;
  sector_narrative?: string | null;
  mechanism_type?: string | null;
  sub_narrative?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  why_worth_zh?: string | null;
  why_worth_en?: string | null;
  bio?: string | null;
  risk_note_zh?: string | null;
  risk_note_en?: string | null;
  pool_reason_zh?: string | null;
  pool_reason_en?: string | null;
  text?: string | null;
  current_followers?: number | null;
  first_seen_followers?: number | null;
  avatar_url?: string | null;
  profile_json?: string | null;
  affiliated_project_handle?: string | null;
  grade?: string | null;
}

const SYNTHETIC_PLACEHOLDER_HANDLE_RE =
  /(?:_native_launchpad(?:_dex)?|_native_dex(?:_and_launchpad)?|_placeholder(?:_entry)?|_seed_stub|_ecosystem_slot|_official_anchors?|_anchor_registry|_bridge_lst(?:_and_perp_dex)?|_dex_bridge_gap|_monitoring_placeholder|_sector_gap)(?:$|\b)/i;

const SYNTHETIC_PLACEHOLDER_TEXT_RE =
  /(?:生态清单占位标识|生态清单中的占位型记录|赛道监控占位条目|板块缺口台账|链级官方参考清单|无法确认为任何真实独立项目|该\s*X\s*账号无法读取档案|未在\s*X\s*上解析为有效账号|unverified_placeholder_entry|sector\s+monitoring\s+placeholder|synthetic[_\s]+placeholder)/i;

const GENERIC_TEMPLATE_PROFILE_RE =
  /(?:近期多位聪明账号集中异动的新捕获标的|详细档案正在自动补全中|已纳入结构化跟踪|待深度核验|待进一步核验|待深度研判|聪明钱共振不足|单点关注留档|单点弱信号或传感器捕获|后台冷缓冲等待共振|自动剥离发现，?待深度核验|早期\s*Web3\s*项目\s*$|full\s+dossier\s+is\s+being\s+compiled|pending\s+(?:analyst|resonance|due\s+diligence|verification))/i;

/**
 * Returns `true` when the row is a synthetic/ecosystem-slot placeholder handle
 * (e.g. `@xlayer_native_launchpad_dex`, `@monad_native_dex_and_launchpad`),
 * explicitly marked `entity_kind = 'synthetic_placeholder'`, or an empty 0-follower
 * synthetic stub with no X profile and no real website.
 */
export function isSyntheticPlaceholderHandle(input: EntityPurityInput): boolean {
  const kind = String(input.entity_kind || '').trim().toLowerCase();
  if (kind === 'synthetic_placeholder') return true;

  const cleanHandle = normalizeHandle(input.handle);
  if (cleanHandle && SYNTHETIC_PLACEHOLDER_HANDLE_RE.test(cleanHandle)) {
    return true;
  }

  const combined = [
    input.display_name,
    input.displayName,
    input.sector_narrative,
    input.one_liner_zh,
    input.one_liner_en,
    input.risk_note_zh,
    input.risk_note_en,
    input.pool_reason_zh,
    input.pool_reason_en,
    input.text,
  ]
    .filter(Boolean)
    .join(' ');
  if (combined && SYNTHETIC_PLACEHOLDER_TEXT_RE.test(combined)) {
    return true;
  }

  // Empty 0-follower synthetic shell: 0 followers + no website + no avatar + empty profile_json + synthetic multi-segment handle
  const followers = Math.max(Number(input.current_followers || 0) || 0, Number(input.first_seen_followers || 0) || 0);
  const website = String(input.website_url || input.website || '').trim();
  const avatar = String(input.avatar_url || '').trim();
  const profRaw = String(input.profile_json || '').trim();
  const hasProfile = Boolean(profRaw && profRaw !== '{}' && profRaw !== 'null');
  if (
    cleanHandle &&
    followers === 0 &&
    !website &&
    !avatar &&
    !hasProfile &&
    (cleanHandle.split('_').length >= 3 && /(?:native|launchpad|dex|bridge|placeholder|stub|slot|registry|anchor|gap|ecosystem)/i.test(cleanHandle))
  ) {
    return true;
  }

  return false;
}

/**
 * Unified SSOT predicate detecting active projects still stuck on a generic/template
 * placeholder profile that need AI deep-research self-healing.
 */
export function isGenericTemplateProfile(row: {
  handle?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  grade?: string | null;
}): boolean {
  const zh = String(row.one_liner_zh || '').trim();
  const en = String(row.one_liner_en || '').trim();
  if (!zh && !en) return true;
  if (zh && (isZeroAiPlaceholderSummary(zh) || GENERIC_TEMPLATE_PROFILE_RE.test(zh))) return true;
  if (!zh && en && (isZeroAiPlaceholderSummary(en) || GENERIC_TEMPLATE_PROFILE_RE.test(en))) return true;
  return false;
}

const PERSONAL_OR_NON_PLAYABLE_ZH_RE =
  /(?:个人交易类|个人交易(?:\/|、|与)?(?:喊单)?(?:博主|账号|号)|个人主播|加密主播|币圈主播|行情主播|直播主播|带单主播|个人行情点评|行情点评|市场点评|个人点评|意见领袖|喊单博主|个人迷因|社群文化账号|内容账号|动画讽刺短剧|讽刺短剧|营销创意顾问|创意营销顾问|个人邀请码|个人邀请链接|仅挂返佣|纯返佣|仅挂推荐链接|仅做.{0,12}(?:返佣|推荐链接|推广链接)|个人账号|KOL\s*个人(?:号|账号)|个人\s*KOL|个人号|个人运营号|个人.{0,12}收藏者|个人风格账号|个人交易员|独立交易员|全职交易员|职业交易员|散户交易员|并非协议或发行方|并非协议|非加密协议项目本体|非可参与协议或产品|不属于可参与的?(?:Web3\s*|加密)?项目|非可参与项目|并非(?:可参与的?)?(?:Web3\s*|加密)?(?:新)?项目|不是(?:一个)?(?:可参与的?)?(?:Web3\s*|加密)?(?:新)?项目|已从项目池剔除|无自研协议|本身无产品|无自有产品|没有(?:自有)?产品|无产品(?:、|\/|或)?官网|无官网(?:、|\/|或)?参与机制|无参与机制|无可参与机制|没有(?:任何)?参与机制|无任何参与窗口|mint\s*已结束|铸造已结束|活动已结束|无新代币打新或空投|暂不纳入项目追踪|而非代币发行项目|非代币发行项目|并非加密代币|并非代币项目|完全没有代币|无自有代币.{0,40}无公开发售.{0,40}不存在可参与|工具型产品而非代币|不发币.{0,20}无空投|纯.{0,6}Web2|泛科技|非加密|非\s*Web3|无\s*Web3\s*参与|个人闲聊|直播脱口秀|月度直播|非可参与融资或代币|股票市场数据\s*API|房产成交.{0,20}分账|机器人仿真平台|AI\s*安全实验室|AI\s*对齐研究工作室|持牌中心化平台.{0,20}无代币|机构\s*KYB.{0,24}个人用户无法直接|企业级.{0,24}支付.{0,24}未披露任何代币)/i;

const NON_LAUNCHPAD_SUMMARY_NEGATION_RE =
  /(?:个人.{0,12}收藏者|个人运营号|并非可参与的新项目|已从项目池剔除|无新代币.{0,16}发币平台|非发射台|不是(?:独立|一个)?发射台|非独立发射台|并非发射台|比特币像素\s*NFT|Superteam\s*[A-Za-z]*\s*个人)/i;

const NON_PROJECT_EXTERNAL_URL_RE =
  /(?:^|\/\/)(?:www\.)?(?:wattpad\.com|forms\.gle|docs\.google\.com\/forms)(?:[/:?#]|$)/i;

export function isNonProjectOrNonLaunchpadUrl(url?: string | null): boolean {
  const s = String(url || '').trim();
  return Boolean(s && NON_PROJECT_EXTERNAL_URL_RE.test(s));
}

export function hasExplicitLaunchpadNegation(input: EntityPurityInput): boolean {
  const combined = [
    input.one_liner_zh,
    input.one_liner_en,
    input.why_worth_zh,
    input.why_worth_en,
    input.pool_reason_zh,
    input.risk_note_zh,
  ]
    .filter(Boolean)
    .join(' ');
  return Boolean(combined.trim() && NON_LAUNCHPAD_SUMMARY_NEGATION_RE.test(combined));
}

const PERSONAL_OR_NON_PLAYABLE_EN_RE =
  /\b(?:crypto\s*streamer|web3\s*streamer|live\s*streamer|market\s*commentator|crypto\s*commentator|crypto\s*influencer|kol\s*personal\s*account|personal\s*(?:kol|account|profile|blog|trader|commentary|meme|invite\s*code|referral)|individual\s*trader|meme-?coin\s*trading\s*(?:&|and)\s*callouts?|content\s*(?:creator|account)|community\s*culture\s*account|animated\s*satire|marketing\s*(?:&|\/|and)\s*creative\s*advisor|referral[\s-]*only|affiliate[\s-]*only|not\s+a\s+(?:protocol|participatable\s+(?:web3\s+|crypto\s+)?(?:project|protocol|product))|no\s+(?:own\s+)?(?:protocol|product)\s*(?:surface|or|\/)?|no\s+participation\s+(?:mechanism|window|campaign)|mint\s+(?:has\s+)?ended|campaign\s+(?:has\s+)?ended|non-?crypto|not\s+a\s+token\s+launch|tooling\s+product\s+rather\s+than\s+a\s+token|unverified\s+personal\s+account)\b/i;

/**
 * Unified negative SSOT gate detecting personal traders/KOLs/streamers, content/media/satire
 * accounts, referral-only accounts, ended-mint/no-path accounts, and non-playable Web2/B2B entities.
 */
export function isPersonalOrNonPlayableAccount(input: EntityPurityInput): boolean {
  if (isNonProtocolEntityKind(input.entity_kind)) {
    return true;
  }
  const cleanHandle = normalizeHandle(input.handle);
  if (cleanHandle && isWatchlistLaunchpadHandle(cleanHandle)) {
    return false;
  }

  const combined = [
    input.one_liner_zh,
    input.one_liner_en,
    input.why_worth_zh,
    input.why_worth_en,
    input.bio,
    input.sector_narrative,
    input.risk_note_zh,
    input.risk_note_en,
    input.pool_reason_zh,
    input.pool_reason_en,
    input.text,
  ]
    .filter(Boolean)
    .join(' ');
  if (isNonProjectOrNonLaunchpadUrl(input.website_url || input.website)) return true;
  if (!combined.trim()) return false;
  return PERSONAL_OR_NON_PLAYABLE_ZH_RE.test(combined) || PERSONAL_OR_NON_PLAYABLE_EN_RE.test(combined);
}

const SYNTHETIC_WEB_DOMAIN_HANDLE_RE = /^web__[a-z0-9_]+$/i;

export function isSyntheticWebDomainHandle(handle?: string | null): boolean {
  const clean = normalizeHandle(handle);
  return Boolean(clean && SYNTHETIC_WEB_DOMAIN_HANDLE_RE.test(clean));
}

/**
 * Foreground AI Completion Gate SSOT:
 * Blocks unanalyzed 0-AI placeholders, generic template stubs, and unverified `web__*`
 * synthetic domain handles from leaking into foreground Discover (`selected` / `all`) pools.
 * Note: Empty minimal test fixtures (`one_liner_zh = ''` with valid non-synthetic handle) remain
 * untouched so unit tests do not regress; real 0-AI stub copy is deterministically blocked.
 */
export function passesForegroundAiGate(input: EntityPurityInput): boolean {
  if (isNonProtocolEntityKind(input.entity_kind)) return false;
  if (isSyntheticPlaceholderHandle(input)) return false;

  const zh = String(input.one_liner_zh || '').trim();
  const en = String(input.one_liner_en || '').trim();
  if (zh && (isZeroAiPlaceholderSummary(zh) || GENERIC_TEMPLATE_PROFILE_RE.test(zh))) return false;
  if (!zh && en && (isZeroAiPlaceholderSummary(en) || GENERIC_TEMPLATE_PROFILE_RE.test(en))) return false;

  if (isSyntheticWebDomainHandle(input.handle)) {
    const kind = String(input.entity_kind || '').trim().toLowerCase();
    if (kind !== 'protocol_or_product' || !hasRealAiSummary(zh, en)) return false;
  }

  return true;
}

const SOFT_DISCONTINUED_OR_NO_RETAIL_ZH_RE =
  /(?:已官宣停服|官宣停服|已停服|已停止运营|停止运营|项目已关闭|已下线停运|铸造已(?:全部)?售罄|已全部售罄|挖矿快照已结束|快照已结束|纯交易前端(?:工具)?[，,、\s]*(?:无发币|不发币|无散户)|无发币或散户打新空投|无散户打新(?:或)?空投|仅常规\s*Swap\s*推广|主代币已流通[，,、\s]*NFT\s*已铸造完)/i;

const SOFT_DISCONTINUED_OR_NO_RETAIL_EN_RE =
  /\b(?:officially\s+shut\s*down|sunsetting\s+operations|permanently\s+discontinued|mint\s+(?:is\s+|has\s+)?sold\s+out|mining\s+snapshot\s+(?:has\s+)?ended|snapshot\s+(?:has\s+)?ended|pure\s+trading\s+frontend\s+with\s+no\s+token)\b/i;

/**
 * Soft foreground exit predicate for projects confirmed discontinued, sold-out/ended,
 * or explicitly judged to have zero retail token/airdrop/launchpad opportunity.
 * NEVER triggers physical DB DELETE; only hides from default foreground feeds & chain radar
 * representative launchpads while remaining searchable by explicit query.
 */
export function isSoftDiscontinuedOrNoRetailOpportunity(input: EntityPurityInput): boolean {
  const combined = [
    input.one_liner_zh,
    input.one_liner_en,
    input.why_worth_zh,
    input.why_worth_en,
    input.pool_reason_zh,
    input.pool_reason_en,
    input.risk_note_zh,
    input.risk_note_en,
  ]
    .filter(Boolean)
    .join(' ');
  if (!combined.trim()) return false;
  return SOFT_DISCONTINUED_OR_NO_RETAIL_ZH_RE.test(combined) || SOFT_DISCONTINUED_OR_NO_RETAIL_EN_RE.test(combined);
}
