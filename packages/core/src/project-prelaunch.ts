/**
 * Single Source of Truth (SSOT) — Deterministic 0-Token 3-State Pre-Launch Evaluator (`project-prelaunch.ts`).
 * Classifies every project into:
 *   - `'pre_launch'`: genuinely unlaunched / concept / waitlist / testnet / warmup
 *   - `'live_operating'`: platform / mainnet / Beta / minting / launchpad already operating (no platform TGE yet)
 *   - `'post_tge'`: token already live/trading/post-TGE or mature operating head launchpad
 */

import { LAUNCHPAD_WATCHLIST } from './launchpad-watchlist.js';
import { isMemeLaunchpadSector } from './personal-plans.js';

export type ProjectLaunchStage = 'pre_launch' | 'live_operating' | 'post_tge';

export interface ProjectPreLaunchMilestoneLike {
  stage_key?: string | null;
  stage_name_zh?: string | null;
  stage_name_en?: string | null;
  stage_name?: string | null;
  time_label_zh?: string | null;
  time_label_en?: string | null;
  status?: string | null;
  computed_status?: string | null;
}

export interface ProjectPreLaunchInput {
  handle?: string | null;
  display_name?: string | null;
  website_url?: string | null;
  website?: string | null;
  current_followers?: number | null;
  followers?: number | null;
  sector_narrative?: string | null;
  mechanism_type?: string | null;
  sub_narrative?: string | null;
  token_status?: string | null;
  tokenStatus?: string | null;
  stage?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  oneLinerZh?: string | null;
  oneLinerEn?: string | null;
  why_worth_zh?: string | null;
  why_worth_en?: string | null;
  how_to_play_zh?: string | null;
  how_to_play_en?: string | null;
  campaign_phase_zh?: string | null;
  campaign_phase_en?: string | null;
  campaign_summary_zh?: string | null;
  campaign_summary_en?: string | null;
  window_text_zh?: string | null;
  window_text_en?: string | null;
  milestones?: ReadonlyArray<ProjectPreLaunchMilestoneLike> | null;
}

const LIVE_TOKEN_STATUSES = new Set(['live', 'trading', 'launched', 'post_tge']);
const POST_TGE_EXACT_STAGES = new Set(['post_tge', 'post-tge']);
const LIVE_EXACT_STAGES = new Set([
  'live',
  'launched',
  'trading',
  'mainnet',
  'mainnet_live',
  'mainnet-live',
  'beta_live',
  'live_beta',
  '已开盘',
  '主网已上线',
  '已正式上线',
  '主网上线',
  '正在mint/发射',
  '运营中',
  '公测中',
  '运行中',
]);

/**
 * Explicit platform/mainnet NOT-yet-live statements that veto incidental text matches
 * (note: intentionally excludes generic "未发币" alone so an already-live mainnet launchpad
 * without its own platform token can still be identified as already launched).
 */
const EXPLICIT_PLATFORM_NOT_LIVE_RE =
  /主网(?:尚未|还未|暂未|未)(?:正式)?上线|主功能(?:尚未|还未|暂未|未)上线|核心功能(?:尚未|还未|暂未|未)上线|平台(?:尚未|还未|暂未|未)(?:正式)?上线|发射台(?:尚未|还未|暂未|未)(?:正式)?上线|(?:尚未|还未|暂未|未)开盘|\b(?:mainnet\s+(?:is\s+)?not\s+(?:yet\s+)?live|platform\s+(?:is\s+)?not\s+(?:yet\s+)?live|not\s+yet\s+(?:live|launched)\s+on\s+mainnet)\b/i;

/**
 * Clause-level pre-launch / future / negation / testnet / waitlist guards.
 * Intentionally excludes `beta`, `公测`, `网站已上线`, and `积分` so live Beta / operating platforms
 * are not misclassified as pre-launch.
 */
const CLAUSE_PRELAUNCH_GUARD_RE =
  /(?:即将|将要|将于|预计|计划|拟于|准备|尚未|还未|暂未|未|待|倒计时|筹备中?|预热中?|开发中|建设中|内测|封测|测试网|预测试网|先导测试网|测试版|白名单|白单|候补名单|候补|等待名单|等候名单|排队|上线前|开盘前|发币前|待定|(?:官网|页面|文档|排行榜|领水|签到|活动)已上线)|\b(?:coming\s+soon|launching\s+soon|going\s+live\s+soon|soon\s+to\s+launch|will\s+(?:launch|go\s+live)|set\s+to\s+launch|pre[\s-]*launch|pre[\s-]*tge|pre[\s-]*mainnet|pre[\s-]*testnet|testnet|devnet|sepolia|goerli|holesky|signet|waitlist|whitelist|allowlist|alpha|not\s+(?:yet\s+)?(?:live|launched)|unlaunched|before\s+(?:launch|mainnet)|upcoming|in\s+development|stealth|early\s+access|faucet|quests?|(?:website|docs?|leaderboard|tasks?)\s+(?:is|are)\s+(?:now\s+)?live)\b/i;

