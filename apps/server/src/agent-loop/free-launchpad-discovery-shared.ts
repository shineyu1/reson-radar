/**
 * Shared 0-Token Helpers for Wave 2 Free Non-X Launchpad Discovery Radars.
 * Provides SSOT domain normalization, watchlist/DB dedup, official X handle extraction,
 * and idempotent `projects` (`observation` + `meme_launchpad`) + `raw_events` + `agent_tasks` writes.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  HARD_INFRA_HANDLES,
  IGNORED_DOMAINS,
  LAUNCHPAD_WATCHLIST,
  extractHandleString,
  type LaunchpadWatchlistEntry,
} from '@reson/core';
import { sanitizeProjectWebsiteUrl } from '@reson/tools';
import { PUBLIC_LAUNCHPAD_DEDUP_SKIP_DOMAINS } from './catcher-noise-gate.js';

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'com.cn', 'net.cn', 'com.au', 'co.jp', 'co.kr', 'com.sg', 'com.hk', 'com.tw',
]);

const NOISY_SUBDOMAIN_PREFIXES = new Set([
  'www', 'api', 'dev', 'staging', 'stage', 'cdn', 'mail', 'smtp', 'imap', 'pop',
  'ns1', 'ns2', 'docs', 'blog', 'status', 'admin', 'test', 'beta', 'static',
  'assets', 'img', 'images', 'media', 'ftp', 'vpn', 'sso', 'auth', 'ws', 'wss',
  'rpc', 'explorer', 'faucet', 'metrics', 'grafana', 'sentry', 'internal',
]);

const GENERIC_INFRA_HOST_DOMAINS = new Set([
  'vercel.app', 'netlify.app', 'pages.dev', 'herokuapp.com', 'github.io', 'gitlab.io',
  'cloudflare.com', 'workers.dev', 'amazonaws.com', 'googleusercontent.com', 'appspot.com',
  'azurewebsites.net', 'wixsite.com', 'squarespace.com', 'shopify.com', 'wordpress.com',
  'godaddy.com', 'sedoparking.com', 'dan.com', 'afternic.com', 'hugedomains.com',
  'namecheap.com', 'cloudflarepages.dev', 'railway.app', 'render.com', 'fly.dev',
  'replit.app', 'glitch.me', 'ngrok.io', 'ngrok-free.app', 'trycloudflare.com',
]);

const X_GENERIC_PATHS = new Set([
  'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'compose',
  'intent', 'share', 'hashtag', 'i', 'status', 'privacy', 'tos', 'login', 'signup',
  'logout', 'about', 'help', 'jobs', 'download', 'everyone', 'here', 'admin', 'support',
]);

const X_LINK_RE = /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]{3,28})(?=$|[/?#\s"'<>.,;)])/gi;

export type WatchlistRef = Pick<LaunchpadWatchlistEntry, 'id' | 'name' | 'x_handle' | 'website'>;

export function isWave2RadarEnvEnabled(
  env: Record<string, string | undefined>,
  envKey: string,
  sensorsEnabled: boolean,
): boolean {
  if (!sensorsEnabled) return false;
  const raw = String(env[envKey] ?? '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  return true;
}

export function normalizeDomainFromRaw(raw: string | null | undefined): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  let host = s.replace(/^\*\./, '');
  if (/^https?:\/\//i.test(host) || host.includes('/')) {
    try {
      host = new URL(/^https?:\/\//i.test(host) ? host : `https://${host}`).hostname.toLowerCase();
    } catch {
      host = host.split('/')[0] || '';
    }
  }
  host = host.replace(/:\d+$/, '').replace(/\.+$/, '').trim();
  if (!host || !host.includes('.') || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return '';
  }
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) return '';
  while (parts.length > 2 && NOISY_SUBDOMAIN_PREFIXES.has(parts[0]!)) {
    parts.shift();
  }
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function isNoisySubdomainOnly(rawName: string): boolean {
  const clean = String(rawName || '').trim().toLowerCase().replace(/^\*\./, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return false;
  return NOISY_SUBDOMAIN_PREFIXES.has(parts[0]!);
}

export function isIgnoredOrInfraDomain(rootDomain: string): boolean {
  const d = String(rootDomain || '').trim().toLowerCase();
  if (!d || !d.includes('.')) return true;
  if (IGNORED_DOMAINS.has(d) || PUBLIC_LAUNCHPAD_DEDUP_SKIP_DOMAINS.has(d) || GENERIC_INFRA_HOST_DOMAINS.has(d)) {
    return true;
  }
  for (const suffix of GENERIC_INFRA_HOST_DOMAINS) {
    if (d.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

export function buildWatchlistExclusionSets(
  watchlist: ReadonlyArray<WatchlistRef> = LAUNCHPAD_WATCHLIST,
): { domains: Set<string>; handles: Set<string>; names: Set<string> } {
  const domains = new Set<string>();
  const handles = new Set<string>();
  const names = new Set<string>();
  for (const entry of watchlist) {
    const dom = normalizeDomainFromRaw(entry.website);
    if (dom) domains.add(dom);
    const h = (extractHandleString(entry.x_handle || '') || '').toLowerCase();
    if (h) handles.add(h);
    const n = String(entry.name || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (n.length >= 3) names.add(n);
  }
  return { domains, handles, names };
}

export function loadExistingProjectSets(intelDb: DatabaseSync): { domains: Set<string>; handles: Set<string> } {
  const domains = new Set<string>();
  const handles = new Set<string>();
  try {
    const rows = intelDb
      .prepare(`SELECT handle, canonical_root_domain, website_url FROM projects`)
      .all() as Array<{ handle?: string; canonical_root_domain?: string; website_url?: string }>;
    for (const r of rows) {
      const h = String(r.handle || '').trim().replace(/^@+/, '').toLowerCase();
      if (h) handles.add(h);
      const cDom = normalizeDomainFromRaw(r.canonical_root_domain);
      if (cDom) domains.add(cDom);
      const wDom = normalizeDomainFromRaw(r.website_url);
      if (wDom) domains.add(wDom);
    }
  } catch { /* minimal test schema */ }
  return { domains, handles };
}

