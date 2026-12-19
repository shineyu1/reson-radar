/**
 * Dynamic Full-Chain Pulse & Single-Chain Ecosystem Routes
 * (`/api/v1/warrooms`, `/api/v1/warrooms/overview`, `/api/v1/warrooms/:slug`).
 * - Combines `chain-pulse-service` real-data aggregation, keyless DeFiLlama TVL,
 *   and zero-jargon 3-line Chinese briefings while keeping legacy WarRoom fields compatible.
 */

import type { DatabaseSync } from 'node:sqlite';
import { buildPlainChineseChainBriefing, sanitizeSitrepForUser } from '@reson/brain-runtime';
import { sanitizeUserFacingText } from '@reson/core';
import { ChainRosterRepository } from '@reson/db';
import { FOCUS_WARZONE_SLUGS, getAllChainsOverview, getSingleChainPulse } from '../domain/chain-pulse-service.js';
import { isPseudoChainSlug } from '../domain/chain-deep-presenter.js';
import { getCachedTvlMapNonBlocking, getOrComputeWarroomOverview, scheduleTvlWarmupOnce } from '../domain/tvl-swr-cache.js';
import { scheduleDefiLlamaProtocolsWarmupOnce } from '../domain/defillama-protocols-sync.js';
import { scheduleOnchainFlowWarmup } from '../domain/onchain-flow-sync.js';
import { buildGlobalSmartMoneyRadar } from '../domain/smart-money-flow-service.js';
import { WATCHED_READINESS_BY_SLUG } from '../domain/mainnet-readiness-config.js';
import {
  getAllChainReadinessSummaries,
  getChainReadinessDetail,
  getUserChainLaunchAlertSubscribed,
} from '../domain/mainnet-readiness-service.js';
import { withDbReadCache } from '../domain/read-cache.js';
import { cleanChainFeedText, cleanWarRoomChainName, resolveDisplaySignalScore, sanitizeWarRoomSitrepText } from '../domain/copy-hygiene.js';
import { evaluateProjectPaywall, formatFollowersBand, sanitizeLockedSectorTag } from '../domain/paywall.js';
import { HttpError } from '../middleware/envelope.js';
import { isWebOnlyRole } from '../role-config.js';
import type { RouteDef } from '../types.js';

if (!isWebOnlyRole()) {
  scheduleTvlWarmupOnce();
  scheduleDefiLlamaProtocolsWarmupOnce();
  scheduleOnchainFlowWarmup();
}

function safeJson<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; }
}

const SECTOR_LABEL_ZH: Readonly<Record<string, string>> = Object.freeze({
  new_chains_infra: '新链基建', infra: '基础设施', defi_perps: 'DeFi 与合约', defi: 'DeFi',
  defi_yield_stable: '稳定币与收益', defi_dex_concentrated_liquidity: 'DEX 与流动性',
  ai_agents: 'AI 生态', ai: 'AI 生态', ai_agent_compute: 'AI 算力代理', 'ai agent compute': 'AI 算力代理',
  'ai agent economy': 'AI 代理经济', tooling_abstraction: '开发工具与抽象',
  tcg_pack_collect: '卡牌拆包收藏', 'tcg pack collect': '卡牌拆包收藏',
  gaming_entertainment: '游戏娱乐', gaming: '链游', meme_culture: 'Meme 文化', meme: 'Meme',
  prediction_markets: '预测市场', prediction_market: '预测市场', prediction_options: '预测与期权',
  rwa_payfi: 'RWA / PayFi', onchain_stocks: '链上股票 / RWA', social_consumer: '社交消费', socialfi: '社交金融',
  wallets_payments: '钱包支付', privacy_zk: '隐私与 ZK', privacy_security: '隐私与安全',
  depin: 'DePIN', nft_collectibles: 'NFT 生态', launchpad: '发射台', unannounced: '早期保密赛道', other: '综合生态',
});

