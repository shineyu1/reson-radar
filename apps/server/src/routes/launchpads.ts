/**
 * Independent Read-Only Launchpad Monitor API Routes (`<= 220L`).
 * - `GET /api/v1/launchpads`
 * - `GET /api/v1/launchpads/events`
 * - `GET /api/v1/launchpads/:id`
 */

import {
  LAUNCHPAD_CHAINS,
  LAUNCHPAD_WATCHLIST,
  classifyLaunchpadEventKind,
  getLaunchpadById,
  isValidLaunchpadChain,
  resolveLaunchpadIdentity,
  type LaunchpadWatchlistEntry,
  type TraceableEvidenceKind,
} from '@reson/core';
import {
  LaunchpadEvidenceLedger,
  LaunchpadRadarStore,
  loadEmergingLaunchpads,
  resolveLaunchpadAvatarUrl,
  validateTraceableEvidenceInput,
  type LaunchpadModeEventRecord,
  type LaunchpadWatchStateRecord,
} from '../launchpad-radar/index.js';
import {
  evaluateProjectPlayingNow,
  formatPlayingNowReasonZh,
  loadPlayingNowMetricsMapCached,
} from '../domain/project-playing-now.js';
import { buildLaunchpadBoard } from '../domain/launchpad-board.js';
import { invalidateLaunchpadBaseCache } from '../domain/launchpad-candidates.js';
import { buildLaunchpadUnifiedDetail } from '../domain/launchpad-detail-builder.js';
import { buildLaunchpadWorkbench } from '../domain/launchpad-workbench.js';
import { withDbReadCache } from '../domain/read-cache.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

function formatWatchState(state: LaunchpadWatchStateRecord) {
  return {
    health_status: state.health_status, monitoring_tier: state.monitoring_tier || 'standard',
    last_x_polled_at: state.last_x_polled_at, last_success_at: state.last_success_at || '',
    rate_limit_until: state.rate_limit_until || '', is_stale: Boolean(state.is_stale),
    last_tweet_id: state.last_tweet_id, last_tweet_at: state.last_tweet_at,
    last_probe_polled_at: state.last_probe_polled_at, last_error: state.last_error, updated_at: state.updated_at,
  };
}

function formatEventWithMeta(ev: LaunchpadModeEventRecord, lp: LaunchpadWatchlistEntry | null, avatarUrl = '') {
  return {
    id: ev.id, launchpad_id: ev.launchpad_id, launchpad_name: lp?.name ?? ev.launchpad_id,
    tier: lp?.tier ?? 'standard', x_handle: lp?.x_handle ?? '', avatar_url: avatarUrl,
    website: lp?.website ?? '', chain: ev.chain, source_channel: ev.source_channel,
    event_stage: ev.event_stage, event_kind: classifyLaunchpadEventKind(ev),
    mode_name: ev.mode_name, summary_zh: ev.summary_zh, raw_text: ev.raw_text || '',
    source_url: ev.source_url, signal_pool_id: ev.signal_pool_id,
    published_at: ev.published_at || '', detected_at: ev.detected_at,
    received_at: ev.received_at || '', is_historical_backfill: Boolean(ev.is_historical_backfill),
  };
}

type RouteCtx = Parameters<RouteDef['handler']>[0];

