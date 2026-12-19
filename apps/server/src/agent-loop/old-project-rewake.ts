/**
 * Wave 13 Module M2 — Old-Project Re-Awakening Scanner (`old-project-rewake.ts`, <220 lines).
 * Gently scans up to 4 dormant (`archived`/`parked` or `is_old_protocol_whitelist=1`) projects per tick,
 * reusing `XFetcher` + `detectProfileChanges` from `@reson/tools`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, evaluateProjectMaturityPolicy, redactSecrets } from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import { XFetcher, detectProfileChanges, type ProfileSnapshot } from '@reson/tools';

const REWAKE_TRIGGER_RE =
  /(?:season\s*2|\bs2\b|new\s*token|mint\s*live|airdrop|launchpad|claim\s*live|\bv2\b|新币|空投|铸造开放|第二季)/i;
const SEVEN_DAYS_MS = 7 * 86_400_000;

export interface OldProjectRewakeDeps {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxProjects?: number;
  xFetcher?: XFetcher;
}

export interface OldProjectRewakeSummary {
  scanned: number;
  rewaked: string[];
  tasksEnqueued: number;
  rateLimited: boolean;
  errors: string[];
}

interface DormantProjectRow {
  handle: string;
  display_name: string;
  website_url: string;
  one_liner_zh: string;
  pool_tier: string;
  is_old_protocol_whitelist: number;
  current_followers: number | null;
  first_seen_followers: number | null;
  account_created_at: string;
  opportunity_kind: string;
  grade: string;
  how_to_play_zh: string;
  token_status?: string;
  funding_verification_status?: string;
  funding_amount_usd?: number | null;
}

function enqueueRewakeTask(
  intelDb: DatabaseSync,
  handle: string,
  reasonZh: string,
  sourceUrl: string,
  nowIso: string,
): boolean {
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() !== 'test' && process.env.AI_LEGACY_TASKS_ENABLED !== '1') {
    return false;
  }
  const existing = intelDb
    .prepare(
      `SELECT id FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
       LIMIT 1`,
    )
    .get(handle) as { id?: string } | undefined;
  if (existing?.id) return false;

  const taskId = `task_rw_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, status, priority,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, 'old_protocol_rewake', 'analyst', ?, 'queued', 90, ?, ?, ?, 'old_project_rewake', ?)`,
    )
    .run(
      taskId,
      handle,
      AGENT_STEP_BUDGETS.analyst_deep.maxSteps,
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({ trigger_reason: reasonZh, source_url: sourceUrl }),
      nowIso,
    );
  return true;
}

export async function runOldProjectRewakeScannerOnce(
  deps: OldProjectRewakeDeps,
): Promise<OldProjectRewakeSummary> {
  const env = deps.env ?? process.env;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const nowMs = nowFn();
  const nowIso = new Date(nowMs).toISOString();
  const maxProjects = Math.max(1, Math.min(12, deps.maxProjects ?? 4));

  const summary: OldProjectRewakeSummary = {
    scanned: 0,
    rewaked: [],
    tasksEnqueued: 0,
    rateLimited: false,
    errors: [],
  };

  if (process.env.NODE_ENV === 'test' && !deps.xFetcher && !deps.fetchFn) {
    return summary;
  }

  let candidates: DormantProjectRow[] = [];
  const baseSel = `SELECT handle, COALESCE(display_name, handle) AS display_name,
              COALESCE(website_url, '') AS website_url, COALESCE(one_liner_zh, '') AS one_liner_zh,
              pool_tier, COALESCE(is_old_protocol_whitelist, 0) AS is_old_protocol_whitelist,
              current_followers, first_seen_followers, COALESCE(account_created_at, '') AS account_created_at,
              COALESCE(opportunity_kind, 'new_project') AS opportunity_kind,
              COALESCE(grade, 'PENDING') AS grade, COALESCE(how_to_play_zh, '') AS how_to_play_zh`;
  const whereLim = `FROM projects WHERE pool_tier IN ('archived', 'parked') OR is_old_protocol_whitelist = 1 ORDER BY COALESCE(updated_at, '') ASC LIMIT ?`;
  try {
    candidates = deps.intelDb
      .prepare(`${baseSel}, COALESCE(token_status, 'pre_tge') AS token_status, COALESCE(funding_verification_status, 'unannounced') AS funding_verification_status, funding_amount_usd ${whereLim}`)
      .all(maxProjects) as unknown as DormantProjectRow[];
  } catch {
    candidates = deps.intelDb.prepare(`${baseSel} ${whereLim}`).all(maxProjects) as unknown as DormantProjectRow[];
  }

  if (candidates.length === 0) return summary;

  const proxyPoolUrls = String(env.FX_PROXY_POOL_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const xFetcher =
    deps.xFetcher ??
    new XFetcher({
      fxBase: env.FX_BASE_URL || env.FXTWITTER_BASE_URL || undefined,
      proxyPoolUrls,
      twitterApiIoKey: '',
      minGapMs: 500,
      timeoutMs: 10_000,
      fetchFn: deps.fetchFn,
      nowFn,
    });

  const transitionRepo = new ProjectTransitionRepository(deps.intelDb);
  const touchStmt = deps.intelDb.prepare(`UPDATE projects SET updated_at = ? WHERE handle = ?`);

  for (const proj of candidates) {
    const handle = String(proj.handle || '').trim().toLowerCase();
    if (!handle) continue;

    const profRes = await xFetcher.fetchProfile(handle);
    if (!profRes.ok) {
      const errText = `${profRes.error_code || ''} ${profRes.error || ''}`;
      if (/429|rate_limit/i.test(errText)) {
        summary.rateLimited = true;
        break;
      }
      summary.errors.push(redactSecrets(`rewake:${handle}:${errText}`).slice(0, 160));
      touchStmt.run(nowIso, proj.handle);
      continue;
    }

    summary.scanned += 1;
    const tweetsRes = await xFetcher.fetchUserTweets(handle, 6);
    const tweets = tweetsRes.ok ? (tweetsRes.data.tweets || []) : [];

    const prevProfile: ProfileSnapshot = {
      handle,
      name: proj.display_name,
      website: proj.website_url,
      bio: proj.one_liner_zh,
    };
    const newP = profRes.data.profile;
    const diff = detectProfileChanges({
      handle,
      prevProfile,
      newProfile: {
        handle: newP.handle || handle,
        name: newP.name,
        bio: newP.bio,
        website: newP.website,
        followers: newP.followers,
      },
      ownTweets: tweets.map((t) => ({ id: t.id, text: t.text, isPinned: t.isPinned })),
    });

    const matchedTweet = tweets.find((t) => {
      const ts = t.createdAt ? Date.parse(t.createdAt) : NaN;
      const isFresh = !Number.isFinite(ts) || nowMs - ts <= SEVEN_DAYS_MS;
      return isFresh && REWAKE_TRIGGER_RE.test(String(t.text || ''));
    });

    if (diff.hasStrongChange || matchedTweet) {
      const changeList = diff.changes.filter((c) => c.isStrong).map((c) => c.field).join('/');
      const reasonZh = matchedTweet
        ? `老项目复活动态：检测到近7日关键触发推文（${String(matchedTweet.text || '').slice(0, 60)}）`
        : `老项目资料强异动：检测到 ${changeList || '主页'} 关键更新`;
      const reasonEn = matchedTweet
        ? `Re-awakening trigger detected in recent tweet (${String(matchedTweet.text || '').slice(0, 60)})`
        : `Strong profile change detected (${changeList || 'profile'})`;
      const sourceUrl = matchedTweet?.url || `https://x.com/${handle}`;

      try {
        for (const ch of diff.changes.filter((c) => c.isStrong).slice(0, 4)) {
          deps.intelDb
            .prepare(
              `INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at)
               VALUES (?, ?, ?, ?, 1, ?)`,
            )
            .run(handle, ch.field, ch.oldVal.slice(0, 240), ch.newVal.slice(0, 240), nowIso);
        }
      } catch {
        /* ignore if profile_changes schema differs */
      }

      const maturity = evaluateProjectMaturityPolicy({
        handle,
        followers: newP.followers ?? proj.current_followers,
        firstSeenFollowers: proj.first_seen_followers,
        accountCreatedAt: proj.account_created_at,
        grade: proj.grade,
        poolTier: proj.pool_tier,
        opportunityKind: proj.opportunity_kind,
        oneLiner: newP.bio || proj.one_liner_zh,
        howToPlay: proj.how_to_play_zh,
        milestoneText: String(matchedTweet?.text || ''),
        isOldProtocolWhitelist: Number(proj.is_old_protocol_whitelist || 0) === 1,
        tokenStatus: proj.token_status,
        fundingStatus: proj.funding_verification_status,
        fundingAmountUsd: proj.funding_amount_usd,
        nowMs,
      });
      const nextOpportunityKind =
        maturity.isMature || Number(proj.is_old_protocol_whitelist || 0) === 1
          ? 'old_protocol_play'
          : maturity.normalizedKind;

      try {
        deps.intelDb
          .prepare(
            `UPDATE projects
             SET opportunity_kind = ?, last_rewake_at = ?, updated_at = ?
             WHERE handle = ?`,
          )
          .run(nextOpportunityKind, nowIso, nowIso, proj.handle);
      } catch {
        touchStmt.run(nowIso, proj.handle);
      }

      try {
        transitionRepo.record({
          projectHandle: handle,
          transitionType: 'rewake_triggered',
          fromValue: proj.pool_tier,
          toValue: nextOpportunityKind,
          reasonZh,
          reasonEn,
          sourceUrl,
          actor: 'old_project_rewake',
          createdAt: nowIso,
        });
      } catch {
        /* ignore minimal legacy schema */
      }

      if (enqueueRewakeTask(deps.intelDb, handle, reasonZh, sourceUrl, nowIso)) {
        summary.tasksEnqueued += 1;
      }
      summary.rewaked.push(handle);
    } else {
      touchStmt.run(nowIso, proj.handle);
    }
  }

  return summary;
}
