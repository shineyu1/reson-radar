/**
 * Reson V2.1 Wave 2 Source 2 — $0 Free GitHub Launchpad & Watchlist Org Radar.
 * Upgrades `github_web3_radar` to:
 *  1. Run enabled by default (0 paid keys; optional `GITHUB_TOKEN`; graceful 403/429 cooldown backoff)
 *  2. Scan newly created (<=7d) launchpad repos (`bonding curve`, `meme launchpad`, `ekubo`, `uniswap v4`, `token launchpad`)
 *     with 0-Token tutorial/fork/boilerplate filtering -> direct `observation` + `meme_launchpad`
 *  3. Watch `LAUNCHPAD_WATCHLIST` entries with `github_org` for fresh public repos -> `launchpad_mode_events` + `signal_pool`
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  HARD_INFRA_HANDLES,
  LAUNCHPAD_WATCHLIST,
  extractHandleString,
  redactSecrets,
  type LaunchpadWatchlistEntry,
} from '@reson/core';
import { sanitizeProjectWebsiteUrl } from '@reson/tools';
import {
  LAUNCHPAD_EVENT_MAX_AGE_MS,
  ingestLaunchpadModeCandidate,
} from '../launchpad-radar/noise-funnel.js';
import {
  buildWatchlistExclusionSets,
  derivePlaceholderHandleFromDomain,
  extractOfficialXHandle,
  insertDiscoveredLaunchpadProject,
  isIgnoredOrInfraDomain,
  isWave2RadarEnvEnabled,
  loadExistingProjectSets,
  normalizeDomainFromRaw,
} from './free-launchpad-discovery-shared.js';

export const GITHUB_WEB3_RADAR_INTERVAL_MS = 90 * 60 * 1000;
const DEFAULT_GH_TIMEOUT_MS = 10_000;
const DEFAULT_GH_COOLDOWN_MS = 15 * 60 * 1000;

const TUTORIAL_OR_BOILERPLATE_RE =
  /\b(?:tutorial|boilerplate|starter[\s_-]*kit|template|example|homework|course|workshop|demo[\s_-]*app|awesome[\s_-]*list|fork[\s_-]*of|clone[\s_-]*of|playground|scaffold|learning[\s_-]*solidity|practice)\b/i;

const LAUNCHPAD_REPO_CUE_RE =
  /\b(?:launchpad|launch[\s_-]*pad|bonding[\s_-]*curve|memepad|fair[\s_-]*launch|meme(?:coin)?[\s_-]*launch(?:pad|er)?|token[\s_-]*launch(?:pad)?|ekubo[\s_-]*launch|uniswap[\s_-]*v4[\s_-]*launch)\b|\.fun\b/i;

const AT_HANDLE_RE = /(?:^|[\s(（\[,/|])@([a-zA-Z0-9_]{3,28})\b/g;
const URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const GENERIC_MENTION_SKIP = new Set([
  'everyone', 'here', 'admin', 'support', 'team', 'github', 'web3', 'defi',
  'solana', 'ethereum', 'base', 'bsc', 'starknet', 'rise', 'uniswap', 'ekubo',
]);

let githubCooldownUntilMs = 0;

export function resetGitHubRadarCooldownForTest(): void {
  githubCooldownUntilMs = 0;
}

export function isGitHubRadarInCooldown(nowMs: number): boolean {
  return nowMs < githubCooldownUntilMs;
}

export function recordGitHubRateLimit(res: Response, nowMs: number): void {
  let waitMs = DEFAULT_GH_COOLDOWN_MS;
  const retryAfter = Number(res.headers?.get?.('retry-after') || '');
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    waitMs = Math.max(60_000, Math.min(3_600_000, retryAfter * 1000));
  } else {
    const resetEpoch = Number(res.headers?.get?.('x-ratelimit-reset') || '');
    if (Number.isFinite(resetEpoch) && resetEpoch * 1000 > nowMs) {
      waitMs = Math.max(60_000, Math.min(3_600_000, resetEpoch * 1000 - nowMs));
    }
  }
  githubCooldownUntilMs = nowMs + waitMs;
}

export function isGitHubWeb3RadarEnabled(
  env: Record<string, string | undefined>,
  sensorsEnabled: boolean,
): boolean {
  return isWave2RadarEnvEnabled(env, 'GITHUB_WEB3_RADAR_ENABLED', sensorsEnabled);
}

export function buildGitHubHeaders(env: Record<string, string | undefined>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Reson-GitHub-Radar/2.1',
  };
  const ghToken = String(env.GITHUB_TOKEN || '').trim();
  if (ghToken) headers.Authorization = `Bearer ${ghToken}`;
  return headers;
}

function extractAtHandle(text: string): string {
  AT_HANDLE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AT_HANDLE_RE.exec(text)) !== null) {
    const h = (extractHandleString(m[1] || '') || '').toLowerCase();
    if (!h || h.length < 3 || HARD_INFRA_HANDLES.has(h) || GENERIC_MENTION_SKIP.has(h)) continue;
    return h;
  }
  return '';
}

function extractRepoWebsite(homepage: string, description: string): string {
  const cleanHome = sanitizeProjectWebsiteUrl(/^https?:\/\//i.test(homepage) ? homepage : homepage ? `https://${homepage}` : '');
  if (cleanHome) {
    const dom = normalizeDomainFromRaw(cleanHome);
    if (dom && !isIgnoredOrInfraDomain(dom)) return cleanHome;
  }
  const urls = description.match(URL_RE) || [];
  for (const raw of urls) {
    const clean = sanitizeProjectWebsiteUrl(raw);
    if (!clean) continue;
    const dom = normalizeDomainFromRaw(clean);
    if (dom && !isIgnoredOrInfraDomain(dom)) return clean;
  }
  return '';
}

export interface GitHubLaunchpadDiscoveryOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxEnqueue?: number;
  watchlist?: ReadonlyArray<LaunchpadWatchlistEntry>;
  includeOrgWatch?: boolean;
}

export interface GitHubLaunchpadDiscoverySummary {
  reposScanned: number;
  launchpadProjects: string[];
  tasksEnqueued: number;
  orgReposChecked: number;
  orgModeEventsCreated: number;
  filteredOut: number;
  rateLimited: boolean;
  errors: string[];
}

export async function runGitHubLaunchpadDiscoveryOnce(
  opts: GitHubLaunchpadDiscoveryOptions,
): Promise<GitHubLaunchpadDiscoverySummary> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const maxEnqueue = Math.max(1, Math.min(10, opts.maxEnqueue ?? 4));
  const since7d = new Date(nowMs - 7 * 86_400_000).toISOString().slice(0, 10);
  const headers = buildGitHubHeaders(env);

  const summary: GitHubLaunchpadDiscoverySummary = {
    reposScanned: 0,
    launchpadProjects: [],
    tasksEnqueued: 0,
    orgReposChecked: 0,
    orgModeEventsCreated: 0,
    filteredOut: 0,
    rateLimited: false,
    errors: [],
  };

  if (isGitHubRadarInCooldown(nowMs)) {
    summary.rateLimited = true;
    return summary;
  }

  const watchlist = opts.watchlist ?? LAUNCHPAD_WATCHLIST;
  const existing = loadExistingProjectSets(opts.intelDb);
  const watchlistSets = buildWatchlistExclusionSets(watchlist);

  const queries = [
    `("bonding curve" launchpad OR "meme launchpad") created:>=${since7d}`,
    `("ekubo launchpad" OR "uniswap v4 launchpad" OR "token launchpad") created:>=${since7d}`,
  ];

  for (const rawQuery of queries) {
    if (isGitHubRadarInCooldown(nowMs)) {
      summary.rateLimited = true;
      break;
    }
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(rawQuery)}&sort=updated&order=desc&per_page=10`;
    try {
      const res = await fetchFn(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(DEFAULT_GH_TIMEOUT_MS),
      });
      if (res.status === 403 || res.status === 429) {
        recordGitHubRateLimit(res, nowMs);
        summary.rateLimited = true;
        break;
      }
      if (!res.ok) continue;

      const body = (await res.json().catch(() => ({}))) as { items?: Array<Record<string, unknown>> };
      const items = Array.isArray(body.items) ? body.items : [];

      for (const repo of items) {
        summary.reposScanned += 1;
        const fullName = String(repo.full_name || '').trim();
        const name = String(repo.name || '').trim();
        const desc = String(repo.description || '').trim();
        const homepage = String(repo.homepage || '').trim();
        const htmlUrl = String(repo.html_url || '').trim();
        const topics = Array.isArray(repo.topics) ? repo.topics.map((t) => String(t || '')).join(' ') : '';
        const size = repo.size !== undefined ? Number(repo.size) : 1;

        if (!fullName || Boolean(repo.fork) || Boolean(repo.archived) || Boolean(repo.disabled)) {
          summary.filteredOut += 1;
          continue;
        }
        if (size === 0 && !desc && !homepage) {
          summary.filteredOut += 1;
          continue;
        }
        const blob = `${fullName} ${name} ${desc} ${topics} ${homepage}`;
        if (TUTORIAL_OR_BOILERPLATE_RE.test(blob) || !LAUNCHPAD_REPO_CUE_RE.test(blob)) {
          summary.filteredOut += 1;
          continue;
        }

        const websiteUrl = extractRepoWebsite(homepage, desc);
        const rootDomain = normalizeDomainFromRaw(websiteUrl);
        const xHandle =
          extractOfficialXHandle(`${desc} ${homepage}`) ||
          extractAtHandle(desc) ||
          (rootDomain ? derivePlaceholderHandleFromDomain(rootDomain) : '');

        if (!xHandle) {
          summary.filteredOut += 1;
          continue;
        }
        if (
          existing.handles.has(xHandle) ||
          watchlistSets.handles.has(xHandle) ||
          (rootDomain && (existing.domains.has(rootDomain) || watchlistSets.domains.has(rootDomain)))
        ) {
          summary.filteredOut += 1;
          continue;
        }

        const write = insertDiscoveredLaunchpadProject(opts.intelDb, {
          handle: xHandle,
          displayName: name || xHandle,
          websiteUrl,
          canonicalRootDomain: rootDomain,
          githubUrl: htmlUrl,
          oneLinerZh: `GitHub 早期发射台开源仓 ${fullName}（⭐${Number(repo.stargazers_count || 0)}）：${(desc || '新发射台协议仓库').slice(0, 180)}`,
          oneLinerEn: `Early launchpad repository ${fullName} on GitHub: ${(desc || 'New token/meme launchpad').slice(0, 180)}`,
          firstDiscoverer: 'github_web3_radar',
          rawSourceType: 'github_launchpad_repo',
          rawExternalId: `gh_lp:${fullName.toLowerCase()}`,
          rawPayload: { full_name: fullName, html_url: htmlUrl, homepage: websiteUrl, stars: Number(repo.stargazers_count || 0), description: desc.slice(0, 260) },
          taskType: 'github_launchpad_discovery',
          taskPriority: 74,
          enqueueAnalystTask: summary.tasksEnqueued < maxEnqueue,
          nowIso,
        });
        if (write.projectInserted) {
          existing.handles.add(xHandle);
          if (rootDomain) existing.domains.add(rootDomain);
          summary.launchpadProjects.push(xHandle);
          if (write.taskEnqueued) summary.tasksEnqueued += 1;
        } else {
          summary.filteredOut += 1;
        }
      }
    } catch (err) {
      summary.errors.push(redactSecrets(`gh_lp_search:${String((err as Error)?.message || err)}`).slice(0, 120));
    }
  }

  if (opts.includeOrgWatch !== false && !summary.rateLimited) {
    const orgEntries = watchlist.filter((w) => String(w.github_org || '').trim().length > 0);
    for (const lp of orgEntries) {
      if (isGitHubRadarInCooldown(nowMs)) {
        summary.rateLimited = true;
        break;
      }
      const org = String(lp.github_org || '').trim();
      const orgUrl = `https://api.github.com/orgs/${encodeURIComponent(org)}/repos?sort=created&direction=desc&per_page=5`;
      try {
        const res = await fetchFn(orgUrl, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(DEFAULT_GH_TIMEOUT_MS),
        });
        if (res.status === 403 || res.status === 429) {
          recordGitHubRateLimit(res, nowMs);
          summary.rateLimited = true;
          break;
        }
        if (!res.ok) continue;
        const repos = (await res.json().catch(() => [])) as unknown;
        if (!Array.isArray(repos)) continue;

        for (const item of repos) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          summary.orgReposChecked += 1;
          if (Boolean(r.fork) || Boolean(r.archived)) continue;
          const repoName = String(r.name || '').trim();
          const createdAt = String(r.created_at || '').trim();
          const createdTs = Date.parse(createdAt);
          if (!repoName || !Number.isFinite(createdTs) || nowMs - createdTs > LAUNCHPAD_EVENT_MAX_AGE_MS) continue;

          const desc = String(r.description || '').trim();
          const htmlUrl = String(r.html_url || `https://github.com/${org}/${repoName}`).trim();
          const ingested = await ingestLaunchpadModeCandidate(
            opts.intelDb,
            {
              launchpad: lp,
              sourceChannel: 'github',
              rawText: `[github:${org}/${repoName}] ${desc || 'New public repository created'}`,
              sourceUrl: htmlUrl,
              heuristicModeName: repoName,
              heuristicStage: 'live',
              heuristicSummaryZh: `${lp.name} 官方 GitHub（${org}）新建公开仓库「${repoName}」${desc ? `：${desc.slice(0, 120)}` : ''}`,
              publishedAtIso: createdAt,
              occurredAtIso: nowIso,
            },
            { nowMs },
          );
          if (ingested.inserted) summary.orgModeEventsCreated += 1;
        }
      } catch (err) {
        summary.errors.push(redactSecrets(`gh_org:${org}:${String((err as Error)?.message || err)}`).slice(0, 120));
      }
    }
  }

  return summary;
}
