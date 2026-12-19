/**
 * Unified Launchpad Candidate Pool & Read-Cache SSOT (`<= 240L`).
 * Single source of truth shared by `/api/v1/launchpads`, `/api/v1/launchpads/workbench`,
 * and `loadDynamicLaunchpadPatrolEntries` — guarantees 100% identity-set parity (including
 * `is_independent_launchpad = 1` cross-category venues), ZERO blind SQL LIMIT truncation,
 * and fast cached base snapshots with strict per-user isolation.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  LAUNCHPAD_WATCHLIST,
  classifyLaunchpadEventKind,
  classifyProjectSector,
  evaluateCoreTierNomination,
  evaluateLaunchpadReadiness,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isThirdPartyLaunchpadHostUrl,
  normalizeIndependentLaunchpadFlag,
  resolveLaunchpadIdentity,
  type LaunchpadDeploymentInfo,
  type LaunchpadMatchStatus,
  type LaunchpadReadinessResult,
  type LaunchpadWatchlistEntry,
} from '@reson/core';
import {
  LaunchpadEvidenceLedger,
  LaunchpadRadarStore,
  resolveLaunchpadAvatarUrl,
  type LaunchpadModeEventRecord,
} from '../launchpad-radar/index.js';
import { evaluateProjectPlayingNow, loadPlayingNowMetricsMapCached } from './project-playing-now.js';
import { invalidateDbReadCache, withDbReadCache } from './read-cache.js';
import {
  WORKBENCH_HARD_GARBAGE_RE,
  extractSubstantiveEventLabel,
  loadEarliestAuditByHandle,
  loadFirstMilestonesByHandle,
  normWorkbenchChain,
  pickImmutableFirstRecordedAt,
  type LaunchpadWorkbenchItem,
  type RecentMaterialDelta,
} from './launchpad-workbench-helpers.js';

export interface UnifiedBaseLaunchpadEntry {
  base_item: LaunchpadWorkbenchItem;
  is_emerging: boolean;
  watchlist_entry: LaunchpadWatchlistEntry | null;
  followers_now: number;
  mentions_24h_scouts: number;
  sort_order: number;
  last_tweet_at: string;
  project_updated_at: string;
}

export interface UnifiedLaunchpadBaseSnapshot {
  entries: UnifiedBaseLaunchpadEntry[];
  events_7d_count: number;
  computed_at_ms: number;
}

const BASE_CACHE_KEY = 'launchpad:unified_base:v2';
const BASE_CACHE_FRESH_MS = 60_000;

export function invalidateLaunchpadBaseCache(intelDb: DatabaseSync): void {
  invalidateDbReadCache(intelDb, 'launchpad:');
}

export function loadActiveTrackedLaunchpadCanonicalIds(
  appDb: DatabaseSync | null | undefined,
): Set<string> {
  const boosted = new Set<string>();
  if (!appDb) return boosted;
  try {
    const rows = appDb
      .prepare(`
        SELECT DISTINCT LOWER(project_handle) AS h
        FROM user_project_states
        WHERE work_state IN ('tracking', 'participated', 'claimable', 'claimed')
          AND COALESCE(muted_at, '') = ''
      `)
      .all() as Array<{ h?: string }>;
    for (const r of rows) {
      const h = String(r.h || '').trim();
      if (!h) continue;
      boosted.add(h);
      const id = resolveLaunchpadIdentity({ id: h, handle: h }).canonical_id.toLowerCase();
      if (id) boosted.add(id);
    }
  } catch { /* optional appDb table */ }
  return boosted;
}

function buildLatestEventDto(latestEv: LaunchpadModeEventRecord | null) {
  if (!latestEv) return null;
  return {
    id: latestEv.id,
    mode_name: latestEv.mode_name,
    summary_zh: latestEv.summary_zh,
    event_stage: latestEv.event_stage,
    event_kind: classifyLaunchpadEventKind(latestEv),
    source_channel: latestEv.source_channel,
    published_at: latestEv.published_at || '',
    received_at: latestEv.received_at || latestEv.detected_at,
    source_url: latestEv.source_url,
  };
}

