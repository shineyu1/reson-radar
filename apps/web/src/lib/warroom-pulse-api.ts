import { apiRequest } from './api-client';
import { invalidateSwrPrefix, peekSwrCache, withSwrCache } from './api-swr-cache';
import { adaptWarRoomDetail, normalizeAnchors } from './api-adapters';
import { fetchWarRoomChains } from './api';
import { sanitizeUserCopy } from './copy-guard';
import { cleanChainDisplayName, safeExternalUrl } from './format';
import type { LangCode } from '../types/api';
import type {
  AllChainsOverviewResponse,
  ChainGroup,
  ChainInsiderPublicAccount,
  ChainInsiderSummary,
  ChainMainnetReadiness,
  ChainOnchainFlowMetrics,
  ChainOnchainPulseSnapshot,
  ChainOverviewPreviewApp,
  ChainPassport,
  ChainPulseBriefing,
  ChainPulseFeedItem,
  ChainPulseSidebarItem,
  ChainReadinessSummary,
  ChainSmartMoneyMigration,
  ChainStage,
  ChainTgChannelItem,
  EcosystemAppItem,
  EcosystemCategoryId,
  EcosystemPeople,
  GlobalSmartMoneyRadarResponse,
  HotProjectItem,
  SectorHeatItem,
  SingleChainPulseResponse,
  SmartMoneyScoutItem,
  WarRoomPulseDetailPayload,
} from '../types/warroom-pulse';

type AnyRec = Record<string, unknown>;
const FOCUS_SLUGS = ['zero', 'giwa', 'elysium'] as const;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const optNum = (v: unknown): number | null => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

function adaptOnchainPulse(raw: unknown): ChainOnchainPulseSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as AnyRec;
  const stage_kind = r.stage_kind === 'mainnet_live' ? 'mainnet_live' : 'launch_eve';
  const tierRaw = String(r.ignition_tier || 'steady').toLowerCase();
  const ignition_tier: ChainOnchainPulseSnapshot['ignition_tier'] =
    tierRaw === 'igniting' ? 'igniting' : tierRaw === 'warming' ? 'warming' : 'steady';
  return {
    stage_kind,
    stage_label_zh: sanitizeUserCopy(String(r.stage_label_zh || (stage_kind === 'mainnet_live' ? '主网实盘运行中' : '准主网开闸前夜'))),
    tvl_usd: optNum(r.tvl_usd),
    tvl_label: sanitizeUserCopy(String(r.tvl_label || '')).trim(),
    tvl_change_7d_pct: optNum(r.tvl_change_7d_pct),
    tx_24h: optNum(r.tx_24h),
    tx_24h_label: sanitizeUserCopy(String(r.tx_24h_label || '')).trim(),
    tx_change_7d_pct: optNum(r.tx_change_7d_pct),
    total_wallets: optNum(r.total_wallets),
    wallets_label: sanitizeUserCopy(String(r.wallets_label || '')).trim(),
    latest_block: optNum(r.latest_block),
    ignition_score: Math.max(0, Math.min(100, Math.round(num(r.ignition_score)))),
    ignition_tier,
    ignition_label_zh: sanitizeUserCopy(String(r.ignition_label_zh || (ignition_tier === 'igniting' ? '🔥 正在起风' : ignition_tier === 'warming' ? '⚡ 前夜异动' : '稳步蓄力'))),
    ignition_reason_zh: sanitizeUserCopy(String(r.ignition_reason_zh || '')).trim(),
    popular_trend_zh: sanitizeUserCopy(String(r.popular_trend_zh || '')).trim(),
    updated_at: String(r.updated_at || ''),
  };
}

