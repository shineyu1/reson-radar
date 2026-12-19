import assert from 'node:assert/strict';
import test from 'node:test';

import { openDualDatabases } from '@reson/db';
import {
  IntelWriteGate,
  loadMatureEntityRegistryHandles,
  recordMatureEntityInRegistry,
} from '@reson/tools';
import {
  checkCatcherNoiseGate,
  loadCatcherNoiseGateContext,
} from '../apps/server/src/agent-loop/catcher-noise-gate.js';
import { resolveProjectChainTags } from '../apps/server/src/domain/chain-ecosystem-ssot.js';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.js';
import { enforceProjectMaturityHygiene } from '../apps/server/src/scheduler/pod3-maturity-hygiene.js';

const NOW_ISO = '2026-12-16T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

test('122-1: Mature Entity Registry + AI WriteGate auto-writeback + Catcher 0-AI suppression & foreground exit', async () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const gate = new IntelWriteGate(dbs.intelDb);
    // 1. AI attempts to save a newly encountered 250k-follower mature chain into observation with grade B
    const upRes = await gate.upsertProject({
      handle: 'legacy_mega_chain',
      display_name: 'LegacyMegaChain',
      pool_tier: 'observation',
      grade: 'B',
      opportunity_kind: 'old_protocol_play',
      chain_slug: 'multichain',
      chain_label: '多链',
      one_liner_zh: 'LegacyMegaChain 是成熟的以太坊扩容基础设施，非早期代币认购机会。',
      current_followers: 250_000,
      first_seen_followers: 250_000,
      token_status: 'pre_tge',
      evidence_ref: [{ source_type: 'x', source_url: 'https://x.com/legacy_mega_chain', tool_name: 'x_fetcher', fetched_at: NOW_ISO, ok: true }],
      now_iso: NOW_ISO,
    });
    assert.equal(upRes.ok, true);

    // Must be enforced to dropped + REJECT and automatically written back to mature_entity_registry!
    const stored = dbs.intelDb
      .prepare(`SELECT pool_tier, grade FROM projects WHERE handle = 'legacy_mega_chain'`)
      .get() as { pool_tier: string; grade: string };
    assert.equal(stored.pool_tier, 'dropped');
    assert.equal(stored.grade, 'REJECT');

    const regHandles = loadMatureEntityRegistryHandles(dbs.intelDb);
    assert.ok(regHandles.has('legacy_mega_chain'), 'AI verdict must auto-writeback into mature_entity_registry');

    // 2. Subsequent rule-layer catcher check suppresses repeat signal at 0 AI cost
    const catcherCtx = loadCatcherNoiseGateContext(dbs.intelDb);
    const suppressed = checkCatcherNoiseGate(catcherCtx, { handle: 'legacy_mega_chain', followers: 250_000 });
    assert.equal(suppressed.suppress, true);

    // 3. Historical 0xpolygon & htx_global rows are blocked from foreground Discover & dropped + registered by hygiene
    dbs.intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, token_status,
        chain_slug, chain_label, current_followers, first_seen_followers,
        one_liner_zh, first_seen_at, created_at, updated_at
      ) VALUES
        ('0xpolygon', 'Polygon', 'observation', 'B', 'old_protocol_play', 'pre_tge', 'multichain', '多链', 2040000, 2040000, 'Polygon 是成熟的以太坊扩容基础设施，非早期代币认购机会。', ?, ?, ?),
        ('htx_global', 'HTX', 'observation', 'B', 'old_protocol_play', 'pre_tge', 'multichain', '多链', 1716000, 1716000, '老牌头部加密交易所。', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    const beforeHygiene = listProjectsWithFilters(dbs.appDb, dbs.intelDb, {
      tab: 'all', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS,
    });
    assert.ok(!beforeHygiene.items.some((x: Record<string, unknown>) => x.handle === '0xpolygon' || x.handle === 'htx_global'));

    const hyg = enforceProjectMaturityHygiene(dbs.intelDb, NOW_MS);
    assert.ok(hyg.dropped_handles.includes('0xpolygon'));
    assert.ok(hyg.dropped_handles.includes('htx_global'));
    const regAfter = loadMatureEntityRegistryHandles(dbs.intelDb);
    assert.ok(regAfter.has('0xpolygon') && regAfter.has('htx_global'));

    // 4. Genuine new child launchpad on a mature chain is NEVER suppressed!
    const freshChild = checkCatcherNoiseGate(loadCatcherNoiseGateContext(dbs.intelDb), {
      handle: 'brandnew_poly_pad',
      followers: 420,
      text: 'New bonding curve launchpad on Polygon launching soon',
    });
    assert.equal(freshChild.suppress, false);

    // Manual registry helper works idempotently
    assert.equal(recordMatureEntityInRegistry(dbs.intelDb, { handle: 'custom_cex', source: 'manual', nowIso: NOW_ISO }), true);
    assert.ok(loadMatureEntityRegistryHandles(dbs.intelDb).has('custom_cex'));
  } finally {
    dbs.close();
  }
});

test('122-2: Multi-Chain Multi-Tag Attribution (De-Spell matches Base + GIWA + Multichain)', () => {
  const despellTags = resolveProjectChainTags({
    chain_slug: 'multichain',
    chain_label: '多链',
    one_liner_zh: 'DeSpell 是自然语言驱动的链上 AI 交易应用层，用户一句话即可在 Base 打包买入代币化股票与主题组合，并在 GIWA 测试网通过任务累计积分。',
  });
  assert.deepEqual(
    despellTags.map((t) => t.slug),
    ['giwa', 'base', 'multichain'],
    'De-Spell must carry Base + GIWA + multichain (3 tags)',
  );

  // Broad >=5 chain bridge collapses cleanly to single multichain tag (no tag spam)
  const omniTags = resolveProjectChainTags({
    chain_slug: 'multichain',
    chain_label: '多链',
    one_liner_zh: '支持 Ethereum、Arbitrum、Optimism、Solana、Base、BSC 跨链路由。',
  });
  assert.deepEqual(omniTags.map((t) => t.slug), ['multichain']);

  // End-to-end Discover filter: filtering by base, giwa, OR multichain all return De-Spell!
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    dbs.intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, token_status,
        chain_slug, chain_label, current_followers, first_seen_followers,
        one_liner_zh, first_seen_at, created_at, updated_at
      ) VALUES (
        'despellapp', 'De-Spell', 'featured', 'A', 'new_project', 'pre_tge',
        'multichain', '多链', 399, 134,
        'DeSpell 是自然语言驱动的链上 AI 交易应用层，用户一句话即可在 Base 打包买入代币化股票与主题组合，并在 GIWA 测试网通过任务累计积分。',
        ?, ?, ?
      )
    `).run(NOW_ISO, NOW_ISO, NOW_ISO);

    for (const chainFilter of ['base', 'giwa', 'multichain']) {
      const res = listProjectsWithFilters(dbs.appDb, dbs.intelDb, {
        tab: 'all', chains: chainFilter, lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS,
      });
      const hit = res.items.find((x: Record<string, unknown>) => x.handle === 'despellapp') as Record<string, any> | undefined;
      assert.ok(hit, `Filtering by chains=${chainFilter} MUST return De-Spell`);
      assert.deepEqual((hit?.chain_tags || []).map((t: { slug: string }) => t.slug), ['giwa', 'base', 'multichain']);
    }
  } finally {
    dbs.close();
  }
});
