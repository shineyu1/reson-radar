/**
 * Wave 8 Route 5 — Zero-Key Dev & Builder Ecosystem Radars (`dev-ecosystem-radar.ts`).
 * HTTP-free autonomous discovery jobs:
 * 1. `runFarcasterRadarOnce`: keyless Warpcast public channel feeds (`base`, `monad`, `defi`, `founders`)
 * 2. `runGitHubWeb3RadarOnce`: keyless public GitHub Search API for nascent Web3/DeFi/ZK repositories
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString, redactSecrets } from '@reson/core';
import { ScoutMentionsRepository } from '@reson/db';
import { PUBLIC_LAUNCHPAD_DOMAINS, sanitizeProjectWebsiteUrl, wrapUntrustedExternalData } from '@reson/tools';
import {
  checkCatcherNoiseGate,
  hasExistingProjectForDomain,
  loadCatcherNoiseGateContext,
} from './catcher-noise-gate.js';
import type { LaunchpadWatchlistEntry } from '@reson/core';
import {
  buildGitHubHeaders,
  isGitHubRadarInCooldown,
  recordGitHubRateLimit,
  runGitHubLaunchpadDiscoveryOnce,
} from './github-launchpad-radar.js';

export interface FarcasterRadarOptions {
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  channels?: readonly string[];
  maxEnqueue?: number;
}
export interface FarcasterRadarSummary {
  channelsScanned: number;
  castsRecorded: number;
  mentionsRecorded: number;
  discoveredProjects: string[];
  tasksEnqueued: number;
  errors: string[];
}
export interface GitHubRadarOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxEnqueue?: number;
  watchlist?: ReadonlyArray<LaunchpadWatchlistEntry>;
  includeOrgWatch?: boolean;
}
export interface GitHubRadarSummary {
  reposScanned: number;
  rawEventsRecorded: number;
  discoveredProjects: string[];
  launchpadProjects: string[];
  orgModeEventsCreated: number;
  tasksEnqueued: number;
  rateLimited: boolean;
  errors: string[];
}

const DEFAULT_FC_CHANNELS = ['base', 'monad', 'defi', 'founders'] as const;
const HANDLE_RE = /(?:^|[\s(（\[,/])@([a-zA-Z0-9_]{3,28})\b/g;
const URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const X_URL_HANDLE_RE = /(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]{3,28})(?=$|[/?#\s.,;)])/i;
const GENERIC_SKIP = new Set([
  'everyone', 'here', 'admin', 'support', 'team', 'channel', 'farcaster', 'warpcast', 'github', 'web3', 'defi',
  'i', 'intent', 'share', 'search', 'home', 'explore', 'hashtag', 'status', 'messages', 'settings', 'notifications', 'compose',
]);
const SOCIAL_IGNORE = new Set([
  'warpcast.com', 'farcaster.xyz', 'x.com', 'twitter.com', 't.co', 'github.com', 'youtube.com',
  'youtu.be', 'imgur.com', 'imagedelivery.net', 'pbs.twimg.com', 't.me', 'discord.gg', 'discord.com',
]);

function extractNonSocialDomains(urls: string[]): string[] {
  const out = new Set<string>();
  for (const raw of urls) {
    try {
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
      if (!host || !host.includes('.')) continue;
      if (SOCIAL_IGNORE.has(host) && !PUBLIC_LAUNCHPAD_DOMAINS.has(host)) continue;
      out.add(host);
    } catch { /* ignore */ }
  }
  return Array.from(out);
}

