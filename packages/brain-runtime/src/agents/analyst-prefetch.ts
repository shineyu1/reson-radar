/**
 * Reson V2 Stage-1 0-Token Hard-Fact Pre-Fetch & Sieve (`analyst-prefetch.ts`, `<220` lines).
 * 1. Checks smart-money resonance `< 2` (non-high-weight) -> stays in tier-1 `parked` (0 AI).
 * 2. Pre-fetches `@handle` profile + 5~12 latest own tweets in 1 keyless HTTP call before any LLM.
 * 3. Deterministically intercepts (0 AI):
 *    - Known major L1/L2/CEX/infra (`isMajorInfraOrChainHandle`) or `>=100k` mature brand routine promo
 *      -> 0-Token `extractVerifiedPartnerHandles` spinoff + archive main handle (`poolTier='archived', grade='B'`).
 *    - Inactive account (latest own tweet `> 14 days` ago) -> `archived` (`grade='B'`).
 *    - Obvious personal/media bio or zero Web3/on-chain evidence -> `dropped` (`grade='REJECT'`).
 * 4. Returns compact pre-hydrated X context + static `photoUrls` for L1 Triage / Vision OCR.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isNewerTimestamp } from '@reson/core';
import {
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
  MEGA_MATURE_BRAND_FOLLOWER_FLOOR,
} from '@reson/core';
import { isPureNonCryptoNgoEntity, wrapUntrustedExternalData, type XFetcher } from '@reson/tools';
import type { TurnEvidenceCollector } from '../evidence.js';

export const WEB3_EVIDENCE_RE =
  /\b(crypto|web3|defi|dex|perp|perps|perpetuals?|futures|leverage|orderbook|order\s+book|clob|amm|prediction\s+markets?|swap|chain|blockchain|l1|l2|zk|rollup|protocol|testnet|mainnet|token|tge|airdrop|mint|nft|onchain|on-chain|wallet|solana|ethereum|evm|base|monad|arbitrum|optimism|bsc|bnb|sui|aptos|berachain|hyperliquid|hyperevm|starknet|zksync|canton|giwa|usdc|usdt|eth|btc|sol|tvl|staking|stake|vaults?|yield|stablecoins?|launchpad|presale|whitelist|faucet|meme|dao|dapp|smart\s+contract|payfi|rwa|polymarket|kalshi|ordinal|ordinals|inscription|runes?|brc-?20|rare\s*sat|free\s*mint|freemint)\b|加密|区块链|链上|公链|测试网|主网|空投|代币|发币|合约|预测市场|永续合约|永续|杠杆|订单簿|钱包|质押|铸造|白名单|白单|领水|金库|跨链|稳定币|去中心化|打新|撸毛|铭文|符文|稀有聪|免费\s*mint/i;

const OBVIOUS_PERSONAL_OR_MEDIA_BIO_RE =
  /\b(journalist|reporter\s+at|correspondent|nytimes|washington\s+post|wall\s+street\s+journal|professor\s+of|ph\.?d\.?\s+student|congressman|senator|parody\s+account|fan\s+account)\b|记者|媒体人|个人观点|不构成投资建议.*个人/i;

const NEW_SUB_TOKEN_CUE_RE =
  /\b(new\s+(?:sub-?)?token|brand[- ]new\s+token|launching\s+(?:a\s+)?new\s+token|spin[- ]?off\s+token)\b|全新独立.*子代币|发行全新.*子币/i;

const HIGH_WEIGHT_EXEMPT_TASKS = new Set([
  'research_now', 'fast_event_deep_check', 'tg_signal_research',
  'defillama_new_protocol', 'official_anchor_backfill', 'roster_correction',
  'launchpad_keyword_scout', 'profile_template_self_heal',
]);

const INACTIVE_ARCHIVE_MS = 14 * 86_400_000;
const EDGE_WINDOW_MS = 21 * 86_400_000;
const MENTION_WINDOW_MS = 14 * 86_400_000;

export type PreGateAction = 'pass' | 'parked' | 'archived' | 'dropped';

export interface PreHydratedXResult {
  fetched: boolean;
  preGateAction: PreGateAction;
  shouldAutoReject: boolean;
  rejectReasonZh: string;
  rejectReasonEn: string;
  extractedSpinoffs: string[];
  photoUrls: string[];
  textCorpus: string;
  promptBlock: string;
}

const PASS_EMPTY: PreHydratedXResult = {
  fetched: false,
  preGateAction: 'pass',
  shouldAutoReject: false,
  rejectReasonZh: '',
  rejectReasonEn: '',
  extractedSpinoffs: [],
  photoUrls: [],
  textCorpus: '',
  promptBlock: '',
};

function countSmartMoneyResonance(intelDb: DatabaseSync | null | undefined, handle: string, nowMs: number, payload?: Record<string, unknown>): number {
  if (!intelDb || !handle) return 0;
  const scouts = new Set<string>();
  const edgeCutoff = new Date(nowMs - EDGE_WINDOW_MS).toISOString();
  const mentionCutoff = new Date(nowMs - MENTION_WINDOW_MS).toISOString();
  try {
    for (const r of intelDb.prepare(
      `SELECT DISTINCT LOWER(entity_handle) AS s FROM endorsement_edges
       WHERE LOWER(target_handle) = ? AND (discovery_mode = 'live_delta' OR COALESCE(first_seen_at, '') >= ?)`,
    ).all(handle, edgeCutoff) as Array<{ s?: string }>) {
      if (r.s) scouts.add(r.s);
    }
  } catch { /* minimal fixture */ }
  try {
    for (const r of intelDb.prepare(
      `SELECT DISTINCT LOWER(scout_handle) AS s FROM scout_mentions
       WHERE LOWER(target_handle) = ? AND COALESCE(posted_at, captured_at, '') >= ?`,
    ).all(handle, mentionCutoff) as Array<{ s?: string }>) {
      if (r.s) scouts.add(r.s);
    }
  } catch { /* minimal fixture */ }
  const seed = String(payload?.discoverer || payload?.scout_handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (seed) scouts.add(seed);
  return scouts.size;
}