/**
 * Future-suffix guard specifically for phrases like "主网上线后将开放..." or "主网上线日期".
 */
const MAINNET_FUTURE_SUFFIX_RE =
  /主网上线(?:前|倒计时|计划|预计|即将|后将|后开启|后开放|日期|时间|待定|预告|筹备)/i;

/**
 * Strong deterministic evidence that the platform token has ALREADY completed TGE / gone live.
 */
const CLAUSE_POST_TGE_RE =
  /已发币|已完成\s*TGE|代币已(?:上线|流通|开盘|发行)|\b(?:post[\s-]*tge|token\s+(?:is\s+)?(?:now\s+)?(?:live|trading))\b/i;

/**
 * Strong deterministic evidence that the platform / mainnet / Beta / public minting is ALREADY live.
 */
const CLAUSE_ALREADY_LIVE_RE = new RegExp(
  [
    // Chinese live platform / mainnet / Beta / launchpad execution signals
    '主网已(?:正式)?上线',
    '已(?:正式)?上线主网',
    '主网上线(?:运行中|运营中|并已|后已)?',
    '主网半开放',
    'Beta\\s*已(?:正式)?上线',
    '网站已上线\\s*Beta',
    '已(?:正式)?开盘',
    '已开放(?:公开)?(?:交易|发币|铸造|发射|访问|Mint)',
    '正在(?:发币|运行|运营|Mint|发射)',
    '首期.{0,8}正在(?:发射|进行|铸造|以每)',
    '首个.{0,24}(?:正以|正在)(?:发射|铸造|进行|每份|公开认购)',
    '(?:公开|公募)?认购进行中',
    '持币空投.{0,8}已上线',
    '已在发币运行',
    '(?:产品|平台)已(?:实际)?上线(?:且可交互)?',
    '已正式上线(?:运行|运营)?',
    '已上线(?:运行|运营|交易|现货)',
    '(?:平台|产品|发射台|发币台|发射平台|内盘)已(?:正式)?上线',
    '已接入\\s*\\d+\\+?\\s*(?:个|家)?\\s*(?:发币台|发射台|发射平台|DEX|协议|项目)',
    '已有.{0,8}毕业代币',
    '已毕业\\s*\\d+\\+?\\s*(?:个)?(?:代币|项目|Meme)',
    'V[2-9](?:\\.\\d+)?\\s*已(?:正式)?上线',
    // English live platform / mainnet / Beta / launchpad execution signals
    '\\blive\\s+on\\s+(?:[a-z0-9_-]+\\s+){0,2}mainnet\\b',
    '\\bmainnet\\s+(?:is\\s+)?(?:now\\s+)?live\\b',
    '\\b(?:live|open|public)\\s+beta\\b',
    '\\bbeta\\s+(?:is\\s+)?(?:now\\s+)?live\\b',
    '\\bcurrently\\s+(?:live|running|minting)\\b',
    '\\blive\\s+and\\s+running\\b',
    '\\b(?:platform|app|protocol|launchpad|dex|trading|v[2-9](?:\\.\\d+)?)\\s+(?:is\\s+)?(?:now\\s+)?live\\b',
    '\\bnow\\s+live\\b',
    '\\balready\\s+(?:launched|live|trading)\\b',
    '\\blaunched\\s+on\\s+(?:mainnet|solana|bsc|bnb|base|ethereum|eth|arbitrum|arb|optimism|op|blast|sui|ton|avalanche|polygon|monad|berachain|hyperliquid|abstract|rise|zero|giwa)\\b',
    '\\b(?:\\d+\\+?\\s*)?(?:launchpads?|dexs?)\\s+integrated\\b',
    '\\b(?:\\d+\\+?\\s*)?graduated\\s+tokens?\\b',
    '\\b(?:mainnet|public)\\s+launch\\s+(?:is\\s+)?(?:live|complete|completed)\\b',
  ].join('|'),
  'i',
);

const MILESTONE_PRELAUNCH_EXCLUDE_RE =
  /(?:白名单|白单|候补|等待名单|等候名单|测试网|预测试网|领水|签到|预热|倒计时|预告|筹备|跨链桥|桥接|积分(?:季|计划|任务|活动|预热)|任务|登记|点灯|sepolia|goerli|holesky|waitlist|whitelist|allowlist|testnet|devnet|faucet|warmup|preheat|quests?|points?\s+(?:program|season|campaign)|manifest|countdown|teaser|bridge)/i;