function formatSectorZh(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (SECTOR_LABEL_ZH[low]) return SECTOR_LABEL_ZH[low]!;
  if (/[\u4e00-\u9fff]/.test(s) && s.length <= 14) return s;
  if (/\bai\s*agent|agent\s*(?:work|economy|payment|trust)|decentralized\s*ai|inference/i.test(s)) return 'AI 生态';
  if (/\bzk\b|zero[- ]knowledge|post-quantum|privacy/i.test(s)) return '隐私与 ZK';
  if (/prediction|outcome[- ]market|options?/i.test(s)) return '预测市场';
  if (/\brwa\b|tokenized\s*(?:equit|stock|invest)|onchain\s*stock/i.test(s)) return 'RWA / 链上美股';
  if (/perp|clob|amm|\bdex\b|lending|yield|stablecoin|vault|defi/i.test(s)) return 'DeFi 与合约';
  if (/\bdepin\b|compute|storage/i.test(s)) return 'DePIN 算力';
  if (/launchpad|meme/i.test(s)) return '发射台与 Meme';
  if (/socialfi|social/i.test(s)) return '社交消费';
  if (/wallet|payment|card/i.test(s)) return '钱包支付';
  if (/game|gaming|nft|collectible|tcg/i.test(s)) return 'NFT 与游戏';
  if (/layer\s*[12]|\bl1\b|\bl2\b|infra|security-audit|builder|tooling|mcp/i.test(s)) return '基础设施';
  return /[\u4e00-\u9fff]/.test(s) ? s.split(/[（(；;|]/)[0]!.trim().slice(0, 14) : '综合生态';
}

function localizeAnchorNoteZh(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || /[\u4e00-\u9fff]/.test(s)) return s;
  if (/native\s+governance\s+token/i.test(s)) return '原生治理代币';
  if (/native\s+gas\s+token/i.test(s)) return '原生 Gas 代币';
  if (/oft\/?bridged\s+usdc|bridge[d]?\s+usdc/i.test(s)) return '官方桥接 USDC';
  if (/usd\s+settlement/i.test(s)) return '官方美元结算代币';
  if (/wrapped\s+eth|weth/i.test(s)) return '生态封装 ETH';
  if (/staked\s+([a-z0-9]+)/i.test(s)) return `生态质押 ${s.match(/staked\s+([a-z0-9]+)/i)?.[1]?.toUpperCase() || '资产'}`;
  return '官方锚定资产';
}

function localizeOfficialAnchors<T>(anchors: T, isEn: boolean): T {
  if (isEn || !anchors || typeof anchors !== 'object') return anchors;
  const out: Record<string, unknown> = { ...(anchors as Record<string, unknown>) };
  if (Array.isArray(out.officialWrappedAssets)) {
    out.officialWrappedAssets = out.officialWrappedAssets.map((a) =>
      a && typeof a === 'object'
        ? { ...(a as Record<string, unknown>), note: localizeAnchorNoteZh(String((a as Record<string, unknown>).note || '')) }
        : a,
    );
  }
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === 'string' && !/^https?:\/\//i.test(v) && !/^[a-z0-9_.-]+$/i.test(v) && /[a-zA-Z]{4,}/.test(v)) {
      out[k] = localizeAnchorNoteZh(v);
    }
  }
  return out as T;
}

function cleanSitrep(raw: string, lang: 'zh' | 'en', redactSet?: Set<string>): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const userSafe = sanitizeUserFacingText(trimmed, { lang });
  const brainSafe = sanitizeSitrepForUser(userSafe);
  return cleanChainFeedText(sanitizeWarRoomSitrepText(brainSafe, redactSet));
}

