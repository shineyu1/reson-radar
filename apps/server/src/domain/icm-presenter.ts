/**
 * Wave 19 — Sustainable Official-X ICM Presenter & Shared Wave 19 Project Extras (<240L).
 * Lists qualified Official-X ICM/Meme projects with inbound elite followers, rename forensics,
 * and verified one-click quick trade deep-links (GMGN / OKX DEX / fomo).
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  buildQuickTradeLinks, normalizeUserSearchQuery, sanitizeUserFacingText, type QuickTradeLink,
} from '@reson/core';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import { evaluateSustainableOfficialIcm, type InboundEliteHit } from '@reson/tools';
import { evaluateUrgent48hProject, type CalendarMilestoneLike } from './calendar-utils.js';
import { resolveDisplaySignalScore, sanitizeCostBreakdownForProject } from './copy-hygiene.js';
import {
  buildDiscoverChainFacets, loadLatestSignalsByHandles, normalizeCanonicalChain, selectNextMilestoneForProject,
} from './project-detail-helpers.js';
import { buildWave13CardExtras, computeWave13RowFlags, loadWave13ListContext } from './project-discover-wave13.js';
import { extractHeavyweightFields } from './heavyweights-presenter.js';
import { matchesNormalizedProjectSearch } from './project-search.js';
import { loadLiveEndorsementsByHandles, projectUserStateDto, safeJsonParse, sanitizeEndorsementsSummary } from './tracking-export.js';
import { hasFreshBoundedMilestone } from './project-playing-now.js';
import type { ProjectRow } from './project-types.js';

export interface IcmListQuery {
  chain?: string; sort?: string; q?: string; skipped?: boolean;
  limit?: number; offset?: number; lang: 'zh' | 'en';
  isPro: boolean; userId: string | null; nowMs?: number;
  env?: Record<string, string | undefined>;
}

export interface Wave19ProjectExtrasDto {
  cashtag: string; contract_address: string; contract_chain: string;
  is_official_icm: boolean; inbound_elites: InboundEliteHit[];
  rename_history: Array<Record<string, unknown>>; trade_links: QuickTradeLink[];
}

export function parseInboundElitesJson(raw: string | null | undefined): InboundEliteHit[] {
  const parsed = safeJsonParse<unknown>(raw || '[]', []);
  return Array.isArray(parsed) ? parsed.filter((x): x is InboundEliteHit => Boolean(x && typeof x === 'object' && !Array.isArray(x))) : [];
}

export function parseRenameHistoryJson(raw: string | null | undefined): Array<Record<string, unknown>> {
  const parsed = safeJsonParse<unknown>(raw || '[]', []);
  return Array.isArray(parsed) ? parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x))) : [];
}

export function extractWave19ProjectExtras(row: ProjectRow, env?: Record<string, string | undefined>): Wave19ProjectExtrasDto {
  const cashtag = String(row.cashtag || '').trim();
  const contractAddress = String(row.contract_address || '').trim();
  const contractChain = String(row.contract_chain || '').trim();
  return {
    cashtag,
    contract_address: contractAddress,
    contract_chain: contractChain,
    is_official_icm: Number(row.is_official_icm || 0) === 1,
    inbound_elites: parseInboundElitesJson(row.inbound_elites_json),
    rename_history: parseRenameHistoryJson(row.rename_history_json),
    trade_links: buildQuickTradeLinks({ contractAddress, chainSlug: contractChain || row.chain_slug, cashtag, env }),
  };
}

export function listOfficialIcmProjects(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  query: IcmListQuery,
) {
  const nowMs = query.nowMs ?? Date.now();
  const isEn = query.lang === 'en';
  const rows = intelDb.prepare(`
    SELECT * FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) != 'dropped'
      AND UPPER(COALESCE(grade, '')) != 'REJECT'
    ORDER BY signal_score DESC, updated_at DESC
    LIMIT 2000
  `).all() as unknown as ProjectRow[];

  const w13Ctx = loadWave13ListContext(intelDb, nowMs);
  const userStateMap = new Map<string, UserProjectStateRecord>();
  if (query.userId) {
    for (const s of new UserProjectStateRepository(appDb).listByUser(query.userId)) {
      userStateMap.set(s.projectHandle.toLowerCase(), s);
    }
  }

  const msByHandle = new Map<string, CalendarMilestoneLike[]>();
  const msRows = intelDb.prepare(`SELECT * FROM project_milestones WHERE status != 'ended'`).all() as unknown as Array<
    CalendarMilestoneLike & { project_handle: string }
  >;
  for (const m of msRows) {
    const h = String(m.project_handle || '').toLowerCase();
    const list = msByHandle.get(h) ?? [];
    list.push(m);
    msByHandle.set(h, list);
  }

  const qualified: Array<{
    row: ProjectRow; userState: UserProjectStateRecord | null;
    urgentEval: ReturnType<typeof evaluateUrgent48hProject>; costTier: string; costObj: Record<string, unknown>;
    chainInfo: ReturnType<typeof normalizeCanonicalChain>; flags: ReturnType<typeof computeWave13RowFlags>;
    hwFields: ReturnType<typeof extractHeavyweightFields>; extras: Wave19ProjectExtrasDto;
    icmScore: number; icmReasonZh: string;
  }> = [];

  for (const p of rows) {
    const h = p.handle.toLowerCase();
    const userState = userStateMap.get(h) ?? null;
    const isSkipped = userState?.workState === 'skipped';
    if (query.skipped) { if (!isSkipped) continue; } else if (isSkipped) { continue; }

    const extras = extractWave19ProjectExtras(p, query.env);
    const smartCount = Math.max(
      w13Ctx.totalSmartMap.get(h) ?? 0,
      Number(safeJsonParse<Record<string, unknown>>(p.endorsement_summary_json, {}).total || 0),
    );
    const icmEval = evaluateSustainableOfficialIcm({
      handle: p.handle, poolTier: p.pool_tier, grade: p.grade, tokenStatus: p.token_status,
      contractAddress: extras.contract_address, cashtag: extras.cashtag,
      websiteUrl: p.website_url, githubUrl: p.github_url,
      smartBackingCount: smartCount, inboundEliteCount: extras.inbound_elites.length,
      followers: p.current_followers ?? p.first_seen_followers, oneLinerZh: p.one_liner_zh,
    });
    if (!extras.is_official_icm && !icmEval.eligible) continue;

    const icmScore = icmEval.eligible
      ? icmEval.icmScore
      : Math.max(40, Math.min(95, Number(p.signal_score || 55)));
    const milestones = msByHandle.get(h) ?? [];
    const urgentEval = evaluateUrgent48hProject(
      { handle: p.handle, pool_tier: p.pool_tier, grade: p.grade, stage: p.stage, window_text: p.window_text_zh, one_liner: p.one_liner_zh },
      nowMs, milestones,
    );
    const costObj = safeJsonParse<Record<string, unknown>>(p.cost_breakdown_json, {});
    const costTier = String(costObj.tier || 'unknown');
    const chainInfo = normalizeCanonicalChain(extras.contract_chain || p.chain_slug, p.chain_label);
    const hasActiveMilestone = hasFreshBoundedMilestone(milestones, nowMs);
    const flags = computeWave13RowFlags(p, userState, w13Ctx, nowMs, {
      isUrgent48h: urgentEval.isUrgent48h, hasActiveMilestone,
    });
    qualified.push({
      row: p, userState, urgentEval, costTier, costObj, chainInfo, flags,
      hwFields: extractHeavyweightFields(p), extras, icmScore, icmReasonZh: icmEval.reasonZh,
    });
  }

  const chainFacets = buildDiscoverChainFacets(qualified);
  const parsedQ = normalizeUserSearchQuery(query.q);
  const chainRaw = String(query.chain || 'all').trim().toLowerCase();
  const chainFilter = chainRaw && chainRaw !== 'all' ? (normalizeCanonicalChain(chainRaw, chainRaw)?.slug || chainRaw) : '';

  const filtered = qualified.filter((e) => {
    const slug = e.chainInfo?.slug || String(e.extras.contract_chain || e.row.chain_slug || '').toLowerCase();
    if (chainFilter && slug !== chainFilter) return false;
    const eliteHay = e.extras.inbound_elites.map((x) => `${x.handle || ''} ${x.badgeZh || ''} ${(x.credentials || []).join(' ')}`).join(' ');
    const extraHay = `${e.extras.cashtag} ${e.extras.contract_address} ${eliteHay}`;
    return matchesNormalizedProjectSearch(e.row, e.chainInfo, parsedQ, extraHay);
  });

  const sortMode = String(query.sort || 'icm_score').trim().toLowerCase();
  filtered.sort((a, b) => {
    if (sortMode === 'latest') {
      if (b.flags.latestUpdateMs !== a.flags.latestUpdateMs) return b.flags.latestUpdateMs - a.flags.latestUpdateMs;
    } else if (sortMode === 'followers') {
      const fd = Number(b.row.current_followers ?? 0) - Number(a.row.current_followers ?? 0);
      if (fd !== 0) return fd;
    }
    if (b.icmScore !== a.icmScore) return b.icmScore - a.icmScore;
    if (b.extras.inbound_elites.length !== a.extras.inbound_elites.length) {
      return b.extras.inbound_elites.length - a.extras.inbound_elites.length;
    }
    return Number(b.row.signal_score || 0) - Number(a.row.signal_score || 0);
  });

  const offset = Math.max(0, Number(query.offset || 0));
  const limit = Math.min(200, Math.max(1, Number(query.limit || 60)));
  const page = filtered.slice(offset, offset + limit);
  const latestSignalMap = loadLatestSignalsByHandles(intelDb, page.map((e) => e.row.handle));
  const liveEndorsementsMap = loadLiveEndorsementsByHandles(intelDb, page.map((e) => e.row));

  const items = page.map(({ row, userState, urgentEval, costTier, costObj, chainInfo, flags, hwFields, extras, icmScore, icmReasonZh }) => {
    const hLower = row.handle.toLowerCase();
    const endorsements = liveEndorsementsMap.get(hLower) ?? sanitizeEndorsementsSummary(row.endorsement_summary_json);
    const latestSig = latestSignalMap.get(hLower) ?? null;
    const ctxSigMs = w13Ctx.latestSignalAtMap.get(hLower) ?? 0;
    const trueActivityAt = latestSig?.occurred_at || (ctxSigMs > 0 ? new Date(ctxSigMs).toISOString() : '') || row.last_rewake_at || row.first_seen_at || row.updated_at;
    const oneLiner = sanitizeUserFacingText(isEn ? (row.one_liner_en || row.one_liner_zh) : row.one_liner_zh, { lang: query.lang });
    const windowText = sanitizeUserFacingText(isEn ? (row.window_text_en || row.window_text_zh) : row.window_text_zh, { lang: query.lang });
    const projMilestones = (msByHandle.get(hLower) ?? []) as Array<CalendarMilestoneLike & Record<string, unknown>>;
    const followersNum = row.current_followers ?? row.first_seen_followers ?? 0;

    return {
      handle: row.handle, project_handle: row.handle, display_name: row.display_name || row.handle,
      avatar_url: row.avatar_url || '', grade: row.grade, pool_tier: row.pool_tier,
      chain: chainInfo?.slug || extras.contract_chain || row.chain_slug,
      chain_label: chainInfo?.name || row.chain_label || extras.contract_chain || row.chain_slug,
      opportunity_type: row.opportunity_kind, cost_tier: costTier,
      cost_breakdown: sanitizeCostBreakdownForProject(costObj, row.how_to_play_zh || ''),
      sector_narrative: row.sector_narrative, mechanism_type: row.mechanism_type,
      one_liner: oneLiner, website_url: row.website_url || '', twitter_url: `https://x.com/${row.handle}`,
      anchor: {
        kind: urgentEval.isUrgent48h ? 'window' : 'stage',
        label: urgentEval.isUrgent48h ? (windowText || (isEn ? 'Within 48h' : '48h 急单')) : (windowText || row.stage || (isEn ? 'Official ICM' : '官推异动')),
        urgent: urgentEval.isUrgent48h,
      },
      endorsements, signal_score: resolveDisplaySignalScore(row.signal_score, row.grade),
      followers: followersNum, followers_count: followersNum, first_seen_followers: row.first_seen_followers ?? 0,
      followers_24h_delta: row.followers_24h_delta, followers_24h_pct: row.followers_24h_pct,
      first_seen_at: row.first_seen_at, latest_activity_at: trueActivityAt, latest_signal: latestSig,
      next_milestone: selectNextMilestoneForProject(projMilestones, nowMs),
      veto_badges: safeJsonParse<unknown>(row.veto_badges_json, {}),
      domain_verification: safeJsonParse<unknown>(row.domain_verification_json, null),
      security_alert: safeJsonParse<unknown>(row.security_alert_json, null),
      funding_verification_status: row.funding_verification_status,
      ...hwFields, ...extras, is_official_icm: true, icm_score: icmScore, icm_reason_zh: icmReasonZh,
      ...buildWave13CardExtras(row, costObj, flags, isEn),
      user_state: projectUserStateDto(userState), paywall_locked: false, locked_meta: null,
    };
  });

  return {
    items, total: filtered.length, offset, limit, has_more: offset + page.length < filtered.length,
    chains: chainFacets,
  };
}
