import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DISABLED_SMART_ACCOUNT_HANDLES,
  OWNER_DISABLED_SIGNAL_SOURCE_REASON,
  isDisabledSmartAccountHandle,
} from '@reson/core';
import { openDualDatabases, runV3BackfillSmartAccountRolesMigration } from '@reson/db';
import { syncCuratedEarlyBirdHunters } from '../apps/server/src/agent-loop/curated-smart-accounts-sync.js';
import {
  isDefiLlamaNewProtocolDiscoveryEnabled,
  runDefiLlamaNewProtocolsOnce,
} from '../apps/server/src/agent-loop/defillama-faucet.js';
import { selectScoutAccountsForScan } from '../apps/server/src/agent-loop/discovery-faucets-helpers.js';
import { evaluateTargetCrossCircleResonance } from '../apps/server/src/agent-loop/follow-delta-resonance.js';
import { syncPinnedFoundersAndEcosystemStaff } from '../apps/server/src/agent-loop/insider-pinning-sync.js';
import {
  assignActiveRadarTiers,
  assignActiveRadarTiersAsync,
  enforceDisabledSmartAccountsOnce,
} from '../apps/server/src/agent-loop/radar-tier-allocator.js';
import {
  addManualSmartAccount,
  ensurePod1SmartAccountSchema,
  selectFollowDeltaAccounts,
} from '../apps/server/src/agent-loop/smart-money-lifecycle.js';
import { buildSmartBackingBreakdown } from '../apps/server/src/domain/project-backing-breakdown.js';
import { loadWave13ListContext } from '../apps/server/src/domain/project-discover-wave13-loader.js';
import { loadDewateredEndorsements } from '../apps/server/src/domain/project-monitoring-state.js';
import { loadLiveEndorsementsByHandles } from '../apps/server/src/domain/tracking-export.js';
import { buildV3InspectorDto } from '../apps/server/src/domain/v3-inspector-presenter.js';
import { loadV3ListEnrichmentContext } from '../apps/server/src/domain/v3-list-context.js';
import type { ProjectRow } from '../apps/server/src/domain/project-types.js';

const NOW_ISO = '2026-12-19T08:15:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function seedLegacyDefiLlamaAndActiveHunter(intelDb: ReturnType<typeof openDualDatabases>['intelDb']): void {
  ensurePod1SmartAccountSchema(intelDb);

  intelDb
    .prepare(
      `INSERT INTO smart_accounts (
        handle, display_name, status, role, tier, weight, scout_power_score, watcher_quality_score,
        pinned_immune, entity_type, role_axis, org_or_title, bio, radar_tier, radar_manual_override,
        web3_purity, owner_customized, following_count, hit_count, created_at, updated_at
      ) VALUES (
        'defillama', 'DefiLlama.com', 'active', 'scout', 'S', 90, 90, 90,
        1, 'community_hunter', 'roaming_hunter', '全链TVL数据平台', 'Open and transparent DeFi TVL analytics',
        'elite_hunter', 1, 1, 1, 320, 12, ?, ?
      )`,
    )
    .run(NOW_ISO, NOW_ISO);

  intelDb
    .prepare(
      `INSERT INTO compounding_source_scores (
        handle, pinned_immune, sample_count, early_hits, wilson_lower_95, noise_ratio, avg_lead_hours, status, computed_at
      ) VALUES ('defillama', 1, 20, 12, 0.45, 0.1, 12, 'active', ?)`,
    )
    .run(NOW_ISO);

  intelDb
    .prepare(
      `INSERT INTO smart_accounts (
        handle, display_name, status, role, tier, weight, scout_power_score, watcher_quality_score,
        pinned_immune, entity_type, role_axis, org_or_title, bio, radar_tier, radar_manual_override,
        web3_purity, owner_customized, following_count, hit_count, created_at, updated_at
      ) VALUES (
        'real_early_hunter', 'RealHunter', 'active', 'core_hunter', 'S', 88, 88, 88,
        1, 'community_hunter', 'roaming_hunter', '链上打新实战猎手', 'Web3 early testnet & launchpad hunter',
        'elite_hunter', 0, 1, 1, 180, 10, ?, ?
      )`,
    )
    .run(NOW_ISO, NOW_ISO);
}

