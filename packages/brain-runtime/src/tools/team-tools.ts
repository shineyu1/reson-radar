/**
 * Mastra `discover_project_team` Tool Binding (`@reson/tools` + `@reson/db`).
 * Discovers founders, co-founders, core devs, operators, advisors & creator studios
 * using project bio/tweets + zero-cost local `smart_accounts` bios + optional live X verification,
 * persisting discovered members into `project_team_members` via `ProjectTeamRepository`.
 */

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { extractHandleString } from '@reson/core';
import { ProjectTeamRepository } from '@reson/db';
import { discoverProjectTeam } from '@reson/tools';
import { trimToolPayload } from '../payload-trimmer.js';
import { redactError } from '../redaction.js';
import type { ExternalToolsDeps } from './external-tools.js';

function readProjectBioFromDb(intelDb: ExternalToolsDeps['intelDb'], handle: string): string {
  if (!intelDb) return '';
  try {
    const row = intelDb
      .prepare(`SELECT profile_json FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
      .get(handle) as { profile_json?: string } | undefined;
    if (!row?.profile_json) return '';
    const parsed = JSON.parse(row.profile_json) as Record<string, unknown>;
    return String(parsed.bio ?? parsed.description ?? '').trim();
  } catch {
    return '';
  }
}

function queryMatchingSmartBios(
  intelDb: ExternalToolsDeps['intelDb'],
  handle: string,
): Array<{ handle: string; displayName?: string; bio?: string; followers?: number; entityType?: string }> {
  if (!intelDb) return [];
  try {
    const rows = intelDb
      .prepare(
        `SELECT handle, display_name, bio, followers, entity_type
         FROM smart_accounts
         WHERE LOWER(bio) LIKE ?
         ORDER BY followers DESC
         LIMIT 50`,
      )
      .all(`%@${handle}%`) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      handle: String(r.handle || ''),
      displayName: String(r.display_name || ''),
      bio: String(r.bio || ''),
      followers: Number(r.followers || 0),
      entityType: String(r.entity_type || ''),
    }));
  } catch {
    return [];
  }
}

export function createTeamDiscoveryMastraTool(deps: ExternalToolsDeps) {
  const { config, gateway, intelDb, collector, xFetcher, dryRun } = deps;

  return createTool({
    id: 'discover_project_team',
    description:
      'Discover project founders, co-founders, core devs, operators/BD, advisors & creator studios from project bio/tweets, local smart_accounts bios, and live reciprocal X profile verification (trimmed <= 6KB).',
    inputSchema: z.object({
      project_handle: z.string().min(1),
      project_bio: z.string().optional(),
      project_tweets: z
        .array(z.object({ text: z.string(), url: z.string().optional() }))
        .max(12)
        .optional(),
      verify_top_n: z.number().int().min(0).max(5).default(2),
    }),
    execute: async (input) => {
      const cleanHandle =
        extractHandleString(input.project_handle) || input.project_handle.trim().replace(/^@+/, '').toLowerCase();
      if (!cleanHandle) {
        return { ok: false, error_code: 'INVALID_HANDLE', error: 'Valid project_handle required' };
      }

      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const projectBio = input.project_bio?.trim() || readProjectBioFromDb(intelDb, cleanHandle);
        const smartAccountBios = queryMatchingSmartBios(intelDb, cleanHandle);
        const nowMs = config.nowFn();
        const nowIso = new Date(nowMs).toISOString();

        const res = await discoverProjectTeam({
          projectHandle: cleanHandle,
          projectBio,
          projectTweets: input.project_tweets,
          smartAccountBios,
          xFetcher,
          verifyTopN: input.verify_top_n,
          nowMs,
        });

        collector.recordToolCall('discover_project_team', res.ok);
        if (!res.ok) {
          return trimToolPayload({ ok: false, error_code: res.error_code, error: redactError(res.error) });
        }

        collector.addToolRefs(res.evidence_ref);
        let persistedCount = 0;

        if (!dryRun && intelDb && res.data.members.length > 0) {
          const teamRepo = new ProjectTeamRepository(intelDb);
          const persisted = teamRepo.upsertMembers(
            res.data.members.map((m) => ({
              projectHandle: cleanHandle,
              personHandle: m.handle,
              displayName: m.displayName,
              role: m.role,
              roleLabelZh: m.roleLabelZh,
              roleLabelEn: m.roleLabelEn,
              bio: m.bio,
              followers: m.followers,
              confidence: m.confidence,
              bidirectionalVerified: m.bidirectionalVerified,
              source: m.source,
              evidenceUrl: m.evidenceUrl,
              nowIso,
            })),
          );
          persistedCount = persisted.length;
        }

        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `team_discovery:${cleanHandle}`,
          capturedAt: nowIso,
          excerpt: `Discovered ${res.data.members.length} team members (${res.data.liveVerifiedCount} live verified, ${persistedCount} saved) for @${cleanHandle}`,
          toolOk: true,
        });

        return trimToolPayload({
          ok: true,
          projectHandle: cleanHandle,
          membersCount: res.data.members.length,
          scannedSmartBios: res.data.scannedSmartBios,
          liveVerifiedCount: res.data.liveVerifiedCount,
          persistedCount,
          members: res.data.members.slice(0, 10).map((m) => ({
            handle: m.handle,
            displayName: m.displayName,
            role: m.role,
            roleLabelZh: m.roleLabelZh,
            roleLabelEn: m.roleLabelEn,
            followers: m.followers,
            confidence: m.confidence,
            bidirectionalVerified: m.bidirectionalVerified,
            source: m.source,
            evidenceUrl: m.evidenceUrl,
            bio: m.bio.slice(0, 180),
          })),
        });
      } catch (err) {
        collector.recordToolCall('discover_project_team', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });
}
