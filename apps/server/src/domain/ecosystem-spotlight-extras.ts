/**
 * Spotlight Ecosystem Extras: Hygiene Filter, Sub-Sector Heat Bar, Live Feed, Calendar & Core OG Radar (`<= 290L`).
 * Strictly preserves non-owner smart-account anonymization and Free 48h paywall.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle, sanitizeUserFacingText } from '@reson/core';
import { buildBioDiffCanonicalKey, canonicalizeUrlForDiff } from '@reson/tools';
import { cleanChainFeedText, cleanMilestoneCopy } from './copy-hygiene.js';
import { resolveMilestoneStatus, type CalendarMilestoneLike } from './calendar-utils.js';
import { DEFAULT_SUBSECTORS, type SpotlightRow, type SubsectorDef } from './ecosystem-hub-seeds.js';
import type { ProjectRow } from './project-types.js';
import { safeJsonParse } from './tracking-export.js';

const AMBIGUOUS_CHAIN_SLUGS = new Set(['', 'unannounced', 'multichain', 'chain_agnostic', 'other']);

export function compileSpotlightKwRegexes(keywords: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const raw of keywords) {
    const kw = String(raw || '').trim();
    if (!kw || kw.length < 2) continue;
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out.push(/^[a-z0-9_]+$/i.test(kw) ? new RegExp(`\\b${escaped}\\b`, 'i') : new RegExp(escaped, 'i'));
  }
  return out;
}

export function matchesSpotlightRow(row: ProjectRow, sp: SpotlightRow, seeds: Set<string>, kwRegexes: RegExp[]): boolean {
  const h = String(row.handle || '').toLowerCase();
  if (seeds.has(h)) return true;
  const cSlug = String(row.chain_slug || '').toLowerCase();
  if (sp.kind === 'chain') {
    if (cSlug === sp.slug || (sp.slug === 'bitcoin' && (cSlug === 'btc' || cSlug === 'btc_rgb'))) return true;
    if (!AMBIGUOUS_CHAIN_SLUGS.has(cSlug)) return false;
  }
  const hay = `${row.handle || ''} ${row.display_name || ''} ${row.one_liner_zh || ''} ${row.one_liner_en || ''} ${row.sector_narrative || ''} ${row.sub_narrative || ''} ${row.website_url || ''}`;
  for (const re of kwRegexes) if (re.test(hay)) return true;
  return false;
}

export function classifySpotlightSubsector(row: ProjectRow, defs: SubsectorDef[]): SubsectorDef {
  const hay = `${row.handle || ''} ${row.display_name || ''} ${row.one_liner_zh || ''} ${row.one_liner_en || ''} ${row.sector_narrative || ''} ${row.sub_narrative || ''} ${row.website_url || ''}`;
  const list = defs.length > 0 ? defs : DEFAULT_SUBSECTORS;
  for (const d of list) {
    if (!d.pattern) continue;
    try { if (new RegExp(d.pattern, 'i').test(hay)) return d; } catch { /* ignore bad regex */ }
  }
  return list.find((d) => !d.pattern) ?? list[list.length - 1] ?? DEFAULT_SUBSECTORS[DEFAULT_SUBSECTORS.length - 1]!;
}

export interface SpotlightFeedItemDto {
  id: string;
  kind: 'official_signal' | 'profile_change' | 'smart_money';
  project_handle: string | null;
  display_name: string;
  title_zh: string;
  summary_zh: string;
  source_url: string;
  occurred_at: string;
  locked: boolean;
}

export interface SpotlightMilestoneItemDto {
  id: number;
  project_handle: string | null;
  display_name: string;
  stage_name_zh: string;
  time_label_zh: string;
  starts_at: string | null;
  ends_at: string | null;
  status: string;
  entry_url: string;
  locked: boolean;
}

export interface SpotlightCorePersonDto {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  entity_type: string;
  role_label_zh: string;
  tier: string;
  org_or_title: string;
  backed_count: number;
  is_seed: boolean;
  twitter_url: string | null;
  recent_targets: Array<{ handle: string | null; display_name: string; locked: boolean }>;
}

const PUBLIC_OG_TYPES = new Set(['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder']);
const OG_ROLE_ZH: Record<string, string> = {
  vc_fund: '风投机构', chain_official: '生态官方', launchpad_exchange: '发射台 / 孵化',
  founder_builder: '生态联创 / 开发者', community_hunter: '早期猎手', sensor: '生态信源',
};

const PERSONAL_ONLY_RE = /(?:创始人的个人账号|个人评论\/?KOL\s*账号|个人技术账号|非\s*Web3\s*项目)/i;
const BTC_STRONG_PROTOCOL_RE = /\b(bitcoin|btc|rgb|alkanes?|ordinals?|runes?|bitvm|citrea|babylon|fractal|lightning|satoshi|utxo|bitmap|psbt|unisat|satsea|brc-?20|crc-?20|protorunes|btcfi)\b|比特币|铭文|符文|闪电网络/i;

