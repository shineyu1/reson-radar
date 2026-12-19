/**
 * Live Resonance Stream Engine (`/api/v1/resonance/feed`, `<= 320` lines).
 * Combines `endorsement_edges` (new smart follows) + `scout_mentions` (tweet discussions):
 *  - Quality-weighted cumulative score >= 50 + >= 2 distinct smart accounts in rolling window
 *  - 0ms deterministic Web3 Project-Sign Gate (faster than slow AI curation, blocks personal accounts)
 *  - Strictly sorted by `latest_event_at DESC` (timely live feed, zero internal win-rate/category clutter)
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle, sanitizeUserFacingText } from '@reson/core';
import { isPureNonCryptoNgoEntity } from '@reson/tools';
import { cleanInspectorSignalSummary } from './copy-hygiene.js';
import { evaluateProjectPaywall } from './paywall.js';
import { normalizeCanonicalChain } from './project-detail-helpers.js';
import { withDbReadCache } from './read-cache.js';
import { cleanBriefWho, hasBrandMatchedDomain, loadLaunchpadModeResonanceItems } from './live-resonance-launchpads.js';
import { isDirtyResonanceOrSignalHandle } from '../scheduler/v21-queue-purge.js';

export type ResonanceWindow = '24h' | '3d' | '7d';
export type ResonanceFilterMode = 'all' | 'follows' | 'discussed' | 'launchpad_mode';
export type ResonanceSignalKind = 'dual' | 'discussion' | 'follow' | 'launchpad_mode';
export type ResonanceItemType = 'smart_money' | 'launchpad_mode';

export interface LiveResonanceActorDto {
  handle: string | null; display_name: string; avatar_url: string;
  brief_who: string; action: 'follow' | 'mention' | 'both'; acted_at: string; locked: boolean;
}

export interface LiveResonanceMentionDto {
  scout_handle: string | null; scout_name: string; scout_avatar: string;
  scout_who: string; snippet: string; tweet_url: string | null; posted_at: string; locked: boolean;
}

export interface LiveResonanceFeedItem {
  type: ResonanceItemType;
  handle: string | null; display_name: string; avatar_url: string;
  chain_slug: string; chain_name: string; grade: string; is_early_discovery: boolean;
  followers_count: number; followers_24h_pct: number; one_liner_zh: string; website_url: string;
  resonance_kind: ResonanceSignalKind; latest_event_at: string;
  latest_follow_at: string; latest_mention_at: string;
  window_follow_count: number; window_mention_count: number; total_smart_count: number;
  actors: LiveResonanceActorDto[]; mentions: LiveResonanceMentionDto[]; locked: boolean;
  launchpad_id?: string; launchpad_name?: string; chain?: string; mode_name?: string;
  event_stage?: 'live' | 'teaser'; summary_zh?: string; source_url?: string;
  source_channel?: string; signal_pool_id?: string; published_at?: string; occurred_at?: string;
}

export interface LiveResonanceFeedResponse {
  items: LiveResonanceFeedItem[]; total: number; window: ResonanceWindow;
  counts: { all: number; follows: number; discussed: number; early: number; launchpad_mode: number };
  chains: Array<{ slug: string; name: string; count: number }>;
}

const PERSONAL_NOISE_RE =
  /个人账号|非加密项目|非独立项目方|媒体\/播客型|内容型个人账号|分析师个人账号|\b(personal account|podcast host|angel investor &|opinion[s]? my own)\b/i;
const PLACEHOLDER_ONELINER_RE =
  /(?:待(?:进一步|深度|共振)?(?:核验|研判)|等待跨圈共振唤醒|潜伏种子库|自动重定向发现|pending\s+(?:analyst|resonance|verification))/i;
const HUMAN_FULLNAME_RE = /^[A-Z][a-z]{2,14}\s+[A-Z][a-z]{2,16}[^A-Za-z0-9]*$/;
const WEB3_HANDLE_CUE_RE = /(?:xyz|fi|defi|dex|perp|perps|swap|labs|protocol|chain|network|fun|pad|markets|trade|vault|dao|zk|pay|cash|ai|app|io)$/i;
const WEB3_PRODUCT_SIGN_RE =
  /\b(protocol|network|chain|dex|perp|perps|swap|lending|yield|vault|bridge|zk|rollup|l1|l2|testnet|mainnet|labs|finance|markets|trade|launchpad|wallet|payfi|rwa|onchain)\b|协议|测试网|主网|公链|交易|合约|借贷|稳定币|金库|跨链|发射台|预测|链游|抽卡|算力/i;
const TWEET_PLAY_SIGN_RE =
  /\b(testnet|mainnet|airdrop|points|mint|claim|waitlist|faucet|whitelist|stake|deposit|beta|early\s+access)\b|测试网|积分|领水|白单|白名单|空投|申领|0撸|零撸|打新|交互|内测|公测|卡包|质押|预存款/i;
const GIVEAWAY_SPAM_RE = /\b(follow\s*[+&]\s*rt|like\s*[+&]\s*rt|tag\s+\d+\s+friends|giveaway\s+winner)\b|关注并转发|点赞转发抽/i;

const cleanH = (raw: unknown) => String(raw || '').trim().replace(/^@+/, '').toLowerCase();
const safeJson = <T>(raw: unknown, fb: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fb; } };
const cleanTweetSnippet = (raw: string) => String(raw || '').replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 115);

interface ScoutInfo {
  handle: string; display_name: string; avatar_url: string; brief_who: string;
  followPts: number; mentionPts: number; isPublic: boolean; isPersonalScout: boolean;
}

export function buildLiveResonanceFeed(
  intelDb: DatabaseSync,
  opts: { window?: string; filter?: string; type?: string; earlyOnly?: boolean; chain?: string; isPro: boolean; nowMs?: number },
): LiveResonanceFeedResponse {
  const win: ResonanceWindow = opts.window === '24h' ? '24h' : opts.window === '7d' ? '7d' : '3d';
  const rawType = String(opts.type || '').trim().toLowerCase();
  const filterMode: ResonanceFilterMode =
    rawType === 'launchpad_mode' || opts.filter === 'launchpad_mode'
      ? 'launchpad_mode'
      : opts.filter === 'follows'
        ? 'follows'
        : opts.filter === 'discussed'
          ? 'discussed'
          : 'all';
  const earlyOnly = filterMode !== 'launchpad_mode' && Boolean(opts.earlyOnly || opts.filter === 'early');
  const chainFilter = String(opts.chain || 'all').trim().toLowerCase();
  const nowMs = opts.nowMs ?? Date.now();
  const base = withDbReadCache(intelDb, `resonance:v5:${win}:${opts.isPro ? 1 : 0}`, 90_000, nowMs, () =>
    computeWindowResonanceItems(intelDb, win, opts.isPro, nowMs),
  );

  const matchMode = (it: LiveResonanceFeedItem, m: ResonanceFilterMode) =>
    m === 'launchpad_mode'
      ? it.type === 'launchpad_mode'
      : m === 'follows'
        ? it.type !== 'launchpad_mode' && it.window_follow_count >= 2
        : m === 'discussed'
          ? it.type !== 'launchpad_mode' && it.window_mention_count > 0
          : rawType === 'smart_money'
            ? it.type !== 'launchpad_mode'
            : true;
  const isEarly = (it: LiveResonanceFeedItem) => it.type !== 'launchpad_mode' && it.followers_count > 0 && it.followers_count < 3000;
  const matchChain = (it: LiveResonanceFeedItem) => !chainFilter || chainFilter === 'all' || it.chain_slug === chainFilter;

  const counts = {
    all: base.filter((it) => matchChain(it) && (!earlyOnly || isEarly(it))).length,
    follows: base.filter((it) => matchChain(it) && (!earlyOnly || isEarly(it)) && it.type !== 'launchpad_mode' && it.window_follow_count >= 2).length,
    discussed: base.filter((it) => matchChain(it) && (!earlyOnly || isEarly(it)) && it.type !== 'launchpad_mode' && it.window_mention_count > 0).length,
    early: base.filter((it) => matchChain(it) && matchMode(it, filterMode) && isEarly(it)).length,
    launchpad_mode: base.filter((it) => matchChain(it) && it.type === 'launchpad_mode').length,
  };

  const chainCounts = new Map<string, { name: string; count: number }>();
  for (const it of base) {
    if (!matchMode(it, filterMode) || (earlyOnly && !isEarly(it)) || !it.chain_slug) continue;
    const prev = chainCounts.get(it.chain_slug);
    if (prev) prev.count += 1;
    else chainCounts.set(it.chain_slug, { name: it.chain_name, count: 1 });
  }

  const filtered = base
    .filter((it) => matchMode(it, filterMode) && (!earlyOnly || isEarly(it)) && matchChain(it))
    .sort((a, b) =>
      filterMode === 'follows'
        ? b.latest_follow_at.localeCompare(a.latest_follow_at)
        : filterMode === 'discussed'
          ? b.latest_mention_at.localeCompare(a.latest_mention_at)
          : b.latest_event_at.localeCompare(a.latest_event_at),
    );
  const chains = Array.from(chainCounts.entries()).map(([slug, v]) => ({ slug, name: v.name, count: v.count })).sort((a, b) => b.count - a.count);
  return { items: filtered.slice(0, 60), total: filtered.length, counts, chains, window: win };
}

function computeWindowResonanceItems(
  intelDb: DatabaseSync,
  win: ResonanceWindow,
  isPro: boolean,
  nowMs: number,
): LiveResonanceFeedItem[] {
  const hours = win === '24h' ? 24 : win === '7d' ? 168 : 72;
  const sinceIso = new Date(nowMs - hours * 3_600_000).toISOString();

  const l3Private = new Set<string>();
  const publicHandles = new Set<string>();
  try {
    for (const r of intelDb.prepare(`SELECT l1_official_handles_json, l2_protocol_handles_json, l3_hunter_handles_json FROM chain_rosters`).all() as Array<Record<string, unknown>>) {
      for (const h of safeJson<string[]>(r.l3_hunter_handles_json, [])) if (cleanH(h)) l3Private.add(cleanH(h));
      for (const h of safeJson<string[]>(r.l1_official_handles_json, [])) if (cleanH(h)) publicHandles.add(cleanH(h));
      for (const h of safeJson<string[]>(r.l2_protocol_handles_json, [])) if (cleanH(h)) publicHandles.add(cleanH(h));
    }
  } catch { /* optional table */ }

  const scouts = new Map<string, ScoutInfo>();
  try {
    const saCols = new Set((intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
    const purityWhere = saCols.has('web3_purity') ? 'AND COALESCE(web3_purity, 1) != 0' : '';
    for (const r of intelDb.prepare(`
      SELECT LOWER(handle) AS h, display_name, avatar_url, tier, role, role_axis, entity_type,
             following_count, scout_power_score, scout_style, hygiene_tier, org_or_title, background_note, bio
      FROM smart_accounts WHERE status IN ('active', 'probation') ${purityWhere}
    `).all() as Array<Record<string, unknown>>) {
      const h = cleanH(r.h);
      if (!h || isDisabledSmartAccountHandle(h)) continue;
      const following = Number(r.following_count || 0);
      const power = Number(r.scout_power_score || 0);
      const etype = String(r.entity_type || '').toLowerCase();
      const axis = String(r.role_axis || '').toLowerCase();
      const tier = String(r.tier || 'B').toUpperCase();
      const isSpray = following >= 2500 || String(r.hygiene_tier || '') === 'noisy' || /机关枪/.test(String(r.scout_style || ''));
      const isCore = !isSpray && (
        etype === 'vc_fund' || etype === 'chain_official' || etype === 'founder_builder' ||
        axis === 'vc_angel' || axis === 'eco_official' || tier === 'S' || (following > 0 && following <= 900 && power >= 55)
      );
      const isPublic = !l3Private.has(h) && (publicHandles.has(h) || String(r.role || '') === 'official');
      const isPersonalScout = String(r.role || '') === 'scout' || etype === 'community_hunter' || etype === 'vc_fund';
      scouts.set(h, {
        handle: h,
        display_name: String(r.display_name || `@${h}`).replace(/战区/g, '生态'),
        avatar_url: String(r.avatar_url || ''),
        brief_who: cleanBriefWho(r.org_or_title, r.background_note, r.bio),
        followPts: isSpray ? 8 : isCore ? 35 : 25,
        mentionPts: isSpray ? 18 : isCore ? 45 : 30,
        isPublic,
        isPersonalScout,
      });
    }
  } catch { return []; }

  interface TargetBucket {
    follows: Map<string, string>;
    mentions: Map<string, { text: string; url: string; at: string }>;
    mentionedDomains: Set<string>;
    latestAt: string;
    latestFollowAt: string;
    latestMentionAt: string;
  }
  const buckets = new Map<string, TargetBucket>();
  const ensureBucket = (th: string): TargetBucket => {
    let b = buckets.get(th);
    if (!b) { b = { follows: new Map(), mentions: new Map(), mentionedDomains: new Set(), latestAt: '', latestFollowAt: '', latestMentionAt: '' }; buckets.set(th, b); }
    return b;
  };

  try {
    for (const e of intelDb.prepare(`
      SELECT LOWER(e.entity_handle) AS sh, LOWER(e.target_handle) AS th, e.first_seen_at AS at
      FROM endorsement_edges e
      JOIN projects p ON LOWER(p.handle) = LOWER(e.target_handle)
      WHERE e.first_seen_at >= ?
        AND COALESCE(p.pool_tier, '') NOT IN ('dropped', 'archived')
        AND COALESCE(p.grade, '') != 'REJECT'
        AND COALESCE(p.current_followers, 0) <= 100000
      ORDER BY e.first_seen_at DESC
      LIMIT 12000
    `).all(sinceIso) as Array<{ sh?: string; th?: string; at?: string }>) {
      const sh = cleanH(e.sh), th = cleanH(e.th), at = String(e.at || '');
      if (!sh || !th || sh === th || !scouts.has(sh) || scouts.get(th)?.isPersonalScout) continue;
      const b = ensureBucket(th);
      if (!b.follows.has(sh) || at > b.follows.get(sh)!) b.follows.set(sh, at);
      if (at > b.latestFollowAt) b.latestFollowAt = at;
      if (at > b.latestAt) b.latestAt = at;
    }
  } catch { /* ignore */ }

  try {
    for (const m of intelDb.prepare(`
      SELECT LOWER(scout_handle) AS sh, LOWER(target_handle) AS th, mentioned_domain, tweet_text, tweet_url,
             COALESCE(posted_at, captured_at) AS at, action_type, promo_score
      FROM scout_mentions WHERE COALESCE(posted_at, captured_at) >= ? AND COALESCE(TRIM(target_handle), '') != ''
      ORDER BY COALESCE(posted_at, captured_at) DESC LIMIT 5000
    `).all(sinceIso) as Array<Record<string, unknown>>) {
      const sh = cleanH(m.sh), th = cleanH(m.th), at = String(m.at || '');
      const text = String(m.tweet_text || '');
      if (!sh || !th || sh === th || !scouts.has(sh) || scouts.get(th)?.isPersonalScout) continue;
      if (String(m.action_type || '') === 'retweet' && Number(m.promo_score || 0) >= 0.6) continue;
      if (GIVEAWAY_SPAM_RE.test(text)) continue;
      const b = ensureBucket(th);
      if (m.mentioned_domain) b.mentionedDomains.add(String(m.mentioned_domain));
      const prev = b.mentions.get(sh);
      if (!prev || at > prev.at) b.mentions.set(sh, { text, url: String(m.tweet_url || ''), at });
      if (at > b.latestMentionAt) b.latestMentionAt = at;
      if (at > b.latestAt) b.latestAt = at;
    }
  } catch { /* ignore */ }

  const candidateHandles = Array.from(buckets.entries())
    .filter(([, b]) => {
      const distinct = new Set([...b.follows.keys(), ...b.mentions.keys()]);
      if (distinct.size < 2) return false;
      let pts = 0;
      for (const sh of b.follows.keys()) pts += scouts.get(sh)?.followPts ?? 15;
      for (const sh of b.mentions.keys()) pts += scouts.get(sh)?.mentionPts ?? 25;
      if (b.follows.size > 0 && b.mentions.size > 0) pts += 20;
      return pts >= 50;
    })
    .map(([th]) => th);

  const launchpadItems = loadLaunchpadModeResonanceItems(intelDb, sinceIso);
  if (candidateHandles.length === 0) return launchpadItems;

  const projMap = new Map<string, Record<string, unknown>>();
  const totalSmartMap = new Map<string, number>();
  const chunkSize = 150;
  for (let i = 0; i < candidateHandles.length; i += chunkSize) {
    const slice = candidateHandles.slice(i, i + chunkSize);
    const ph = slice.map(() => '?').join(',');
    for (const p of intelDb.prepare(`SELECT * FROM projects WHERE LOWER(handle) IN (${ph})`).all(...slice) as Array<Record<string, unknown>>) {
      projMap.set(cleanH(p.handle), p);
    }
    for (const c of intelDb.prepare(`SELECT LOWER(target_handle) AS th, COUNT(DISTINCT LOWER(entity_handle)) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph}) GROUP BY LOWER(target_handle)`).all(...slice) as Array<{ th: string; cnt: number }>) {
      totalSmartMap.set(cleanH(c.th), Number(c.cnt || 0));
    }
  }

  const out: LiveResonanceFeedItem[] = [];
  for (const th of candidateHandles) {
    const b = buckets.get(th)!;
    const p = projMap.get(th);
    if (!p) continue;
    const poolTier = String(p.pool_tier || '').toLowerCase();
    const grade = String(p.grade || '').toUpperCase();
    // V2.1 strict one-way funnel gate: block dropped/archived/wild/REJECT/unscreened PENDING & dirty non-crypto handles
    if (poolTier === 'dropped' || poolTier === 'archived' || poolTier === 'wild' || grade === 'REJECT' || grade === 'PENDING' || !['S', 'A', 'B'].includes(grade)) continue;
    if (isPureNonCryptoNgoEntity({ handle: th, displayName: String(p.display_name || ''), oneLinerZh: String(p.one_liner_zh || ''), oneLinerEn: String(p.one_liner_en || ''), websiteUrl: String(p.website_url || ''), chainSlug: String(p.chain_slug || ''), chainLabel: String(p.chain_label || '') }).isPureNgo) continue;
    if (isDirtyResonanceOrSignalHandle(th, `${p.display_name || ''} ${p.one_liner_zh || ''} ${p.website_url || ''}`)) continue;

    const followers = Math.max(0, Number(p.current_followers ?? p.first_seen_followers ?? 0) || 0);
    if (followers > 100_000) continue;

    const rawOneLiner = String(p.one_liner_zh || p.one_liner_en || '').trim();
    if (PERSONAL_NOISE_RE.test(rawOneLiner)) continue;
    const realOneLiner = PLACEHOLDER_ONELINER_RE.test(rawOneLiner) ? '' : rawOneLiner;
    const dispName = String(p.display_name || th).trim();

    const isCurated = (poolTier === 'featured' || poolTier === 'tracked') && ['S', 'A', 'B'].includes(grade);
    if (!isCurated) {
      if (HUMAN_FULLNAME_RE.test(dispName) && !WEB3_HANDLE_CUE_RE.test(th)) continue;
      const hasMatchedSite = hasBrandMatchedDomain(th, String(p.website_url || '')) || Array.from(b.mentionedDomains).some((d) => hasBrandMatchedDomain(th, d));
      const hasRealBioSign = Boolean(realOneLiner && WEB3_PRODUCT_SIGN_RE.test(`${dispName} ${realOneLiner} ${p.sector_narrative || ''}`));
      const hasTweetPlaySign = Array.from(b.mentions.values()).some((m) => TWEET_PLAY_SIGN_RE.test(m.text));
      const hasWeb3HandleAndSite = WEB3_HANDLE_CUE_RE.test(th) && hasMatchedSite;
      if (!hasRealBioSign && !hasTweetPlaySign && !hasWeb3HandleAndSite) continue;
    }

    const chainNorm = normalizeCanonicalChain(String(p.chain_slug || ''), String(p.chain_label || ''));
    const chainSlug = chainNorm?.slug || '';
    const chainName = chainNorm?.name || '多链 / 待公布';
    const locked = evaluateProjectPaywall(
      { first_seen_at: String(p.first_seen_at || ''), created_at: String(p.created_at || ''), grade, pool_tier: poolTier, followers, first_seen_followers: Number(p.first_seen_followers ?? 0) },
      { isPro, nowMs },
    ).locked;

    const resonanceKind: ResonanceSignalKind =
      b.follows.size > 0 && b.mentions.size > 0 ? 'dual' : b.mentions.size > 0 ? 'discussion' : 'follow';

    const rawActors: Array<{ sh: string; action: 'follow' | 'mention' | 'both'; at: string }> = [
      ...Array.from(b.mentions.entries()).map(([sh, m]) => ({
        sh,
        action: (b.follows.has(sh) ? 'both' : 'mention') as 'both' | 'mention',
        at: b.follows.has(sh) && b.follows.get(sh)! > m.at ? b.follows.get(sh)! : m.at,
      })),
      ...Array.from(b.follows.entries()).filter(([sh]) => !b.mentions.has(sh)).map(([sh, at]) => ({ sh, action: 'follow' as const, at })),
    ].sort((x, y) => y.at.localeCompare(x.at));

    let maskIdx = 0;
    const actors: LiveResonanceActorDto[] = rawActors.slice(0, 6).map(({ sh, action, at }) => {
      const s = scouts.get(sh)!;
      const actorLocked = !isPro && (!s.isPublic || locked);
      if (actorLocked) maskIdx += 1;
      return {
        handle: actorLocked ? null : s.handle,
        display_name: actorLocked ? `聪明账号 #${maskIdx}` : s.display_name,
        avatar_url: actorLocked ? '' : s.avatar_url,
        brief_who: actorLocked ? '早期项目观察者' : s.brief_who,
        action,
        acted_at: at,
        locked: actorLocked,
      };
    });

    const mentions: LiveResonanceMentionDto[] = Array.from(b.mentions.entries())
      .sort((x, y) => y[1].at.localeCompare(x[1].at)).slice(0, 2)
      .map(([sh, m], idx) => {
        const s = scouts.get(sh)!, mLocked = !isPro && (!s.isPublic || locked);
        return {
          scout_handle: mLocked ? null : s.handle, scout_name: mLocked ? `聪明账号 #${idx + 1}` : s.display_name,
          scout_avatar: mLocked ? '' : s.avatar_url, scout_who: mLocked ? '早期项目观察者' : s.brief_who,
          snippet: locked ? '48h Pro 优先窗口保护中，升级 Pro 查看原推讨论内容与项目名称。' : cleanTweetSnippet(m.text),
          tweet_url: locked || mLocked ? null : (m.url || null), posted_at: m.at, locked: locked || mLocked,
        };
      }).filter((m) => Boolean(m.snippet));

    const cleanOneLiner = locked
      ? '48h Pro 优先窗口保护中，升级 Pro 立即查看完整项目信息与官方入口。'
      : realOneLiner
        ? sanitizeUserFacingText(cleanInspectorSignalSummary(realOneLiner), { lang: 'zh' })
        : '近期多位聪明账号集中异动的新捕获标的，详细档案正在自动补全中。';

    out.push({
      type: 'smart_money',
      handle: locked ? null : String(p.handle || th), display_name: locked ? `${chainName}新捕获项目` : String(p.display_name || p.handle || th),
      avatar_url: locked ? '' : String(p.avatar_url || ''), chain_slug: chainSlug, chain_name: chainName,
      grade: ['S', 'A', 'B'].includes(grade) ? grade : '', is_early_discovery: !isCurated,
      followers_count: locked ? 0 : followers, followers_24h_pct: Number(p.followers_24h_pct || 0),
      one_liner_zh: cleanOneLiner, website_url: locked ? '' : String(p.website_url || ''),
      resonance_kind: resonanceKind, latest_event_at: b.latestAt,
      latest_follow_at: b.latestFollowAt || b.latestAt, latest_mention_at: b.latestMentionAt || b.latestAt,
      window_follow_count: b.follows.size, window_mention_count: b.mentions.size,
      total_smart_count: Math.max(totalSmartMap.get(th) ?? 0, b.follows.size + b.mentions.size),
      actors, mentions, locked,
    });
  }

  return [...out, ...launchpadItems].sort((a, b) => b.latest_event_at.localeCompare(a.latest_event_at));
}
