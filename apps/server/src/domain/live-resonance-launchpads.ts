/**
 * Launchpad New-Mode Signals Adapter for `/api/v1/resonance/feed`.
 * Reads confirmed, non-dismissed `launchpad_mode_events` within the active rolling window
 * (strictly by `COALESCE(NULLIF(published_at, ''), detected_at)`) and projects them into
 * `LiveResonanceFeedItem` entries with `type: 'launchpad_mode'`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  getLaunchpadById,
  getLaunchpadChainLabel,
  isValidLaunchpadChain,
  sanitizeUserFacingText,
} from '@reson/core';
import { normalizeCanonicalChain } from './project-detail-helpers.js';
import type { LiveResonanceFeedItem } from './live-resonance-service.js';

interface LaunchpadModeJoinRow {
  id: string;
  launchpad_id: string;
  chain: string;
  source_channel: string;
  event_stage: string;
  mode_name: string;
  summary_zh: string;
  source_url: string;
  signal_pool_id: string;
  published_at: string;
  detected_at: string;
  pool_status: string | null;
}

export function loadLaunchpadModeResonanceItems(
  intelDb: DatabaseSync,
  sinceIso: string,
  limit = 30,
): LiveResonanceFeedItem[] {
  let rows: LaunchpadModeJoinRow[] = [];
  try {
    rows = intelDb
      .prepare(`
        SELECT
          e.id,
          e.launchpad_id,
          e.chain,
          e.source_channel,
          e.event_stage,
          e.mode_name,
          e.summary_zh,
          e.source_url,
          e.signal_pool_id,
          COALESCE(NULLIF(e.published_at, ''), e.detected_at) AS published_at,
          e.detected_at,
          sp.pool_status AS pool_status
        FROM launchpad_mode_events e
        LEFT JOIN signal_pool sp ON sp.id = e.signal_pool_id
        WHERE COALESCE(NULLIF(e.published_at, ''), e.detected_at) >= ?
          AND COALESCE(sp.pool_status, 'held_in_pool') != 'dismissed'
        ORDER BY COALESCE(NULLIF(e.published_at, ''), e.detected_at) DESC, e.id DESC
        LIMIT ?
      `)
      .all(sinceIso, Math.max(1, Math.min(100, limit))) as unknown as LaunchpadModeJoinRow[];
  } catch {
    return [];
  }

  const watchAvatarMap = new Map<string, string>();
  const projectAvatarMap = new Map<string, string>();
  if (rows.length > 0) {
    try {
      const lpIds = Array.from(new Set(rows.map((r) => r.launchpad_id).filter(Boolean)));
      if (lpIds.length > 0) {
        const ph = lpIds.map(() => '?').join(', ');
        const wsRows = intelDb
          .prepare(`SELECT launchpad_id, avatar_url FROM launchpad_watch_states WHERE launchpad_id IN (${ph}) AND COALESCE(TRIM(avatar_url), '') != ''`)
          .all(...lpIds) as Array<{ launchpad_id?: string; avatar_url?: string }>;
        for (const w of wsRows) {
          const id = String(w.launchpad_id || '').trim();
          const url = String(w.avatar_url || '').trim();
          if (id && url) watchAvatarMap.set(id, url);
        }
      }
    } catch { /* launchpad_watch_states or avatar_url absent in minimal standalone DBs */ }

    try {
      const missingHandles = Array.from(
        new Set(
          rows
            .filter((r) => !watchAvatarMap.has(r.launchpad_id))
            .map((r) => String(getLaunchpadById(r.launchpad_id)?.x_handle || '').trim().replace(/^@+/, '').toLowerCase())
            .filter(Boolean),
        ),
      );
      if (missingHandles.length > 0) {
        const ph = missingHandles.map(() => '?').join(', ');
        const projRows = intelDb
          .prepare(`SELECT LOWER(handle) AS handle_lower, avatar_url FROM projects WHERE LOWER(handle) IN (${ph}) AND COALESCE(TRIM(avatar_url), '') != ''`)
          .all(...missingHandles) as Array<{ handle_lower?: string; avatar_url?: string }>;
        for (const p of projRows) {
          const k = String(p.handle_lower || '').trim().toLowerCase();
          const url = String(p.avatar_url || '').trim();
          if (k && url && !projectAvatarMap.has(k)) projectAvatarMap.set(k, url);
        }
      }
    } catch { /* projects absent in minimal standalone DBs */ }
  }

  const out: LiveResonanceFeedItem[] = [];
  for (const row of rows) {
    const lp = getLaunchpadById(row.launchpad_id);
    const rawChain = String(row.chain || lp?.chains[0] || '').trim().toLowerCase();
    const chainNorm = normalizeCanonicalChain(rawChain, '');
    const chainSlug = chainNorm?.slug || rawChain;
    const chainName =
      chainNorm?.name ||
      (isValidLaunchpadChain(rawChain) ? getLaunchpadChainLabel(rawChain) : rawChain || '多链');
    const occurredAt = String(row.published_at || row.detected_at || '').trim();
    const stage: 'live' | 'teaser' = row.event_stage === 'teaser' ? 'teaser' : 'live';
    const summaryZh = sanitizeUserFacingText(String(row.summary_zh || '').trim(), { lang: 'zh' });
    const lpName = lp?.name || row.launchpad_id;
    const sourceUrl = String(row.source_url || lp?.website || '').trim();
    const handleLower = String(lp?.x_handle || '').trim().replace(/^@+/, '').toLowerCase();
    const avatarUrl =
      watchAvatarMap.get(row.launchpad_id) ||
      (handleLower ? projectAvatarMap.get(handleLower) : '') ||
      '';

    out.push({
      type: 'launchpad_mode',
      handle: lp?.x_handle || row.launchpad_id,
      display_name: lpName,
      avatar_url: avatarUrl,
      chain_slug: chainSlug,
      chain_name: chainName,
      grade: lp?.tier === 'head' ? 'S' : 'A',
      is_early_discovery: false,
      followers_count: 0,
      followers_24h_pct: 0,
      one_liner_zh: summaryZh,
      website_url: sourceUrl,
      resonance_kind: 'launchpad_mode',
      latest_event_at: occurredAt,
      latest_follow_at: '',
      latest_mention_at: '',
      window_follow_count: 0,
      window_mention_count: 0,
      total_smart_count: 0,
      actors: [],
      mentions: [],
      locked: false,
      launchpad_id: row.launchpad_id,
      launchpad_name: lpName,
      chain: rawChain || chainSlug,
      mode_name: String(row.mode_name || '').trim(),
      event_stage: stage,
      summary_zh: summaryZh,
      source_url: sourceUrl,
      source_channel: String(row.source_channel || ''),
      signal_pool_id: String(row.signal_pool_id || ''),
      published_at: occurredAt,
      occurred_at: occurredAt,
    });
  }

  return out;
}