function adaptInsiderSummary(raw: unknown): ChainInsiderSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as AnyRec;
  const pubRaw = Array.isArray(r.public_official_and_founders) ? (r.public_official_and_founders as AnyRec[]) : [];
  const public_official_and_founders: ChainInsiderPublicAccount[] = pubRaw
    .map((p) => {
      const handle = String(p.handle || '').replace(/^@+/, '').trim();
      if (!handle) return null;
      const proj = typeof p.project_handle === 'string' && p.project_handle.trim()
        ? p.project_handle.replace(/^@+/, '').trim()
        : undefined;
      return {
        handle,
        display_name: sanitizeUserCopy(String(p.display_name || `@${handle}`)),
        role_label_zh: sanitizeUserCopy(String(p.role_label_zh || '官方/创始人')),
        ...(proj ? { project_handle: proj } : {}),
      };
    })
    .filter((x): x is ChainInsiderPublicAccount => Boolean(x));
  return {
    l1_official_count: num(r.l1_official_count),
    l2_protocol_count: num(r.l2_protocol_count),
    l2_founder_ops_count: num(r.l2_founder_ops_count),
    l3_hunter_count: num(r.l3_hunter_count),
    public_official_and_founders,
  };
}

function adaptPreviewApps(raw: unknown): ChainOverviewPreviewApp[] {
  if (!Array.isArray(raw)) return [];
  return (raw as AnyRec[])
    .map((p) => ({
      display_name: String(p.display_name || p.handle || '').trim(),
      avatar_url: String(p.avatar_url || '').trim(),
      handle: typeof p.handle === 'string' && p.handle.trim() ? p.handle.trim() : null,
    }))
    .filter((p) => p.display_name)
    .slice(0, 4);
}

function adaptSidebarItem(r: AnyRec): ChainPulseSidebarItem {
  const slug = String(r.slug || '').trim().toLowerCase();
  const rawName = String(r.name || r.display_name || slug);
  const pulse = adaptOnchainPulse(r.onchain_pulse);
  const stage_kind = r.stage_kind === 'mainnet_live' || r.stage_kind === 'launch_eve' ? r.stage_kind : pulse?.stage_kind;
  const stageRaw = String(r.stage || '');
  const stage: ChainStage | undefined = stageRaw === 'testnet' || stageRaw === 'early_mainnet' || stageRaw === 'mainnet' ? stageRaw : undefined;
  const groupRaw = String(r.chain_group || '');
  const chain_group: ChainGroup | undefined = groupRaw === 'emerging' || groupRaw === 'major' ? groupRaw : undefined;
  return {
    slug, name: cleanChainDisplayName(rawName) || rawName || slug, heat_tier: String(r.heat_tier || r.heat || 'warm'),
    curated_count: num(r.curated_count ?? r.project_count), sa_count: num(r.sa_count), surging_24h_count: num(r.surging_24h_count),
    live_signals_count: num(r.live_signals_count), upcoming_milestones_count: num(r.upcoming_milestones_count), smart_endorsements_count: num(r.smart_endorsements_count),
    tvl_usd: optNum(r.tvl_usd), tvl_label: String(r.tvl_label || '').trim(),
    is_focus_warzone: Boolean(r.is_focus_warzone || (FOCUS_SLUGS as readonly string[]).includes(slug)),
    stage_kind,
    stage_label_zh: typeof r.stage_label_zh === 'string' ? sanitizeUserCopy(r.stage_label_zh) : pulse?.stage_label_zh,
    onchain_pulse: pulse,
    ecosystem_total_count: r.ecosystem_total_count !== undefined ? num(r.ecosystem_total_count) : undefined,
    core_infra_count: r.core_infra_count !== undefined ? num(r.core_infra_count) : undefined,
    chain_group, stage,
    tagline_zh: typeof r.tagline_zh === 'string' ? sanitizeUserCopy(r.tagline_zh) : undefined,
    tagline_en: typeof r.tagline_en === 'string' ? sanitizeUserCopy(r.tagline_en) : undefined,
    top_apps_preview: adaptPreviewApps(r.top_apps_preview),
    tvl_change_7d: optNum(r.tvl_change_7d),
    dex_volume_24h: optNum(r.dex_volume_24h),
    dex_change_1d: optNum(r.dex_change_1d),
    fees_24h: optNum(r.fees_24h),
    wallets_count: optNum(r.wallets_count),
    wallets_kind: r.wallets_kind === 'daa' || r.wallets_kind === 'total_wallets' ? r.wallets_kind : null,
    tx_24h: optNum(r.tx_24h),
    smart_inflow_7d: r.smart_inflow_7d !== undefined ? num(r.smart_inflow_7d) : undefined,
    top_scouts: Array.isArray(r.top_scouts) ? (r.top_scouts as SmartMoneyScoutItem[]) : [],
    top_sector: typeof r.top_sector === 'string' && r.top_sector ? (r.top_sector as EcosystemCategoryId) : null,
    wallets_sparkline: Array.isArray(r.wallets_sparkline) ? (r.wallets_sparkline as unknown[]).map(num) : [],
    mainnet_readiness: r.mainnet_readiness && typeof r.mainnet_readiness === 'object' ? (r.mainnet_readiness as ChainReadinessSummary) : undefined,
  };
}

