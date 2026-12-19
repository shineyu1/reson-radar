/**
 * Slow-Lane Multi-Channel Sentinels for Launchpad Monitor Agent 2.0.
 * Core 3-platform sweep across:
 *   1) GitHub Org New-Repo + Signal-Filtered Commits (ETag/304 cached, 15m throttled by runner)
 *   2) Official Websites, Config APIs & llms.txt (`slow-website-sentinels.ts`)
 *   3) On-Chain EIP-1967 Proxy Slots + OpenFour ModuleRegistry getPresetIds() Backstop
 * Optional Phase-2 channels (disabled by default):
 *   4) X/Twitter (`includeTwitter`, default false)
 *   5) Stealth TLS Subdomain Certificate Transparency (`includeCrtSh`, default false)
 */

import type { DatabaseSync } from 'node:sqlite';
import { LAUNCHPAD_SIGNAL_KEYWORDS, PLATFORM_MANIFESTS, type LaunchpadPlatformId } from './manifests.js';
import { checkAndUpdateSnapshot, ensureLaunchpadAgentV2Tables, shaShort } from './case-store.js';
import {
  callContractView,
  decodeUint256Array,
  fetchGithubApi,
  fetchGithubOrgRepos,
  fetchLatestTweetsFullText,
  fetchText,
  readStorage,
} from './slow-helpers.js';
import { runCrtSentinelsGroup, runTwitterSentinelsGroup } from './slow-social-sentinels.js';
import { fetchFourTemplateDetail } from './four-templates-sentinel.js';
import { runWebsiteSentinels, type CheckSnapFn } from './slow-website-sentinels.js';

export { fetchLatestTweetsFullText };

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const OPENFOUR_REGISTRY = '0x912cef0c3ae9ab6eb3ec87cab69371cfb317ab94';
const OPENFOUR_CORE = '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3';

export interface SentinelClue {
  caseKey: string;
  platform: LaunchpadPlatformId;
  source: 'github' | 'website' | 'js_bundle' | 'llms_txt' | 'crt_sh' | 'twitter' | 'contract';
  title: string;
  detail: string;
  actionUrl: string;
  meta?: {
    repo?: string;
    sha?: string;
    contracts?: string[];
    auto_armed_address?: string;
    tweetText?: string;
    handle?: string;
    keywords?: string[];
  };
}

export interface SlowSweepResult {
  checked: number;
  ok: number;
  failed: number;
  failed_keys: string[];
  baselines_created: number;
  clues: SentinelClue[];
  baseline_highlights: SentinelClue[];
  github_rate_limit_reset?: string;
}

export interface SlowSweepOptions {
  includeGithub?: boolean;
  includeTwitter?: boolean;
  twitterBaselineOnly?: boolean;
  includeCrtSh?: boolean;
  nowMs?: number;
  fetchFn?: typeof globalThis.fetch;
  githubToken?: string;
  readStorageFn?: typeof readStorage;
  callContractViewFn?: typeof callContractView;
}

