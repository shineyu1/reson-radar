/**
 * Wave 12B — L3 Scout Discourse Resonance Hunter (`scout-discourse-hunter.ts`, <230L).
 * Clusters recent vetted scout tweet mentions (`scout_mentions` + `smart_accounts`), enforces
 * Wave 10 Pre-TGE Purity Gate & L4 Watch Mandates, seeds/wakes candidates, upserts 14d L3
 * `scout_discourse_resonance` hypotheses, and enqueues deduplicated Analyst tasks.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  HARD_INFRA_HANDLES,
  IGNORED_DOMAINS,
  INFRA_HANDLES,
  evaluatePreTgePurityGate,
  extractHandleString,
} from '@reson/core';
import { ProjectTransitionRepository, RlLoopRepository, WatchMandatesRepository, initIntelAgentLoopSchema } from '@reson/db';
import { isL0DiscourseNoise, scoreScoutDiscourseClusters, type ScoutDiscourseMentionInput } from '@reson/tools';
import { evaluateBackgroundAnalystGate } from '../scheduler/analyst-task-gate.js';

export interface ScoutDiscourseHunterOptions {
  intelDb: DatabaseSync;
  nowMs?: number;
  maxNewTasks?: number;
  minResonanceScore?: number;
}

export interface ScoutDiscourseHunterSummary {
  mentionsScanned: number;
  clustersQualified: number;
  projectsSeeded: string[];
  projectsWoken: string[];
  hypothesesUpserted: number;
  tasksEnqueued: number;
  mandateTriggers: number;
  discoveredHandles: string[];
}

interface JoinedMentionRow {
  scout_handle: string; scout_power_score: number | null; tier: string | null;
  role_axis: string | null; social_circle: string | null; target_handle: string;
  mentioned_domain: string | null; tweet_id: string | null; tweet_url: string | null;
  tweet_text: string; promo_score: number | null; posted_at: string;
  action_type?: string | null; relevance_score?: number | null;
}

interface ExistingProjRow {
  handle: string; pool_tier: string; grade: string; opportunity_kind: string; chain_slug: string;
  token_status?: string; campaign_gen?: string; current_followers: number | null;
  first_seen_followers: number | null; is_old_protocol_whitelist: number;
  one_liner_zh: string; risk_note_zh: string;
}

const VALIDATION_CRITERIA_ZH = '融资核验通过、7日内获 ≥2 跨圈层高权捕手跟进、关键节点兑现、站长确认或收录历史战绩';
const MENTION_SELECT_W19 = `
  SELECT m.scout_handle, s.scout_power_score, s.tier, s.role_axis, s.social_circle,
         m.target_handle, m.mentioned_domain, m.tweet_id, m.tweet_url, m.tweet_text,
         m.promo_score, m.posted_at, m.action_type, m.relevance_score
  FROM scout_mentions m
  INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)
  WHERE s.status IN ('active', 'probation') AND COALESCE(TRIM(m.target_handle), '') != ''`;

const MENTION_SELECT = `
  SELECT m.scout_handle, s.scout_power_score, s.tier, s.role_axis, s.social_circle,
         m.target_handle, m.mentioned_domain, m.tweet_id, m.tweet_url, m.tweet_text,
         m.promo_score, m.posted_at
  FROM scout_mentions m
  INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)
  WHERE s.status IN ('active', 'probation') AND COALESCE(TRIM(m.target_handle), '') != ''`;

const MENTION_SELECT_FALLBACK = `
  SELECT m.scout_handle, NULL AS scout_power_score, s.tier, s.entity_type AS role_axis, s.cluster_tag AS social_circle,
         m.target_handle, m.mentioned_domain, m.tweet_id, m.tweet_url, m.tweet_text,
         m.promo_score, m.posted_at
  FROM scout_mentions m
  INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)
  WHERE s.status IN ('active', 'probation') AND COALESCE(TRIM(m.target_handle), '') != ''`;

function queryRecentScoutMentions(intelDb: DatabaseSync, sinceIso: string | null, limit: number): JoinedMentionRow[] {
  const suffix = sinceIso ? ` AND m.posted_at >= ? ORDER BY m.posted_at DESC LIMIT ${limit}` : ` ORDER BY m.posted_at DESC LIMIT ${limit}`;
  for (const sql of [MENTION_SELECT_W19, MENTION_SELECT, MENTION_SELECT_FALLBACK]) {
    try {
      const stmt = intelDb.prepare(`${sql}${suffix}`);
      return (sinceIso ? stmt.all(sinceIso) : stmt.all()) as unknown as JoinedMentionRow[];
    } catch { /* fall back to legacy columns */ }
  }
  return [];
}

