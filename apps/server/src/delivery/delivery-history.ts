/**
 * Per-User Delivery History & Trigger Transparency Service (`<130` lines).
 * Strictly tenant-scoped (`WHERE o.user_id = ?`) and secret-free (never returns webhook URLs/tokens).
 * Extracts card title, summary, and source action URL so the Push Center tab shows WHY every push fired.
 */

import type { DatabaseSync } from 'node:sqlite';
import { cleanProjectUpdateSummary, cleanProjectUpdateTitle } from '../domain/copy-hygiene.js';
import { normalizeCanonicalChain } from '../domain/project-detail-helpers.js';
import { safeJsonParse } from './channels-repo.js';

export interface DeliveryHistoryItem {
  id: number;
  channel_id: string;
  channel_name: string;
  channel_type: 'web' | 'feishu' | 'telegram';
  event_type: string;
  project_handle: string;
  project_name: string;
  project_avatar_url: string;
  project_chain: string;
  project_grade: string;
  title: string;
  summary: string;
  action_url: string;
  status: string;
  attempts: number;
  last_error: string;
  created_at: string;
  sent_at: string;
  latency_ms: number | null;
}

export interface DeliveryHistoryResponse {
  items: DeliveryHistoryItem[];
  stats: {
    total_24h: number;
    sent_24h: number;
    pending_count: number;
    failed_count: number;
    by_type: Record<string, number>;
  };
}

