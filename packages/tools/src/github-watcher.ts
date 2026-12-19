import {
  createEvidenceRef,
  errResult,
  okResult,
  type FetchFn,
  type ToolResult,
} from './types.js';
import {
  GITHUB_RECENT_WINDOW_MS,
  GITHUB_SILENCE_DAYS_MS,
  GITHUB_TIMEOUT_MS,
  IGNORED_BOT_CONTRIBUTORS,
  MAIN_BRANCH_RE,
  RELEASE_KEYWORD_RE,
  SENSITIVE_REPO_RE,
  extractCommitTs,
  fetchGitHubJson,
  parseGitHubRateLimit,
  parseGitHubTargetFromText,
  parseScopedHeaderMap,
  serializeScopedHeaderMap,
  type GitHubContributor,
} from './github-helpers.js';

export * from './github-helpers.js';

export interface GitHubWatchEvent {
  dimension: 'github';
  event_type: 'github_sensitive_repo' | 'github_release' | 'github_commit_burst';
  summary_zh: string;
  summary_en: string;
  evidence_url: string;
  detected_at: string;
  dedup_seed: string;
}

export interface GitHubPrevState {
  github_target?: string | null;
  github_etag?: string | null;
  github_last_modified?: string | null;
  github_last_release_tag?: string | null;
  github_last_repo_seen?: string | null;
  github_last_commit_at?: string | null;
  github_rate_reset_at?: string | null;
}

export interface GitHubWatchData {
  githubTarget: string;
  kind: 'repo' | 'org';
  notModified: boolean;
  rateLimited: boolean;
  rateResetAt: string | null;
  requests: number;
  nextState: GitHubPrevState;
  events: GitHubWatchEvent[];
  contributors: GitHubContributor[];
}

