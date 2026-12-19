/**
 * Reson V2.3 — Founder Entity Binding & Official Project Merge SSOT (`<= 310L`).
 * Deterministically identifies founder/core-member personal handles via 3 paths:
 *  1. AI structured `entity_kind = 'founder_personal'` + `affiliated_project_handle`
 *  2. Explicit Bio / summary reference (`Founder / Co-founder / CEO / CTO / Building @official`)
 *  3. Shared independent root domain with a canonical official project in `intel.db`
 * Idempotently drops the personal handle (`entity_kind = 'founder_personal'`, `pool_tier = 'dropped'`,
 * `grade = 'REJECT'`) while preserving display_name/followers/bio, links `project_team_members`,
 * backfills official `website_url` if missing, and dispatches `priority = 94` deep research if the
 * official project is still in generic template state.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  HARD_INFRA_HANDLES,
  IGNORED_DOMAINS,
  extractHandleString,
  isGenericTemplateProfile,
  isThirdPartyLaunchpadHostUrl,
} from '@reson/core';
import { ProjectTeamRepository, type ProjectTeamRole } from '@reson/db';
import { extractRootDomainFromUrl, sanitizeProjectWebsiteUrl } from '@reson/tools';

export interface AffiliatedFounderDto {
  handle: string; display_name: string; followers_count: number; role_zh: string; x_url: string;
}

export interface FounderBindingRowLike {
  handle: string; display_name?: string | null; chain_slug?: string | null; pool_tier?: string | null; grade?: string | null;
  entity_kind?: string | null; affiliated_project_handle?: string | null; website_url?: string | null;
  canonical_root_domain?: string | null; one_liner_zh?: string | null; one_liner_en?: string | null;
  profile_json?: string | null; current_followers?: number | null; first_seen_followers?: number | null;
}

export interface FounderBindingCandidate {
  founderHandle: string; officialHandle: string;
  source: 'ai_structured' | 'bio_explicit' | 'shared_root_domain';
  role: ProjectTeamRole; roleZh: string;
}

export interface BindFounderResult {
  bound: boolean; founder_handle: string; official_handle: string; official_existed: boolean;
  website_backfilled: boolean; task_enqueued: boolean; task_id: string | null; task_priority: number | null;
}

const SHARED_DOMAINS = new Set([
  'github.com', 'linktr.ee', 'link3.to', 'mirror.xyz', 'medium.com', 'notion.site', 'notion.so',
  'substack.com', 'gitbook.io', 'pump.fun', 'four.meme', 'clanker.world', 'farcaster.xyz', 'warpcast.com',
  'galxe.com', 'zealy.io', 'guild.xyz', 'paragraph.xyz', 'hey.xyz', 'bento.me', 'beacons.ai', 'carrd.co',
  'vercel.app', 'netlify.app', 'pages.dev', 'forms.gle', 'typeform.com', 'google.com', 'apple.com',
  'youtube.com', 'youtu.be', 'linkedin.com', 't.me', 'telegram.me', 'discord.gg', 'discord.com', 'x.com', 'twitter.com',
]);

const EXPLICIT_FOUNDER_REF_RES: ReadonlyArray<RegExp> = [
  /(?:co-?founder|founder|ceo|cto|building|creator|core\s*dev|lead\s*dev)\s*(?:of|at|@|:|-|–|\|)?\s*@([a-z0-9_]{2,30})/i,
  /(?:创始人|联合创始人|联创|核心开发|发起人|CEO|CTO)[^@\n]{0,18}@([a-z0-9_]{2,30})/i,
  /@([a-z0-9_]{2,30})\s*(?:的\s*)?(?:创始人|联合创始人|联创|核心开发|发起人|CEO|CTO)/i,
];

const PERSONAL_CUE_RE =
  /(?:co-?founder|founder|ceo|cto|building|core\s*dev|developer|researcher|builder|个人账号|个人号|创始人|联合创始人|联创|开发者)/i;
const PERSONAL_HANDLE_RE = /^(?:0x|zerox)[a-z0-9_]{2,}$/i;
const OFFICIAL_HANDLE_RE = /(?:official|hq|labs|protocol|network|finance|exchange|app|xyz|io|ai|dao|pad|fun|swap|dex)$/i;

export function extractBioFromProfileJson(profileJson?: string | null): string {
  const raw = String(profileJson || '').trim();
  if (!raw || raw === '{}') return '';
  try {
    const obj = JSON.parse(raw) as { bio?: string; description?: string };
    return String(obj.bio || obj.description || '').trim();
  } catch {
    return '';
  }
}

export function extractIndependentRootDomain(handle: string, websiteUrl?: string | null, canonicalRoot?: string | null): string {
  const cleanSite = sanitizeProjectWebsiteUrl(String(websiteUrl || '').trim());
  const rawDom = String(canonicalRoot || '').trim().toLowerCase().replace(/^www\./, '')
    || (cleanSite ? extractRootDomainFromUrl(cleanSite) : '');
  if (!rawDom || SHARED_DOMAINS.has(rawDom) || IGNORED_DOMAINS.has(rawDom)) return '';
  if (isThirdPartyLaunchpadHostUrl(handle, cleanSite || websiteUrl)) return '';
  return rawDom;
}

function inferFounderRole(text: string): { role: ProjectTeamRole; roleZh: string } {
  if (/co-?founder|联合创始人|联创/i.test(text)) return { role: 'co_founder', roleZh: '联合创始人' };
  if (/\b(?:cto|core\s*dev|developer|engineer)\b|核心开发|开发者/i.test(text)) return { role: 'core_dev', roleZh: '核心开发' };
  if (/\bceo\b/i.test(text)) return { role: 'founder', roleZh: '创始人 / CEO' };
  return { role: 'founder', roleZh: '创始人' };
}

/**
 * O(logN) indexed lookup of affiliated founders for a canonical project detail page.
 * Merges `projects.affiliated_project_handle = handle` with `project_team_members` and deduplicates by handle.
 */
