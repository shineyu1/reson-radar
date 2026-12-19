/**
 * Curated High-SNR Early-Bird Smart Accounts Pack (Open-Source Template).
 * Single Source of Truth (SSOT) consumed by:
 * - `@reson/tools` `computeScoutPowerScore` (curated cold-start score floor)
 * - `@reson/server` `syncCuratedEarlyBirdHunters` (idempotent boot/deploy DB sync)
 *
 * The open-source release intentionally ships with an empty curated list so no private
 * hunter evaluations are exposed. Self-hosted deployments can add their own entries below
 * or import smart accounts directly into `intel.db: smart_accounts`.
 */

export interface CuratedSmartAccountSeed {
  readonly handle: string;
  readonly displayName: string;
  readonly role: 'core_hunter' | 'scout';
  readonly tier: 'S' | 'A';
  readonly minPowerScore: number;
  readonly pinnedImmune: boolean;
  readonly entityType: 'community_hunter';
  readonly roleAxis: 'roaming_hunter';
  readonly socialCircle: 'en_ct_alpha' | 'cn_hunter_circle';
  readonly ecosystemSlug: 'bitcoin_eco' | 'ethereum';
  readonly clusterTag: 'btc_ordinals_runes' | 'eth_freemint_nft';
  readonly chainTags: readonly string[];
  readonly playTags: readonly string[];
  readonly backgroundNote: string;
  readonly round: string;
}

/**
 * Add your own curated early-bird hunters here (kept empty by default in OSS release):
 *
 * Example entry:
 * {
 *   handle: 'example_early_hunter',
 *   displayName: 'Example Hunter',
 *   role: 'core_hunter',
 *   tier: 'S',
 *   minPowerScore: 80,
 *   pinnedImmune: true,
 *   entityType: 'community_hunter',
 *   roleAxis: 'roaming_hunter',
 *   socialCircle: 'en_ct_alpha',
 *   ecosystemSlug: 'ethereum',
 *   clusterTag: 'eth_freemint_nft',
 *   chainTags: ['eth_l2'],
 *   playTags: ['free_mint_wl', 'launchpad_snipe'],
 *   backgroundNote: 'Custom curated early-bird signal source.',
 *   round: 'custom_curated',
 * }
 */
export const CURATED_EARLY_BIRD_HUNTERS: readonly CuratedSmartAccountSeed[] = Object.freeze([]);

export const CURATED_EARLY_BIRD_MAP: ReadonlyMap<string, CuratedSmartAccountSeed> = new Map(
  CURATED_EARLY_BIRD_HUNTERS.map((s) => [s.handle.toLowerCase(), s]),
);

export const CURATED_EARLY_BIRD_HANDLES: ReadonlySet<string> = new Set(CURATED_EARLY_BIRD_MAP.keys());

export const OWNER_DISABLED_SIGNAL_SOURCE_REASON = 'owner_disabled_signal_source';

/**
 * Explicitly disabled X signal-source handles (SSOT).
 * Soft-disabled on boot (`status = 'rejected'`, `pinned_immune = 0`, `radar_tier = 'vault_only'`, zero DELETE),
 * never re-activated by seed sync / pinning / radar allocation, and excluded from active polling & UI backing lists.
 */
export const DISABLED_SMART_ACCOUNT_HANDLES: ReadonlySet<string> = new Set([
  'defillama',
]);

export function isDisabledSmartAccountHandle(rawHandle: string | null | undefined): boolean {
  const clean = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  return Boolean(clean && DISABLED_SMART_ACCOUNT_HANDLES.has(clean));
}
