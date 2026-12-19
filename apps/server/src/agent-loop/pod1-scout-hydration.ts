/**
 * Pod 1 Smart Account Auto-Hydration & Social Website Leak Cleaner (`<= 125` lines).
 * Re-exported from `pod1-scout-profile-sync.ts` to keep every module cleanly `<= 400` lines.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  XFetcher,
  inferScoutFiveAxisProfile,
  mapRoleAxisToLegacyEntityType,
  upgradeTwitterAvatarUrl,
} from '@reson/tools';
import { ensureSmartAccountFiveAxisColumns, recomputeAllSmartAccountProfilesAndScoresAsync } from './pod1-scout-profile-sync.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export async function hydrateNewSmartAccountsOnce(
  intelDb: DatabaseSync,
  opts: { env?: Record<string, string | undefined>; fetchFn?: typeof globalThis.fetch; nowFn?: () => number; limit?: number } = {},
): Promise<{ checked: number; hydrated: string[] }> {
  ensureSmartAccountFiveAxisColumns(intelDb);
  const nowIso = new Date((opts.nowFn ?? (() => Date.now()))()).toISOString();
  const limit = Math.max(1, Math.min(30, opts.limit ?? 5));
  const targets = intelDb
    .prepare(
      `SELECT handle, role, entity_type, owner_customized,
              COALESCE(bio, '') AS bio, COALESCE(avatar_url, '') AS avatar_url
       FROM smart_accounts
       WHERE status IN ('active', 'probation')
         AND COALESCE(web3_purity, 1) != 0
         AND COALESCE(radar_tier, '') != 'vault_only'
         AND (COALESCE(avatar_url, '') NOT LIKE 'https://%' OR COALESCE(bio, '') = '')
       ORDER BY CASE WHEN COALESCE(avatar_url, '') NOT LIKE 'https://%' THEN 0 ELSE 1 END,
                COALESCE(updated_at, '') ASC,
                created_at DESC
       LIMIT ?`,
    )
    .all(limit) as Array<{
    handle: string;
    role: string;
    entity_type: string;
    owner_customized: number;
    bio: string;
    avatar_url: string;
  }>;
  if (targets.length === 0) return { checked: 0, hydrated: [] };

  const fetcher = new XFetcher({
    fxBase: opts.env?.FX_API_BASE || undefined,
    twitterApiIoKey: opts.env?.TWITTERAPI_IO_KEY || '',
    fetchFn: opts.fetchFn,
    nowFn: opts.nowFn,
    minGapMs: opts.fetchFn ? 0 : 350,
  });

  const touchStmt = intelDb.prepare(`UPDATE smart_accounts SET updated_at = ? WHERE handle = ?`);
  const updateStmt = intelDb.prepare(
    `UPDATE smart_accounts
     SET display_name = COALESCE(NULLIF(?, ''), display_name),
         bio = COALESCE(NULLIF(?, ''), bio),
         avatar_url = COALESCE(NULLIF(?, ''), avatar_url),
         followers = COALESCE(NULLIF(?, 0), followers),
         following_count = COALESCE(NULLIF(?, 0), following_count),
         entity_type = ?, updated_at = ?
     WHERE handle = ?`,
  );

  const hydrated: string[] = [];
  let bioHydrated = 0;
  for (const t of targets) {
    try {
      const res = await fetcher.fetchProfile(t.handle);
      if (!res.ok || !res.data?.profile) {
        touchStmt.run(nowIso, t.handle);
        continue;
      }
      const p = res.data.profile;
      const freshBio = String(p.bio || '').trim().slice(0, 400);
      const rawAvatar = String(p.avatarUrl || p.rawAvatarUrl || '').trim();
      const freshAvatar = rawAvatar.includes('default_profile_images') ? '' : upgradeTwitterAvatarUrl(rawAvatar);
      const needsClassification = Number(t.owner_customized || 0) !== 1 && !t.bio.trim() && Boolean(freshBio);
      let legacyEntity = t.entity_type;
      if (needsClassification) {
        const trustedEt = !['vc_fund', 'founder_builder'].includes(String(t.entity_type || '').toLowerCase()) ? t.entity_type : '';
        const inferred = inferScoutFiveAxisProfile({
          handle: t.handle, displayName: p.name || '', bio: freshBio, entityType: trustedEt, role: t.role, followingCount: p.following,
        });
        legacyEntity = mapRoleAxisToLegacyEntityType(inferred.roleAxis);
      }
      updateStmt.run(p.name || '', freshBio, freshAvatar, p.followers || 0, p.following || 0, legacyEntity, nowIso, t.handle);
      if (needsClassification || (!t.bio.trim() && freshBio)) bioHydrated += 1;
      if ((freshAvatar && !t.avatar_url.startsWith('https://')) || (freshBio && !t.bio.trim())) {
        hydrated.push(t.handle);
      }
    } catch {
      try { touchStmt.run(nowIso, t.handle); } catch { /* ignore */ }
    }
    await yieldToEventLoop();
  }
  if (bioHydrated > 0) await recomputeAllSmartAccountProfilesAndScoresAsync(intelDb, nowIso);
  return { checked: targets.length, hydrated };
}

