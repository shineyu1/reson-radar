/**
 * BTC Ecosystem Core Builder Bio Spin-Off & Vertical 2-OG Seeding Radar (`< 220L`).
 * 100% free keyless `fxtwitter`, strictly bounded, zero SQL `DELETE`:
 *   1. Promotes BTC L1/RGB/CRC-20/Alkanes builders (e.g. `@laz1m0v`) endorsed by >=2 BTC scouts
 *      into `smart_accounts` (`founder_builder`), extracts `@project` handles from their bios
 *      (e.g. `@theprecop`, `@citadelxbt`), fetches each project's OWN X profile (never a third-party
 *      thread link), and seeds them into `observation` + queues deduplicated Analyst tasks.
 *   2. Wakes unseeded BTC vertical targets endorsed by >=2 active BTC/RGB scouts (including
 *      `baseline_sync` edges that never received a post-baseline `live_delta` follow).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import { XFetcher, sanitizeProjectWebsiteUrl, upgradeTwitterAvatarUrl } from '@reson/tools';
import { checkCatcherNoiseGate, extractDedupRootDomain, loadCatcherNoiseGateContext } from './catcher-noise-gate.js';
import { ensureSmartAccountFiveAxisColumns } from './pod1-scout-profile-sync.js';

export interface BtcBuilderSpinoffOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxBuilders?: number;
  maxVerticalTargets?: number;
}

export interface BtcBuilderSpinoffSummary {
  buildersChecked: number;
  buildersPromoted: string[];
  spinoffsSeeded: string[];
  verticalSeeded: string[];
  tasksEnqueued: number;
}

const BTC_BIO_RE =
  /\b(?:bitcoin|btc|btcfi|rgb|brc-?20|crc-?20|runes|ordinals|alkanes?|bitvm|precop|citrea|babylon|taproot|lightning|bitmap|satsea|bitmask|unisat|covenants?|complexity|simplicity)\b|比特币|铭文|符文|闪电网络/i;

const BUILDER_BIO_CUE_RE =
  /\b(?:wizard\s+of|founder|co-?founder|builder|creator|building|core\s+dev|developer|author|lead|dev\s+at)\b|\|\s*@[a-zA-Z0-9_]{2,15}/i;

const GENERIC_SKIP = new Set([
  'bitcoin', 'btc', 'eth', 'ethereum', 'sol', 'solana', 'x', 'twitter', 'telegram', 'discord', 'github',
]);

const BIO_MENTION_RE = /(?:^|[\s(|/&,])@([a-zA-Z0-9_]{2,15})\b/g;

function extractBioMentions(bio: string, selfHandle: string): string[] {
  const selfLower = selfHandle.toLowerCase();
  const out: string[] = [];
  for (const m of String(bio || '').matchAll(BIO_MENTION_RE)) {
    const h = String(m[1] || '').trim().toLowerCase();
    if (!h || h === selfLower || GENERIC_SKIP.has(h) || out.includes(h)) continue;
    out.push(h);
  }
  return out.slice(0, 4);
}

function enqueueAnalystIfMissing(
  intelDb: DatabaseSync,
  handle: string,
  taskType: 'btc_builder_spinoff' | 'btc_vertical_resonance',
  priority: number,
  payload: Record<string, unknown>,
  nowIso: string,
): boolean {
  try {
    const dup = intelDb
      .prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running') LIMIT 1`)
      .get(handle);
    if (dup) return false;
    const id = `task_btc_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const budget = AGENT_STEP_BUDGETS.analyst_deep;
    intelDb
      .prepare(
        `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
         VALUES (?, ?, 'analyst', ?, 'bitcoin', ?, 'queued', ?, ?, ?, 'btc_builder_spinoff_radar', ?)`,
      )
      .run(id, taskType, handle, priority, budget.maxSteps, budget.timeoutMs, JSON.stringify(payload), nowIso);
    return true;
  } catch {
    return false;
  }
}

function seedBtcProjectFromOwnProfile(
  intelDb: DatabaseSync,
  profile: { handle: string; name: string; bio: string; website: string; avatarUrl: string; followers: number },
  discoverer: string,
  signalScore: number,
  reasonZh: string,
  reasonEn: string,
  nowIso: string,
): boolean {
  const cleanWebsite = sanitizeProjectWebsiteUrl(profile.website || '');
  const rootDomain = extractDedupRootDomain(cleanWebsite);
  const avatar = profile.avatarUrl.includes('default_profile_images') ? '' : upgradeTwitterAvatarUrl(profile.avatarUrl);
  const r = intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, avatar_url, pool_tier, grade, opportunity_kind,
        chain_slug, chain_label, one_liner_zh, one_liner_en,
        website_url, canonical_root_domain, signal_score, signal_layer,
        first_seen_followers, current_followers, first_seen_at, first_discoverer,
        pool_reason_zh, pool_reason_en, version, created_at, updated_at
      ) VALUES (?, ?, ?, 'observation', 'PENDING', 'new_project',
        'bitcoin', 'Bitcoin', ?, ?, ?, ?, ?, 'L2_watch_seed', ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      profile.handle,
      profile.name || profile.handle,
      avatar,
      `${profile.name || '@' + profile.handle}：${(profile.bio || reasonZh).slice(0, 140)}`,
      `${profile.name || '@' + profile.handle}: ${(profile.bio || reasonEn).slice(0, 140)}`,
      cleanWebsite,
      rootDomain,
      signalScore,
      profile.followers,
      profile.followers,
      nowIso,
      discoverer,
      reasonZh,
      reasonEn,
      nowIso,
      nowIso,
    );
  return Number(r.changes || 0) > 0;
}

export async function runBtcBuilderSpinoffRadarOnce(
  opts: BtcBuilderSpinoffOptions,
): Promise<BtcBuilderSpinoffSummary> {
  const { intelDb } = opts;
  ensureSmartAccountFiveAxisColumns(intelDb);
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxBuilders = Math.max(1, Math.min(12, opts.maxBuilders ?? 6));
  const maxVertical = Math.max(1, Math.min(12, opts.maxVerticalTargets ?? 6));
  const summary: BtcBuilderSpinoffSummary = {
    buildersChecked: 0,
    buildersPromoted: [],
    spinoffsSeeded: [],
    verticalSeeded: [],
    tasksEnqueued: 0,
  };

  const fetcher = new XFetcher({
    fxBase: opts.env?.FX_API_BASE || undefined,
    twitterApiIoKey: '',
    fetchFn: opts.fetchFn,
    nowFn: opts.nowFn,
    minGapMs: opts.fetchFn ? 0 : 250,
  });
  const noiseGate = loadCatcherNoiseGateContext(intelDb);

  const existingProjects = new Set<string>(
    (intelDb.prepare(`SELECT LOWER(handle) AS h FROM projects`).all() as Array<{ h?: string }>)
      .map((r) => String(r.h || ''))
      .filter(Boolean),
  );
  const existingScouts = new Set<string>(
    (intelDb.prepare(`SELECT LOWER(handle) AS h FROM smart_accounts`).all() as Array<{ h?: string }>)
      .map((r) => String(r.h || ''))
      .filter(Boolean),
  );

  let btcEdgeTargets: Array<{ target_handle: string; scout_cnt: number; scouts: string }> = [];
  try {
    btcEdgeTargets = intelDb
      .prepare(
        `SELECT LOWER(e.target_handle) AS target_handle,
                COUNT(DISTINCT LOWER(e.entity_handle)) AS scout_cnt,
                GROUP_CONCAT(DISTINCT LOWER(e.entity_handle)) AS scouts
         FROM endorsement_edges e
         INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
         WHERE s.status IN ('active', 'probation')
           AND (
             LOWER(COALESCE(s.ecosystem_slug, '')) IN ('bitcoin', 'bitcoin_eco', 'btc_rgb')
             OR LOWER(COALESCE(s.chain_tags_json, '')) LIKE '%btc_rgb%'
             OR LOWER(COALESCE(s.cluster_tag, '')) LIKE '%btc%'
           )
         GROUP BY LOWER(e.target_handle)
         HAVING COUNT(DISTINCT LOWER(e.entity_handle)) >= 2
         ORDER BY scout_cnt DESC, MAX(e.last_seen_at) DESC
         LIMIT ?`,
      )
      .all(maxBuilders + maxVertical + 8) as Array<{ target_handle: string; scout_cnt: number; scouts: string }>;
  } catch {
    return summary;
  }

  let buildersScanned = 0;
  let verticalScanned = 0;

  for (const cand of btcEdgeTargets) {
    const handle = String(cand.target_handle || '').trim().toLowerCase();
    if (!handle || GENERIC_SKIP.has(handle) || existingProjects.has(handle)) continue;
    if (buildersScanned >= maxBuilders && verticalScanned >= maxVertical) break;

    let profile: { name: string; bio: string; website: string; avatarUrl: string; followers: number } | null = null;
    try {
      const res = await fetcher.fetchProfile(handle);
      if (!res.ok || !res.data?.profile) continue;
      const p = res.data.profile;
      profile = {
        name: String(p.name || '').trim(),
        bio: String(p.bio || '').trim(),
        website: String(p.website || '').trim(),
        avatarUrl: String(p.avatarUrl || p.rawAvatarUrl || '').trim(),
        followers: Number(p.followers || 0) || 0,
      };
    } catch {
      continue;
    }

    const combined = `${profile.name} ${profile.bio} ${profile.website}`;
    if (!BTC_BIO_RE.test(combined)) continue;

    const bioMentions = extractBioMentions(profile.bio, handle);
    const isBuilder = BUILDER_BIO_CUE_RE.test(profile.bio) && bioMentions.length > 0;

    if (isBuilder && buildersScanned < maxBuilders) {
      buildersScanned += 1;
      summary.buildersChecked += 1;
      if (!existingScouts.has(handle)) {
        try {
          const av = profile.avatarUrl.includes('default_profile_images') ? '' : upgradeTwitterAvatarUrl(profile.avatarUrl);
          intelDb
            .prepare(
              `INSERT OR IGNORE INTO smart_accounts (
                handle, display_name, status, role, tier, weight, entity_type,
                ecosystem_slug, bio, avatar_url, followers, created_at, updated_at
              ) VALUES (?, ?, 'active', 'founder_auto', 'A', 72, 'founder_builder',
                'bitcoin_eco', ?, ?, ?, ?, ?)`,
            )
            .run(handle, profile.name || handle, profile.bio.slice(0, 400), av, profile.followers, nowIso, nowIso);
          try {
            intelDb
              .prepare(`UPDATE smart_accounts SET role_axis = 'founder_builder', chain_tags_json = '["btc_rgb"]', updated_at = ? WHERE LOWER(handle) = ?`)
              .run(nowIso, handle);
          } catch { /* legacy schema without 5-axis cols */ }
          existingScouts.add(handle);
          summary.buildersPromoted.push(handle);
        } catch { /* ignore */ }
      }

      for (const spinoff of bioMentions) {
        if (existingProjects.has(spinoff)) continue;
        try {
          const spRes = await fetcher.fetchProfile(spinoff);
          if (!spRes.ok || !spRes.data?.profile) continue;
          const sp = spRes.data.profile;
          const spFollowers = Number(sp.followers || 0) || 0;
          if (spFollowers >= 50_000) continue;
          const spText = `${sp.name || ''} ${sp.bio || ''} ${sp.website || ''}`;
          if (!BTC_BIO_RE.test(spText)) continue;
          if (checkCatcherNoiseGate(noiseGate, { handle: spinoff, text: spText, followers: spFollowers }).suppress) continue;

          try {
            intelDb
              .prepare(
                `INSERT OR IGNORE INTO endorsement_edges (entity_handle, target_handle, discovery_mode, source, source_type, cluster_tag, target_followers_at_seen, endorse_weight, first_seen_at, last_seen_at)
                 VALUES (?, ?, 'live_delta', 'btc_builder_spinoff', 'builder_bio_spinoff', 'btc_rgb', ?, 12, ?, ?)`,
              )
              .run(handle, spinoff, spFollowers, nowIso, nowIso);
          } catch { /* ignore minimal edge schema */ }

          const seeded = seedBtcProjectFromOwnProfile(
            intelDb,
            {
              handle: spinoff, name: String(sp.name || '').trim(), bio: String(sp.bio || '').trim(),
              website: String(sp.website || '').trim(), avatarUrl: String(sp.avatarUrl || sp.rawAvatarUrl || '').trim(),
              followers: spFollowers,
            },
            handle,
            74,
            `BTC 核心开发者 @${handle} 简介关联新项目，待深度研报`,
            `BTC core builder @${handle} bio spin-off project; pending research.`,
            nowIso,
          );
          if (seeded) {
            existingProjects.add(spinoff);
            summary.spinoffsSeeded.push(spinoff);
            if (enqueueAnalystIfMissing(intelDb, spinoff, 'btc_builder_spinoff', 84, { builder: handle, scouts: cand.scouts }, nowIso)) {
              summary.tasksEnqueued += 1;
            }
          }
        } catch { /* fault-isolated */ }
      }
      continue;
    }

    if (!existingScouts.has(handle) && verticalScanned < maxVertical && profile.followers < 50_000) {
      verticalScanned += 1;
      if (checkCatcherNoiseGate(noiseGate, { handle, text: combined, followers: profile.followers }).suppress) continue;
      const seeded = seedBtcProjectFromOwnProfile(
        intelDb,
        { handle, ...profile },
        String(cand.scouts || '').split(',')[0] || 'btc_vertical_radar',
        72,
        `BTC 垂直圈 ${cand.scout_cnt} 位 OG 共同关注，自动建档观察`,
        `Endorsed by ${cand.scout_cnt} BTC vertical scouts; auto-seeded to observation.`,
        nowIso,
      );
      if (seeded) {
        existingProjects.add(handle);
        summary.verticalSeeded.push(handle);
        if (enqueueAnalystIfMissing(intelDb, handle, 'btc_vertical_resonance', 82, { scout_cnt: cand.scout_cnt, scouts: cand.scouts }, nowIso)) {
          summary.tasksEnqueued += 1;
        }
      }
    }
  }

  return summary;
}