function enqueueRadarTask(
  intelDb: DatabaseSync,
  handle: string,
  taskType: 'farcaster_dev_discovery' | 'github_new_repo_discovery',
  priority: number,
  payload: Record<string, unknown>,
  nowIso: string,
): boolean {
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() !== 'test' && process.env.AI_LEGACY_TASKS_ENABLED !== '1') {
    return false;
  }
  const existing = intelDb
    .prepare(`SELECT id FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued','running') LIMIT 1`)
    .get(handle) as { id?: string } | undefined;
  if (existing?.id) return false;
  const taskId = `task_dev_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  intelDb
    .prepare(`INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, status, priority, max_steps, timeout_ms, payload_json, created_by, created_at) VALUES (?, ?, 'analyst', ?, 'queued', ?, ?, ?, ?, 'dev_ecosystem_radar', ?)`)
    .run(taskId, taskType, handle, priority, AGENT_STEP_BUDGETS.analyst_deep.maxSteps, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(payload), nowIso);
  return true;
}

const FC_WEB3_RE = /\b(protocol|defi|staking|swap|dex|market|chain|wallet|l2|zk|solana|base|monad|agent|token|dapp|trade|pay|onchain|crypto|web3|rollup|perps|vault|yield|bridge|oracle|launchpad|mini-?app)\b/i;

export async function runFarcasterRadarOnce(opts: FarcasterRadarOptions): Promise<FarcasterRadarSummary> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const nowSec = Math.floor(nowMs / 1000);
  const cutoffSec = nowSec - 60 * 86_400;
  const maxEnqueue = Math.max(1, Math.min(20, opts.maxEnqueue ?? 5));
  const mentionsRepo = new ScoutMentionsRepository(opts.intelDb);
  const noiseGate = loadCatcherNoiseGateContext(opts.intelDb);
  const summary: FarcasterRadarSummary = {
    channelsScanned: 0, castsRecorded: 0, mentionsRecorded: 0, discoveredProjects: [], tasksEnqueued: 0, errors: [],
  };

  const insertRaw = opts.intelDb.prepare(
    `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, injection_detected, processed_status, received_at) VALUES ('farcaster', ?, ?, ?, 1, ?, 'pending', ?)`,
  );
  const existsProj = opts.intelDb.prepare(`SELECT handle FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`);
  const insertProj = opts.intelDb.prepare(
    `INSERT OR IGNORE INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, one_liner_zh, one_liner_en, avatar_url, website_url, first_discoverer, first_seen_at, created_at, updated_at) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, 'farcaster', ?, ?, ?)`,
  );

  try {
    // Official keyless Farcaster v2 channel directory (live HTTP 200; replaces retired client.warpcast.com/v2/feed-items 404)
    const res = await fetchFn('https://api.farcaster.xyz/v2/all-channels', {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'Reson-Agent' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) { summary.errors.push(`farcaster:all-channels:HTTP_${res.status}`); return summary; }

    const body = (await res.json().catch(() => ({}))) as { result?: { channels?: Array<Record<string, unknown>> } };
    const channels = Array.isArray(body.result?.channels) ? body.result.channels : [];
    const recent = channels
      .filter((c) => Number(c.createdAt || 0) >= cutoffSec)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    summary.channelsScanned = recent.length;

    for (const ch of recent) {
      const id = String(ch.id || '').trim().toLowerCase();
      const name = String(ch.name || id).trim();
      const desc = String(ch.description || '').trim();
      const followers = Number(ch.followerCount || 0);
      const extObj = (ch.externalLink && typeof ch.externalLink === 'object' ? ch.externalLink : {}) as Record<string, unknown>;
      const rawExt = String(extObj.url || '').trim();
      const extUrl = rawExt ? (/^https?:\/\//i.test(rawExt) ? rawExt : `https://${rawExt}`) : '';
      const imageUrl = String(ch.imageUrl || '').trim();
      const chUrl = String(ch.url || `https://farcaster.xyz/~/channel/${id}`).trim();
      const createdAtSec = Number(ch.createdAt || nowSec);
      const postedAt = new Date(createdAtSec * 1000).toISOString();

      const urls = Array.from(new Set([...(desc.match(URL_RE) || []), ...(extUrl ? [extUrl] : [])]));
      const domains = extractNonSocialDomains(urls);
      const isWeb3 = FC_WEB3_RE.test(`${name} ${desc}`);
      if (!(followers >= 20 || (domains.length > 0 && isWeb3))) continue;

      // Iron Law 1: NEVER fabricate an X handle from channel id; require an explicit x.com / twitter.com link.
      const xMatch = `${desc} ${extUrl}`.match(X_URL_HANDLE_RE);
      const handle = xMatch?.[1] ? extractHandleString(xMatch[1]) : '';
      if (!handle || handle.length < 3 || HARD_INFRA_HANDLES.has(handle) || GENERIC_SKIP.has(handle)) continue;

      const text = `Farcaster new channel /${id} (${name}, ${followers} followers): ${desc || extUrl}`.trim();
      const wrapped = wrapUntrustedExternalData(text, { source: 'farcaster:all-channels', url: chUrl });
      const rawRes = insertRaw.run(
        handle, `fc_ch:${id}`,
        JSON.stringify({ id, name, followers, extUrl, channelUrl: chUrl, domains, created_at: postedAt, wrapped_text: wrapped.wrapped.slice(0, 1200) }),
        wrapped.injection.detected ? 1 : 0, nowIso,
      );
      if (Number(rawRes.changes || 0) > 0) summary.castsRecorded += 1;

      const m = mentionsRepo.recordMention({
        scoutHandle: 'farcaster_directory', scoutTier: 'A', targetHandle: handle, mentionedDomain: domains[0] || '',
        tweetId: `fc_ch:${id}`, tweetUrl: chUrl, tweetText: text, urls, sourceType: 'farcaster', postedAt, capturedAt: nowIso,
      });
      if (m.inserted) summary.mentionsRecorded += 1;

      const site = sanitizeProjectWebsiteUrl(domains[0] ? (urls.find((u) => u.toLowerCase().includes(domains[0]!)) || extUrl) : extUrl);
      if (
        summary.tasksEnqueued < maxEnqueue &&
        !existsProj.get(handle) &&
        !hasExistingProjectForDomain(opts.intelDb, site) &&
        !checkCatcherNoiseGate(noiseGate, { handle, text }).suppress
      ) {
        const zhDesc = `Farcaster 新建生态频道 /${id}（${name}，${followers} 关注），待深度核验。`;
        const enDesc = (desc || `New Farcaster project channel /${id} (${name}, ${followers} followers).`).slice(0, 260);
        const ins = insertProj.run(handle, name, zhDesc, enDesc, imageUrl, site, nowIso, nowIso, nowIso);
        if (Number(ins.changes || 0) > 0) {
          summary.discoveredProjects.push(handle);
          if (enqueueRadarTask(opts.intelDb, handle, 'farcaster_dev_discovery', 70, { channel: id, name, followers, channel_url: chUrl, domains }, nowIso)) {
            summary.tasksEnqueued += 1;
          }
        }
      }
    }
  } catch (err) {
    summary.errors.push(redactSecrets(`farcaster:all-channels:${String((err as Error)?.message || err)}`).slice(0, 140));
  }
  return summary;
}