export function extractOfficialXHandle(text: string): string {
  const src = String(text || '');
  X_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = X_LINK_RE.exec(src)) !== null) {
    const raw = String(match[1] || '').trim();
    const h = (extractHandleString(raw) || '').toLowerCase();
    if (!h || h.length < 3 || X_GENERIC_PATHS.has(h) || HARD_INFRA_HANDLES.has(h)) continue;
    return h;
  }
  return '';
}

export function derivePlaceholderHandleFromDomain(rootDomain: string): string {
  const clean = normalizeDomainFromRaw(rootDomain);
  if (!clean) return '';
  const slug = clean.replace(/[^a-z0-9]/g, '').slice(0, 24);
  return slug.length >= 3 ? slug : '';
}

export interface DiscoveredLaunchpadInsertInput {
  handle: string;
  displayName: string;
  websiteUrl: string;
  canonicalRootDomain: string;
  githubUrl?: string;
  chainSlug?: string;
  chainLabel?: string;
  oneLinerZh: string;
  oneLinerEn: string;
  firstDiscoverer: 'ct_log_radar' | 'github_web3_radar' | 'chain_portal_radar';
  rawSourceType: string;
  rawExternalId: string;
  rawPayload: Record<string, unknown>;
  taskType: string;
  taskPriority?: number;
  enqueueAnalystTask?: boolean;
  nowIso: string;
}

export function insertDiscoveredLaunchpadProject(
  intelDb: DatabaseSync,
  input: DiscoveredLaunchpadInsertInput,
): { rawInserted: boolean; projectInserted: boolean; taskEnqueued: boolean } {
  const cleanSite = sanitizeProjectWebsiteUrl(input.websiteUrl) || (input.canonicalRootDomain ? `https://${input.canonicalRootDomain}` : '');
  const rootDomain = input.canonicalRootDomain || normalizeDomainFromRaw(cleanSite);

  const rawRes = intelDb
    .prepare(
      `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, processed_status, received_at)
       VALUES (?, ?, ?, ?, 1, 'pending', ?)`,
    )
    .run(input.rawSourceType, input.handle, input.rawExternalId, JSON.stringify(input.rawPayload), input.nowIso);
  const rawInserted = Number(rawRes.changes || 0) > 0;

  const projRes = intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind,
        chain_slug, chain_label, sector_narrative,
        one_liner_zh, one_liner_en, website_url, canonical_root_domain, github_url,
        signal_score, first_discoverer, first_seen_at, created_at, updated_at
      ) VALUES (?, ?, 'observation', 'B', 'new_project', ?, ?, 'Meme Launchpad', ?, ?, ?, ?, ?, 64, ?, ?, ?, ?)`,
    )
    .run(
      input.handle,
      input.displayName || input.handle,
      input.chainSlug || '',
      input.chainLabel || '',
      input.oneLinerZh.slice(0, 320),
      input.oneLinerEn.slice(0, 320),
      cleanSite,
      rootDomain,
      input.githubUrl || '',
      input.firstDiscoverer,
      input.nowIso,
      input.nowIso,
      input.nowIso,
    );
  const projectInserted = Number(projRes.changes || 0) > 0;

  let taskEnqueued = false;
  if (projectInserted && input.enqueueAnalystTask !== false) {
    const existingTask = intelDb
      .prepare(
        `SELECT id FROM agent_tasks
         WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued','running')
         LIMIT 1`,
      )
      .get(input.handle) as { id?: string } | undefined;
    if (!existingTask?.id) {
      const taskId = `task_w2_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      intelDb
        .prepare(
          `INSERT INTO agent_tasks (
            id, task_type, assigned_role, target_handle, chain_slug, priority, status,
            max_steps, timeout_ms, payload_json, created_by, created_at
          ) VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
        )
        .run(
          taskId,
          input.taskType,
          input.handle,
          input.chainSlug || '',
          input.taskPriority ?? 70,
          Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
          AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
          JSON.stringify(input.rawPayload),
          input.firstDiscoverer,
          input.nowIso,
        );
      taskEnqueued = true;
    }
  }

  return { rawInserted, projectInserted, taskEnqueued };
}