export async function runSlowSentinelsSweep(
  appDb: DatabaseSync,
  opts: SlowSweepOptions = {}
): Promise<SlowSweepResult> {
  ensureLaunchpadAgentV2Tables(appDb);
  const includeGithub = opts.includeGithub ?? true;
  const includeTwitter = opts.includeTwitter ?? false;
  const includeCrtSh = opts.includeCrtSh ?? false;
  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  const readStorageImpl = opts.readStorageFn ?? readStorage;
  const callViewImpl = opts.callContractViewFn ?? callContractView;

  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let checked = 0;
  let okCount = 0;
  const failedKeys: string[] = [];
  let baselinesCreated = 0;
  let githubRateLimitReset: string | undefined;
  const clues: SentinelClue[] = [];
  const highlights: SentinelClue[] = [];

  const markResult = (key: string, succeeded: boolean, rateLimitReset?: string) => {
    if (succeeded) {
      okCount += 1;
    } else {
      failedKeys.push(key);
      if (rateLimitReset) githubRateLimitReset = rateLimitReset;
    }
  };

  const checkSnap: CheckSnapFn = (snapKey, platform, sourceType, fingerprint, summary, buildClue) => {
    checked += 1;
    const res = checkAndUpdateSnapshot(appDb, { snapKey, platform, sourceType, fingerprint, summary, nowIso });
    if (res.isFirstBaseline) {
      baselinesCreated += 1;
      const clue = buildClue(null);
      if (clue) highlights.push(clue);
    } else if (res.changed) {
      const clue = buildClue(res.prevSummary);
      if (clue) clues.push(clue);
    }
  };

  const runGithubGroup = async () => {
    const tasks: Array<Promise<void>> = [];
    const ghOpts = { githubToken: opts.githubToken, fetchFn: fetchImpl };
    for (const m of PLATFORM_MANIFESTS) {
      for (const org of m.github_orgs) {
        tasks.push((async () => {
          const snapKey = `github_org:${org}`;
          const res = await fetchGithubOrgRepos(org, ghOpts);
          if (!res.ok) {
            markResult(snapKey, false, res.rateLimitReset);
            return;
          }
          if (res.notModified) {
            checked += 1;
            markResult(snapKey, true);
            return;
          }
          if (res.repos.length === 0) {
            markResult(snapKey, false);
            return;
          }
          const names = res.repos.map((r) => r.fullName).sort();
          checkSnap(snapKey, m.id, 'github', shaShort(names.join(',')), { names }, (prev) => {
            const oldSet = new Set(Array.isArray(prev?.names) ? (prev.names as string[]) : []);
            const added = names.filter((n) => !oldSet.has(n));
            if (prev !== null && added.length === 0) return null;
            const firstNew = res.repos.find((r) => r.fullName === added[0]);
            return {
              caseKey: added[0] ? `${m.id}:github_org:${added[0]}` : `${m.id}:github_org:${org}`,
              platform: m.id,
              source: 'github',
              title: added.length > 0 ? `GitHub 组织 ${org} 发布新仓库：${added.join(', ')}` : `GitHub 组织 ${org} 仓库基线（${names.length} 个）`,
              detail: added.length > 0 ? `新仓库 ${added.join(', ')}：${firstNew?.description || '待查源码'}` : `当前仓库: ${names.slice(0, 8).join(', ')}`,
              actionUrl: added[0] ? `https://github.com/${added[0]}` : `https://github.com/${org}`,
              meta: { repo: added[0] || names[0] },
            };
          });
          markResult(snapKey, true);
        })());
      }
      for (const repo of m.github_repos) {
        tasks.push((async () => {
          const snapKey = `github:${repo}`;
          const res = await fetchGithubApi(`https://api.github.com/repos/${repo}/commits?per_page=3`, ghOpts);
          if (!res.ok) {
            markResult(snapKey, false, res.rateLimitReset);
            return;
          }
          if (res.notModified) {
            checked += 1;
            markResult(snapKey, true);
            return;
          }
          try {
            const commits = JSON.parse(res.text || '[]') as Array<{ sha?: string; commit?: { message?: string; author?: { date?: string } } }>;
            const latest = Array.isArray(commits) ? commits[0] : undefined;
            const sha = String(latest?.sha || '');
            if (!sha) {
              markResult(snapKey, false);
              return;
            }
            const msg = String(latest?.commit?.message || '').split('\n')[0];
            const date = String(latest?.commit?.author?.date || '');
            checkSnap(snapKey, m.id, 'github', sha, { sha, msg, date }, (prev) => {
              if (prev !== null && !LAUNCHPAD_SIGNAL_KEYWORDS.test(msg)) return null;
              return {
                caseKey: `${m.id}:github:${repo.split('/')[1]}`,
                platform: m.id,
                source: 'github',
                title: `GitHub ${repo} 新提交：${msg.slice(0, 70)}`,
                detail: `仓库 ${repo} 最新 commit (${sha.slice(0, 7)}, ${date}): ${msg}`,
                actionUrl: `https://github.com/${repo}/commit/${sha}`,
                meta: { repo, sha, keywords: [msg] },
              };
            });
            markResult(snapKey, true);
          } catch {
            markResult(snapKey, false);
          }
        })());
      }
    }
    await Promise.allSettled(tasks);
  };

  const runChainStateGroup = async () => {
    const tasks: Array<Promise<void>> = [];
    for (const m of PLATFORM_MANIFESTS) {
      for (const p of m.proxies) {
        tasks.push((async () => {
          const snapKey = `contract:${p.key}`;
          const impl = await readStorageImpl(p.address, p.slot, fetchImpl);
          if (!impl || impl === ZERO_ADDR) {
            markResult(snapKey, false);
            return;
          }
          checkSnap(snapKey, m.id, 'contract', impl, { impl, proxy: p.address }, (prev) => ({
            caseKey: `${m.id}:proxy:${p.key}`,
            platform: m.id,
            source: 'contract',
            title: `${p.label} 代理实现切换`,
            detail: `代理 ${p.address} 实现合约从 ${String(prev?.impl || '基线')} 切换为 ${impl}`,
            actionUrl: p.actionUrl,
            meta: { contracts: [impl, p.address] },
          }));
          markResult(snapKey, true);
        })());
      }
    }
    tasks.push((async () => {
      const snapKey = 'contract:openfour:preset_ids';
      const hex = await callViewImpl(OPENFOUR_REGISTRY, '0x831f2032', fetchImpl);
      if (!hex) {
        markResult(snapKey, false);
        return;
      }
      const ids = decodeUint256Array(hex).sort();
      if (ids.length === 0) {
        markResult(snapKey, false);
        return;
      }
      let addedIds: string[] = [];
      let presetClue: SentinelClue | null = null;
      checkSnap(snapKey, 'four', 'contract', shaShort(ids.join(',')), { ids }, (prev) => {
        const oldSet = new Set(Array.isArray(prev?.ids) ? (prev.ids as string[]) : []);
        const added = ids.filter((id) => !oldSet.has(id));
        if (prev !== null && added.length === 0) return null;
        if (prev !== null) addedIds = added;
        const clue: SentinelClue = {
          caseKey: added[0] ? `four:preset:${added[0]}` : 'four:preset:catalog',
          platform: 'four',
          source: 'contract',
          title: added.length > 0 ? `OpenFour ModuleRegistry 新增玩法 Preset：#${added.join(', #')}` : `OpenFour Preset 基线（${ids.length} 个）`,
          detail: added.length > 0 ? `新增链上 Preset ID: ${added.join(', ')}，可立即追踪 OpenFourCore 新发代币` : `当前 Preset 总数: ${ids.length}`,
          actionUrl: 'https://openfour.dev',
          meta: { contracts: [OPENFOUR_REGISTRY, OPENFOUR_CORE] },
        };
        if (prev !== null && added.length > 0) presetClue = clue;
        return clue;
      });
      if (presetClue && addedIds.length > 0) {
        const details = (await Promise.all(addedIds.slice(0, 3).map((id) => fetchFourTemplateDetail(id, fetchImpl)))).filter(
          (d): d is NonNullable<typeof d> => d !== null
        );
        if (details.length > 0) {
          const targetClue = presetClue as SentinelClue;
          const summaryList = details.map((d) => `#${d.id} ${d.name}[${d.status}]${d.summaryZh ? `：${d.summaryZh}` : ''}`);
          targetClue.title = `OpenFour ModuleRegistry 新增玩法 Preset：#${addedIds.join(', #')} (${details.map((d) => d.name).join(', ')})`;
          targetClue.detail = `新增链上 Preset ID: ${addedIds.join(', ')}；官网模板解析：${summaryList.join(' | ')}；可立即追踪 OpenFourCore 新发代币`;
        }
      }
      markResult(snapKey, true);
    })());
    await Promise.allSettled(tasks);
  };

  const textFetch = (u: string, h?: Record<string, string>, ms?: number) => fetchText(u, h, ms, fetchImpl);

  await Promise.allSettled([
    ...(includeGithub ? [runGithubGroup()] : []),
    runWebsiteSentinels(checkSnap, { fetchFn: textFetch, rawFetchFn: fetchImpl, onResult: markResult }),
    runChainStateGroup(),
    ...(includeTwitter
      ? [runTwitterSentinelsGroup({ appDb, nowMs, nowIso, clues, checkSnap, onResult: markResult, twitterBaselineOnly: opts.twitterBaselineOnly, fetchFn: fetchImpl })]
      : []),
    ...(includeCrtSh
      ? [runCrtSentinelsGroup({ checkSnap, onResult: markResult, fetchFn: fetchImpl })]
      : []),
  ]);

  return {
    checked,
    ok: okCount,
    failed: failedKeys.length,
    failed_keys: failedKeys.sort(),
    baselines_created: baselinesCreated,
    clues,
    baseline_highlights: highlights,
    ...(githubRateLimitReset ? { github_rate_limit_reset: githubRateLimitReset } : {}),
  };
}
