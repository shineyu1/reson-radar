/**
 * Declarative All-Chain Launchpad Watchlist — Part 3: RISE & Starknet Chains (Wave 1 Expansion).
 */

import type { LaunchpadWatchlistEntry } from './launchpad-watchlist.js';

export const LAUNCHPAD_ENTRIES_WAVE1_CHAINS: ReadonlyArray<LaunchpadWatchlistEntry> = [
  // ── RISE (3) ─────────────────────────────────────────────────────────────
  {
    id: 'curveball_fun',
    name: 'Curveball',
    chains: ['rise'],
    tier: 'head',
    x_handle: 'curveballdotfun',
    website: 'https://curveball.fun',
    probes: [],
    known_modes: ['Fair Launch Curve'],
    sort_order: 89,
  },
  {
    id: 'fateon_fun',
    name: 'Fateon',
    chains: ['rise'],
    tier: 'standard',
    x_handle: 'Fateondotfun',
    website: 'https://fateon.fun',
    probes: [],
    known_modes: ['RISE Bonding Curve'],
    sort_order: 830,
  },
  {
    id: 'stage0_xyz',
    name: 'Stage0',
    chains: ['rise'],
    tier: 'standard',
    x_handle: 'stage0_',
    website: 'https://stage0.xyz',
    probes: [],
    known_modes: ['Stage0 Launch'],
    sort_order: 840,
  },

  // ── Starknet (3) ─────────────────────────────────────────────────────────
  {
    id: 'launchy_fun',
    name: 'Launchy',
    chains: ['starknet'],
    tier: 'head',
    x_handle: 'StarkLaunchy',
    website: 'https://launchy.fun',
    probes: [],
    known_modes: ['Starknet Fair Launch'],
    sort_order: 87,
  },
  {
    id: 'starkpad_strk',
    name: 'STARKPad',
    chains: ['starknet'],
    tier: 'standard',
    x_handle: 'STARKPad_STRK',
    website: 'https://starkpad.fun',
    probes: [],
    known_modes: ['STRK Launchpad'],
    sort_order: 860,
  },
  {
    id: 'qubyt_fun',
    name: 'Qubyt',
    chains: ['starknet'],
    tier: 'standard',
    x_handle: 'qubytfun',
    website: 'https://qubyt.fun',
    probes: [],
    known_modes: ['Qubyt Curve'],
    sort_order: 870,
  },
];