export function loadAffiliatedFoundersForProject(
  intelDb: DatabaseSync,
  projectHandle: string,
): AffiliatedFounderDto[] {
  const clean = String(projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!clean) return [];

  const byHandle = new Map<string, AffiliatedFounderDto>();

  try {
    const boundRows = intelDb
      .prepare(
        `SELECT handle, display_name, current_followers, first_seen_followers, one_liner_zh, profile_json
         FROM projects
         WHERE affiliated_project_handle = ?
         ORDER BY MAX(COALESCE(current_followers, 0), COALESCE(first_seen_followers, 0)) DESC
         LIMIT 20`,
      )
      .all(clean) as Array<Record<string, unknown>>;
    for (const r of boundRows) {
      const fh = String(r.handle || '').trim().replace(/^@+/, '').toLowerCase();
      if (!fh || fh === clean) continue;
      const bio = extractBioFromProfileJson(String(r.profile_json || ''));
      const { roleZh } = inferFounderRole(`${bio} ${String(r.one_liner_zh || '')}`);
      const followers = Math.max(0, Number(r.current_followers ?? r.first_seen_followers ?? 0) || 0);
      byHandle.set(fh, {
        handle: fh,
        display_name: String(r.display_name || fh).trim() || fh,
        followers_count: followers,
        role_zh: roleZh,
        x_url: `https://x.com/${fh}`,
      });
    }
  } catch { /* column may not exist on minimal fixture */ }

  try {
    const teamRows = intelDb
      .prepare(
        `SELECT person_handle, display_name, role_label_zh, role, followers
         FROM project_team_members
         WHERE LOWER(project_handle) = ?
         ORDER BY COALESCE(followers, 0) DESC
         LIMIT 20`,
      )
      .all(clean) as Array<Record<string, unknown>>;
    for (const r of teamRows) {
      const fh = String(r.person_handle || '').trim().replace(/^@+/, '').toLowerCase();
      if (!fh || fh === clean) continue;
      const followers = Math.max(0, Number(r.followers || 0) || 0);
      const roleZh = String(r.role_label_zh || '').trim() || (String(r.role || '') === 'co_founder' ? '联合创始人' : '创始人');
      const prev = byHandle.get(fh);
      if (!prev) {
        byHandle.set(fh, { handle: fh, display_name: String(r.display_name || fh).trim() || fh, followers_count: followers, role_zh: roleZh, x_url: `https://x.com/${fh}` });
      } else {
        prev.followers_count = Math.max(prev.followers_count, followers);
        if (prev.display_name.toLowerCase() === fh && String(r.display_name || '').trim()) prev.display_name = String(r.display_name).trim();
        if (roleZh) prev.role_zh = roleZh;
      }
    }
  } catch { /* minimal fixture */ }

  return Array.from(byHandle.values()).sort((a, b) => b.followers_count - a.followers_count || a.handle.localeCompare(b.handle));
}

