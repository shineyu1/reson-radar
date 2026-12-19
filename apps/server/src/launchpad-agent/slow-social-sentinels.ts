/**
 * Optional Phase-2 Slow Sentinels: X/Twitter & crt.sh Certificate Transparency.
 * Disabled by default in Reson Launchpad Agent 2.0 (`includeTwitter=false`, `includeCrtSh=false`)
 * and kept ready behind explicit flags for Phase-2 re-enablement.
 */

import type { DatabaseSync } from 'node:sqlite';
import { LAUNCHPAD_SIGNAL_KEYWORDS, PLATFORM_MANIFESTS, type LaunchpadPlatformId } from './manifests.js';
import { checkAndUpdateSnapshot, shaShort } from './case-store.js';
import {
  decodeTwitterSnowflakeMs,
  fetchBinanceWeb3TwitterEvents,
  fetchLatestTweetsFullText,
  fetchText,
} from './slow-helpers.js';
import type { CheckSnapFn } from './slow-website-sentinels.js';
import type { SentinelClue } from './slow-sentinels.js';

const MAX_TWEET_AGE_MS = 6 * 60 * 60_000;
const PLATFORM_MENTION_RE = /flap\.sh|flapdotsh|four\.meme|openfour|bake4|gang\.fun|gangdotfun|pregate|claim.?or.?burn|pool.?launch/i;
const ECOSYSTEM_STRICT_RE = /flap|four\.meme|openfour|gang\.fun|launchpad|meme.?mode|agentic|agent.?id|bab.?token|tcg|vault|presale|发射台|内盘|预售|打新/i;

function isFreshOriginalTweet(tweetId: string, createdAtMs: number, text: string, nowMs: number): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('@')) return false;
  const ts = createdAtMs || decodeTwitterSnowflakeMs(tweetId) || 0;
  if (!ts) return false;
  if (nowMs - ts > MAX_TWEET_AGE_MS || ts - nowMs > 10 * 60_000) return false;
  return true;
}

function inferPlatformFromMention(text: string): LaunchpadPlatformId {
  if (/flap\.sh|flapdotsh|pool.?launch/i.test(text)) return 'flap';
  if (/four\.meme|openfour|bake4/i.test(text)) return 'four';
  if (/gang\.fun|gangdotfun|pregate|claim.?or.?burn/i.test(text)) return 'gang';
  return 'bsc_other';
}

