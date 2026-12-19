/**
 * Wave 18 — Universal Foolproof Project Search & Copy-Paste Normalization (`<160L`).
 * Handles `@handle`, `＠handle`, `@@Handle`, X/Twitter profile & tweet URLs, website URLs,
 * and mixed copy-paste (`"OpenHype @openhypecom"`), boosting exact-handle matches to #1.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  normalizeUserSearchQuery,
  sanitizeUserFacingText,
  type NormalizedUserSearchQuery,
} from '@reson/core';
import { UserProjectStateRepository, searchIntelFts } from '@reson/db';
import { resolveDisplaySignalScore, sanitizeCostBreakdownForProject } from './copy-hygiene.js';
import { extractHeavyweightFields } from './heavyweights-presenter.js';
import { evaluateProjectPaywall, stripProjectItemForFreePaywall } from './paywall.js';
import { resolveProjectCanonicalChain, type CanonicalChainInfo } from './project-detail-helpers.js';
import { getProjectDetailProjected, listProjectsWithFilters } from './project-presenter.js';
import { loadLiveEndorsementsByHandles, projectUserStateDto, safeJsonParse, sanitizeEndorsementsSummary } from './tracking-export.js';
import type { ProjectRow } from './project-types.js';

export function matchesNormalizedProjectSearch(
  row: ProjectRow,
  chainInfo: CanonicalChainInfo | null,
  parsed: NormalizedUserSearchQuery,
  extraHay = '',
): boolean {
  if (!parsed.normalizedQuery && !parsed.extractedHandle && !parsed.extractedDomain) return true;
  const hLower = String(row.handle || '').trim().toLowerCase();
  const rootDom = String(row.canonical_root_domain || '').trim().toLowerCase().replace(/^www\./, '');
  const websiteLower = String(row.website_url || '').trim().toLowerCase();

  if (parsed.extractedHandle && (hLower === parsed.extractedHandle || hLower.includes(parsed.extractedHandle))) {
    return true;
  }
  if (
    parsed.extractedDomain &&
    ((rootDom && (rootDom === parsed.extractedDomain || rootDom.endsWith(`.${parsed.extractedDomain}`) || parsed.extractedDomain.endsWith(`.${rootDom}`))) ||
      (websiteLower && websiteLower.includes(parsed.extractedDomain)))
  ) {
    return true;
  }

  const hay = `${hLower} @${hLower} ${row.display_name || ''} ${chainInfo?.slug || row.chain_slug || ''} ${chainInfo?.name || row.chain_label || ''} ${row.sector_narrative || ''} ${websiteLower} ${rootDom} ${row.one_liner_zh || ''} ${row.one_liner_en || ''} ${extraHay}`.toLowerCase();
  if (parsed.normalizedQuery && hay.includes(parsed.normalizedQuery)) return true;
  if (parsed.tokens.length > 0 && parsed.tokens.every((t) => hay.includes(t))) return true;
  return false;
}

function buildFallbackSearchItem(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  row: ProjectRow,
  opts: { lang: 'zh' | 'en'; isPro: boolean; userId: string | null; nowMs: number },
): Record<string, unknown> {
  const isEn = opts.lang === 'en';
  const chainInfo = resolveProjectCanonicalChain(row);
  const costObj = safeJsonParse<Record<string, unknown>>(row.cost_breakdown_json, {});
  const costTier = String(costObj.tier || 'unknown');
  const endorsements =
    loadLiveEndorsementsByHandles(intelDb, [row]).get(row.handle.toLowerCase()) ??
    sanitizeEndorsementsSummary(row.endorsement_summary_json);
  const paywall = evaluateProjectPaywall(
    {
      first_seen_at: row.first_seen_at, created_at: row.created_at, grade: row.grade,
      pool_tier: row.pool_tier, followers: row.current_followers, first_seen_followers: row.first_seen_followers,
    },
    { isPro: opts.isPro, nowMs: opts.nowMs },
  );
  if (paywall.locked) {
    return stripProjectItemForFreePaywall(
      {
        chain: chainInfo?.slug || row.chain_slug, grade: row.grade, pool_tier: row.pool_tier,
        opportunity_type: row.opportunity_kind, cost_tier: costTier, followers: row.current_followers,
        first_seen_followers: row.first_seen_followers, first_seen_at: row.first_seen_at,
        latest_activity_at: row.updated_at || row.first_seen_at, sector_narrative: row.sector_narrative,
      },
      {
        lang: opts.lang, smartEndorserCount: endorsements.total, institutionalCount: endorsements.institutional_count,
        availableForFreeAt: paywall.available_for_free_at || new Date(opts.nowMs + 48 * 3600_000).toISOString(),
        indexHint: 0,
      },
    ) as unknown as Record<string, unknown>;
  }
  const userState = opts.userId ? new UserProjectStateRepository(appDb).getByUserAndHandle(opts.userId, row.handle) : null;
  const followersNum = row.current_followers ?? row.first_seen_followers ?? 0;
  return {
    handle: row.handle, project_handle: row.handle, display_name: row.display_name || row.handle,
    avatar_url: row.avatar_url || '', grade: row.grade, pool_tier: row.pool_tier,
    chain: chainInfo?.slug || row.chain_slug, chain_label: chainInfo?.name || row.chain_label || row.chain_slug,
    opportunity_type: row.opportunity_kind, cost_tier: costTier,
    cost_breakdown: sanitizeCostBreakdownForProject(costObj, row.how_to_play_zh || ''),
    sector_narrative: row.sector_narrative, mechanism_type: row.mechanism_type,
    one_liner: sanitizeUserFacingText(isEn ? (row.one_liner_en || row.one_liner_zh) : row.one_liner_zh, { lang: opts.lang }),
    website_url: row.website_url || '', twitter_url: `https://x.com/${row.handle}`,
    endorsements, signal_score: resolveDisplaySignalScore(row.signal_score, row.grade),
    followers: followersNum, followers_count: followersNum, first_seen_followers: row.first_seen_followers ?? 0,
    first_seen_at: row.first_seen_at, latest_activity_at: row.updated_at || row.first_seen_at,
    funding_verification_status: row.funding_verification_status,
    ...extractHeavyweightFields(row),
    user_state: projectUserStateDto(userState), paywall_locked: false, locked_meta: null,
  };
}

export function searchProjectsUniversal(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { q: string; limit: number; lang: 'zh' | 'en'; isPro: boolean; userId: string | null; nowMs: number },
) {
  const parsed = normalizeUserSearchQuery(opts.q);
  if (!parsed.normalizedQuery && !parsed.extractedHandle && !parsed.extractedDomain) {
    return { query: '', normalized_query: '', projects: [], fts_hits: [] };
  }

  const projectsRes = listProjectsWithFilters(appDb, intelDb, {
    tab: 'all', q: opts.q, limit: opts.limit, lang: opts.lang, isPro: opts.isPro, userId: opts.userId, nowMs: opts.nowMs,
  });

  const mergedProjects: Array<Record<string, unknown>> = [...(projectsRes.items as unknown as Array<Record<string, unknown>>)];
  const seenHandles = new Set(mergedProjects.map((i) => String(i.handle || '').toLowerCase()).filter(Boolean));

  if (mergedProjects.length < opts.limit) {
    const obsRes = listProjectsWithFilters(appDb, intelDb, {
      tab: 'all', pool: 'observation', q: opts.q, limit: opts.limit - mergedProjects.length,
      lang: opts.lang, isPro: opts.isPro, userId: opts.userId, nowMs: opts.nowMs,
    });
    for (const item of obsRes.items as unknown as Array<Record<string, unknown>>) {
      const h = String(item.handle || '').toLowerCase();
      if (h && seenHandles.has(h)) continue;
      if (h) seenHandles.add(h);
      mergedProjects.push(item);
      if (mergedProjects.length >= opts.limit) break;
    }
  }

  // Exact-handle lookup (featured/tracked/observation/parked, non-dropped/non-REJECT) & boost to #1
  const exactHandle =
    parsed.extractedHandle || (/^[a-z0-9_]{1,30}$/.test(parsed.normalizedQuery) ? parsed.normalizedQuery : '');
  if (exactHandle) {
    const existingIdx = mergedProjects.findIndex((i) => String(i.handle || '').toLowerCase() === exactHandle);
    if (existingIdx > 0) {
      const [exactItem] = mergedProjects.splice(existingIdx, 1);
      if (exactItem) mergedProjects.unshift(exactItem);
    } else if (existingIdx === -1) {
      const exactRow = intelDb.prepare(
        `SELECT * FROM projects
         WHERE LOWER(handle) = ? AND LOWER(COALESCE(pool_tier, '')) != 'dropped' AND UPPER(COALESCE(grade, '')) != 'REJECT'
         LIMIT 1`,
      ).get(exactHandle) as unknown as ProjectRow | undefined;
      if (exactRow) {
        mergedProjects.unshift(buildFallbackSearchItem(appDb, intelDb, exactRow, opts));
        if (mergedProjects.length > opts.limit) mergedProjects.pop();
      }
    }
  }

  const lockedHandles = new Set(mergedProjects.filter((i) => i.paywall_locked).map((i) => String(i.handle || '')));
  const ftsQuery = (parsed.normalizedQuery || parsed.extractedHandle || parsed.extractedDomain).replace(/[@＠:"*()]/g, ' ').trim();
  const rawHits = ftsQuery ? searchIntelFts(intelDb, ftsQuery, { limit: opts.limit }) : [];
  const safeHits = opts.isPro
    ? rawHits
    : rawHits.filter((h) => {
        if (lockedHandles.has(h.projectHandle)) return false;
        const proj = intelDb
          .prepare(`SELECT first_seen_at, grade, pool_tier, first_seen_followers FROM projects WHERE handle = ?`)
          .get(h.projectHandle) as Record<string, unknown> | undefined;
        if (!proj) return true;
        const res = getProjectDetailProjected(appDb, intelDb, h.projectHandle, {
          lang: opts.lang, isPro: false, userId: opts.userId, nowMs: opts.nowMs,
        });
        return Boolean(res && !res.locked);
      });

  return { query: parsed.rawTrimmed, normalized_query: parsed.normalizedQuery, projects: mergedProjects, fts_hits: safeHits };
}
