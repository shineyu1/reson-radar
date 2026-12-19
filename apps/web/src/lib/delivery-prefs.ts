import type { AlertPrefs, DeliveryChannel, DeliveryPrefDefaults, PushScopeMode } from '../types/api';

export const DEFAULT_QUIET_START = '23:30';
export const DEFAULT_QUIET_END = '08:00';
export const DEFAULT_DIGEST_TIME = '09:00';

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Fields the rules form reads; satisfied by a bound channel AND by user-level defaults. */
export type DeliveryPrefsSource = Pick<
  DeliveryChannel,
  'quiet_hours_start' | 'quiet_hours_end' | 'bypass_quiet_for_critical' | 'alert_prefs' | 'daily_digest_time'
>;

export interface DeliveryPrefsDraft {
  tracked_new_stage: boolean;
  tracked_rule_change: boolean;
  tracked_ddl_1h: boolean;
  scam_alert: boolean;
  featured_project_alert: boolean;
  quietEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  digestEnabled: boolean;
  digestTime: string;
}

export interface DeliveryPrefsPatch {
  quiet_hours_start: string;
  quiet_hours_end: string;
  daily_digest_time: string;
  bypass_quiet_for_critical: boolean;
  alert_prefs: {
    tracked_new_stage: boolean;
    tracked_rule_change: boolean;
    tracked_ddl_1h: boolean;
    scam_alert: boolean;
    featured_project_alert: boolean;
  };
}

function sanitizeHhMm(raw: string, fallback: string): string {
  const s = String(raw || '').trim();
  return HH_MM_RE.test(s) ? s : fallback;
}

/**
 * Builds the unified form draft from the representative channel without clobbering persisted values:
 * - `scam_alert` defaults to conservative `true` when absent.
 * - `featured_project_alert` is opt-in and defaults to `false` when absent (legacy data safe).
 * - `daily_digest_time` preserves the channel's existing value (enabled when non-empty).
 * - Quiet hours fall back to 23:30–08:00 only when the channel has no custom window.
 */
export function initialDeliveryPrefsDraft(channel: DeliveryPrefsSource): DeliveryPrefsDraft {
  const prefs: Partial<AlertPrefs> = channel.alert_prefs ?? {};
  const digestTime = String(channel.daily_digest_time || '').trim();
  return {
    tracked_new_stage: prefs.tracked_new_stage !== false,
    tracked_rule_change: prefs.tracked_rule_change !== false,
    tracked_ddl_1h: prefs.tracked_ddl_1h !== false,
    scam_alert: prefs.scam_alert !== false,
    featured_project_alert: prefs.featured_project_alert === true,
    quietEnabled: Boolean(String(channel.quiet_hours_start || '').trim() && String(channel.quiet_hours_end || '').trim()),
    quietStart: sanitizeHhMm(channel.quiet_hours_start || '', DEFAULT_QUIET_START),
    quietEnd: sanitizeHhMm(channel.quiet_hours_end || '', DEFAULT_QUIET_END),
    digestEnabled: Boolean(digestTime),
    digestTime: sanitizeHhMm(digestTime, DEFAULT_DIGEST_TIME),
  };
}

/**
 * Adapts saved user-level defaults into the same shape the form reads, so an unbound user sees
 * exactly what they saved (or the built-in defaults when they never saved anything).
 */
export function prefDefaultsToSource(defaults?: DeliveryPrefDefaults | null): DeliveryPrefsSource {
  return {
    quiet_hours_start: String(defaults?.quiet_hours_start || ''),
    quiet_hours_end: String(defaults?.quiet_hours_end || ''),
    bypass_quiet_for_critical: defaults?.bypass_quiet_for_critical !== false,
    alert_prefs: defaults?.alert_prefs,
    daily_digest_time: String(defaults?.daily_digest_time || ''),
  };
}

/** Neutral placeholder used only to key/label the form when no channel exists yet. */
export const UNBOUND_PREFS_KEY = 'unbound-user-defaults';

/**
 * Emits ONLY the unified rule fields edited by the form. `push_scope`, `watchlist_only`,
 * `daily_push_cap`, `label`, `enabled` and legacy `mainnet_launch_alert` are intentionally omitted
 * so backend merges preserve them untouched while saving applies to all channels.
 */
export function buildDeliveryPrefsPatch(channel: DeliveryPrefsSource, draft: DeliveryPrefsDraft): DeliveryPrefsPatch {
  const quietStart = sanitizeHhMm(draft.quietStart, DEFAULT_QUIET_START);
  const quietEnd = sanitizeHhMm(draft.quietEnd, DEFAULT_QUIET_END);
  return {
    quiet_hours_start: draft.quietEnabled ? quietStart : '',
    quiet_hours_end: draft.quietEnabled ? quietEnd : '',
    daily_digest_time: draft.digestEnabled ? sanitizeHhMm(draft.digestTime, DEFAULT_DIGEST_TIME) : '',
    bypass_quiet_for_critical: channel.bypass_quiet_for_critical !== false,
    alert_prefs: {
      tracked_new_stage: Boolean(draft.tracked_new_stage),
      tracked_rule_change: Boolean(draft.tracked_rule_change),
      tracked_ddl_1h: Boolean(draft.tracked_ddl_1h),
      scam_alert: Boolean(draft.scam_alert),
      featured_project_alert: Boolean(draft.featured_project_alert),
    },
  };
}

export type { PushScopeMode };
