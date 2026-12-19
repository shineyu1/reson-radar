/**
 * Wave 2 — 3-Chain Deep Penetration Radar (`zero`, `giwa`, `elysium`, `<270L`).
 * Runs hourly (`chain_deep_pulse_sync`) and via CLI hydration script:
 *  1. Seeds/enriches `chain_rosters` (`giwa`, `zero`, `elysium` hot/6h + verified anchors)
 *  2. Harvests 3-layer insider graph & upserts L1 official + L2 founder/ops into `smart_accounts`
 *  3. Fetches keyless live on-chain pulse (`fetchFocusChainOnchainPulse`) & synthesizes `popular_trend_zh`
 *  4. Persists `chain_onchain_snapshots`
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { ChainRosterRepository, type OfficialAnchors } from '@reson/db';
import {
  fetchFocusChainOnchainPulse,
  harvestChainInsiderGraph,
  type ChainInsiderProjectRow,
  type ChainInsiderTeamMemberRow,
  type ChainOnchainPulseSnapshot,
  type HarvestedInsiderEntry,
} from '@reson/tools';
import {
  FOCUS_WARZONE_SLUGS,
  ensureChainOnchainSnapshotsTable,
  synthesizeChainPopularTrendZh,
} from '../domain/chain-deep-presenter.js';
import { ensureSmartAccountFiveAxisColumns } from './pod1-scout-profile-sync.js';
import { chunkArray, DEFAULT_HANDLE_BATCH_SIZE, yieldToEventLoop } from '../domain/event-loop-yield.js';

export { ensureChainOnchainSnapshotsTable };

export interface ChainDeepRadarDeps {
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
}
export interface ChainDeepRadarSummary {
  chains_synced: string[];
  rosters_updated: number;
  insiders_upserted: number;
  snapshots: Record<string, ChainOnchainPulseSnapshot>;
  errors: string[];
}
interface FocusChainSeedMeta {
  slug: string; displayName: string; displayNameZh: string; chainId: number | null;
  skillFilePath: string; stageKind: 'launch_eve' | 'mainnet_live'; anchors: OfficialAnchors;
}

export const FOCUS_CHAIN_SEED_META: Readonly<Record<string, FocusChainSeedMeta>> = Object.freeze({
  giwa: {
    slug: 'giwa', displayName: 'GIWA', displayNameZh: 'GIWA', chainId: 91342, skillFilePath: 'chains/giwa.md', stageKind: 'launch_eve',
    anchors: { officialSiteUrl: 'https://giwa.io', officialXHandle: 'GIWA_by_Upbit', explorerUrls: ['https://sepolia-explorer.giwa.io'], officialRpcUrls: ['https://sepolia-rpc.giwa.io'], nativeGasSymbol: 'ETH', officialWrappedAssets: [] },
  },
  zero: {
    slug: 'zero', displayName: 'Zero', displayNameZh: 'Zero', chainId: null, skillFilePath: 'chains/zero.md', stageKind: 'launch_eve',
    anchors: { officialSiteUrl: 'https://layerzero.network', officialXHandle: 'LayerZero_Core', explorerUrls: ['https://layerzeroscan.com'], officialRpcUrls: [], nativeGasSymbol: 'ETH', officialWrappedAssets: [] },
  },
  elysium: {
    slug: 'elysium', displayName: 'Elysium', displayNameZh: 'Elysium', chainId: 99901, skillFilePath: 'chains/elysium.md', stageKind: 'mainnet_live',
    anchors: { officialSiteUrl: 'https://elysium.kinetiq.xyz', officialXHandle: 'enter_elysium', explorerUrls: ['https://elyscan.live'], officialRpcUrls: ['https://rpc.elysium.kinetiq.xyz'], nativeGasSymbol: 'HYPE', officialWrappedAssets: [] },
  },
});

const uniqStr = (a: string[] = [], b: string[] = []) => Array.from(new Set([...a, ...b].filter(Boolean)));
const parseArr = (raw: unknown): string[] => {
  try { const a = JSON.parse(String(raw ?? '[]')) as unknown; return Array.isArray(a) ? a.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : []; } catch { return []; }
};

function mergeAnchors(existing: OfficialAnchors | undefined, seed: OfficialAnchors): OfficialAnchors {
  return {
    canonicalBridgeUrl: existing?.canonicalBridgeUrl || seed.canonicalBridgeUrl,
    canonicalBridgeContract: existing?.canonicalBridgeContract || seed.canonicalBridgeContract,
    officialSiteUrl: existing?.officialSiteUrl || seed.officialSiteUrl,
    officialXHandle: existing?.officialXHandle || seed.officialXHandle,
    officialRpcUrls: uniqStr(existing?.officialRpcUrls, seed.officialRpcUrls),
    explorerUrls: uniqStr(existing?.explorerUrls, seed.explorerUrls),
    nativeGasSymbol: existing?.nativeGasSymbol || seed.nativeGasSymbol || 'ETH',
    officialWrappedAssets: existing?.officialWrappedAssets?.length ? existing.officialWrappedAssets : seed.officialWrappedAssets,
  };
}

function upsertInsiderIntoSmartAccounts(intelDb: DatabaseSync, slug: string, entry: HarvestedInsiderEntry, nowIso: string): boolean {
  const handle = entry.handle.trim().toLowerCase();
  if (!handle || isDisabledSmartAccountHandle(handle)) return false;
  const isOfficial = entry.role_axis === 'eco_official';
  const minPower = isOfficial ? 80 : 68;
  const circle = isOfficial ? `${slug}_official` : `${slug}_builders`;
  try {
    const existing = intelDb.prepare(`
      SELECT handle, COALESCE(chain_tags_json, '[]') AS chain_tags_json, COALESCE(scout_power_score, 0) AS scout_power_score,
             COALESCE(owner_customized, 0) AS owner_customized, COALESCE(role_axis, '') AS role_axis
      FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1
    `).get(handle) as Record<string, unknown> | undefined;
    if (existing) {
      const mergedTags = uniqStr(parseArr(existing.chain_tags_json), [slug]);
      const nextPower = Math.max(Number(existing.scout_power_score || 0), minPower);
      const nextRole = Number(existing.owner_customized || 0) === 1 && String(existing.role_axis || '').trim() ? String(existing.role_axis) : entry.role_axis;
      intelDb.prepare(`
        UPDATE smart_accounts
        SET status = CASE WHEN status IN ('rejected','demoted') THEN status ELSE 'active' END,
            chain_tags_json = ?, role_axis = ?, scout_power_score = ?,
            social_circle = CASE WHEN COALESCE(social_circle, '') = '' THEN ? ELSE social_circle END, updated_at = ?
        WHERE handle = ?
      `).run(JSON.stringify(mergedTags), nextRole, nextPower, circle, nowIso, String(existing.handle));
      return true;
    }
    intelDb.prepare(`
      INSERT INTO smart_accounts (
        handle, display_name, status, role, tier, weight, pinned_immune, entity_type, ecosystem_slug, cluster_tag,
        role_axis, chain_tags_json, play_tags_json, social_circle, scout_power_score, hygiene_tier, owner_customized, created_at, updated_at
      ) VALUES (?, ?, 'active', 'scout', 'A', ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'normal', 0, ?, ?)
    `).run(handle, entry.display_name || `@${handle}`, isOfficial ? 9.0 : 7.5, isOfficial ? 1 : 0, isOfficial ? 'chain_official' : 'founder_builder', slug, circle, entry.role_axis, JSON.stringify([slug]), circle, minPower, nowIso, nowIso);
    return true;
  } catch { return false; }
}

export async function syncFocusChainDeepRadarOnce(
  deps: ChainDeepRadarDeps,
  opts: { slugs?: string[]; tvlMap?: Record<string, { tvlUsd: number; tvlLabel?: string }> } = {},
): Promise<ChainDeepRadarSummary> {
  const { intelDb } = deps;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const nowIso = new Date(nowFn()).toISOString();
  const targetSlugs = (opts.slugs?.length ? opts.slugs : [...FOCUS_WARZONE_SLUGS]).map((s) => s.trim().toLowerCase()).filter(Boolean);

  ensureChainOnchainSnapshotsTable(intelDb);
  ensureSmartAccountFiveAxisColumns(intelDb);
  const rosterRepo = new ChainRosterRepository(intelDb);
  const summary: ChainDeepRadarSummary = { chains_synced: [], rosters_updated: 0, insiders_upserted: 0, snapshots: {}, errors: [] };

  const upsertSnapStmt = intelDb.prepare(`
    INSERT INTO chain_onchain_snapshots (
      chain_slug, stage_kind, stage_label_zh, tvl_usd, tvl_label, tvl_change_7d_pct, tx_24h, tx_24h_label, tx_change_7d_pct,
      total_wallets, wallets_label, latest_block, ignition_score, ignition_tier, ignition_label_zh, ignition_reason_zh,
      popular_trend_zh, l2_founder_ops_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chain_slug) DO UPDATE SET
      stage_kind = excluded.stage_kind, stage_label_zh = excluded.stage_label_zh, tvl_usd = excluded.tvl_usd,
      tvl_label = excluded.tvl_label, tvl_change_7d_pct = excluded.tvl_change_7d_pct, tx_24h = excluded.tx_24h,
      tx_24h_label = excluded.tx_24h_label, tx_change_7d_pct = excluded.tx_change_7d_pct, total_wallets = excluded.total_wallets,
      wallets_label = excluded.wallets_label, latest_block = excluded.latest_block, ignition_score = excluded.ignition_score,
      ignition_tier = excluded.ignition_tier, ignition_label_zh = excluded.ignition_label_zh, ignition_reason_zh = excluded.ignition_reason_zh,
      popular_trend_zh = excluded.popular_trend_zh, l2_founder_ops_json = excluded.l2_founder_ops_json, updated_at = excluded.updated_at
  `);

  for (const slug of targetSlugs) {
    try {
      const seed = FOCUS_CHAIN_SEED_META[slug];
      const existingRoster = rosterRepo.getRoster(slug);
      const rawProjects = intelDb.prepare(`
        SELECT handle, display_name, grade, pool_tier, signal_score, sector_narrative, current_followers, first_seen_followers,
               followers_24h_pct, followers_24h_delta, one_liner_zh, one_liner_en, profile_json
        FROM projects WHERE LOWER(chain_slug) = ? AND pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) != 'REJECT'
      `).all(slug) as Array<Record<string, unknown>>;

      const harvesterProjects: ChainInsiderProjectRow[] = rawProjects.map((r) => {
        let bio = '';
        try { const pj = JSON.parse(String(r.profile_json || '{}')) as { bio?: string; description?: string }; bio = String(pj.bio || pj.description || ''); } catch { /* ignore */ }
        return {
          handle: String(r.handle || ''), display_name: String(r.display_name || ''), grade: String(r.grade || ''),
          pool_tier: String(r.pool_tier || ''), signal_score: Number(r.signal_score || 0),
          current_followers: Number(r.current_followers ?? r.first_seen_followers ?? 0),
          bio, one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''),
        };
      });

      let teamMembers: ChainInsiderTeamMemberRow[] = [];
      try {
        teamMembers = (intelDb.prepare(`
          SELECT m.project_handle, m.person_handle AS member_handle, m.display_name, m.role, m.role_label_zh, m.confidence
          FROM project_team_members m INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
          WHERE LOWER(p.chain_slug) = ? AND p.pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(p.grade, '')) != 'REJECT'
        `).all(slug) as unknown as ChainInsiderTeamMemberRow[]).filter((m) => !String(m.member_handle || '').trim().toLowerCase().startsWith('xn--'));
      } catch { /* ignore minimal schema */ }

      const harvested = harvestChainInsiderGraph({
        chainSlug: slug, projects: harvesterProjects, teamMembers,
        existingRoster: existingRoster ? { l1_official_handles: existingRoster.l1OfficialHandles, l2_protocol_handles: existingRoster.l2ProtocolHandles, l3_hunter_handles: existingRoster.l3HunterHandles } : null,
      });

      if (seed || existingRoster) {
        rosterRepo.upsertRoster({
          slug, displayName: seed?.displayName || existingRoster?.displayName || slug.toUpperCase(),
          displayNameZh: seed?.displayNameZh || existingRoster?.displayNameZh || slug.toUpperCase(),
          chainId: seed?.chainId ?? existingRoster?.chainId ?? null, heatTier: seed ? 'hot' : existingRoster?.heatTier ?? 'warm',
          patrolIntervalHours: seed ? 6 : existingRoster?.patrolIntervalHours ?? 12, status: 'active',
          skillFilePath: seed?.skillFilePath || existingRoster?.skillFilePath || `chains/${slug}.md`,
          l1OfficialHandles: harvested.l1OfficialHandles, l2ProtocolHandles: harvested.l2ProtocolHandles,
          l3HunterHandles: harvested.l3HunterHandles,
          officialAnchors: seed ? mergeAnchors(existingRoster?.officialAnchors, seed.anchors) : existingRoster?.officialAnchors, nowIso,
        });
        summary.rosters_updated += 1;
      }

      for (let i = 0; i < harvested.smartAccountCandidates.length; i += 1) {
        if (upsertInsiderIntoSmartAccounts(intelDb, slug, harvested.smartAccountCandidates[i]!, nowIso)) summary.insiders_upserted += 1;
        if ((i + 1) % 25 === 0) await yieldToEventLoop();
      }

      const curatedProjs = rawProjects.filter((p) => ['featured', 'tracked'].includes(String(p.pool_tier || '').toLowerCase()) && ['S', 'A'].includes(String(p.grade || '').toUpperCase()));
      const curatedHandles = Array.from(new Set(curatedProjs.map((p) => String(p.handle || '').toLowerCase()).filter(Boolean)));
      const cutoff7dIso = new Date(nowFn() - 7 * 86_400_000).toISOString();
      const cutoff72hIso = new Date(nowFn() - 72 * 3_600_000).toISOString();
      const warmSet = new Set<string>();
      for (const batch of chunkArray(curatedHandles, DEFAULT_HANDLE_BATCH_SIZE)) {
        const ph = batch.map(() => '?').join(',');
        for (const e of intelDb.prepare(`SELECT DISTINCT LOWER(target_handle) AS h FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph}) AND first_seen_at >= ?`).all(...batch, cutoff7dIso) as Array<{ h?: string }>) {
          if (e.h) warmSet.add(e.h);
        }
        for (const s of intelDb.prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM signal_pool WHERE LOWER(project_handle) IN (${ph}) AND certainty IN ('confirmed_actionable','uncertain_teaser') AND pool_status != 'dismissed' AND event_occurred_at >= ?`).all(...batch, cutoff72hIso) as Array<{ h?: string }>) {
          if (s.h) warmSet.add(s.h);
        }
        await yieldToEventLoop();
      }
      const surging24hCount = curatedProjs.filter((p) => warmSet.has(String(p.handle || '').toLowerCase())).length;

      const chainActiveHandles = Array.from(new Set(
        (intelDb.prepare(`SELECT LOWER(handle) AS h FROM projects WHERE LOWER(chain_slug) = ? AND pool_tier NOT IN ('dropped', 'archived')`).all(slug) as Array<{ h?: string }>)
          .map((r) => String(r.h || '').trim()).filter(Boolean),
      ));
      let smartEndorsementsCount = 0;
      let upcomingMilestonesCount = 0;
      for (const batch of chunkArray(chainActiveHandles, DEFAULT_HANDLE_BATCH_SIZE)) {
        const ph = batch.map(() => '?').join(',');
        smartEndorsementsCount += Number((intelDb.prepare(
          `SELECT COUNT(DISTINCT entity_handle || ':' || LOWER(target_handle)) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph})`,
        ).get(...batch) as { cnt?: number } | undefined)?.cnt || 0);
        upcomingMilestonesCount += Number((intelDb.prepare(
          `SELECT COUNT(*) AS cnt FROM project_milestones WHERE LOWER(project_handle) IN (${ph}) AND LOWER(COALESCE(status, '')) IN ('upcoming', 'ongoing', 'live')`,
        ).get(...batch) as { cnt?: number } | undefined)?.cnt || 0);
        await yieldToEventLoop();
      }

      const popularTrendZh = synthesizeChainPopularTrendZh({
        slug, chainName: seed?.displayNameZh || existingRoster?.displayNameZh || slug.toUpperCase(),
        stageKind: seed?.stageKind ?? 'mainnet_live',
        projects: curatedProjs.map((p) => ({ display_name: String(p.display_name || p.handle || ''), handle: String(p.handle || ''), sector: String(p.sector_narrative || ''), grade: String(p.grade || '').toUpperCase() })),
      });
      const pulse = await fetchFocusChainOnchainPulse(slug, {
        fetchFn: deps.fetchFn, nowFn, curatedCount: curatedProjs.length, surging24hCount,
        smartEndorsementsCount, upcomingMilestonesCount, popularTrendZh, tvlMap: opts.tvlMap,
      });
      const publicFounders = harvested.l2FounderOps
        .filter((e) => !String(e.handle || '').trim().toLowerCase().startsWith('xn--'))
        .map((e) => ({ handle: e.handle, display_name: e.display_name, role_label_zh: e.role_label_zh, ...(e.project_handle ? { project_handle: e.project_handle } : {}) }));

      upsertSnapStmt.run(
        slug, pulse.stage_kind, pulse.stage_label_zh, pulse.tvl_usd, pulse.tvl_label, pulse.tvl_change_7d_pct,
        pulse.tx_24h, pulse.tx_24h_label, pulse.tx_change_7d_pct, pulse.total_wallets, pulse.wallets_label,
        pulse.latest_block, pulse.ignition_score, pulse.ignition_tier, pulse.ignition_label_zh,
        pulse.ignition_reason_zh, pulse.popular_trend_zh, JSON.stringify(publicFounders), pulse.updated_at,
      );
      summary.snapshots[slug] = pulse;
      summary.chains_synced.push(slug);
    } catch (err) {
      summary.errors.push(`${slug}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await yieldToEventLoop();
  }
  return summary;
}