function handleListLaunchpads(ctx: RouteCtx) {
      const chainParam = String(ctx.url.searchParams.get('chain') || 'all').trim().toLowerCase();
      const tierParam = String(ctx.url.searchParams.get('tier') || 'all').trim().toLowerCase();
      const qParam = String(ctx.url.searchParams.get('q') || '').trim().toLowerCase();
      const nowMs = ctx.deps.nowFn();
      const cacheKey = `launchpads:list:${chainParam}:${tierParam}:${qParam}`;
      const data = withDbReadCache(ctx.deps.intelDb, cacheKey, 90_000, nowMs, () => {
      const store = new LaunchpadRadarStore(ctx.deps.intelDb);
      const states = store.getAllWatchStates();
      const latestByLp = store.getLatestEventsByLaunchpad();
      const stats7d = store.get7dStats(nowMs);
      const playingNowMap = loadPlayingNowMetricsMapCached(ctx.deps.intelDb, nowMs);
      const watchlistHandles = new Set(
        LAUNCHPAD_WATCHLIST.map((lp) => lp.x_handle.toLowerCase()).filter(Boolean),
      );

      const chainFacets = LAUNCHPAD_CHAINS.map((c) => {
        const inChain = LAUNCHPAD_WATCHLIST.filter((lp) => lp.chains.includes(c.slug));
        return {
          slug: c.slug,
          label: c.label,
          count: inChain.length,
          head_count: inChain.filter((lp) => lp.tier === 'head').length,
          events_7d_count: stats7d.by_chain.get(c.slug) || 0,
        };
      });

      const filtered = LAUNCHPAD_WATCHLIST.filter((lp) => {
        if (chainParam !== 'all') {
          if (!isValidLaunchpadChain(chainParam)) return false;
          if (!lp.chains.includes(chainParam)) return false;
        }
        if (tierParam === 'emerging') return false;
        if (tierParam === 'head' || tierParam === 'standard') {
          if (lp.tier !== tierParam) return false;
        }
        if (qParam) {
          const hay = [
            lp.id,
            lp.name,
            lp.x_handle,
            ...lp.chains,
            ...lp.known_modes,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(qParam)) return false;
        }
        return true;
      });

      const projectAvatarMap = store.resolveProjectAvatarMap(
        filtered.filter((lp) => !states.get(lp.id)?.avatar_url).map((lp) => lp.x_handle),
      );

      const watchlistItems = filtered.map((lp) => {
        const st = states.get(lp.id) ?? store.getWatchState(lp.id);
        const latest = latestByLp.get(lp.id) ?? null;
        const avatarUrl = resolveLaunchpadAvatarUrl(st.avatar_url, lp.x_handle, projectAvatarMap);
        const m = playingNowMap.get(lp.x_handle.toLowerCase());
        const pn = evaluateProjectPlayingNow({
          metrics: m,
          poolTier: 'featured',
          grade: lp.tier === 'head' ? 'S' : 'A',
          currentFollowers: 0,
        });
        const m72 = m?.mention_scouts_72h ?? 0;
        const m24 = m?.mention_scouts_24h ?? 0;
        const f72 = m?.follow_scouts_72h ?? 0;
        return {
          id: lp.id,
          name: lp.name,
          chains: lp.chains,
          primary_chain: lp.chains[0],
          tier: lp.tier as 'head' | 'standard' | 'emerging',
          source_kind: 'watchlist' as const,
          is_emerging: false as const,
          x_handle: lp.x_handle,
          avatar_url: avatarUrl,
          founder_handles: lp.founder_handles ?? [],
          website: lp.website,
          github_org: lp.github_org ?? '',
          known_modes: lp.known_modes,
          probes: lp.probes.map((p) => ({ key: p.key, kind: p.kind, label: p.label })),
          sort_order: lp.sort_order,
          watch_state: formatWatchState(st),
          latest_event: latest ? formatEventWithMeta(latest, lp, avatarUrl) : null,
          events_7d_count: stats7d.by_launchpad.get(lp.id) || 0,
          mentions_72h_scouts: m72,
          mentions_24h_scouts: m24,
          follows_72h_scouts: f72,
          playing_now_score: pn.playing_now_score,
          playing_now_reason_zh: pn.playing_now_reason_zh || formatPlayingNowReasonZh(m72, f72),
        };
      });

      const emergingItems = loadEmergingLaunchpads(
        ctx.deps.intelDb,
        watchlistHandles,
        playingNowMap,
        { chainParam, tierParam, qParam },
        nowMs,
      );

      const tierRank = (t: string) => (t === 'head' ? 0 : t === 'emerging' ? 1 : 2);
      const items = [...watchlistItems, ...emergingItems].sort((a, b) => {
        // 1) Launchpads with near-7d new-mode events always rank first (by latest_event.published_at DESC)
        const aHas7d = a.events_7d_count > 0;
        const bHas7d = b.events_7d_count > 0;
        if (aHas7d !== bHas7d) return aHas7d ? -1 : 1;
        if (aHas7d && bHas7d) {
          const aPub = a.latest_event?.published_at || '';
          const bPub = b.latest_event?.published_at || '';
          if (aPub !== bPub) return bPub.localeCompare(aPub);
        }
        // 2) Near-72h scout discussion & playing-now heat
        if (b.mentions_72h_scouts !== a.mentions_72h_scouts) return b.mentions_72h_scouts - a.mentions_72h_scouts;
        if (b.playing_now_score !== a.playing_now_score) return b.playing_now_score - a.playing_now_score;
        if (b.follows_72h_scouts !== a.follows_72h_scouts) return b.follows_72h_scouts - a.follows_72h_scouts;
        // 3) Head > emerging S/A dark horse > standard
        const trDiff = tierRank(a.tier) - tierRank(b.tier);
        if (trDiff !== 0) return trDiff;
        // 4) Declarative sort_order ASC
        return a.sort_order - b.sort_order;
      });

      return {
          summary: {
            total_launchpads: LAUNCHPAD_WATCHLIST.length,
            head_launchpads: LAUNCHPAD_WATCHLIST.filter((lp) => lp.tier === 'head').length,
            emerging_launchpads_count: emergingItems.length,
            events_7d_count: stats7d.events_7d_count,
            live_7d_count: stats7d.live_7d_count,
            teaser_7d_count: stats7d.teaser_7d_count,
          },
          chain_facets: chainFacets,
          emerging_launchpads: emergingItems,
          items,
      };
      });
      return { data };
}