test('132-1: SSOT marks @defillama disabled and soft-disables existing DB rows idempotently without physical delete', async () => {
  assert.ok(DISABLED_SMART_ACCOUNT_HANDLES.has('defillama'));
  assert.equal(isDisabledSmartAccountHandle('defillama'), true);
  assert.equal(isDisabledSmartAccountHandle('@DefiLlama'), true);
  assert.equal(isDisabledSmartAccountHandle('real_early_hunter'), false);

  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedLegacyDefiLlamaAndActiveHunter(dual.intelDb);

    // First pass: soft-disables existing active/pinned/manual-override row without deleting it
    const first = enforceDisabledSmartAccountsOnce(dual.intelDb, NOW_ISO);
    assert.equal(first.disabledCount, 1);
    assert.deepEqual(first.disabledHandles, ['defillama']);
    assert.equal(first.scoreRowsUpdated, 1);

    const row = dual.intelDb
      .prepare(
        `SELECT handle, status, pinned_immune, radar_tier, radar_manual_override, demote_reason, demoted_at
         FROM smart_accounts WHERE LOWER(handle) = 'defillama'`,
      )
      .get() as Record<string, unknown> | undefined;
    assert.ok(row, 'Historical smart_accounts row must be preserved (zero DELETE)');
    assert.equal(row.status, 'rejected');
    assert.equal(row.pinned_immune, 0);
    assert.equal(row.radar_tier, 'vault_only');
    assert.equal(row.radar_manual_override, 0);
    assert.equal(row.demote_reason, OWNER_DISABLED_SIGNAL_SOURCE_REASON);
    assert.equal(row.demoted_at, NOW_ISO);

    const css = dual.intelDb
      .prepare(`SELECT status, pinned_immune FROM compounding_source_scores WHERE LOWER(handle) = 'defillama'`)
      .get() as { status?: string; pinned_immune?: number } | undefined;
    assert.equal(css?.status, 'rejected');
    assert.equal(css?.pinned_immune, 0);

    // Second pass: strictly idempotent (zero writes)
    const second = enforceDisabledSmartAccountsOnce(dual.intelDb, NOW_ISO);
    assert.equal(second.disabledCount, 0);
    assert.equal(second.scoreRowsUpdated, 0);

    // Periodic radar allocation & insider pinning sync never revive or re-pin @defillama
    syncPinnedFoundersAndEcosystemStaff(dual.intelDb, NOW_ISO);
    const tierSync = assignActiveRadarTiers(dual.intelDb, NOW_MS);
    assert.ok(tierSync.vault_only_total >= 1);
    await assignActiveRadarTiersAsync(dual.intelDb, NOW_MS);

    const afterRadar = dual.intelDb
      .prepare(`SELECT status, pinned_immune, radar_tier FROM smart_accounts WHERE LOWER(handle) = 'defillama'`)
      .get() as { status?: string; pinned_immune?: number; radar_tier?: string };
    assert.equal(afterRadar.status, 'rejected');
    assert.equal(afterRadar.pinned_immune, 0);
    assert.equal(afterRadar.radar_tier, 'vault_only');
  } finally {
    dual.close();
  }
});

