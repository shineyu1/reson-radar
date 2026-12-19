/**
 * 0-Token Mainnet Readiness Persistence, Sync Engine & Low-Noise Launch Alert Dispatcher.
 * Strictly zero LLM calls, zero DELETE statements, non-blocking synchronous reads from SQLite.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  ensureUserLaunchAlertTable,
  isUserSubscribedToChainLaunch,
} from '../delivery/chain-launch-subscription.js';
import { yieldToEventLoop } from './event-loop-yield.js';
import {
  WATCHED_PRE_MAINNET_CHAINS,
  WATCHED_READINESS_BY_SLUG,
  type WatchedChainReadinessConfig,
} from './mainnet-readiness-config.js';
import {
  buildHumanReadinessModel,
  type ChainMainnetReadiness,
  type ChainProbeBundle,
  type ChainReadinessSummary,
  type ReadinessUpdateItem,
} from './mainnet-readiness-presenter.js';
import {
  fetchChainlistIndex,
  probeCrtSh,
  probeHttpEndpoint,
  probeJsonRpc,
  type ChainlistEntry,
} from './mainnet-readiness-probes.js';

export type { ChainMainnetReadiness, ChainReadinessSummary, ReadinessUpdateItem };

const EMPTY_PROBES: ChainProbeBundle = {
  testnetRpcs: [],
  testnetWebs: [],
  restrictedRpcs: [],
  publicRpcs: [],
  crtResults: [],
  docsResults: [],
  bridgeResults: [],
  chainlistEntry: null,
};

export function ensureMainnetReadinessTables(intelDb: DatabaseSync): void {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS chain_readiness_snapshots (
      slug TEXT PRIMARY KEY,
      completed_steps INTEGER NOT NULL DEFAULT 0,
      level TEXT NOT NULL DEFAULT 'early',
      snapshot_json TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chain_readiness_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedup_key TEXT UNIQUE NOT NULL,
      slug TEXT NOT NULL,
      step INTEGER NOT NULL,
      headline_zh TEXT NOT NULL,
      headline_en TEXT NOT NULL,
      evidence_label_zh TEXT NOT NULL DEFAULT '',
      evidence_label_en TEXT NOT NULL DEFAULT '',
      evidence_url TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_readiness_events_slug_time
      ON chain_readiness_events(slug, occurred_at DESC);
  `);
}

export { ensureUserLaunchAlertTable };

export function ensureWatchedChainRosters(intelDb: DatabaseSync, nowIso = new Date().toISOString()): void {
  try {
    intelDb.prepare(`
      INSERT OR IGNORE INTO chain_rosters (
        slug, display_name, display_name_zh, chain_id, heat_tier, patrol_interval_hours,
        status, skill_file_path, l1_official_handles_json, l2_protocol_handles_json,
        l3_hunter_handles_json, official_anchors_json, external_feeds_json, last_patrolled_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, NULL, 'warm', 12, 'active', '', '[]', '[]', '[]', ?, '[]', '', ?, ?)
    `).run(
      'lighter',
      'Lighter',
      'Lighter',
      JSON.stringify({ officialSiteUrl: 'https://lighter.xyz', officialXHandle: 'Lighter_xyz', nativeGasSymbol: 'ETH' }),
      nowIso,
      nowIso,
    );
  } catch { /* minimal unit test DBs may not have chain_rosters */ }
}

function loadPersistedEvents(intelDb: DatabaseSync, slug: string): ReadinessUpdateItem[] {
  try {
    const rows = intelDb.prepare(`
      SELECT id, step, headline_zh, headline_en, evidence_label_zh, evidence_label_en, evidence_url, occurred_at
      FROM chain_readiness_events
      WHERE slug = ? AND step BETWEEN 1 AND 5
      ORDER BY occurred_at DESC, id DESC
      LIMIT 10
    `).all(slug) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: `ev:${String(r.id)}`,
      step: Math.max(1, Math.min(5, Number(r.step || 1))) as 1 | 2 | 3 | 4 | 5,
      headline_zh: String(r.headline_zh || ''),
      headline_en: String(r.headline_en || ''),
      occurred_at: String(r.occurred_at || ''),
      evidence_label_zh: String(r.evidence_label_zh || ''),
      evidence_label_en: String(r.evidence_label_en || ''),
      evidence_url: String(r.evidence_url || ''),
    }));
  } catch {
    return [];
  }
}

