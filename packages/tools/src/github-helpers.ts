import { getHeader, safeJsonParse, type FetchFn } from './types.js';

export const GITHUB_TIMEOUT_MS = 5_000;
export const GITHUB_SILENCE_DAYS_MS = 30 * 86400_000;
export const GITHUB_RECENT_WINDOW_MS = 24 * 3600_000;
export const GITHUB_RATE_LIMIT_FLOOR = 3;
export const GITHUB_RATE_RESET_BUFFER_SEC = 10;

export const RELEASE_KEYWORD_RE = /mainnet|v1\.|contract|release|launch|\btge\b/i;
export const SENSITIVE_REPO_RE = /contract|token|airdrop|mint|claim|presale|staking/i;
export const MAIN_BRANCH_RE = /^(?:refs\/heads\/)?(?:main|master)$/i;

const RESERVED_GITHUB_PATHS = new Set([
  'about', 'account', 'apps', 'blog', 'collections', 'contact', 'customer-stories',
  'enterprise', 'events', 'explore', 'features', 'gist', 'issues', 'join', 'login',
  'marketplace', 'new', 'notifications', 'orgs', 'pricing', 'pulls', 'readme',
  'search', 'security', 'settings', 'signup', 'site', 'sponsors', 'status',
  'team', 'topics', 'trending', 'users',
]);

export const IGNORED_BOT_CONTRIBUTORS = new Set([
  'dependabot[bot]',
  'github-actions[bot]',
  'renovate[bot]',
  'vercel[bot]',
  'codecov[bot]',
]);

export interface GitHubTarget {
  kind: 'repo' | 'org';
  owner: string;
  repo: string | null;
  target: string;
}

export interface GitHubContributor {
  login: string;
  id: number;
  contributions: number;
  htmlUrl: string;
}

export function parseGitHubTargetFromText(raw = ''): GitHubTarget | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(s)) {
    const [owner, repoRaw] = s.split('/');
    const repo = repoRaw!.replace(/\.git$/i, '');
    if (RESERVED_GITHUB_PATHS.has(owner!.toLowerCase())) return null;
    return { kind: 'repo', owner: owner!, repo, target: `${owner}/${repo}` };
  }
  const re = /(?:https?:\/\/)?(?:www\.)?github\.com\/([a-zA-Z0-9_.-]+)(?:\/([a-zA-Z0-9_.-]+))?/gi;
  let fallbackOrg: GitHubTarget | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const owner = String(m[1] || '').trim();
    const repoRaw = String(m[2] || '').trim().replace(/\.git$/i, '');
    if (!owner || RESERVED_GITHUB_PATHS.has(owner.toLowerCase())) continue;
    if (
      repoRaw &&
      !['issues', 'pulls', 'actions', 'projects', 'wiki', 'security', 'releases', 'tags', 'commits', 'blob', 'tree'].includes(
        repoRaw.toLowerCase()
      )
    ) {
      return { kind: 'repo', owner, repo: repoRaw, target: `${owner}/${repoRaw}` };
    }
    if (!fallbackOrg) fallbackOrg = { kind: 'org', owner, repo: null, target: owner };
  }
  if (fallbackOrg) return fallbackOrg;
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,38}$/.test(s) && !RESERVED_GITHUB_PATHS.has(s.toLowerCase())) {
    return { kind: 'org', owner: s, repo: null, target: s };
  }
  return null;
}

export function parseScopedHeaderMap(raw: string | null | undefined, defaultScope = 'releases'): Record<string, string> {
  const str = String(raw || '').trim();
  if (!str) return {};
  if (str.startsWith('{')) {
    const parsed = safeJsonParse<Record<string, unknown>>(str, {});
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const val = String(v || '').trim();
      if (val) out[k.trim().toLowerCase()] = val;
    }
    return out;
  }
  return { [defaultScope]: str };
}

export function serializeScopedHeaderMap(map: Record<string, string>): string | null {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    const val = String(v || '').trim();
    if (val) clean[k] = val;
  }
  return Object.keys(clean).length > 0 ? JSON.stringify(clean) : null;
}

