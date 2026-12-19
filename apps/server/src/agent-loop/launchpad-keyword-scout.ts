/**
 * Reson V2.1 — Controlled Low-Cost X Launchpad Keyword Scout (`launchpad-keyword-scout.ts`).
 * Pure API-key (`TWITTERAPI_IO_KEY`) active search via `twitterapi.io` `advanced_search`:
 *  - 0 X login / 0 cookie / 0 ban risk; graceful 0-error skip when API key missing or disabled
 *  - Default 15-minute cadence, 3 high-purity launchpad queries, strict cap (3 enqueues/tick, priority 74)
 *  - Reuses SSOT `isMemeLaunchpadCandidate` + 0-Token hard rules + Catcher noise gate + `raw_events` idempotency
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  HARD_INFRA_HANDLES,
  IGNORED_DOMAINS,
  isDotFunHandleOrWebsite,
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
} from '@reson/core';
import {
  normHandle,
  sanitizeProjectWebsiteUrl,
  searchTweetsByKeywordViaTwitterApiIo,
  type FetchFn,
  type KeywordSearchAuthorProfile,
  type XTweetRecord,
} from '@reson/tools';
import { checkCatcherNoiseGate, loadCatcherNoiseGateContext } from './catcher-noise-gate.js';
import { searchLaunchpadKeywordsPublic } from './launchpad-public-search.js';
import {
  evaluateFollowTargetHardRules,
  isPersonalWalletOrTraderUrl,
} from './follow-delta-funnel.js';

export const LAUNCHPAD_KEYWORD_SCOUT_INTERVAL_MS = 15 * 60 * 1000;
export const LAUNCHPAD_KEYWORD_SCOUT_DEFAULT_MAX_PER_TICK = 3;
export const LAUNCHPAD_KEYWORD_SCOUT_DEFAULT_PRIORITY = 74;

export const DEFAULT_LAUNCHPAD_KEYWORD_QUERIES: readonly string[] = Object.freeze([
  '("token launchpad" OR "meme launchpad" OR "bonding curve") ".fun" -is:retweet',
  '("launch your token" OR "fair launchpad" OR "memecoin launchpad") (".fun" OR "launchpad") -is:retweet',
  '("bonding curve" "graduates" OR "token launchpad" "live on") -is:retweet',
]);

const KNOWN_OLD_LAUNCHPAD_AND_CEX_HANDLES = new Set([
  'pumpdotfun', 'pumpfun', 'fourdotmemezh', 'four_meme_', 'sunpumpmeme', 'sunpump_meme',
  'letsbonk_fun', 'letsbonkfun', 'believeapp', 'virtuals_io', 'clanker_world', 'moonshot',
  'raydiumprotocol', 'raydium_io', 'jupiterexchange', 'pancakeswap', 'uniswap',
  'binance', 'okx', 'coinbase', 'bybit_official', 'solana', 'ethereum', 'base',
]);

const LAUNCHPAD_HANDLE_HINT_RE = /(?:dotfun|_fun|fun|pad|launch|meme|curve|pump)$/i;
const MENTION_RE = /(?:^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]{3,24})\b/g;

export interface LaunchpadKeywordScoutOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: FetchFn;
  nowFn?: () => number;
  queries?: readonly string[];
  maxEnqueuesPerTick?: number;
  maxTweetsPerQuery?: number;
  priority?: number;
  allowInTest?: boolean;
  usePublicSearch?: boolean;
}

export interface LaunchpadKeywordScoutSummary {
  skipped: boolean;
  skipReason: string;
  queriesSent: number;
  tweetsScanned: number;
  candidatesEvaluated: number;
  rawEventsInserted: number;
  tasksEnqueued: number;
  enqueuedHandles: string[];
  filteredOut: number;
  errors: string[];
}

export function isLaunchpadKeywordScoutEnabled(
  env: Record<string, string | undefined>,
  sensorsEnabled: boolean,
): boolean {
  if (!sensorsEnabled) return false;
  if (String(env.NODE_ENV || '').trim().toLowerCase() === 'test') return false;
  if (String(env.LAUNCHPAD_KEYWORD_SCOUT_ENABLED || '').trim() === '0') return false;
  return Boolean(String(env.TWITTERAPI_IO_KEY || '').trim()) || String(env.LAUNCHPAD_PUBLIC_SEARCH_ENABLED || '1').trim() !== '0';
}

function resolveQueries(
  explicit: readonly string[] | undefined,
  env: Record<string, string | undefined>,
): string[] {
  if (Array.isArray(explicit) && explicit.length > 0) {
    return explicit.map((q) => String(q || '').trim()).filter(Boolean);
  }
  const rawEnv = String(env.LAUNCHPAD_KEYWORD_SCOUT_QUERIES || '').trim();
  if (rawEnv) {
    const custom = rawEnv.split('||').map((s) => s.trim()).filter(Boolean);
    if (custom.length > 0) return custom;
  }
  return [...DEFAULT_LAUNCHPAD_KEYWORD_QUERIES];
}

function pickBestProjectUrl(urls: readonly string[]): string {
  for (const raw of urls) {
    const u = String(raw || '').trim();
    if (!u || isPersonalWalletOrTraderUrl(u)) continue;
    const clean = sanitizeProjectWebsiteUrl(u);
    if (!clean) continue;
    try {
      const host = new URL(clean).hostname.toLowerCase().replace(/^www\./, '');
      if (host && !IGNORED_DOMAINS.has(host)) return clean;
    } catch { /* ignore */ }
  }
  return '';
}

