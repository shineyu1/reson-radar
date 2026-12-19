/**
 * Wave 21 — Oracle Organic Surge Auto-Archiver & Optional Delayed Public TG Teaser (`<150L`).
 * - Surfaces verified 3x+ (+500 min) organic follower surge catches into Oracle `early_capture_proofs`.
 * - Broadcasts delayed (>48h) public alpha teasers ONLY when `PUBLIC_TEASER_TG_CHANNEL_ID` is configured.
 */

import type { DatabaseSync } from 'node:sqlite';
import { cleanInspectorSignalSummary } from './copy-hygiene.js';
import { evaluateProjectPaywall } from './paywall.js';
import { normalizeCanonicalChain } from './project-detail-helpers.js';

export interface OrganicSurgeProofDto {
  handle: string;
  display_name: string;
  avatar_url: string;
  chain_slug: string;
  chain: string;
  grade: string;
  sub_narrative: string;
  cashtag: string;
  funding_label_zh: string;
  first_seen_at: string;
  first_seen_followers: number;
  current_followers: number;
  smart_scout_count: number;
  growth_multiple: number;
  one_liner_zh: string;
  capture_kind: 'organic_surge';
}

export function loadOracleSmartCountsByHandles(
  intelDb: DatabaseSync,
  rows: ReadonlyArray<Record<string, unknown>>,
): Map<string, number> {
  const handles = Array.from(
    new Set(rows.map((r) => String(r.handle || '').trim().toLowerCase()).filter(Boolean)),
  );
  const map = new Map<string, number>();
  if (handles.length === 0) return map;
  const ph = handles.map(() => '?').join(',');
  for (const er of intelDb
    .prepare(
      `SELECT LOWER(target_handle) AS h, COUNT(DISTINCT entity_handle) AS cnt
       FROM endorsement_edges
       WHERE LOWER(target_handle) IN (${ph})
       GROUP BY LOWER(target_handle)`,
    )
    .all(...handles) as Array<{ h?: string; cnt?: number }>) {
    if (er.h) map.set(er.h, Number(er.cnt || 0));
  }
  return map;
}

export function queryOrganicSurgeCandidates(intelDb: DatabaseSync): Array<Record<string, unknown>> {
  try {
    return intelDb.prepare(`
      SELECT handle, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier, signal_score,
             sub_narrative, cashtag, funding_label_zh,
             first_seen_at, created_at, first_seen_followers, current_followers, one_liner_zh
      FROM projects
      WHERE pool_tier IN ('featured', 'tracked')
        AND UPPER(grade) IN ('S', 'A', 'B')
        AND COALESCE(first_seen_followers, 0) > 0
        AND COALESCE(current_followers, 0) >= first_seen_followers * 3
        AND (COALESCE(current_followers, 0) - first_seen_followers) >= 500
        AND COALESCE(sybil_status, 'unknown') != 'suspected_farm'
      ORDER BY (current_followers * 1.0 / first_seen_followers) DESC, signal_score DESC
      LIMIT 16
    `).all() as Array<Record<string, unknown>>;
  } catch {
    return intelDb.prepare(`
      SELECT handle, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier, signal_score,
             first_seen_at, created_at, first_seen_followers, current_followers, one_liner_zh
      FROM projects
      WHERE pool_tier IN ('featured', 'tracked')
        AND UPPER(grade) IN ('S', 'A', 'B')
        AND COALESCE(first_seen_followers, 0) > 0
        AND COALESCE(current_followers, 0) >= first_seen_followers * 3
        AND (COALESCE(current_followers, 0) - first_seen_followers) >= 500
      ORDER BY (current_followers * 1.0 / first_seen_followers) DESC, signal_score DESC
      LIMIT 16
    `).all() as Array<Record<string, unknown>>;
  }
}

