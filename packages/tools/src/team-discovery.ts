/**
 * Project Team & Founder/Operator Discovery Tool (`discoverProjectTeam`).
 * Extracts founders, co-founders, core devs, operators/BD, advisors & creator studios
 * from project bio/tweets + zero-cost local `smart_accounts` bios + optional live X verification.
 */

import {
  createEvidenceRef,
  errResult,
  normHandle,
  okResult,
  type EvidenceRef,
  type ToolResult,
} from './types.js';
import type { XFetcher } from './x-fetcher.js';
import {
  BIO_CHAIN_OR_INVESTOR_PREFIX_RE,
  BIO_DISCLAIMER_RE,
  EXCLUDED_ENTITY_TYPES,
  PERSON_BIO_TEAM_ROLE_RE,
  PROJECT_NEGATIVE_PREFIX_RE,
  ROLE_LABELS,
  classifyRoleForPersonBio,
  classifyRoleFromText,
  isExcludedTeamHandle,
  sanitizeTeamBioText,
  splitBioClauses,
  type TeamMemberRole,
} from './team-discovery-rules.js';

export type { TeamMemberRole };

export interface DiscoveredTeamMember {
  handle: string;
  displayName: string;
  role: TeamMemberRole;
  roleLabelZh: string;
  roleLabelEn: string;
  bio: string;
  followers: number;
  confidence: number; // 0..100
  bidirectionalVerified: boolean;
  source: 'project_bio' | 'project_tweet' | 'smart_account_bio' | 'x_profile_verified';
  evidenceUrl: string;
}

export interface DiscoverProjectTeamInput {
  projectHandle: string;
  projectBio?: string;
  projectTweets?: Array<{ text: string; url?: string }>;
  smartAccountBios?: Array<{
    handle: string;
    displayName?: string;
    bio?: string;
    followers?: number;
    entityType?: string;
  }>;
  xFetcher?: XFetcher | null;
  verifyTopN?: number;
  nowMs?: number;
}

export interface DiscoverProjectTeamResult {
  projectHandle: string;
  members: DiscoveredTeamMember[];
  scannedSmartBios: number;
  liveVerifiedCount: number;
}

function extractFromProjectText(
  text: string,
  projectHandle: string,
  source: 'project_bio' | 'project_tweet',
  evidenceUrl: string
): DiscoveredTeamMember[] {
  const sanitized = sanitizeTeamBioText(text);
  if (!sanitized.text || sanitized.poisoned) return [];

  const out: DiscoveredTeamMember[] = [];
  for (const clause of splitBioClauses(text)) {
    const matches = [...clause.matchAll(/(?:^|[^a-z0-9_])@([a-z0-9_]{2,30})\b/gi)];
    if (matches.length === 0) continue;

    for (const m of matches) {
      const handle = normHandle(m[1]);
      if (isExcludedTeamHandle(handle, projectHandle)) continue;

      const atIdx = (m.index ?? 0) + (m[0].startsWith('@') ? 0 : 1);
      const before = clause.slice(Math.max(0, atIdx - 65), atIdx);
      const after = clause.slice(atIdx + handle.length + 1, Math.min(clause.length, atIdx + handle.length + 45));
      if (PROJECT_NEGATIVE_PREFIX_RE.test(before)) continue;

      const beforeCueText = before.replace(/(?:@[a-z0-9_]{2,30}\s*(?:,|&|\band\b|、|\/)\s*)+$/i, '').trim();
      let role = classifyRoleFromText(beforeCueText);
      if (!role && /^\s*(?:\(|-|–|—|:|,)/.test(after)) {
        const parenMatch = after.match(/^\s*\(([^)]{1,45})\)/);
        role = classifyRoleFromText(parenMatch?.[1] || after);
      }
      if (!role) continue;

      if (
        role === 'creator_studio' &&
        /\bby\s*$/i.test(beforeCueText) &&
        !/(?:^|\b(?:built|created|founded|developed|crafted|made|project|game|app|protocol|labs))\s+by\s*$/i.test(beforeCueText) &&
        !/^\s*by\s*$/i.test(beforeCueText)
      ) {
        continue;
      }

      const labels = ROLE_LABELS[role];
      const baseConfidence = source === 'project_bio' ? (role === 'creator_studio' ? 74 : 78) : 68;
      out.push({
        handle,
        displayName: `@${handle}`,
        role,
        roleLabelZh: labels.zh,
        roleLabelEn: labels.en,
        bio: '',
        followers: 0,
        confidence: baseConfidence,
        bidirectionalVerified: false,
        source,
        evidenceUrl,
      });
    }
  }
  return out;
}

