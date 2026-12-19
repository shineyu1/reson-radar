/**
 * Unified Project Tracking Updates Loader (`project-tracking-updates.ts`, <160 lines).
 * Surfaces ONLY genuinely delivered user push notifications (`app.db -> delivery_outbox`,
 * `status = 'sent'`) inside the right-hand inspector feed — deduplicated to at most
 * ONE latest alert per event type so internal state-machine audit rows from
 * `project_state_transitions` NEVER pollute or contradict the user-facing feed.
 * (Full state-transition audit history remains available in `detail.transitions` under
 * the on-demand "Audit & Team -> History" tab.)
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  cleanInspectorSignalSummary,
  cleanProjectUpdateSummary,
  cleanProjectUpdateTitle,
} from './copy-hygiene.js';

export interface ProjectTrackingUpdateDto {
  id: string;
  kind: 'milestone_reschedule' | 'stage_unlock' | 'rewake_triggered' | 'push_alert' | 'pool_transition';
  badge_zh: string;
  badge_en: string;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
  source_url: string;
  occurred_at: string;
  was_pushed: boolean;
}

const SAME_DATE_NOOP_RE = /(\d{4}-\d{2}-\d{2})\s*(?:→|->|—|-)+\s*\1/;

const OUTBOX_EVENT_META: Record<string, { kind: ProjectTrackingUpdateDto['kind']; badgeZh: string; badgeEn: string }> = {
  rule_change: { kind: 'milestone_reschedule', badgeZh: '已推送 · 节点改期', badgeEn: 'Pushed · Rescheduled' },
  campaign_stage_update: { kind: 'stage_unlock', badgeZh: '已推送 · 阶段进展', badgeEn: 'Pushed · Stage Update' },
  ddl_reminder: { kind: 'push_alert', badgeZh: '已推送 · DDL提醒', badgeEn: 'Pushed · DDL Alert' },
  security_alert: { kind: 'push_alert', badgeZh: '已推送 · 安全预警', badgeEn: 'Pushed · Security Alert' },
  fast_alert: { kind: 'push_alert', badgeZh: '已推送 · 实时情报', badgeEn: 'Pushed · Fast Alert' },
  new_s_project: { kind: 'push_alert', badgeZh: '已推送 · S级新盘', badgeEn: 'Pushed · New S-Grade' },
};

function stripPushActionSuffix(raw: string): string {
  return raw
    .replace(/\*\*/g, '')
    .replace(/\s*实操参考[：:][\s\S]*$/i, '')
    .replace(/\s*Action Guide[：:][\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fingerprintUpdate(text: string): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\s·,，。；;：:()（）【】\[\]"'“”‘’!！?？→\-]+/g, '')
    .slice(0, 36);
}

export function loadProjectTrackingUpdates(
  appDb: DatabaseSync,
  _intelDb: DatabaseSync,
  handleRaw: string,
  opts: { userId: string | null; limit?: number },
): ProjectTrackingUpdateDto[] {
  const handle = String(handleRaw || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return [];
  const limit = Math.min(opts.limit ?? 3, 5);
  const items: ProjectTrackingUpdateDto[] = [];
  const seenEventTypes = new Set<string>();
  const seenFingerprints = new Set<string>();

  try {
    const outboxRows = (
      opts.userId
        ? appDb
            .prepare(
              `SELECT id, dedup_key, event_type, payload_json, COALESCE(sent_at, created_at) AS occurred_at
               FROM delivery_outbox
               WHERE LOWER(project_handle) = ? AND status = 'sent' AND user_id = ?
               ORDER BY COALESCE(sent_at, created_at) DESC, id DESC
               LIMIT 15`,
            )
            .all(handle, opts.userId)
        : appDb
            .prepare(
              `SELECT id, dedup_key, event_type, payload_json, COALESCE(sent_at, created_at) AS occurred_at
               FROM delivery_outbox
               WHERE LOWER(project_handle) = ? AND status = 'sent'
               ORDER BY COALESCE(sent_at, created_at) DESC, id DESC
               LIMIT 10`,
            )
            .all(handle)
    ) as Array<{
      id: number;
      dedup_key?: string;
      event_type?: string;
      payload_json?: string;
      occurred_at?: string;
    }>;

    for (const row of outboxRows) {
      const evType = String(row.event_type || 'push_alert').toLowerCase();
      // Keep strictly ONE newest delivered alert per event type to prevent contradicting flip-flops
      if (seenEventTypes.has(evType)) continue;

      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(String(row.payload_json || '{}')) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      const rawTitle = cleanProjectUpdateTitle(String(payload.title || ''), undefined, handle);
      const rawSummary = stripPushActionSuffix(
        cleanProjectUpdateSummary(cleanInspectorSignalSummary(String(payload.summary || ''))),
      );
      if (!rawTitle && !rawSummary) continue;
      if (SAME_DATE_NOOP_RE.test(rawSummary)) continue;

      const fp = fingerprintUpdate(rawSummary || rawTitle);
      if (fp && seenFingerprints.has(fp)) continue;

      seenEventTypes.add(evType);
      if (fp) seenFingerprints.add(fp);

      const meta = OUTBOX_EVENT_META[evType] || {
        kind: 'push_alert' as const,
        badgeZh: '已推送提醒',
        badgeEn: 'Pushed Alert',
      };
      const fallbackTitle = rawSummary.split(/[。！？\n]/)[0]?.slice(0, 48).replace(/[，,、；;：:\s]+$/, '').trim() || meta.badgeZh;
      items.push({
        id: `push-${row.id}`,
        kind: meta.kind,
        badge_zh: meta.badgeZh,
        badge_en: meta.badgeEn,
        title_zh: rawTitle || fallbackTitle,
        title_en: rawTitle || meta.badgeEn,
        summary_zh: rawSummary || rawTitle,
        summary_en: rawSummary || rawTitle,
        source_url: String(payload.action_url || ''),
        occurred_at: String(row.occurred_at || ''),
        was_pushed: true,
      });

      if (items.length >= limit) break;
    }
  } catch {
    /* ignore missing delivery_outbox in minimal unit test DBs */
  }

  return items;
}
