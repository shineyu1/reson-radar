/**
 * Single Source of Truth (SSOT) — Global Project Maturity & Signal Noise-Reduction Policy.
 * Consumed uniformly across all 4 Pods:
 *   1. Catchers (`discovery-faucets`, `follow-delta-sync`, `defillama-faucet`, `dev-ecosystem-radar`, `founder-bio-watch`, `proactive-hunter-job`)
 *   2. Analyst (`analyst.ts`, `analyst-pod2-guards.ts`)
 *   3. WriteGate & Pod 3 Hygiene (`intel-write-gate.ts`, `pod3-maturity-hygiene.ts`)
 *   4. Discover Presenter (`project-detail-helpers.ts`)
 */

import { INFRA_HANDLES, type OpportunityKind } from './constants.js';
import { extractHandleString } from './sanitizer.js';
import { isMemeLaunchpadCandidate } from './personal-plans.js';

export const MATURE_PROTOCOL_FOLLOWER_FLOOR = 50_000;
export const MATURE_AGE_FOLLOWER_FLOOR = 30_000;
export const MATURE_OLD_TAG_FOLLOWER_FLOOR = 15_000;
export const MATURE_AGE_DAYS = 365;
export const LATEST_TAB_MAX_FOLLOWERS = 50_000;

/**
 * Canonical L1/L2 chain officials, major CEX/wallets, and blue-chip Post-TGE infrastructure.
 * Extended dynamically at runtime with `smart_accounts(entity_type='chain_official')` and
 * `chain_rosters.official_handles_json` so new chains are filtered automatically.
 */
export const MATURE_INFRA_AND_CHAIN_HANDLES: ReadonlySet<string> = new Set([
  ...INFRA_HANDLES,
  // Established L1 / L2 chain officials & foundations
  'monad', 'monad_xyz', 'berachain', 'mantle_official', 'scroll_zkp', 'starknet',
  'zksync', 'lineabuild', 'avax', 'polygon', '0xpolygon', 'bnbchain', 'sui', 'suinetwork',
  'aptos', 'aptos_network', 'seinetwork', 'celestiaorg', 'nearprotocol', 'cosmos',
  'ton_blockchain', 'soneium', 'unichain', 'xlayerofficial', 'movement_xyz',
  'moveindustries', 'pharos_network', 'casper_network', 'modenetwork', 'availproject',
  'fogo', 'tempo', 'zcash', 'bittensor', 'hyperliquidx', 'hyperfnd', 'layerzero_core',
  'layerzero_fndn', 'wormhole', 'solayer', 'zama', 'solanafndn', 'ethereumfndn',
  // Mega CEXs, wallets, blue-chip DeFi, NFTs, oracles & major launchpads
  'binance', 'okx', 'coinbase', 'bybit_official', 'htx_global', 'krakenfx', 'upbitglobal', 'wallet',
  'pancakefi', 'curvefinance', 'sushiswap', 'aave', 'pendle', 'pendle_fi', 'dydx',
  'pythnetwork', 'chainlink', 'eigenlayer', 'eigencloud', 'ethena', 'ethena_labs',
  'lidofinance', 'lido_finance', 'ether_fi', 'kamino', 'jito_sol', 'jupiterexchange',
  'raydiumprotocol', 'meteoraag', 'morpho', 'succinctlabs', 'helius', 'rocket_pool',
  'pumpdotfun', 'pumpfun', 'fourdotmemezh', 'pudgypenguins', 'boredapeyc', 'virtuals_io',
]);

/**
 * Negative / routine-only operational notices that MUST NEVER keep a mature protocol in Discover.
 */
const MATURE_ROUTINE_OR_SHUTDOWN_RE =
  /市场关停|停服|下线通知|停止运营|暂停服务|清退|关停.{0,12}(?:市场|金库|池|服务)|治理投票|拟迁移|手续费与.{0,8}排放|每周回购|协议费.{0,12}回购|生态活跃度面板|付费数据订阅|生产运行中|sunset(?:ting)?|deprecat(?:ed|ing)|shutting\s+down|wind(?:ing)?\s+down|governance\s+vote|fee\s+switch|weekly\s+buyback/i;