export function detectFounderBindingCandidate(
  row: FounderBindingRowLike,
  canonicalByDomain: ReadonlyMap<string, FounderBindingRowLike>,
): FounderBindingCandidate | null {
  const handle = String(row.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return null;

  const bio = extractBioFromProfileJson(row.profile_json);
  const textCorpus = [bio, row.one_liner_zh, row.one_liner_en].filter(Boolean).join('\n');
  const { role, roleZh } = inferFounderRole(textCorpus);

  // Path 1: AI structured entity_kind = 'founder_personal' + affiliated_project_handle
  const explicitAff = extractHandleString(row.affiliated_project_handle);
  if (String(row.entity_kind || '').trim().toLowerCase() === 'founder_personal' && explicitAff && explicitAff !== handle) {
    return { founderHandle: handle, officialHandle: explicitAff, source: 'ai_structured', role, roleZh };
  }

  // Path 2: Explicit Bio / one_liner_zh founder mention of @official_handle
  if (!OFFICIAL_HANDLE_RE.test(handle)) {
    for (const re of EXPLICIT_FOUNDER_REF_RES) {
      const m = textCorpus.match(re);
      const ref = extractHandleString(m?.[1]);
      if (ref && ref !== handle && !HARD_INFRA_HANDLES.has(ref)) {
        return { founderHandle: handle, officialHandle: ref, source: 'bio_explicit', role, roleZh };
      }
    }
  }

  // Path 3: Shared independent root domain with a canonical official project
  const rootDom = extractIndependentRootDomain(handle, row.website_url, row.canonical_root_domain);
  if (rootDom) {
    const canonical = canonicalByDomain.get(rootDom);
    const canonHandle = canonical ? String(canonical.handle || '').trim().toLowerCase() : '';
    if (canonical && canonHandle && canonHandle !== handle) {
      const selfLooksPersonal = PERSONAL_CUE_RE.test(textCorpus) || PERSONAL_HANDLE_RE.test(handle);
      const canonLooksOfficial = OFFICIAL_HANDLE_RE.test(canonHandle) || !PERSONAL_HANDLE_RE.test(canonHandle);
      if (selfLooksPersonal && canonLooksOfficial) {
        return { founderHandle: handle, officialHandle: canonHandle, source: 'shared_root_domain', role, roleZh };
      }
    }
  }

  return null;
}

/**
 * Idempotently binds a founder personal account to its canonical official project:
 * 1. Marks founder row `entity_kind = 'founder_personal'`, `affiliated_project_handle`, `dropped/REJECT`
 *    while preserving `display_name`/`followers`/`profile_json`.
 * 2. Backfills missing official `website_url`, upserts `project_team_members`, and dispatches
 *    `priority = 94` deep research if official is still a generic template profile.
 * 3. If official handle is not yet in DB, seeds a minimal `observation/PENDING` stub & enqueues discovery.
 */
export function bindFounderToOfficialProject(
  intelDb: DatabaseSync,
  input: {
    founderRow: FounderBindingRowLike;
    officialHandle: string;
    role?: ProjectTeamRole;
    source?: string;
    nowIso?: string;
  },
): BindFounderResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const founderHandle = String(input.founderRow.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const officialHandle = extractHandleString(input.officialHandle) || String(input.officialHandle || '').trim().replace(/^@+/, '').toLowerCase();

  if (!founderHandle || !officialHandle || founderHandle === officialHandle) {
    return { bound: false, founder_handle: founderHandle, official_handle: officialHandle, official_existed: false, website_backfilled: false, task_enqueued: false, task_id: null, task_priority: null };
  }

  const cols = new Set(
    (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
      .map((c) => String(c.name || '').toLowerCase()),
  );
  const setParts = [
    `pool_tier = 'dropped'`,
    `grade = 'REJECT'`,
    `updated_at = ?`,
  ];
  const params: Array<string | number> = [nowIso];
  if (cols.has('entity_kind')) { setParts.push(`entity_kind = 'founder_personal'`); }
  if (cols.has('affiliated_project_handle')) { setParts.push(`affiliated_project_handle = ?`); params.push(officialHandle); }
  if (cols.has('pool_level')) { setParts.push(`pool_level = 0`); }
  if (cols.has('pool_reason_zh')) { setParts.push(`pool_reason_zh = ?`); params.push(`创始人个人号已归并绑定至官方主号 @${officialHandle}`); }
  if (cols.has('pool_reason_en')) { setParts.push(`pool_reason_en = ?`); params.push(`Founder personal handle bound to official @${officialHandle}`); }
  params.push(founderHandle);
  intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE LOWER(handle) = ?`).run(...params);

  const founderBio = extractBioFromProfileJson(input.founderRow.profile_json);
  const founderFollowers = Math.max(0, Number(input.founderRow.current_followers ?? input.founderRow.first_seen_followers ?? 0) || 0);
  const founderSite = sanitizeProjectWebsiteUrl(String(input.founderRow.website_url || '').trim());
  const founderRootDom = extractIndependentRootDomain(founderHandle, founderSite, input.founderRow.canonical_root_domain);

  const officialRow = intelDb
    .prepare(`SELECT handle, pool_tier, grade, chain_slug, website_url, canonical_root_domain, one_liner_zh, one_liner_en FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
    .get(officialHandle) as Record<string, unknown> | undefined;

  let websiteBackfilled = false;
  let taskEnqueued = false;
  let taskId: string | null = null;
  let taskPriority: number | null = null;

  if (officialRow) {
    if (!String(officialRow.website_url || '').trim() && founderSite && founderRootDom) {
      intelDb.prepare(`
        UPDATE projects
        SET website_url = ?, canonical_root_domain = CASE WHEN COALESCE(canonical_root_domain, '') = '' THEN ? ELSE canonical_root_domain END,
            updated_at = ?
        WHERE LOWER(handle) = ?
      `).run(founderSite, founderRootDom, nowIso, officialHandle);
      websiteBackfilled = true;
    }

    const isOfficialTemplate = isGenericTemplateProfile({
      handle: officialHandle,
      one_liner_zh: String(officialRow.one_liner_zh || ''),
      one_liner_en: String(officialRow.one_liner_en || ''),
      grade: String(officialRow.grade || ''),
    });
    if (isOfficialTemplate && String(officialRow.pool_tier || '').toLowerCase() !== 'dropped') {
      const res = enqueueDeduplicatedOfficialTask(intelDb, {
        officialHandle,
        founderHandle,
        chainSlug: String(officialRow.chain_slug || input.founderRow.chain_slug || '').trim().toLowerCase(),
        websiteUrl: founderSite,
        priority: 94,
        taskType: 'founder_bound_official_self_heal',
        createdBy: input.source || 'founder_entity_binding',
        nowIso,
      });
      taskEnqueued = res.enqueued;
      taskId = res.taskId;
      taskPriority = res.enqueued ? 94 : null;
    }
  } else {
    intelDb.prepare(`
      INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, website_url, canonical_root_domain,
        one_liner_zh, one_liner_en, first_discoverer, first_seen_at, version, created_at, updated_at
      ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      officialHandle, officialHandle,
      String(input.founderRow.chain_slug || 'unannounced').trim().toLowerCase() || 'unannounced',
      founderRootDom ? founderSite : '', founderRootDom,
      `@${officialHandle} 由创始人 @${founderHandle} 归并发现，待深度核验。`,
      `@${officialHandle} discovered via founder @${founderHandle}; pending due diligence.`,
      `founder:${founderHandle}`, nowIso, nowIso, nowIso,
    );
    const res = enqueueDeduplicatedOfficialTask(intelDb, {
      officialHandle,
      founderHandle,
      chainSlug: String(input.founderRow.chain_slug || '').trim().toLowerCase(),
      websiteUrl: founderRootDom ? founderSite : '',
      priority: 88,
      taskType: 'founder_entity_redirect',
      createdBy: input.source || 'founder_entity_binding',
      nowIso,
    });
    taskEnqueued = res.enqueued;
    taskId = res.taskId;
    taskPriority = res.enqueued ? 88 : null;
  }

  try {
    new ProjectTeamRepository(intelDb).upsertMember({
      projectHandle: officialHandle,
      personHandle: founderHandle,
      displayName: String(input.founderRow.display_name || founderHandle).trim() || founderHandle,
      role: input.role ?? 'founder',
      bio: founderBio,
      followers: founderFollowers,
      confidence: 88,
      source: input.source || 'founder_entity_binding',
      nowIso,
    });
  } catch { /* minimal fixture */ }

  return {
    bound: true,
    founder_handle: founderHandle,
    official_handle: officialHandle,
    official_existed: Boolean(officialRow),
    website_backfilled: websiteBackfilled,
    task_enqueued: taskEnqueued,
    task_id: taskId,
    task_priority: taskPriority,
  };
}

function enqueueDeduplicatedOfficialTask(
  intelDb: DatabaseSync,
  args: {
    officialHandle: string; founderHandle: string; chainSlug: string; websiteUrl: string;
    priority: number; taskType: string; createdBy: string; nowIso: string;
  },
): { enqueued: boolean; taskId: string | null } {
  try {
    const existing = intelDb
      .prepare(`SELECT id, priority FROM agent_tasks WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst' AND status IN ('queued', 'running') LIMIT 1`)
      .get(args.officialHandle) as { id?: string; priority?: number } | undefined;
    if (existing?.id) {
      if (Number(existing.priority || 0) < args.priority) {
        intelDb.prepare(`UPDATE agent_tasks SET priority = ? WHERE id = ? AND status = 'queued'`).run(args.priority, existing.id);
      }
      return { enqueued: false, taskId: existing.id };
    }
    const taskId = `task_fb_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    intelDb.prepare(`
      INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `).run(
      taskId, args.taskType, args.officialHandle, args.chainSlug, args.priority,
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps), AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({ from_founder_handle: args.founderHandle, website_url: args.websiteUrl }),
      args.createdBy, args.nowIso,
    );
    return { enqueued: true, taskId };
  } catch {
    return { enqueued: false, taskId: null };
  }
}
