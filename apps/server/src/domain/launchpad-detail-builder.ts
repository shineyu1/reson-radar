/**
 * Unified Launchpad Detail & Evidence Timeline Builder (`<= 280L`).
 * Resolves static watchlist IDs, aliases, `lp_*`, `emerging_*`, and raw project handles
 * into one consistent detail dossier with independent readiness states, probe diff history,
 * chronological evidence timeline, and personal tracking/notification state.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  classifyLaunchpadEventKind,
  evaluateCoreTierNomination,
  evaluateLaunchpadReadiness,
  resolveLaunchpadIdentity,
  type LaunchpadReadinessResult,
} from '@reson/core';
import { UserProjectStateRepository } from '@reson/db';
import {
  LaunchpadEvidenceLedger,
  LaunchpadRadarStore,
  resolveLaunchpadAvatarUrl,
  type StoredProbeSnapshot,
} from '../launchpad-radar/index.js';
import { isPlatformOpenMilestone, normWorkbenchChain } from './launchpad-workbench-helpers.js';
import type { ProjectRow } from './project-types.js';

export interface EvidenceTimelineNode {
  id: string;
  node_type: string;
  label_zh: string;
  occurred_at: string;
  received_at: string;
  source_channel: string;
  source_url: string;
  summary_zh: string;
  is_historical_backfill: boolean;
  is_unknown?: boolean;
}

function parseJsonObject<T>(raw: string | undefined, fallback: T): T {
  try {
    const parsed = JSON.parse(raw || '');
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function loadProjectByAnyHandle(intelDb: DatabaseSync, candidates: string[]): ProjectRow | null {
  const clean = Array.from(new Set(candidates.map((c) => c.trim().replace(/^@+/, '').toLowerCase()).filter(Boolean)));
  if (clean.length === 0) return null;
  try {
    const ph = clean.map(() => '?').join(',');
    const row = intelDb
      .prepare(`SELECT * FROM projects WHERE LOWER(handle) IN (${ph}) ORDER BY COALESCE(NULLIF(first_seen_at, ''), created_at) ASC LIMIT 1`)
      .get(...clean) as unknown as ProjectRow | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

export function buildLaunchpadUnifiedDetail(
  appDb: DatabaseSync | null,
  intelDb: DatabaseSync,
  rawIdOrHandle: string,
  userId?: string | null,
  nowMs: number = Date.now(),
) {
  const cleanInput = String(rawIdOrHandle || '').trim();
  const stripped = cleanInput.replace(/^(?:emerging_|lp_)/i, '').replace(/^@+/, '');
  const initialIdentity = resolveLaunchpadIdentity({ id: cleanInput, handle: stripped });
  const wl = initialIdentity.watchlist_entry;

  const projectRow = loadProjectByAnyHandle(intelDb, [
    stripped,
    initialIdentity.primary_handle,
    ...initialIdentity.aliases,
  ]);
  if (!wl && !projectRow) return null;

  const identity = resolveLaunchpadIdentity({
    id: wl?.id ?? cleanInput,
    handle: wl?.x_handle || projectRow?.handle || stripped,
    name: wl?.name || projectRow?.display_name || stripped,
    website: wl?.website || projectRow?.website_url || '',
    chains: wl?.chains ?? (projectRow?.chain_slug ? [normWorkbenchChain(projectRow.chain_slug)] : ['multi']),
  });

  const store = new LaunchpadRadarStore(intelDb);
  const ledger = new LaunchpadEvidenceLedger(intelDb);
  const state = store.getWatchState(identity.canonical_id);
  const projectAvatarMap = state.avatar_url
    ? new Map<string, string>()
    : store.resolveProjectAvatarMap([identity.primary_handle]);
  const avatarUrl =
    String(projectRow?.avatar_url || '').trim() ||
    resolveLaunchpadAvatarUrl(state.avatar_url, identity.primary_handle, projectAvatarMap);

  const snapshots = parseJsonObject<Record<string, StoredProbeSnapshot>>(state.probe_snapshots_json, {});
  const probeHistory = parseJsonObject<Array<Record<string, unknown>>>(state.probe_history_json, []);
  const rawEvents = store.listEvents({ launchpadId: identity.canonical_id, limit: 100 });
  const events = rawEvents.map((ev) => ({
    id: ev.id,
    launchpad_id: ev.launchpad_id,
    launchpad_name: identity.brand_name,
    tier: wl?.tier ?? 'emerging',
    x_handle: identity.primary_handle,
    avatar_url: avatarUrl,
    website: wl?.website ?? projectRow?.website_url ?? '',
    chain: ev.chain,
    source_channel: ev.source_channel,
    event_stage: ev.event_stage,
    event_kind: classifyLaunchpadEventKind(ev),
    mode_name: ev.mode_name,
    summary_zh: ev.summary_zh,
    raw_text: ev.raw_text || '',
    source_url: ev.source_url,
    signal_pool_id: ev.signal_pool_id,
    published_at: ev.published_at || '',
    detected_at: ev.detected_at,
    received_at: ev.received_at || '',
    is_historical_backfill: Boolean(ev.is_historical_backfill),
  }));

  let nextMilestoneStartsAt: string | null = null;
  if (projectRow?.handle) {
    try {
      const msRows = intelDb
        .prepare(
          `SELECT stage_key, stage_name_zh, stage_name_en, time_label_zh, time_label_en, starts_at
           FROM project_milestones
           WHERE LOWER(project_handle) = ? AND status != 'ended' AND COALESCE(starts_at, '') != ''
           ORDER BY starts_at ASC`,
        )
        .all(projectRow.handle.toLowerCase()) as Array<{
          stage_key?: string;
          stage_name_zh?: string;
          stage_name_en?: string;
          time_label_zh?: string;
          time_label_en?: string;
          starts_at?: string;
        }>;
      const validMs = msRows.find((r) => Boolean(r.starts_at) && isPlatformOpenMilestone(r));
      if (validMs?.starts_at) nextMilestoneStartsAt = validMs.starts_at;
    } catch { /* optional table */ }
  }

  const ledgerRows = ledger.listByCanonicalOrHandle(identity.canonical_id, identity.primary_handle, 80);
  const traceableEvs = ledger.listAllTraceableEvidenceMap().get(identity.canonical_id) ?? [];

  const readiness: LaunchpadReadinessResult = evaluateLaunchpadReadiness(
    {
      handle: identity.primary_handle,
      name: identity.brand_name,
      website: wl?.website || projectRow?.website_url || '',
      chains: identity.deployments.map((d) => d.chain),
      one_liner_zh: projectRow?.one_liner_zh || '',
      one_liner_en: projectRow?.one_liner_en || '',
      stage: projectRow?.stage || '',
      token_status: projectRow?.token_status || '',
      in_watchlist: Boolean(wl),
      announced_open_at: nextMilestoneStartsAt,
      traceable_evidence: traceableEvs,
    },
    nowMs,
  );

  let isTracked = false;
  let isUnread = true;
  let userTrackedAt = '';
  if (appDb && userId) {
    try {
      const states = new UserProjectStateRepository(appDb).listByUser(userId);
      const aliasSet = new Set([identity.primary_handle.toLowerCase(), ...identity.aliases, identity.canonical_id.toLowerCase()]);
      const hit = states.find((s) => aliasSet.has(s.projectHandle.toLowerCase()));
      if (hit) {
        isTracked = ['tracking', 'participated', 'claimable', 'claimed'].includes(hit.workState) && !hit.mutedAt;
        isUnread = !hit.isRead && !hit.lastSeenAt;
        if (isTracked) userTrackedAt = hit.updatedAt || '';
      }
    } catch { /* optional appDb */ }
  }

  const firstRecordedAt = String(projectRow?.first_seen_at || projectRow?.created_at || state.updated_at || '').trim();
  const timeline: EvidenceTimelineNode[] = [];

  if (firstRecordedAt) {
    timeline.push({
      id: `sys_rec_${identity.canonical_id}`,
      node_type: 'ingested',
      label_zh: '本站首次收录',
      occurred_at: firstRecordedAt,
      received_at: firstRecordedAt,
      source_channel: wl ? 'watchlist' : 'radar_capture',
      source_url: wl?.website || projectRow?.website_url || '',
      summary_zh: '首次入库并锁定不可变收录时间',
      is_historical_backfill: false,
    });
  }
  if (userTrackedAt) {
    timeline.push({
      id: `user_track_${identity.canonical_id}`,
      node_type: 'user_tracked',
      label_zh: '手动特别追踪',
      occurred_at: userTrackedAt,
      received_at: userTrackedAt,
      source_channel: 'user_action',
      source_url: '',
      summary_zh: '已开启个人追踪并提高巡检优先级，按偏好接收浏览器/TG通知',
      is_historical_backfill: false,
    });
  }
  for (const r of ledgerRows) {
    timeline.push({
      id: r.id,
      node_type: r.node_type,
      label_zh:
        r.node_type === 'probe_diff'
          ? '目录探针变更'
          : r.node_type === 'public_open_confirmed'
            ? '主网开放实证'
            : r.node_type === 'public_create_confirmed'
              ? '公众创建实证'
              : r.node_type === 'first_public_token_confirmed'
                ? '首个公众可交易币（完整历史）'
                : r.node_type === 'first_observed_token'
                  ? '首个观测代币（非完整历史）'
                  : r.node_type === 'mature_operating_confirmed'
                    ? '成熟运营实证'
                    : r.node_type === 'mainnet_evidence'
                      ? '公开主网证据'
                      : r.node_type === 'first_public_token'
                        ? '首个公众可交易币'
                        : r.node_type === 'delivery_receipt'
                          ? '通知送达回执'
                          : '官方动态留痕',
      occurred_at: r.occurred_at,
      received_at: r.received_at,
      source_channel: r.source_channel,
      source_url: r.source_url,
      summary_zh: r.summary_zh,
      is_historical_backfill: Boolean(r.is_historical_backfill),
    });
  }
  if (!timeline.some((n) => n.node_type === 'first_public_token_confirmed' || n.node_type === 'first_observed_token' || n.node_type === 'first_public_token')) {
    timeline.push({
      id: `unknown_first_token_${identity.canonical_id}`,
      node_type: 'first_public_token',
      label_zh: '首个公众可交易币',
      occurred_at: '',
      received_at: '',
      source_channel: '',
      source_url: '',
      summary_zh: '未知（缺可核公开主网完整历史首币证据）',
      is_historical_backfill: false,
      is_unknown: true,
    });
  }

  const probes = (wl?.probes ?? []).map((p) => {
    const snap = snapshots[p.key];
    return {
      key: p.key,
      kind: p.kind,
      label: p.label,
      url: p.url,
      status: snap?.status ?? 'idle',
      item_count: snap?.items?.length ?? 0,
      last_checked_at: snap?.last_checked_at ?? '',
      last_error: snap?.last_error ?? '',
    };
  });

  const coreNomination =
    ledger.getCoreNomination(identity.canonical_id) ??
    (() => {
      const evalNom = evaluateCoreTierNomination({
        isHeadWatchlist: wl?.tier === 'head',
        knownModesCount: wl?.known_modes?.length ?? 0,
        events30dCount: events.length,
      });
      return {
        canonical_id: identity.canonical_id,
        status: evalNom.eligible ? 'nominated' : 'standard',
        nomination_reason_code: evalNom.reason_code,
        nomination_reason_zh: evalNom.reason_zh,
        confirmed_by: '',
        confirmed_at: '',
      };
    })();

  const isStale =
    Boolean(state.is_stale) ||
    state.health_status === 'rate_limited' ||
    state.health_status === 'degraded' ||
    (state.last_success_at ? nowMs - Date.parse(state.last_success_at) > 45 * 60_000 : true);

  return {
    launchpad: {
      id: identity.canonical_id,
      canonical_id: identity.canonical_id,
      name: identity.brand_name,
      chains: identity.deployments.map((d) => d.chain),
      primary_chain: identity.deployments[0]?.chain || 'multi',
      tier: wl?.tier ?? 'emerging',
      match_status: identity.match_status,
      aliases: identity.aliases,
      domains: identity.domains,
      deployments: identity.deployments,
      x_handle: identity.primary_handle,
      avatar_url: avatarUrl,
      founder_handles: wl?.founder_handles ?? [],
      website: wl?.website || projectRow?.website_url || '',
      github_org: wl?.github_org ?? '',
      known_modes: wl?.known_modes ?? [],
      one_liner_zh: projectRow?.one_liner_zh || '',
      first_recorded_at: firstRecordedAt,
      sort_order: wl?.sort_order ?? 1200,
    },
    readiness,
    watch_state: {
      health_status: state.health_status,
      monitoring_tier: isTracked ? 'boosted_tracked' : state.monitoring_tier || (wl?.tier === 'head' ? 'core_confirmed' : 'standard'),
      last_x_polled_at: state.last_x_polled_at,
      last_success_at: state.last_success_at || '',
      rate_limit_until: state.rate_limit_until || '',
      is_stale: isStale,
      last_tweet_id: state.last_tweet_id,
      last_tweet_at: state.last_tweet_at,
      last_probe_polled_at: state.last_probe_polled_at,
      last_error: state.last_error,
      updated_at: state.updated_at,
    },
    core_nomination: coreNomination,
    is_tracked: isTracked,
    is_unread: isUnread,
    notification_policy: {
      active_push_enabled: isTracked,
      channels_note_zh: isTracked
        ? '仅对本人特别追踪平台按偏好发送浏览器或 Telegram 通知'
        : '未手动特别追踪，绝不发送主动通知',
    },
    probes,
    probe_history: probeHistory.slice(0, 15),
    events,
    evidence_timeline: timeline,
  };
}