/**
 * Explicit fresh retail-accessible campaign catalysts for a mature / Post-TGE protocol.
 * Routine yield, TVL updates, governance votes, market shutdowns, and B2B updates do NOT match.
 */
const ACTIONABLE_OLD_PROTOCOL_PLAY_RE =
  /空投|盲盒|领空投|开放领取|积分季|积分计划|积分赛季|积分任务|攒\s*XP|赚取\s*(?:积分|Fragments|Points)|交易即累积积分|赛季积分|社交积分|Pulse\s*Points|Theo\s*Points|PP\s*积分|Alpha\s*积分|白名单|白单|候补名单|候补开放|排队预热|主网上线前质押|Pre-?TGE|公开测试网|测试网|免费\s*Mint|铸造冲刺|NFT\s*发售|交易(?:挑战)?赛|合约(?:交易)?挑战赛|答题积分|竞赛奖池|创世身份|角色领取|抢先体验|内测申请|封测|预存款|预存|第[二三四五2-9][季轮期].{0,10}(?:空投|激励|积分|活动|挑战赛)|\b(?:airdrop|mystery\s*box|claim\s+portal|points?\s*(?:program|season|campaign)|season\s*[2-9]|s[2-9]\s*(?:points|airdrop|incentive)|whitelist|allowlist|waitlist|gtd|fcfs|public\s+sale|strategic\s+round|founders?\s*(?:club|access|barn)|founding\s+\w+\s+nft|trading\s+competition|testnet|discord\s*role|og\s*role|early\s*access|pre-?deposit|quest\s*campaign)\b/i;

/**
 * Textual proof that a project copy explicitly describes an already-live / mature Post-TGE protocol
 * (or an alias stub referencing a mature protocol's real handle).
 */
const MATURE_SELF_DESCRIBED_RE =
  /老牌|成熟(?:协议|公链|DeFi|L[12])|成熟的.{0,12}(?:基础设施|公链|扩容|交易所|钱包)|非早期(?:代币|认购|打新|项目)机会|原生代币.{0,16}已上线|代币.{0,12}已(?:上线|流通)|已上线流通|官方\s*X\s*为\s*@|官方账号为\s*@|累计(?:交易量|成交额|已分发|募资)超|全球最大|自\s*20(?:1[5-9]|2[0-4])\s*年|20(?:1[5-9]|2[0-4])\s*年上线|原\s*Solend|前身\s*APWine/i;

export type MaturityPolicyAction =
  | 'keep_new_project'
  | 'keep_old_protocol_play'
  | 'drop_mature_noise';

export interface CatcherCandidateSuppressionInput {
  handle: string;
  text?: string;
  followers?: number | null;
  tokenStatus?: string | null;
  fundingStatus?: string | null;
  fundingAmountUsd?: number | null;
  extraInfraHandles?: ReadonlySet<string>;
  isWhitelisted?: boolean;
}

export interface CatcherCandidateSuppressionResult {
  suppress: boolean;
  reason: string;
}

export interface ProjectMaturityPolicyInput {
  handle: string;
  followers?: number | null;
  firstSeenFollowers?: number | null;
  accountCreatedAt?: string | null;
  tokenStatus?: string | null;
  fundingStatus?: string | null;
  fundingAmountUsd?: number | null;
  grade?: string | null;
  poolTier?: string | null;
  opportunityKind?: string | null;
  oneLiner?: string | null;
  campaignPhase?: string | null;
  campaignSummary?: string | null;
  howToPlay?: string | null;
  coreRisk?: string | null;
  milestoneText?: string | null;
  isOldProtocolWhitelist?: boolean;
  isMajorInfra?: boolean;
  extraInfraHandles?: ReadonlySet<string>;
  nowMs?: number;
}

export interface ProjectMaturityPolicyResult {
  isMature: boolean;
  isMajorInfra: boolean;
  hasNewPlay: boolean;
  effectiveFollowers: number;
  accountAgeDays: number | null;
  action: MaturityPolicyAction;
  normalizedKind: OpportunityKind;
  reasonZh: string;
  reasonEn: string;
}