const MILESTONE_LIVE_OPERATING_RE =
  /(?:主网(?:已)?上线|主网半开放|(?:平台|产品|发射台|发币台|公测|Beta|路由|功能|铸造|发币|空投|API|升级)(?:已)?(?:正式)?上线|(?:公测|Beta|运营|运行|发币|铸造|发射|认购|做市)中|(?:公开|公募)?认购|已开放(?:发币|铸造|发射|交易|访问|Mint))|\b(?:mainnet\s+launch|live\s+beta|open\s+beta|public\s+beta|minting\s+live|now\s+live|launchpad\s+(?:live|opening)|market\s+making\s+live|public\s+sale)\b/i;

function splitIntoClauses(texts: ReadonlyArray<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const raw of texts) {
    const s = String(raw || '').trim();
    if (!s) continue;
    for (const part of s.split(/[\n\r。！？；;!?，,]+/)) {
      const clean = part.trim();
      if (clean) out.push(clean);
    }
  }
  return out;
}

function isClauseGuarded(clause: string): boolean {
  return !clause || MAINNET_FUTURE_SUFFIX_RE.test(clause) || CLAUSE_PRELAUNCH_GUARD_RE.test(clause);
}

function isClausePostTge(clause: string): boolean {
  if (isClauseGuarded(clause)) return false;
  return CLAUSE_POST_TGE_RE.test(clause);
}

function isClauseAlreadyLive(clause: string): boolean {
  if (isClauseGuarded(clause)) return false;
  return CLAUSE_ALREADY_LIVE_RE.test(clause);
}

const MATURE_HEAD_LAUNCHPAD_HANDLES = new Set<string>([
  'four_meme_',
  'fourdotmemezh',
  'fourmeme',
  'pumpdotfun',
  'pumpfun',
  'flapdotsh',
  'bonk_fun',
  'letsbonk',
  'believeapp',
  'virtuals_io',
  'clankeronbase',
  'bagsapp',
  'raydiumprotocol',
  'o1_exchange',
  'naddotfun',
  'hypurrfun',
  'gte_xyz',
  'montraxyz',
  'montramarkets',
  'ascendlaunch',
  'ponsecosystem',
  'ponsdotfamily',
  'gangdotfun',
]);

const MATURE_HEAD_LAUNCHPAD_HOSTS = new Set<string>();
const EMERGING_WAVE1_CHAINS = new Set(['rise', 'starknet']);
for (const entry of LAUNCHPAD_WATCHLIST) {
  if (entry.tier !== 'head') continue;
  if (entry.chains.every((c) => EMERGING_WAVE1_CHAINS.has(c))) continue;
  const h = entry.x_handle.trim().replace(/^@+/, '').toLowerCase();
  if (h) MATURE_HEAD_LAUNCHPAD_HANDLES.add(h);
  try {
    const host = new URL(entry.website).hostname.toLowerCase().replace(/^www\./, '');
    if (host) MATURE_HEAD_LAUNCHPAD_HOSTS.add(host);
  } catch {
    // ignore malformed website
  }
}

const MATURE_LAUNCHPAD_FOLLOWERS_THRESHOLD = 50_000;
const LAUNCHPAD_FEATURE_RE = /\b(?:launchpad|launch\s*pad|memepad|bonding\s*curve|four\.?\s*meme|pump\.?\s*fun|flap\.?\s*sh)\b|发射台|发射平台|发币台|发币平台|发行平台|启动台/i;

