/**
 * Backend True Field-Stripping Paywall (48h locked / >72h open Free Verification).
 * NEVER relies on frontend CSS blur.
 * When a project is locked for a Free/guest user:
 * - handle, display_name, website_url, canonical_root_domain, x_url, one_liner, how_to_play,
 *   play_guide, risk_note, memory, milestones, opportunities, contract addresses, and exact
 *   endorser handles are PHYSICALLY STRIPPED / OMITTED from the JSON payload.
 * - Only safe aggregate teaser metadata (`locked_meta`) is returned.
 */

export const FREE_LOCK_HOURS = 48;
export const FREE_OPEN_HOURS = 48;
export const EARLY_FOLLOWERS_THRESHOLD = 1000;

const GENERIC_LOCKED_SECTOR_TAG_RE = /^[a-z][a-z0-9_-]{1,23}$/;

/**
 * Allows ONLY short, lowercase generic sector enum tags (e.g. `dex_launchpad`, `ai_agent`, `defi`, `l2`)
 * on 48h Pro-locked items. Strips any free-form prose, CamelCase/ALLCAPS brand names, or CJK narrative.
 */
export function sanitizeLockedSectorTag(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  return GENERIC_LOCKED_SECTOR_TAG_RE.test(s) ? s : '';
}

export interface PaywallEvaluation {
  locked: boolean;
  reason: 'pro_unlocked' | 'older_than_72h_open' | 'within_48h_early_lock' | 'standard_open';
  age_hours: number | null;
  available_for_free_at: string | null;
}

export interface LockedMeta {
  lock_type: 'early_48h_alpha';
  threshold_hours: number;
  open_hours: number;
  followers_band: string;
  smart_endorser_count: number;
  institutional_count: number;
  available_for_free_at: string;
}