function handleListLaunchpadEvents(ctx: RouteCtx) {
      const chain = String(ctx.url.searchParams.get('chain') || 'all').trim().toLowerCase();
      const tierParam = String(ctx.url.searchParams.get('tier') || 'all').trim().toLowerCase();
      const launchpadId = String(ctx.url.searchParams.get('launchpad_id') || '').trim().toLowerCase();
      const stage = String(ctx.url.searchParams.get('stage') || 'all').trim().toLowerCase();
      const rawLimit = Number(ctx.url.searchParams.get('limit') || 50);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.floor(rawLimit))) : 50;
      const daysParam = ctx.url.searchParams.get('days');
      const parsedDays = daysParam !== null && daysParam.trim() !== '' ? Number(daysParam) : NaN;
      const days = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.floor(parsedDays) : undefined;
      const nowMs = ctx.deps.nowFn();
      const cacheKey = `launchpads:events:${chain}:${tierParam}:${launchpadId}:${stage}:${limit}:${days ?? ''}`;
      const data = withDbReadCache(ctx.deps.intelDb, cacheKey, 60_000, nowMs, () => {
      const store = new LaunchpadRadarStore(ctx.deps.intelDb);
      const needsTierFilter = tierParam === 'head' || tierParam === 'standard';
      const rawRows = store.listEvents({
        chain,
        launchpadId,
        stage,
        days,
        nowMs,
        limit: needsTierFilter ? Math.min(400, limit * 4) : limit,
      });
      const rows = needsTierFilter
        ? rawRows
            .filter((ev) => (getLaunchpadById(ev.launchpad_id)?.tier ?? 'standard') === tierParam)
            .slice(0, limit)
        : rawRows;

      const states = store.getAllWatchStates();
      const missingHandles: string[] = [];
      for (const ev of rows) {
        const lp = getLaunchpadById(ev.launchpad_id);
        if (lp?.x_handle && !states.get(ev.launchpad_id)?.avatar_url) {
          missingHandles.push(lp.x_handle);
        }
      }
      const projectAvatarMap = store.resolveProjectAvatarMap(missingHandles);

      const items = rows.map((ev) => {
        const lp = getLaunchpadById(ev.launchpad_id);
        const avatarUrl = resolveLaunchpadAvatarUrl(
          states.get(ev.launchpad_id)?.avatar_url,
          lp?.x_handle,
          projectAvatarMap,
        );
        return formatEventWithMeta(ev, lp, avatarUrl);
      });
      return {
          total: items.length,
          items,
      };
      });
      return { data };
}

function handleLaunchpadBoard(ctx: RouteCtx) {
  const sp = ctx.url.searchParams;
  const rawLimit = Number(sp.get('limit_per_col') || 60);
  const limitPerCol = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 60;
  return {
    data: buildLaunchpadBoard(ctx.deps.appDb, ctx.deps.intelDb, {
      chain: sp.get('chain') || 'all',
      q: sp.get('q') || '',
      unreadOnly: sp.get('unread_only') === '1' || sp.get('unread_only') === 'true',
      limitPerCol,
      userId: ctx.auth.activeUserId,
      nowMs: ctx.deps.nowFn(),
    }),
  };
}

function handleLaunchpadWorkbench(ctx: RouteCtx) {
  const sp = ctx.url.searchParams;
  return {
    data: buildLaunchpadWorkbench(ctx.deps.appDb, ctx.deps.intelDb, {
      tab: sp.get('tab') || 'overview',
      chain: sp.get('chain') || 'all',
      days: sp.get('days') || 'all',
      readState: sp.get('read_state') || 'all',
      q: sp.get('q') || '',
      page: Number(sp.get('page') || 1),
      pageSize: Number(sp.get('page_size') || 24),
      userId: ctx.auth.activeUserId,
      nowMs: ctx.deps.nowFn(),
    }),
  };
}

