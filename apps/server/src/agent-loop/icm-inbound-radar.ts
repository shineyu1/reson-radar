/**
 * Wave 19 — Official-X ICM Inbound Elite Follower & Handle Rename Forensics Radar (`<250L`).
 * Scans active Official-X ICM & surging candidates via `XFetcher.fetchProfile` + `fetchFollowers`:
 * 1. Tracks `x_rest_id` in `project_aliases` to detect silent handle renames (`rename_history_json`).
 * 2. Classifies inbound followers into vetted DB smart money + out-of-DB Silicon Valley/AI/YC/VC elites.
 * 3. Emits deduplicated `signal_pool` (`confirmed_actionable` / `smart_backing`) on high-authority elites.
 * 4. Marks sustainable official ICM tokens (`is_official_icm = 1`).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { SignalPoolRepository, applyWave19IntelMigrations } from '@reson/db';
import {
  XFetcher, classifyInboundFollowerElite, evaluateSustainableOfficialIcm,
  type DbScoutRef, type InboundEliteHit,
} from '@reson/tools';

export interface OfficialIcmInboundRadarOptions {
  intelDb: DatabaseSync; env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch; nowFn?: () => number;
  maxProjects?: number; followerLimit?: number;
}

export interface OfficialIcmInboundRadarSummary {
  scanned: number; elitesDetected: number; signalsEmitted: number;
  renamesDetected: number; icmQualified: string[]; rateLimited: boolean; errors: string[];
}

interface CandidateRow {
  handle: string; pool_tier: string; grade: string; token_status: string;
  contract_address: string; cashtag: string; website_url: string; github_url: string;
  current_followers: number | null; one_liner_zh: string; inbound_elites_json: string;
  rename_history_json: string; x_rest_id: string; is_official_icm: number;
}

const RATE_LIMIT_RE = /429|rate_limit|rate limit|too many requests/i;

function parseJsonArr<T>(raw: string | undefined): T[] {
  try { const p = JSON.parse(raw || '[]') as unknown; return Array.isArray(p) ? (p as T[]) : []; } catch { return []; }
}

function loadScoutMap(intelDb: DatabaseSync): Map<string, DbScoutRef> {
  const map = new Map<string, DbScoutRef>();
  try {
    const rows = intelDb.prepare(`
      SELECT LOWER(handle) AS h, COALESCE(scout_power_score, weight, 0) AS score,
             COALESCE(role_axis, entity_type, '') AS role_axis, COALESCE(org_or_title, '') AS org_or_title
      FROM smart_accounts WHERE status = 'active'
    `).all() as Array<{ h?: string; score?: number; role_axis?: string; org_or_title?: string }>;
    for (const r of rows) {
      if (r.h) map.set(r.h, { score: Number(r.score || 0), roleAxis: String(r.role_axis || ''), orgOrTitle: String(r.org_or_title || '') });
    }
  } catch { /* minimal schema */ }
  return map;
}

function recordRestIdAndDetectRename(
  intelDb: DatabaseSync, row: CandidateRow, restIdRaw: string, nowIso: string,
): { renamed: boolean; renameHistoryJson: string } {
  const restId = String(restIdRaw || '').trim();
  const handle = row.handle.toLowerCase();
  const history = parseJsonArr<{ old_handle: string; new_handle: string; detected_at: string }>(row.rename_history_json);
  if (!restId) return { renamed: false, renameHistoryJson: JSON.stringify(history) };

  let renamed = false;
  try {
    const prevAlias = intelDb.prepare(`SELECT project_handle FROM project_aliases WHERE alias_type = 'x_rest_id' AND alias_value = ? LIMIT 1`).get(restId) as { project_handle?: string } | undefined;
    const oldHandle = String(prevAlias?.project_handle || '').trim().replace(/^@+/, '').toLowerCase();
    const upsertAlias = intelDb.prepare(`INSERT OR REPLACE INTO project_aliases (alias_type, alias_value, project_handle, source, first_seen_at, updated_at) VALUES (?, ?, ?, 'icm_inbound_radar', ?, ?)`);
    if (oldHandle && oldHandle !== handle) {
      renamed = true;
      if (!history.some((e) => e.old_handle.toLowerCase() === oldHandle && e.new_handle.toLowerCase() === handle)) {
        history.unshift({ old_handle: oldHandle, new_handle: handle, detected_at: nowIso });
      }
      upsertAlias.run('handle_rename', oldHandle, row.handle, nowIso, nowIso);
    }
    upsertAlias.run('x_rest_id', restId, row.handle, nowIso, nowIso);
  } catch { /* ignore minimal schema */ }
  return { renamed, renameHistoryJson: JSON.stringify(history.slice(0, 12)) };
}

