/**
 * Founder & Core Team Enrichment Job (`founder_team_enrich`).
 * - Pass 1 (0 API cost local mine): Scans `tracked`/`featured` project bios + `smart_accounts` bios
 *   via `discoverProjectTeam({ verifyTopN: 0 })` -> persists into `project_team_members`.
 * - Pass 2 (optional live X reciprocal verification when `enableLiveX=true`): Picks up to
 *   `maxLiveProjects` `tracked`/`featured` projects with 0 or unverified team members and verifies
 *   top candidates via `XFetcher` inside isolated per-project `try/catch`.
 * - Pass 3 (Serial Founder Cross-Links): Queries `teamRepo.findSerialFounders(2)`, upserts
 *   `same_founder` rows into `entity_links` between sibling projects, and syncs `compounding_founder_graph`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '@reson/core';
import { ProjectTeamRepository, type UpsertTeamMemberInput } from '@reson/db';
import { getSharedXFetcher, discoverProjectTeam } from '@reson/tools';
import type { EnvMap } from '../middleware/client-ip.js';
import { syncFounderGraphFromTeamMembers } from './compounding-jobs.js';

export interface FounderTeamEnrichDeps {
  intelDb: DatabaseSync;
  env: EnvMap;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxLiveProjects?: number;
  enableLiveX?: boolean;
}

export interface FounderTeamEnrichSummary {
  projects_local_scanned: number;
  local_members_upserted: number;
  projects_live_checked: number;
  live_members_upserted: number;
  serial_founders_found: number;
  same_founder_links_upserted: number;
  founder_graph_synced: number;
  errors: string[];
}

function extractBioFromProfileJson(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    return String(obj.bio || obj.description || '').trim();
  } catch {
    return '';
  }
}

export async function runFounderTeamEnrichOnce(
  deps: FounderTeamEnrichDeps
): Promise<FounderTeamEnrichSummary> {
  const nowFn = deps.nowFn ?? (() => Date.now());
  const nowMs = nowFn();
  const nowIso = new Date(nowMs).toISOString();
  const maxLive = Math.max(0, Math.min(5, deps.maxLiveProjects ?? 3));
  const enableLiveX = Boolean(deps.enableLiveX);
  const teamRepo = new ProjectTeamRepository(deps.intelDb);

  const summary: FounderTeamEnrichSummary = {
    projects_local_scanned: 0,
    local_members_upserted: 0,
    projects_live_checked: 0,
    live_members_upserted: 0,
    serial_founders_found: 0,
    same_founder_links_upserted: 0,
    founder_graph_synced: 0,
    errors: [],
  };

  // Load smart account bios containing '@' once (0 API cost)
  const smartAccountBios = (
    deps.intelDb
      .prepare(
        `SELECT handle, display_name, bio, followers, entity_type
         FROM smart_accounts
         WHERE bio LIKE '%@%'
         LIMIT 1000`
      )
      .all() as Array<{
      handle: string;
      display_name?: string;
      bio?: string;
      followers?: number;
      entity_type?: string;
    }>
  ).map((r) => ({
    handle: r.handle,
    displayName: r.display_name || '',
    bio: r.bio || '',
    followers: Number(r.followers || 0),
    entityType: r.entity_type || '',
  }));

  // Pass 1: 0-API-cost local mine across tracked/featured projects
  const projects = deps.intelDb
    .prepare(
      `SELECT handle, pool_tier, profile_json
       FROM projects
       WHERE pool_tier IN ('tracked', 'featured') AND health_status != 'confirmed_gone'
       ORDER BY CASE pool_tier WHEN 'tracked' THEN 0 ELSE 1 END, signal_score DESC
       LIMIT 120`
    )
    .all() as Array<{ handle: string; pool_tier: string; profile_json: string }>;

  for (const proj of projects) {
    try {
      const projectBio = extractBioFromProfileJson(proj.profile_json);
      const res = await discoverProjectTeam({
        projectHandle: proj.handle,
        projectBio,
        smartAccountBios,
        xFetcher: null,
        verifyTopN: 0,
        nowMs,
      });
      summary.projects_local_scanned += 1;
      if (res.ok && res.data && res.data.members.length > 0) {
        const inputs: UpsertTeamMemberInput[] = res.data.members.map((m) => ({
          projectHandle: proj.handle,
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
        }));
        teamRepo.upsertMembers(inputs);
        summary.local_members_upserted += inputs.length;
      }
    } catch (err) {
      summary.errors.push(redactSecrets(`local:${proj.handle}:${String((err as Error)?.message || err).slice(0, 100)}`));
    }
  }

  // Pass 2: Optional live X reciprocal verification for projects lacking verified team members
  if (enableLiveX && maxLive > 0) {
    const liveCandidates = deps.intelDb
      .prepare(
        `SELECT p.handle, p.profile_json
         FROM projects p
         WHERE p.pool_tier IN ('tracked', 'featured')
           AND p.health_status != 'confirmed_gone'
           AND NOT EXISTS (
             SELECT 1 FROM project_team_members m
             WHERE m.project_handle = p.handle AND m.bidirectional_verified = 1
           )
         ORDER BY CASE p.pool_tier WHEN 'tracked' THEN 0 ELSE 1 END, p.signal_score DESC
         LIMIT ?`
      )
      .all(maxLive) as Array<{ handle: string; profile_json: string }>;

    if (liveCandidates.length > 0) {
      const xFetcher = getSharedXFetcher({
        env: deps.env,
        timeoutMs: 10_000,
        fetchFn: deps.fetchFn,
        nowFn,
      });

      for (const proj of liveCandidates) {
        try {
          let projectBio = extractBioFromProfileJson(proj.profile_json);
          if (!projectBio) {
            const prof = await xFetcher.fetchProfile(proj.handle);
            if (prof.ok && prof.data?.profile?.bio) {
              projectBio = prof.data.profile.bio;
            }
          }
          const res = await discoverProjectTeam({
            projectHandle: proj.handle,
            projectBio,
            smartAccountBios,
            xFetcher,
            verifyTopN: 2,
            nowMs,
          });
          summary.projects_live_checked += 1;
          if (res.ok && res.data && res.data.members.length > 0) {
            const inputs: UpsertTeamMemberInput[] = res.data.members.map((m) => ({
              projectHandle: proj.handle,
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
            }));
            teamRepo.upsertMembers(inputs);
            summary.live_members_upserted += inputs.length;
          }
        } catch (err) {
          summary.errors.push(redactSecrets(`live:${proj.handle}:${String((err as Error)?.message || err).slice(0, 100)}`));
        }
      }
    }
  }

  // Pass 3: Serial Founder Cross-Links (`entity_links` same_founder + `compounding_founder_graph`)
  const serialFounders = teamRepo.findSerialFounders(2);
  summary.serial_founders_found = serialFounders.length;

  const upsertEntityLink = deps.intelDb.prepare(`
    INSERT INTO entity_links (
      source_handle, target_handle, link_type, confidence, evidence_json,
      discovered_by_agent, created_at, updated_at
    ) VALUES (?, ?, 'same_founder', ?, ?, 'team_enrich', ?, ?)
    ON CONFLICT(source_handle, target_handle, link_type) DO UPDATE SET
      confidence = MAX(entity_links.confidence, excluded.confidence),
      evidence_json = excluded.evidence_json,
      updated_at = excluded.updated_at
  `);

  for (const sf of serialFounders) {
    const handles = sf.projects.map((p) => p.handle).sort();
    let pairs = 0;
    for (let i = 0; i < handles.length && pairs < 6; i++) {
      for (let j = i + 1; j < handles.length && pairs < 6; j++) {
        const src = handles[i]!;
        const dst = handles[j]!;
        const conf = sf.bidirectional_verified ? Math.max(85, sf.max_confidence) : Math.max(70, sf.max_confidence);
        upsertEntityLink.run(
          src,
          dst,
          Math.min(100, conf),
          JSON.stringify({
            shared_person: sf.person_handle,
            display_name: sf.display_name,
            bidirectional_verified: sf.bidirectional_verified,
            project_count: sf.project_count,
          }),
          nowIso,
          nowIso
        );
        summary.same_founder_links_upserted += 1;
        pairs += 1;
      }
    }
  }

  summary.founder_graph_synced = syncFounderGraphFromTeamMembers(deps.intelDb, nowIso);
  return summary;
}