async function handleCoreNominationConfirm(ctx: RouteCtx) {
  const rawId = String(ctx.params.id || '').trim();
  const body = await readJsonBody<Record<string, unknown>>(ctx.req);
  const decision = body.decision === 'rejected' ? 'rejected' : 'confirmed';
  const identity = resolveLaunchpadIdentity({ id: rawId, handle: rawId });
  const ledger = new LaunchpadEvidenceLedger(ctx.deps.intelDb);
  const nowIso = new Date(ctx.deps.nowFn()).toISOString();
  if (!ledger.getCoreNomination(identity.canonical_id)) {
    ledger.upsertCoreNomination({
      canonical_id: identity.canonical_id,
      handle: identity.primary_handle,
      brand_name: identity.brand_name,
      primary_chain: identity.deployments[0]?.chain || 'multi',
      nomination_reason_code: String(body.reason_code || 'manual_nomination'),
      nomination_reason_zh: String(body.reason_zh || '人工提名确认'),
      nowIso,
    });
  }
  const updated = ledger.confirmCoreNomination(
    identity.canonical_id,
    decision,
    ctx.auth.activeUserId || 'admin',
    nowIso,
  );
  invalidateLaunchpadBaseCache(ctx.deps.intelDb);
  return { data: updated };
}

const VALID_EVIDENCE_KINDS = new Set<TraceableEvidenceKind>([
  'public_open_confirmed',
  'public_create_confirmed',
  'first_public_token_confirmed',
  'first_observed_token',
  'platform_token_live',
  'mature_operating_confirmed',
]);

async function handleRecordLaunchpadEvidence(ctx: RouteCtx) {
  const rawId = String(ctx.params.id || '').trim();
  const body = await readJsonBody<Record<string, unknown>>(ctx.req);
  const kind = String(body.evidence_kind || '').trim() as TraceableEvidenceKind;
  if (!VALID_EVIDENCE_KINDS.has(kind)) {
    throw new HttpError(400, 'INVALID_EVIDENCE_KIND', `Unsupported evidence_kind: ${kind}`);
  }
  const check = validateTraceableEvidenceInput({
    rawId,
    chain: String(body.chain || ''),
    sourceUrl: String(body.source_url || ''),
    occurredAt: String(body.occurred_at || ''),
    summaryZh: String(body.summary_zh || ''),
  });
  if (!check.ok) {
    throw new HttpError(400, check.code, check.message);
  }
  const nowIso = new Date(ctx.deps.nowFn()).toISOString();
  const saved = new LaunchpadEvidenceLedger(ctx.deps.intelDb).recordTraceableEvidence({
    canonical_id: check.canonicalId,
    handle: check.primaryHandle,
    chain: check.chain,
    evidence_kind: kind,
    source_url: check.sourceUrl,
    occurred_at: String(body.occurred_at || '').trim(),
    received_at: String(body.received_at || nowIso),
    source_channel: String(body.source_channel || 'verified_ledger'),
    summary_zh: String(body.summary_zh || '').trim(),
    is_historical_backfill: Boolean(body.is_historical_backfill),
    nowIso,
  });
  if (saved.inserted) invalidateLaunchpadBaseCache(ctx.deps.intelDb);
  return { data: { ...saved, canonical_id: check.canonicalId, chain: check.chain, evidence_kind: kind } };
}

export const launchpadRoutes: RouteDef[] = [
  { method: 'GET', pattern: '/api/v1/launchpads', access: 'public', handler: handleListLaunchpads },
  { method: 'GET', pattern: '/api/v1/launchpads/workbench', access: 'public', handler: handleLaunchpadWorkbench },
  { method: 'GET', pattern: '/api/v1/launchpads/board', access: 'public', handler: handleLaunchpadBoard },
  { method: 'GET', pattern: '/api/v1/launchpads/events', access: 'public', handler: handleListLaunchpadEvents },
  { method: 'GET', pattern: '/api/v1/admin/launchpads', access: 'admin', handler: handleListLaunchpads },
  { method: 'GET', pattern: '/api/v1/admin/launchpads/events', access: 'admin', handler: handleListLaunchpadEvents },
  { method: 'POST', pattern: '/api/v1/launchpads/:id/core-confirm', access: 'admin', handler: handleCoreNominationConfirm },
  { method: 'POST', pattern: '/api/v1/launchpads/:id/evidence', access: 'admin', handler: handleRecordLaunchpadEvidence },
  {
    method: 'GET',
    pattern: '/api/v1/launchpads/:id',
    access: 'public',
    handler: (ctx) => {
      const detail = buildLaunchpadUnifiedDetail(
        ctx.deps.appDb,
        ctx.deps.intelDb,
        ctx.params.id || '',
        ctx.auth.activeUserId,
        ctx.deps.nowFn(),
      );
      if (!detail) {
        throw new HttpError(404, 'LAUNCHPAD_NOT_FOUND', `Launchpad not found: ${ctx.params.id}`);
      }
      return { data: detail };
    },
  },
];