test('132-2: seed sync, V3 migration, manual add, and active follow/tweet scanners never activate or poll @defillama', () => {
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedLegacyDefiLlamaAndActiveHunter(dual.intelDb);

    // Even BEFORE boot cleanup runs, scanners immediately exclude @defillama
    const followBatchBefore = selectFollowDeltaAccounts(dual.intelDb, 20, NOW_MS).map((r) => r.handle.toLowerCase());
    assert.ok(!followBatchBefore.includes('defillama'));
    assert.ok(followBatchBefore.includes('real_early_hunter'));

    const tweetBatchBefore = selectScoutAccountsForScan(dual.intelDb, 20, NOW_MS).map((r) => r.handle.toLowerCase());
    assert.ok(!tweetBatchBefore.includes('defillama'));
    assert.ok(tweetBatchBefore.includes('real_early_hunter'));

    // Manual add rejects @defillama
    assert.throws(() => addManualSmartAccount(dual.intelDb, { handle: '@DefiLlama' }, NOW_ISO));

    // Even if passed directly in a curated seed list, syncCuratedEarlyBirdHunters skips @defillama
    const syncRes = syncCuratedEarlyBirdHunters(dual.intelDb, NOW_ISO, [
      {
        handle: 'defillama',
        displayName: 'DefiLlama.com',
        role: 'core_hunter',
        tier: 'S',
        minPowerScore: 90,
        pinnedImmune: true,
        entityType: 'community_hunter',
        roleAxis: 'roaming_hunter',
        socialCircle: 'en_ct_alpha',
        ecosystemSlug: 'ethereum',
        clusterTag: 'eth_freemint_nft',
        chainTags: ['eth_l2'],
        playTags: ['launchpad_snipe'],
        backgroundNote: 'should be skipped',
        round: 'test',
      },
    ]);
    assert.equal(syncRes.inserted, 0);
    assert.equal(syncRes.updated, 0);
    assert.deepEqual(syncRes.skippedRejectedHandles, ['defillama']);

    // Even if DB row were 'paused' with high hits, V3 migration never unpauses @defillama
    dual.intelDb
      .prepare(`UPDATE smart_accounts SET status = 'paused', pinned_immune = 0 WHERE LOWER(handle) = 'defillama'`)
      .run();
    const mig = runV3BackfillSmartAccountRolesMigration(dual.intelDb, NOW_MS);
    assert.ok(!mig.unpaused_hunters.includes('defillama'));

    // Boot soft-disable seals it cleanly
    enforceDisabledSmartAccountsOnce(dual.intelDb, NOW_ISO);
    const followBatchAfter = selectFollowDeltaAccounts(dual.intelDb, 20, NOW_MS).map((r) => r.handle.toLowerCase());
    const tweetBatchAfter = selectScoutAccountsForScan(dual.intelDb, 20, NOW_MS).map((r) => r.handle.toLowerCase());
    assert.ok(!followBatchAfter.includes('defillama'));
    assert.ok(!tweetBatchAfter.includes('defillama'));
  } finally {
    dual.close();
  }
});