export function isCleanSpotlightProject(row: ProjectRow, sp: SpotlightRow, seeds: Set<string>): boolean {
  const h = String(row.handle || '').toLowerCase();
  if (seeds.has(h)) return true;
  const ol = `${row.one_liner_zh || ''} ${row.one_liner_en || ''}`;
  if (PERSONAL_ONLY_RE.test(ol)) return false;

  if (sp.slug === 'bitcoin') {
    const hay = `${row.handle || ''} ${row.display_name || ''} ${row.sector_narrative || ''} ${row.sub_narrative || ''} ${ol}`;
    // Filter mislabeled non-BTC projects (e.g., venice.ai AI inference, DropD social app)
    if (!BTC_STRONG_PROTOCOL_RE.test(hay)) return false;
    // Skip vague unverified PENDING stubs with zero summary & zero followers unless heavily endorsed
    if (String(row.grade || '').toUpperCase() === 'PENDING' && !row.current_followers && /自动重定向发现|待深度核验/.test(ol)) {
      return false;
    }
  }
  return true;
}

export function loadSpotlightLiveFeed(
  intelDb: DatabaseSync,
  matchedRows: ProjectRow[],
  lockedHandles: Set<string>,
  nowMs: number,
): SpotlightFeedItemDto[] {
  const handles = matchedRows.map((r) => r.handle.toLowerCase()).filter(Boolean);
  if (handles.length === 0) return [];
  const nameByHandle = new Map(matchedRows.map((r) => [r.handle.toLowerCase(), r.display_name || r.handle]));
  const placeholders = handles.map(() => '?').join(',');
  const cutoffIso = new Date(nowMs - 30 * 24 * 3600_000).toISOString();
  const out: SpotlightFeedItemDto[] = [];

  try {
    const sigs = intelDb.prepare(`
      SELECT id, project_handle, source_type, title_zh, summary_zh, source_url,
             COALESCE(event_occurred_at, created_at) AS occurred_at
      FROM signal_pool
      WHERE LOWER(project_handle) IN (${placeholders})
        AND COALESCE(event_occurred_at, created_at) >= ?
        AND certainty != 'noise'
      ORDER BY COALESCE(event_occurred_at, created_at) DESC
      LIMIT 24
    `).all(...handles, cutoffIso) as Array<Record<string, unknown>>;

    for (const s of sigs) {
      const h = String(s.project_handle || '').toLowerCase();
      const locked = lockedHandles.has(h);
      const disp = locked ? 'Pro 抢先看早鸟项目' : (nameByHandle.get(h) || h);
      const rawTitle = cleanChainFeedText(sanitizeUserFacingText(String(s.title_zh || ''), { lang: 'zh' }));
      const rawSum = cleanChainFeedText(sanitizeUserFacingText(String(s.summary_zh || ''), { lang: 'zh' }));
      if (!rawTitle && !rawSum) continue;
      const st = String(s.source_type || '').toLowerCase();
      out.push({
        id: `sig-${s.id}`,
        kind: st.includes('scout') || st.includes('follow') ? 'smart_money' : 'official_signal',
        project_handle: locked ? null : String(s.project_handle || ''),
        display_name: disp,
        title_zh: locked ? '该早鸟项目近期有关键进展（48h Pro 窗口保护中）' : (rawTitle || rawSum.slice(0, 80)),
        summary_zh: locked ? '' : rawSum,
        source_url: locked ? '' : String(s.source_url || ''),
        occurred_at: String(s.occurred_at || ''),
        locked,
      });
    }
  } catch { /* minimal schema */ }

  try {
    const diffs = intelDb.prepare(`
      SELECT id, project_handle, field_name, old_value, new_value, summary_zh, detected_at
      FROM project_bio_diffs
      WHERE LOWER(project_handle) IN (${placeholders}) AND detected_at >= ?
      ORDER BY detected_at DESC, id DESC LIMIT 48
    `).all(...handles, cutoffIso) as Array<Record<string, unknown>>;
    const seenDiffKeys = new Set<string>();
    let addedDiffs = 0;
    for (const d of diffs) {
      const h = String(d.project_handle || '').toLowerCase();
      const locked = lockedHandles.has(h);
      if (locked) continue;
      const f = String(d.field_name || 'bio').toLowerCase();
      if (/url|domain|link|website/i.test(f)) {
        const cOld = canonicalizeUrlForDiff(d.old_value);
        const cNew = canonicalizeUrlForDiff(d.new_value);
        if (!cNew || cOld === cNew) continue;
      }
      const dedupKey = `${h}|${buildBioDiffCanonicalKey(f, d.old_value, d.new_value)}`;
      if (seenDiffKeys.has(dedupKey)) continue;
      seenDiffKeys.add(dedupKey);
      const sum = cleanChainFeedText(String(d.summary_zh || `${d.field_name}: ${d.new_value || ''}`));
      if (!sum) continue;
      out.push({
        id: `diff-${d.id}`,
        kind: 'profile_change',
        project_handle: String(d.project_handle || ''),
        display_name: nameByHandle.get(h) || h,
        title_zh: sum,
        summary_zh: d.new_value ? `${d.old_value ? `${d.old_value} → ` : ''}${d.new_value}` : '',
        source_url: `https://x.com/${encodeURIComponent(String(d.project_handle || ''))}`,
        occurred_at: String(d.detected_at || ''),
        locked: false,
      });
      addedDiffs += 1;
      if (addedDiffs >= 12) break;
    }
  } catch { /* ignore */ }

  return out.sort((a, b) => (Date.parse(b.occurred_at) || 0) - (Date.parse(a.occurred_at) || 0)).slice(0, 28);
}