const fallbackPower = (score: number | null, tier: string | null): number => {
  const n = Number(score ?? 0);
  if (Number.isFinite(n) && n > 0) return n;
  const t = String(tier || '').trim().toUpperCase();
  return t === 'S' ? 78 : t === 'A' ? 62 : 48;
};

const normPromo = (raw: number | null): number => {
  const n = Number(raw ?? 0);
  return !Number.isFinite(n) || n <= 0 ? 0 : n > 1 ? Math.min(1, n / 100) : n;
};

export function runScoutDiscourseHunterOnce(opts: ScoutDiscourseHunterOptions): ScoutDiscourseHunterSummary {
  const { intelDb } = opts;
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxNewTasks = Math.max(1, Math.min(40, opts.maxNewTasks ?? 15));
  const minResonanceScore = Math.max(20, Math.min(95, opts.minResonanceScore ?? 45));
  const summary: ScoutDiscourseHunterSummary = {
    mentionsScanned: 0, clustersQualified: 0, projectsSeeded: [], projectsWoken: [],
    hypothesesUpserted: 0, tasksEnqueued: 0, mandateTriggers: 0, discoveredHandles: [],
  };

  try { initIntelAgentLoopSchema(intelDb); } catch { /* ignore */ }
  const since72hIso = new Date(nowMs - 72 * 3_600_000).toISOString();
  let rows: JoinedMentionRow[] = [];
  let effectiveNowMs = nowMs;
  try {
    rows = queryRecentScoutMentions(intelDb, since72hIso, 1500);
    if (rows.length < 20) {
      rows = queryRecentScoutMentions(intelDb, null, 800);
      const maxMs = rows.reduce((acc, r) => {
        const ms = Date.parse(String(r.posted_at || ''));
        return Number.isFinite(ms) && ms > acc ? ms : acc;
      }, 0);
      if (maxMs > 0 && nowMs - maxMs > 72 * 3_600_000) effectiveNowMs = maxMs + 60_000;
    }
  } catch { return summary; }

  summary.mentionsScanned = rows.length;
  if (rows.length === 0) return summary;

  const mentionInputs: ScoutDiscourseMentionInput[] = rows.map((r) => ({
    scoutHandle: r.scout_handle, scoutPowerScore: fallbackPower(r.scout_power_score, r.tier),
    roleAxis: r.role_axis, socialCircle: r.social_circle, targetHandle: r.target_handle,
    mentionedDomain: r.mentioned_domain, tweetId: r.tweet_id, tweetUrl: r.tweet_url,
    tweetText: r.tweet_text, promoScore: normPromo(r.promo_score), postedAt: r.posted_at,
    actionType: r.action_type ?? null, relevanceScore: r.relevance_score ?? null,
  }));

  const clusters = scoreScoutDiscourseClusters(mentionInputs, { minScouts: 2, nowMs: effectiveNowMs })
    .filter((c) => c.resonanceScore >= minResonanceScore);
  if (clusters.length === 0) return summary;

  const rlRepo = new RlLoopRepository(intelDb);
  const mandateRepo = new WatchMandatesRepository(intelDb);
  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const expiresAtIso = new Date(nowMs + 14 * 86_400_000).toISOString();
  const dupTaskStmt = intelDb.prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running') LIMIT 1`);
  const insertTaskStmt = intelDb.prepare(`
    INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
    VALUES (?, 'scout_discourse_research', 'analyst', ?, ?, ?, 'queued', ?, ?, ?, 'scout_discourse_hunter', ?)`);

  for (const cluster of clusters) {
    const handle = cluster.targetHandle;
    let existing: ExistingProjRow | undefined;
    try {
      existing = intelDb.prepare(
        `SELECT handle, pool_tier, grade, opportunity_kind, chain_slug, token_status, campaign_gen,
                current_followers, first_seen_followers, is_old_protocol_whitelist, one_liner_zh, risk_note_zh
         FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`,
      ).get(handle) as unknown as ExistingProjRow | undefined;
    } catch {
      existing = intelDb.prepare(
        `SELECT handle, pool_tier, grade, opportunity_kind, chain_slug, current_followers, first_seen_followers,
                is_old_protocol_whitelist, one_liner_zh, risk_note_zh
         FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`,
      ).get(handle) as unknown as ExistingProjRow | undefined;
    }

    const existingTier = String(existing?.pool_tier || '').trim().toLowerCase();
    const existingGrade = String(existing?.grade || '').trim().toUpperCase();
    if (existingTier === 'dropped' || existingGrade === 'REJECT') continue;

    const purity = evaluatePreTgePurityGate({
      handle, tokenStatus: existing?.token_status, campaignGen: existing?.campaign_gen,
      poolTier: existingTier || 'observation', opportunityKind: existing?.opportunity_kind,
      followers: existing?.current_followers ?? null, firstSeenFollowers: existing?.first_seen_followers ?? null,
      isOldProtocolWhitelist: Boolean(existing?.is_old_protocol_whitelist),
      oneLinerZh: existing?.one_liner_zh || cluster.summaryZh, riskNoteZh: existing?.risk_note_zh,
    });
    if (!purity.allowInMainDiscover) continue;

    summary.clustersQualified += 1;
    const matchedMandates = mandateRepo.matchActiveMandatesForCandidate({
      handle, chainSlug: existing?.chain_slug || '', text: `${cluster.summaryZh} ${cluster.hypothesisZh}`, nowIso,
    });
    for (const m of matchedMandates) { mandateRepo.recordTrigger(m.id, nowIso); summary.mandateTriggers += 1; }

    if (!existing) {
      intelDb.prepare(
        `INSERT OR IGNORE INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, one_liner_zh, one_liner_en, signal_score, first_seen_at, first_discoverer, version, created_at, updated_at)
         VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, 'scout_discourse_resonance', 1, ?, ?)`,
      ).run(handle, handle, cluster.summaryZh, `Cross-circle scout discourse resonance (${cluster.resonanceScore}) for @${handle}.`, cluster.resonanceScore, nowIso, nowIso, nowIso);
      summary.projectsSeeded.push(handle);
    } else if (existingTier === 'parked') {
      intelDb.prepare(`UPDATE projects SET pool_tier = 'observation', signal_score = MAX(COALESCE(signal_score, 0), ?), last_rewake_at = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?)`).run(cluster.resonanceScore, nowIso, nowIso, handle);
      try {
        transitionRepo.record({
          projectHandle: handle, transitionType: 'pool_promotion', fromValue: 'parked', toValue: 'observation',
          reasonZh: cluster.summaryZh, reasonEn: `Parked seed woken by scout discourse resonance (${cluster.resonanceScore}).`,
          actor: 'scout_discourse_hunter', createdAt: nowIso,
        });
      } catch { /* minimal fixture */ }
      summary.projectsWoken.push(handle);
    }

    const baseFol = Math.max(0, Number(existing?.first_seen_followers ?? existing?.current_followers ?? 0));
    rlRepo.upsertHypothesis({
      projectHandle: handle, sourceRoute: 'scout_discourse_resonance',
      hypothesisTextZh: cluster.hypothesisZh, validationCriteriaZh: VALIDATION_CRITERIA_ZH,
      status: 'active', baselineFollowers: baseFol, latestFollowers: Math.max(baseFol, Number(existing?.current_followers ?? baseFol)),
      expectedDays: 14, expiresAt: expiresAtIso, nowIso,
    });
    summary.hypothesesUpserted += 1;

    if (summary.tasksEnqueued < maxNewTasks && existingTier !== 'featured' && existingTier !== 'tracked' && !dupTaskStmt.get(handle)) {
      const taskId = `task_disc_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const priority = matchedMandates.length > 0 ? 95 : 88;
      insertTaskStmt.run(
        taskId, handle, existing?.chain_slug || '', priority,
        AGENT_STEP_BUDGETS.analyst_deep.maxSteps, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
        JSON.stringify({
          source: 'scout_discourse_resonance', resonance_score: cluster.resonanceScore, scout_count: cluster.scoutCount,
          distinct_circles: cluster.distinctCircles, top_scouts: cluster.topScouts,
          sample_tweet_urls: cluster.sampleTweetUrls, matched_mandates: matchedMandates.map((m) => m.id),
        }),
        nowIso,
      );
      summary.tasksEnqueued += 1;
      summary.discoveredHandles.push(handle);
    }
  }
  return summary;
}

const DOMAIN_RESONANCE_EXTRA_BLACKLIST = new Set([
  'bit.ly', 'tinyurl.com', 'linktr.ee', 'link3.to', 'bento.me', 'beacons.ai', 'carrd.co',
  'substack.com', 'paragraph.xyz', 'paragraph.com', 'wordpress.com', 'blogspot.com', 'ghost.io',
  'vercel.app', 'netlify.app', 'pages.dev', 'github.io', 'google.com', 'apple.com', 'amazon.com',
  'wikipedia.org', 'reddit.com', 'twitch.tv', 'tiktok.com', 'instagram.com', 'facebook.com',
  'linkedin.com', 'weibo.com', 'bilibili.com', 'zhihu.com', 'xiaohongshu.com', 'mp.weixin.qq.com',
  'pan.baidu.com', 'dropbox.com', 'drive.google.com', 'typeform.com', 'airtable.com', 'spotify.com',
  'soundcloud.com', 'imgur.com', 'giphy.com', 'tenor.com', 'arxiv.org', 'npm.im', 'npmjs.com', 'pypi.org',
  'arbitrum.foundation', 'arbitrum.io', 'optimism.io', 'ethereum.org', 'solana.com', 'solana.org',
  'base.org', 'bnbchain.org', 'avax.network', 'polygon.technology', 'sui.io', 'aptosfoundation.org',
  'starknet.io', 'zksync.io', 'scroll.io', 'linea.build', 'ton.org', 'near.org', 'cosmos.network', 'polkadot.network',
]);

const NON_PROJECT_SUBDOMAIN_PREFIX_RE =
  /^(?:blog|docs?|forum|gov|governance|status|help|support|news|press|careers?|jobs|wiki|developers?|dev|learn|academy|mirror|medium|community)\./i;

const X_RESERVED_PATH_SET = new Set([
  'i', 'intent', 'share', 'search', 'home', 'explore', 'hashtag', 'status',
  'messages', 'settings', 'notifications', 'compose', 'login', 'signup', 'tos', 'privacy',
]);

export interface DomainResonanceHunterOptions {
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  nowMs?: number;
  windowHours?: number;
  minScouts?: number;
  maxNewTasks?: number;
  enableWebsiteProbe?: boolean;
}

export interface DomainResonanceHunterSummary {
  mentionsScanned: number;
  domainsQualified: number;
  resolvedViaWebsiteX: string[];
  syntheticHandlesCreated: string[];
  projectsSeeded: string[];
  projectsWoken: string[];
  tasksEnqueued: number;
  discoveredHandles: string[];
}

export function normalizeResonanceDomain(raw: string | null | undefined): string {
  const s = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//i, '').split(/[/?#]/)[0] || '';
  const cleaned = s.replace(/^www\./, '').replace(/\.+$/, '');
  if (!cleaned || !cleaned.includes('.') || /\s/.test(cleaned) || !/^[a-z0-9.-]+$/.test(cleaned)) return '';
  return cleaned;
}

export function isDomainBlacklistedForResonance(domain: string): boolean {
  const d = normalizeResonanceDomain(domain);
  if (!d) return true;
  if (NON_PROJECT_SUBDOMAIN_PREFIX_RE.test(d)) return true;
  if (IGNORED_DOMAINS.has(d) || DOMAIN_RESONANCE_EXTRA_BLACKLIST.has(d)) return true;
  for (const blocked of DOMAIN_RESONANCE_EXTRA_BLACKLIST) {
    if (d.endsWith(`.${blocked}`)) return true;
  }
  for (const blocked of IGNORED_DOMAINS) {
    if (d.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export function buildSyntheticDomainHandle(domain: string): string {
  const d = normalizeResonanceDomain(domain);
  const slug = d.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  return slug ? `web__${slug}` : '';
}

export function extractOfficialHandleAndTitleFromHtml(html: string): { handle: string | null; title: string } {
  const raw = String(html || '').slice(0, 65_536);
  let title = '';
  const titleMatch = raw.match(/<title[^>]*>([\s\S]{1,140}?)<\/title>/i);
  if (titleMatch?.[1]) {
    title = titleMatch[1].replace(/\s+/g, ' ').replace(/<[^>]+>/g, '').trim().slice(0, 80);
  }
  const acceptHandle = (candRaw: string | undefined): string | null => {
    const h = extractHandleString(candRaw);
    if (!h || h.length < 3 || h.length > 24) return null;
    if (HARD_INFRA_HANDLES.has(h) || INFRA_HANDLES.has(h) || X_RESERVED_PATH_SET.has(h)) return null;
    return h;
  };
  const metaPatterns = [
    /<meta[^>]+(?:name|property)=["']twitter:site["'][^>]+content=["']@?([a-zA-Z0-9_]{3,24})["']/i,
    /<meta[^>]+content=["']@?([a-zA-Z0-9_]{3,24})["'][^>]+(?:name|property)=["']twitter:site["']/i,
    /<meta[^>]+(?:name|property)=["']twitter:creator["'][^>]+content=["']@?([a-zA-Z0-9_]{3,24})["']/i,
    /<meta[^>]+content=["']@?([a-zA-Z0-9_]{3,24})["'][^>]+(?:name|property)=["']twitter:creator["']/i,
  ];
  for (const re of metaPatterns) {
    const m = raw.match(re);
    const ok = acceptHandle(m?.[1]);
    if (ok) return { handle: ok, title };
  }
  const linkRe = /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]{3,24})(?=$|[/?#"'\s<])/gi;
  for (const m of raw.matchAll(linkRe)) {
    const ok = acceptHandle(m[1]);
    if (ok) return { handle: ok, title };
  }
  return { handle: null, title };
}

async function probeWebsiteForOfficialHandle(
  domain: string,
  fetchFn?: typeof globalThis.fetch,
): Promise<{ handle: string | null; title: string }> {
  const fn = fetchFn ?? globalThis.fetch;
  if (typeof fn !== 'function') return { handle: null, title: '' };
  try {
    const res = await fn(`https://${domain}`, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(5_000),
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; ResonBot/1.0)',
        accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) return { handle: null, title: '' };
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('text/html') && !ct.includes('application/xhtml')) {
      return { handle: null, title: '' };
    }
    const html = await res.text();
    return extractOfficialHandleAndTitleFromHtml(html);
  } catch {
    return { handle: null, title: '' };
  }
}