export function normalizePolicyHandle(raw: unknown): string {
  return extractHandleString(raw) || String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function resolveEffectiveFollowers(
  currentFollowers?: number | null,
  firstSeenFollowers?: number | null,
): number {
  const c = typeof currentFollowers === 'number' && Number.isFinite(currentFollowers) ? Math.max(0, currentFollowers) : 0;
  const f = typeof firstSeenFollowers === 'number' && Number.isFinite(firstSeenFollowers) ? Math.max(0, firstSeenFollowers) : 0;
  return Math.max(c, f);
}

export function parseAccountAgeDays(accountCreatedAt?: string | null, nowMs = Date.now()): number | null {
  const raw = String(accountCreatedAt || '').trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs) return null;
  return Math.floor((nowMs - ms) / 86_400_000);
}

export function isMajorInfraOrChainHandle(
  handle: string,
  extraInfraHandles?: ReadonlySet<string>,
): boolean {
  const clean = normalizePolicyHandle(handle);
  if (!clean) return false;
  if (MATURE_INFRA_AND_CHAIN_HANDLES.has(clean)) return true;
  if (extraInfraHandles && extraInfraHandles.has(clean)) return true;
  return false;
}

export function hasActionableOldProtocolPlay(text: string): boolean {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const hasStrongPlay = ACTIONABLE_OLD_PROTOCOL_PLAY_RE.test(raw);
  if (!hasStrongPlay) return false;
  if (MATURE_ROUTINE_OR_SHUTDOWN_RE.test(raw)) {
    // Allow override ONLY if explicit high-conviction retail event (airdrop/blindbox/points/whitelist/sale/competition) coexists
    return /空投|盲盒|积分季|积分计划|积分赛季|白名单|白单|候补开放|交易(?:挑战)?赛|合约(?:交易)?挑战赛|\b(?:airdrop|mystery\s*box|points?\s*(?:program|season)|season\s*[2-9]|whitelist|public\s+sale)\b/i.test(raw);
  }
  return true;
}

/**
 * Shared Catcher Entry Gate: prevents L1/L2 chain officials, blue-chip Post-TGE protocols,
 * and high-follower mature accounts without fresh retail plays from spawning noisy `projects` stubs.
 * Catchers still record `scout_mentions` / `endorsement_edges` for the intelligence graph.
 */
function isFundedPreTgeCandidate(input: {
  tokenStatus?: string | null;
  fundingStatus?: string | null;
  fundingAmountUsd?: number | null;
}): boolean {
  const token = String(input.tokenStatus ?? 'pre_tge').trim().toLowerCase() || 'pre_tge';
  if (token !== 'pre_tge') return false;
  const status = String(input.fundingStatus ?? '').trim().toLowerCase();
  return Number(input.fundingAmountUsd || 0) >= 2_000_000 || status === 'verified' || status === 'confirmed' || status === 'tier1_backed';
}

export function shouldSuppressCatcherCandidate(
  input: CatcherCandidateSuppressionInput,
): CatcherCandidateSuppressionResult {
  if (input.isWhitelisted) return { suppress: false, reason: 'whitelisted' };
  const clean = normalizePolicyHandle(input.handle);
  if (!clean) return { suppress: true, reason: 'invalid_handle' };
  const followers = resolveEffectiveFollowers(input.followers ?? null, null);
  const text = String(input.text || '');
  const staticMajor = isMajorInfraOrChainHandle(clean);
  const isEarlyLaunchpad =
    !staticMajor &&
    followers < MATURE_PROTOCOL_FOLLOWER_FLOOR &&
    isMemeLaunchpadCandidate({ handle: clean, text });
  if (staticMajor || (!isEarlyLaunchpad && isMajorInfraOrChainHandle(clean, input.extraInfraHandles))) {
    return { suppress: true, reason: 'major_infra_or_chain_official' };
  }
  if (followers >= MATURE_PROTOCOL_FOLLOWER_FLOOR) {
    if (isFundedPreTgeCandidate(input) && !MATURE_ROUTINE_OR_SHUTDOWN_RE.test(text) && !MATURE_SELF_DESCRIBED_RE.test(text)) {
      return { suppress: false, reason: 'funded_pre_tge_project' };
    }
    if (!hasActionableOldProtocolPlay(text)) {
      return { suppress: true, reason: 'mature_account_without_new_play' };
    }
  }
  return { suppress: false, reason: '' };
}