export function toReadinessSummary(full: ChainMainnetReadiness): ChainReadinessSummary {
  return {
    completed_steps: full.completed_steps,
    total_steps: 5,
    level: full.level,
    badge_zh: full.badge_zh,
    badge_en: full.badge_en,
    short_hint_zh: full.short_hint_zh,
    short_hint_en: full.short_hint_en,
    has_recent_activity: full.has_recent_activity,
    last_checked_at: full.last_checked_at,
  };
}

export function getChainReadinessDetail(
  intelDb: DatabaseSync,
  rawSlug: string,
  nowMs = Date.now(),
): ChainMainnetReadiness | null {
  const slug = String(rawSlug || '').trim().toLowerCase();
  const cfg = WATCHED_READINESS_BY_SLUG[slug];
  if (!cfg) return null;
  ensureMainnetReadinessTables(intelDb);
  try {
    const row = intelDb.prepare(`SELECT snapshot_json FROM chain_readiness_snapshots WHERE slug = ? LIMIT 1`).get(slug) as
      | { snapshot_json?: string }
      | undefined;
    if (row?.snapshot_json) {
      return JSON.parse(row.snapshot_json) as ChainMainnetReadiness;
    }
  } catch { /* fallback to verified baseline model */ }
  const nowIso = new Date(nowMs).toISOString();
  return buildHumanReadinessModel(cfg, EMPTY_PROBES, [], nowIso).snapshot;
}