function formatEliteSummaryBadge(badge: string, creds: string[], openP: string, closeP: string): string {
  const b = String(badge || '').trim();
  if (!Array.isArray(creds) || creds.length === 0) return b;
  const bLow = b.toLowerCase();
  if (creds.some((c) => c && bLow.includes(c.toLowerCase()))) return b;
  return `${b}${openP}${creds.join(' · ')}${closeP}`;
}

function buildEliteSignalCopy(projectHandle: string, elite: InboundEliteHit) {
  const badgeZh = formatEliteSummaryBadge(elite.badgeZh, elite.credentials, '（', '）');
  const badgeEn = formatEliteSummaryBadge(elite.badgeEn, elite.credentials, ' (', ')');
  return {
    titleZh: `高权关注异动：@${elite.handle} 关注了 @${projectHandle}`,
    titleEn: `Elite Follower Alert: @${elite.handle} followed @${projectHandle}`,
    summaryZh: `${badgeZh} @${elite.handle}（${elite.followers.toLocaleString()} 粉）近期关注了 @${projectHandle}。`,
    summaryEn: `${badgeEn} @${elite.handle} (${elite.followers.toLocaleString()} followers) followed @${projectHandle}.`,
  };
}

function emitEliteSignalIfNew(
  intelDb: DatabaseSync, projectHandle: string, elite: InboundEliteHit, nowIso: string,
): boolean {
  try {
    const dedupKey = `smart_backing:inbound_elite:${projectHandle.toLowerCase()}:${elite.handle.toLowerCase()}`;
    if (intelDb.prepare(`SELECT 1 FROM signal_pool WHERE dedup_key = ? LIMIT 1`).get(dedupKey)) return false;
    const sigId = `sig_elite_${crypto.createHash('sha1').update(dedupKey).digest('hex').slice(0, 16)}`;
    const copy = buildEliteSignalCopy(projectHandle, elite);
    new SignalPoolRepository(intelDb).upsert({
      id: sigId, dedupKey, projectHandle, sourceType: 'smart_backing', sourceUrl: `https://x.com/${elite.handle}`,
      authorHandle: elite.handle, certainty: 'confirmed_actionable', poolStatus: 'held_in_pool', translationQuality: 'verified_zh',
      titleZh: copy.titleZh, titleEn: copy.titleEn, summaryZh: copy.summaryZh, summaryEn: copy.summaryEn, rawText: copy.summaryEn,
      pushReason: 'inbound_elite_radar:smart_backing', actionUrl: `https://x.com/${projectHandle}`, eventOccurredAt: nowIso, nowIso,
    });
    return true;
  } catch { return false; }
}

const DUP_CRED_ZH_RE = /\(([^()]{2,60})\)（\1）/g;
const DUP_CRED_EN_RE = /\(([^()]{2,60})\)\s*\(\1\)/g;

