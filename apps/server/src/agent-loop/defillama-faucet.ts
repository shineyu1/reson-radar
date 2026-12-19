/**
 * Wave 8 Route 4 — DeFiLlama New Protocols + Raises Faucet & Dynamic Chain Auto-Seeding (<215 lines).
 * Fault-isolated keyless fetches from `https://api.llama.fi/protocols` and `https://api.llama.fi/raises`,
 * plus automatic cold-tier registration in `chain_rosters` for any chain slug with >=2 projects.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString } from '@reson/core';
import { sanitizeProjectWebsiteUrl } from '@reson/tools';
import {
  checkCatcherNoiseGate,
  extractDedupRootDomain,
  hasExistingProjectForDomain,
  loadCatcherNoiseGateContext,
} from './catcher-noise-gate.js';

export interface DefiLlamaOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxEnqueue?: number;
  enableProtocolDiscovery?: boolean;
}

/**
 * `api.llama.fi/protocols` new/surging protocol discovery is disabled by default.
 * Set `DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED=1` to explicitly opt back in.
 * RootData TG raises and `autoSeedDiscoveredChainRosters` remain enabled regardless.
 */
export function isDefiLlamaNewProtocolDiscoveryEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return String(env.DEFILLAMA_NEW_PROTOCOL_DISCOVERY_ENABLED || '').trim() === '1';
}

export interface DefiLlamaSummary {
  fetchedCount: number;
  eligibleCount: number;
  raisesFetchedCount: number;
  raisesEligibleCount: number;
  chainsAutoSeeded: string[];
  discovered: string[];
  tasksEnqueued: number;
  error: string | null;
  raisesError: string | null;
}

const GENERIC_CHAINS = new Set(['', 'multi-chain', 'multichain', 'multi', 'unknown', 'tba', 'other', 'all', 'off-chain', 'offchain']);

const CHAIN_SLUG_ALIAS: Readonly<Record<string, string>> = Object.freeze({
  bnb: 'bsc',
  binance: 'bsc',
  'bnb-chain': 'bsc',
  'binance-smart-chain': 'bsc',
});

export function normalizeChainSlug(raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s_/]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!s || s.length < 2 || GENERIC_CHAINS.has(s)) return '';
  return (CHAIN_SLUG_ALIAS[s] ?? s).slice(0, 32);
}