export function buildOrganicSurgeCaptureProofs(
  intelDb: DatabaseSync,
  smartCntByTarget: Map<string, number>,
  existingHandles: Set<string>,
  nowMs: number,
  maxItems = 4,
  preloadedCandidates?: Array<Record<string, unknown>>,
): OrganicSurgeProofDto[] {
  const out: OrganicSurgeProofDto[] = [];
  for (const r of preloadedCandidates ?? queryOrganicSurgeCandidates(intelDb)) {
    if (out.length >= maxItems) break;
    const handle = String(r.handle || '');
    const hLow = handle.toLowerCase();
    if (!handle || existingHandles.has(hLow)) continue;
    const locked = evaluateProjectPaywall(
      {
        first_seen_at: String(r.first_seen_at || ''), created_at: String(r.created_at || ''),
        grade: String(r.grade || ''), pool_tier: String(r.pool_tier || ''),
        first_seen_followers: Number(r.first_seen_followers ?? 0), followers: Number(r.current_followers ?? 0),
      },
      { isPro: false, nowMs },
    ).locked;
    if (locked) continue;

    const firstF = Math.max(1, Number(r.first_seen_followers || 0));
    const curF = Math.max(firstF, Number(r.current_followers || 0));
    const chainInfo = normalizeCanonicalChain(String(r.chain_slug || ''), String(r.chain_label || ''));
    out.push({
      handle,
      display_name: String(r.display_name || handle),
      avatar_url: String(r.avatar_url || ''),
      chain_slug: String(chainInfo?.slug || r.chain_slug || ''),
      chain: chainInfo?.name || String(r.chain_label || r.chain_slug || '多链'),
      grade: String(r.grade || 'A').toUpperCase(),
      sub_narrative: String(r.sub_narrative || '').trim(),
      cashtag: String(r.cashtag || '').trim(),
      funding_label_zh: String(r.funding_label_zh || '').trim(),
      first_seen_at: String(r.first_seen_at || ''),
      first_seen_followers: firstF,
      current_followers: curF,
      smart_scout_count: smartCntByTarget.get(hLow) || 0,
      growth_multiple: Number((curF / firstF).toFixed(1)),
      one_liner_zh: cleanInspectorSignalSummary(String(r.one_liner_zh || '')),
      capture_kind: 'organic_surge',
    });
    existingHandles.add(hLow);
  }
  return out;
}

export async function broadcastDelayedPublicTeaserIfConfigured(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now(),
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ skipped: boolean; reason?: string; sent: number; handle?: string }> {
  const channelId = String(env.PUBLIC_TEASER_TG_CHANNEL_ID || '').trim();
  const botToken = String(env.OFFICIAL_TG_BOT_TOKEN || '').trim();
  if (!channelId || !botToken) return { skipped: true, reason: 'not_configured', sent: 0 };

  const sentHandles = new Set<string>();
  try {
    for (const r of appDb.prepare(`SELECT LOWER(project_handle) AS h FROM public_teaser_broadcasts`).all() as Array<{ h?: string }>) {
      if (r.h) sentHandles.add(r.h);
    }
  } catch {
    return { skipped: true, reason: 'missing_broadcast_table', sent: 0 };
  }

  const smartCnt = new Map<string, number>();
  try {
    for (const r of intelDb.prepare(`SELECT LOWER(target_handle) AS h, COUNT(DISTINCT entity_handle) AS c FROM endorsement_edges GROUP BY LOWER(target_handle)`).all() as Array<{ h?: string; c?: number }>) {
      if (r.h) smartCnt.set(r.h, Number(r.c || 0));
    }
  } catch { /* ignore */ }

  const candidate = buildOrganicSurgeCaptureProofs(intelDb, smartCnt, sentHandles, nowMs, 1)[0];
  if (!candidate) return { skipped: true, reason: 'no_eligible_candidate', sent: 0 };

  const appUrl = String(env.PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const linkLine = appUrl ? `\n查看完整雷达战报：${appUrl}/?project=${encodeURIComponent(candidate.handle)}` : '';
  const text = `📡 Reson 延迟战报（>48h 公开复盘）\n项目：${candidate.display_name} (@${candidate.handle}) · ${candidate.grade}级 · ${candidate.chain}\n早期捕捉：${candidate.first_seen_followers} 粉 → 现 ${candidate.current_followers} 粉（${candidate.growth_multiple}x 自然起飞）${candidate.one_liner_zh ? `\n定位：${candidate.one_liner_zh}` : ''}${linkLine}`;

  const resp = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: channelId, text, disable_web_page_preview: true }),
  });
  if (!resp.ok) return { skipped: false, reason: `tg_http_${resp.status}`, sent: 0 };

  const nowIso = new Date(nowMs).toISOString();
  appDb.prepare(`INSERT OR IGNORE INTO public_teaser_broadcasts (project_handle, broadcast_kind, sent_at) VALUES (?, 'delayed_alpha', ?)`)
    .run(candidate.handle.toLowerCase(), nowIso);
  return { skipped: false, sent: 1, handle: candidate.handle };
}