export async function checkProjectGitHub(params: {
  targetText: string;
  prevState?: GitHubPrevState | null;
  includeContributors?: boolean;
  fetchFn?: FetchFn;
  nowMs?: number;
  timeoutMs?: number;
  githubToken?: string;
}): Promise<ToolResult<GitHubWatchData>> {
  const resolved = parseGitHubTargetFromText(params.targetText || params.prevState?.github_target || '');
  if (!resolved) return errResult('INVALID_GITHUB_TARGET', 'Unable to resolve GitHub org or owner/repo target');

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const prevState = params.prevState || {};
  const fetchFn = params.fetchFn || fetch;
  const timeoutMs = params.timeoutMs ?? GITHUB_TIMEOUT_MS;
  const token = params.githubToken ?? process.env.GITHUB_TOKEN ?? '';

  if (prevState.github_rate_reset_at) {
    const resetMs = Date.parse(prevState.github_rate_reset_at);
    if (Number.isFinite(resetMs) && nowMs < resetMs) {
      return errResult('GITHUB_RATE_LIMIT_COOLDOWN', `Rate limit cooldown active until ${prevState.github_rate_reset_at}`);
    }
  }

  const etagMap = parseScopedHeaderMap(prevState.github_etag, resolved.kind === 'org' ? 'org' : 'releases');
  const lastModMap = parseScopedHeaderMap(prevState.github_last_modified, resolved.kind === 'org' ? 'org' : 'releases');
  let nextReleaseTag = prevState.github_last_release_tag || null;
  let nextRepoSeen = prevState.github_last_repo_seen || null;
  let nextCommitAt = prevState.github_last_commit_at || null;
  let nextRateResetAt: string | null = null;
  let rateLimited = false;
  let requests = 0;
  const events: GitHubWatchEvent[] = [];
  const contributors: GitHubContributor[] = [];

  if (resolved.kind === 'org') {
    const url = `https://api.github.com/orgs/${encodeURIComponent(resolved.owner)}/repos?sort=created&direction=desc&per_page=10`;
    requests++;
    const resp = await fetchGitHubJson(url, { fetchFn, etag: etagMap.org, lastModified: lastModMap.org, timeoutMs, token });
    const rl = parseGitHubRateLimit(resp.status, resp.headers, nowMs);
    if (rl.tripped) {
      rateLimited = true;
      nextRateResetAt = rl.resetIso;
    }
    if (rl.hardBlocked) return errResult('GITHUB_RATE_LIMITED', `GitHub HTTP ${resp.status} rate limited`);
    if (!resp.ok) return errResult(`GITHUB_HTTP_${resp.status}`, resp.error || `GitHub HTTP ${resp.status}`);

    if (!resp.notModified && Array.isArray(resp.data)) {
      if (resp.etag) etagMap.org = resp.etag;
      if (resp.lastModified) lastModMap.org = resp.lastModified;
      const prevSeen = new Set(String(prevState.github_last_repo_seen || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
      const names: string[] = [];
      for (const repo of resp.data as Array<Record<string, unknown>>) {
        const repoName = String(repo.name || '').trim();
        if (!repoName) continue;
        names.push(repoName);
        const low = repoName.toLowerCase();
        const createdMs = Date.parse(String(repo.created_at || ''));
        const recent = Number.isFinite(createdMs) && nowMs - createdMs <= GITHUB_RECENT_WINDOW_MS;
        if (!prevSeen.has(low) && SENSITIVE_REPO_RE.test(repoName) && (prevSeen.size > 0 || recent)) {
          events.push({
            dimension: 'github',
            event_type: 'github_sensitive_repo',
            summary_zh: `代码库新增敏感仓库「${repoName}」`,
            summary_en: `New sensitive repository created: ${repoName}`,
            evidence_url: String(repo.html_url || `https://github.com/${resolved.owner}/${repoName}`),
            detected_at: nowIso,
            dedup_seed: `repo:${resolved.owner.toLowerCase()}/${low}`,
          });
        }
      }
      if (names.length > 0) nextRepoSeen = Array.from(new Set([...names, ...prevSeen])).slice(0, 30).join(',');
    }

    return okResult(
      {
        githubTarget: resolved.target,
        kind: 'org',
        notModified: resp.notModified,
        rateLimited,
        rateResetAt: nextRateResetAt,
        requests,
        nextState: {
          github_target: resolved.target,
          github_etag: serializeScopedHeaderMap(etagMap),
          github_last_modified: serializeScopedHeaderMap(lastModMap),
          github_last_repo_seen: nextRepoSeen,
          github_rate_reset_at: nextRateResetAt,
        },
        events,
        contributors,
      },
      [createEvidenceRef({ source_type: 'github', source_url: `https://github.com/${resolved.owner}`, tool_name: 'github_watch_check', fetched_at: nowIso, excerpt: resp.notModified ? '304 Not Modified' : `${events.length} org events` })]
    );
  }

  const ownerEnc = encodeURIComponent(resolved.owner);
  const repoEnc = encodeURIComponent(resolved.repo!);
  let releasesNotMod = false;
  let commitsNotMod = false;

  requests++;
  const relResp = await fetchGitHubJson(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/releases?per_page=5`, {
    fetchFn, etag: etagMap.releases, lastModified: lastModMap.releases, timeoutMs, token,
  });
  const relRl = parseGitHubRateLimit(relResp.status, relResp.headers, nowMs);
  if (relRl.tripped) {
    rateLimited = true;
    nextRateResetAt = relRl.resetIso;
  }
  if (relRl.hardBlocked) return errResult('GITHUB_RATE_LIMITED', `GitHub HTTP ${relResp.status} rate limited`);
  if (!relResp.ok && relResp.status !== 404) return errResult(`GITHUB_HTTP_${relResp.status}`, relResp.error || `GitHub HTTP ${relResp.status}`);

  if (relResp.notModified) {
    releasesNotMod = true;
  } else if (relResp.status === 200) {
    if (relResp.etag) etagMap.releases = relResp.etag;
    if (relResp.lastModified) lastModMap.releases = relResp.lastModified;
    const latest = Array.isArray(relResp.data) ? (relResp.data[0] as Record<string, unknown> | undefined) : undefined;
    const tagName = String(latest?.tag_name || latest?.name || '').trim();
    if (tagName && tagName !== prevState.github_last_release_tag) {
      if (RELEASE_KEYWORD_RE.test(tagName) || RELEASE_KEYWORD_RE.test(String(latest?.name || ''))) {
        events.push({
          dimension: 'github',
          event_type: 'github_release',
          summary_zh: `代码库发布关键版本 ${tagName}`,
          summary_en: `Critical GitHub release published: ${tagName}`,
          evidence_url: String(latest?.html_url || `https://github.com/${resolved.target}/releases/tag/${encodeURIComponent(tagName)}`),
          detected_at: nowIso,
          dedup_seed: `release:${resolved.target.toLowerCase()}:${tagName.toLowerCase()}`,
        });
      }
      nextReleaseTag = tagName;
    }
  }

  if (!rateLimited) {
    requests++;
    const comResp = await fetchGitHubJson(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/commits?per_page=5`, {
      fetchFn, etag: etagMap.commits, lastModified: lastModMap.commits, timeoutMs, token,
    });
    const comRl = parseGitHubRateLimit(comResp.status, comResp.headers, nowMs);
    if (comRl.tripped) {
      rateLimited = true;
      nextRateResetAt = comRl.resetIso;
    }
    if (comResp.notModified) {
      commitsNotMod = true;
    } else if (comResp.status === 200 && Array.isArray(comResp.data) && comResp.data.length > 0) {
      if (comResp.etag) etagMap.commits = comResp.etag;
      if (comResp.lastModified) lastModMap.commits = comResp.lastModified;
      const latestCommit = comResp.data[0] as Record<string, unknown>;
      const branch = String(latestCommit.branch || latestCommit.ref || '').trim();
      const latestTs = extractCommitTs(latestCommit);
      if (latestTs && (!branch || MAIN_BRANCH_RE.test(branch))) {
        const within24h = latestTs.ms <= nowMs + 60_000 && nowMs - latestTs.ms <= GITHUB_RECENT_WINDOW_MS;
        const prevDbMs = prevState.github_last_commit_at ? Date.parse(prevState.github_last_commit_at) : NaN;
        const prevListTs = comResp.data.length >= 2 ? extractCommitTs(comResp.data[1] as Record<string, unknown>) : null;
        const silentViaDb = Number.isFinite(prevDbMs) && latestTs.ms - prevDbMs >= GITHUB_SILENCE_DAYS_MS;
        const silentViaHistory = prevListTs !== null && latestTs.ms - prevListTs.ms >= GITHUB_SILENCE_DAYS_MS;
        const isNew = !prevState.github_last_commit_at || prevState.github_last_commit_at !== latestTs.iso;
        if (within24h && isNew && (silentViaDb || silentViaHistory)) {
          const sha = String(latestCommit.sha || '').slice(0, 12);
          events.push({
            dimension: 'github',
            event_type: 'github_commit_burst',
            summary_zh: '代码库沉寂 30 天后突发主干更新',
            summary_en: 'Sudden main-branch commit burst after >=30d silence',
            evidence_url: String(latestCommit.html_url || `https://github.com/${resolved.target}/commit/${sha}`),
            detected_at: nowIso,
            dedup_seed: `commit:${resolved.target.toLowerCase()}:${sha || latestTs.iso.slice(0, 10)}`,
          });
        }
        nextCommitAt = latestTs.iso;
      }
    }
  }

  if (params.includeContributors && !rateLimited) {
    requests++;
    const contribResp = await fetchGitHubJson(`https://api.github.com/repos/${ownerEnc}/${repoEnc}/contributors?per_page=15`, {
      fetchFn, etag: etagMap.contributors, timeoutMs, token,
    });
    if (contribResp.status === 200 && Array.isArray(contribResp.data)) {
      if (contribResp.etag) etagMap.contributors = contribResp.etag;
      for (const c of contribResp.data as Array<Record<string, unknown>>) {
        const login = String(c.login || '').trim();
        if (!login || IGNORED_BOT_CONTRIBUTORS.has(login.toLowerCase())) continue;
        contributors.push({
          login,
          id: Number(c.id || 0),
          contributions: Number(c.contributions || 0),
          htmlUrl: String(c.html_url || `https://github.com/${login}`),
        });
      }
    }
  }

  return okResult(
    {
      githubTarget: resolved.target,
      kind: 'repo',
      notModified: Boolean(releasesNotMod && commitsNotMod),
      rateLimited,
      rateResetAt: nextRateResetAt,
      requests,
      nextState: {
        github_target: resolved.target,
        github_etag: serializeScopedHeaderMap(etagMap),
        github_last_modified: serializeScopedHeaderMap(lastModMap),
        github_last_release_tag: nextReleaseTag,
        github_last_commit_at: nextCommitAt,
        github_rate_reset_at: nextRateResetAt,
      },
      events,
      contributors,
    },
    [createEvidenceRef({ source_type: 'github', source_url: `https://github.com/${resolved.target}`, tool_name: 'github_watch_check', fetched_at: nowIso, excerpt: releasesNotMod && commitsNotMod ? '304 Not Modified' : `${events.length} repo events, ${contributors.length} contributors` })]
  );
}