export async function runDomainResonanceHunterOnce(
  opts: DomainResonanceHunterOptions,
): Promise<DomainResonanceHunterSummary> {
  const { intelDb } = opts;
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const windowHours = Math.max(6, Math.min(168, opts.windowHours ?? 48));
  const minScouts = Math.max(2, Math.min(10, opts.minScouts ?? 2));
  const maxNewTasks = Math.max(1, Math.min(20, opts.maxNewTasks ?? 6));
  const enableWebsiteProbe = opts.enableWebsiteProbe ?? true;

  const summary: DomainResonanceHunterSummary = {
    mentionsScanned: 0,
    domainsQualified: 0,
    resolvedViaWebsiteX: [],
    syntheticHandlesCreated: [],
    projectsSeeded: [],
    projectsWoken: [],
    tasksEnqueued: 0,
    discoveredHandles: [],
  };

  const sinceIso = new Date(nowMs - windowHours * 3_600_000).toISOString();
  let rows: Array<{
    scout_handle: string; tier: string | null; mentioned_domain: string;
    tweet_url: string | null; tweet_text: string; promo_score: number | null; posted_at: string;
  }> = [];
  try {
    rows = intelDb
      .prepare(
        `SELECT m.scout_handle, s.tier, m.mentioned_domain, m.tweet_url, m.tweet_text, m.promo_score,
                COALESCE(NULLIF(m.posted_at, ''), m.captured_at) AS posted_at
         FROM scout_mentions m
         INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)
         WHERE s.status IN ('active', 'probation')
           AND COALESCE(TRIM(m.target_handle), '') = ''
           AND COALESCE(TRIM(m.mentioned_domain), '') != ''
           AND COALESCE(NULLIF(m.posted_at, ''), m.captured_at) >= ?
         ORDER BY COALESCE(NULLIF(m.posted_at, ''), m.captured_at) DESC
         LIMIT 1000`,
      )
      .all(sinceIso) as typeof rows;
  } catch {
    return summary;
  }

  summary.mentionsScanned = rows.length;
  if (rows.length === 0) return summary;

  interface DomainBucket {
    domain: string;
    scouts: Set<string>;
    sampleTweetUrls: string[];
    sampleTexts: string[];
  }
  const buckets = new Map<string, DomainBucket>();
  for (const r of rows) {
    const dom = normalizeResonanceDomain(r.mentioned_domain);
    if (!dom || isDomainBlacklistedForResonance(dom)) continue;
    const scout = extractHandleString(r.scout_handle);
    if (!scout) continue;
    const noise = isL0DiscourseNoise({
      text: r.tweet_text || '',
      promoScore: normPromo(r.promo_score),
      postedAt: r.posted_at,
      nowMs,
    });
    if (noise.drop) continue;

    let bucket = buckets.get(dom);
    if (!bucket) {
      bucket = { domain: dom, scouts: new Set(), sampleTweetUrls: [], sampleTexts: [] };
      buckets.set(dom, bucket);
    }
    bucket.scouts.add(scout);
    if (r.tweet_url && !bucket.sampleTweetUrls.includes(r.tweet_url) && bucket.sampleTweetUrls.length < 4) {
      bucket.sampleTweetUrls.push(r.tweet_url);
    }
    if (r.tweet_text && bucket.sampleTexts.length < 3) {
      bucket.sampleTexts.push(r.tweet_text.slice(0, 180));
    }
  }

  const qualified = Array.from(buckets.values())
    .filter((b) => b.scouts.size >= minScouts)
    .sort((a, b) => b.scouts.size - a.scouts.size || a.domain.localeCompare(b.domain));
  if (qualified.length === 0) return summary;

  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const dupTaskStmt = intelDb.prepare(
    `SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running') LIMIT 1`,
  );
  const insertTaskStmt = intelDb.prepare(
    `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
     VALUES (?, 'domain_resonance_research', 'analyst', ?, '', 86, 'queued', ?, ?, ?, 'domain_resonance_hunter', ?)`,
  );

  for (const bucket of qualified) {
    summary.domainsQualified += 1;
    const dom = bucket.domain;
    const websiteUrl = `https://${dom}`;
    const scoutList = Array.from(bucket.scouts);

    // 1. Check existing project by canonical_root_domain or project_aliases(domain)
    let resolvedHandle = '';
    let existing: { handle: string; pool_tier: string; grade: string } | undefined;
    try {
      existing = intelDb
        .prepare(`SELECT handle, pool_tier, grade FROM projects WHERE LOWER(canonical_root_domain) = LOWER(?) LIMIT 1`)
        .get(dom) as { handle: string; pool_tier: string; grade: string } | undefined;
      if (!existing) {
        const aliasRow = intelDb
          .prepare(`SELECT project_handle FROM project_aliases WHERE alias_type = 'domain' AND LOWER(alias_value) = LOWER(?) LIMIT 1`)
          .get(dom) as { project_handle?: string } | undefined;
        if (aliasRow?.project_handle) {
          existing = intelDb
            .prepare(`SELECT handle, pool_tier, grade FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
            .get(aliasRow.project_handle) as { handle: string; pool_tier: string; grade: string } | undefined;
        }
      }
    } catch { /* minimal schema */ }

    let siteTitle = '';
    if (existing?.handle) {
      resolvedHandle = existing.handle.toLowerCase();
    } else {
      // 2. Probe website HTML to reverse-lookup official X @handle; fall back to deterministic `web__*` synthetic handle
      const probed = enableWebsiteProbe ? await probeWebsiteForOfficialHandle(dom, opts.fetchFn) : { handle: null, title: '' };
      siteTitle = probed.title;
      if (probed.handle) {
        resolvedHandle = probed.handle;
        summary.resolvedViaWebsiteX.push(`${dom}->${probed.handle}`);
      } else {
        resolvedHandle = buildSyntheticDomainHandle(dom);
        if (!resolvedHandle) continue;
        summary.syntheticHandlesCreated.push(resolvedHandle);
      }
      try {
        existing = intelDb
          .prepare(`SELECT handle, pool_tier, grade FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
          .get(resolvedHandle) as { handle: string; pool_tier: string; grade: string } | undefined;
      } catch { /* ignore */ }
    }

    const existingTier = String(existing?.pool_tier || '').trim().toLowerCase();
    const existingGrade = String(existing?.grade || '').trim().toUpperCase();
    if (existingTier === 'dropped' || existingGrade === 'REJECT') continue;

    const summaryZh = `近 ${windowHours}h 获 ${scoutList.length} 位活跃聪明钱独立提及官网 ${dom}，触发无官推域名共振，待深度核验。`;
    const summaryEn = `Mentioned by ${scoutList.length} vetted smart accounts within ${windowHours}h via domain ${dom}; pending verification.`;
    if (!existing) {
      intelDb
        .prepare(
          `INSERT OR IGNORE INTO projects (
            handle, display_name, pool_tier, grade, opportunity_kind, one_liner_zh, one_liner_en,
            website_url, canonical_root_domain, best_tweet_url, signal_score, first_seen_at,
            first_discoverer, version, created_at, updated_at
          ) VALUES (?, ?, 'parked', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          resolvedHandle,
          siteTitle || dom,
          summaryZh,
          summaryEn,
          websiteUrl,
          dom,
          bucket.sampleTweetUrls[0] || '',
          Math.min(85, 58 + scoutList.length * 8),
          nowIso,
          scoutList[0] || 'domain_resonance_hunter',
          nowIso,
          nowIso,
        );
      summary.projectsSeeded.push(resolvedHandle);
    } else if (existingTier === 'parked') {
      // Keep unanalyzed candidates in `parked` until AI analysis completes via write_gate.
      intelDb
        .prepare(`UPDATE projects SET website_url = COALESCE(NULLIF(website_url, ''), ?), canonical_root_domain = COALESCE(NULLIF(canonical_root_domain, ''), ?), updated_at = ? WHERE LOWER(handle) = LOWER(?)`)
        .run(websiteUrl, dom, nowIso, resolvedHandle);
      summary.projectsWoken.push(resolvedHandle);
    }

    try {
      intelDb
        .prepare(
          `INSERT OR IGNORE INTO project_aliases (alias_type, alias_value, project_handle, source, first_seen_at, updated_at)
           VALUES ('domain', ?, ?, 'domain_resonance_hunter', ?, ?)`,
        )
        .run(dom, resolvedHandle, nowIso, nowIso);
    } catch { /* minimal schema */ }

    if (summary.tasksEnqueued >= maxNewTasks || existingTier === 'featured' || existingTier === 'tracked') continue;
    if (dupTaskStmt.get(resolvedHandle)) continue;

    const payload = {
      source: 'domain_resonance_hunter',
      mentioned_domain: dom,
      website_url: websiteUrl,
      scout_count: scoutList.length,
      scouts: scoutList.slice(0, 6),
      sample_tweet_urls: bucket.sampleTweetUrls,
      sample_texts: bucket.sampleTexts,
    };
    const gate = evaluateBackgroundAnalystGate(intelDb, {
      targetHandle: resolvedHandle,
      taskType: 'domain_resonance_research',
      payload,
      nowMs,
    });
    if (!gate.allow) continue;

    const taskId = `task_dom_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    insertTaskStmt.run(
      taskId,
      resolvedHandle,
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify(payload),
      nowIso,
    );
    summary.tasksEnqueued += 1;
    summary.discoveredHandles.push(resolvedHandle);
  }

  return summary;
}