const NON_PROJECT_DOMAINS = new Set([
  'x.com', 'twitter.com', 't.co', 'youtube.com', 'youtu.be', 't.me', 'telegram.me',
  'linktr.ee', 'medium.com', 'substack.com', 'mirror.xyz', 'github.com', 'discord.gg', 'discord.com',
]);

export function cleanBriefWho(orgRaw: unknown, noteRaw: unknown, bioRaw: unknown): string {
  const cleanLine = (s: string) =>
    s.replace(/^\[[^\]]*\]\s*/g, '')
      .replace(/^@\S+\s*(?:为|是)\s*(?:[^：:]{1,20}[：:])?\s*/g, '')
      .replace(/\d+(?:\.\d+)?\s*[万千kKwW]?\s*粉(?:丝)?的?/g, '')
      .replace(/的个人(?:开发者|账号|研究员|博客).*$/g, '')
      .replace(/([\u4e00-\u9fa5]{2,})\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?$/g, '$1')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:商务(?:合作|联系)?|付费群|微信|TG|dc)[:：]?\s*\S+/gi, '')
      .replace(/战区/g, '生态')
      .replace(/高胜率|一线|王牌|钦定|高活跃度/g, '')
      .replace(/\s*\|\s*/g, ' / ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\/·｜|\-\s]+|[\/·｜|\-\s]+$/g, '')
      .trim();
  const bad = (s: string) => !s || /auto-inducted|_[a-z]{3,}/i.test(s) || /^@[A-Za-z0-9_]+$/.test(s);
  const org = cleanLine(String(orgRaw || ''));
  if (!bad(org)) return org.slice(0, 32);
  const noteFirst = cleanLine(String(noteRaw || '').split(/[｜|，,。；;\r\n]/)[0] || '');
  if (!bad(noteFirst) && noteFirst.length >= 4 && !/回测|命中/.test(noteFirst)) return noteFirst.slice(0, 32);
  const bioLine = String(bioRaw || '').split(/[\r\n]+/).map(cleanLine).find((l) => l.length >= 5 && !bad(l) && !/盈亏自负|不构成投资建议|个人账号/.test(l));
  return bioLine ? bioLine.slice(0, 32) : 'Web3 早期项目观察者';
}

export function hasBrandMatchedDomain(handle: string, rawUrl: string): boolean {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = /^https?:\/\//i.test(s) ? new URL(s) : new URL(`https://${s}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || !host.includes('.') || NON_PROJECT_DOMAINS.has(host) || host.endsWith('.vercel.app')) return false;
    const domainStem = host.split('.')[0]!.replace(/[^a-z0-9]/g, '');
    const handleStem = handle.toLowerCase().replace(/(?:xyz|fi|io|ai|app|labs|fun|dex|hq|official|org|net|com|_)/g, '');
    return domainStem.length >= 3 && handleStem.length >= 3 && (domainStem.includes(handleStem.slice(0, 4)) || handleStem.includes(domainStem.slice(0, 4)));
  } catch { return false; }
}