export interface PrefetchedTweetLike {
  id?: string;
  text?: string;
  createdAt?: string;
  urls?: string[];
  isOwn?: boolean;
}

export function persistPrefetchedOwnTweetsZeroToken(
  intelDb: DatabaseSync | null | undefined,
  rawHandle: string,
  ownTweets: ReadonlyArray<PrefetchedTweetLike>,
  nowIso: string,
): { lastTweetAt: string | null; persistedCount: number } {
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!intelDb || !handle || ownTweets.length === 0) return { lastTweetAt: null, persistedCount: 0 };
  const nowMs = Date.parse(nowIso) || Date.now();
  const valid = ownTweets
    .filter((t) => t && t.isOwn !== false && String(t.text || '').trim().length > 0)
    .map((t) => ({ tw: t, ms: t.createdAt ? Date.parse(t.createdAt) : NaN }))
    .filter((x) => Number.isFinite(x.ms) && x.ms > 0 && x.ms <= nowMs + 5 * 60_000)
    .sort((a, b) => b.ms - a.ms);
  if (valid.length === 0) return { lastTweetAt: null, persistedCount: 0 };

  const newestIso = new Date(valid[0]!.ms).toISOString();
  try {
    const cur = intelDb.prepare(`SELECT last_tweet_at, pool_tier FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(handle) as { last_tweet_at?: string; pool_tier?: string } | undefined;
    if (cur && String(cur.pool_tier || 'observation').toLowerCase() !== 'dropped' && isNewerTimestamp(newestIso, cur.last_tweet_at)) {
      intelDb.prepare(`UPDATE projects SET last_tweet_at = ? WHERE LOWER(handle) = ?`).run(newestIso, handle);
    }
  } catch { /* minimal or read-only schema */ }

  let persistedCount = 0;
  try {
    const ins = intelDb.prepare(`
      INSERT OR IGNORE INTO tracked_tweet_artifacts (
        tweet_id, project_handle, author_handle, kind, text_excerpt,
        extracted_cas_json, extracted_urls_json, captured_at, last_checked_at, status
      ) VALUES (?, ?, ?, 'announcement', ?, '[]', ?, ?, ?, 'alive')
    `);
    for (const item of valid.slice(0, 3)) {
      const rawText = String(item.tw.text || '').trim();
      const tweetId = String(item.tw.id || '').trim()
        || crypto.createHash('sha1').update(`${handle}:${rawText.slice(0, 160)}`).digest('hex').slice(0, 16);
      const urlsJson = JSON.stringify((item.tw.urls ?? []).slice(0, 6));
      const res = ins.run(tweetId, handle, handle, rawText.slice(0, 400), urlsJson, new Date(item.ms).toISOString(), nowIso);
      if (Number(res.changes || 0) > 0) persistedCount += 1;
    }
  } catch { /* minimal or read-only schema */ }

  return { lastTweetAt: newestIso, persistedCount };
}

export async function preHydrateTargetXForAnalyst(opts: {
  handle: string;
  taskType: string;
  chainSlug?: string;
  payload?: Record<string, unknown>;
  intelDb?: DatabaseSync | null;
  xFetcher?: XFetcher;
  collector: TurnEvidenceCollector;
  correlationText: string;
  payloadText: string;
  nowIso: string;
}): Promise<PreHydratedXResult> {
  const { handle, taskType, chainSlug, payload, intelDb, xFetcher, collector, correlationText, payloadText, nowIso } = opts;
  if (!handle || handle === 'unknown_project') return { ...PASS_EMPTY };

  const nowMs = Date.parse(nowIso) || Date.now();
  const isHighWeightExempt =
    HIGH_WEIGHT_EXEMPT_TASKS.has(taskType) ||
    payload?.high_weight === true ||
    payload?.pinned_immune === true ||
    String(payload?.signal_layer || '') === 'L1_official' ||
    (Array.isArray(payload?.matched_mandates) && payload.matched_mandates.length > 0);

  // Stage-1 Gate A: Resonance < 2 & non-exempt -> stay in tier-1 parked (0 AI)
  if (!isHighWeightExempt && intelDb) {
    const resonance = countSmartMoneyResonance(intelDb, handle, nowMs, payload);
    if (resonance < 2) {
      return {
        ...PASS_EMPTY,
        preGateAction: 'parked',
        rejectReasonZh: `聪明钱共振不足（当前 ${resonance} 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。`,
        rejectReasonEn: '',
      };
    }
  }

  if (/^web__[a-z0-9_]+$/i.test(handle)) {
    return {
      ...PASS_EMPTY,
      promptBlock: `Synthetic web-only project handle (${handle}) discovered via domain resonance with no official X handle. Do NOT call fetch_user_profile/fetch_user_tweets for ${handle}; inspect its website_url directly with check_website.`,
    };
  }

  if (!xFetcher) return { ...PASS_EMPTY };

  try {
    const tRes = await xFetcher.fetchUserTweets(handle, 12);
    let prof = tRes.ok ? tRes.data?.profile ?? null : null;
    if (!prof) {
      const pRes = await xFetcher.fetchProfile(handle);
      if (pRes.ok) {
        prof = pRes.data.profile;
        collector.addToolRefs(pRes.evidence_ref);
      }
    } else {
      collector.addToolRefs(tRes.evidence_ref);
    }

    if (!prof) return { ...PASS_EMPTY };

    collector.recordFetchedProfile(prof.handle || handle, {
      avatarUrl: prof.avatarUrl || prof.rawAvatarUrl,
      followers: prof.followers,
      createdAt: prof.createdAt,
      displayName: prof.name,
      website: prof.website,
    });

    const ownTweets = (tRes.ok ? tRes.data?.tweets ?? [] : []).filter((t) => t.isOwn);
    if (ownTweets[0]?.createdAt) {
      collector.recordLatestTweetAt(prof.handle || handle, [ownTweets[0].createdAt]);
    }

    const bioWrap = wrapUntrustedExternalData(prof.bio || '', { source: `x_bio:${handle}` });
    if (bioWrap.injection.autoScamVerdict) collector.promptInjectionDetected = true;

    const tweetsText = ownTweets.slice(0, 8).map((t) => t.text.slice(0, 260)).join('\n');
    const selfCorpus = `${prof.name || ''} ${prof.bio || ''} ${prof.website || ''}\n${tweetsText}`;
    const fullCorpus = `${selfCorpus}\n${correlationText}\n${payloadText}`;
    const photoUrls = [...new Set(ownTweets.slice(0, 5).flatMap((t) => Array.isArray(t.photoUrls) ? t.photoUrls : []))].slice(0, 2);

    const bypassPreGate = taskType === 'research_now' || taskType === 'defillama_new_protocol';
    if (!bypassPreGate) {
      // Stage-1 Gate B: Known major chain/CEX/infra OR >=100k mature brand routine promo -> terminal archive (V2.1: NO spinoff extraction)
      const followers = typeof prof.followers === 'number' && Number.isFinite(prof.followers) ? prof.followers : 0;
      const isMajorInfra = isMajorInfraOrChainHandle(handle);
      const isMegaMatureRoutine = followers >= MEGA_MATURE_BRAND_FOLLOWER_FLOOR && !NEW_SUB_TOKEN_CUE_RE.test(selfCorpus);
      if (isMajorInfra || isMegaMatureRoutine) {
        const reasonZh = isMajorInfra
          ? '成熟公链/已发币老协议常规动态，前置归档'
          : `高粉成熟品牌（${Math.round(followers / 1000)}k 粉丝）常规营销动态，前置归档`;
        return {
          fetched: true,
          preGateAction: 'archived',
          shouldAutoReject: false,
          rejectReasonZh: reasonZh,
          rejectReasonEn: '',
          extractedSpinoffs: [],
          photoUrls,
          textCorpus: selfCorpus,
          promptBlock: '',
        };
      }

      // Stage-1 Gate C: Inactive > 14 days -> 0-Token archive
      const latestTweetMs = ownTweets[0]?.createdAt ? Date.parse(ownTweets[0].createdAt) : NaN;
      if (Number.isFinite(latestTweetMs) && nowMs - latestTweetMs > INACTIVE_ARCHIVE_MS) {
        return {
          fetched: true,
          preGateAction: 'archived',
          shouldAutoReject: false,
          rejectReasonZh: '官方账号已连续停更超 14 天，前置归档',
          rejectReasonEn: '',
          extractedSpinoffs: [],
          photoUrls,
          textCorpus: selfCorpus,
          promptBlock: '',
        };
      }

      // Stage-1 Gate D: Pure non-crypto NGO / personal / media -> 0-Token drop
      if (isPureNonCryptoNgoEntity({ handle, displayName: prof.name, bio: prof.bio, websiteUrl: prof.website, chainSlug, extraText: tweetsText }).isPureNgo) {
        return {
          fetched: true,
          preGateAction: 'dropped',
          shouldAutoReject: true,
          rejectReasonZh: '纯非加密非营利/政策倡导组织（NGO），无 Web3 链上特征',
          rejectReasonEn: 'Pure non-crypto nonprofit/policy advocacy NGO with no Web3/on-chain evidence.',
          extractedSpinoffs: [],
          photoUrls,
          textCorpus: selfCorpus,
          promptBlock: '',
        };
      }
      if (OBVIOUS_PERSONAL_OR_MEDIA_BIO_RE.test(prof.bio || '') && !/\b(testnet|mainnet|protocol|dapp|dex|l1|l2)\b/i.test(prof.bio || '')) {
        return {
          fetched: true,
          preGateAction: 'dropped',
          shouldAutoReject: true,
          rejectReasonZh: '泛科技或个人账号，无 Web3 参与机制',
          rejectReasonEn: '',
          extractedSpinoffs: [],
          photoUrls,
          textCorpus: selfCorpus,
          promptBlock: '',
        };
      }
      const isLaunchpadEvidence = isMemeLaunchpadCandidate({ handle, displayName: prof.name, bio: prof.bio, website: prof.website, text: fullCorpus });
      if (!isLaunchpadEvidence && !WEB3_EVIDENCE_RE.test(selfCorpus) && !/\b(testnet|mainnet|airdrop|mint|claim|dapp|dex|defi|onchain|ordinal|ordinals|inscription|runes?|brc-?20|rare\s*sat|nft|free\s*mint|freemint)\b|测试网|主网|空投|铸造|申领|铭文|符文|稀有聪|免费\s*mint/i.test(fullCorpus)) {
        return {
          fetched: true,
          preGateAction: 'dropped',
          shouldAutoReject: true,
          rejectReasonZh: '泛科技或个人账号，无 Web3 参与机制',
          rejectReasonEn: '',
          extractedSpinoffs: [],
          photoUrls,
          textCorpus: selfCorpus,
          promptBlock: '',
        };
      }
    }

    if (intelDb && ownTweets.length > 0) {
      persistPrefetchedOwnTweetsZeroToken(intelDb, prof.handle || handle, ownTweets, nowIso);
    }

    const compactBlock = wrapUntrustedExternalData(
      JSON.stringify({
        fetched_at: nowIso,
        profile: { handle: prof.handle, name: prof.name, followers: prof.followers, following: prof.following, createdAt: prof.createdAt, website: prof.website, bio: (prof.bio || '').slice(0, 280) },
        recent_own_tweets: ownTweets.slice(0, 5).map((t) => ({ id: t.id, at: t.createdAt, text: t.text.slice(0, 260), urls: t.urls.slice(0, 3) })),
      }),
      { source: `prefetched_x:${handle}` },
    ).wrapped;

    return {
      fetched: true,
      preGateAction: 'pass',
      shouldAutoReject: false,
      rejectReasonZh: '',
      rejectReasonEn: '',
      extractedSpinoffs: [],
      photoUrls,
      textCorpus: selfCorpus,
      promptBlock: `已预取官方 X 主页与近推（禁止重复调用 fetch_user_profile / fetch_user_tweets）：\n${compactBlock}`,
    };
  } catch {
    return { ...PASS_EMPTY };
  }
}
