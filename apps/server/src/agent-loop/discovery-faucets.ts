/**
 * Wave 8+V2.1 Route 2 — Zero-Key Scout & Launchpad Tweet Scan (`discovery-faucets.ts`, `<= 260L`).
 * Records EVERY scout tweet into `raw_events` + `scout_mentions`, triggers Channel-B 0-Token revival
 * for `archived`/`wild` projects re-mentioned within 14d, detects shill bursts, and re-exports Routes 3 & 4.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { IGNORED_DOMAINS } from '@reson/core';
import { ScoutMentionsRepository, computePromoScore } from '@reson/db';
import {
  XFetcher, fetchProfileViaVxTwitter, detectLowSnrNoise, extractKeyPersonActionsFromTweet, isPublicLaunchpadDomain,
  type ExtractedKeyPersonAction,
} from '@reson/tools';
import { recordDiscoveryObservation } from '../domain/v3-audit-ledger.js';
import { checkCatcherNoiseGate, loadCatcherNoiseGateContext } from './catcher-noise-gate.js';
import { isGateActiveForDb } from '../scheduler/analyst-task-gate.js';
import { isFxNotFoundError, recordFxOutageOrHeal } from '../scheduler/fx-outage-alert.js';
import { reviveArchivedOnCommunitySignal } from '../scheduler/lifecycle-revive.js';
import { VITALITY_SILENCE_WINDOW_MS } from '../domain/project-vitality.js';
import { isStrongNewLaunchpadFastPass, LAUNCHPAD_FAST_LANE_PRIORITY, lookupScoutWatcherQuality } from './follow-delta-funnel.js';
import { ensurePod1SmartAccountSchema, recordSmartAccountScanOutcome } from './smart-money-lifecycle.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';
import {
  HIGH_SIGNAL_ACTION_TYPES,
  SCOUT_DISCOVERY_DEFAULTS,
  bumpQueuedAnalystTaskPriority,
  computeScoutDiscoveryPriority,
  evaluateScoutCandidate,
  extractDomain,
  flushRankedScoutCandidates,
  parseIsoOrFallback,
  resolveIntConfig,
  selectScoutAccountsForScan,
  type PendingScoutCandidate,
} from './discovery-faucets-helpers.js';

export { SCOUT_DISCOVERY_DEFAULTS };
export {
  autoSeedDiscoveredChainRosters,
  isDefiLlamaNewProtocolDiscoveryEnabled,
  normalizeChainSlug,
  runDefiLlamaNewProtocolsOnce,
  type DefiLlamaOptions,
  type DefiLlamaSummary,
} from './defillama-faucet.js';
export {
  runFounderBioWatchOnce,
  type FounderBioBrainLike,
  type FounderBioWatchOptions,
  type FounderBioWatchSummary,
} from './founder-bio-watch.js';

export interface ScoutScanOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxAccounts?: number;
  minGapMs?: number;
  enforceGateInTest?: boolean;
  maxLowPriorityPerTick?: number;
  maxEnqueuesPerTick?: number;
  maxEnqueuesPerHour?: number;
  backpressureHighWatermark?: number;
  backpressureCriticalWatermark?: number;
}

export interface ScoutScanSummary {
  scannedAccounts: string[];
  rawEventsRecorded: number;
  mentionsRecorded: number;
  revivedProjects: string[];
  shillBurstsDetected: string[];
  discovered: string[];
  tasksEnqueued: number;
  tasksPriorityBumped: number;
  tasksGatedSkipped: number;
  tasksCapSkipped: number;
  backpressureLevel: 'none' | 'high' | 'critical';
  preservedLaunchpadLinks: string[];
  rateLimited: boolean;
  errors: string[];
}

const RATE_LIMIT_RE = /429|rate_limit|rate limit|too many requests/i;
const GENERIC_SKIP = new Set([
  'eth', 'btc', 'sol', 'usdc', 'usdt', 'bnb', 'arb', 'op', 'here', 'everyone', 'all',
  'admin', 'support', 'help', 'official', 'crypto', 'web3', 'defi', 'nft', 'dao', 'ai', 'zk', 'gm', 'gn', 'me', 'dm',
]);
const CASHTAG_RE = /\$([A-Za-z][A-Za-z0-9]{1,9})\b/g;
const URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const PROJECT_CONTEXT_RE =
  /\b(testnet|mainnet|protocol|dex|defi|airdrop|mint|point[s]?|onchain|on-chain|dapp|l1|l2|zk|rollup|vault|perp[s]?|swap|tge|presale|whitelist|wl|staking|bridge|yield|rwa|payfi|solana|ethereum|evm|monad|base|berachain|hyperliquid|ordinal|ordinals|inscription|runes?|brc-?20|rare\s*sat|nft|free\s*mint|freemint)\b|测试网|主网|空投|打新|协议|积分|公售|白单|白名单|质押|链上|铭文|符文|铸造|稀有聪|免费\s*mint/i;

export async function runScoutAndLaunchpadTweetScanOnce(opts: ScoutScanOptions): Promise<ScoutScanSummary> {
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxAccounts = Math.max(1, Math.min(50, opts.maxAccounts ?? 20));
  const { intelDb } = opts;
  ensurePod1SmartAccountSchema(intelDb);

  const summary: ScoutScanSummary = {
    scannedAccounts: [], rawEventsRecorded: 0, mentionsRecorded: 0, revivedProjects: [],
    shillBurstsDetected: [], discovered: [], tasksEnqueued: 0, tasksPriorityBumped: 0,
    tasksGatedSkipped: 0, tasksCapSkipped: 0, backpressureLevel: 'none',
    preservedLaunchpadLinks: [], rateLimited: false, errors: [],
  };

  const envMap = opts.env ?? process.env;
  const maxLowPriorityPerTick = resolveIntConfig(opts.maxLowPriorityPerTick, envMap.SCOUT_DISCOVERY_MAX_LOW_PER_TICK, SCOUT_DISCOVERY_DEFAULTS.maxLowPriorityPerTick, 0, 20);
  const maxEnqueuesPerTick = resolveIntConfig(opts.maxEnqueuesPerTick, envMap.SCOUT_DISCOVERY_MAX_PER_TICK, SCOUT_DISCOVERY_DEFAULTS.maxEnqueuesPerTick, 1, 50);
  const maxEnqueuesPerHour = resolveIntConfig(opts.maxEnqueuesPerHour, envMap.SCOUT_DISCOVERY_MAX_PER_HOUR, SCOUT_DISCOVERY_DEFAULTS.maxEnqueuesPerHour, 1, 300);
  const backpressureHighWatermark = resolveIntConfig(opts.backpressureHighWatermark, envMap.SCOUT_QUEUE_BACKPRESSURE_HIGH, SCOUT_DISCOVERY_DEFAULTS.backpressureHighWatermark, 10, 50_000);
  const backpressureCriticalWatermark = resolveIntConfig(opts.backpressureCriticalWatermark, envMap.SCOUT_QUEUE_BACKPRESSURE_CRITICAL, SCOUT_DISCOVERY_DEFAULTS.backpressureCriticalWatermark, backpressureHighWatermark, 100_000);

  const accounts = selectScoutAccountsForScan(intelDb, maxAccounts, nowMs);
  if (accounts.length === 0) return summary;

  // Indexed point lookup cache per tick (avoids 2x 40K full-table scans of `projects` every 90s!)
  const poolTierStmt = intelDb.prepare(`SELECT COALESCE(pool_tier, '') AS pool_tier FROM projects WHERE LOWER(handle) = ? LIMIT 1`);
  const poolTierMemo = new Map<string, string | null>();
  const existing = new Set<string>();
  const getProjectPoolTier = (h: string): string | null => {
    const k = h.toLowerCase();
    if (poolTierMemo.has(k)) return poolTierMemo.get(k)!;
    const row = poolTierStmt.get(k) as { pool_tier?: string } | undefined;
    const tier = row ? String(row.pool_tier || '').toLowerCase() : null;
    poolTierMemo.set(k, tier);
    if (tier !== null && tier !== 'parked') existing.add(k);
    return tier;
  };
  const isExistingNonParked = (h: string): boolean => {
    const t = getProjectPoolTier(h);
    return t !== null && t !== 'parked';
  };
  const isArchivedOrWild = (h: string): boolean => {
    const t = getProjectPoolTier(h);
    return t === 'archived' || t === 'wild';
  };
  const rejected = new Set((intelDb.prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE status = 'rejected'`).all() as Array<{ h: string }>).map((r) => r.h));
  const noiseGate = loadCatcherNoiseGateContext(intelDb);
  const personalKolHandles = new Set<string>([
    ...(intelDb.prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE entity_type IN ('community_hunter','founder_builder','vc_fund')`).all() as Array<{ h: string }>).map((r) => r.h),
    ...(intelDb.prepare(`SELECT LOWER(person_handle) AS h FROM project_team_members`).all() as Array<{ h: string }>).map((r) => r.h),
  ]);

  const pendingByHandle = new Map<string, PendingScoutCandidate>();
  const mentionsRepo = new ScoutMentionsRepository(intelDb);
  const insertRaw = intelDb.prepare(
    `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, processed_status, received_at)
     VALUES ('scout_tweet', ?, ?, ?, 1, 'pending', ?)`,
  );
  const burstSeen = new Set<string>();
  const fetcher = new XFetcher({
    fxBase: opts.env?.FX_API_BASE || undefined,
    twitterApiIoKey: opts.env?.TWITTERAPI_IO_KEY || '',
    fetchFn: opts.fetchFn,
    nowFn: opts.nowFn,
    minGapMs: opts.minGapMs ?? (opts.fetchFn ? 0 : 350),
  });

  let fxAttempted = 0;
  let fxSucceeded = 0;
  let fxNotFoundCount = 0;
  let lastFxError = '';

  for (const scout of accounts) {
    try {
      const tweetLimit = scout.pinned_immune === 1 || String(scout.tier || '').toUpperCase() === 'S' ? 12 : 10;
      const res = await fetcher.fetchUserTweets(scout.handle, tweetLimit);
      fxAttempted += 1;
      if (!res.ok) {
        const isFx404 = isFxNotFoundError(res.error_code, res.error);
        if (isFx404) fxNotFoundCount += 1;
        lastFxError = `${res.error_code || ''}:${res.error || ''}`.slice(0, 160);
        if (RATE_LIMIT_RE.test(String(res.error || ''))) {
          summary.rateLimited = true;
          summary.errors.push(`${scout.handle}:${res.error}`);
          break;
        }
        let vxConfirmedNotFound = false;
        if (isFx404) {
          const vx = await fetchProfileViaVxTwitter(scout.handle, opts.fetchFn, 8_000);
          vxConfirmedNotFound = !vx.ok && vx.notFound;
        }
        recordSmartAccountScanOutcome(intelDb, scout.handle, false, isFx404 && !vxConfirmedNotFound ? 'vx_alive_fx_false_404' : String(res.error || ''), nowIso, 'last_tweet_scanned_at', { vxConfirmedNotFound: isFx404 ? vxConfirmedNotFound : undefined });
        summary.scannedAccounts.push(scout.handle);
        if (res.error) summary.errors.push(`${scout.handle}:${res.error}`);
        continue;
      }

      fxSucceeded += 1;
      recordSmartAccountScanOutcome(intelDb, scout.handle, true, '', nowIso, 'last_tweet_scanned_at');
      summary.scannedAccounts.push(scout.handle);
      if (!res.data?.tweets) continue;

      for (let twIdx = 0; twIdx < res.data.tweets.length; twIdx += 1) {
        const tw = res.data.tweets[twIdx]!;
        if (twIdx > 0 && twIdx % 3 === 0) await yieldToEventLoop();
        const text = String(tw.text || '').trim();
        if (!text) continue;
        const tweetId = String(tw.id || '').trim() || crypto.createHash('sha1').update(`${scout.handle}:${text.slice(0, 160)}`).digest('hex').slice(0, 16);
        const tweetUrl = tw.id ? `https://x.com/${scout.handle}/status/${tw.id}` : '';
        const postedAt = parseIsoOrFallback(tw.createdAt, nowIso);
        const urls = Array.from(new Set([...(tw.urls || []), ...(text.match(URL_RE) || [])]));

        const rawRes = insertRaw.run(scout.handle, `${scout.handle}:${tweetId}`, JSON.stringify({ scout: scout.handle, tier: scout.tier, tweet_id: tweetId, tweet_url: tweetUrl, text, urls, created_at: postedAt, posted_at: postedAt }), nowIso);
        if (Number(rawRes.changes || 0) > 0) summary.rawEventsRecorded += 1;

        let chosenUrl = '';
        const nonSocialDomains: string[] = [];
        const domSeen = new Set<string>();
        for (const u of urls) {
          const dom = extractDomain(u);
          if (!dom) continue;
          if (isPublicLaunchpadDomain(u)) {
            if (!chosenUrl) chosenUrl = u;
            summary.preservedLaunchpadLinks.push(u);
          }
          if (!IGNORED_DOMAINS.has(dom) && !domSeen.has(dom)) {
            domSeen.add(dom); nonSocialDomains.push(dom);
            if (!chosenUrl) chosenUrl = u;
          }
        }

        const actions = extractKeyPersonActionsFromTweet(tw, scout.handle).filter((act) => !act.drop && !GENERIC_SKIP.has(act.targetHandle));
        const actionByHandle = new Map<string, ExtractedKeyPersonAction>();
        for (const act of actions) {
          const prev = actionByHandle.get(act.targetHandle);
          if (!prev || act.actionWeight > prev.actionWeight) actionByHandle.set(act.targetHandle, act);
        }
        const keptActions = Array.from(actionByHandle.values());
        const cashtags = Array.from(new Set([...text.matchAll(CASHTAG_RE)].map((m) => String(m[1] || '').toUpperCase()).filter((c) => c && !GENERIC_SKIP.has(c.toLowerCase()))));
        const promoScore = computePromoScore(text, urls);
        const primaryDomain = nonSocialDomains[0] || '';
        const primaryCashtag = cashtags[0] || '';
        const burstTargets: Array<{ targetHandle?: string; mentionedDomain?: string }> = [];

        for (const act of keptActions) {
          const rec = mentionsRepo.recordMention({
            scoutHandle: scout.handle, scoutTier: scout.tier, targetHandle: act.targetHandle,
            mentionedDomain: primaryDomain, cashtag: primaryCashtag, tweetId, tweetUrl, tweetText: text,
            urls, promoScore, sourceType: 'scout_tweet', postedAt, capturedAt: nowIso,
            actionType: act.actionType, localContext: act.localContext, relevanceScore: act.relevanceScore,
            originTweetId: tweetId, isRepost: act.actionType === 'pure_retweet',
            hasReferralOrPromo: promoScore >= 35, eventOccurredAt: postedAt, ingestedAt: nowIso,
          });
          if (rec.inserted) summary.mentionsRecorded += 1;
          try { recordDiscoveryObservation(intelDb, { projectHandle: act.targetHandle, hunterHandle: scout.handle, observedAt: postedAt, nowMs }); } catch { /* minimal schema */ }
          burstTargets.push({ targetHandle: act.targetHandle, mentionedDomain: primaryDomain || undefined });
        }
        for (const dom of nonSocialDomains) {
          if (keptActions.length > 0 && dom === primaryDomain) continue;
          const rec = mentionsRepo.recordMention({
            scoutHandle: scout.handle, scoutTier: scout.tier, mentionedDomain: dom, cashtag: primaryCashtag,
            tweetId, tweetUrl, tweetText: text, urls, promoScore, sourceType: 'scout_tweet', postedAt, capturedAt: nowIso,
          });
          if (rec.inserted) summary.mentionsRecorded += 1;
          burstTargets.push({ mentionedDomain: dom });
        }
        if (keptActions.length === 0 && nonSocialDomains.length === 0 && primaryCashtag) {
          const rec = mentionsRepo.recordMention({
            scoutHandle: scout.handle, scoutTier: scout.tier, cashtag: primaryCashtag,
            tweetId, tweetUrl, tweetText: text, urls, promoScore, sourceType: 'scout_tweet', postedAt, capturedAt: nowIso,
          });
          if (rec.inserted) summary.mentionsRecorded += 1;
        }

        for (const bt of burstTargets) {
          const burst = mentionsRepo.detectAndRecordShillBurst({
            targetHandle: bt.targetHandle, mentionedDomain: bt.mentionedDomain, windowMinutes: 60, minAccounts: 3, nowIso,
          });
          if (burst.detected && !burstSeen.has(burst.clusterId)) {
            burstSeen.add(burst.clusterId);
            summary.shillBurstsDetected.push(burst.clusterId);
          }
        }
        try {
          intelDb.prepare(`UPDATE raw_events SET processed_status = 'processed' WHERE source_type = 'scout_tweet' AND external_id = ?`).run(`${scout.handle}:${tweetId}`);
        } catch { /* ignore */ }

        if (detectLowSnrNoise(text).isNoise) continue;
        const liveGate = isGateActiveForDb(intelDb, Boolean(opts.enforceGateInTest));
        const scanNowMs = Date.parse(nowIso);
        const postedMs = Date.parse(postedAt);

        // Channel B (0-Token): Recent (<14d) scout mention revives archived/wild project back to observation
        const isWithin14d = !Number.isFinite(postedMs) || scanNowMs - postedMs <= VITALITY_SILENCE_WINDOW_MS;
        if (isWithin14d) {
          for (const act of keptActions) {
            const candKey = act.targetHandle.toLowerCase();
            if (!isArchivedOrWild(candKey)) continue;
            const rev = reviveArchivedOnCommunitySignal(intelDb, act.targetHandle, {
              source: 'scout_mention', actorHandle: scout.handle, sourceUrl: tweetUrl, nowMs: scanNowMs,
            });
            if (rev.revived) {
              poolTierMemo.set(candKey, 'observation');
              existing.add(candKey);
              summary.revivedProjects.push(rev.handle);
            }
          }
        }

        if (liveGate && Number.isFinite(postedMs) && scanNowMs - postedMs > 7 * 86_400_000) continue;
        const hasProjectContext = Boolean(primaryCashtag || PROJECT_CONTEXT_RE.test(text) || (chosenUrl && isPublicLaunchpadDomain(chosenUrl)));
        const scoutPinned = scout.pinned_immune === 1;
        for (const act of keptActions) {
          const cand = act.targetHandle;
          if (rejected.has(cand) || personalKolHandles.has(cand)) continue;
          if (isExistingNonParked(cand)) {
            const lpFast = isStrongNewLaunchpadFastPass({ scoutQuality: lookupScoutWatcherQuality(intelDb, scout.handle), handle: cand, website: chosenUrl, text, intelDb, nowMs: scanNowMs });
            const basePrio = computeScoutDiscoveryPriority({ tier: scout.tier, pinnedImmune: scoutPinned, actionType: act.actionType });
            if (bumpQueuedAnalystTaskPriority(intelDb, cand, lpFast ? Math.max(basePrio, LAUNCHPAD_FAST_LANE_PRIORITY) : basePrio)) summary.tasksPriorityBumped += 1;
            continue;
          }
          if (checkCatcherNoiseGate(noiseGate, { handle: cand, text }).suppress) continue;
          const isHighSignalEndorse = HIGH_SIGNAL_ACTION_TYPES.has(act.actionType);
          const safeWebsiteUrl = keptActions.length === 1 ? chosenUrl : '';
          if (liveGate) {
            if (!hasProjectContext && !isHighSignalEndorse && !(scoutPinned && Boolean(safeWebsiteUrl))) continue;
          } else if (!hasProjectContext && !isHighSignalEndorse) {
            const distinctScouts = (intelDb.prepare(`SELECT COUNT(DISTINCT LOWER(scout_handle)) AS c FROM scout_mentions WHERE LOWER(target_handle) = LOWER(?)`).get(cand) as { c?: number } | undefined)?.c ?? 0;
            if (distinctScouts < 2) continue;
          }
          const evalRes = evaluateScoutCandidate(intelDb, {
            handle: cand, discoverer: scout.handle, tier: scout.tier, pinnedImmune: scoutPinned,
            websiteUrl: safeWebsiteUrl, tweetUrl, tweetText: text, promoScore, actionType: act.actionType,
            relevanceScore: act.relevanceScore, hasProjectContext, nowMs: scanNowMs,
            enforceGateInTest: opts.enforceGateInTest,
          });
          if (evalRes.candidate) {
            const key = cand.toLowerCase();
            const prev = pendingByHandle.get(key);
            if (!prev || evalRes.candidate.qualityScore > prev.qualityScore || (evalRes.candidate.qualityScore === prev.qualityScore && evalRes.candidate.priority > prev.priority)) {
              pendingByHandle.set(key, evalRes.candidate);
            }
          } else if (evalRes.bumped) {
            summary.tasksPriorityBumped += 1;
          } else if (evalRes.gated) {
            summary.tasksGatedSkipped += 1;
          }
        }
      }
    } catch (err) {
      summary.errors.push(`${scout.handle}:${err instanceof Error ? err.message : String(err)}`);
    }
    await yieldToEventLoop();
  }

  if (fxAttempted > 0) {
    try {
      recordFxOutageOrHeal(intelDb, {
        sourceJob: 'scout_launchpad_scan',
        attempted: fxAttempted,
        succeeded: fxSucceeded,
        fxNotFoundCount,
        sampleError: lastFxError,
        nowIso,
      });
    } catch { /* ignore minimal test schema */ }
  }

  flushRankedScoutCandidates(
    intelDb, pendingByHandle, existing,
    {
      nowMs, nowIso, enforceGateInTest: opts.enforceGateInTest,
      maxLowPriorityPerTick, maxEnqueuesPerTick, maxEnqueuesPerHour,
      backpressureHighWatermark, backpressureCriticalWatermark,
      hasExplicitBackpressure: opts.backpressureHighWatermark !== undefined || opts.backpressureCriticalWatermark !== undefined,
    },
    summary,
  );
  return summary;
}
