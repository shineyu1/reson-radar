/**
 * Mastra Intel-DB Read Tools (`get_project_context`, `search_intel_fts`,
 * `read_chain_patrol_bundle`, `read_chief_board`). Strictly `intel.db` ONLY, trimmed <= 6KB.
 */

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { PINNED_SEED_HANDLES, extractHandleString } from '@reson/core';
import { ChainRosterRepository, searchIntelFts } from '@reson/db';
import { trimToolPayload } from '../payload-trimmer.js';
import { redactError } from '../redaction.js';
import { extractRootDomainForQuery } from '../agents/analyst-correlation.js';
import type { DbToolsDeps } from './db-tools.js';

export function createDbReadMastraTools(deps: DbToolsDeps) {
  const { intelDb, writeGate, collector, nowFn } = deps;

  const getProjectContextTool = createTool({
    id: 'get_project_context',
    description: 'Read existing project row, versioned project_memory, milestones, and endorsement summary from intel.db (<= 6KB).',
    inputSchema: z.object({ handle: z.string().min(1) }),
    execute: async (input) => {
      if (!intelDb) return { ok: false, error_code: 'NO_INTEL_DB', error: 'intel.db is not attached' };
      const handle = extractHandleString(input.handle) || input.handle.trim().toLowerCase();
      try {
        const project = intelDb
          .prepare(
            `SELECT handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, sector_narrative,
                    one_liner_zh, one_liner_en, website_url, canonical_root_domain, github_url, contract_address,
                    tg_channel_url, health_status, confidence, signal_score, current_followers, version, updated_at
             FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
          )
          .get(handle) as Record<string, unknown> | undefined;

        const memory = writeGate?.memoryRepo.getProjectMemory(handle) ?? null;
        const milestones = intelDb
          .prepare(
            `SELECT stage_key, stage_name_zh, stage_name_en, starts_at, ends_at, status, time_label_zh, time_label_en
             FROM project_milestones WHERE LOWER(project_handle) = ? ORDER BY updated_at DESC LIMIT 6`,
          )
          .all(handle) as Array<Record<string, unknown>>;

        const endorseStats = intelDb
          .prepare(
            `SELECT COUNT(*) AS total_edges,
                    SUM(CASE WHEN discovery_mode = 'live_delta' THEN 1 ELSE 0 END) AS live_delta_edges
             FROM endorsement_edges WHERE LOWER(target_handle) = ?`,
          )
          .get(handle) as { total_edges?: number; live_delta_edges?: number } | undefined;

        collector.recordToolCall('get_project_context', true);
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `intel_db:project:${handle}`,
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: project
            ? `DB project @${handle}: pool=${project.pool_tier}, grade=${project.grade}, chain=${project.chain_slug}, memVer=${memory?.version ?? 0}`
            : `DB project @${handle}: not found yet`,
          toolOk: true,
        });

        return trimToolPayload({
          ok: true,
          found: Boolean(project),
          project: project ?? null,
          memory: memory
            ? {
                version: memory.version,
                summaryZh: memory.summaryZh,
                summaryEn: memory.summaryEn,
                updatedByAgent: memory.updatedByAgent,
                updatedAt: memory.updatedAt,
              }
            : null,
          milestones,
          endorsements: {
            totalEdges: Number(endorseStats?.total_edges || 0),
            liveDeltaEdges: Number(endorseStats?.live_delta_edges || 0),
          },
        });
      } catch (err) {
        collector.recordToolCall('get_project_context', false);
        return { ok: false, error_code: 'DB_READ_ERROR', error: redactError(err) };
      }
    },
  });

  const searchIntelFtsTool = createTool({
    id: 'search_intel_fts',
    description: 'Search intel.db FTS5 index across projects, memories, opportunities, and sitreps (<= 6KB).',
    inputSchema: z.object({
      query: z.string().min(1),
      chain_slug: z.string().optional(),
      limit: z.number().int().min(1).max(15).default(8),
    }),
    execute: async (input) => {
      if (!intelDb) return { ok: false, error_code: 'NO_INTEL_DB', hits: [] };
      try {
        const hits = searchIntelFts(intelDb, input.query, { chainSlug: input.chain_slug, limit: input.limit });
        collector.recordToolCall('search_intel_fts', true);
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `intel_fts:${input.query.slice(0, 40)}`,
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `FTS search "${input.query.slice(0, 40)}" returned ${hits.length} hits`,
          toolOk: true,
        });
        return trimToolPayload({ ok: true, count: hits.length, hits });
      } catch (err) {
        collector.recordToolCall('search_intel_fts', false);
        return { ok: false, error_code: 'FTS_ERROR', error: redactError(err), hits: [] };
      }
    },
  });

  const readChainPatrolBundleTool = createTool({
    id: 'read_chain_patrol_bundle',
    description: 'Read chain_rosters, official_anchors, chain projects, entity_links, shill clusters, and blind-spot candidates (<= 6KB).',
    inputSchema: z.object({ chain_slug: z.string().min(1) }),
    execute: async (input) => {
      if (!intelDb) return { ok: false, error_code: 'NO_INTEL_DB' };
      const slug = input.chain_slug.trim().toLowerCase();
      try {
        const roster = new ChainRosterRepository(intelDb).getRoster(slug);
        const projects = intelDb
          .prepare(
            `SELECT handle, display_name, pool_tier, grade, sector_narrative, signal_score, current_followers,
                    website_url, canonical_root_domain, one_liner_zh, one_liner_en
             FROM projects WHERE LOWER(chain_slug) = ?
             ORDER BY signal_score DESC, current_followers DESC LIMIT 12`,
          )
          .all(slug) as Array<Record<string, unknown>>;

        const links = intelDb
          .prepare(
            `SELECT source_handle, target_handle, link_type, confidence FROM entity_links
             WHERE LOWER(source_handle) IN (SELECT LOWER(handle) FROM projects WHERE LOWER(chain_slug) = ?)
                OR LOWER(target_handle) IN (SELECT LOWER(handle) FROM projects WHERE LOWER(chain_slug) = ?)
             ORDER BY updated_at DESC LIMIT 12`,
          )
          .all(slug, slug) as Array<Record<string, unknown>>;

        const shillClusters = intelDb
          .prepare(`SELECT cluster_id, member_handles_json, sample_projects_json, confidence FROM compounding_shill_clusters ORDER BY updated_at DESC LIMIT 5`)
          .all() as Array<Record<string, unknown>>;

        const knownSet = new Set(projects.map((p) => String(p.handle || '').toLowerCase()));
        const rosterBlindSpots = (roster?.l2ProtocolHandles || [])
          .map((h) => h.trim().toLowerCase())
          .filter((h) => h && !knownSet.has(h))
          .slice(0, 6);

        collector.recordToolCall('read_chain_patrol_bundle', true);
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `chain_roster:${slug}`,
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `Loaded chain ${slug}: ${projects.length} projects, ${links.length} links, ${rosterBlindSpots.length} roster gaps`,
          toolOk: true,
        });

        return trimToolPayload({
          ok: true,
          chainSlug: slug,
          roster: roster
            ? {
                displayName: roster.displayName,
                heatTier: roster.heatTier,
                skillFilePath: roster.skillFilePath,
                l1OfficialHandles: roster.l1OfficialHandles.slice(0, 10),
                l2ProtocolHandles: roster.l2ProtocolHandles.slice(0, 15),
                officialAnchors: roster.officialAnchors,
              }
            : null,
          projects,
          entityLinks: links,
          shillClusters,
          rosterBlindSpots,
        });
      } catch (err) {
        collector.recordToolCall('read_chain_patrol_bundle', false);
        return { ok: false, error_code: 'PATROL_READ_ERROR', error: redactError(err) };
      }
    },
  });

  const readChiefBoardTool = createTool({
    id: 'read_chief_board',
    description: 'Inspect agent_tasks, open agent_issues, and degraded compounding_source_scores (respecting pinned_immune=1).',
    inputSchema: z.object({ chain_slug: z.string().optional() }),
    execute: async (input) => {
      if (!intelDb) return { ok: false, error_code: 'NO_INTEL_DB' };
      try {
        const tasks = intelDb
          .prepare(
            `SELECT id, task_type, assigned_role, target_handle, chain_slug, priority, status, error_text, created_at
             FROM agent_tasks WHERE status IN ('queued', 'running', 'failed')
             ORDER BY priority DESC, created_at DESC LIMIT 12`,
          )
          .all() as Array<Record<string, unknown>>;

        const issues = intelDb
          .prepare(
            `SELECT id, severity, source_role, category, project_handle, chain_slug, title, status, created_at
             FROM agent_issues WHERE status = 'open'
             ORDER BY created_at DESC LIMIT 12`,
          )
          .all() as Array<Record<string, unknown>>;

        const scores = intelDb
          .prepare(
            `SELECT handle, pinned_immune, sample_count, early_hits, wilson_lower_95, noise_ratio, status
             FROM compounding_source_scores WHERE noise_ratio >= 0.5 OR status != 'active'
             ORDER BY noise_ratio DESC LIMIT 15`,
          )
          .all() as Array<Record<string, unknown>>;

        const immuneRows = intelDb
          .prepare(
            `SELECT handle FROM smart_accounts
              WHERE pinned_immune = 1
                 OR UPPER(tier) = 'S'
                 OR LOWER(entity_type) IN ('vc_fund', 'chain_official', 'launchpad_exchange')`,
          )
          .all() as Array<{ handle?: string }>;
        const immuneHandles = new Set<string>(PINNED_SEED_HANDLES);
        for (const r of immuneRows) {
          const h = String(r.handle || '').trim().toLowerCase();
          if (h) immuneHandles.add(h);
        }

        const enrichedScores = scores.map((s) => {
          const handle = String(s.handle || '').toLowerCase();
          const isImmune = Number(s.pinned_immune) === 1 || immuneHandles.has(handle);
          return { ...s, pinned_immune: isImmune ? 1 : 0, demotion_forbidden: isImmune };
        });

        collector.recordToolCall('read_chief_board', true);
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `chief_board:${input.chain_slug || 'all'}`,
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `Board snapshot: ${tasks.length} pending/failed tasks, ${issues.length} open issues, ${enrichedScores.length} flagged sources`,
          toolOk: true,
        });

        return trimToolPayload({
          ok: true,
          tasks,
          issues,
          sourceScores: enrichedScores,
          pinnedSeedsCount: PINNED_SEED_HANDLES.size,
        });
      } catch (err) {
        collector.recordToolCall('read_chief_board', false);
        return { ok: false, error_code: 'CHIEF_BOARD_ERROR', error: redactError(err) };
      }
    },
  });

  const queryScoutMentionsTool = createTool({
    id: 'query_scout_mentions',
    description: 'Query historical scout_mentions and matching compounding_shill_clusters by project handle or root domain (<= 6KB).',
    inputSchema: z.object({
      handle: z.string().optional(),
      domain: z.string().optional(),
      limit: z.number().int().min(1).max(20).default(8),
    }),
    execute: async (input) => {
      if (!intelDb) return { ok: false, error_code: 'NO_INTEL_DB', mentions: [] };
      const handle = input.handle ? extractHandleString(input.handle) || input.handle.trim().toLowerCase() : '';
      const domain = input.domain ? extractRootDomainForQuery(input.domain) || input.domain.trim().toLowerCase() : '';
      if (!handle && !domain) return { ok: false, error_code: 'MISSING_QUERY', mentions: [] };
      try {
        let mentions: Array<Record<string, unknown>> = [];
        try {
          if (handle && domain) {
            mentions = intelDb.prepare(
              `SELECT scout_handle, scout_tier, target_handle, mentioned_domain, cashtag, promo_score, tweet_url, tweet_text, posted_at
               FROM scout_mentions WHERE LOWER(target_handle) = ? OR LOWER(mentioned_domain) = ?
               ORDER BY posted_at DESC LIMIT ?`,
            ).all(handle, domain, input.limit) as Array<Record<string, unknown>>;
          } else if (handle) {
            mentions = intelDb.prepare(
              `SELECT scout_handle, scout_tier, target_handle, mentioned_domain, cashtag, promo_score, tweet_url, tweet_text, posted_at
               FROM scout_mentions WHERE LOWER(target_handle) = ? ORDER BY posted_at DESC LIMIT ?`,
            ).all(handle, input.limit) as Array<Record<string, unknown>>;
          } else {
            mentions = intelDb.prepare(
              `SELECT scout_handle, scout_tier, target_handle, mentioned_domain, cashtag, promo_score, tweet_url, tweet_text, posted_at
               FROM scout_mentions WHERE LOWER(mentioned_domain) = ? ORDER BY posted_at DESC LIMIT ?`,
            ).all(domain, input.limit) as Array<Record<string, unknown>>;
          }
        } catch {
          mentions = [];
        }

        const shillClusters: Array<Record<string, unknown>> = [];
        try {
          const rows = intelDb.prepare(
            `SELECT cluster_id, member_handles_json, sample_projects_json, confidence, burst_window_minutes
             FROM compounding_shill_clusters ORDER BY updated_at DESC LIMIT 25`,
          ).all() as Array<Record<string, unknown>>;
          for (const r of rows) {
            const rawJoined = `${String(r.sample_projects_json || '')} ${String(r.member_handles_json || '')}`.toLowerCase();
            if ((handle && rawJoined.includes(`"${handle}"`)) || (domain && rawJoined.includes(`"${domain}"`))) {
              shillClusters.push(r);
              if (shillClusters.length >= 3) break;
            }
          }
        } catch { /* ignore */ }

        collector.recordToolCall('query_scout_mentions', true);
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `scout_mentions:${handle || domain}`,
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `Scout mentions for ${handle ? `@${handle}` : domain}: ${mentions.length} mentions, ${shillClusters.length} shill clusters`,
          toolOk: true,
        });
        return trimToolPayload({ ok: true, count: mentions.length, mentions, shillClusters });
      } catch (err) {
        collector.recordToolCall('query_scout_mentions', false);
        return { ok: false, error_code: 'SCOUT_MENTIONS_ERROR', error: redactError(err), mentions: [] };
      }
    },
  });

  return {
    get_project_context: getProjectContextTool,
    search_intel_fts: searchIntelFtsTool,
    read_chain_patrol_bundle: readChainPatrolBundleTool,
    read_chief_board: readChiefBoardTool,
    query_scout_mentions: queryScoutMentionsTool,
  };
}