function computeUnifiedLaunchpadBaseSnapshot(
  intelDb: DatabaseSync,
  nowMs: number,
): UnifiedLaunchpadBaseSnapshot {
  const store = new LaunchpadRadarStore(intelDb);
  const ledger = new LaunchpadEvidenceLedger(intelDb);
  const watchStates = store.getAllWatchStates();
  const latestByLp = store.getLatestEventsByLaunchpad();
  const stats7d = store.get7dStats(nowMs);
  const playingNowMap = loadPlayingNowMetricsMapCached(intelDb, nowMs);
  const milestonesMap = loadFirstMilestonesByHandle(intelDb);
  const auditMap = loadEarliestAuditByHandle(intelDb);
  const nominationsMap = ledger.listAllCoreNominations();
  const traceableEvidenceMap = ledger.listAllTraceableEvidenceMap();

  const unified = new Map<string, UnifiedBaseLaunchpadEntry>();

  // Projected columns ONLY (avoids SELECT * over 5,500+ rows) with ZERO blind LIMIT truncation
  let projRows: Array<Record<string, unknown>> = [];
  try {
    projRows = intelDb
      .prepare(`
        SELECT handle, COALESCE(display_name, handle) AS display_name, COALESCE(avatar_url, '') AS avatar_url,
               COALESCE(grade, 'B') AS grade, COALESCE(pool_tier, 'observation') AS pool_tier,
               COALESCE(chain_slug, 'multi') AS chain_slug,
               COALESCE(sector_narrative, '') AS sector_narrative, COALESCE(mechanism_type, '') AS mechanism_type,
               COALESCE(sub_narrative, '') AS sub_narrative, COALESCE(one_liner_zh, '') AS one_liner_zh,
               COALESCE(one_liner_en, '') AS one_liner_en, COALESCE(website_url, '') AS website_url,
               COALESCE(stage, '') AS stage, COALESCE(token_status, '') AS token_status,
               COALESCE(pool_reason_zh, '') AS pool_reason_zh, COALESCE(risk_note_zh, '') AS risk_note_zh,
               COALESCE(entity_kind, '') AS entity_kind, is_independent_launchpad,
               current_followers, first_seen_followers, COALESCE(sybil_status, 'unknown') AS sybil_status,
               COALESCE(first_seen_at, '') AS first_seen_at, COALESCE(created_at, '') AS created_at,
               COALESCE(last_tweet_at, '') AS last_tweet_at, COALESCE(updated_at, '') AS updated_at
        FROM projects
        WHERE LOWER(COALESCE(pool_tier, '')) IN ('featured', 'tracked', 'observation')
          AND UPPER(COALESCE(grade, '')) != 'REJECT'
        ORDER BY COALESCE(NULLIF(first_seen_at, ''), created_at) DESC
      `)
      .all() as Array<Record<string, unknown>>;
  } catch {
    projRows = [];
  }

  for (const r of projRows) {
    const handle = String(r.handle || '').trim();
    const hLow = handle.toLowerCase();
    if (!hLow) continue;
    if (String(r.sybil_status || '').trim().toLowerCase() === 'suspected_farm') continue;
    if (isNonProtocolEntityKind(String(r.entity_kind || ''))) continue;
    const indepFlag = normalizeIndependentLaunchpadFlag(r.is_independent_launchpad as number | null | undefined);
    if (indepFlag === 0) continue;
    if (WORKBENCH_HARD_GARBAGE_RE.test(`${String(r.pool_reason_zh || '')} ${String(r.risk_note_zh || '')}`)) continue;

    const rowLike = {
      handle,
      display_name: String(r.display_name || ''),
      website_url: String(r.website_url || ''),
      sector_narrative: String(r.sector_narrative || ''),
      mechanism_type: String(r.mechanism_type || ''),
      sub_narrative: String(r.sub_narrative || ''),
      one_liner_zh: String(r.one_liner_zh || ''),
      one_liner_en: String(r.one_liner_en || ''),
      is_independent_launchpad: indepFlag,
    };
    if (isPersonalOrNonPlayableAccount(rowLike) || isThirdPartyLaunchpadHostUrl(handle, rowLike.website_url)) continue;

    const normChain = normWorkbenchChain(String(r.chain_slug || 'multi'));
    const identity = resolveLaunchpadIdentity({
      handle,
      name: rowLike.display_name || handle,
      website: rowLike.website_url,
      chains: [normChain === 'all' ? 'multi' : normChain],
    });
    const wl = identity.watchlist_entry;
    if (!wl && classifyProjectSector(rowLike) !== 'meme_launchpad') continue;

    const st = watchStates.get(identity.canonical_id);
    const latestEv = latestByLp.get(identity.canonical_id) ?? null;
    const m = playingNowMap.get(hLow);
    const followers = Math.max(0, Number(r.current_followers ?? r.first_seen_followers ?? 0) || 0);
    const grade = String(r.grade || 'B').toUpperCase();
    const poolTier = String(r.pool_tier || 'observation');
    const pn = evaluateProjectPlayingNow({ metrics: m, poolTier, grade, currentFollowers: followers, sybilStatus: String(r.sybil_status || '') });
    const firstRecordedAt = pickImmutableFirstRecordedAt([String(r.first_seen_at || ''), String(r.created_at || ''), auditMap.get(hLow)]);
    const readiness = evaluateLaunchpadReadiness(
      {
        handle: identity.primary_handle, name: identity.brand_name,
        website: wl?.website || rowLike.website_url || '',
        chains: identity.deployments.map((d) => d.chain),
        one_liner_zh: rowLike.one_liner_zh, one_liner_en: rowLike.one_liner_en,
        stage: String(r.stage || ''), token_status: String(r.token_status || ''),
        in_watchlist: Boolean(wl), announced_open_at: milestonesMap.get(hLow) ?? null,
        traceable_evidence: traceableEvidenceMap.get(identity.canonical_id) ?? [],
      },
      nowMs,
    );

    const recentChanges: RecentMaterialDelta[] = [];
    const substantiveEvLabel = extractSubstantiveEventLabel(latestEv);
    if (latestEv && substantiveEvLabel) {
      recentChanges.push({
        kind: classifyLaunchpadEventKind(latestEv), label_zh: substantiveEvLabel,
        source_channel: latestEv.source_channel, occurred_at: latestEv.published_at || '',
        received_at: latestEv.received_at || latestEv.detected_at,
      });
    }
    if ((m?.mention_scouts_72h ?? 0) > 0) {
      recentChanges.push({ kind: 'scout_mentions', label_zh: `近 72h 猎手原创提及 ${m!.mention_scouts_72h} 人`, source_channel: 'scout_mentions', occurred_at: String(r.updated_at || ''), received_at: String(r.updated_at || '') });
    }
    if ((m?.follow_scouts_72h ?? 0) > 0) {
      recentChanges.push({ kind: 'scout_follows', label_zh: `近 72h 聪明钱新增关注 ${m!.follow_scouts_72h} 人`, source_channel: 'endorsement_edges', occurred_at: String(r.updated_at || ''), received_at: String(r.updated_at || '') });
    }

    const nom = nominationsMap.get(identity.canonical_id);
    const nomEval = evaluateCoreTierNomination({
      isHeadWatchlist: wl?.tier === 'head', knownModesCount: wl?.known_modes.length ?? 0,
      events30dCount: stats7d.by_launchpad.get(identity.canonical_id) || 0, mentions72hScouts: m?.mention_scouts_72h ?? 0,
    });
    const coreStatus = nom?.status ?? (nomEval.eligible ? 'nominated' : 'standard');
    const isMatureVerified = readiness.is_mature_evidenced || coreStatus === 'confirmed';
    const isStale = Boolean(st?.is_stale) || st?.health_status === 'rate_limited' || st?.health_status === 'degraded';
    const isHistoricalBackfill = Boolean(firstRecordedAt && nowMs - Date.parse(firstRecordedAt) > 14 * 86_400_000 && !latestEv);

    const recEvidence: string[] = [];
    if (readiness.identity_status === 'verified') {
      if (readiness.open_time_group === 'exact_time') recEvidence.push('已确认精确开放时间');
      if (latestEv && substantiveEvLabel) {
        const evKind = classifyLaunchpadEventKind(latestEv);
        const prefix = evKind === 'rule_or_migration' ? '近 7 天规则迁移' : evKind === 'probe_diff' ? '近 7 天目录变更' : '近 7 天新机制';
        recEvidence.push(`${prefix}：${substantiveEvLabel}`);
      }
      if (readiness.public_open_status === 'waitlist_only' && (wl?.website || rowLike.website_url)) {
        recEvidence.push('官网候补入口已核实');
      }
      if ((m?.mention_scouts_72h ?? 0) >= 2) recEvidence.push(`72h ${m!.mention_scouts_72h} 位猎手提及`);
    }

    const existing = unified.get(identity.canonical_id);
    if (existing) {
      existing.base_item.aliases = Array.from(new Set([...existing.base_item.aliases, ...identity.aliases]));
      existing.base_item.first_recorded_at = pickImmutableFirstRecordedAt([existing.base_item.first_recorded_at, firstRecordedAt]);
      continue;
    }

    const lastMaterialChangeAt = latestEv?.published_at || latestEv?.detected_at || recentChanges[0]?.received_at || firstRecordedAt;
    unified.set(identity.canonical_id, {
      is_emerging: !wl,
      watchlist_entry: wl ?? null,
      followers_now: followers,
      mentions_24h_scouts: m?.mention_scouts_24h ?? 0,
      sort_order: wl?.sort_order ?? (grade === 'S' ? 1000 : grade === 'A' ? 1100 : 1200),
      last_tweet_at: String(r.last_tweet_at || ''),
      project_updated_at: String(r.updated_at || ''),
      base_item: {
        id: identity.canonical_id, canonical_id: identity.canonical_id, name: identity.brand_name,
        x_handle: identity.primary_handle, avatar_url: String(r.avatar_url || st?.avatar_url || ''),
        website: wl?.website || rowLike.website_url || '', chains: identity.deployments.map((d) => d.chain),
        primary_chain: identity.deployments[0]?.chain || 'multi', tier: wl?.tier ?? 'emerging',
        grade, pool_tier: poolTier, match_status: identity.match_status, aliases: identity.aliases,
        deployments: identity.deployments, one_liner_zh: String(rowLike.one_liner_zh || rowLike.one_liner_en || '').trim(),
        first_recorded_at: firstRecordedAt, last_material_change_at: lastMaterialChangeAt,
        is_historical_backfill: isHistoricalBackfill, readiness, recent_changes: recentChanges,
        latest_event: buildLatestEventDto(latestEv),
        events_7d_count: stats7d.by_launchpad.get(identity.canonical_id) || 0,
        mentions_72h_scouts: m?.mention_scouts_72h ?? 0, follows_72h_scouts: m?.follow_scouts_72h ?? 0,
        playing_now_score: pn.playing_now_score,
        monitoring: {
          tier: st?.monitoring_tier || (wl?.tier === 'head' ? 'core_confirmed' : 'standard'),
          health_status: st?.health_status || 'idle', last_success_at: st?.last_success_at || '',
          rate_limit_until: st?.rate_limit_until || '', last_error: st?.last_error || '',
          is_stale: isStale, core_status: coreStatus, core_reason_zh: nom?.nomination_reason_zh || nomEval.reason_zh,
        },
        is_tracked: false, is_unread: true, is_mature_verified: isMatureVerified,
        recommendation_evidence_zh: recEvidence,
      },
    });
  }

  const missingHandles = LAUNCHPAD_WATCHLIST.filter((lp) => !unified.has(lp.id)).map((lp) => lp.x_handle);
  const avatarMap = store.resolveProjectAvatarMap(missingHandles);
  for (const lp of LAUNCHPAD_WATCHLIST) {
    if (unified.has(lp.id)) continue;
    const identity = resolveLaunchpadIdentity({ id: lp.id, handle: lp.x_handle, name: lp.name, website: lp.website, chains: lp.chains });
    const st = watchStates.get(lp.id);
    const latestEv = latestByLp.get(lp.id) ?? null;
    const m = playingNowMap.get(lp.x_handle.toLowerCase());
    const pn = evaluateProjectPlayingNow({ metrics: m, poolTier: 'featured', grade: lp.tier === 'head' ? 'S' : 'A', currentFollowers: 0 });
    const readiness = evaluateLaunchpadReadiness(
      { handle: lp.x_handle, name: lp.name, website: lp.website, chains: lp.chains.map(normWorkbenchChain), in_watchlist: true, traceable_evidence: traceableEvidenceMap.get(lp.id) ?? [] },
      nowMs,
    );
    const nom = nominationsMap.get(lp.id);
    const nomEval = evaluateCoreTierNomination({ isHeadWatchlist: lp.tier === 'head', knownModesCount: lp.known_modes.length });
    const coreStatus = nom?.status ?? (nomEval.eligible ? 'nominated' : 'standard');
    const isMatureVerified = readiness.is_mature_evidenced || coreStatus === 'confirmed';
    const substantiveWlEvLabel = extractSubstantiveEventLabel(latestEv);

    unified.set(lp.id, {
      is_emerging: false, watchlist_entry: lp, followers_now: 0, mentions_24h_scouts: m?.mention_scouts_24h ?? 0,
      sort_order: lp.sort_order, last_tweet_at: st?.last_tweet_at || '', project_updated_at: st?.updated_at || '',
      base_item: {
        id: lp.id, canonical_id: lp.id, name: lp.name, x_handle: lp.x_handle,
        avatar_url: resolveLaunchpadAvatarUrl(st?.avatar_url, lp.x_handle, avatarMap),
        website: lp.website, chains: lp.chains.map(normWorkbenchChain), primary_chain: normWorkbenchChain(lp.chains[0] || 'multi'),
        tier: lp.tier, grade: lp.tier === 'head' ? 'S' : 'A', pool_tier: 'featured',
        match_status: identity.match_status, aliases: identity.aliases, deployments: identity.deployments,
        one_liner_zh: lp.known_modes.length > 0 ? `核心玩法涵盖 ${lp.known_modes.slice(0, 3).join(' / ')}` : `${lp.name} 成熟发射台`,
        first_recorded_at: st?.updated_at || '', last_material_change_at: latestEv?.published_at || latestEv?.detected_at || '',
        is_historical_backfill: true, readiness,
        recent_changes: latestEv && substantiveWlEvLabel ? [{ kind: classifyLaunchpadEventKind(latestEv), label_zh: substantiveWlEvLabel, source_channel: latestEv.source_channel, occurred_at: latestEv.published_at || '', received_at: latestEv.received_at || latestEv.detected_at }] : [],
        latest_event: buildLatestEventDto(latestEv),
        events_7d_count: stats7d.by_launchpad.get(lp.id) || 0,
        mentions_72h_scouts: m?.mention_scouts_72h ?? 0, follows_72h_scouts: m?.follow_scouts_72h ?? 0,
        playing_now_score: pn.playing_now_score,
        monitoring: {
          tier: st?.monitoring_tier || (coreStatus === 'confirmed' ? 'core_confirmed' : 'standard'),
          health_status: st?.health_status || 'idle', last_success_at: st?.last_success_at || '',
          rate_limit_until: st?.rate_limit_until || '', last_error: st?.last_error || '',
          is_stale: Boolean(st?.is_stale) || st?.health_status === 'rate_limited' || st?.health_status === 'degraded',
          core_status: coreStatus, core_reason_zh: nom?.nomination_reason_zh || nomEval.reason_zh,
        },
        is_tracked: false, is_unread: true, is_mature_verified: isMatureVerified,
        recommendation_evidence_zh: latestEv && substantiveWlEvLabel
          ? [`${classifyLaunchpadEventKind(latestEv) === 'rule_or_migration' ? '近 7 天规则迁移' : classifyLaunchpadEventKind(latestEv) === 'probe_diff' ? '近 7 天目录变更' : '近 7 天新机制'}：${substantiveWlEvLabel}`]
          : [],
      },
    });
  }

  return {
    entries: Array.from(unified.values()),
    events_7d_count: stats7d.events_7d_count,
    computed_at_ms: nowMs,
  };
}

export function loadUnifiedLaunchpadBaseSnapshot(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): UnifiedLaunchpadBaseSnapshot {
  return withDbReadCache(intelDb, BASE_CACHE_KEY, BASE_CACHE_FRESH_MS, nowMs, () =>
    computeUnifiedLaunchpadBaseSnapshot(intelDb, nowMs),
  );
}