test('132-3: @defillama is completely excluded from detail-page backing breakdown, inspector, list endorsements, and resonance', () => {
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedLegacyDefiLlamaAndActiveHunter(dual.intelDb);
    enforceDisabledSmartAccountsOnce(dual.intelDb, NOW_ISO);

    // Seed a project whose first_discoverer='defillama' AND has historical endorsement_edges + scout_mentions from defillama
    dual.intelDb
      .prepare(
        `INSERT INTO projects (
          handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label,
          one_liner_zh, one_liner_en, website_url, first_discoverer, first_seen_at, version, created_at, updated_at
        ) VALUES (
          'alpha_proto', 'AlphaProto', 'featured', 'A', 'new_project', 'base', 'Base',
          'Base 生态早期去中心化协议，测试网已开放。', 'Early Base protocol with open testnet.',
          'https://alphaproto.xyz', 'defillama', ?, 1, ?, ?
        )`,
      )
      .run(NOW_ISO, NOW_ISO, NOW_ISO);

    dual.intelDb
      .prepare(
        `INSERT INTO endorsement_edges (
          entity_handle, target_handle, discovery_mode, source, source_type, first_seen_at, last_seen_at
        ) VALUES ('defillama', 'alpha_proto', 'live_delta', 'following_sync', 'twitter_follow', ?, ?)`,
      )
      .run(NOW_ISO, NOW_ISO);

    dual.intelDb
      .prepare(
        `INSERT INTO endorsement_edges (
          entity_handle, target_handle, discovery_mode, source, source_type, first_seen_at, last_seen_at
        ) VALUES ('real_early_hunter', 'alpha_proto', 'live_delta', 'following_sync', 'twitter_follow', ?, ?)`,
      )
      .run(NOW_ISO, NOW_ISO);

    // 1. Detail page backing breakdown (Owner + Non-Owner)
    const ownerBacking = buildSmartBackingBreakdown(dual.intelDb, 'alpha_proto', 'defillama', true);
    assert.equal(ownerBacking.total_count, 1);
    assert.equal(ownerBacking.grouped_counts.hunter_count, 1);
    assert.equal(ownerBacking.role_counts.community_hunter, 1);
    assert.deepEqual(ownerBacking.owner_scouts?.map((s) => s.handle), ['real_early_hunter']);
    assert.ok(!ownerBacking.owner_scouts?.some((s) => s.handle.toLowerCase() === 'defillama'));

    const publicBacking = buildSmartBackingBreakdown(dual.intelDb, 'alpha_proto', 'defillama', false);
    assert.equal(publicBacking.total_count, 1);
    assert.equal(publicBacking.private_hunter_count, 1);
    assert.equal(publicBacking.owner_scouts, null);

    // Project discovered ONLY by defillama (no other scouts) must show 0 hunters
    const soloBacking = buildSmartBackingBreakdown(dual.intelDb, 'solo_defillama_proj', 'defillama', true);
    assert.equal(soloBacking.total_count, 0);
    assert.equal(soloBacking.grouped_counts.hunter_count, 0);
    assert.deepEqual(soloBacking.owner_scouts, []);

    // 2. Dewatered endorsements count
    const dewatered = loadDewateredEndorsements(dual.intelDb, 'alpha_proto', NOW_MS, 'defillama');
    assert.equal(dewatered.total, 1);
    assert.equal(dewatered.s_count, 1);

    // 3. V3 Inspector who_first_found
    const projectRow = dual.intelDb
      .prepare(`SELECT * FROM projects WHERE LOWER(handle) = 'alpha_proto' LIMIT 1`)
      .get() as unknown as ProjectRow;
    const inspector = buildV3InspectorDto(dual.intelDb, projectRow, { nowMs: NOW_MS, isOwner: true, smartMoneyCount: 1 });
    assert.equal(inspector.who_first_found.independent_signal_count, 1);
    assert.equal(inspector.who_first_found.first_hunter_handle, 'real_early_hunter');
    assert.ok(!inspector.who_first_found.items.some((i) => i.handle.toLowerCase() === 'defillama'));

    // 4. List live endorsements & V3/Wave13 list contexts
    const liveEndorsements = loadLiveEndorsementsByHandles(
      dual.intelDb,
      [{ handle: 'alpha_proto', first_discoverer: 'defillama', endorsement_summary_json: '{}' }],
      { isOwner: true },
    ).get('alpha_proto');
    assert.equal(liveEndorsements?.total, 1);
    assert.ok(!liveEndorsements?.avatar_stack.some((a) => a.handle?.toLowerCase() === 'defillama'));

    const v3Ctx = loadV3ListEnrichmentContext(dual.intelDb, NOW_MS, ['alpha_proto']);
    assert.equal(v3Ctx.independentSignalCountByHandle.get('alpha_proto'), 1);

    const w13Ctx = loadWave13ListContext(dual.intelDb, NOW_MS, ['alpha_proto']);
    assert.equal(w13Ctx.totalSmartMap.get('alpha_proto'), 1);

    // 5. Cross-circle resonance evaluator ignores defillama edge
    const res = evaluateTargetCrossCircleResonance(dual.intelDb, 'alpha_proto', { followers: 500 }, new Map(), NOW_MS);
    assert.equal(res.tier.nonWateryCount, 1);
  } finally {
    dual.close();
  }
});