export function getAllChainReadinessSummaries(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): Record<string, ChainReadinessSummary> {
  ensureMainnetReadinessTables(intelDb);
  const out: Record<string, ChainReadinessSummary> = {};
  const bySlug = new Map<string, ChainMainnetReadiness>();
  try {
    const rows = intelDb.prepare(`SELECT slug, snapshot_json FROM chain_readiness_snapshots`).all() as Array<{
      slug?: string;
      snapshot_json?: string;
    }>;
    for (const r of rows) {
      if (!r.slug || !r.snapshot_json) continue;
      try { bySlug.set(r.slug, JSON.parse(r.snapshot_json) as ChainMainnetReadiness); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  const nowIso = new Date(nowMs).toISOString();
  for (const cfg of WATCHED_PRE_MAINNET_CHAINS) {
    const snap = bySlug.get(cfg.slug) ?? buildHumanReadinessModel(cfg, EMPTY_PROBES, [], nowIso).snapshot;
    out[cfg.slug] = toReadinessSummary(snap);
  }
  return out;
}

export function listAllChainReadinessDetails(intelDb: DatabaseSync, nowMs = Date.now()): ChainMainnetReadiness[] {
  return WATCHED_PRE_MAINNET_CHAINS.map((c) => getChainReadinessDetail(intelDb, c.slug, nowMs)).filter(
    (x): x is ChainMainnetReadiness => Boolean(x),
  );
}

const crtCache = new Map<string, { fetchedAt: number; result: Awaited<ReturnType<typeof probeCrtSh>> }>();
const CRT_CACHE_TTL_MS = 15 * 60_000;

async function probeCrtShCached(
  domain: string,
  keywords: string[],
  fetchFn: typeof globalThis.fetch,
  nowMs: number,
) {
  const key = `${domain.toLowerCase()}|${keywords.join(',')}`;
  if (fetchFn === globalThis.fetch) {
    const hit = crtCache.get(key);
    if (hit && nowMs - hit.fetchedAt < CRT_CACHE_TTL_MS) return hit.result;
  }
  const result = await probeCrtSh(domain, keywords, fetchFn, 6000);
  if (fetchFn === globalThis.fetch && result.ok) crtCache.set(key, { fetchedAt: nowMs, result });
  return result;
}

async function runChainProbes(
  cfg: WatchedChainReadinessConfig,
  chainlistMap: Map<number, ChainlistEntry>,
  fetchFn: typeof globalThis.fetch,
  nowMs: number,
): Promise<ChainProbeBundle> {
  const chainlistEntry = cfg.mainnet_chain_id !== null ? (chainlistMap.get(cfg.mainnet_chain_id) ?? null) : null;
  const [testnetRpcs, testnetWebs, restrictedRpcs, crtResults, docsResults, bridgeResults] = await Promise.all([
    Promise.all(cfg.testnet_rpc_urls.map((u) => probeJsonRpc(u, fetchFn, 4500))),
    Promise.all(cfg.testnet_web_urls.map((u) => probeHttpEndpoint(u, fetchFn, { timeoutMs: 4500 }))),
    Promise.all(cfg.restricted_mainnet_rpc_urls.map((u) => probeJsonRpc(u, fetchFn, 4500))),
    Promise.all(cfg.crt_domains.map((d) => probeCrtShCached(d, cfg.crt_mainnet_keywords, fetchFn, nowMs))),
    Promise.all(
      cfg.docs_probes.map(async (p) => ({
        ...(await probeHttpEndpoint(p.url, fetchFn, { keyword: p.keyword, timeoutMs: 5000 })),
        label_zh: p.label_zh,
        label_en: p.label_en,
      })),
    ),
    Promise.all(cfg.bridge_probe_urls.map((u) => probeHttpEndpoint(u, fetchFn, { requireBridgeHtml: true, timeoutMs: 5000 }))),
  ]);
  const dynamicRpcCandidates = [
    ...(chainlistEntry?.publicRpcs ?? []),
    ...crtResults.flatMap((c) => c.matchedHosts.map((m) => m.host).filter((h) => /(?:public|rpc)/i.test(h)).map((h) => `https://${h}`)),
  ].slice(0, 6);
  const allPublicUrls = Array.from(new Set([...cfg.public_mainnet_rpc_urls, ...dynamicRpcCandidates]));
  const publicRpcs = await Promise.all(allPublicUrls.map((u) => probeJsonRpc(u, fetchFn, 4500)));
  return { testnetRpcs, testnetWebs, restrictedRpcs, publicRpcs, crtResults, docsResults, bridgeResults, chainlistEntry };
}

function dispatchMainnetMilestoneAlert(
  _appDb: DatabaseSync,
  _intelDb: DatabaseSync,
  _snap: ChainMainnetReadiness,
  _nowMs: number,
): number {
  // 2026-12-17 product simplification: "新链开闸提醒" (mainnet_launch_alert) dispatch is retired.
  // Readiness snapshots/events still update for chain intelligence, but no user alerts are enqueued.
  return 0;
}

export interface MainnetReadinessSyncResult {
  chains_checked: number;
  milestones_recorded: number;
  alerts_enqueued: number;
  statuses: Record<string, number>;
}

export async function syncMainnetReadinessOnce(opts: {
  intelDb: DatabaseSync;
  appDb?: DatabaseSync | null;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  slugs?: string[];
}): Promise<MainnetReadinessSyncResult> {
  const { intelDb, appDb = null, fetchFn = globalThis.fetch, nowFn = Date.now } = opts;
  const nowMs = nowFn();
  const nowIso = new Date(nowMs).toISOString();
  ensureMainnetReadinessTables(intelDb);
  ensureWatchedChainRosters(intelDb, nowIso);

  const targets = opts.slugs?.length
    ? WATCHED_PRE_MAINNET_CHAINS.filter((c) => opts.slugs!.includes(c.slug))
    : [...WATCHED_PRE_MAINNET_CHAINS];

  const chainlistMap = await fetchChainlistIndex(fetchFn, nowMs);
  let milestonesRecorded = 0;
  let alertsEnqueued = 0;
  const statuses: Record<string, number> = {};

  const insertEventStmt = intelDb.prepare(`
    INSERT OR IGNORE INTO chain_readiness_events (
      dedup_key, slug, step, headline_zh, headline_en,
      evidence_label_zh, evidence_label_en, evidence_url, occurred_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const upsertSnapStmt = intelDb.prepare(`
    INSERT INTO chain_readiness_snapshots (slug, completed_steps, level, snapshot_json, checked_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      completed_steps = excluded.completed_steps,
      level = excluded.level,
      snapshot_json = excluded.snapshot_json,
      checked_at = excluded.checked_at,
      updated_at = excluded.updated_at
  `);

  for (const cfg of targets) {
    const prev = intelDb.prepare(`SELECT completed_steps FROM chain_readiness_snapshots WHERE slug = ? LIMIT 1`).get(cfg.slug) as
      | { completed_steps?: number }
      | undefined;
    const probes = await runChainProbes(cfg, chainlistMap, fetchFn, nowMs);
    const existingEvents = loadPersistedEvents(intelDb, cfg.slug);
    const { snapshot, newlyDetectedSteps } = buildHumanReadinessModel(cfg, probes, existingEvents, nowIso);
    intelDb.exec('BEGIN IMMEDIATE');
    try {
      for (const det of newlyDetectedSteps) {
        const info = insertEventStmt.run(`readiness:${cfg.slug}:step:${det.step}`, cfg.slug, det.step, det.headlineZh, det.headlineEn, det.evidenceLabelZh, det.evidenceLabelEn, det.evidenceUrl, nowIso);
        if (Number(info.changes || 0) > 0) milestonesRecorded += 1;
      }
      const refreshedEvents = loadPersistedEvents(intelDb, cfg.slug);
      const finalSnapshot = refreshedEvents.length > existingEvents.length ? buildHumanReadinessModel(cfg, probes, refreshedEvents, nowIso).snapshot : snapshot;
      upsertSnapStmt.run(cfg.slug, finalSnapshot.completed_steps, finalSnapshot.level, JSON.stringify(finalSnapshot), nowIso, nowIso);
      intelDb.exec('COMMIT');
      statuses[cfg.slug] = finalSnapshot.completed_steps;
      if (appDb && prev && finalSnapshot.completed_steps > Number(prev.completed_steps || 0) && finalSnapshot.completed_steps >= 3) {
        alertsEnqueued += dispatchMainnetMilestoneAlert(appDb, intelDb, finalSnapshot, nowMs);
      }
    } catch (err) {
      try { intelDb.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    await yieldToEventLoop();
  }

  return { chains_checked: targets.length, milestones_recorded: milestonesRecorded, alerts_enqueued: alertsEnqueued, statuses };
}

export function getUserChainLaunchAlertSubscribed(appDb: DatabaseSync, userId: string, rawSlug: string): boolean {
  return isUserSubscribedToChainLaunch(appDb, userId, rawSlug);
}

export function setUserChainLaunchAlertSubscribed(
  appDb: DatabaseSync,
  userId: string,
  rawSlug: string,
  subscribed: boolean,
  nowMs = Date.now(),
): { slug: string; subscribed: boolean } {
  const slug = String(rawSlug || '').trim().toLowerCase();
  const nowIso = new Date(nowMs).toISOString();
  ensureUserLaunchAlertTable(appDb);
  appDb.prepare(`
    INSERT INTO user_chain_launch_alerts (user_id, chain_slug, subscribed, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, chain_slug) DO UPDATE SET subscribed = excluded.subscribed, updated_at = excluded.updated_at
  `).run(userId, slug, subscribed ? 1 : 0, nowIso);

  return { slug, subscribed };
}
