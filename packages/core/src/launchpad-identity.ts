/**
 * Reson Launchpad Identity, Alias Graph & Multi-Chain Deployment SSOT (`<= 260L`).
 * Unifies the 69-venue static watchlist and all verified `projects` launchpads under one
 * canonical identity model without S/A-grade admission barriers.
 */

import { LAUNCHPAD_WATCHLIST, type LaunchpadWatchlistEntry } from './launchpad-watchlist.js';

export type LaunchpadMatchStatus =
  | 'watchlist_direct'
  | 'watchlist_alias'
  | 'missing_handle'
  | 'verified_emerging'
  | 'pending_verification'
  | 'excluded';

export type LaunchpadMonitoringTier =
  | 'core_confirmed'
  | 'core_nominated'
  | 'boosted_tracked'
  | 'boosted_window'
  | 'standard';

export interface LaunchpadDeploymentInfo {
  chain: string;
  status: 'live' | 'upcoming' | 'unknown';
  website?: string;
  factory_or_program?: string;
}

export interface ResolvedLaunchpadIdentity {
  canonical_id: string;
  brand_name: string;
  primary_handle: string;
  watchlist_entry: LaunchpadWatchlistEntry | null;
  match_status: LaunchpadMatchStatus;
  aliases: string[];
  domains: string[];
  deployments: LaunchpadDeploymentInfo[];
}

/**
 * Curated cross-handle aliases for brands that operate multiple X accounts or renamed handles.
 * Key = canonical watchlist `id`, values = lowercase handles (without `@`).
 */
export const LAUNCHPAD_BRAND_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  pons: ['ponsdotfamily', 'ponsecosystem'],
  flap_sh: ['flapdotsh', 'flap_sh'],
  four_meme: ['four_meme_', 'fourmeme', 'fourdotmemezh'],
  pump_fun: ['pumpdotfun', 'pumpfun'],
  letsbonk: ['bonk_fun', 'letsbonk', 'letsbonkdotfun'],
  clanker: ['clanker_world', 'clankeronbase'],
  virtuals: ['virtuals_io', 'virtualsprotocol'],
  bags_fm: ['bagsapp', 'bagsfm'],
  gang_fun: ['gangdotfun', 'gang_fun'],
  nad_fun: ['naddotfun', 'nadfun'],
  hypurr_fun: ['hypurrfun', 'hypurr_fun'],
  montra: ['montraxyz', 'montramarkets'],
};

export function normalizeLaunchpadHandle(raw?: string | null): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function normalizeLaunchpadDomain(rawUrl?: string | null): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = /^https?:\/\//i.test(s) ? new URL(s) : new URL(`https://${s}`);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

interface WatchlistIndex {
  byId: Map<string, LaunchpadWatchlistEntry>;
  byHandle: Map<string, { entry: LaunchpadWatchlistEntry; isAlias: boolean }>;
  byDomain: Map<string, LaunchpadWatchlistEntry>;
  aliasesById: Map<string, string[]>;
}

let cachedIndex: WatchlistIndex | null = null;

function getWatchlistIndex(): WatchlistIndex {
  if (cachedIndex) return cachedIndex;
  const byId = new Map<string, LaunchpadWatchlistEntry>();
  const byHandle = new Map<string, { entry: LaunchpadWatchlistEntry; isAlias: boolean }>();
  const byDomain = new Map<string, LaunchpadWatchlistEntry>();
  const aliasesById = new Map<string, string[]>();

  for (const entry of LAUNCHPAD_WATCHLIST) {
    const idLow = entry.id.toLowerCase();
    byId.set(idLow, entry);
    const primaryH = normalizeLaunchpadHandle(entry.x_handle);
    const aliasSet = new Set<string>();
    if (primaryH) {
      byHandle.set(primaryH, { entry, isAlias: false });
      aliasSet.add(primaryH);
    }
    const extraAliases = LAUNCHPAD_BRAND_ALIASES[idLow] ?? [];
    for (const a of extraAliases) {
      const clean = normalizeLaunchpadHandle(a);
      if (!clean) continue;
      aliasSet.add(clean);
      if (!byHandle.has(clean)) {
        byHandle.set(clean, { entry, isAlias: clean !== primaryH });
      }
    }
    const domain = normalizeLaunchpadDomain(entry.website);
    if (domain && !byDomain.has(domain)) {
      byDomain.set(domain, entry);
    }
    aliasesById.set(idLow, [...aliasSet]);
  }

  cachedIndex = { byId, byHandle, byDomain, aliasesById };
  return cachedIndex;
}

export function getAllWatchlistHandledAliases(): Set<string> {
  const idx = getWatchlistIndex();
  return new Set(idx.byHandle.keys());
}

