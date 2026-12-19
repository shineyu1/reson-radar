/**
 * Test 127: Bounded special-pool query (removed_7d / parked) — no unbounded SELECT * .all(),
 * 7d window + pagination/limit + filtering semantics preserved on large pools.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDualDatabases } from '../packages/db/src/index.ts';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.ts';
import { SPECIAL_POOL_FULL_ENRICH_LIMIT } from '../apps/server/src/domain/special-pool-presenter.ts';

const NOW_MS = Date.parse('2026-12-17T12:00:00.000Z');

function seedProject(
  intelDb: ReturnType<typeof openDualDatabases>['intelDb'],
  input: { handle: string; pool_tier: string; grade?: string; chain_slug?: string; signal_score?: number; first_seen_at: string; updated_at: string; entity_kind?: string | null },
) {
  intelDb.prepare(`
    INSERT INTO projects (handle, display_name, pool_tier, grade, chain_slug, chain_label, one_liner_zh, one_liner_en,
      signal_score, current_followers, first_seen_followers, first_seen_at, created_at, updated_at, zombie_flagged_at, entity_kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1200, 800, ?, ?, ?, '', ?)
  `).run(
    input.handle, input.handle, input.pool_tier, input.grade ?? 'A', input.chain_slug ?? 'base',
    (input.chain_slug ?? 'base') === 'solana' ? 'Solana' : 'Base',
    `项目 ${input.handle}`, `Project ${input.handle}`, input.signal_score ?? 80,
    input.first_seen_at, input.first_seen_at, input.updated_at, input.entity_kind ?? null,
  );
}

test('127-1: large removed_7d/parked pools are SQL-windowed, paginated and never SELECT *', () => {
  const srcQuery = fs.readFileSync(path.resolve('apps/server/src/domain/special-pool-query.ts'), 'utf8');
  const srcPresenter = fs.readFileSync(path.resolve('apps/server/src/domain/special-pool-presenter.ts'), 'utf8');
  assert.doesNotMatch(srcQuery, /SELECT\s+\*\s+FROM\s+projects/i, 'special pool query must never SELECT *');
  assert.doesNotMatch(srcPresenter, /SELECT\s+\*\s+FROM\s+projects/i, 'special pool presenter must never SELECT *');
  assert.match(srcQuery, /updated_at >= \?/, 'removed_7d must push 7d window into SQL');
  assert.match(srcPresenter, /LIMIT \? OFFSET \?/, 'large pool page query must LIMIT/OFFSET in SQL');
  assert.match(srcPresenter, /LIMIT \?/, 'small probe must be bounded with LIMIT');

  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { appDb, intelDb } = dbs;
  try {
    const TOTAL = SPECIAL_POOL_FULL_ENRICH_LIMIT + 200; // 1000 rows => large path
    const oldIso = new Date(NOW_MS - 30 * 86_400_000).toISOString();
    intelDb.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < TOTAL; i += 1) {
      const ts = new Date(NOW_MS - i * 60_000).toISOString();
      seedProject(intelDb, {
        handle: `rem_${String(i).padStart(4, '0')}`,
        pool_tier: 'archived',
        chain_slug: i % 2 === 0 ? 'base' : 'solana',
        signal_score: 90 - (i % 30),
        first_seen_at: ts,
        updated_at: ts,
      });
    }
    // Old archived rows must be excluded by the 7d window.
    for (let i = 0; i < 5; i += 1) {
      seedProject(intelDb, { handle: `old_${i}`, pool_tier: 'archived', first_seen_at: oldIso, updated_at: oldIso });
    }
    // Non-protocol entity_kind rows must be excluded (matches isNonProtocolEntityKind gate).
    for (let i = 0; i < 5; i += 1) {
      const ts = new Date(NOW_MS - i * 1000).toISOString();
      seedProject(intelDb, {
        handle: `kol_skip_${i}`, pool_tier: 'dropped', grade: 'REJECT', entity_kind: 'founder_personal',
        first_seen_at: ts, updated_at: ts,
      });
    }
    for (let i = 0; i < SPECIAL_POOL_FULL_ENRICH_LIMIT + 50; i += 1) {
      const ts = new Date(NOW_MS - 6 * 86_400_000 - i * 60_000).toISOString();
      seedProject(intelDb, {
        handle: `park_${String(i).padStart(4, '0')}`,
        pool_tier: 'parked', grade: 'PENDING', chain_slug: 'base',
        first_seen_at: ts, updated_at: ts,
      });
    }
    intelDb.exec('COMMIT');
    const TOTAL_WITH_PARKED = TOTAL + (SPECIAL_POOL_FULL_ENRICH_LIMIT + 50);

    // Large removed_7d: SQL 7d window + latest ordering + LIMIT/OFFSET.
    const page1 = listProjectsWithFilters(appDb, intelDb, {
      tab: 'removed_7d', pool: 'removed_7d', sort: 'latest', limit: 40, offset: 0,
      lang: 'zh', isPro: true, isOwner: true, userId: null, nowMs: NOW_MS,
    });
    assert.equal(page1.total, TOTAL_WITH_PARKED, 'total must count only rows inside the 7d window');
    assert.equal(page1.items.length, 40, 'limit must be respected');
    assert.equal(page1.has_more, true);
    assert.equal(page1.offset, 0);
    assert.equal(page1.limit, 40);
    assert.equal((page1.items[0] as Record<string, unknown>).handle, 'rem_0000', 'latest sort must order by first_seen desc');
    assert.equal((page1.items[1] as Record<string, unknown>).handle, 'rem_0001');
    const firstItem = page1.items[0] as Record<string, unknown>;
    assert.equal(firstItem.pool_tier, 'archived');
    assert.equal(typeof firstItem.signal_score, 'number');
    assert.ok(Array.isArray(page1.facets.chains), 'chain facets must remain populated');
    const baseFacet = page1.facets.chains.find((c) => c.slug === 'base');
    assert.ok(baseFacet && baseFacet.count === TOTAL / 2 + (SPECIAL_POOL_FULL_ENRICH_LIMIT + 50), `chain facets must count all matching rows, got ${JSON.stringify(page1.facets.chains)}`);

    const page2 = listProjectsWithFilters(appDb, intelDb, {
      tab: 'removed_7d', pool: 'removed_7d', sort: 'latest', limit: 40, offset: 40,
      lang: 'zh', isPro: true, isOwner: true, userId: null, nowMs: NOW_MS,
    });
    assert.equal(page2.items.length, 40);
    assert.equal((page2.items[0] as Record<string, unknown>).handle, 'rem_0040', 'offset pagination must continue page 1 cleanly');
    assert.equal(page2.total, TOTAL_WITH_PARKED);

    // Large parked pool via SQL path.
    const parked = listProjectsWithFilters(appDb, intelDb, {
      tab: 'parked', pool: 'parked', sort: 'latest', limit: 25, offset: 0,
      lang: 'zh', isPro: true, isOwner: true, userId: null, nowMs: NOW_MS,
    });
    assert.equal(parked.total, SPECIAL_POOL_FULL_ENRICH_LIMIT + 50);
    assert.equal(parked.items.length, 25);
    assert.equal((parked.items[0] as Record<string, unknown>).handle, 'park_0000');
    assert.equal((parked.items[0] as Record<string, unknown>).pool_tier, 'parked');
  } finally {
    dbs.close();
  }
});

test('127-2: large special pools keep search/chain/offset semantics via bounded light path', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { appDb, intelDb } = dbs;
  try {
    const TOTAL = SPECIAL_POOL_FULL_ENRICH_LIMIT + 120;
    intelDb.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < TOTAL; i += 1) {
      const ts = new Date(NOW_MS - i * 60_000).toISOString();
      seedProject(intelDb, {
        handle: `sp_${String(i).padStart(4, '0')}`,
        pool_tier: 'dropped', grade: 'REJECT', chain_slug: i % 3 === 0 ? 'solana' : 'base',
        signal_score: 60, first_seen_at: ts, updated_at: ts,
      });
    }
    seedProject(intelDb, {
      handle: 'unique_target_alpha', pool_tier: 'dropped', grade: 'REJECT', chain_slug: 'base',
      signal_score: 77, first_seen_at: new Date(NOW_MS - 5_000).toISOString(), updated_at: new Date(NOW_MS - 5_000).toISOString(),
    });
    intelDb.exec('COMMIT');

    const search = listProjectsWithFilters(appDb, intelDb, {
      tab: 'removed_7d', pool: 'removed_7d', sort: 'latest', q: 'unique_target_alpha', limit: 40, offset: 0,
      lang: 'zh', isPro: true, isOwner: true, userId: null, nowMs: NOW_MS,
    });
    assert.equal(search.total, 1, 'q search on large pool must be exact');
    assert.equal((search.items[0] as Record<string, unknown>).handle, 'unique_target_alpha');
    assert.equal((search.items[0] as Record<string, unknown>).grade, 'REJECT');

    const solana = listProjectsWithFilters(appDb, intelDb, {
      tab: 'removed_7d', pool: 'removed_7d', ecosystem: 'solana', sort: 'latest', limit: 30, offset: 0,
      lang: 'zh', isPro: true, isOwner: true, userId: null, nowMs: NOW_MS,
    });
    const expectedSolana = Math.floor((TOTAL - 1) / 3) + 1;
    assert.equal(solana.total, expectedSolana, 'chain filter must count exact solana rows');
    assert.equal(solana.items.length, 30);
    assert.ok(solana.items.every((it) => String((it as Record<string, unknown>).chain) === 'solana'));

    const emptyPage = listProjectsWithFilters(appDb, intelDb, {
      tab: 'removed_7d', pool: 'removed_7d', sort: 'latest', limit: 40, offset: 50_000,
      lang: 'zh', isPro: true, isOwner: true, userId: null, nowMs: NOW_MS,
    });
    assert.equal(emptyPage.total, TOTAL + 1);
    assert.equal(emptyPage.items.length, 0);
    assert.equal(emptyPage.has_more, false);
  } finally {
    dbs.close();
  }
});