function adaptFeedItem(r: AnyRec): ChainPulseFeedItem {
  const k = String(r.kind || 'official_signal');
  const kind: ChainPulseFeedItem['kind'] = k === 'smart_money' || k === 'funding_or_dev' ? k : 'official_signal';
  const rawChain = String(r.chain_name || r.chain_slug || '');
  const tag = sanitizeUserCopy(String(r.source_tag_zh || r.tag_zh || '')).trim();
  return {
    id: String(r.id || Math.random()), kind, chain_slug: String(r.chain_slug || ''),
    chain_name: cleanChainDisplayName(rawChain) || rawChain,
    project_handle: typeof r.project_handle === 'string' && r.project_handle ? r.project_handle : null,
    display_name: String(r.display_name || r.project_handle || ''), title_zh: sanitizeUserCopy(String(r.title_zh || '')),
    summary_zh: sanitizeUserCopy(String(r.summary_zh || '')), source_url: String(r.source_url || ''),
    ...(tag ? { source_tag_zh: tag } : {}),
    occurred_at: String(r.occurred_at || ''), locked: Boolean(r.locked),
  };
}

function adaptTgChannels(raw: unknown): ChainTgChannelItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.reduce<ChainTgChannelItem[]>((acc, item) => {
    if (typeof item === 'string' && item.trim()) {
      const u = item.trim().replace(/^@+/, '');
      acc.push({ channel_username: u, title: `@${u}`, member_count: null, url: `https://t.me/${u}` });
    } else if (item && typeof item === 'object') {
      const r = item as AnyRec;
      const u = String(r.channel_username || r.username || r.handle || '').replace(/^@+/, '').trim();
      const title = sanitizeUserCopy(String(r.title || r.name || (u ? `@${u}` : ''))).trim();
      if (u || title) {
        const mc = num(r.member_count ?? r.members ?? r.count);
        acc.push({ channel_username: u || title, title: title || `@${u}`, member_count: mc > 0 ? mc : null, url: safeExternalUrl(String(r.url || '')) || (u ? `https://t.me/${encodeURIComponent(u)}` : null), last_message_at: typeof r.last_message_at === 'string' ? r.last_message_at : null });
      }
    }
    return acc;
  }, []);
}

function adaptBriefing(raw: unknown): ChainPulseBriefing | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const stageLineZh = sanitizeUserCopy(String(r.stageLineZh || r.stage_line_zh || ''));
  const opportunityLineZh = sanitizeUserCopy(String(r.opportunityLineZh || r.opportunity_line_zh || ''));
  const riskLineZh = sanitizeUserCopy(String(r.riskLineZh || r.risk_line_zh || ''));
  const bullets = Array.isArray(r.cleanBulletsZh || r.clean_bullets_zh) ? ((r.cleanBulletsZh || r.clean_bullets_zh) as unknown[]).map((b) => sanitizeUserCopy(String(b || ''))).filter(Boolean) : [];
  return stageLineZh || opportunityLineZh || riskLineZh ? { stageLineZh, opportunityLineZh, riskLineZh, cleanBulletsZh: bullets } : null;
}

function resolveFocusChains(chains: ChainPulseSidebarItem[], rawFocus: unknown): ChainPulseSidebarItem[] {
  if (Array.isArray(rawFocus) && rawFocus.length > 0) {
    return (rawFocus as AnyRec[]).map(adaptSidebarItem).filter((c) => c.slug);
  }
  const bySlug = new Map(chains.map((c) => [c.slug, c]));
  return FOCUS_SLUGS.map((s) => bySlug.get(s)).filter((c): c is ChainPulseSidebarItem => Boolean(c));
}

export function invalidateWarRoomCache(): void {
  invalidateSwrPrefix('warroom:');
}