interface ExtractedCandidate {
  handle: string;
  displayName: string;
  bio: string;
  website: string;
  followers: number | null;
  hasProfileMetadata: boolean;
}

function extractLaunchpadCandidateFromTweet(
  tw: XTweetRecord,
  authorProf: KeywordSearchAuthorProfile | undefined,
): ExtractedCandidate | null {
  const tweetSite = pickBestProjectUrl(tw.urls || []);
  const authorHandle = normHandle(tw.author);
  const authorSite = String(authorProf?.website || '').trim() || tweetSite;
  const isBlockedHandle = (h: string) =>
    !h || KNOWN_OLD_LAUNCHPAD_AND_CEX_HANDLES.has(h) || HARD_INFRA_HANDLES.has(h) || isMajorInfraOrChainHandle(h);

  if (!isBlockedHandle(authorHandle)) {
    const authorIsSelfLaunchpad =
      isMemeLaunchpadCandidate({ handle: authorHandle, displayName: authorProf?.name, bio: authorProf?.bio, website: authorProf?.website }) ||
      (isDotFunHandleOrWebsite(authorHandle, authorProf?.website) &&
        isMemeLaunchpadCandidate({ handle: authorHandle, displayName: authorProf?.name, bio: authorProf?.bio, website: authorSite, text: tw.text }));
    if (authorIsSelfLaunchpad) {
      return {
        handle: authorHandle, displayName: authorProf?.name || authorHandle, bio: authorProf?.bio || '',
        website: authorSite, followers: authorProf ? authorProf.followers : null, hasProfileMetadata: Boolean(authorProf),
      };
    }
  }

  if (tw.quote?.author) {
    const qh = normHandle(tw.quote.author);
    if (!isBlockedHandle(qh) && isMemeLaunchpadCandidate({
      handle: qh, displayName: tw.quote.authorName, bio: tw.quote.authorBio,
      website: tw.quote.authorWebsite || tweetSite, text: tw.quote.text,
    })) {
      return {
        handle: qh, displayName: tw.quote.authorName || qh, bio: tw.quote.authorBio || '',
        website: tw.quote.authorWebsite || tweetSite, followers: null,
        hasProfileMetadata: Boolean(tw.quote.authorBio || tw.quote.authorWebsite),
      };
    }
  }

  const mentions: string[] = [];
  const seen = new Set<string>();
  for (const m of String(tw.text || '').matchAll(MENTION_RE)) {
    const h = normHandle(m[1] || '');
    if (isBlockedHandle(h) || h === authorHandle || seen.has(h)) continue;
    seen.add(h);
    mentions.push(h);
  }
  if (mentions.length === 0 || mentions.length > 3) return null;

  const preferred =
    mentions.find((h) => isDotFunHandleOrWebsite(h, tweetSite)) ??
    mentions.find((h) => LAUNCHPAD_HANDLE_HINT_RE.test(h));
  if (!preferred || !isMemeLaunchpadCandidate({ handle: preferred, website: tweetSite, text: tw.text })) return null;
  return { handle: preferred, displayName: preferred, bio: '', website: tweetSite, followers: null, hasProfileMetadata: false };
}