/**
 * Canonical Plan A Policy Evaluator shared across Analyst Pod 2 Guards, WriteGate, and Pod 3 Hygiene.
 * - Mature chain officials / blue-chip infra (unless Owner-whitelisted) -> `drop_mature_noise`
 * - Mature / Post-TGE protocols WITH explicit fresh retail campaign -> `keep_old_protocol_play`
 * - Mature / Post-TGE protocols WITHOUT fresh retail campaign (or shutdown/routine notice) -> `drop_mature_noise`
 * - Genuine early-stage `< 50,000` Pre-TGE projects -> `keep_new_project`
 */
export function evaluateProjectMaturityPolicy(
  input: ProjectMaturityPolicyInput,
): ProjectMaturityPolicyResult {
  const nowMs = input.nowMs ?? Date.now();
  const cleanHandle = normalizePolicyHandle(input.handle);
  const effectiveFollowers = resolveEffectiveFollowers(input.followers, input.firstSeenFollowers);
  const accountAgeDays = parseAccountAgeDays(input.accountCreatedAt, nowMs);
  const rawKind = String(input.opportunityKind || 'new_project').trim().toLowerCase();
  const baseKind: OpportunityKind =
    rawKind === 'old_protocol_play' || rawKind === 'fast_alert' ? rawKind : 'new_project';
  const staticMajorInfra = isMajorInfraOrChainHandle(cleanHandle);
  const dynamicInfra = !staticMajorInfra && Boolean(input.extraInfraHandles?.has(cleanHandle));
  const combinedText = [input.campaignPhase, input.campaignSummary, input.milestoneText, input.oneLiner, input.howToPlay].filter(Boolean).join('\n');
  const isRoutineShutdown = MATURE_ROUTINE_OR_SHUTDOWN_RE.test(combinedText);
  const isSelfDescribedMature = MATURE_SELF_DESCRIBED_RE.test(`${input.oneLiner || ''}\n${input.coreRisk || ''}`);
  const isEarlyLaunchpad = !staticMajorInfra && effectiveFollowers < MATURE_PROTOCOL_FOLLOWER_FLOOR && isMemeLaunchpadCandidate({ handle: cleanHandle, one_liner_zh: input.oneLiner, text: combinedText });
  const majorInfra = staticMajorInfra || (!isEarlyLaunchpad && (Boolean(input.isMajorInfra) || (dynamicInfra && (effectiveFollowers === 0 || effectiveFollowers >= 5_000))));
  const isLaunchpadVenue = !majorInfra && !isRoutineShutdown && isMemeLaunchpadCandidate({ handle: cleanHandle, one_liner_zh: input.oneLiner, text: combinedText });
  const hasNewPlay = hasActionableOldProtocolPlay(combinedText) || isLaunchpadVenue;

  const isMature =
    majorInfra ||
    effectiveFollowers >= MATURE_PROTOCOL_FOLLOWER_FLOOR ||
    (effectiveFollowers >= MATURE_AGE_FOLLOWER_FLOOR &&
      ((accountAgeDays !== null && accountAgeDays >= MATURE_AGE_DAYS) || isSelfDescribedMature || isRoutineShutdown)) ||
    (baseKind === 'old_protocol_play' &&
      (effectiveFollowers >= MATURE_OLD_TAG_FOLLOWER_FLOOR ||
        (accountAgeDays !== null && accountAgeDays >= MATURE_AGE_DAYS) ||
        isSelfDescribedMature ||
        isRoutineShutdown));

  if (input.isOldProtocolWhitelist) {
    const normalizedKind: OpportunityKind = isMature ? 'old_protocol_play' : baseKind;
    return {
      isMature, isMajorInfra: majorInfra, hasNewPlay, effectiveFollowers, accountAgeDays,
      action: normalizedKind === 'old_protocol_play' ? 'keep_old_protocol_play' : 'keep_new_project',
      normalizedKind,
      reasonZh: '站长白名单放行老协议新玩法',
      reasonEn: 'Owner-whitelisted mature protocol campaign',
    };
  }

  if (majorInfra) {
    return {
      isMature: true, isMajorInfra: true, hasNewPlay, effectiveFollowers, accountAgeDays,
      action: 'drop_mature_noise',
      normalizedKind: 'old_protocol_play',
      reasonZh: '成熟公链官方号或蓝筹基础设施常规动态，已按降噪策略移出发现页',
      reasonEn: 'Established L1/L2 chain official or blue-chip infra routine activity; filtered out of Discover',
    };
  }

  if (isFundedPreTgeCandidate(input) && !isRoutineShutdown && !isSelfDescribedMature) {
    return {
      isMature: false, isMajorInfra: false, hasNewPlay, effectiveFollowers, accountAgeDays,
      action: 'keep_new_project',
      normalizedKind: 'new_project',
      reasonZh: '高融资/强机构背书未发币项目（Pre-TGE 正规军），放行保留为新项目',
      reasonEn: 'Funded / institutionally backed Pre-TGE project; preserved as new_project',
    };
  }

  if (isMature) {
    if (hasNewPlay && !(isRoutineShutdown && !/空投|盲盒|积分季|白名单|\b(?:airdrop|mystery\s*box|points?\s*season|whitelist)\b/i.test(combinedText))) {
      return {
        isMature: true, isMajorInfra: false, hasNewPlay: true, effectiveFollowers, accountAgeDays,
        action: 'keep_old_protocol_play',
        normalizedKind: 'old_protocol_play',
        reasonZh: '成熟协议开启明确散户新玩法（积分/空投/测试网/白单），归类为老协议新玩法',
        reasonEn: 'Mature protocol running an explicit fresh retail campaign; tagged old_protocol_play',
      };
    }
    return {
      isMature: true, isMajorInfra: false, hasNewPlay: false, effectiveFollowers, accountAgeDays,
      action: 'drop_mature_noise',
      normalizedKind: 'old_protocol_play',
      reasonZh: isRoutineShutdown
        ? '老协议关停/常规运维公告，无新增散户打新玩法，已自动降噪移出'
        : '已成熟/发币老协议且无明确新增散户空投或积分玩法，已自动降噪移出',
      reasonEn: isRoutineShutdown
        ? 'Mature protocol shutdown or routine maintenance notice with no fresh retail campaign; filtered out'
        : 'Mature / Post-TGE protocol without a fresh retail airdrop, points, or launch campaign; filtered out',
    };
  }

  return {
    isMature: false, isMajorInfra: false, hasNewPlay, effectiveFollowers, accountAgeDays,
    action: baseKind === 'old_protocol_play' ? 'keep_old_protocol_play' : 'keep_new_project',
    normalizedKind: baseKind,
    reasonZh: '',
    reasonEn: '',
  };
}

