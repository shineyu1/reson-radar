/**
 * Declarative All-Chain Launchpad Watchlist SSOT (Types, Chain Facets & Query Helpers).
 * Covers 11 mainstream & emerging chains with tiered declarative ordering (NO DefiLlama ranking).
 */

import { LAUNCHPAD_ENTRIES_MAJOR } from './launchpad-watchlist-entries.js';
import { LAUNCHPAD_ENTRIES_EVM } from './launchpad-watchlist-entries-evm.js';
import { LAUNCHPAD_ENTRIES_EMERGING } from './launchpad-watchlist-entries-2.js';
import { LAUNCHPAD_ENTRIES_WAVE1_CHAINS } from './launchpad-watchlist-entries-3.js';

export type LaunchpadChainSlug =
  | 'solana'
  | 'bsc'
  | 'elysium'
  | 'robinhood'
  | 'base'
  | 'ethereum'
  | 'monad'
  | 'xlayer'
  | 'arc'
  | 'hyperevm'
  | 'megaeth'
  | 'starknet'
  | 'rise';

export type LaunchpadTier = 'head' | 'standard';

export type LaunchpadProbeKind =
  | 'flap_apps_api'
  | 'four_template_api'
  | 'four_config_api'
  | 'gang_config_api'
  | 'llms_txt'
  | 'sitemap_xml'
  | 'json_keys'
  | 'github_releases';

export interface LaunchpadProbeConfig {
  key: string;
  kind: LaunchpadProbeKind;
  label: string;
  url: string;
  method?: 'GET' | 'POST';
  body?: Record<string, unknown>;
}

export interface LaunchpadWatchlistEntry {
  id: string;
  name: string;
  chains: LaunchpadChainSlug[];
  tier: LaunchpadTier;
  x_handle: string;
  founder_handles?: string[];
  website: string;
  github_org?: string;
  probes: LaunchpadProbeConfig[];
  known_modes: string[];
  sort_order: number;
}

export interface LaunchpadChainMeta {
  slug: LaunchpadChainSlug;
  label: string;
  short_label: string;
}

export const LAUNCHPAD_CHAINS: ReadonlyArray<LaunchpadChainMeta> = [
  { slug: 'solana', label: 'Solana', short_label: 'SOL' },
  { slug: 'bsc', label: 'BNB Chain', short_label: 'BSC' },
  { slug: 'elysium', label: 'Elysium', short_label: 'ELY' },
  { slug: 'robinhood', label: 'Robinhood Chain', short_label: 'HOOD' },
  { slug: 'base', label: 'Base', short_label: 'BASE' },
  { slug: 'ethereum', label: 'Ethereum', short_label: 'ETH' },
  { slug: 'monad', label: 'Monad', short_label: 'MON' },
  { slug: 'xlayer', label: 'X Layer', short_label: 'XLAYER' },
  { slug: 'arc', label: 'Arc', short_label: 'ARC' },
  { slug: 'hyperevm', label: 'HyperEVM', short_label: 'HYPE' },
  { slug: 'megaeth', label: 'MegaETH', short_label: 'MEGA' },
  { slug: 'starknet', label: 'Starknet', short_label: 'STRK' },
  { slug: 'rise', label: 'RISE', short_label: 'RISE' },
] as const;

const CHAIN_META_MAP = new Map<LaunchpadChainSlug, LaunchpadChainMeta>(
  LAUNCHPAD_CHAINS.map((c) => [c.slug, c]),
);

export const LAUNCHPAD_WATCHLIST: ReadonlyArray<LaunchpadWatchlistEntry> = [
  ...LAUNCHPAD_ENTRIES_MAJOR,
  ...LAUNCHPAD_ENTRIES_EVM,
  ...LAUNCHPAD_ENTRIES_EMERGING,
  ...LAUNCHPAD_ENTRIES_WAVE1_CHAINS,
].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

const WATCHLIST_BY_ID = new Map<string, LaunchpadWatchlistEntry>(
  LAUNCHPAD_WATCHLIST.map((entry) => [entry.id, entry]),
);

export function isValidLaunchpadChain(slug: string): slug is LaunchpadChainSlug {
  return CHAIN_META_MAP.has(slug.trim().toLowerCase() as LaunchpadChainSlug);
}

export function getLaunchpadChainLabel(slug: LaunchpadChainSlug): string {
  return CHAIN_META_MAP.get(slug)?.label ?? slug;
}

export function getLaunchpadById(id: string): LaunchpadWatchlistEntry | null {
  const key = String(id || '').trim().toLowerCase();
  return WATCHLIST_BY_ID.get(key) ?? null;
}

export function listLaunchpadsByChain(chain: LaunchpadChainSlug | 'all'): LaunchpadWatchlistEntry[] {
  if (chain === 'all') return [...LAUNCHPAD_WATCHLIST];
  return LAUNCHPAD_WATCHLIST.filter((entry) => entry.chains.includes(chain));
}