export function findWatchlistEntryByAnyKey(input: {
  id?: string | null;
  handle?: string | null;
  website?: string | null;
}): { entry: LaunchpadWatchlistEntry | null; matchKind: 'id' | 'direct' | 'alias' | 'domain' | 'none' } {
  const idx = getWatchlistIndex();
  const idClean = String(input.id || '').trim().toLowerCase().replace(/^emerging_/, '').replace(/^lp_/, '');
  if (idClean && idx.byId.has(idClean)) {
    return { entry: idx.byId.get(idClean)!, matchKind: 'id' };
  }
  const handleClean = normalizeLaunchpadHandle(input.handle || (input.id ? idClean : ''));
  if (handleClean && idx.byHandle.has(handleClean)) {
    const hit = idx.byHandle.get(handleClean)!;
    return { entry: hit.entry, matchKind: hit.isAlias ? 'alias' : 'direct' };
  }
  const domainClean = normalizeLaunchpadDomain(input.website);
  if (domainClean && idx.byDomain.has(domainClean)) {
    return { entry: idx.byDomain.get(domainClean)!, matchKind: 'domain' };
  }
  return { entry: null, matchKind: 'none' };
}

export function resolveLaunchpadIdentity(input: {
  id?: string | null;
  handle?: string | null;
  name?: string | null;
  website?: string | null;
  chains?: ReadonlyArray<string> | null;
  isExcluded?: boolean;
  isVerified?: boolean;
}): ResolvedLaunchpadIdentity {
  const idx = getWatchlistIndex();
  const hit = findWatchlistEntryByAnyKey({
    id: input.id,
    handle: input.handle,
    website: input.website,
  });

  const handleClean = normalizeLaunchpadHandle(input.handle);
  const domainClean = normalizeLaunchpadDomain(input.website);

  if (hit.entry) {
    const entry = hit.entry;
    const wlHandle = normalizeLaunchpadHandle(entry.x_handle);
    const aliases = new Set<string>(idx.aliasesById.get(entry.id.toLowerCase()) ?? []);
    if (handleClean) aliases.add(handleClean);
    const domains = new Set<string>();
    const wlDomain = normalizeLaunchpadDomain(entry.website);
    if (wlDomain) domains.add(wlDomain);
    if (domainClean) domains.add(domainClean);

    const allChains = Array.from(
      new Set([...entry.chains, ...(input.chains ?? [])].map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)),
    );

    const matchStatus: LaunchpadMatchStatus = !wlHandle && !handleClean
      ? 'missing_handle'
      : hit.matchKind === 'alias' || hit.matchKind === 'domain'
        ? 'watchlist_alias'
        : 'watchlist_direct';

    return {
      canonical_id: entry.id,
      brand_name: entry.name,
      primary_handle: entry.x_handle || String(input.handle || '').trim().replace(/^@+/, ''),
      watchlist_entry: entry,
      match_status: matchStatus,
      aliases: [...aliases],
      domains: [...domains],
      deployments: allChains.map((chain) => ({
        chain,
        status: 'live' as const,
        website: entry.website || String(input.website || '').trim() || undefined,
      })),
    };
  }

  const canonicalId = handleClean ? `lp_${handleClean}` : String(input.id || 'lp_unknown').trim().toLowerCase();
  const chains = Array.from(
    new Set((input.chains ?? []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)),
  );
  const matchStatus: LaunchpadMatchStatus = input.isExcluded
    ? 'excluded'
    : !handleClean
      ? 'missing_handle'
      : input.isVerified === false
        ? 'pending_verification'
        : 'verified_emerging';

  return {
    canonical_id: canonicalId,
    brand_name: String(input.name || input.handle || canonicalId).trim(),
    primary_handle: String(input.handle || '').trim().replace(/^@+/, ''),
    watchlist_entry: null,
    match_status: matchStatus,
    aliases: handleClean ? [handleClean] : [],
    domains: domainClean ? [domainClean] : [],
    deployments: (chains.length > 0 ? chains : ['multi']).map((chain) => ({
      chain,
      status: 'unknown' as const,
      website: String(input.website || '').trim() || undefined,
    })),
  };
}

export interface CoreNominationEvaluation {
  eligible: boolean;
  reason_code: 'top3_active_chain' | 'historical_breakout' | 'mechanism_innovation' | 'none';
  reason_zh: string;
}

export function evaluateCoreTierNomination(input: {
  chainRank?: number | null;
  events30dCount?: number;
  mentions72hScouts?: number;
  knownModesCount?: number;
  isHeadWatchlist?: boolean;
}): CoreNominationEvaluation {
  if (input.isHeadWatchlist || (typeof input.chainRank === 'number' && input.chainRank >= 1 && input.chainRank <= 3)) {
    return {
      eligible: true,
      reason_code: 'top3_active_chain',
      reason_zh: '活跃链内排名前三，符合核心监控提名条件（需人工确认）',
    };
  }
  if ((input.knownModesCount ?? 0) >= 2 || (input.events30dCount ?? 0) >= 2) {
    return {
      eligible: true,
      reason_code: 'mechanism_innovation',
      reason_zh: '具备新发行玩法/机制创新记录，符合核心监控提名条件（需人工确认）',
    };
  }
  if ((input.mentions72hScouts ?? 0) >= 5) {
    return {
      eligible: true,
      reason_code: 'historical_breakout',
      reason_zh: '历史/近期高关注发行平台，符合核心监控提名条件（需人工确认）',
    };
  }
  return {
    eligible: false,
    reason_code: 'none',
    reason_zh: '常规基础巡检，等待更多活跃或创新实证',
  };
}
