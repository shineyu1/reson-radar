/**
 * `project_team_members` Repository for founder, co-founder, core dev, operator,
 * advisor, and creator studio discovery + cross-project serial-founder detection.
 */

import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './connection.js';

export const PROJECT_TEAM_ROLES = [
  'founder',
  'co_founder',
  'core_dev',
  'operator',
  'advisor',
  'creator_studio',
] as const;

export type ProjectTeamRole = (typeof PROJECT_TEAM_ROLES)[number];

export const TEAM_ROLE_LABELS: Readonly<Record<ProjectTeamRole, { zh: string; en: string }>> = Object.freeze({
  founder: { zh: '创始人', en: 'Founder' },
  co_founder: { zh: '联合创始人', en: 'Co-Founder' },
  core_dev: { zh: '核心开发', en: 'Core Dev' },
  operator: { zh: '运营/增长', en: 'Operator / Growth' },
  advisor: { zh: '顾问', en: 'Advisor' },
  creator_studio: { zh: '出品团队', en: 'Creator Studio' },
});

export interface ProjectTeamMemberRecord {
  project_handle: string;
  person_handle: string;
  display_name: string;
  role: ProjectTeamRole;
  role_label_zh: string;
  role_label_en: string;
  bio: string;
  followers: number;
  confidence: number;
  bidirectional_verified: boolean;
  source: string;
  evidence_url: string;
  first_seen_at: string;
  updated_at: string;
}

export interface UpsertTeamMemberInput {
  projectHandle: string;
  personHandle: string;
  displayName?: string;
  role: ProjectTeamRole;
  roleLabelZh?: string;
  roleLabelEn?: string;
  bio?: string;
  followers?: number;
  confidence?: number;
  bidirectionalVerified?: boolean;
  source?: string;
  evidenceUrl?: string;
  nowIso?: string;
}

export interface RelatedProjectByPerson {
  handle: string;
  display_name: string;
  grade: string;
  pool_tier: string;
  first_seen_at: string;
  first_seen_followers: number | null;
  current_followers: number | null;
}

export interface SerialFounderRecord {
  person_handle: string;
  display_name: string;
  project_count: number;
  max_confidence: number;
  bidirectional_verified: boolean;
  projects: RelatedProjectByPerson[];
}

function normalizeHandle(raw: string, fieldName: string): string {
  const clean = String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
  if (!clean) {
    throw new Error(`Invalid empty ${fieldName} for project_team_members`);
  }
  return clean;
}

function normalizeRole(raw: string): ProjectTeamRole {
  const clean = String(raw ?? '').trim().toLowerCase() as ProjectTeamRole;
  if ((PROJECT_TEAM_ROLES as readonly string[]).includes(clean)) {
    return clean;
  }
  throw new Error(`Invalid team member role "${raw}"`);
}