/**
 * Canonical `最新` (`tab=latest`) Purity Gate for Discover Presenter.
 * Guarantees `最新` shows ONLY genuine early-stage `< 50,000` follower `new_project` cards.
 */
export function isEligibleForLatestTab(row: {
  pool_tier?: string | null;
  grade?: string | null;
  opportunity_kind?: string | null;
  current_followers?: number | null;
  first_seen_followers?: number | null;
}): boolean {
  const tier = String(row.pool_tier || '').trim().toLowerCase();
  const grade = String(row.grade || '').trim().toUpperCase();
  const kind = String(row.opportunity_kind || 'new_project').trim().toLowerCase();
  if ((tier !== 'featured' && tier !== 'tracked') || (grade !== 'S' && grade !== 'A')) return false;
  if (kind !== 'new_project') return false;
  const followers = resolveEffectiveFollowers(row.current_followers ?? null, row.first_seen_followers ?? null);
  return followers < LATEST_TAB_MAX_FOLLOWERS;
}

export interface CanonicalHandleMismatchResult {
  mismatched: boolean;
  canonicalHandle: string;
  reasonZh: string;
  reasonEn: string;
}

const CANONICAL_X_CITE_RE =
  /(?:官方\s*X\s*为|官方账号为|官方主号为|实际官方\s*X\s*为|canonical\s*X\s*[:：]|official\s*X\s*(?:is|[:：]))\s*@([a-z0-9_]{2,20})\b/gi;
