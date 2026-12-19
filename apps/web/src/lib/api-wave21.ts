import { ApiError, apiRequest } from './api-client';
import { invalidateSwrPrefix } from './api-swr-cache';
import { adaptProjectDetail } from './api-adapters';
import { asArr, asBool, asNum, asStr, type AnyRec } from './adapters-domain';
import { sanitizeUserCopy } from './copy-guard';
import { extractInboxCounts, extractProjectInboxFields } from './inbox-v22-api';
import type {
  CalendarSAutoRemindState, DiscoverMorningBrief, DiscoverQuickViewCounts, DiscoverResponse, DiscoverSectorSlug,
  GrowthLedgerEntryDto, MarkProjectSeenResult, MarkProjectsSeenBatchResult, MomentumQuadrant,
  MorningBriefSpotlight, PlayingNowTop3Item, ProjectBioDiffItem, ProjectDetail, ProjectSummary,
  ProjectTrackingTelemetryDto, RefreshPulseResponse, SectorFacetItem, SharePreviewDto,
  SybilSurgeStatus, TrackingHeatStatus, UpcomingInferredItemDto,
} from '../types/api';

function normSybil(raw: unknown): SybilSurgeStatus {
  const s = asStr(raw).toLowerCase();
  return s === 'organic' || s === 'watch' || s === 'suspected_farm' ? s : 'unknown';
}

function normQuadrant(raw: unknown): MomentumQuadrant {
  const s = asStr(raw).toLowerCase();
  return s === 'hot_now' || s === 'rising_early' || s === 'cooling' ? s : 'steady';
}

function adaptSpotlight(raw: unknown): MorningBriefSpotlight | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const handle = asStr(r.handle).replace(/^@+/, '').trim();
  if (!handle) return null;
  return {
    handle,
    display_name: sanitizeUserCopy(asStr(r.display_name || r.name || handle)),
    avatar_url: asStr(r.avatar_url) || null,
    grade: asStr(r.grade) ? asStr(r.grade).toUpperCase() : null,
    followers_now: asNum(r.followers_now ?? r.current_followers),
    followers_24h_pct: asNum(r.followers_24h_pct),
    smart_delta_24h: asNum(r.smart_delta_24h),
    smart_endorser_count: asNum(r.smart_endorser_count ?? r.smart_count),
    metric_label_zh: sanitizeUserCopy(asStr(r.metric_label_zh)) || null,
    metric_label_en: sanitizeUserCopy(asStr(r.metric_label_en)) || null,
  };
}

function normHeat(raw: unknown): TrackingHeatStatus {
  const s = asStr(raw).toLowerCase();
  return s === 'heating' || s === 'cooling' ? s : 'steady';
}

export function extractSummaryWave21Fields(raw: AnyRec, locked: boolean): Partial<ProjectSummary> {
  const is_pre_launch = typeof raw.is_pre_launch === 'boolean' ? raw.is_pre_launch : undefined;
  if (locked) return is_pre_launch !== undefined ? { is_pre_launch } : {};
  return {
    sector_slug: asStr(raw.sector_slug) || undefined,
    sector_label_zh: sanitizeUserCopy(asStr(raw.sector_label_zh)) || null,
    sector_label_en: sanitizeUserCopy(asStr(raw.sector_label_en)) || null,
    sybil_status: normSybil(raw.sybil_status),
    sybil_confidence: asNum(raw.sybil_confidence) ?? 0,
    sybil_reason_zh: sanitizeUserCopy(asStr(raw.sybil_reason_zh)) || null,
    smart_delta_24h: asNum(raw.smart_delta_24h) ?? 0,
    smart_delta_7d: asNum(raw.smart_delta_7d) ?? undefined,
    momentum_quadrant: normQuadrant(raw.momentum_quadrant),
    heat_status: raw.heat_status ? normHeat(raw.heat_status) : undefined,
    heat_label_zh: sanitizeUserCopy(asStr(raw.heat_label_zh)) || null,
    heat_label_en: sanitizeUserCopy(asStr(raw.heat_label_en)) || null,
    last_checked_at: asStr(raw.last_checked_at) || null,
    seen_at: asStr(raw.seen_at) || null,
    is_seen: typeof raw.is_seen === 'boolean' ? raw.is_seen : undefined,
    has_fresh_catalyst: typeof raw.has_fresh_catalyst === 'boolean' ? raw.has_fresh_catalyst : undefined,
    is_pre_launch,
    ...extractProjectInboxFields(raw, locked),
  };
}