function extractNormalizedHost(rawUrl: string | null | undefined): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = /^https?:\/\//i.test(s) ? new URL(s) : new URL(`https://${s}`);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function isMatureOperatingLaunchpad(project: ProjectPreLaunchInput): boolean {
  const handle = String(project.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (handle && MATURE_HEAD_LAUNCHPAD_HANDLES.has(handle)) {
    return true;
  }

  const host = extractNormalizedHost(project.website_url ?? project.website);
  if (host && MATURE_HEAD_LAUNCHPAD_HOSTS.has(host)) {
    return true;
  }

  const followers = Math.max(0, Number(project.current_followers ?? project.followers ?? 0) || 0);
  if (followers >= MATURE_LAUNCHPAD_FOLLOWERS_THRESHOLD) {
    const combinedText = [
      project.display_name,
      project.sector_narrative,
      project.mechanism_type,
      project.sub_narrative,
      project.one_liner_zh ?? project.oneLinerZh,
      project.one_liner_en ?? project.oneLinerEn,
    ]
      .filter(Boolean)
      .join(' ');
    if (
      isMemeLaunchpadSector({
        sector_narrative: project.sector_narrative,
        mechanism_type: project.mechanism_type,
        sub_narrative: project.sub_narrative,
        one_liner_zh: project.one_liner_zh ?? project.oneLinerZh,
        one_liner_en: project.one_liner_en ?? project.oneLinerEn,
      }) ||
      LAUNCHPAD_FEATURE_RE.test(combinedText)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves a project into one of three deterministic 0-Token launch stages:
 *   - `'post_tge'`: live/trading token, explicit post-TGE copy, or mature operating launchpad
 *   - `'live_operating'`: platform/mainnet/Beta/minting/launchpad already operating without platform TGE
 *   - `'pre_launch'`: genuinely unlaunched / concept / waitlist / testnet / warmup
 */
export function resolveProjectLaunchStage(project: ProjectPreLaunchInput): ProjectLaunchStage {
  if (isMatureOperatingLaunchpad(project)) return 'post_tge';

  const tokenStatus = String(project.token_status ?? project.tokenStatus ?? '').trim().toLowerCase();
  if (LIVE_TOKEN_STATUSES.has(tokenStatus)) return 'post_tge';

  const rawStage = String(project.stage ?? '').trim();
  const stageLower = rawStage.toLowerCase();
  if (POST_TGE_EXACT_STAGES.has(stageLower)) return 'post_tge';
  if (LIVE_EXACT_STAGES.has(stageLower)) return 'live_operating';

  const primaryTexts = [
    rawStage,
    project.one_liner_zh ?? project.oneLinerZh,
    project.one_liner_en ?? project.oneLinerEn,
    project.campaign_phase_zh,
    project.campaign_phase_en,
    project.campaign_summary_zh,
    project.campaign_summary_en,
    project.why_worth_zh,
    project.why_worth_en,
    project.how_to_play_zh,
    project.how_to_play_en,
  ];
  const joinedPrimary = primaryTexts.filter(Boolean).join('\n');

  // Strong veto: project explicitly states its mainnet or main product is not live yet.
  if (joinedPrimary && EXPLICIT_PLATFORM_NOT_LIVE_RE.test(joinedPrimary)) {
    return 'pre_launch';
  }

  let hasLiveOperating = false;
  for (const clause of splitIntoClauses(primaryTexts)) {
    if (isClausePostTge(clause)) return 'post_tge';
    if (isClauseAlreadyLive(clause)) hasLiveOperating = true;
  }
  if (hasLiveOperating) return 'live_operating';

  // Only inspect ongoing/live/ended milestones (NEVER upcoming milestones, which indicate future launch).
  if (Array.isArray(project.milestones) && project.milestones.length > 0) {
    const activeTexts: string[] = [];
    const endedTexts: string[] = [];
    for (const m of project.milestones) {
      const st = String(m.computed_status ?? m.status ?? '').trim().toLowerCase();
      if (st !== 'ongoing' && st !== 'live' && st !== 'ended' && st !== 'completed') continue;
      const text = [m.stage_name_zh, m.stage_name_en, m.stage_name, m.time_label_zh, m.time_label_en]
        .filter(Boolean)
        .join(' ');
      if (!text) continue;
      if (st === 'ongoing' || st === 'live') activeTexts.push(text);
      else endedTexts.push(text);
    }
    for (const text of activeTexts) {
      for (const clause of splitIntoClauses([text])) {
        if (isClausePostTge(clause)) return 'post_tge';
        if (isClauseAlreadyLive(clause)) hasLiveOperating = true;
      }
      if (!hasLiveOperating && !MILESTONE_PRELAUNCH_EXCLUDE_RE.test(text) && !CLAUSE_PRELAUNCH_GUARD_RE.test(text)) {
        if (MILESTONE_LIVE_OPERATING_RE.test(text)) hasLiveOperating = true;
      }
    }
    for (const clause of splitIntoClauses(endedTexts)) {
      if (isClausePostTge(clause)) return 'post_tge';
      if (isClauseAlreadyLive(clause)) hasLiveOperating = true;
    }
    if (hasLiveOperating) return 'live_operating';
  }

  return 'pre_launch';
}

/**
 * Returns `true` strictly when `resolveProjectLaunchStage(project) === 'pre_launch'`.
 * 100% backward-compatible with `pre_launch_only=1` filters.
 */
export function isProjectPreLaunch(project: ProjectPreLaunchInput): boolean {
  return resolveProjectLaunchStage(project) === 'pre_launch';
}