const PAREN_HANDLE_CITE_RE = /[（(]\s*@([a-z0-9_]{2,20})\s*[)）]/gi;
const PAREN_NON_CANONICAL_PREFIX_RE = /(?:前|原|创始人|联创|团队|成员|投资|领投|背书|孵化|顾问|founder|co-?founder|former|ex-|backed\s+by|investor|advisor)\s*$/i;
const EXPLICIT_MISMATCH_COPY_RE =
  /与本项目无关.{0,20}错配|同名.{0,20}错配|同名主体混淆|品牌混淆|账号错配|已?属错配|网站与.{0,12}账号无关|汽车抵押贷款|与.{0,12}项目无关|wrong\s+handle|unrelated.{0,24}account/i;
const TICKER_COLLISION_CLAUSE_RE =
  /(?:自研|平台|项目)?代币\s*\$?[A-Z0-9]{2,12}[^。\n；;]{0,40}(?:同名|撞名)[^。\n；;]{0,40}品牌混淆|\$[A-Z0-9]{2,12}[^。\n；;]{0,40}(?:同名|撞名)[^。\n；;]{0,40}品牌混淆/gi;

/**
 * Iron Law 1 — Identity Integrity Guard:
 * Detects when a dossier's displayName / copy explicitly cites a DIFFERENT canonical X handle
 * or confirms entity/brand misattribution (e.g. `usefelix` citing `@felixprotocol`,
 * `hyperlend` citing `@hyperlendx`, `variational` citing `@variational_io`).
 */
export function detectCanonicalHandleMismatch(
  handle: string,
  text: string,
): CanonicalHandleMismatchResult {
  const clean = normalizePolicyHandle(handle);
  const raw = String(text || '');
  if (!clean || !raw.trim()) {
    return { mismatched: false, canonicalHandle: '', reasonZh: '', reasonEn: '' };
  }

  for (const m of raw.matchAll(CANONICAL_X_CITE_RE)) {
    const cited = normalizePolicyHandle(m[1]);
    if (cited && cited !== clean) {
      return {
        mismatched: true,
        canonicalHandle: cited,
        reasonZh: `账号错配：文案明确指向实际官方 X @${cited}（非 @${clean}），已强制淘汰`,
        reasonEn: `Handle mismatch: copy cites canonical official X @${cited} instead of @${clean}; force-dropped.`,
      };
    }
  }

  for (const m of raw.matchAll(PAREN_HANDLE_CITE_RE)) {
    const cited = normalizePolicyHandle(m[1]);
    if (!cited || cited === clean) continue;
    const idx = m.index ?? 0;
    const prefix = raw.slice(Math.max(0, idx - 24), idx);
    if (PAREN_NON_CANONICAL_PREFIX_RE.test(prefix)) continue;
    return {
      mismatched: true,
      canonicalHandle: cited,
      reasonZh: `账号错配：名称/文案标注官方号为 @${cited}（非 @${clean}），已强制淘汰`,
      reasonEn: `Handle mismatch: display name / copy annotates canonical handle @${cited} instead of @${clean}; force-dropped.`,
    };
  }

  const textWithoutTickerCollision = raw.replace(TICKER_COLLISION_CLAUSE_RE, '');
  if (EXPLICIT_MISMATCH_COPY_RE.test(textWithoutTickerCollision)) {
    return {
      mismatched: true,
      canonicalHandle: '',
      reasonZh: '账号与项目主体错配（同名混淆或无关实体），已强制淘汰',
      reasonEn: 'Confirmed handle/entity misattribution (unrelated entity or brand collision); force-dropped.',
    };
  }

  return { mismatched: false, canonicalHandle: '', reasonZh: '', reasonEn: '' };
}