const X_RESERVED_PATHS = new Set([
  'i', 'intent', 'share', 'search', 'home', 'explore', 'hashtag', 'status',
  'messages', 'settings', 'notifications', 'compose', 'rootdatalabs', 'rootdata',
]);
const ROOTDATA_X_URL_RE = /(?:x\.com|twitter\.com)\/([a-z0-9_]{3,20})(?=$|[/?#\s.,;)'"<>])/gi;
const ROOTDATA_AT_HANDLE_RE = /(?:^|[\s(（\[,/])@([a-z0-9_]{3,20})\b/gi;

function extractExplicitXHandleFromRootData(rawHtml: string, text: string): string {
  for (const src of [rawHtml, text]) {
    for (const m of src.matchAll(ROOTDATA_X_URL_RE)) {
      const h = extractHandleString(m[1]);
      if (h && !X_RESERVED_PATHS.has(h) && !HARD_INFRA_HANDLES.has(h)) return h;
    }
  }
  for (const m of text.matchAll(ROOTDATA_AT_HANDLE_RE)) {
    const h = extractHandleString(m[1]);
    if (h && !X_RESERVED_PATHS.has(h) && !HARD_INFRA_HANDLES.has(h)) return h;
  }
  return '';
}

function parseUnixMs(raw: unknown): number {
  const n = Number(raw ?? 0);
  return !Number.isFinite(n) || n <= 0 ? 0 : (n > 1e12 ? n : n * 1000);
}

function queueDefiLlamaCandidate(
  intelDb: DatabaseSync,
  existing: Set<string>,
  p: {
    handle: string; displayName: string; discoverer: string; score: number; websiteUrl?: string; bestTweetUrl?: string;
    chainSlug: string; chainLabel: string; sector: string; fundingStatus?: string;
    zh: string; en: string; taskType: string; priority: number; payload: Record<string, unknown>; nowIso: string;
  },
): boolean {
  intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label, sector_narrative,
        one_liner_zh, one_liner_en, website_url, best_tweet_url, funding_verification_status, signal_score,
        first_seen_at, first_discoverer, version, created_at, updated_at
      ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      p.handle, p.displayName || p.handle, p.chainSlug, p.chainLabel, p.sector, p.zh, p.en,
      sanitizeProjectWebsiteUrl(p.websiteUrl || ''), p.bestTweetUrl || '', p.fundingStatus || 'unannounced', p.score, p.nowIso, p.discoverer, p.nowIso, p.nowIso,
    );
  existing.add(p.handle);

  const dup = intelDb
    .prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND task_type = ? AND status IN ('queued', 'running') LIMIT 1`)
    .get(p.handle, p.taskType);
  if (dup) return false;

  const id = `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', 8, ?, ?, 'defillama_faucet', ?)`,
    )
    .run(id, p.taskType, p.handle, p.chainSlug, p.priority, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(p.payload), p.nowIso);
  return true;
}

export function autoSeedDiscoveredChainRosters(intelDb: DatabaseSync, nowIso = new Date().toISOString()): string[] {
  const existing = new Set((intelDb.prepare('SELECT LOWER(slug) AS slug FROM chain_rosters').all() as Array<{ slug: string }>).map((r) => r.slug));
  const rows = intelDb.prepare(`SELECT chain_slug, chain_label FROM projects WHERE chain_slug != '' OR chain_label != ''`).all() as Array<{ chain_slug: string; chain_label: string }>;
  const counts = new Map<string, { count: number; label: string }>();
  for (const r of rows) {
    const slug = normalizeChainSlug(r.chain_slug || r.chain_label);
    if (!slug || existing.has(slug)) continue;
    const prev = counts.get(slug);
    const label = String(r.chain_label || '').trim() || slug.replace(/(^|-)([a-z])/g, (_, sep: string, c: string) => `${sep ? ' ' : ''}${c.toUpperCase()}`);
    if (prev) prev.count += 1;
    else counts.set(slug, { count: 1, label });
  }
  const seeded: string[] = [];
  const insert = intelDb.prepare(
    `INSERT OR IGNORE INTO chain_rosters (slug, display_name, display_name_zh, heat_tier, patrol_interval_hours, status, created_at, updated_at)
     VALUES (?, ?, ?, 'cold', 24, 'active', ?, ?)`,
  );
  for (const [slug, info] of counts.entries()) {
    if (info.count < 2) continue;
    if (Number(insert.run(slug, info.label, info.label, nowIso, nowIso).changes || 0) > 0) seeded.push(slug);
  }
  return seeded.sort();
}

function decodeHtml(raw: string): string {
  return raw
    .replace(/&#0*36;/g, '$')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ParsedRaiseItem {
  msgId: string;
  handle: string;
  name: string;
  round: string;
  amount: number;
  leads: string[];
  chain: string;
  sector: string;
  source: string;
  snippet: string;
}

function parseRootDataRaisesHtml(html: string): ParsedRaiseItem[] {
  const blocks = html.split(/class="tgme_widget_message_wrap/g).slice(1);
  const out: ParsedRaiseItem[] = [];
  for (const blk of blocks) {
    const idMatch = blk.match(/data-post="RootDataLabs\/(\d+)"/i);
    const txtMatch = blk.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/i);
    if (!txtMatch?.[1]) continue;
    const text = decodeHtml(txtMatch[1]);
    if (!/\[New Fundraising\]|\braised\b|\bCompletes\b.*\$/i.test(text)) continue;

    const head = text.replace(/^\[New Fundraising\]\s*/i, '').trim();
    const nameMatch = head.match(/^([A-Za-z0-9][A-Za-z0-9 ._-]{1,36}?)(?:\s*\([^)]{1,80}\))?\s+(?:Completes|has raised|raises|secured|closes|announces)\b/i);
    const amtMatch = head.match(/\$\s*([\d,.]+)\s*(B|Billion|M|Million|K)?\b/i);
    if (!nameMatch?.[1] || !amtMatch?.[1]) continue;
    const rawNum = Number(amtMatch[1].replace(/,/g, ''));
    const unit = (amtMatch[2] || 'M').toLowerCase();
    const amountM = unit.startsWith('b') ? rawNum * 1000 : unit.startsWith('k') ? rawNum / 1000 : rawNum;
    if (!Number.isFinite(amountM) || amountM < 0.5) continue;

    const name = nameMatch[1].trim();
    // Iron Law 1: NEVER fabricate a guessed X handle from project name; require an explicit X link or @handle.
    const handle = extractExplicitXHandleFromRootData(blk, text);
    if (!handle) continue;
    const roundMatch = head.match(/\b(Pre-?Seed|Seed|Series\s+[A-E]|[A-E]\s+Round|Strategic|Private|Angel|Extension)\b/i);
    const leadMatch = head.match(/(?:co-)?led by\s+([^.;\n]{2,90})/i);
    const leads = leadMatch?.[1]
      ? leadMatch[1].split(/\s+and\s+|,\s*/i).map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 40).slice(0, 4)
      : [];
    const chainMatch = text.match(/\b(Ethereum|Solana|Base|Arbitrum|Optimism|Monad|HyperEVM|Sui|Aptos|Bitcoin|BSC|TON|Berachain|MegaETH)\b/i);
    const msgId = idMatch?.[1] || crypto.createHash('sha1').update(head.slice(0, 120)).digest('hex').slice(0, 10);
    out.push({
      msgId,
      handle,
      name,
      round: roundMatch?.[1] || 'Funding',
      amount: Math.round(amountM * 100) / 100,
      leads,
      chain: chainMatch?.[1] || '',
      sector: /\b(AI|oracle|agent)\b/i.test(text) ? 'AI / Infra' : /\b(DEX|derivatives|DeFi|stablecoin|payment|lending|synthetics)\b/i.test(text) ? 'DeFi' : '',
      source: `https://t.me/RootDataLabs/${msgId}`,
      snippet: head.slice(0, 260),
    });
  }
  return out;
}

export async function runDefiLlamaNewProtocolsOnce(opts: DefiLlamaOptions): Promise<DefiLlamaSummary> {
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxEnqueue = Math.max(1, Math.min(20, opts.maxEnqueue ?? 5));
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const { intelDb } = opts;
  const summary: DefiLlamaSummary = {
    fetchedCount: 0, eligibleCount: 0, raisesFetchedCount: 0, raisesEligibleCount: 0,
    chainsAutoSeeded: [], discovered: [], tasksEnqueued: 0, error: null, raisesError: null,
  };
  const existing = new Set((intelDb.prepare('SELECT LOWER(handle) AS h FROM projects').all() as Array<{ h: string }>).map((r) => r.h));
  const rejected = new Set((intelDb.prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE status = 'rejected'`).all() as Array<{ h: string }>).map((r) => r.h));
  const noiseGate = loadCatcherNoiseGateContext(intelDb);
  const protocolDiscoveryEnabled =
    opts.enableProtocolDiscovery ?? isDefiLlamaNewProtocolDiscoveryEnabled(opts.env ?? process.env);

  if (protocolDiscoveryEnabled) {
    try {
      const res = await fetchFn('https://api.llama.fi/protocols', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) summary.error = `DEFILLAMA_HTTP_${res.status}`;
      else {
        const json = await res.json();
        if (!Array.isArray(json)) summary.error = 'DEFILLAMA_INVALID_PAYLOAD';
        else {
          summary.fetchedCount = json.length;
          const cutoff21dMs = nowMs - 21 * 86_400_000;
          const eligible: Array<{ handle: string; name: string; url: string; chain: string; category: string; tvl: number; change7d: number; isNew: boolean }> = [];
          for (const p of json as Array<Record<string, unknown>>) {
            const handle = extractHandleString(p.twitter);
            if (!handle || HARD_INFRA_HANDLES.has(handle) || existing.has(handle) || rejected.has(handle) || checkCatcherNoiseGate(noiseGate, { handle }).suppress) continue;
            const listedMs = parseUnixMs(p.listedAt);
            const tvl = Number(p.tvl ?? 0);
            const change7d = Number(p.change_7d ?? 0);
            const isNew = listedMs >= cutoff21dMs && listedMs <= nowMs + 86_400_000;
            const isSurging = Number.isFinite(change7d) && change7d >= 50 && Number.isFinite(tvl) && tvl >= 50_000;
            if (!isNew && !isSurging) continue;
            const chainsArr = Array.isArray(p.chains) ? p.chains.map(String).filter(Boolean) : [];
            eligible.push({
              handle, name: String(p.name || handle).trim(), url: String(p.url || '').trim(),
              chain: String(p.chain || chainsArr[0] || '').trim(), category: String(p.category || '').trim(),
              tvl: Number.isFinite(tvl) ? tvl : 0, change7d: Number.isFinite(change7d) ? change7d : 0, isNew,
            });
          }
          eligible.sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.change7d - a.change7d || b.tvl - a.tvl);
          summary.eligibleCount = eligible.length;
          let protoQueued = 0;
          const queuedDomains = new Set<string>();
          for (const item of eligible) {
            if (protoQueued >= maxEnqueue || existing.has(item.handle)) continue;
            const dom = extractDedupRootDomain(item.url);
            if ((dom && queuedDomains.has(dom)) || hasExistingProjectForDomain(intelDb, item.url)) continue;
            const queued = queueDefiLlamaCandidate(intelDb, existing, {
              handle: item.handle, displayName: item.name, discoverer: 'defillama', score: item.isNew ? 64 : 60,
              websiteUrl: item.url, chainSlug: normalizeChainSlug(item.chain), chainLabel: item.chain, sector: item.category,
              zh: `${item.name}（${item.chain || '多链'}）近期在 DeFiLlama 新录或 TVL 异动，待深度核验。`,
              en: `${item.name} (${item.chain || 'Multi-chain'}) newly listed or surging on DeFiLlama; pending review.`,
              taskType: 'defillama_new_protocol', priority: 72,
              payload: { name: item.name, chain: item.chain, tvl: item.tvl, change_7d: item.change7d, is_new: item.isNew }, nowIso,
            });
            if (queued) {
              if (dom) queuedDomains.add(dom);
              protoQueued += 1; summary.tasksEnqueued += 1; summary.discovered.push(item.handle);
            }
          }
        }
      }
    } catch (err) {
      summary.error = err instanceof Error ? err.message : String(err);
    }
  }

  // Zero-key live fundraising channel: RootData official public Telegram feed (replaces paywalled llama.fi/raises 402)
  try {
    const res = await fetchFn('https://t.me/s/RootDataLabs', {
      headers: { accept: 'text/html,application/json', 'user-agent': 'Mozilla/5.0 Reson/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) summary.raisesError = `ROOTDATA_RAISES_HTTP_${res.status}`;
    else {
      const bodyText = await res.text();
      const parsed = parseRootDataRaisesHtml(bodyText);
      summary.raisesFetchedCount = parsed.length;
      const eligible = parsed.filter(
        (r) => !HARD_INFRA_HANDLES.has(r.handle) && !existing.has(r.handle) && !rejected.has(r.handle) && !checkCatcherNoiseGate(noiseGate, { handle: r.handle, text: r.snippet }).suppress,
      );
      eligible.sort((a, b) => b.amount - a.amount);
      summary.raisesEligibleCount = eligible.length;
      const insertRaw = intelDb.prepare(
        `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, injection_detected, processed_status, received_at) VALUES ('rootdata_raise', ?, ?, ?, 1, 0, 'pending', ?)`,
      );
      let raisesQueued = 0;
      for (const item of eligible) {
        insertRaw.run(item.handle, `rootdata:${item.msgId}`, JSON.stringify({ ...item, created_at: nowIso }), nowIso);
        if (raisesQueued >= maxEnqueue || existing.has(item.handle)) continue;
        const leadsZh = item.leads.length > 0 ? `，领投：${item.leads.join(' / ')}` : '';
        const leadsEn = item.leads.length > 0 ? ` (led by ${item.leads.join(', ')})` : '';
        const queued = queueDefiLlamaCandidate(intelDb, existing, {
          handle: item.handle, displayName: item.name, discoverer: 'rootdata_raises', score: item.amount >= 5 ? 74 : 66,
          websiteUrl: '', bestTweetUrl: item.source, chainSlug: normalizeChainSlug(item.chain), chainLabel: item.chain,
          sector: item.sector, fundingStatus: 'verified',
          zh: `${item.name} 完成 ${item.round} $${item.amount}M 融资${leadsZh}（RootData），待深度核验。`,
          en: `${item.name} raised $${item.amount}M (${item.round})${leadsEn} via RootData; pending deep review.`,
          taskType: 'defillama_raise_discovery', priority: 78,
          payload: { name: item.name, round: item.round, amount_m: item.amount, lead_investors: item.leads, chain: item.chain, source: item.source, snippet: item.snippet }, nowIso,
        });
        if (queued) { raisesQueued += 1; summary.tasksEnqueued += 1; summary.discovered.push(item.handle); }
      }
    }
  } catch (err) {
    summary.raisesError = err instanceof Error ? err.message : String(err);
  }

  summary.chainsAutoSeeded = autoSeedDiscoveredChainRosters(intelDb, nowIso);
  return summary;
}