function adaptTrackingTelemetry(raw: unknown): ProjectTrackingTelemetryDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const growth_ledger: GrowthLedgerEntryDto[] = asArr<AnyRec>(r.growth_ledger).map((g, idx) => ({
    id: asStr(g.id, `gl-${idx}`),
    kind: asStr(g.kind) === 'follower_milestone' ? 'follower_milestone' : 'profile_change',
    field_name: asStr(g.field_name) || undefined,
    label_zh: sanitizeUserCopy(asStr(g.label_zh)),
    label_en: sanitizeUserCopy(asStr(g.label_en || g.label_zh)),
    detail_zh: sanitizeUserCopy(asStr(g.detail_zh)),
    detail_en: sanitizeUserCopy(asStr(g.detail_en || g.detail_zh)),
    old_value: sanitizeUserCopy(asStr(g.old_value)) || undefined,
    new_value: sanitizeUserCopy(asStr(g.new_value)) || undefined,
    followers_from: asNum(g.followers_from) ?? undefined,
    followers_to: asNum(g.followers_to) ?? undefined,
    is_strong: asBool(g.is_strong),
    occurred_at: asStr(g.occurred_at),
  }));
  const upcoming_inferred: UpcomingInferredItemDto[] = asArr<AnyRec>(r.upcoming_inferred).map((u, idx) => ({
    id: asStr(u.id, `up-${idx}`),
    title_zh: sanitizeUserCopy(asStr(u.title_zh)),
    title_en: sanitizeUserCopy(asStr(u.title_en || u.title_zh)),
    date_label_zh: sanitizeUserCopy(asStr(u.date_label_zh)),
    date_label_en: sanitizeUserCopy(asStr(u.date_label_en || u.date_label_zh)),
    target_at: asStr(u.target_at) || null,
    is_inferred: asBool(u.is_inferred),
    source_url: asStr(u.source_url),
    occurred_at: asStr(u.occurred_at),
  }));
  return {
    followers_now: asNum(r.followers_now) ?? 0,
    followers_24h_delta: asNum(r.followers_24h_delta) ?? 0,
    followers_24h_pct: asNum(r.followers_24h_pct) ?? 0,
    followers_7d_delta: asNum(r.followers_7d_delta) ?? 0,
    followers_7d_pct: asNum(r.followers_7d_pct) ?? 0,
    sparkline_7d: asArr<number>(r.sparkline_7d).map((n) => Number(n || 0)),
    smart_total: asNum(r.smart_total) ?? 0,
    smart_delta_24h: asNum(r.smart_delta_24h) ?? 0,
    smart_delta_7d: asNum(r.smart_delta_7d) ?? 0,
    heat_status: normHeat(r.heat_status),
    heat_label_zh: sanitizeUserCopy(asStr(r.heat_label_zh, '平稳')),
    heat_label_en: sanitizeUserCopy(asStr(r.heat_label_en, 'Steady')),
    heat_reason_zh: sanitizeUserCopy(asStr(r.heat_reason_zh)),
    heat_reason_en: sanitizeUserCopy(asStr(r.heat_reason_en || r.heat_reason_zh)),
    last_checked_at: asStr(r.last_checked_at) || null,
    growth_ledger,
    upcoming_inferred,
  };
}

export function extractDetailWave21Fields(raw: AnyRec): Partial<ProjectDetail> {
  const bio_diffs: ProjectBioDiffItem[] = asArr<AnyRec>(raw.bio_diffs).map((d, idx) => ({
    id: (d.id as string | number) ?? `bd-${idx}`,
    field_name: asStr(d.field_name, 'bio'),
    old_value: sanitizeUserCopy(asStr(d.old_value)),
    new_value: sanitizeUserCopy(asStr(d.new_value)),
    summary_zh: sanitizeUserCopy(asStr(d.summary_zh)),
    summary_en: sanitizeUserCopy(asStr(d.summary_en)) || undefined,
    detected_at: asStr(d.detected_at || d.created_at),
  }));
  return { bio_diffs, tracking_telemetry: adaptTrackingTelemetry(raw.tracking_telemetry) };
}

function extractQuickViewCounts(raw: AnyRec, facetsObj: AnyRec | null): DiscoverQuickViewCounts | undefined {
  const top = raw.quick_view_counts && typeof raw.quick_view_counts === 'object' ? (raw.quick_view_counts as AnyRec) : null;
  const nested = facetsObj?.quick_view_counts && typeof facetsObj.quick_view_counts === 'object' ? (facetsObj.quick_view_counts as AnyRec) : null;
  if (!top && !nested) return undefined;
  const memeRaw = asNum(top?.meme_launchpad ?? nested?.meme_launchpad);
  const btcRaw = asNum(top?.btc_ecosystem ?? nested?.btc_ecosystem);
  const gamefiRaw = asNum(top?.gamefi ?? nested?.gamefi);
  if (memeRaw === null && btcRaw === null && gamefiRaw === null) return undefined;
  return {
    ...(memeRaw !== null ? { meme_launchpad: Math.max(0, Math.floor(memeRaw)) } : {}),
    ...(btcRaw !== null ? { btc_ecosystem: Math.max(0, Math.floor(btcRaw)) } : {}),
    ...(gamefiRaw !== null ? { gamefi: Math.max(0, Math.floor(gamefiRaw)) } : {}),
  };
}