function mapTeamRow(row: Record<string, unknown>): ProjectTeamMemberRecord {
  const role = normalizeRole(String(row.role || 'founder'));
  const labels = TEAM_ROLE_LABELS[role];
  return {
    project_handle: String(row.project_handle),
    person_handle: String(row.person_handle),
    display_name: String(row.display_name || ''),
    role,
    role_label_zh: String(row.role_label_zh || labels.zh),
    role_label_en: String(row.role_label_en || labels.en),
    bio: String(row.bio || ''),
    followers: Number(row.followers || 0),
    confidence: Number(row.confidence || 0),
    bidirectional_verified: Number(row.bidirectional_verified) === 1,
    source: String(row.source || 'project_bio'),
    evidence_url: String(row.evidence_url || ''),
    first_seen_at: String(row.first_seen_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function mapRelatedProjectRow(row: Record<string, unknown>): RelatedProjectByPerson {
  return {
    handle: String(row.handle),
    display_name: String(row.display_name || row.handle),
    grade: String(row.grade || 'PENDING'),
    pool_tier: String(row.pool_tier || 'observation'),
    first_seen_at: String(row.first_seen_at || ''),
    first_seen_followers:
      row.first_seen_followers === null || row.first_seen_followers === undefined
        ? null
        : Number(row.first_seen_followers),
    current_followers:
      row.current_followers === null || row.current_followers === undefined
        ? null
        : Number(row.current_followers),
  };
}

export class ProjectTeamRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  /**
   * Upsert a project team member, preserving higher confidence and never downgrading
   * `bidirectional_verified = 1` back to `0`.
   */
  upsertMember(input: UpsertTeamMemberInput): ProjectTeamMemberRecord {
    const projectHandle = normalizeHandle(input.projectHandle, 'projectHandle');
    const personHandle = normalizeHandle(input.personHandle, 'personHandle');
    const role = normalizeRole(input.role);
    const defaultLabels = TEAM_ROLE_LABELS[role];
    const nowIso = input.nowIso || new Date().toISOString();
    const confidence = Math.max(0, Math.min(100, Math.round(Number(input.confidence ?? 50))));
    const followers = Math.max(0, Math.round(Number(input.followers ?? 0)));
    const verifiedInt = input.bidirectionalVerified ? 1 : 0;

    this.db
      .prepare(
        `INSERT INTO project_team_members (
          project_handle, person_handle, display_name, role,
          role_label_zh, role_label_en, bio, followers,
          confidence, bidirectional_verified, source, evidence_url,
          first_seen_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_handle, person_handle) DO UPDATE SET
          display_name = CASE
            WHEN excluded.display_name != '' THEN excluded.display_name
            ELSE project_team_members.display_name
          END,
          role = CASE
            WHEN excluded.confidence >= project_team_members.confidence THEN excluded.role
            ELSE project_team_members.role
          END,
          role_label_zh = CASE
            WHEN excluded.confidence >= project_team_members.confidence AND excluded.role_label_zh != ''
              THEN excluded.role_label_zh
            WHEN project_team_members.role_label_zh = '' THEN excluded.role_label_zh
            ELSE project_team_members.role_label_zh
          END,
          role_label_en = CASE
            WHEN excluded.confidence >= project_team_members.confidence AND excluded.role_label_en != ''
              THEN excluded.role_label_en
            WHEN project_team_members.role_label_en = '' THEN excluded.role_label_en
            ELSE project_team_members.role_label_en
          END,
          bio = CASE
            WHEN excluded.bio != '' THEN excluded.bio
            ELSE project_team_members.bio
          END,
          followers = MAX(project_team_members.followers, excluded.followers),
          confidence = MAX(project_team_members.confidence, excluded.confidence),
          bidirectional_verified = MAX(project_team_members.bidirectional_verified, excluded.bidirectional_verified),
          source = CASE
            WHEN excluded.confidence >= project_team_members.confidence AND excluded.source != ''
              THEN excluded.source
            ELSE project_team_members.source
          END,
          evidence_url = CASE
            WHEN excluded.evidence_url != '' THEN excluded.evidence_url
            ELSE project_team_members.evidence_url
          END,
          updated_at = excluded.updated_at`,
      )
      .run(
        projectHandle,
        personHandle,
        String(input.displayName || '').trim(),
        role,
        String(input.roleLabelZh || defaultLabels.zh).trim(),
        String(input.roleLabelEn || defaultLabels.en).trim(),
        String(input.bio || '').trim(),
        followers,
        confidence,
        verifiedInt,
        String(input.source || 'project_bio').trim(),
        String(input.evidenceUrl || '').trim(),
        nowIso,
        nowIso,
      );

    const row = this.db
      .prepare('SELECT * FROM project_team_members WHERE project_handle = ? AND person_handle = ?')
      .get(projectHandle, personHandle) as Record<string, unknown>;
    return mapTeamRow(row);
  }

  upsertMembers(inputs: UpsertTeamMemberInput[]): ProjectTeamMemberRecord[] {
    if (inputs.length === 0) return [];
    return withTransaction(this.db, () => inputs.map((item) => this.upsertMember(item)));
  }

  listByProject(projectHandle: string): ProjectTeamMemberRecord[] {
    const clean = normalizeHandle(projectHandle, 'projectHandle');
    const rows = this.db
      .prepare(
        `SELECT * FROM project_team_members
         WHERE project_handle = ?
         ORDER BY bidirectional_verified DESC, confidence DESC, followers DESC, person_handle ASC`,
      )
      .all(clean) as Record<string, unknown>[];
    return rows.map(mapTeamRow);
  }

  /**
   * Lists other projects associated with a given person handle (for serial-founder detection).
   * Joins `projects` to return exact summary fields.
   */
  listOtherProjectsByPerson(
    personHandle: string,
    excludeProjectHandle = '',
  ): RelatedProjectByPerson[] {
    const cleanPerson = normalizeHandle(personHandle, 'personHandle');
    const cleanExclude = String(excludeProjectHandle || '').trim().replace(/^@+/, '').toLowerCase();

    const rows = this.db
      .prepare(
        `SELECT
           p.handle,
           p.display_name,
           p.grade,
           p.pool_tier,
           p.first_seen_at,
           p.first_seen_followers,
           p.current_followers
         FROM project_team_members m
         INNER JOIN projects p ON p.handle = m.project_handle
         WHERE m.person_handle = ?
           AND (? = '' OR m.project_handle != ?)
         ORDER BY p.first_seen_at DESC, p.handle ASC`,
      )
      .all(cleanPerson, cleanExclude, cleanExclude) as Record<string, unknown>[];

    return rows.map(mapRelatedProjectRow);
  }

  findSerialFounders(minProjects = 2): SerialFounderRecord[] {
    const threshold = Math.max(2, Math.floor(minProjects));
    const grouped = this.db
      .prepare(
        `SELECT
           m.person_handle,
           MAX(m.display_name) AS display_name,
           COUNT(DISTINCT m.project_handle) AS project_count,
           MAX(m.confidence) AS max_confidence,
           MAX(m.bidirectional_verified) AS bidirectional_verified
         FROM project_team_members m
         INNER JOIN projects p ON p.handle = m.project_handle
         GROUP BY m.person_handle
         HAVING COUNT(DISTINCT m.project_handle) >= ?
         ORDER BY project_count DESC, max_confidence DESC, m.person_handle ASC`,
      )
      .all(threshold) as Record<string, unknown>[];

    return grouped.map((row) => {
      const personHandle = String(row.person_handle);
      return {
        person_handle: personHandle,
        display_name: String(row.display_name || personHandle),
        project_count: Number(row.project_count || 0),
        max_confidence: Number(row.max_confidence || 0),
        bidirectional_verified: Number(row.bidirectional_verified) === 1,
        projects: this.listOtherProjectsByPerson(personHandle, ''),
      };
    });
  }
}