export async function runTwitterSentinelsGroup(opts: {
  appDb: DatabaseSync;
  nowMs: number;
  nowIso: string;
  clues: SentinelClue[];
  checkSnap: CheckSnapFn;
  onResult: (key: string, ok: boolean) => void;
  twitterBaselineOnly?: boolean;
  fetchFn?: typeof globalThis.fetch;
}): Promise<void> {
  const { appDb, nowMs, nowIso, clues, checkSnap, onResult, twitterBaselineOnly = false, fetchFn = globalThis.fetch } = opts;
  const emittedTweetIds = new Set<string>();
  const handlePlatform = new Map<string, LaunchpadPlatformId>([['four_meme_', 'four']]);
  for (const m of PLATFORM_MANIFESTS) {
    for (const h of m.twitter_handles) handlePlatform.set(h.toLowerCase(), m.id);
  }

  const bnEvents = await fetchBinanceWeb3TwitterEvents(120);
  if (bnEvents.length === 0) {
    onResult('bn_web3:twitter:crypto', false);
  } else {
    const bnKey = 'bn_web3:twitter:crypto';
    const prevRow = appDb.prepare(`SELECT summary_json FROM launchpad_snapshots WHERE snap_key = ? LIMIT 1`).get(bnKey) as { summary_json?: string } | undefined;
    let prevSeen: string[] = [];
    if (prevRow?.summary_json) {
      try { prevSeen = Array.isArray(JSON.parse(prevRow.summary_json).seenIds) ? JSON.parse(prevRow.summary_json).seenIds : []; } catch { prevSeen = []; }
    }
    const prevSet = new Set(prevSeen);
    const fetchedIds = bnEvents.map((e) => e.id);
    if (!prevRow) {
      checkSnap(bnKey, 'bsc_other', 'twitter', shaShort(fetchedIds.join(',')), { seenIds: fetchedIds.slice(0, 250) }, () => null);
    } else {
      const unseen = bnEvents.filter((e) => !prevSet.has(e.id));
      if (unseen.length > 0) {
        const mergedSeen = [...unseen.map((e) => e.id), ...prevSeen].slice(0, 250);
        checkAndUpdateSnapshot(appDb, {
          snapKey: bnKey,
          platform: 'bsc_other',
          sourceType: 'twitter',
          fingerprint: shaShort(mergedSeen.join(',')),
          summary: { seenIds: mergedSeen },
          nowIso,
        });
        for (const ev of unseen) {
          if (twitterBaselineOnly) continue;
          if (ev.eventType === 'retweet' || /^RT\s+@/i.test(ev.text.trim())) continue;
          if (!isFreshOriginalTweet(ev.id, ev.eventTimeMs, ev.text, nowMs)) continue;
          const knownPlat = handlePlatform.get(ev.handle);
          const matchedKnown = knownPlat
            ? (knownPlat === 'bsc_other' && ev.handle !== '_unisignal' ? ECOSYSTEM_STRICT_RE.test(ev.text) : LAUNCHPAD_SIGNAL_KEYWORDS.test(ev.text))
            : false;
          const matchedCol = !knownPlat && PLATFORM_MENTION_RE.test(ev.text) && LAUNCHPAD_SIGNAL_KEYWORDS.test(ev.text);
          if (!matchedKnown && !matchedCol) continue;
          const plat = knownPlat ?? inferPlatformFromMention(ev.text);
          emittedTweetIds.add(ev.id);
          clues.push({
            caseKey: `${plat}:tweet:${ev.handle}:${ev.id}`,
            platform: plat,
            source: 'twitter',
            title: `[币安Web3社媒] @${ev.handle} 发布新机制/发射台动态`,
            detail: `${ev.text}${ev.textZh ? `\n[中文译文] ${ev.textZh}` : ''}`.slice(0, 900),
            actionUrl: ev.url,
            meta: { handle: ev.handle, tweetText: ev.text },
          });
        }
      }
    }
    onResult(bnKey, true);
  }

  const tasks: Array<Promise<void>> = [];
  for (const m of PLATFORM_MANIFESTS) {
    for (const handle of m.twitter_handles) {
      tasks.push((async () => {
        const snapKey = `twitter_v2:${handle.toLowerCase()}`;
        const tweets = await fetchLatestTweetsFullText(handle, 6, fetchFn);
        if (tweets.length === 0) {
          onResult(snapKey, false);
          return;
        }
        const prevRow = appDb.prepare(`SELECT summary_json FROM launchpad_snapshots WHERE snap_key = ? LIMIT 1`).get(snapKey) as { summary_json?: string } | undefined;
        let prevSeen: string[] = [];
        if (prevRow?.summary_json) {
          try { prevSeen = Array.isArray(JSON.parse(prevRow.summary_json).seenIds) ? JSON.parse(prevRow.summary_json).seenIds : []; } catch { prevSeen = []; }
        }
        const prevSet = new Set(prevSeen);
        const fetchedIds = tweets.map((t) => t.id);

        if (!prevRow) {
          const top = tweets.find((t) => LAUNCHPAD_SIGNAL_KEYWORDS.test(t.text)) || tweets[0];
          checkSnap(snapKey, m.id, 'twitter', shaShort(fetchedIds.join(',')), { seenIds: fetchedIds.slice(0, 30) }, () => ({
            caseKey: `${m.id}:tweet:${handle.toLowerCase()}:${top.id}`,
            platform: m.id,
            source: 'twitter',
            title: `@${handle} 机制基线推文`,
            detail: top.text.slice(0, 900),
            actionUrl: top.url,
            meta: { handle, tweetText: top.text },
          }));
          onResult(snapKey, true);
          return;
        }

        const newTweets = tweets.filter((t) => !prevSet.has(t.id));
        if (newTweets.length > 0) {
          const mergedSeen = [...newTweets.map((t) => t.id), ...prevSeen].slice(0, 30);
          checkAndUpdateSnapshot(appDb, {
            snapKey,
            platform: m.id,
            sourceType: 'twitter',
            fingerprint: shaShort(mergedSeen.join(',')),
            summary: { seenIds: mergedSeen },
            nowIso,
          });
          for (const t of newTweets) {
            if (twitterBaselineOnly) continue;
            if (emittedTweetIds.has(t.id) || /^RT\s+@/i.test(t.text.trim())) continue;
            if (!isFreshOriginalTweet(t.id, t.createdAtMs, t.text, nowMs)) continue;
            const strictCheck = m.id === 'bsc_other' && handle.toLowerCase() !== '_unisignal';
            if (strictCheck ? !ECOSYSTEM_STRICT_RE.test(t.text) : !LAUNCHPAD_SIGNAL_KEYWORDS.test(t.text)) continue;
            emittedTweetIds.add(t.id);
            clues.push({
              caseKey: `${m.id}:tweet:${handle.toLowerCase()}:${t.id}`,
              platform: m.id,
              source: 'twitter',
              title: `@${handle} 发布新机制/产品动态`,
              detail: t.text.slice(0, 900),
              actionUrl: t.url,
              meta: { handle, tweetText: t.text },
            });
          }
        }
        onResult(snapKey, true);
      })());
    }
  }
  await Promise.allSettled(tasks);
}