function adaptPlayingNowTop3(raw: unknown): PlayingNowTop3Item[] {
  return asArr<AnyRec>(raw)
    .map((r) => {
      const handle = asStr(r.handle).replace(/^@+/, '').trim();
      if (!handle) return null;
      return {
        handle,
        display_name: sanitizeUserCopy(asStr(r.display_name || r.name || handle)),
        grade: asStr(r.grade, 'B').toUpperCase(),
        pool_tier: asStr(r.pool_tier) || undefined,
        chain_label: sanitizeUserCopy(asStr(r.chain_label || r.chain_slug)) || undefined,
        playing_now_score: asNum(r.playing_now_score) ?? 0,
        playing_now_reason_zh: sanitizeUserCopy(asStr(r.playing_now_reason_zh)),
        mention_scouts_72h: asNum(r.mention_scouts_72h) ?? undefined,
        mention_scouts_24h: asNum(r.mention_scouts_24h) ?? undefined,
        follow_scouts_72h: asNum(r.follow_scouts_72h) ?? undefined,
        followers_now: asNum(r.followers_now) ?? undefined,
        one_liner_zh: sanitizeUserCopy(asStr(r.one_liner_zh)) || undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .slice(0, 3);
}

export function extractDiscoverWave21Meta(
  raw: AnyRec,
): Pick<DiscoverResponse, 'morning_brief' | 'sector_facets' | 'quick_view_counts' | 'unread_count' | 'inbox_counts'> {
  const mb = raw.morning_brief && typeof raw.morning_brief === 'object' ? (raw.morning_brief as AnyRec) : null;
  const morning_brief: DiscoverMorningBrief | null = mb
    ? {
        new_24h_count: asNum(mb.new_24h_count) ?? 0,
        s_grade_24h_count: asNum(mb.s_grade_24h_count) ?? 0,
        top_smart_focus: adaptSpotlight(mb.top_smart_focus),
        fastest_organic_riser: adaptSpotlight(mb.fastest_organic_riser),
        playing_now_top3: adaptPlayingNowTop3(mb.playing_now_top3),
      }
    : null;
  const facetsObj = raw.facets && typeof raw.facets === 'object' ? (raw.facets as AnyRec) : null;
  const rawSectors = asArr<AnyRec>(raw.sector_facets || facetsObj?.sector_facets || facetsObj?.sectors);
  const sector_facets: SectorFacetItem[] = rawSectors
    .map((s) => ({
      slug: asStr(s.slug, 'all') as DiscoverSectorSlug,
      label_zh: sanitizeUserCopy(asStr(s.label_zh || s.slug)),
      label_en: sanitizeUserCopy(asStr(s.label_en || s.label_zh || s.slug)),
      count: asNum(s.count) ?? 0,
    }))
    .filter((s) => Boolean(s.slug));
  const quick_view_counts = extractQuickViewCounts(raw, facetsObj);
  const inbox_counts = extractInboxCounts(raw, facetsObj);
  const unreadRaw = asNum(raw.unread_count);
  return {
    morning_brief,
    sector_facets,
    ...(quick_view_counts ? { quick_view_counts } : {}),
    ...(inbox_counts ? { inbox_counts } : {}),
    ...(unreadRaw !== null ? { unread_count: Math.max(0, Math.floor(unreadRaw)) } : {}),
  };
}

export async function refreshProjectLivePulse(handle: string): Promise<RefreshPulseResponse> {
  const clean = handle.replace(/^@+/, '').trim();
  const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}/refresh-pulse`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  const refreshed = asBool(raw.refreshed);
  if (refreshed) {
    invalidateSwrPrefix('discover:');
    invalidateSwrPrefix('heavyweights:');
    invalidateSwrPrefix('tracking:');
  }
  return {
    refreshed,
    cooldown_remaining_sec: asNum(raw.cooldown_remaining_sec) ?? 0,
    followers_now: asNum(raw.followers_now),
    followers_24h_delta: asNum(raw.followers_24h_delta),
    sybil_status: normSybil(raw.sybil_status),
    bio_changed: asBool(raw.bio_changed),
    detail: raw.detail && typeof raw.detail === 'object' ? adaptProjectDetail(raw.detail as AnyRec) : null,
  };
}

export async function fetchProjectSharePreview(handle: string): Promise<SharePreviewDto> {
  const clean = handle.replace(/^@+/, '').trim();
  const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}/share-preview`);
  return {
    handle: asStr(raw.handle, clean).replace(/^@+/, ''),
    display_name: sanitizeUserCopy(asStr(raw.display_name || raw.name || clean)),
    avatar_url: asStr(raw.avatar_url) || null,
    grade: asStr(raw.grade) ? asStr(raw.grade).toUpperCase() : null,
    chain: asStr(raw.chain) || null,
    sector_label_zh: sanitizeUserCopy(asStr(raw.sector_label_zh)) || null,
    followers_first_seen: asNum(raw.followers_first_seen),
    followers_now: asNum(raw.followers_now),
    smart_endorser_count: asNum(raw.smart_endorser_count) ?? 0,
    institutional_count: asNum(raw.institutional_count) ?? 0,
    locked_for_guest: asBool(raw.locked_for_guest),
    one_liner_teaser_zh: sanitizeUserCopy(asStr(raw.one_liner_teaser_zh)) || null,
  };
}

export async function fetchCalendarSAutoRemind(): Promise<CalendarSAutoRemindState> {
  const raw = await apiRequest<AnyRec>('/api/v1/calendar/s-auto-remind');
  return { enabled: asBool(raw.enabled), is_pro: typeof raw.is_pro === 'boolean' ? raw.is_pro : undefined };
}

export async function toggleCalendarSAutoRemind(enabled: boolean): Promise<CalendarSAutoRemindState> {
  const raw = await apiRequest<AnyRec>('/api/v1/calendar/s-auto-remind', {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
  return { enabled: asBool(raw.enabled), is_pro: typeof raw.is_pro === 'boolean' ? raw.is_pro : undefined };
}

export async function markAllTrackingRead(): Promise<{ ok: boolean; updated_count: number; marked_at: string }> {
  const raw = await apiRequest<AnyRec>('/api/v1/tracking/mark-all-read', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  invalidateSwrPrefix('tracking:');
  invalidateSwrPrefix('discover:');
  return {
    ok: asBool(raw.ok),
    updated_count: asNum(raw.updated_count) ?? 0,
    marked_at: asStr(raw.marked_at),
  };
}

function isAuthIgnoredError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

/**
 * Silently marks a single project as seen (`POST /api/v1/projects/:handle/seen`).
 * Gracefully ignores unauthenticated (401/403) and transient errors with zero user-facing error toasts.
 */
export async function markProjectSeenSilent(handle: string): Promise<MarkProjectSeenResult> {
  const clean = String(handle || '').replace(/^@+/, '').trim();
  if (!clean || clean.startsWith('locked-')) return { ok: false };
  try {
    const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}/seen`, {
      method: 'POST',
      body: JSON.stringify({}),
      timeoutMs: 6_000,
    });
    invalidateSwrPrefix('discover:');
    return {
      ok: asBool(raw.success) || true,
      handle: asStr(raw.handle, clean),
      seen_at: asStr(raw.seen_at) || null,
      is_seen: typeof raw.is_seen === 'boolean' ? raw.is_seen : true,
    };
  } catch (err) {
    return { ok: false, skipped_auth: isAuthIgnoredError(err) };
  }
}

/**
 * Batch marks up to 200 project handles as seen (`POST /api/v1/projects/mark-seen`).
 * Gracefully ignores 401/403 for guests without surfacing error toasts.
 */
export async function markProjectsSeenBatch(handles: string[]): Promise<MarkProjectsSeenBatchResult> {
  const cleanHandles = Array.from(
    new Set(
      handles
        .map((h) => String(h || '').replace(/^@+/, '').trim())
        .filter((h) => Boolean(h) && !h.startsWith('locked-')),
    ),
  ).slice(0, 200);
  if (cleanHandles.length === 0) {
    return { ok: true, updated: 0, seen_at: '', handles: [] };
  }
  try {
    const raw = await apiRequest<AnyRec>('/api/v1/projects/mark-seen', {
      method: 'POST',
      body: JSON.stringify({ handles: cleanHandles }),
      timeoutMs: 8_000,
    });
    invalidateSwrPrefix('discover:');
    return {
      ok: asBool(raw.success) || true,
      updated: asNum(raw.updated) ?? cleanHandles.length,
      seen_at: asStr(raw.seen_at),
      handles: asArr<string>(raw.handles).length ? asArr<string>(raw.handles) : cleanHandles,
    };
  } catch (err) {
    return {
      ok: false,
      skipped_auth: isAuthIgnoredError(err),
      updated: 0,
      seen_at: '',
      handles: [],
    };
  }
}