test('132-4: defillama-faucet disables api.llama.fi/protocols discovery by default while preserving RootData raises & chain auto-seeding', async () => {
  assert.equal(isDefiLlamaNewProtocolDiscoveryEnabled({}), false);
  assert.equal(isDefiLlamaNewProtocolDiscoveryEnabled({ DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED: '0' }), false);
  assert.equal(isDefiLlamaNewProtocolDiscoveryEnabled({ DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED: '1' }), true);

  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    // Seed 2 existing projects on an unregistered chain so autoSeedDiscoveredChainRosters has real work to do
    for (const h of ['novachain_dex', 'novachain_lend']) {
      dual.intelDb
        .prepare(
          `INSERT INTO projects (
            handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label,
            one_liner_zh, one_liner_en, first_seen_at, version, created_at, updated_at
          ) VALUES (?, ?, 'observation', 'B', 'new_project', 'novachain', 'NovaChain', '测试', 'Test', ?, 1, ?, ?)`,
        )
        .run(h, h, NOW_ISO, NOW_ISO, NOW_ISO);
    }

    const rootDataHtml = `
      <div class="tgme_widget_message_wrap" data-post="RootDataLabs/9001">
        <div class="tgme_widget_message_text">
          [New Fundraising] OrbitPerp Completes $6M Seed Round led by Paradigm on Monad. Official: https://x.com/orbitperp_xyz
        </div>
      </div>
    `;
    const llamaProtocolsPayload = [
      {
        name: 'LlamaNewDex',
        twitter: 'llamanewdex_fi',
        url: 'https://llamanewdex.fi',
        chain: 'Base',
        category: 'Dexes',
        listedAt: Math.floor((NOW_MS - 2 * 86_400_000) / 1000),
        tvl: 120_000,
        change_7d: 85,
      },
    ];

    const requestedUrls: string[] = [];
    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('api.llama.fi/protocols')) {
        return new Response(JSON.stringify(llamaProtocolsPayload), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('t.me/s/RootDataLabs')) {
        return new Response(rootDataHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('not found', { status: 404 });
    };

    // 1. Default mode (env flag unset): api.llama.fi/protocols MUST NOT be called or discovered
    const defaultRes = await runDefiLlamaNewProtocolsOnce({
      intelDb: dual.intelDb,
      env: {},
      fetchFn: mockFetch,
      nowFn: () => NOW_MS,
      maxEnqueue: 5,
    });

    assert.ok(
      !requestedUrls.some((u) => u.includes('api.llama.fi/protocols')),
      'api.llama.fi/protocols must not be fetched when DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED is unset',
    );
    assert.ok(
      requestedUrls.some((u) => u.includes('t.me/s/RootDataLabs')),
      'RootData TG raises feed must remain active',
    );
    assert.equal(defaultRes.fetchedCount, 0);
    assert.equal(defaultRes.eligibleCount, 0);
    assert.equal(defaultRes.raisesFetchedCount, 1);
    assert.equal(defaultRes.raisesEligibleCount, 1);
    assert.deepEqual(defaultRes.discovered, ['orbitperp_xyz']);
    assert.ok(defaultRes.chainsAutoSeeded.includes('novachain'), 'autoSeedDiscoveredChainRosters must still seed new chains');

    const llamaProj = dual.intelDb
      .prepare(`SELECT handle FROM projects WHERE LOWER(handle) = 'llamanewdex_fi' OR LOWER(first_discoverer) = 'defillama'`)
      .all();
    assert.equal(llamaProj.length, 0);

    const llamaTasks = dual.intelDb
      .prepare(`SELECT id FROM agent_tasks WHERE task_type = 'defillama_new_protocol'`)
      .all();
    assert.equal(llamaTasks.length, 0);

    const raiseProj = dual.intelDb
      .prepare(`SELECT handle, first_discoverer FROM projects WHERE LOWER(handle) = 'orbitperp_xyz'`)
      .get() as { handle?: string; first_discoverer?: string } | undefined;
    assert.equal(raiseProj?.handle, 'orbitperp_xyz');
    assert.equal(raiseProj?.first_discoverer, 'rootdata_raises');

    const raiseTask = dual.intelDb
      .prepare(`SELECT task_type FROM agent_tasks WHERE LOWER(target_handle) = 'orbitperp_xyz'`)
      .get() as { task_type?: string } | undefined;
    assert.equal(raiseTask?.task_type, 'defillama_raise_discovery');

    // 2. Explicit opt-in (DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED=1) still works cleanly if ever needed
    requestedUrls.length = 0;
    const optInRes = await runDefiLlamaNewProtocolsOnce({
      intelDb: dual.intelDb,
      env: { DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED: '1' },
      fetchFn: mockFetch,
      nowFn: () => NOW_MS,
      maxEnqueue: 5,
    });
    assert.ok(requestedUrls.some((u) => u.includes('api.llama.fi/protocols')));
    assert.equal(optInRes.fetchedCount, 1);
    assert.equal(optInRes.eligibleCount, 1);
    assert.deepEqual(optInRes.discovered, ['llamanewdex_fi']);
  } finally {
    dual.close();
  }
});