export function cleanSocialWebsiteLeaks(intelDb: DatabaseSync, nowIso = new Date().toISOString()): { cleaned: number } {
  const res = intelDb
    .prepare(
      `UPDATE projects
       SET website_url = '',
           canonical_root_domain = CASE
             WHEN LOWER(COALESCE(canonical_root_domain, '')) IN ('x.com','twitter.com','t.me','telegram.me','discord.gg','discord.com') THEN ''
             ELSE canonical_root_domain
           END,
           updated_at = ?
       WHERE LOWER(COALESCE(website_url, '')) LIKE '%x.com/%'
          OR LOWER(COALESCE(website_url, '')) LIKE '%twitter.com/%'
          OR LOWER(COALESCE(website_url, '')) LIKE '%t.me/%'
          OR LOWER(COALESCE(website_url, '')) LIKE '%telegram.me/%'
          OR LOWER(COALESCE(website_url, '')) LIKE '%discord.gg/%'
          OR LOWER(COALESCE(website_url, '')) LIKE '%discord.com/%'`,
    )
    .run(nowIso);
  return { cleaned: Number(res.changes || 0) };
}

export interface Pod1SelfQaReport {
  overall_status: 'pass' | 'warn';
  active_smart_accounts: number;
  active_sa_never_scanned: number;
  active_sa_empty_head: number;
  auto_paused_404_count: number;
  probation_count: number;
  raw_events_24h_total: number;
  raw_events_24h_missing_ts: number;
  rootdata_social_website_leaks: number;
  weight_scale_mismatches: number;
  duplicate_chain_slugs: string[];
  issues: string[];
}

export function runPod1SelfQaAudit(intelDb: DatabaseSync, nowMs = Date.now()): Pod1SelfQaReport {
  ensureSmartAccountFiveAxisColumns(intelDb);
  const since24h = new Date(nowMs - 24 * 3_600_000).toISOString();
  const sa = intelDb.prepare(`
    SELECT
      SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN status = 'active' AND UPPER(tier) IN ('S','A') AND COALESCE(last_scanned_at,'') = '' THEN 1 ELSE 0 END) AS sa_never,
      SUM(CASE WHEN status = 'active' AND UPPER(tier) IN ('S','A') AND (COALESCE(following_head_json,'') = '' OR following_head_json = '[]') THEN 1 ELSE 0 END) AS sa_empty,
      SUM(CASE WHEN status = 'paused' AND demote_reason LIKE 'auto_paused_404%' THEN 1 ELSE 0 END) AS paused_404,
      SUM(CASE WHEN status = 'probation' THEN 1 ELSE 0 END) AS prob,
      SUM(CASE WHEN status = 'active' AND ((scout_power_score > 0 AND ABS(weight - scout_power_score) > 1) OR (pinned_immune = 1 AND weight < 50)) THEN 1 ELSE 0 END) AS weight_mismatch
    FROM smart_accounts
  `).get() as Record<string, number>;

  const rawRows = intelDb.prepare(`SELECT payload_json FROM raw_events WHERE received_at >= ?`).all(since24h) as Array<{ payload_json: string }>;
  let missingTs = 0;
  for (const r of rawRows) {
    try {
      const p = JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>;
      if (!String(p.created_at ?? p.posted_at ?? p.published_at ?? p.event_occurred_at ?? '').trim()) missingTs += 1;
    } catch { missingTs += 1; }
  }

  const rootdataLeaks = Number((intelDb.prepare(
    `SELECT COUNT(*) AS c FROM projects
     WHERE LOWER(COALESCE(website_url, '')) LIKE '%x.com/%'
        OR LOWER(COALESCE(website_url, '')) LIKE '%twitter.com/%'
        OR LOWER(COALESCE(website_url, '')) LIKE '%t.me/%'
        OR LOWER(COALESCE(website_url, '')) LIKE '%telegram.me/%'
        OR LOWER(COALESCE(website_url, '')) LIKE '%discord.gg/%'
        OR LOWER(COALESCE(website_url, '')) LIKE '%discord.com/%'`,
  ).get() as { c?: number })?.c || 0);

  const dupChains = (intelDb.prepare(
    `SELECT slug FROM chain_rosters WHERE status = 'active' AND LOWER(slug) IN ('bnb', 'binance')`,
  ).all() as Array<{ slug: string }>).map((r) => r.slug);

  const weightMismatches = Number(sa.weight_mismatch || 0);
  const issues: string[] = [];
  if (Number(sa.sa_never || 0) > 0) issues.push(`${sa.sa_never} active S/A smart accounts never scanned`);
  if (rootdataLeaks > 0) issues.push(`${rootdataLeaks} projects have social links in website_url`);
  if (weightMismatches > 0) issues.push(`${weightMismatches} active smart accounts have inconsistent weight vs 0-100 power score`);
  if (dupChains.length > 0) issues.push(`Duplicate active chain_rosters: ${dupChains.join(', ')}`);

  return {
    overall_status: issues.length === 0 ? 'pass' : 'warn',
    active_smart_accounts: Number(sa.active || 0),
    active_sa_never_scanned: Number(sa.sa_never || 0),
    active_sa_empty_head: Number(sa.sa_empty || 0),
    auto_paused_404_count: Number(sa.paused_404 || 0),
    probation_count: Number(sa.prob || 0),
    raw_events_24h_total: rawRows.length,
    raw_events_24h_missing_ts: missingTs,
    rootdata_social_website_leaks: rootdataLeaks,
    weight_scale_mismatches: weightMismatches,
    duplicate_chain_slugs: dupChains,
    issues,
  };
}