function getCachedWarroomDetail(
  intelDb: DatabaseSync,
  rawSlug: string,
  lang: 'zh' | 'en',
  isPro: boolean,
  nowMs: number,
) {
  const cacheKey = `warroom:detail:${rawSlug}:${lang}:${isPro ? 1 : 0}`;
  return withDbReadCache(intelDb, cacheKey, 600_000, nowMs, () => {
    const pulse = getSingleChainPulse(intelDb, rawSlug, { isPro, nowMs, tvlMap: getCachedTvlMapNonBlocking(nowMs) });
    const canonicalSlug = pulse.chain.slug || rawSlug;
    const repo = new ChainRosterRepository(intelDb);
    const roster = repo.getRoster(rawSlug) ?? (canonicalSlug && canonicalSlug !== rawSlug ? repo.getRoster(canonicalSlug) : null);
    const isFocusChain = (FOCUS_WARZONE_SLUGS as readonly string[]).includes(canonicalSlug) || Boolean(WATCHED_READINESS_BY_SLUG[canonicalSlug]);
    if (!roster && !isFocusChain && pulse.projects_matrix.length === 0 && pulse.ecosystem_directory.length === 0 && pulse.live_feed.length === 0 && pulse.upcoming_milestones.length === 0) {
      throw new HttpError(404, 'WARROOM_NOT_FOUND', `Chain ecosystem feed not found: ${rawSlug}`);
    }
    const isEn = lang === 'en';
    const cleanNameZh = roster ? cleanWarRoomChainName(roster.displayNameZh || roster.displayName) : pulse.chain.name;
    const cleanNameEn = roster ? cleanWarRoomChainName(roster.displayName || roster.slug) : pulse.chain.name;
    const sitrepLookupSlug = roster?.slug || canonicalSlug;
    const sitrepRow = intelDb.prepare(`
      SELECT * FROM warroom_sitreps WHERE LOWER(chain_slug) = ? OR LOWER(chain_slug) = ? ORDER BY generated_at DESC LIMIT 1
    `).get(sitrepLookupSlug, canonicalSlug) as Record<string, unknown> | undefined;
    const projectRows = intelDb.prepare(`
      SELECT handle, display_name, grade, pool_tier, sector_narrative, signal_score,
             one_liner_zh, one_liner_en, first_seen_at, first_seen_followers, current_followers
      FROM projects WHERE (LOWER(chain_slug) = ? OR LOWER(chain_slug) = ?)
        AND pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')
      ORDER BY signal_score DESC, first_seen_at DESC LIMIT 50
    `).all(canonicalSlug, rawSlug) as Array<Record<string, unknown>>;

    const lockedHandles = new Set<string>();
    const realScoreByHandle = new Map<string, number>();
    const projects = projectRows.map((p, idx) => {
      const handleStr = String(p.handle || '');
      const realScore = resolveDisplaySignalScore(p.signal_score, p.grade);
      if (handleStr) realScoreByHandle.set(handleStr.toLowerCase(), realScore);
      const paywall = evaluateProjectPaywall(
        { first_seen_at: String(p.first_seen_at || ''), grade: String(p.grade || ''), pool_tier: String(p.pool_tier || ''), followers: Number(p.current_followers ?? 0), first_seen_followers: Number(p.first_seen_followers ?? 0) },
        { isPro, nowMs },
      );
      if (paywall.locked) {
        if (handleStr) lockedHandles.add(handleStr.toLowerCase());
        return {
          handle: null, display_name: isEn ? `Early ${cleanNameEn} Project #${idx + 1}` : `${cleanNameZh}早期项目 #${idx + 1}`,
          grade: p.grade, pool_tier: p.pool_tier, sector_narrative: sanitizeLockedSectorTag(p.sector_narrative),
          score: realScore, signal_score: realScore, one_liner: isEn ? 'Locked during 48h Pro window' : '48h Pro 优先窗口保护中',
          paywall_locked: true,
          locked_meta: { followers_band: formatFollowersBand(Number(p.first_seen_followers ?? p.current_followers ?? 0)), available_for_free_at: paywall.available_for_free_at },
        };
      }
      return {
        handle: handleStr, display_name: p.display_name || handleStr, grade: p.grade, pool_tier: p.pool_tier,
        sector_narrative: formatSectorZh(String(p.sector_narrative || '')), score: realScore, signal_score: realScore,
        one_liner: sanitizeWarRoomSitrepText(sanitizeUserFacingText(isEn ? String(p.one_liner_en || p.one_liner_zh || '') : String(p.one_liner_zh || ''), { lang })),
        paywall_locked: false,
      };
    });

    const tgChannels = intelDb.prepare(`
      SELECT channel_handle, public_url, title, subscribers_label, signal_type, latest_post_at
      FROM public_tg_channels WHERE status = 'active' AND LOWER(ecosystem_coverage_json) LIKE ? LIMIT 20
    `).all(`%${canonicalSlug}%`);

    const redactSet = isPro ? undefined : lockedHandles;
    const rawRankings = sitrepRow ? safeJson<Array<Record<string, unknown>>>(sitrepRow.rankings_json, []) : [];
    const syncedRankings = rawRankings
      .filter((rk) => { const h = String(rk.handle || rk.project_handle || '').replace(/^@+/, '').toLowerCase(); return !redactSet || !h || !redactSet.has(h); })
      .map((rk) => {
        const h = String(rk.handle || rk.project_handle || '').replace(/^@+/, '').toLowerCase();
        const realScore = realScoreByHandle.get(h);
        return {
          ...rk, ...(realScore !== undefined ? { score: realScore, signal_score: realScore } : {}),
          ...(typeof rk.summary === 'string' ? { summary: cleanSitrep(rk.summary, lang, redactSet) } : {}),
        };
      });

    const rawAnomalies = sitrepRow ? safeJson<unknown[]>(sitrepRow.anomalies_json, []) : [];
    const cleanAnomalies = rawAnomalies.map((a) =>
      typeof a === 'string' ? cleanSitrep(a, lang, redactSet)
        : a && typeof a === 'object'
          ? { ...(a as Record<string, unknown>), ...(typeof (a as Record<string, unknown>).summary === 'string' ? { summary: cleanSitrep(String((a as Record<string, unknown>).summary), lang, redactSet) } : {}) }
          : a
    );
    const cleanSitrepSummaryZh = sitrepRow ? cleanSitrep(String(sitrepRow.summary_zh || ''), 'zh', redactSet) : '';
    const cleanSitrepSummary = sitrepRow
      ? cleanSitrep(isEn ? String(sitrepRow.summary_en || sitrepRow.summary_zh || '') : String(sitrepRow.summary_zh || ''), lang, redactSet)
      : '';

    const unlockedCards = pulse.projects_matrix.filter((p) => !p.locked);
    const topSectors = Array.from(new Set(unlockedCards.map((p) => formatSectorZh(p.sector)).filter(Boolean))).slice(0, 4);
    const topProjectNames = Array.from(new Set(unlockedCards.map((p) => (p.display_name || p.handle || '').trim()).filter(Boolean))).slice(0, 4);
    const rawBriefing = buildPlainChineseChainBriefing({
      chainName: pulse.chain.name, saCount: pulse.metrics.sa_count, curatedCount: pulse.metrics.curated_count,
      surgingCount: pulse.metrics.surging_24h_count, upcomingMilestones: pulse.metrics.upcoming_milestones_count,
      smartEndorsements: pulse.metrics.smart_endorsements_count, liveSignals: pulse.metrics.live_signals_count,
      tvlLabel: pulse.metrics.tvl_label || undefined, topSectors, topProjectNames,
      rawSitrepSummaryZh: cleanSitrepSummaryZh || cleanSitrepSummary || undefined,
    });
    const polishZh = (s: string) => s
      .replace(/高权观察源/g, '聪明钱').replace(/节点预告/g, '活动预告').replace(/节点日程/g, '时间提醒')
      .replace(/精选标的|核心标的|早期标的/g, '重点项目').replace(/标的/g, '项目');
    const briefing = {
      ...rawBriefing, stageLineZh: polishZh(rawBriefing.stageLineZh),
      opportunityLineZh: polishZh(rawBriefing.opportunityLineZh), riskLineZh: polishZh(rawBriefing.riskLineZh),
      cleanBulletsZh: rawBriefing.cleanBulletsZh.map(polishZh),
    };
    return {
      chain: {
        slug: roster?.slug || pulse.chain.slug, display_name: isEn ? cleanNameEn : cleanNameZh,
        display_name_zh: cleanNameZh, display_name_en: cleanNameEn, chain_id: roster?.chainId ?? null,
        heat_tier: roster?.heatTier || pulse.chain.heat_tier, patrol_interval_hours: roster?.patrolIntervalHours ?? 24,
        status: roster?.status || 'active', last_patrolled_at: roster?.lastPatrolledAt || null,
        tvl_usd: pulse.chain.tvl_usd, tvl_label: pulse.chain.tvl_label,
      },
      official_anchors: localizeOfficialAnchors(roster ? roster.officialAnchors : pulse.chain.official_anchors, isEn),
      sitrep: sitrepRow ? {
        summary: cleanSitrepSummary, summary_zh: cleanSitrepSummaryZh,
        headline_zh: cleanSitrepSummary.split(/[。\n]/)[0] || cleanSitrepSummary.slice(0, 80),
        key_signals_zh: cleanAnomalies.filter((x): x is string => typeof x === 'string'),
        rankings: syncedRankings, anomalies: cleanAnomalies, generated_at: sitrepRow.generated_at,
      } : null,
      sector_leaderboard: projects,
      radar_feed: {
        l1_official: roster?.l1OfficialHandles ?? [], l2_protocols: roster?.l2ProtocolHandles ?? [],
        l3_community_count: roster?.l3HunterHandles.length ?? 0,
      },
      tg_channels: tgChannels,
      pulse: { ...pulse, chain: { ...pulse.chain, official_anchors: localizeOfficialAnchors(pulse.chain.official_anchors, isEn) } },
      briefing,
    };
  });
}