export function repairInboundEliteFalsePositives(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): { projectsUpdated: number; falsePositivesRemoved: number; badgesUpdated: number; signalsDismissed: number; signalsCleaned: number } {
  const out = { projectsUpdated: 0, falsePositivesRemoved: 0, badgesUpdated: 0, signalsDismissed: 0, signalsCleaned: 0 };
  try {
    const cols = new Set((intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
    if (!cols.has('inbound_elites_json')) return out;
    const scoutMap = loadScoutMap(intelDb);
    const rows = intelDb.prepare(`SELECT handle, inbound_elites_json FROM projects WHERE COALESCE(inbound_elites_json, '[]') NOT IN ('', '[]')`).all() as Array<{ handle: string; inbound_elites_json: string }>;
    const updProj = intelDb.prepare(`UPDATE projects SET inbound_elites_json = ? WHERE handle = ?`);
    const dismissSig = intelDb.prepare(`UPDATE signal_pool SET pool_status = 'dismissed', updated_at = ? WHERE dedup_key = ? AND pool_status != 'dismissed'`);
    const updSigCopy = intelDb.prepare(`UPDATE signal_pool SET summary_zh = ?, summary_en = ?, raw_text = ?, updated_at = ? WHERE dedup_key = ?`);

    for (const r of rows) {
      const elites = parseJsonArr<InboundEliteHit>(r.inbound_elites_json);
      if (elites.length === 0) continue;
      const next: InboundEliteHit[] = [];
      let changed = false;
      for (const e of elites) {
        if (!e || e.eliteKind !== 'external_tech_vc_elite') { next.push(e); continue; }
        const eh = String(e.handle || '').trim().replace(/^@+/, '').toLowerCase();
        const reEval = classifyInboundFollowerElite(
          { handle: eh, screenName: eh, restId: '', name: String(e.displayName || eh), bio: String(e.bioExcerpt || ''), avatarUrl: String(e.avatarUrl || ''), rawAvatarUrl: String(e.avatarUrl || ''), followers: Number(e.followers || 0), following: 0, tweetsCount: 0, website: '', verified: false, createdAt: '' },
          scoutMap.get(eh) ?? null,
        );
        const dedupKey = `smart_backing:inbound_elite:${r.handle.toLowerCase()}:${eh}`;
        if (!reEval) {
          changed = true; out.falsePositivesRemoved += 1;
          try { if (Number(dismissSig.run(nowIso, dedupKey).changes || 0) > 0) out.signalsDismissed += 1; } catch { /* ignore */ }
          continue;
        }
        next.push(reEval);
        if (reEval.badgeZh !== e.badgeZh || reEval.badgeEn !== e.badgeEn || reEval.authorityScore !== e.authorityScore || reEval.eliteKind !== e.eliteKind) {
          changed = true; out.badgesUpdated += 1;
          const copy = buildEliteSignalCopy(r.handle, reEval);
          try { if (Number(updSigCopy.run(copy.summaryZh, copy.summaryEn, copy.summaryEn, nowIso, dedupKey).changes || 0) > 0) out.signalsCleaned += 1; } catch { /* ignore */ }
        }
      }
      if (changed) { updProj.run(JSON.stringify(next), r.handle); out.projectsUpdated += 1; }
    }

    try {
      const sigRows = intelDb.prepare(`SELECT id, summary_zh, summary_en FROM signal_pool WHERE dedup_key LIKE 'smart_backing:inbound_elite:%' AND (summary_zh LIKE '%)（%' OR summary_en LIKE '%) (%')`).all() as Array<{ id: string; summary_zh: string; summary_en: string }>;
      const cleanStmt = intelDb.prepare(`UPDATE signal_pool SET summary_zh = ?, summary_en = ?, raw_text = ?, updated_at = ? WHERE id = ?`);
      for (const s of sigRows) {
        const nextZh = String(s.summary_zh || '').replace(DUP_CRED_ZH_RE, '($1)');
        const nextEn = String(s.summary_en || '').replace(DUP_CRED_EN_RE, '($1)');
        if (nextZh !== s.summary_zh || nextEn !== s.summary_en) {
          cleanStmt.run(nextZh, nextEn, nextEn, nowIso, s.id);
          out.signalsCleaned += 1;
        }
      }
    } catch { /* ignore minimal schema */ }
  } catch { /* read-only DB or minimal schema */ }
  return out;
}

export async function runOfficialIcmInboundRadarOnce(
  opts: OfficialIcmInboundRadarOptions,
): Promise<OfficialIcmInboundRadarSummary> {
  const { intelDb } = opts;
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxProjects = Math.max(1, Math.min(30, opts.maxProjects ?? 8));
  const followerLimit = Math.max(5, Math.min(100, opts.followerLimit ?? 40));
  const summary: OfficialIcmInboundRadarSummary = {
    scanned: 0, elitesDetected: 0, signalsEmitted: 0, renamesDetected: 0, icmQualified: [], rateLimited: false, errors: [],
  };
  try { applyWave19IntelMigrations(intelDb); } catch { /* ignore */ }

  let candidates: CandidateRow[] = [];
  try {
    candidates = intelDb.prepare(`
      SELECT handle, COALESCE(pool_tier, 'observation') AS pool_tier, COALESCE(grade, 'PENDING') AS grade,
             COALESCE(token_status, 'pre_tge') AS token_status, COALESCE(contract_address, '') AS contract_address,
             COALESCE(cashtag, '') AS cashtag, COALESCE(website_url, '') AS website_url,
             COALESCE(github_url, '') AS github_url, current_followers, COALESCE(one_liner_zh, '') AS one_liner_zh,
             COALESCE(inbound_elites_json, '[]') AS inbound_elites_json, COALESCE(rename_history_json, '[]') AS rename_history_json,
             COALESCE(x_rest_id, '') AS x_rest_id, COALESCE(is_official_icm, 0) AS is_official_icm
      FROM projects
      WHERE pool_tier NOT IN ('dropped', 'archived') AND UPPER(COALESCE(grade, '')) != 'REJECT'
        AND (COALESCE(is_official_icm, 0) = 1 OR LOWER(COALESCE(token_status, '')) = 'post_tge'
             OR COALESCE(contract_address, '') != '' OR COALESCE(cashtag, '') != ''
             OR (pool_tier IN ('featured', 'tracked') AND COALESCE(signal_score, 0) >= 65))
      ORDER BY COALESCE(is_official_icm, 0) DESC, COALESCE(updated_at, '') ASC, signal_score DESC LIMIT ?
    `).all(maxProjects) as unknown as CandidateRow[];
  } catch (err) {
    summary.errors.push(`query:${err instanceof Error ? err.message : String(err)}`);
    return summary;
  }
  if (candidates.length === 0) return summary;

  const scoutMap = loadScoutMap(intelDb);
  const fetcher = new XFetcher({
    fxBase: opts.env?.FX_API_BASE || undefined, twitterApiIoKey: opts.env?.TWITTERAPI_IO_KEY || '',
    fetchFn: opts.fetchFn, nowFn: opts.nowFn, minGapMs: opts.fetchFn ? 0 : 400,
  });
  const updProj = intelDb.prepare(`
    UPDATE projects SET x_rest_id = CASE WHEN ? != '' THEN ? ELSE x_rest_id END, rename_history_json = ?,
      inbound_elites_json = ?, is_official_icm = ?, current_followers = CASE WHEN ? > 0 THEN ? ELSE current_followers END,
      updated_at = ? WHERE handle = ?
  `);

  for (const row of candidates) {
    try {
      const profRes = await fetcher.fetchProfile(row.handle);
      if (!profRes.ok) {
        if (RATE_LIMIT_RE.test(String(profRes.error || ''))) { summary.rateLimited = true; break; }
        summary.errors.push(`${row.handle}:profile:${profRes.error}`);
        continue;
      }
      const folRes = await fetcher.fetchFollowers(row.handle, followerLimit);
      if (!folRes.ok) {
        if (RATE_LIMIT_RE.test(String(folRes.error || ''))) { summary.rateLimited = true; break; }
        summary.errors.push(`${row.handle}:followers:${folRes.error}`);
      }
      summary.scanned += 1;

      const profile = profRes.data?.profile;
      const restId = String(profile?.restId || row.x_rest_id || '').trim();
      const { renamed, renameHistoryJson } = recordRestIdAndDetectRename(intelDb, row, restId, nowIso);
      if (renamed) summary.renamesDetected += 1;

      const eliteMap = new Map<string, InboundEliteHit>();
      for (const e of parseJsonArr<InboundEliteHit>(row.inbound_elites_json)) {
        if (e?.handle) eliteMap.set(e.handle.toLowerCase(), e);
      }
      for (const f of folRes.ok && folRes.data?.users ? folRes.data.users : []) {
        const fh = String(f.handle || f.screenName || '').trim().toLowerCase();
        if (!fh || fh === row.handle.toLowerCase()) continue;
        const hit = classifyInboundFollowerElite(f, scoutMap.get(fh) ?? null);
        if (!hit) continue;
        const isBrandNew = !eliteMap.has(fh);
        const prev = eliteMap.get(fh);
        if (!prev || hit.authorityScore > prev.authorityScore) eliteMap.set(fh, hit);
        if (isBrandNew) {
          summary.elitesDetected += 1;
          if ((hit.eliteKind === 'external_tech_vc_elite' || hit.authorityScore >= 78) && emitEliteSignalIfNew(intelDb, row.handle, hit, nowIso)) {
            summary.signalsEmitted += 1;
          }
        }
      }
      const mergedElites = Array.from(eliteMap.values()).sort((a, b) => b.authorityScore - a.authorityScore || b.followers - a.followers).slice(0, 12);
      const smartBackingCnt = Number((intelDb.prepare(`SELECT COUNT(DISTINCT LOWER(entity_handle)) AS c FROM endorsement_edges WHERE LOWER(target_handle) = LOWER(?)`).get(row.handle) as { c?: number } | undefined)?.c || 0);
      const icmEval = evaluateSustainableOfficialIcm({
        handle: row.handle, poolTier: row.pool_tier, grade: row.grade, tokenStatus: row.token_status,
        contractAddress: row.contract_address, cashtag: row.cashtag, websiteUrl: row.website_url, githubUrl: row.github_url,
        smartBackingCount: smartBackingCnt, inboundEliteCount: mergedElites.length,
        followers: profile?.followers ?? row.current_followers ?? 0, oneLinerZh: row.one_liner_zh,
      });
      const nextIcm = row.is_official_icm === 1 || icmEval.eligible ? 1 : 0;
      if (nextIcm === 1) summary.icmQualified.push(row.handle);
      const folCount = Number(profile?.followers || 0);
      updProj.run(restId, restId, renameHistoryJson, JSON.stringify(mergedElites), nextIcm, folCount, folCount, nowIso, row.handle);
    } catch (err) {
      summary.errors.push(`${row.handle}:${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return summary;
}
