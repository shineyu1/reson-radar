/**
 * Proactive Hunter Core — Pure, deterministic, 0ms discovery & filtering helpers
 * inspired by battle-tested B_TO_A rules.
 */

import { normHandle } from './types.js';
import { extractHostAndRoot } from './signal-phishing.js';
import { detectLowSnrNoise } from './signal-rules.js';

/** Public launchpad domains that must NEVER be cross-project deduped. */
export const PUBLIC_LAUNCHPAD_DOMAINS: ReadonlySet<string> = new Set([
  'buidlpad.com', 'echo.xyz', 'sonar.echo.xyz', 'legion.cc', 'kaito.ai', 'kraken.com',
]);

export function isPublicLaunchpadDomain(urlOrDomain: string): boolean {
  const raw = String(urlOrDomain || '').trim().toLowerCase();
  if (!raw) return false;
  if (PUBLIC_LAUNCHPAD_DOMAINS.has(raw)) return true;
  const { host, root } = extractHostAndRoot(raw);
  return Boolean((host && PUBLIC_LAUNCHPAD_DOMAINS.has(host)) || (root && PUBLIC_LAUNCHPAD_DOMAINS.has(root)));
}

const HIGH_PROFILE_FOLLOWER_THRESHOLD = 400_000;
const KNOWN_PARENT_PROTOCOLS = new Set([
  'ethereum', 'arbitrum', 'optimism', 'base', 'solana', 'berachain', 'monad',
  'monad_xyz', 'megaeth_labs', 'linea', 'lineabuild', 'scroll_zkp', 'zksync',
  'starknet', 'aptos', 'suinetwork', 'seinetwork', 'avax', 'polygon', 'bnbchain',
  'coinbase', 'binance', 'okx', 'krakenfx', 'layerzero_core', 'eigenlayer',
  'uniswap', 'aave', 'lidofinance', 'pendle_fi', 'hyperliquidx',
]);
const MAJOR_EVENT_BYPASS_RE =
  /(?:\bclaim\s+portal\b|\bboyco\b|\bpre[-\s]?deposit(?:s|ing)?\b|\bgenesis\s+nft\b|\bsoulbound\b|\bsbt\b|#402\b|\bx402\b|\bpublic\s+sale\b|\bairdrop\s+claim\b|\bmint\s+(?:is\s+)?live\b)/i;
const NEGATED_OR_SCAM_GUARD_RE =
  /(?:\b(?:beware\s+of|scam\s+alert|phishing\s+alert|fake\s+(?:claim|airdrop|mint|sale)|no\s+(?:airdrop|public\s+sale|free\s+mint|token\s+yet)|not\s+live\s+yet)\b|谨防诈骗|钓鱼链接|假冒|尚未开放|暂未开放|没有空投|没有公售)/i;

export function isHighProfileMajorEventBypass(
  text: string,
  followers = 0,
  opts: { handle?: string; knownParentProtocols?: Iterable<string> } = {}
): boolean {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const h = normHandle(opts.handle || '');
  const extraParents = opts.knownParentProtocols
    ? new Set(Array.from(opts.knownParentProtocols, (x) => normHandle(x)).filter(Boolean))
    : null;
  const isHighProfile =
    Number(followers || 0) > HIGH_PROFILE_FOLLOWER_THRESHOLD ||
    Boolean(h && (KNOWN_PARENT_PROTOCOLS.has(h) || extraParents?.has(h)));
  if (!isHighProfile || NEGATED_OR_SCAM_GUARD_RE.test(raw)) return false;
  return MAJOR_EVENT_BYPASS_RE.test(raw);
}

const GENERIC_NON_PROJECT_HANDLES = new Set([
  'x', 'twitter', 'ethereum', 'eth', 'bitcoin', 'btc', 'solana', 'sol', 'base',
  'arbitrum', 'optimism', 'polygon', 'bnbchain', 'binance', 'coinbase', 'opensea',
  'github', 'discord', 'telegram', 'youtube', 'instagram', 'linkedin', 'medium',
  'mirror', 'substack', 'gmail', 'protonmail', 'yahoo', 'outlook', 'here',
  'everyone', 'all', 'admin', 'support', 'help', 'official', 'crypto', 'web3',
  'defi', 'nft', 'dao', 'ai', 'zk', 'me', 'dm',
]);

const FOUNDER_CASCADE_CUE_RE =
  /(?:^|[\s|·•,;/(\-–—])(?!ex[-\s]|former(?:ly)?\s+|prev(?:iously)?[:\s]+|alum(?:ni|nus)?\s+)(?:co[-\s]?founder|founder|ceo|cto|coo|cmo|building|builder|core(?:\s+(?:team|dev|eng|contributor))?|dev|engineer|creator|lead|head\s+of(?:\s+[a-z0-9_]+){0,3}|working\s+on|contributor|bd)\s*(?:&amp;|&|\+|\/)?\s*(?:(?:co[-\s]?founder|founder|ceo|cto|builder|dev|lead)\s*)?(?:at|of|for|on|:|@|-)?\s*((?<![a-z0-9._%+-])@[a-z0-9_]{2,15}(?!\.[a-z]{2,})(?:\s*(?:&|and|\/|,|\+)\s*(?<![a-z0-9._%+-])@[a-z0-9_]{2,15}(?!\.[a-z]{2,}))*)/gi;

const PAST_ROLE_PREFIX_RE = /\b(?:ex|prev|previously|former|formerly|alum|alumni|alumnus)\s*[:\-–—]?\s*$/i;

export function extractFounderCascadeHandles(bio: string, selfHandle?: string): string[] {
  const raw = String(bio || '').trim();
  if (!raw) return [];
  const self = normHandle(selfHandle || '');
  const found: string[] = [];
  const seen = new Set<string>();

  for (const match of raw.matchAll(FOUNDER_CASCADE_CUE_RE)) {
    const startIdx = match.index ?? 0;
    if (PAST_ROLE_PREFIX_RE.test(raw.slice(Math.max(0, startIdx - 18), startIdx + 1))) continue;
    for (const hm of (match[1] || '').matchAll(/(?<![a-z0-9._%+-])@([a-z0-9_]{2,15})(?!\.[a-z]{2,})\b/gi)) {
      const h = normHandle(hm[1] || '');
      if (!h || h === self || GENERIC_NON_PROJECT_HANDLES.has(h) || seen.has(h)) continue;
      seen.add(h);
      found.push(h);
    }
  }
  return found;
}

const GRADE_B_WAKEUP_RULES: ReadonlyArray<{ reason: string; re: RegExp }> = [
  { reason: 'gtd_window', re: /\bgtd\b/i },
  { reason: 'fcfs_window', re: /\bfcfs\b/i },
  { reason: 'free_mint', re: /\bfree\s+mint\b|免费铸造/i },
  { reason: 'whitelist_open', re: /\b(?:whitelist|allowlist|wl)\s+(?:is\s+)?open\b|白单开放/i },
  { reason: 'testnet_live', re: /\btestnet\s+(?:is\s+)?live\b|测试网上线/i },
  { reason: 'claim_live', re: /\bclaim\s+(?:portal\s+)?(?:is\s+)?live\b|开放领取/i },
  { reason: 'public_sale', re: /\bpublic\s+sale\b|公售/i },
  { reason: 'limited_cap', re: /限量/ },
];

export interface GradeBWakeupResult {
  wake: boolean;
  matchedReason: string;
}

export function detectGradeBWakeupTrigger(text: string): GradeBWakeupResult {
  const raw = String(text || '').trim();
  if (!raw || NEGATED_OR_SCAM_GUARD_RE.test(raw)) return { wake: false, matchedReason: '' };
  for (const rule of GRADE_B_WAKEUP_RULES) {
    const m = raw.match(rule.re);
    if (m) return { wake: true, matchedReason: `${rule.reason}:${m[0].trim()}` };
  }
  return { wake: false, matchedReason: '' };
}

export interface FollowDeltaEndorser {
  handle?: string;
  tier?: 'S' | 'A' | 'B' | 'C' | string;
  entityType?: string;
  isPioneer?: boolean;
}

export interface FollowDeltaCandidateInput {
  handle: string;
  followers?: number;
  bio?: string;
  recentTweetText?: string;
  endorsers?: FollowDeltaEndorser[];
  newFollowCount?: number;
  sTierCount?: number;
  aTierCount?: number;
  pioneerCount?: number;
  isSpamOrGiveaway?: boolean;
  isKnownCelebrity?: boolean;
}

export interface FollowDeltaScoreResult {
  handle: string;
  score: number;
  tier: 'high' | 'medium' | 'low' | 'skip';
  shouldInvestigate: boolean;
  bypassedCelebrityGuard: boolean;
  rejectedReason: string | null;
  reasons: string[];
  breakdown: {
    earlySmallFollowerBoost: number;
    pioneerAndTierBoost: number;
    multiEndorserResonance: number;
    actionWindowBoost: number;
    penalties: number;
  };
}

const ZERO_BREAKDOWN = { earlySmallFollowerBoost: 0, pioneerAndTierBoost: 0, multiEndorserResonance: 0, actionWindowBoost: 0, penalties: 0 };

export function scoreFollowDeltaCandidate(input: FollowDeltaCandidateInput): FollowDeltaScoreResult {
  const handle = normHandle(input.handle || '');
  const followers = Number.isFinite(Number(input.followers)) ? Math.max(0, Number(input.followers)) : 0;
  const tweetText = String(input.recentTweetText || '').trim();
  const combinedText = [tweetText, String(input.bio || '').trim()].filter(Boolean).join('\n');

  const endorsers = Array.isArray(input.endorsers) ? input.endorsers : [];
  const uniqueHandles = new Set(endorsers.map((e) => normHandle(e.handle || '')).filter(Boolean));
  const totalEndorsers = Math.max(uniqueHandles.size || endorsers.length, Number(input.newFollowCount || 0));

  let sTier = Number(input.sTierCount || 0);
  let aTier = Number(input.aTierCount || 0);
  let pioneers = Number(input.pioneerCount || 0);
  if (endorsers.length > 0) {
    let eS = 0, eA = 0, eP = 0;
    for (const e of endorsers) {
      const t = String(e.tier || '').trim().toUpperCase();
      if (t === 'S') eS++;
      else if (t === 'A') eA++;
      if (e.isPioneer || String(e.entityType || '').toLowerCase() === 'pioneer') eP++;
    }
    sTier = Math.max(sTier, eS);
    aTier = Math.max(aTier, eA);
    pioneers = Math.max(pioneers, eP);
  }

  const noise = tweetText ? detectLowSnrNoise(tweetText) : { isNoise: false, reason: '' };
  if (input.isSpamOrGiveaway || noise.isNoise) {
    return {
      handle, score: 0, tier: 'skip', shouldInvestigate: false, bypassedCelebrityGuard: false,
      rejectedReason: `spam_filtered:${noise.reason || 'flag'}`,
      reasons: ['spam_or_giveaway_blocked'], breakdown: { ...ZERO_BREAKDOWN },
    };
  }

  let bypassedCelebrityGuard = false;
  if (followers > HIGH_PROFILE_FOLLOWER_THRESHOLD || Boolean(input.isKnownCelebrity)) {
    const majorBypass = isHighProfileMajorEventBypass(
      combinedText,
      Math.max(followers, HIGH_PROFILE_FOLLOWER_THRESHOLD + 1),
      { handle }
    );
    if (!majorBypass) {
      return {
        handle, score: 0, tier: 'skip', shouldInvestigate: false, bypassedCelebrityGuard: false,
        rejectedReason: 'high_follower_celebrity_guard',
        reasons: ['celebrity_or_high_follower_without_major_event'], breakdown: { ...ZERO_BREAKDOWN },
      };
    }
    bypassedCelebrityGuard = true;
  }

  const reasons: string[] = [];
  let earlySmallFollowerBoost = 0;
  let penalties = 0;
  if (input.followers !== undefined && followers < 1_000) {
    earlySmallFollowerBoost = 30;
    reasons.push('early_under_1k_followers');
  } else if (input.followers !== undefined && followers < 10_000) {
    earlySmallFollowerBoost = 15;
    reasons.push('early_under_10k_followers');
  } else if (followers >= 100_000 && !bypassedCelebrityGuard) {
    penalties = -10;
    reasons.push('mature_account_penalty');
  }

  const pioneerAndTierBoost = Math.min(75, Math.min(60, sTier * 25) + Math.min(30, aTier * 12) + Math.min(30, pioneers * 15));
  if (sTier > 0) reasons.push(`s_tier_endorsers:${sTier}`);
  if (pioneers > 0) reasons.push(`pioneer_endorsers:${pioneers}`);
  if (aTier > 0) reasons.push(`a_tier_endorsers:${aTier}`);

  const multiEndorserResonance = totalEndorsers >= 5 ? 30 : totalEndorsers >= 3 ? 20 : totalEndorsers >= 2 ? 10 : 0;
  if (multiEndorserResonance > 0) reasons.push(`multi_endorser_resonance:${totalEndorsers}`);

  let actionWindowBoost = 0;
  if (bypassedCelebrityGuard) {
    actionWindowBoost += 25;
    reasons.push('high_profile_major_event_bypass');
  }
  const wakeup = detectGradeBWakeupTrigger(tweetText);
  if (wakeup.wake) {
    actionWindowBoost += 15;
    reasons.push(`wakeup:${wakeup.matchedReason}`);
  }

  const score = Math.max(0, Math.min(100, earlySmallFollowerBoost + pioneerAndTierBoost + multiEndorserResonance + actionWindowBoost + penalties));
  const tier: FollowDeltaScoreResult['tier'] = score >= 65 ? 'high' : score >= 35 ? 'medium' : score > 0 ? 'low' : 'skip';
  return {
    handle, score, tier,
    shouldInvestigate: score >= 35 || (bypassedCelebrityGuard && score >= 25),
    bypassedCelebrityGuard, rejectedReason: null, reasons,
    breakdown: { earlySmallFollowerBoost, pioneerAndTierBoost, multiEndorserResonance, actionWindowBoost, penalties },
  };
}