export function peekWarRoomOverviewCache(lang: LangCode = 'zh'): AllChainsOverviewResponse | undefined {
  return peekSwrCache<AllChainsOverviewResponse>(`warroom:overview:${lang}`);
}

export function peekWarRoomPulseCache(slug: string, lang: LangCode = 'zh'): WarRoomPulseDetailPayload | undefined {
  if (!slug || slug === 'overview') return undefined;
  return peekSwrCache<WarRoomPulseDetailPayload>(`warroom:pulse:${slug.trim().toLowerCase()}:${lang}`);
}

export function fetchWarRoomOverview(
  langOrOpts?: LangCode | { forceRefresh?: boolean; lang?: LangCode }
): Promise<AllChainsOverviewResponse> {
  const forceRefresh = typeof langOrOpts === 'object' && Boolean(langOrOpts?.forceRefresh);
  const lang = typeof langOrOpts === 'string' ? langOrOpts : langOrOpts?.lang || 'zh';
  return withSwrCache(
    `warroom:overview:${lang}`,
    async () => {
      try {
        const raw = await apiRequest<AnyRec>(forceRefresh ? '/api/v1/warrooms/overview?refresh=1' : '/api/v1/warrooms/overview');
        const chains = Array.isArray(raw.chains) ? (raw.chains as AnyRec[]).map(adaptSidebarItem).filter((c) => c.slug) : [];
        if (chains.length > 0) {
          return {
            chains,
            focus_chains: resolveFocusChains(chains, raw.focus_chains),
            top_surging_chains: Array.isArray(raw.top_surging_chains) ? (raw.top_surging_chains as AnyRec[]).map(adaptSidebarItem) : [],
            top_smart_money_chains: Array.isArray(raw.top_smart_money_chains) ? (raw.top_smart_money_chains as AnyRec[]).map(adaptSidebarItem) : [],
            global_hot_feed: Array.isArray(raw.global_hot_feed) ? (raw.global_hot_feed as AnyRec[]).map(adaptFeedItem) : [],
          };
        }
      } catch { /* fallback to legacy /api/v1/warrooms */ }
      const legacy = await fetchWarRoomChains();
      const chains = legacy.chains.map((c) => adaptSidebarItem({ ...c, curated_count: c.project_count }));
      return { chains, focus_chains: resolveFocusChains(chains, null), top_surging_chains: chains.slice(0, 5), top_smart_money_chains: chains.slice(0, 5), global_hot_feed: [] };
    },
    { freshMs: 25_000, staleMs: 180_000, forceRefresh }
  );
}