export function loadSpotlightMilestones(
  intelDb: DatabaseSync,
  matchedRows: ProjectRow[],
  lockedHandles: Set<string>,
  nowMs: number,
): SpotlightMilestoneItemDto[] {
  const handles = matchedRows.map((r) => r.handle.toLowerCase()).filter(Boolean);
  if (handles.length === 0) return [];
  const nameByHandle = new Map(matchedRows.map((r) => [r.handle.toLowerCase(), r.display_name || r.handle]));
  const placeholders = handles.map(() => '?').join(',');
  try {
    const rows = intelDb.prepare(`
      SELECT id, project_handle, stage_name_zh, time_label_zh, starts_at, ends_at, status, entry_url
      FROM project_milestones
      WHERE LOWER(project_handle) IN (${placeholders}) AND status != 'ended'
      ORDER BY COALESCE(starts_at, ends_at, '9999') ASC, id ASC LIMIT 24
    `).all(...handles) as unknown as Array<CalendarMilestoneLike & {
      id: number; project_handle: string; stage_name_zh: string; time_label_zh: string; entry_url: string;
    }>;

    return rows
      .filter((m) => resolveMilestoneStatus(m, nowMs) !== 'ended')
      .map((m) => {
        const h = String(m.project_handle || '').toLowerCase();
        const locked = lockedHandles.has(h);
        return {
          id: Number(m.id),
          project_handle: locked ? null : m.project_handle,
          display_name: locked ? 'Pro 抢先看早鸟项目' : (nameByHandle.get(h) || m.project_handle),
          stage_name_zh: locked ? '近期有重要参与节点（Pro 解锁查看）' : cleanMilestoneCopy(String(m.stage_name_zh || ''), nowMs),
          time_label_zh: cleanMilestoneCopy(String(m.time_label_zh || ''), nowMs),
          starts_at: m.starts_at || null,
          ends_at: m.ends_at || null,
          status: resolveMilestoneStatus(m, nowMs),
          entry_url: locked ? '' : String(m.entry_url || ''),
          locked,
        };
      });
  } catch { return []; }
}