export async function runLaunchpadKeywordScoutOnce(
  opts: LaunchpadKeywordScoutOptions,
): Promise<LaunchpadKeywordScoutSummary> {
  const env = opts.env ?? process.env;
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const apiKey = String(env.TWITTERAPI_IO_KEY || '').trim();

  const summary: LaunchpadKeywordScoutSummary = {
    skipped: false,
    skipReason: '',
    queriesSent: 0,
    tweetsScanned: 0,
    candidatesEvaluated: 0,
    rawEventsInserted: 0,
    tasksEnqueued: 0,
    enqueuedHandles: [],
    filteredOut: 0,
    errors: [],
  };

  if (String(env.LAUNCHPAD_KEYWORD_SCOUT_ENABLED || '').trim() === '0') {
    summary.skipped = true;
    summary.skipReason = 'disabled_by_env';
    return summary;
  }
  const usePublicSearch = opts.usePublicSearch === true || (!apiKey && String(env.LAUNCHPAD_PUBLIC_SEARCH_ENABLED || '1').trim() !== '0');
  if (!apiKey && !usePublicSearch) {
    summary.skipped = true;
    summary.skipReason = 'missing_twitterapi_io_key';
    return summary;
  }
  if (!opts.allowInTest && !opts.fetchFn && String(env.NODE_ENV || '').trim().toLowerCase() === 'test') {
    summary.skipped = true;
    summary.skipReason = 'skipped_in_test_env';
    return summary;
  }

  const rawCap = opts.maxEnqueuesPerTick ?? Number(env.LAUNCHPAD_KEYWORD_SCOUT_MAX_PER_TICK || LAUNCHPAD_KEYWORD_SCOUT_DEFAULT_MAX_PER_TICK);
  const maxEnqueues = Math.max(1, Math.min(10, Number.isFinite(rawCap) ? Math.floor(rawCap) : LAUNCHPAD_KEYWORD_SCOUT_DEFAULT_MAX_PER_TICK));
  const priority = Math.max(60, Math.min(82, Math.floor(opts.priority ?? LAUNCHPAD_KEYWORD_SCOUT_DEFAULT_PRIORITY)));
  const queries = resolveQueries(opts.queries, env);
  const noiseGate = loadCatcherNoiseGateContext(opts.intelDb);

  const existingActive = new Set(
    (opts.intelDb
      .prepare(`SELECT LOWER(handle) AS h FROM projects WHERE COALESCE(pool_tier, '') IN ('featured', 'tracked', 'observation')`)
      .all() as Array<{ h?: string }>)
      .map((r) => String(r.h || '').toLowerCase())
      .filter(Boolean),
  );
  const insertRawStmt = opts.intelDb.prepare(
    `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, processed_status, received_at)
     VALUES ('launchpad_keyword_scout', ?, ?, ?, 1, 'pending', ?)`,
  );
  const insertProjStmt = opts.intelDb.prepare(
    `INSERT OR IGNORE INTO projects (
      handle, display_name, pool_tier, grade, opportunity_kind, sector_narrative,
      one_liner_zh, one_liner_en, website_url, best_tweet_url, signal_score,
      first_seen_followers, current_followers, first_discoverer, first_seen_at, version, created_at, updated_at
    ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', 'meme_launchpad', ?, ?, ?, ?, 62, ?, ?, 'launchpad_keyword_scout', ?, 1, ?, ?)`,
  );
  const insertTaskStmt = opts.intelDb.prepare(
    `INSERT INTO agent_tasks (
      id, task_type, assigned_role, target_handle, chain_slug, priority, status,
      max_steps, timeout_ms, payload_json, created_by, created_at
    ) VALUES (?, 'launchpad_keyword_scout', 'analyst', ?, '', ?, 'queued', ?, ?, ?, 'launchpad_keyword_scout', ?)`,
  );

  const handledThisTick = new Set<string>();

  for (const query of queries) {
    if (summary.tasksEnqueued >= maxEnqueues) break;
    summary.queriesSent += 1;
    let tweets: XTweetRecord[] = [];
    const authorProfiles = new Map<string, KeywordSearchAuthorProfile>();
    if (apiKey && !opts.usePublicSearch) {
      const res = await searchTweetsByKeywordViaTwitterApiIo(query, {
        twitterApiIoKey: apiKey, queryType: 'Latest', maxTweets: opts.maxTweetsPerQuery ?? 15, fetchFn: opts.fetchFn,
      });
      if (!res.ok) { if (res.error) summary.errors.push(res.error); continue; }
      tweets = res.tweets;
      for (const [k, v] of res.authorProfiles.entries()) authorProfiles.set(k, v);
    } else {
      const pubRes = await searchLaunchpadKeywordsPublic(query, { fetchFn: opts.fetchFn, limit: opts.maxTweetsPerQuery ?? 15 });
      if (!pubRes.ok) { summary.errors.push('public_search_unavailable'); continue; }
      tweets = pubRes.tweets;
    }
    summary.tweetsScanned += tweets.length;

    for (const tw of tweets) {
      if (summary.tasksEnqueued >= maxEnqueues) break;
      const authorProf = authorProfiles.get(tw.author);
      const cand = extractLaunchpadCandidateFromTweet(tw, authorProf);
      if (!cand) {
        summary.filteredOut += 1;
        continue;
      }
      if (handledThisTick.has(cand.handle) || existingActive.has(cand.handle)) {
        summary.filteredOut += 1;
        continue;
      }
      summary.candidatesEvaluated += 1;

      if (
        !isMemeLaunchpadCandidate({
          handle: cand.handle,
          displayName: cand.displayName,
          bio: cand.bio,
          website: cand.website,
          text: tw.text,
        })
      ) {
        summary.filteredOut += 1;
        continue;
      }

      if (checkCatcherNoiseGate(noiseGate, { handle: cand.handle, text: `${cand.bio} ${tw.text}`, followers: cand.followers }).suppress) {
        summary.filteredOut += 1;
        continue;
      }

      const hard = evaluateFollowTargetHardRules(opts.intelDb, {
        handle: cand.handle,
        displayName: cand.displayName,
        bio: cand.bio,
        website: cand.website,
        followers: cand.followers,
        hasProfileMetadata: cand.hasProfileMetadata,
        nowMs,
        checkProjectCooldown: true,
        checkQueueDedup: true,
      });
      if (!hard.allow) {
        summary.filteredOut += 1;
        continue;
      }

      handledThisTick.add(cand.handle);
      const cleanWebsite = sanitizeProjectWebsiteUrl(cand.website);
      const externalId = `lpkw:${cand.handle}:${tw.id}`;
      const rawPayload = { query, tweet_id: tw.id, tweet_url: tw.url, author: tw.author, text: tw.text.slice(0, 320), bio: cand.bio.slice(0, 220), website: cleanWebsite, followers: cand.followers };
      const rawIns = insertRawStmt.run(cand.handle, externalId, JSON.stringify(rawPayload), nowIso);
      if (Number(rawIns.changes || 0) === 0) { summary.filteredOut += 1; continue; }
      summary.rawEventsInserted += 1;

      insertProjStmt.run(
        cand.handle, cand.displayName || cand.handle,
        `@${cand.handle} 经 X 发射台关键词主动雷达捕获（疑似新 Meme 发射台），待深度核验。`,
        `@${cand.handle} captured by X Launchpad Keyword Scout as an early meme launchpad candidate; pending verification.`,
        cleanWebsite, tw.url || '', cand.followers ?? 0, cand.followers ?? 0, nowIso, nowIso, nowIso,
      );
      existingActive.add(cand.handle);

      const taskId = `task_lpkw_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      insertTaskStmt.run(
        taskId, cand.handle, priority, Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps), AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
        JSON.stringify({ source_type: 'launchpad_keyword_scout', launchpad_keyword_match: true, query, tweet_id: tw.id, tweet_url: tw.url, text: tw.text.slice(0, 320), bio: cand.bio.slice(0, 240), website: cleanWebsite, followers: cand.followers }),
        nowIso,
      );
      summary.tasksEnqueued += 1;
      summary.enqueuedHandles.push(cand.handle);
      try {
        opts.intelDb.prepare(`UPDATE raw_events SET processed_status = 'processed' WHERE source_type = 'launchpad_keyword_scout' AND external_id = ?`).run(externalId);
      } catch { /* ignore */ }
    }
  }

  return summary;
}