export function parseGitHubRateLimit(status: number, headers: Headers | undefined, nowMs: number) {
  const remainingRaw = getHeader(headers, 'x-ratelimit-remaining');
  const resetRaw = getHeader(headers, 'x-ratelimit-reset');
  const retryAfterRaw = getHeader(headers, 'retry-after');
  const remaining = remainingRaw !== null && remainingRaw !== '' && Number.isFinite(Number(remainingRaw)) ? Number(remainingRaw) : null;
  const resetEpochSec = resetRaw !== null && resetRaw !== '' && Number.isFinite(Number(resetRaw)) ? Number(resetRaw) : null;
  const retryAfterSec = retryAfterRaw !== null && retryAfterRaw !== '' && Number.isFinite(Number(retryAfterRaw)) ? Number(retryAfterRaw) : null;

  const hardBlocked = status === 403 || status === 429;
  const tripped = hardBlocked || (remaining !== null && remaining <= GITHUB_RATE_LIMIT_FLOOR);
  if (!tripped) return { tripped: false, hardBlocked: false, resetIso: null as string | null };

  const resetMs =
    resetEpochSec && resetEpochSec > 0
      ? (resetEpochSec + GITHUB_RATE_RESET_BUFFER_SEC) * 1000
      : retryAfterSec && retryAfterSec > 0
        ? nowMs + (retryAfterSec + GITHUB_RATE_RESET_BUFFER_SEC) * 1000
        : nowMs + 70_000;
  return { tripped: true, hardBlocked, resetIso: new Date(resetMs).toISOString() };
}

export async function fetchGitHubJson(
  url: string,
  opts: { fetchFn: FetchFn; etag?: string; lastModified?: string; timeoutMs: number; token?: string }
) {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'AlphaRadar-Watcher/5.0',
  };
  if (opts.etag) headers['If-None-Match'] = opts.etag;
  if (opts.lastModified) headers['If-Modified-Since'] = opts.lastModified;
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;

  try {
    const res = await opts.fetchFn(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    const status = Number(res.status || 0);
    const data = status === 200 ? await res.json().catch(() => null) : null;
    return {
      ok: status === 200 || status === 304,
      status,
      notModified: status === 304,
      etag: getHeader(res.headers, 'etag') || '',
      lastModified: getHeader(res.headers, 'last-modified') || '',
      headers: res.headers,
      data,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      notModified: false,
      etag: '',
      lastModified: '',
      headers: undefined,
      data: null,
      error: String((err as Error)?.message || err),
    };
  }
}

export function extractCommitTs(commitItem: Record<string, unknown>) {
  const commit = (commitItem.commit ?? {}) as Record<string, unknown>;
  const iso =
    (commit.committer as Record<string, unknown>)?.date ||
    (commit.author as Record<string, unknown>)?.date ||
    commitItem.date ||
    '';
  const ms = Date.parse(String(iso || ''));
  return Number.isFinite(ms) ? { iso: new Date(ms).toISOString(), ms } : null;
}

export function findSharedContributors(
  projectContributors: Record<string, GitHubContributor[]>
): Array<{ login: string; id: number; projects: string[] }> {
  const byLogin = new Map<string, { login: string; id: number; projects: Set<string> }>();
  for (const [projectHandle, contributors] of Object.entries(projectContributors)) {
    for (const c of contributors || []) {
      const low = String(c.login || '').toLowerCase();
      if (!low || IGNORED_BOT_CONTRIBUTORS.has(low)) continue;
      let entry = byLogin.get(low);
      if (!entry) {
        entry = { login: c.login, id: c.id, projects: new Set() };
        byLogin.set(low, entry);
      }
      entry.projects.add(projectHandle);
    }
  }
  return Array.from(byLogin.values())
    .filter((e) => e.projects.size >= 2)
    .map((e) => ({ login: e.login, id: e.id, projects: Array.from(e.projects).sort() }));
}
