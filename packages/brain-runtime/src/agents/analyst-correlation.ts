/**
 * Analyst Auto-Hydration of Correlation & Shill Context (`<140` lines).
 * Gracefully queries `scout_mentions`, `compounding_shill_clusters`, `entity_links`, and
 * `project_team_members` sibling links for automatic injection into `runAnalystTask`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { extractHandleString } from '@reson/core';
import { redactSecrets } from '../redaction.js';

export interface CorrelationAndShillPack {
  scoutMentions: Array<{
    scoutHandle: string; scoutTier: string; targetHandle: string; mentionedDomain: string;
    promoScore: number; tweetUrl: string; excerpt: string; postedAt: string;
  }>;
  shillClusters: Array<{
    clusterId: string; memberHandles: string[]; sampleProjects: string[]; confidence: number; burstWindowMinutes: number;
  }>;
  entityLinks: Array<{ sourceHandle: string; targetHandle: string; linkType: string; confidence: number }>;
  siblingProjects: Array<{ projectHandle: string; sharedPersonHandle: string; role: string; roleLabelZh: string }>;
  affiliatedFounders: Array<{ handle: string; displayName: string; followers: number; roleZh: string; bio: string; websiteUrl: string }>;
  briefingBlock: string;
}

export function extractRootDomainForQuery(rawUrl?: string | null): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const host = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.').filter(Boolean);
    return parts.length >= 2 ? `${parts[parts.length - 2]}.${parts[parts.length - 1]}` : host;
  } catch {
    return '';
  }
}

const parseJsonArr = (raw: unknown): string[] => {
  try {
    const arr = JSON.parse(String(raw || '[]'));
    return Array.isArray(arr) ? arr.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : [];
  } catch { return []; }
};

export function loadCorrelationAndShillPack(
  intelDb: DatabaseSync | null | undefined,
  rawHandle: string,
  websiteUrl?: string | null,
): CorrelationAndShillPack {
  const empty: CorrelationAndShillPack = { scoutMentions: [], shillClusters: [], entityLinks: [], siblingProjects: [], affiliatedFounders: [], briefingBlock: '' };
  if (!intelDb) return empty;
  const handle = extractHandleString(rawHandle) || String(rawHandle || '').trim().toLowerCase();
  const rootDomain = extractRootDomainForQuery(websiteUrl);
  if (!handle && !rootDomain) return empty;

  const scoutMentions: CorrelationAndShillPack['scoutMentions'] = [];
  try {
    const sql = rootDomain
      ? `SELECT scout_handle, scout_tier, target_handle, mentioned_domain, promo_score, tweet_url, tweet_text, posted_at FROM scout_mentions WHERE LOWER(target_handle) = ? OR LOWER(mentioned_domain) = ? ORDER BY posted_at DESC LIMIT 6`
      : `SELECT scout_handle, scout_tier, target_handle, mentioned_domain, promo_score, tweet_url, tweet_text, posted_at FROM scout_mentions WHERE LOWER(target_handle) = ? ORDER BY posted_at DESC LIMIT 6`;
    const rows = (rootDomain ? intelDb.prepare(sql).all(handle, rootDomain) : intelDb.prepare(sql).all(handle)) as Array<Record<string, unknown>>;
    for (const r of rows) {
      scoutMentions.push({
        scoutHandle: String(r.scout_handle || ''), scoutTier: String(r.scout_tier || 'A'),
        targetHandle: String(r.target_handle || ''), mentionedDomain: String(r.mentioned_domain || ''),
        promoScore: Number(r.promo_score || 0), tweetUrl: String(r.tweet_url || ''),
        excerpt: redactSecrets(String(r.tweet_text || '')).replace(/\s+/g, ' ').slice(0, 140),
        postedAt: String(r.posted_at || ''),
      });
    }
  } catch { /* scout_mentions table may not exist yet */ }

  const shillClusters: CorrelationAndShillPack['shillClusters'] = [];
  try {
    const rows = intelDb.prepare(`SELECT cluster_id, member_handles_json, sample_projects_json, confidence, burst_window_minutes FROM compounding_shill_clusters ORDER BY updated_at DESC LIMIT 30`).all() as Array<Record<string, unknown>>;
    for (const r of rows) {
      const members = parseJsonArr(r.member_handles_json);
      const projects = parseJsonArr(r.sample_projects_json);
      if ((handle && (projects.includes(handle) || members.includes(handle))) || (rootDomain && projects.includes(rootDomain))) {
        shillClusters.push({ clusterId: String(r.cluster_id || ''), memberHandles: members.slice(0, 8), sampleProjects: projects.slice(0, 6), confidence: Number(r.confidence || 0), burstWindowMinutes: Number(r.burst_window_minutes || 30) });
        if (shillClusters.length >= 3) break;
      }
    }
  } catch { /* ignore */ }

  const entityLinks: CorrelationAndShillPack['entityLinks'] = [];
  try {
    const rows = intelDb.prepare(`SELECT source_handle, target_handle, link_type, confidence FROM entity_links WHERE LOWER(source_handle) = ? OR LOWER(target_handle) = ? ORDER BY confidence DESC, updated_at DESC LIMIT 6`).all(handle, handle) as Array<Record<string, unknown>>;
    for (const r of rows) entityLinks.push({ sourceHandle: String(r.source_handle || ''), targetHandle: String(r.target_handle || ''), linkType: String(r.link_type || ''), confidence: Number(r.confidence || 50) });
  } catch { /* ignore */ }

  const siblingProjects: CorrelationAndShillPack['siblingProjects'] = [];
  try {
    const people = (intelDb.prepare(`SELECT person_handle FROM project_team_members WHERE LOWER(project_handle) = ? LIMIT 8`).all(handle) as Array<{ person_handle?: string }>)
      .map((t) => String(t.person_handle || '').trim().toLowerCase()).filter(Boolean);
    if (people.length > 0) {
      const ph = people.map(() => '?').join(',');
      const rows = intelDb.prepare(`SELECT project_handle, person_handle, role, role_label_zh FROM project_team_members WHERE LOWER(person_handle) IN (${ph}) AND LOWER(project_handle) != ? LIMIT 6`).all(...people, handle) as Array<Record<string, unknown>>;
      for (const r of rows) siblingProjects.push({ projectHandle: String(r.project_handle || ''), sharedPersonHandle: String(r.person_handle || ''), role: String(r.role || 'founder'), roleLabelZh: String(r.role_label_zh || '') });
    }
  } catch { /* ignore */ }

  const affiliatedFounders: CorrelationAndShillPack['affiliatedFounders'] = [];
  const seenFounders = new Set<string>();
  try {
    const boundRows = intelDb.prepare(`
      SELECT handle, display_name, current_followers, first_seen_followers, website_url, one_liner_zh, profile_json
      FROM projects WHERE LOWER(affiliated_project_handle) = ? LIMIT 8
    `).all(handle) as Array<Record<string, unknown>>;
    for (const r of boundRows) {
      const fh = String(r.handle || '').trim().toLowerCase();
      if (!fh || fh === handle || seenFounders.has(fh)) continue;
      seenFounders.add(fh);
      let bio = '';
      try { const pj = JSON.parse(String(r.profile_json || '{}')) as { bio?: string; description?: string }; bio = String(pj.bio || pj.description || '').trim(); } catch { /* ignore */ }
      affiliatedFounders.push({
        handle: fh,
        displayName: String(r.display_name || fh),
        followers: Math.max(Number(r.current_followers || 0), Number(r.first_seen_followers || 0)),
        roleZh: '创始人/核心成员',
        bio: redactSecrets((bio || String(r.one_liner_zh || '')).replace(/\s+/g, ' ')).slice(0, 180),
        websiteUrl: String(r.website_url || '').trim(),
      });
    }
  } catch { /* column may not exist on minimal fixture */ }
  try {
    const teamRows = intelDb.prepare(`
      SELECT person_handle, display_name, role_label_zh, role, bio, followers
      FROM project_team_members WHERE LOWER(project_handle) = ? LIMIT 8
    `).all(handle) as Array<Record<string, unknown>>;
    for (const r of teamRows) {
      const fh = String(r.person_handle || '').trim().toLowerCase();
      if (!fh || fh === handle || seenFounders.has(fh)) continue;
      seenFounders.add(fh);
      affiliatedFounders.push({
        handle: fh,
        displayName: String(r.display_name || fh),
        followers: Number(r.followers || 0),
        roleZh: String(r.role_label_zh || r.role || '创始人'),
        bio: redactSecrets(String(r.bio || '').replace(/\s+/g, ' ')).slice(0, 180),
        websiteUrl: '',
      });
    }
  } catch { /* ignore */ }

  const lines: string[] = [];
  if (affiliatedFounders.length > 0) {
    lines.push(`- Affiliated Founders / 已绑定创始人及核心成员背景线索 (${affiliatedFounders.length}):`);
    for (const f of affiliatedFounders) {
      const sitePart = f.websiteUrl ? `, website=${f.websiteUrl}` : '';
      lines.push(`  * @${f.handle} (${f.displayName}, ${f.roleZh}, followers=${f.followers}${sitePart}): ${f.bio || '已核验创始人'}`);
    }
  }
  if (scoutMentions.length > 0) {
    lines.push(`- Prior Scout Mentions / 历史探子提及 (${scoutMentions.length}):`);
    for (const m of scoutMentions) lines.push(`  * @${m.scoutHandle} [${m.scoutTier}, promo=${m.promoScore}] (${m.postedAt.slice(0, 16)}): ${m.excerpt}`);
  }
  if (shillClusters.length > 0) {
    lines.push(`- WARNING Coordinated Ad/Shill Clusters / 疑似集体喊单告警 (${shillClusters.length}):`);
    for (const c of shillClusters) lines.push(`  * ${c.clusterId} (conf=${c.confidence}, window=${c.burstWindowMinutes}m, accounts=${c.memberHandles.map((x) => `@${x}`).join(',')})`);
  }
  if (entityLinks.length > 0) lines.push(`- Entity Links / 实体关联 (${entityLinks.length}): ${entityLinks.map((l) => `@${l.sourceHandle}<->@${l.targetHandle}[${l.linkType},conf=${l.confidence}]`).join('; ')}`);
  if (siblingProjects.length > 0) lines.push(`- Team Sibling Projects / 同团队关联项目 (${siblingProjects.length}): ${siblingProjects.map((s) => `@${s.projectHandle} via @${s.sharedPersonHandle}(${s.roleLabelZh || s.role})`).join('; ')}`);

  return { scoutMentions, shillClusters, entityLinks, siblingProjects, affiliatedFounders, briefingBlock: lines.length > 0 ? lines.join('\n').slice(0, 2200) : '' };
}