export async function runCrtSentinelsGroup(opts: {
  checkSnap: CheckSnapFn;
  onResult: (key: string, ok: boolean) => void;
  fetchFn?: typeof globalThis.fetch;
}): Promise<void> {
  const { checkSnap, onResult, fetchFn = globalThis.fetch } = opts;
  const tasks: Array<Promise<void>> = [];
  for (const m of PLATFORM_MANIFESTS) {
    for (const dom of m.crt_domains) {
      tasks.push((async () => {
        const snapKey = `crt:${dom}`;
        const txt = await fetchText(`https://crt.sh/?q=%25.${encodeURIComponent(dom)}&output=json`, {}, 9000, fetchFn);
        if (!txt || !txt.startsWith('[')) {
          onResult(snapKey, false);
          return;
        }
        try {
          const rows = JSON.parse(txt) as Array<{ name_value?: string }>;
          const subs = [...new Set(rows.flatMap((r) => String(r.name_value || '').split('\n')).map((s) => s.trim().toLowerCase()).filter((s) => s && !s.startsWith('*')))].sort();
          if (subs.length === 0) {
            onResult(snapKey, false);
            return;
          }
          checkSnap(snapKey, m.id, 'crt_sh', shaShort(subs.join(',')), { subs }, (prev) => {
            const oldSet = new Set(Array.isArray(prev?.subs) ? (prev.subs as string[]) : []);
            const added = subs.filter((s) => !oldSet.has(s));
            if (prev !== null && added.length === 0) return null;
            return {
              caseKey: `${m.id}:crt:${added[0] || dom}`,
              platform: m.id,
              source: 'crt_sh',
              title: added.length > 0 ? `证书透明日志发现新子域名：${added.slice(0, 3).join(', ')}` : `${dom} 子域名基线（${subs.length} 个）`,
              detail: added.length > 0 ? `新增子域名：${added.join(', ')}` : `重点子域名样例：${subs.slice(0, 12).join(', ')}`,
              actionUrl: added[0] ? `https://${added[0]}` : m.official_url,
            };
          });
          onResult(snapKey, true);
        } catch {
          onResult(snapKey, false);
        }
      })());
    }
  }
  await Promise.allSettled(tasks);
}