export function loadSpotlightCorePeople(
  intelDb: DatabaseSync,
  matchedRows: ProjectRow[],
  seedHandles: Set<string>,
  lockedHandles: Set<string>,
  isOwner: boolean,
): SpotlightCorePersonDto[] {
  const handles = matchedRows.map((r) => r.handle.toLowerCase()).filter(Boolean);
  if (handles.length === 0) return [];
  const nameByHandle = new Map(matchedRows.map((r) => [r.handle.toLowerCase(), r.display_name || r.handle]));
  const placeholders = handles.map(() => '?').join(',');

  try {
    const edges = intelDb.prepare(`
      SELECT LOWER(e.entity_handle) AS eh, LOWER(e.target_handle) AS th, MAX(e.first_seen_at) AS seen_at
      FROM endorsement_edges e
      WHERE LOWER(e.target_handle) IN (${placeholders})
      GROUP BY LOWER(e.entity_handle), LOWER(e.target_handle)
      ORDER BY seen_at DESC
    `).all(...handles) as Array<{ eh: string; th: string; seen_at: string }>;

    const byScout = new Map<string, string[]>();
    for (const e of edges) {
      if (!e.eh || !e.th || e.eh === e.th) continue;
      const list = byScout.get(e.eh) ?? [];
      if (!list.includes(e.th)) list.push(e.th);
      byScout.set(e.eh, list);
    }
    const scoutHandles = Array.from(new Set([...byScout.keys(), ...seedHandles]));
    if (scoutHandles.length === 0) return [];

    const sp = scoutHandles.map(() => '?').join(',');
    const metaRows = intelDb.prepare(`
      SELECT * FROM smart_accounts WHERE LOWER(handle) IN (${sp})
    `).all(...scoutHandles) as Array<Record<string, unknown>>;
    const metaMap = new Map(metaRows.map((m) => [String(m.handle || '').toLowerCase(), {
      handle: String(m.handle || ''),
      display_name: String(m.display_name || ''),
      avatar_url: String(m.avatar_url || ''),
      entity_type: String(m.entity_type || ''),
      tier: String(m.tier || 'A'),
      org_or_title: String(m.org_or_title || ''),
      power_score: Number(m.scout_power_score ?? m.weight ?? 10),
      hygiene_tier: String(m.hygiene_tier || ''),
      status: String(m.status || 'active').toLowerCase(),
    }]));

    const ranked: Array<{ score: number; dto: SpotlightCorePersonDto }> = [];
    for (const h of scoutHandles) {
      if (isDisabledSmartAccountHandle(h)) continue;
      const m = metaMap.get(h);
      if (m && (m.hygiene_tier.toLowerCase() === 'watery' || ['paused', 'rejected', 'demoted', 'inactive'].includes(m.status))) continue;
      const targets = byScout.get(h) ?? [];
      const isSeed = seedHandles.has(h);
      if (!isSeed && targets.length === 0) continue;
      const et = String(m?.entity_type || (isSeed ? 'founder_builder' : 'community_hunter')).toLowerCase();
      const isPublic = PUBLIC_OG_TYPES.has(et);
      if (!isOwner && !isPublic && !isSeed) continue;
      const roleZh = OG_ROLE_ZH[et] || '生态观察源';
      const cleanHandle = (m?.handle || h).replace(/^@+/, '');
      const rawName = (m?.display_name || '').trim();
      const safeName = isOwner
        ? (rawName || cleanHandle)
        : (rawName && !rawName.toLowerCase().includes(cleanHandle.toLowerCase()) ? rawName : roleZh);
      ranked.push({
        score: (isSeed ? 100 : 0) + targets.length * 18 + (isPublic ? 12 : 0) + Number(m?.power_score || 0) * 0.2,
        dto: {
          handle: isOwner ? cleanHandle : null,
          display_name: safeName,
          avatar_url: String(m?.avatar_url || '').startsWith('https://') ? String(m?.avatar_url) : '',
          entity_type: et,
          role_label_zh: roleZh,
          tier: String(m?.tier || 'A').toUpperCase(),
          org_or_title: isOwner ? (m?.org_or_title || roleZh) : roleZh,
          backed_count: targets.length,
          is_seed: isSeed,
          twitter_url: isOwner ? `https://x.com/${encodeURIComponent(cleanHandle)}` : null,
          recent_targets: targets.slice(0, 4).map((th) => {
            const locked = lockedHandles.has(th);
            return { handle: locked ? null : th, display_name: locked ? '早鸟项目' : (nameByHandle.get(th) || th), locked };
          }),
        },
      });
    }

    return ranked.sort((a, b) => b.score - a.score).slice(0, 18).map((r) => r.dto);
  } catch { return []; }
}

export function addSeedHandleToSpotlight(
  intelDb: DatabaseSync,
  slugRaw: string,
  handleRaw: string,
  nowMs = Date.now(),
): { ok: boolean; handle: string; seed_handles: string[] } | null {
  const slug = String(slugRaw || '').trim().toLowerCase();
  const cleanHandle = String(handleRaw || '').trim().replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '').replace(/^@+/, '').split(/[/?#]/)[0]?.toLowerCase() || '';
  if (!slug || !cleanHandle || !/^[a-z0-9_]{1,30}$/i.test(cleanHandle)) return null;
  const sp = intelDb.prepare(`SELECT seed_handles_json FROM ecosystem_spotlights WHERE LOWER(slug) = ? LIMIT 1`).get(slug) as { seed_handles_json?: string } | undefined;
  if (!sp) return null;
  const cur = safeJsonParse<string[]>(sp.seed_handles_json, []).map((s) => s.replace(/^@+/, '').toLowerCase()).filter(Boolean);
  const next = Array.from(new Set([...cur, cleanHandle]));
  const nowIso = new Date(nowMs).toISOString();
  intelDb.prepare(`UPDATE ecosystem_spotlights SET seed_handles_json = ?, updated_at = ? WHERE LOWER(slug) = ?`)
    .run(JSON.stringify(next), nowIso, slug);
  try {
    intelDb.prepare(`
      INSERT OR IGNORE INTO smart_accounts (handle, display_name, tier, entity_type, ecosystem_slug, weight, status, created_at, updated_at)
      VALUES (?, ?, 'A', 'founder_builder', ?, 18, 'active', ?, ?)
    `).run(cleanHandle, cleanHandle, slug, nowIso, nowIso);
  } catch { /* minimal schema */ }
  return { ok: true, handle: cleanHandle, seed_handles: next };
}