export async function warmWarroomRouteCaches(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  onYield?: () => Promise<void> | void,
): Promise<void> {
  const pause = onYield ?? (() => new Promise<void>((resolve) => setImmediate(resolve)));
  const tvlMap = getCachedTvlMapNonBlocking(nowMs);
  for (const isPro of [true, false]) {
    getOrComputeWarroomOverview(intelDb, `${isPro ? 'pro' : 'free'}:zh`, nowMs, () =>
      getAllChainsOverview(intelDb, { isPro, nowMs, tvlMap })
    );
    buildGlobalSmartMoneyRadar(intelDb, isPro, nowMs);
    await pause();
  }
  for (const slug of ['robinhood', 'hyperevm', 'monad', 'base', 'solana', 'zero', 'giwa', 'ethereum']) {
    for (const isPro of [true, false]) {
      try { getCachedWarroomDetail(intelDb, slug, 'zh', isPro, nowMs); } catch { /* ignore */ }
      await pause();
    }
  }
}

export const warroomRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/warrooms',
    access: 'public',
    handler: (ctx) => {
      const repo = new ChainRosterRepository(ctx.deps.intelDb);
      const statusParam = ctx.url.searchParams.get('status') as 'active' | 'paused' | 'archived' | null;
      const allRosters = repo.listRosters(statusParam ? { status: statusParam } : { status: 'active' });
      const hasElysium = allRosters.some((r) => r.slug === 'elysium');
      const rosters = allRosters.filter((r) => !(hasElysium && r.slug === 'elysium-kinetiq') && !isPseudoChainSlug(r.slug));
      const isEn = ctx.auth.lang === 'en';

      const chains = rosters.map((r) => {
        const projCountRow = ctx.deps.intelDb.prepare(`
          SELECT COUNT(*) AS cnt FROM projects
          WHERE LOWER(chain_slug) = ? AND pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')
        `).get(r.slug) as { cnt?: number };

        const latestSitrep = ctx.deps.intelDb.prepare(`
          SELECT summary_zh, summary_en, generated_at FROM warroom_sitreps
          WHERE chain_slug = ? ORDER BY generated_at DESC LIMIT 1
        `).get(r.slug) as { summary_zh?: string; summary_en?: string; generated_at?: string } | undefined;

        const cleanNameZh = cleanWarRoomChainName(r.displayNameZh || r.displayName);
        const cleanNameEn = cleanWarRoomChainName(r.displayName || r.slug);
        const rawSummary = latestSitrep
          ? (isEn ? (latestSitrep.summary_en || latestSitrep.summary_zh || '') : (latestSitrep.summary_zh || ''))
          : '';

        return {
          slug: r.slug,
          display_name: isEn ? cleanNameEn : cleanNameZh,
          display_name_zh: cleanNameZh,
          display_name_en: cleanNameEn,
          chain_id: r.chainId,
          heat_tier: r.heatTier,
          patrol_interval_hours: r.patrolIntervalHours,
          status: r.status,
          project_count: Number(projCountRow?.cnt || 0),
          radar_counts: {
            l1: r.l1OfficialHandles.length,
            l2: r.l2ProtocolHandles.length,
            l3: r.l3HunterHandles.length,
          },
          official_anchors: localizeOfficialAnchors(r.officialAnchors, isEn),
          latest_sitrep_summary: rawSummary ? cleanSitrep(rawSummary, ctx.auth.lang) : '',
          last_patrolled_at: r.lastPatrolledAt || null,
        };
      });

      return { data: { chains, total: chains.length } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/warrooms/overview',
    access: 'public',
    handler: (ctx) => {
      scheduleOnchainFlowWarmup(ctx.deps.env);
      const nowMs = ctx.deps.nowFn();
      const bypass = ctx.url.searchParams.get('refresh') === '1' || ctx.url.searchParams.get('force') === '1';
      const cacheKey = `${ctx.auth.is_pro ? 'pro' : 'free'}:${ctx.auth.lang}`;
      const overview = getOrComputeWarroomOverview(
        ctx.deps.intelDb, cacheKey, nowMs,
        () => getAllChainsOverview(ctx.deps.intelDb, { isPro: ctx.auth.is_pro, nowMs, tvlMap: getCachedTvlMapNonBlocking(nowMs) }),
        { bypass },
      );
      const readinessMap = getAllChainReadinessSummaries(ctx.deps.intelDb, nowMs);
      const attachReadiness = <T extends { slug: string }>(arr: T[]) =>
        arr.map((c) => (readinessMap[c.slug] ? { ...c, mainnet_readiness: readinessMap[c.slug] } : c));
      return {
        data: {
          ...overview,
          chains: attachReadiness(overview.chains),
          focus_chains: attachReadiness(overview.focus_chains),
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/warrooms/smart-money-radar',
    access: 'public',
    handler: (ctx) => {
      scheduleOnchainFlowWarmup(ctx.deps.env);
      return { data: buildGlobalSmartMoneyRadar(ctx.deps.intelDb, ctx.auth.is_pro, ctx.deps.nowFn()) };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/warrooms/:slug',
    access: 'public',
    handler: (ctx) => {
      scheduleOnchainFlowWarmup(ctx.deps.env);
      const nowMs = ctx.deps.nowFn();
      const rawSlug = String(ctx.params.slug || '').trim().toLowerCase();
      const base = getCachedWarroomDetail(ctx.deps.intelDb, rawSlug, ctx.auth.lang, ctx.auth.is_pro, nowMs);
      const canonical = String(base.chain?.slug || rawSlug).toLowerCase();
      const readiness = getChainReadinessDetail(ctx.deps.intelDb, canonical, nowMs);
      if (!readiness) return { data: base };
      const launchAlertSubscribed = ctx.auth.activeUserId
        ? getUserChainLaunchAlertSubscribed(ctx.deps.appDb, ctx.auth.activeUserId, canonical)
        : false;
      return {
        data: {
          ...base,
          pulse: {
            ...base.pulse,
            mainnet_readiness: readiness,
            launch_alert_subscribed: launchAlertSubscribed,
          },
        },
      };
    },
  },
];
