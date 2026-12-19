/**
 * Shared DB-backed Catcher Noise Gate (`catcher-noise-gate.ts`, <75 lines).
 * Loads dynamic chain-official / roster official handles & Owner-whitelisted old protocols
 * once per catcher tick and delegates every candidate decision to `@reson/core`'s
 * `shouldSuppressCatcherCandidate` SSOT.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  IGNORED_DOMAINS,
  normalizePolicyHandle,
  shouldSuppressCatcherCandidate,
  type CatcherCandidateSuppressionResult,
} from '@reson/core';
import { classifyWeb3Purity, loadMatureEntityRegistryHandles } from '@reson/tools';

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'com.cn', 'net.cn', 'com.au', 'co.jp', 'co.kr', 'com.sg', 'com.hk', 'com.tw',
]);

export const PUBLIC_LAUNCHPAD_DEDUP_SKIP_DOMAINS: ReadonlySet<string> = new Set([
  'buidlpad.com', 'echo.xyz', 'sonar.echo.xyz', 'legion.cc', 'kaito.ai', 'kraken.com',
  'pump.fun', 'four.meme',
  'luma.com', 'lu.ma', 'linktr.ee', 'link3.to', 'galxe.com', 'zealy.io', 'guild.xyz',
  'notion.site', 'gitbook.io', 'medium.com', 'mirror.xyz', 'substack.com',
  'satsea.xyz', 'unisat.io', 'magiceden.io', 'ord.io',
]);

export function extractDedupRootDomain(rawUrl: string | null | undefined): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
    if (!host || !host.includes('.') || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return '';
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) return '';
    const lastTwo = parts.slice(-2).join('.');
    const root = MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3 ? parts.slice(-3).join('.') : lastTwo;
    if (
      IGNORED_DOMAINS.has(host) || IGNORED_DOMAINS.has(root) ||
      PUBLIC_LAUNCHPAD_DEDUP_SKIP_DOMAINS.has(host) || PUBLIC_LAUNCHPAD_DEDUP_SKIP_DOMAINS.has(root)
    ) {
      return '';
    }
    return root;
  } catch {
    return '';
  }
}

/**
 * Canonical Website Dedup Guard (Iron Law 1):
 * Returns `true` if `projects` already has a non-dropped row with the exact same root domain
 * (skipping social/ignored domains and public launchpads like buidlpad/echo/legion/kaito/kraken/pump.fun/four.meme).
 */
export function hasExistingProjectForDomain(
  intelDb: DatabaseSync,
  rawUrl: string | null | undefined,
): boolean {
  const root = extractDedupRootDomain(rawUrl);
  if (!root) return false;
  let host = root;
  try {
    const s = String(rawUrl || '').trim();
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '') || root;
  } catch { /* fallback to root */ }
  try {
    const hit = intelDb
      .prepare(
        `SELECT 1 FROM projects
         WHERE COALESCE(pool_tier, 'observation') NOT IN ('dropped', 'parked', 'archived', 'wild')
           AND (LOWER(COALESCE(canonical_root_domain, '')) = ? OR LOWER(COALESCE(canonical_root_domain, '')) = ?)
         LIMIT 1`,
      )
      .get(root, host);
    return Boolean(hit);
  } catch {
    return false;
  }
}

export interface CatcherNoiseGateContext {
  infraHandles: ReadonlySet<string>;
  whitelistedHandles: ReadonlySet<string>;
}

export function loadCatcherNoiseGateContext(intelDb: DatabaseSync): CatcherNoiseGateContext {
  const infraHandles = new Set<string>();
  const whitelistedHandles = new Set<string>();

  try {
    const saRows = intelDb
      .prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE entity_type = 'chain_official'`)
      .all() as Array<{ h?: string }>;
    for (const r of saRows) {
      const clean = normalizePolicyHandle(r.h);
      if (clean) infraHandles.add(clean);
    }
  } catch { /* minimal test schema */ }

  try {
    const rosterRows = intelDb
      .prepare(`SELECT official_handles_json FROM chain_rosters WHERE COALESCE(official_handles_json, '') != ''`)
      .all() as Array<{ official_handles_json?: string }>;
    for (const r of rosterRows) {
      try {
        const arr = JSON.parse(String(r.official_handles_json || '[]')) as unknown;
        if (!Array.isArray(arr)) continue;
        for (const item of arr) {
          const clean = normalizePolicyHandle(item);
          if (clean) infraHandles.add(clean);
        }
      } catch { /* ignore malformed json */ }
    }
  } catch { /* minimal test schema */ }

  try {
    const wlRows = intelDb
      .prepare(`SELECT LOWER(handle) AS h FROM projects WHERE COALESCE(is_old_protocol_whitelist, 0) = 1`)
      .all() as Array<{ h?: string }>;
    for (const r of wlRows) {
      const clean = normalizePolicyHandle(r.h);
      if (clean) whitelistedHandles.add(clean);
    }
  } catch { /* minimal test schema */ }

  for (const h of loadMatureEntityRegistryHandles(intelDb)) {
    infraHandles.add(h);
  }

  return { infraHandles, whitelistedHandles };
}

export function checkCatcherNoiseGate(
  ctx: CatcherNoiseGateContext,
  input: {
    handle: string;
    text?: string;
    followers?: number | null;
    tokenStatus?: string | null;
    fundingStatus?: string | null;
    fundingAmountUsd?: number | null;
  },
): CatcherCandidateSuppressionResult {
  const clean = normalizePolicyHandle(input.handle);
  const purity = classifyWeb3Purity({ handle: clean, recentText: input.text });
  if (purity.web3Purity === 0) {
    return {
      suppress: true,
      reason: `web3_purity_zero:${purity.reason}`,
      matchedMajorChain: false,
      matchedInfra: false,
      highProfileBypass: false,
    } as CatcherCandidateSuppressionResult;
  }
  return shouldSuppressCatcherCandidate({
    handle: clean,
    text: input.text,
    followers: input.followers,
    tokenStatus: input.tokenStatus,
    fundingStatus: input.fundingStatus,
    fundingAmountUsd: input.fundingAmountUsd,
    extraInfraHandles: ctx.infraHandles,
    isWhitelisted: ctx.whitelistedHandles.has(clean),
  });
}