function normalizeAvatarUrl(raw: unknown): string {
  const url = String(raw || '').trim();
  if (!/^https?:\/\//i.test(url)) return '';
  if (/default_profile_images/i.test(url)) return '';
  return url;
}

function lookupMissingAvatars(intelDb: DatabaseSync, handles: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (handles.length === 0) return out;
  try {
    const ph = handles.map(() => '?').join(',');
    const rows = intelDb.prepare(`
      SELECT LOWER(handle) AS h, COALESCE(avatar_url, '') AS avatar_url
      FROM smart_accounts WHERE LOWER(handle) IN (${ph})
    `).all(...handles) as Array<{ h: string; avatar_url: string }>;
    for (const row of rows) {
      const url = normalizeAvatarUrl(row.avatar_url);
      if (row.h && url) out.set(row.h, url);
    }
  } catch { /* smart_accounts absent in minimal test DB */ }
  return out;
}

function extractCardPreview(payloadJson: string): { title: string; summary: string; actionUrl: string } {
  const payload = safeJsonParse<Record<string, unknown>>(payloadJson, {});
  if (payload.web_notification === true) {
    return {
      title: String(payload.title || '').trim(),
      summary: String(payload.summary || '').trim(),
      actionUrl: String(payload.action_url || payload.focus_url || '').trim(),
    };
  }
  const card = payload.card as Record<string, unknown> | undefined;
  if (card && typeof card === 'object') {
    const header = card.header as { title?: { content?: string } } | undefined;
    const title = String(header?.title?.content || '').trim();
    const elements = Array.isArray(card.elements) ? (card.elements as Array<Record<string, unknown>>) : [];
    let summary = '';
    let actionUrl = '';
    for (const el of elements) {
      if (!summary && el.tag === 'div' && el.text && typeof el.text === 'object') {
        summary = String((el.text as { content?: string }).content || '').trim();
      }
      if (!actionUrl && el.tag === 'action' && Array.isArray(el.actions)) {
        const firstBtn = el.actions[0] as { url?: string } | undefined;
        if (firstBtn?.url) actionUrl = String(firstBtn.url).trim();
      }
    }
    return { title, summary, actionUrl };
  }
  const text = String(payload.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const lines = text.split('\n').filter(Boolean);
  return { title: (lines[0] || text).slice(0, 120), summary: text.slice(0, 260), actionUrl: '' };
}

export function listUserDeliveryHistory(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  userId: string,
  opts: { limit?: number; eventType?: string; nowMs?: number } = {},
): DeliveryHistoryResponse {
  const limit = Math.max(1, Math.min(100, Number(opts.limit || 40)));
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff24h = new Date(nowMs - 24 * 3_600_000).toISOString();
  const eventFilter = String(opts.eventType || '').trim();

  const whereParts = ['o.user_id = ?', "o.status != 'suppressed'", "o.event_type NOT IN ('user_daily_digest', 'security_circuit_breaker')"];
  const params: Array<string | number> = [userId];
  if (eventFilter && eventFilter !== 'all') {
    if (eventFilter === 'tracked_update') {
      whereParts.push(`o.event_type IN ('campaign_stage_update', 'rule_change', 'rewake_triggered')`);
    } else if (eventFilter === 'milestone_alarm') {
      whereParts.push(`o.event_type LIKE 'milestone_alarm%'`);
    } else if (eventFilter === 'featured_pick') {
      whereParts.push(`o.event_type = 'featured_pick'`);
    } else {
      whereParts.push('o.event_type = ?');
      params.push(eventFilter);
    }
  }

  const rows = appDb.prepare(`
    SELECT o.id, o.channel_id, o.event_type, o.project_handle, o.payload_json,
           o.status, o.attempts, o.last_error, o.created_at, o.sent_at,
           COALESCE(c.name, o.channel_id) AS channel_name,
           COALESCE(c.channel_type, 'feishu_webhook') AS channel_type
    FROM delivery_outbox o
    LEFT JOIN user_delivery_channels c ON c.id = o.channel_id AND c.user_id = o.user_id
    WHERE ${whereParts.join(' AND ')}
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT ?
  `).all(...params, limit) as Array<Record<string, unknown>>;

  const handles = Array.from(new Set(rows.map((r) => String(r.project_handle || '').trim().toLowerCase()).filter((h) => h && !h.startsWith('__'))));
  const projMap = new Map<string, { display_name: string; chain: string; grade: string; avatar_url: string }>();
  if (handles.length > 0) {
    try {
      const ph = handles.map(() => '?').join(',');
      const pRows = intelDb.prepare(`
        SELECT LOWER(handle) AS h, display_name, chain_slug, chain_label, grade,
               COALESCE(avatar_url, '') AS avatar_url
        FROM projects WHERE LOWER(handle) IN (${ph})
      `).all(...handles) as Array<{ h: string; display_name: string; chain_slug: string; chain_label: string; grade: string; avatar_url: string }>;
      for (const p of pRows) {
        const ch = normalizeCanonicalChain(p.chain_slug, p.chain_label);
        projMap.set(p.h, {
          display_name: p.display_name || p.h,
          chain: ch?.name || '',
          grade: p.grade || '',
          avatar_url: normalizeAvatarUrl(p.avatar_url),
        });
      }
    } catch { /* ignore minimal test DB */ }
  }
  const missingAvatarHandles = handles.filter((h) => !projMap.get(h)?.avatar_url);
  const fallbackAvatars = lookupMissingAvatars(intelDb, missingAvatarHandles);

  const items: DeliveryHistoryItem[] = rows.map((r) => {
    const h = String(r.project_handle || '').trim().replace(/^@+/, '').toLowerCase();
    const isReal = Boolean(h && !h.startsWith('__'));
    const pMeta = isReal ? projMap.get(h) : undefined;
    const avatarUrl = isReal ? (pMeta?.avatar_url || fallbackAvatars.get(h) || '') : '';
    const preview = extractCardPreview(String(r.payload_json || '{}'));
    const cleanTitle = cleanProjectUpdateTitle(preview.title, pMeta?.display_name, isReal ? h : undefined).replace(/AlphaRadar/gi, 'Reson');
    const cleanSummary = cleanProjectUpdateSummary(preview.summary).replace(/AlphaRadar/gi, 'Reson');
    const fallbackTitle = preview.title.replace(/AlphaRadar/gi, 'Reson');
    const fallbackSummary = preview.summary.replace(/AlphaRadar/gi, 'Reson');
    const cMs = Date.parse(String(r.created_at || ''));
    const sMs = Date.parse(String(r.sent_at || ''));
    const latency = Number.isFinite(cMs) && Number.isFinite(sMs) && sMs >= cMs ? sMs - cMs : null;
    return {
      id: Number(r.id),
      channel_id: String(r.channel_id || ''),
      channel_name: String(r.channel_name || '').replace(/AlphaRadar/gi, 'Reson'),
      channel_type: String(r.channel_type || '') === 'web_browser'
        ? 'web'
        : String(r.channel_type || '').includes('telegram')
          ? 'telegram'
          : 'feishu',
      event_type: String(r.event_type || ''),
      project_handle: isReal ? h : '',
      project_name: pMeta?.display_name || (isReal ? `@${h}` : ''),
      project_avatar_url: avatarUrl,
      project_chain: pMeta?.chain || '',
      project_grade: pMeta?.grade || '',
      title: cleanTitle || cleanSummary.split(/[。！？\n]/)[0]?.slice(0, 48).replace(/[，,、；;：:\s]+$/, '').trim() || fallbackTitle,
      summary: cleanSummary || cleanTitle || fallbackSummary,
      action_url: preview.actionUrl,
      status: String(r.status || ''),
      attempts: Number(r.attempts || 0),
      last_error: String(r.last_error || ''),
      created_at: String(r.created_at || ''),
      sent_at: String(r.sent_at || ''),
      latency_ms: latency,
    };
  });

  const statRows = appDb.prepare(`
    SELECT event_type, status,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS cnt_24h,
           COUNT(*) AS cnt_all
    FROM delivery_outbox WHERE user_id = ? AND status != 'suppressed'
    GROUP BY event_type, status
  `).all(cutoff24h, userId) as Array<{ event_type: string; status: string; cnt_24h: number; cnt_all: number }>;

  let total24h = 0, sent24h = 0, pendingCount = 0, failedCount = 0;
  const byType: Record<string, number> = {};
  for (const s of statRows) {
    const c24 = Number(s.cnt_24h || 0);
    const cAll = Number(s.cnt_all || 0);
    total24h += c24;
    if (s.status === 'sent') sent24h += c24;
    if (s.status === 'pending') pendingCount += cAll;
    if (s.status === 'failed') failedCount += cAll;
    byType[s.event_type] = (byType[s.event_type] || 0) + cAll;
  }

  return {
    items,
    stats: { total_24h: total24h, sent_24h: sent24h, pending_count: pendingCount, failed_count: failedCount, by_type: byType },
  };
}
