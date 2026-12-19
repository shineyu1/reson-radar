/**
 * Shared Alert-Prefs Contract (`alert-prefs.ts`).
 * Extracted from `channels-repo.ts` so that per-channel rows and user-level defaults
 * (`user-pref-defaults.ts`) share ONE parse/merge implementation without an import cycle.
 */

import { DEFAULT_DAILY_PUSH_CAP, normalizeDailyPushCap } from './pod4-push-guard.js';

export const DEFAULT_QUIET_START = '23:30';
export const DEFAULT_QUIET_END = '08:00';
export const DEFAULT_DIGEST_TIME = '09:00';

export interface ChannelAlertPrefs {
  tracked_new_stage: boolean;
  tracked_ddl_1h: boolean;
  tracked_rule_change: boolean;
  scam_alert: boolean;
  mainnet_launch_alert?: boolean;
  /** Opt-in featured S/A project picks (newly featured only, daily capped). Defaults to false. */
  featured_project_alert: boolean;
  daily_push_cap?: number;
}

export const DEFAULT_ALERT_PREFS: Readonly<ChannelAlertPrefs> = Object.freeze({
  tracked_new_stage: true,
  tracked_ddl_1h: true,
  tracked_rule_change: true,
  scam_alert: true,
  mainnet_launch_alert: true,
  featured_project_alert: false,
});

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; }
}

export function parseAlertPrefs(rawJson: unknown): ChannelAlertPrefs {
  const obj = safeJsonParse<Record<string, unknown>>(rawJson, {});
  return {
    tracked_new_stage: obj.tracked_new_stage !== false,
    tracked_ddl_1h: obj.tracked_ddl_1h !== false,
    tracked_rule_change: obj.tracked_rule_change !== false,
    scam_alert: obj.scam_alert !== false,
    mainnet_launch_alert: obj.mainnet_launch_alert !== false,
    featured_project_alert: obj.featured_project_alert === true,
    daily_push_cap: normalizeDailyPushCap(obj.daily_push_cap, DEFAULT_DAILY_PUSH_CAP),
  };
}

export function mergeAlertPrefs(
  existingJson: unknown,
  incoming: unknown,
  topLevelCap?: unknown,
): ChannelAlertPrefs {
  const base = parseAlertPrefs(existingJson);
  const patch = incoming && typeof incoming === 'object' && !Array.isArray(incoming)
    ? (incoming as Record<string, unknown>)
    : {};
  const rawCap = topLevelCap !== undefined ? topLevelCap : patch.daily_push_cap;
  return {
    tracked_new_stage: patch.tracked_new_stage !== undefined ? Boolean(patch.tracked_new_stage) : base.tracked_new_stage,
    tracked_ddl_1h: patch.tracked_ddl_1h !== undefined ? Boolean(patch.tracked_ddl_1h) : base.tracked_ddl_1h,
    tracked_rule_change: patch.tracked_rule_change !== undefined ? Boolean(patch.tracked_rule_change) : base.tracked_rule_change,
    scam_alert: patch.scam_alert !== undefined ? Boolean(patch.scam_alert) : base.scam_alert,
    mainnet_launch_alert: patch.mainnet_launch_alert !== undefined ? Boolean(patch.mainnet_launch_alert) : (base.mainnet_launch_alert !== false),
    featured_project_alert: patch.featured_project_alert !== undefined
      ? Boolean(patch.featured_project_alert)
      : base.featured_project_alert === true,
    daily_push_cap: rawCap !== undefined ? normalizeDailyPushCap(rawCap, base.daily_push_cap ?? DEFAULT_DAILY_PUSH_CAP) : (base.daily_push_cap ?? DEFAULT_DAILY_PUSH_CAP),
  };
}