function deriveGitHubProjectHandle(repo: Record<string, unknown>): string {
  // Iron Law 1: NEVER fabricate an X handle from GitHub ownerLogin or repo name; require an explicit x.com/twitter.com URL.
  const xMatch = `${String(repo.description || '')} ${String(repo.homepage || '')}`.match(X_URL_HANDLE_RE);
  if (xMatch?.[1]) {
    const h = extractHandleString(xMatch[1]);
    if (h && !HARD_INFRA_HANDLES.has(h) && !GENERIC_SKIP.has(h)) return h;
  }
  return '';
}

let githubRadarInFlight = false;

export async function runGitHubWeb3RadarOnce(opts: GitHubRadarOptions): Promise<GitHubRadarSummary> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const maxEnqueue = Math.max(1, Math.min(20, opts.maxEnqueue ?? 5));
  const sinceDate = new Date(nowMs - 14 * 86_400_000).toISOString().slice(0, 10);
  const noiseGate = loadCatcherNoiseGateContext(opts.intelDb);
  const summary: GitHubRadarSummary = {
    reposScanned: 0,
    rawEventsRecorded: 0,
    discoveredProjects: [],
    launchpadProjects: [],
    orgModeEventsCreated: 0,
    tasksEnqueued: 0,
    rateLimited: false,
    errors: [],
  };

  if (githubRadarInFlight) return summary;
  if (isGitHubRadarInCooldown(nowMs)) {
    summary.rateLimited = true;
    return summary;
  }

  githubRadarInFlight = true;
  try {
    // Stage A (Wave 2): Launchpad-focused 7d repo search + LAUNCHPAD_WATCHLIST github_org monitor
    const lpRes = await runGitHubLaunchpadDiscoveryOnce({
      intelDb: opts.intelDb,
      env,
      fetchFn,
      nowFn: () => nowMs,
      maxEnqueue: Math.min(maxEnqueue, 4),
      watchlist: opts.watchlist,
      includeOrgWatch: opts.includeOrgWatch,
    });
    summary.reposScanned += lpRes.reposScanned;
    summary.launchpadProjects.push(...lpRes.launchpadProjects);
    summary.discoveredProjects.push(...lpRes.launchpadProjects);
    summary.orgModeEventsCreated += lpRes.orgModeEventsCreated;
    summary.tasksEnqueued += lpRes.tasksEnqueued;
    summary.rateLimited = lpRes.rateLimited;
    summary.errors.push(...lpRes.errors);
    if (summary.rateLimited || isGitHubRadarInCooldown(nowMs)) {
      return summary;
    }

    // Stage B: General Web3/DeFi/ZK new repository radar
    const q = encodeURIComponent(`(web3 OR defi OR solidity OR solana OR hyperevm OR zk) created:>=${sinceDate}`);
    const headers = buildGitHubHeaders(env);

    const res = await fetchFn(`https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=15`, {
      method: 'GET', headers, signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 403 || res.status === 429) {
      recordGitHubRateLimit(res, nowMs);
      summary.rateLimited = true;
      return summary;
    }
    if (!res.ok) { summary.errors.push(`github:HTTP_${res.status}`); return summary; }

    const body = (await res.json().catch(() => ({}))) as { items?: Array<Record<string, unknown>> };
    const items = Array.isArray(body.items) ? body.items : [];
    const insertRaw = opts.intelDb.prepare(
      `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, injection_detected, processed_status, received_at) VALUES ('github_new_repo', ?, ?, ?, 1, ?, 'pending', ?)`,
    );
    const existsProj = opts.intelDb.prepare(`SELECT handle FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`);
    const insertProj = opts.intelDb.prepare(
      `INSERT OR IGNORE INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, one_liner_zh, one_liner_en, website_url, github_url, first_discoverer, first_seen_at, created_at, updated_at) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, 'github', ?, ?, ?)`,
    );

    for (const repo of items) {
      summary.reposScanned += 1;
      const desc = String(repo.description || '').trim();
      const homepage = String(repo.homepage || '').trim();
      const fullName = String(repo.full_name || '').trim();
      const htmlUrl = String(repo.html_url || '').trim();
      if (Boolean(repo.fork) || Number(repo.stargazers_count || 0) < 5 || (!desc && !homepage) || !fullName) continue;

      const handle = deriveGitHubProjectHandle(repo);
      if (!handle) continue;

      const wrapped = wrapUntrustedExternalData(`${fullName}: ${desc}`, { source: 'github_new_repo', url: htmlUrl });
      const rawRes = insertRaw.run(
        handle, `gh:${fullName}`,
        JSON.stringify({ full_name: fullName, html_url: htmlUrl, homepage, stars: Number(repo.stargazers_count || 0), created_at: String(repo.created_at || nowIso), wrapped_text: wrapped.wrapped.slice(0, 1200) }),
        wrapped.injection.detected ? 1 : 0, nowIso,
      );
      if (Number(rawRes.changes || 0) > 0) summary.rawEventsRecorded += 1;

      const safeHomepage = sanitizeProjectWebsiteUrl(/^https?:\/\//i.test(homepage) ? homepage : '');
      if (
        summary.tasksEnqueued >= maxEnqueue ||
        existsProj.get(handle) ||
        hasExistingProjectForDomain(opts.intelDb, safeHomepage) ||
        checkCatcherNoiseGate(noiseGate, { handle, text: `${fullName}: ${desc}` }).suppress
      ) {
        continue;
      }
      const enDesc = (desc || `New Web3 repository ${fullName} on GitHub.`).slice(0, 260);
      const zhDesc = `GitHub 早期 Web3 仓库 ${fullName}（⭐${Number(repo.stargazers_count || 0)}），待深度核验。`;
      // Never insert an orphan `observation` row when the analyst task is not enqueued
      if (enqueueRadarTask(opts.intelDb, handle, 'github_new_repo_discovery', 72, { full_name: fullName, html_url: htmlUrl, stars: Number(repo.stargazers_count || 0), homepage: safeHomepage }, nowIso)) {
        const ins = insertProj.run(handle, String(repo.name || handle), zhDesc, enDesc, safeHomepage, htmlUrl, nowIso, nowIso, nowIso);
        if (Number(ins.changes || 0) > 0) summary.discoveredProjects.push(handle);
        summary.tasksEnqueued += 1;
      }
      try {
        opts.intelDb.prepare(`UPDATE raw_events SET processed_status = 'processed' WHERE source_type = 'github_new_repo' AND external_id = ?`).run(`gh:${fullName}`);
      } catch { /* ignore */ }
    }
  } catch (err) {
    summary.errors.push(redactSecrets(`github:${String((err as Error)?.message || err)}`).slice(0, 140));
  } finally {
    githubRadarInFlight = false;
  }
  return summary;
}