export function matchPersonBioToProject(
  bio: string,
  projectHandle: string
): { matched: boolean; role: TeamMemberRole | null; poisoned: boolean } {
  const { text, poisoned } = sanitizeTeamBioText(bio);
  if (!text || poisoned) return { matched: false, role: null, poisoned };
  if (BIO_DISCLAIMER_RE.test(bio)) return { matched: false, role: null, poisoned: false };

  const escapedProj = projectHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentionRe = new RegExp(`(?:^|[^a-z0-9_])@${escapedProj}(?=$|[^a-z0-9_])`, 'i');

  for (const clause of splitBioClauses(bio)) {
    const m = clause.match(mentionRe);
    if (!m || m.index === undefined) continue;
    const atPos = m.index + (m[0].startsWith('@') ? 0 : 1);
    const before = clause.slice(0, atPos);
    if (BIO_CHAIN_OR_INVESTOR_PREFIX_RE.test(before)) continue;
    if (!PERSON_BIO_TEAM_ROLE_RE.test(clause)) continue;
    const role = classifyRoleForPersonBio(clause);
    if (role) return { matched: true, role, poisoned: false };
  }
  return { matched: false, role: null, poisoned: false };
}

export async function discoverProjectTeam(
  input: DiscoverProjectTeamInput
): Promise<ToolResult<DiscoverProjectTeamResult>> {
  const projectHandle = normHandle(input.projectHandle);
  if (!projectHandle) return errResult('INVALID_PROJECT_HANDLE', 'Valid projectHandle is required');

  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const evidenceRefs: EvidenceRef[] = [];
  const memberMap = new Map<string, DiscoveredTeamMember>();
  const projectSideHandles = new Set<string>();
  const personSideHandles = new Set<string>();

  const mergeCandidate = (cand: DiscoveredTeamMember, side: 'project' | 'person') => {
    if (side === 'project') projectSideHandles.add(cand.handle);
    else personSideHandles.add(cand.handle);

    const existing = memberMap.get(cand.handle);
    if (!existing) {
      memberMap.set(cand.handle, { ...cand });
      return;
    }

    const chosenRole =
      ROLE_LABELS[cand.role].priority > ROLE_LABELS[existing.role].priority ? cand.role : existing.role;
    const labels = ROLE_LABELS[chosenRole];
    const bidirectional =
      existing.bidirectionalVerified ||
      cand.bidirectionalVerified ||
      (projectSideHandles.has(cand.handle) && personSideHandles.has(cand.handle));

    memberMap.set(cand.handle, {
      ...existing,
      displayName: existing.displayName !== `@${existing.handle}` ? existing.displayName : cand.displayName,
      role: chosenRole,
      roleLabelZh: labels.zh,
      roleLabelEn: labels.en,
      bio: existing.bio || cand.bio,
      followers: Math.max(existing.followers, cand.followers),
      bidirectionalVerified: bidirectional,
      confidence: bidirectional
        ? Math.max(existing.confidence, cand.confidence, 92)
        : Math.max(existing.confidence, cand.confidence),
      source: cand.source === 'x_profile_verified' ? 'x_profile_verified' : existing.source,
      evidenceUrl: existing.evidenceUrl || cand.evidenceUrl,
    });
  };

  if (input.projectBio) {
    const bioUrl = `https://x.com/${projectHandle}`;
    const bioMembers = extractFromProjectText(input.projectBio, projectHandle, 'project_bio', bioUrl);
    for (const m of bioMembers) mergeCandidate(m, 'project');
    evidenceRefs.push(
      createEvidenceRef({
        source_type: 'x_profile',
        source_url: bioUrl,
        tool_name: 'discover_project_team',
        fetched_at: nowIso,
        excerpt: `Scanned @${projectHandle} bio -> ${bioMembers.length} team candidates`,
      })
    );
  }

  for (const tw of input.projectTweets || []) {
    if (!tw?.text) continue;
    const twMembers = extractFromProjectText(tw.text, projectHandle, 'project_tweet', tw.url || `https://x.com/${projectHandle}`);
    for (const m of twMembers) mergeCandidate(m, 'project');
  }

  const smartBios = Array.isArray(input.smartAccountBios) ? input.smartAccountBios : [];
  for (const acc of smartBios) {
    const handle = normHandle(acc?.handle);
    if (isExcludedTeamHandle(handle, projectHandle)) continue;
    if (acc?.entityType && EXCLUDED_ENTITY_TYPES.has(String(acc.entityType).toLowerCase())) continue;
    if (!acc?.bio) continue;

    const bioMatch = matchPersonBioToProject(acc.bio, projectHandle);
    if (!bioMatch.matched || !bioMatch.role) continue;

    const labels = ROLE_LABELS[bioMatch.role];
    mergeCandidate(
      {
        handle,
        displayName: String(acc.displayName || '').trim() || `@${handle}`,
        role: bioMatch.role,
        roleLabelZh: labels.zh,
        roleLabelEn: labels.en,
        bio: sanitizeTeamBioText(acc.bio).text,
        followers: Math.max(0, Number(acc.followers || 0)),
        confidence: 74,
        bidirectionalVerified: false,
        source: 'smart_account_bio',
        evidenceUrl: `https://x.com/${handle}`,
      },
      'person'
    );
  }

  let liveVerifiedCount = 0;
  const verifyTopN = input.verifyTopN ?? 3;
  if (input.xFetcher && verifyTopN > 0) {
    const unverified = Array.from(memberMap.values())
      .filter((m) => !m.bidirectionalVerified)
      .sort((a, b) => b.confidence - a.confidence || b.followers - a.followers)
      .slice(0, verifyTopN);

    for (const cand of unverified) {
      const res = await input.xFetcher.fetchProfile(cand.handle);
      if (!res.ok || !res.data?.profile) continue;
      const prof = res.data.profile;
      const { text: safeBio, poisoned } = sanitizeTeamBioText(prof.bio);
      if (poisoned) {
        memberMap.delete(cand.handle);
        continue;
      }

      const liveMatch = matchPersonBioToProject(prof.bio, projectHandle);
      const updated = memberMap.get(cand.handle);
      if (!updated) continue;

      updated.displayName = prof.name || updated.displayName;
      updated.followers = Math.max(updated.followers, prof.followers);
      updated.bio = safeBio || updated.bio;

      if (liveMatch.matched) {
        liveVerifiedCount++;
        const nextRole =
          liveMatch.role && ROLE_LABELS[liveMatch.role].priority > ROLE_LABELS[updated.role].priority
            ? liveMatch.role
            : updated.role;
        updated.role = nextRole;
        updated.roleLabelZh = ROLE_LABELS[nextRole].zh;
        updated.roleLabelEn = ROLE_LABELS[nextRole].en;
        updated.bidirectionalVerified = true;
        updated.source = 'x_profile_verified';
        updated.confidence = nextRole === 'founder' || nextRole === 'co_founder' ? 95 : 91;
        evidenceRefs.push(
          createEvidenceRef({
            source_type: 'x_profile',
            source_url: `https://x.com/${cand.handle}`,
            tool_name: 'discover_project_team',
            fetched_at: nowIso,
            excerpt: `Bidirectionally verified @${cand.handle} (${nextRole}) for @${projectHandle}`,
          })
        );
      }
    }
  }

  if (evidenceRefs.length === 0) {
    evidenceRefs.push(
      createEvidenceRef({
        source_type: 'db_snapshot',
        source_url: `https://x.com/${projectHandle}`,
        tool_name: 'discover_project_team',
        fetched_at: nowIso,
        excerpt: `Scanned ${smartBios.length} smart account bios -> ${memberMap.size} members`,
      })
    );
  }

  const members = Array.from(memberMap.values()).sort(
    (a, b) =>
      Number(b.bidirectionalVerified) - Number(a.bidirectionalVerified) ||
      b.confidence - a.confidence ||
      b.followers - a.followers ||
      a.handle.localeCompare(b.handle)
  );

  return okResult({ projectHandle, members, scannedSmartBios: smartBios.length, liveVerifiedCount }, evidenceRefs);
}