export function formatFollowersBand(followers: number | null | undefined): string {
  const n = Number(followers ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '<1K';
  if (n < 1000) return '<1K';
  if (n < 5000) return '1K–5K';
  if (n < 20000) return '5K–20K';
  return '20K+';
}

export function evaluateProjectPaywall(
  project: {
    first_seen_at?: string | null;
    created_at?: string | null;
    grade?: string | null;
    pool_tier?: string | null;
    followers?: number | null;
    first_seen_followers?: number | null;
  },
  options: { isPro: boolean; nowMs?: number }
): PaywallEvaluation {
  const nowMs = options.nowMs ?? Date.now();
  if (options.isPro) {
    return { locked: false, reason: 'pro_unlocked', age_hours: null, available_for_free_at: null };
  }

  const seenRaw = project.first_seen_at || project.created_at || '';
  const seenMs = Date.parse(seenRaw);
  if (!Number.isFinite(seenMs)) {
    return { locked: false, reason: 'standard_open', age_hours: null, available_for_free_at: null };
  }

  const ageHours = Math.max(0, (nowMs - seenMs) / (3600 * 1000));
  const unlockAtIso = new Date(seenMs + FREE_OPEN_HOURS * 3600 * 1000).toISOString();

  // >72h: guaranteed open for Free historical verification
  if (ageHours >= FREE_OPEN_HOURS) {
    return { locked: false, reason: 'older_than_72h_open', age_hours: Number(ageHours.toFixed(2)), available_for_free_at: unlockAtIso };
  }

  const grade = String(project.grade || '').trim().toUpperCase();
  const pool = String(project.pool_tier || '').trim().toLowerCase();
  const followers = Number(project.first_seen_followers ?? project.followers ?? 999999);
  const isHighValueOrEarly =
    grade === 'S' ||
    grade === 'A' ||
    pool === 'featured' ||
    pool === 'tracked' ||
    (Number.isFinite(followers) && followers < EARLY_FOLLOWERS_THRESHOLD);

  // Within 48h window (and up to 72h transition for S/A / featured / tracked / <1K early projects)
  if (ageHours < FREE_LOCK_HOURS && isHighValueOrEarly) {
    return {
      locked: true,
      reason: 'within_48h_early_lock',
      age_hours: Number(ageHours.toFixed(2)),
      available_for_free_at: unlockAtIso,
    };
  }

  return { locked: false, reason: 'standard_open', age_hours: Number(ageHours.toFixed(2)), available_for_free_at: unlockAtIso };
}

/**
 * Physically strips all identifying / alpha fields from a locked project list item.
 * Returns a brand-new object containing ZERO sensitive strings (handle, name, domain, CA, thesis, playbook).
 */
export function stripProjectItemForFreePaywall(
  project: {
    id?: string | number;
    chain?: string | null;
    grade?: string | null;
    pool_tier?: string | null;
    opportunity_type?: string | null;
    cost_tier?: string | null;
    followers?: number | null;
    first_seen_followers?: number | null;
    first_seen_at?: string | null;
    latest_activity_at?: string | null;
    sector_narrative?: string | null;
    is_pre_launch?: boolean;
    launch_stage?: 'pre_launch' | 'live_operating' | 'post_tge';
  },
  opts: {
    lang: 'zh' | 'en';
    smartEndorserCount: number;
    institutionalCount: number;
    availableForFreeAt: string;
    indexHint?: number;
  }
): Record<string, unknown> {
  const isEn = opts.lang === 'en';
  const followersBand = formatFollowersBand(project.first_seen_followers ?? project.followers);
  const lockedMeta: LockedMeta = {
    lock_type: 'early_48h_alpha',
    threshold_hours: FREE_LOCK_HOURS,
    open_hours: FREE_OPEN_HOURS,
    followers_band: followersBand,
    smart_endorser_count: Math.max(0, opts.smartEndorserCount),
    institutional_count: Math.max(0, opts.institutionalCount),
    available_for_free_at: opts.availableForFreeAt,
  };

  return {
    id: `locked_${opts.indexHint ?? 0}`,
    handle: null,
    project_handle: null,
    display_name: isEn ? 'Early Project (Pro Exclusive · <48h)' : '早期项目（Pro 优先窗口 · 48h内）',
    avatar_url: '',
    grade: String(project.grade || 'A'),
    pool_tier: String(project.pool_tier || 'featured'),
    chain: String(project.chain || ''),
    opportunity_type: String(project.opportunity_type || 'new_project'),
    cost_tier: String(project.cost_tier || 'unknown'),
    sector_narrative: sanitizeLockedSectorTag(project.sector_narrative),
    one_liner: isEn
      ? `Locked during the 48h Pro window. Unlocks automatically for Free verification after 48h (${followersBand} followers band).`
      : `48 小时 Pro 优先期已保护核心标识与玩法细节，满 48 小时后向 Free 免费开放历史核验（${followersBand} 粉段）。`,
    anchor: {
      kind: 'delayed',
      label: isEn ? 'Unlocks after 48h' : '满 48h 开放核验',
      urgent: false,
    },
    endorsements: {
      total: Math.max(0, opts.smartEndorserCount),
      institutional_count: Math.max(0, opts.institutionalCount),
      avatar_stack: [],
    },
    signal_triggers_summary: [],
    discovery_source_badges: [],
    schedule_change: null,
    followers_band: followersBand,
    first_seen_at: project.first_seen_at ?? null,
    latest_activity_at: project.latest_activity_at ?? project.first_seen_at ?? null,
    seen_at: null,
    is_seen: false,
    has_fresh_catalyst: false,
    is_pre_launch: project.is_pre_launch ?? true,
    launch_stage: project.launch_stage ?? (project.is_pre_launch === false ? 'live_operating' : 'pre_launch'),
    user_state: null,
    paywall_locked: true,
    locked_meta: lockedMeta,
  };
}

/**
 * Builds the strict 402 PAYWALL_LOCKED error payload (zero sensitive fields).
 */
export function buildLockedDetailErrorPayload(
  project: { followers?: number | null; first_seen_followers?: number | null },
  opts: {
    smartEndorserCount: number;
    institutionalCount: number;
    availableForFreeAt: string;
  }
) {
  const lockedMeta: LockedMeta = {
    lock_type: 'early_48h_alpha',
    threshold_hours: FREE_LOCK_HOURS,
    open_hours: FREE_OPEN_HOURS,
    followers_band: formatFollowersBand(project.first_seen_followers ?? project.followers),
    smart_endorser_count: Math.max(0, opts.smartEndorserCount),
    institutional_count: Math.max(0, opts.institutionalCount),
    available_for_free_at: opts.availableForFreeAt,
  };
  return {
    code: 'PAYWALL_LOCKED',
    message: 'This early project is within the 48h Pro exclusive window.',
    message_zh: '该项目处于 48 小时 Pro 优先窗口，升级 Pro 即刻查看完整档案与实时提醒，或满 48 小时后免费核验。',
    message_en: 'This early project is within the 48h Pro exclusive window. Upgrade to Pro for instant access or verify free after 48h.',
    locked_meta: lockedMeta,
  };
}