export function fetchWarRoomPulse(
  slug: string,
  lang: LangCode = 'zh',
  forceRefresh = false
): Promise<WarRoomPulseDetailPayload> {
  const cleanSlug = slug.trim().toLowerCase();
  return withSwrCache(
    `warroom:pulse:${cleanSlug}:${lang}`,
    async () => {
      const raw = await apiRequest<AnyRec>(`/api/v1/warrooms/${encodeURIComponent(slug)}?lang=${encodeURIComponent(lang)}`);
      const detail = adaptWarRoomDetail(raw);
      const rp = raw.pulse && typeof raw.pulse === 'object' ? (raw.pulse as AnyRec) : null;
      const pc = (rp?.chain as AnyRec | undefined) || {};
      const pm = (rp?.metrics as AnyRec | undefined) || {};
      const pulse: SingleChainPulseResponse | null = rp ? {
        chain: { slug: String(pc.slug || slug), name: cleanChainDisplayName(String(pc.name || detail.chain.name)) || detail.chain.name, heat_tier: String(pc.heat_tier || detail.chain.heat || 'warm'), tvl_usd: optNum(pc.tvl_usd), tvl_label: String(pc.tvl_label || '').trim(), official_anchors: (pc.official_anchors as Record<string, string>) || {} },
        metrics: { sa_count: num(pm.sa_count), curated_count: num(pm.curated_count ?? detail.chain.project_count), surging_24h_count: num(pm.surging_24h_count), upcoming_milestones_count: num(pm.upcoming_milestones_count), smart_endorsements_count: num(pm.smart_endorsements_count), live_signals_count: num(pm.live_signals_count), tvl_usd: optNum(pm.tvl_usd), tvl_label: String(pm.tvl_label || '').trim() },
        chain_passport: rp.chain_passport && typeof rp.chain_passport === 'object' ? (rp.chain_passport as ChainPassport) : undefined,
        ecosystem_directory: Array.isArray(rp.ecosystem_directory) ? (rp.ecosystem_directory as EcosystemAppItem[]) : undefined,
        ecosystem_people: rp.ecosystem_people && typeof rp.ecosystem_people === 'object' ? (rp.ecosystem_people as EcosystemPeople) : undefined,
        live_feed: Array.isArray(rp.live_feed) ? (rp.live_feed as AnyRec[]).map(adaptFeedItem) : [],
        upcoming_milestones: Array.isArray(rp.upcoming_milestones) ? (rp.upcoming_milestones as SingleChainPulseResponse['upcoming_milestones']) : [],
        projects_matrix: Array.isArray(rp.projects_matrix) ? (rp.projects_matrix as SingleChainPulseResponse['projects_matrix']) : [],
        onchain_pulse: adaptOnchainPulse(rp.onchain_pulse ?? raw.onchain_pulse),
        insider_summary: adaptInsiderSummary(rp.insider_summary ?? raw.insider_summary),
        onchain_flow: rp.onchain_flow && typeof rp.onchain_flow === 'object' ? (rp.onchain_flow as ChainOnchainFlowMetrics) : undefined,
        sector_heat: Array.isArray(rp.sector_heat) ? (rp.sector_heat as SectorHeatItem[]) : undefined,
        hot_projects_top5: Array.isArray(rp.hot_projects_top5) ? (rp.hot_projects_top5 as HotProjectItem[]) : undefined,
        smart_money_migration: rp.smart_money_migration && typeof rp.smart_money_migration === 'object' ? (rp.smart_money_migration as ChainSmartMoneyMigration) : undefined,
        mainnet_readiness: rp.mainnet_readiness && typeof rp.mainnet_readiness === 'object' ? (rp.mainnet_readiness as ChainMainnetReadiness) : undefined,
        launch_alert_subscribed: Boolean(rp.launch_alert_subscribed),
      } : null;
      const official_anchors = detail.chain.official_anchors?.length ? detail.chain.official_anchors : normalizeAnchors(raw.official_anchors ?? pulse?.chain.official_anchors);
      return { detail, pulse, briefing: adaptBriefing(raw.briefing), official_anchors, tg_channels: adaptTgChannels(raw.tg_channels) };
    },
    { freshMs: 25_000, staleMs: 180_000, forceRefresh }
  );
}

export function peekSmartMoneyRadarCache(): GlobalSmartMoneyRadarResponse | undefined {
  return peekSwrCache<GlobalSmartMoneyRadarResponse>('warroom:smart-money-radar');
}

export function fetchSmartMoneyRadar(forceRefresh = false): Promise<GlobalSmartMoneyRadarResponse> {
  return withSwrCache(
    'warroom:smart-money-radar',
    async () => {
      const raw = await apiRequest<GlobalSmartMoneyRadarResponse>('/api/v1/warrooms/smart-money-radar');
      return {
        top_migration_chains: Array.isArray(raw?.top_migration_chains) ? raw.top_migration_chains : [],
        hot_resonant_projects: Array.isArray(raw?.hot_resonant_projects) ? raw.hot_resonant_projects : [],
        top_scouts_feed: Array.isArray(raw?.top_scouts_feed) ? raw.top_scouts_feed : [],
      };
    },
    { freshMs: 30_000, staleMs: 180_000, forceRefresh }
  );
}

export async function toggleChainLaunchAlert(
  slug: string,
  subscribed: boolean,
): Promise<{ slug: string; subscribed: boolean }> {
  const res = await apiRequest<{ slug: string; subscribed: boolean }>(
    `/api/v1/warrooms/${encodeURIComponent(slug.trim().toLowerCase())}/launch-alert`,
    {
      method: 'POST',
      body: JSON.stringify({ subscribed }),
    },
  );
  invalidateSwrPrefix(`warroom:pulse:${slug.trim().toLowerCase()}:`);
  return res;
}
