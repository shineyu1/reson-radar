/**
 * Project Bio & Website URL Diff Tracker (`< 175L`).
 * Strips whitespace/UTM noise, flags high-signal bio/URL mutations ($TICKER, CAs,
 * testnet/mainnet/points/airdrop/claim/live/season, root domain swaps), logs to
 * `project_bio_diffs`, and emits deduped actionable `signal_pool` entries.
 */

import type { DatabaseSync } from 'node:sqlite';
import { normHandle } from './types.js';

export type BioDiffField = 'bio' | 'website' | 'both';
export interface ProjectBioUrlDiffResult {
  changed: boolean; field: BioDiffField; isHighSignal: boolean;
  summaryZh: string; summaryEn: string; oldExcerpt: string; newExcerpt: string;
}
export interface RecordProjectBioDiffInput { handle: string; nextBio: string; nextWebsite?: string; nowIso?: string; }
export interface RecordProjectBioDiffResult {
  recorded: boolean; initialized: boolean; highSignal: boolean; signalInserted: boolean; diff?: ProjectBioUrlDiffResult;
}

const TICKER_RE = /\$(?:[A-Z][A-Z0-9]{1,9})\b/g;
const EVM_CA_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const SOL_CA_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const LAUNCH_KW_RE =
  /\b(?:testnet|mainnet|points|airdrop|claim|live|season(?:\s*\d+)?)\b|测试网|主网|积分|空投|领币|已上线|第[一二三四五\d]+季/gi;
const TRACKING_PARAMS = new Set(['ref', 'fbclid', 'gclid', 'mc_cid', 'mc_eid', 's', 't']);
const TCO_SHORT_URL_RE = /^https?:\/\/t\.co\/[a-z0-9]+$/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()]+/gi;
const normText = (raw: unknown): string => String(raw || '').replace(/\s+/g, ' ').trim();
const excerpt = (s: string, max = 160): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

/**
 * Detects cosmetic-only bio differences caused by X scraper inconsistencies
 * (whitespace/newline differences or `https://t.co/...` short URL vs expanded URL flip-flops).
 */
export function isCosmeticBioDiff(oldBioRaw: unknown, newBioRaw: unknown): boolean {
  const oldNorm = normText(oldBioRaw);
  const newNorm = normText(newBioRaw);
  if (oldNorm === newNorm) return true;
  if (!oldNorm || !newNorm) return false;

  const oldTextOnly = normText(oldNorm.replace(URL_IN_TEXT_RE, ' '));
  const newTextOnly = normText(newNorm.replace(URL_IN_TEXT_RE, ' '));
  if (oldTextOnly !== newTextOnly) return false;

  const oldUrls = oldNorm.match(URL_IN_TEXT_RE) || [];
  const newUrls = newNorm.match(URL_IN_TEXT_RE) || [];
  if (oldUrls.length !== newUrls.length) return false;
  if (oldUrls.length === 0) return true;

  for (let i = 0; i < oldUrls.length; i += 1) {
    const a = oldUrls[i]!;
    const b = newUrls[i]!;
    if (canonicalizeUrlForDiff(a) === canonicalizeUrlForDiff(b)) continue;
    if (TCO_SHORT_URL_RE.test(a) || TCO_SHORT_URL_RE.test(b)) continue;
    return false;
  }
  return true;
}

const SOCIAL_ROOT_DOMAINS = new Set(['x.com', 'twitter.com', 't.me', 'telegram.me', 'discord.gg', 'discord.com']);
const URL_DIFF_FIELD_RE = /url|domain|link|website/i;
const BIO_DIFF_IDEMPOTENT_WINDOW_MS = 30 * 86_400_000;
const URL_DIFF_FLIPFLOP_COOLDOWN_MS = 7 * 86_400_000;

export function normalizeUrlStripUtm(raw: unknown): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    for (const k of Array.from(u.searchParams.keys())) {
      if (k.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
    }
    const sorted = new URLSearchParams(Array.from(u.searchParams.entries()).sort(([a], [b]) => a.localeCompare(b)));
    const qs = sorted.toString();
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
    if (!host || !host.includes('.')) return '';
    const pathname = u.pathname.replace(/\/+$/, '');
    return `https://${host}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return clean.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Canonical URL comparison key: ignores protocol (`http`/`https`), `www.`, uppercase/lowercase,
 * trailing slashes, `#hash` fragments, and UTM/tracking query parameters.
 */
export function canonicalizeUrlForDiff(raw: unknown): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    for (const k of Array.from(u.searchParams.keys())) {
      if (k.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
    }
    const entries: Array<[string, string]> = Array.from(u.searchParams.entries())
      .map(([k, v]): [string, string] => [k.toLowerCase(), v.trim().toLowerCase()])
      .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv));
    const qs = entries.length > 0 ? `?${new URLSearchParams(entries).toString()}` : '';
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
    if (!host || !host.includes('.')) return '';
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${pathname}${qs}`;
  } catch {
    return clean
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

export function buildBioDiffCanonicalKey(fieldName: unknown, oldValue: unknown, newValue: unknown): string {
  const f = String(fieldName || 'bio').trim().toLowerCase();
  if (URL_DIFF_FIELD_RE.test(f)) {
    return `website:${canonicalizeUrlForDiff(oldValue)}->${canonicalizeUrlForDiff(newValue)}`;
  }
  if (f === 'both') {
    const splitBoth = (v: unknown) => {
      const s = String(v || '');
      const idx = s.lastIndexOf(' | ');
      if (idx === -1) return { bio: normText(s).toLowerCase(), url: '' };
      return { bio: normText(s.slice(0, idx)).toLowerCase(), url: canonicalizeUrlForDiff(s.slice(idx + 3)) };
    };
    const o = splitBoth(oldValue);
    const n = splitBoth(newValue);
    return `both:${o.bio}|${o.url}->${n.bio}|${n.url}`;
  }
  return `${f}:${normText(oldValue).toLowerCase()}->${normText(newValue).toLowerCase()}`;
}

function extractRootDomain(url: string): string {
  if (!url) return '';
  try {
    const parts = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
    return parts.length >= 2 ? parts.slice(-2).join('.') : (parts[0] || '');
  } catch { return ''; }
}

function extractHighSignalTokens(text: string): Set<string> {
  const out = new Set<string>();
  const noUrls = text.replace(/https?:\/\/\S+/gi, ' ');
  for (const m of noUrls.matchAll(TICKER_RE)) out.add(`ticker:${m[0]}`);
  for (const m of noUrls.matchAll(EVM_CA_RE)) out.add(`ca:${m[0].toLowerCase()}`);
  for (const m of noUrls.matchAll(SOL_CA_RE)) {
    if (/\d/.test(m[0]) && /[a-z]/.test(m[0]) && /[A-Z]/.test(m[0])) out.add(`ca:${m[0]}`);
  }
  for (const m of noUrls.matchAll(LAUNCH_KW_RE)) out.add(`kw:${m[0].toLowerCase().replace(/\s+/g, '')}`);
  return out;
}

export function evaluateProjectBioAndUrlDiff(
  prevBio: string,
  nextBio: string,
  prevUrl?: string,
  nextUrl?: string
): ProjectBioUrlDiffResult {
  const oldB = normText(prevBio), newB = normText(nextBio);
  const oldU = normalizeUrlStripUtm(prevUrl), newU = normalizeUrlStripUtm(nextUrl);
  const oldCanonU = canonicalizeUrlForDiff(prevUrl), newCanonU = canonicalizeUrlForDiff(nextUrl);
  const bioChanged = !isCosmeticBioDiff(oldB, newB);
  const urlChanged =
    (prevUrl !== undefined || nextUrl !== undefined) &&
    Boolean(newCanonU) &&
    oldCanonU !== newCanonU;
  const changed = bioChanged || urlChanged;
  const field: BioDiffField = bioChanged && urlChanged ? 'both' : urlChanged ? 'website' : 'bio';

  const prevRoot = extractRootDomain(oldU), nextRoot = extractRootDomain(newU);
  const domainChanged = urlChanged && Boolean(nextRoot) && prevRoot !== nextRoot;
  const prevTokens = extractHighSignalTokens(`${oldB} ${oldU}`);
  const added = Array.from(extractHighSignalTokens(`${newB} ${newU}`)).filter((t) => !prevTokens.has(t));
  const isHighSignal = changed && (added.length > 0 || domainChanged);

  const cues = added.slice(0, 3).map((t) => t.replace(/^(?:ticker|ca|kw):/, ''));
  if (domainChanged) cues.push(nextRoot);
  const cueText = cues.join(', ');

  const summaryZh = !changed ? '简介与官网无实质变化'
    : field === 'website' ? `官网链接变更${domainChanged ? `（主域切换至 ${nextRoot}）` : ''}`
    : isHighSignal ? `官方简介出现高信号更新（新增 ${cueText}）`
    : field === 'both' ? '官方简介与官网链接发生更新' : '官方简介文案发生更新';
  const summaryEn = !changed ? 'No meaningful bio or website change'
    : field === 'website' ? `Website URL changed${domainChanged ? ` (root domain -> ${nextRoot})` : ''}`
    : isHighSignal ? `High-signal bio update (added ${cueText})`
    : field === 'both' ? 'Official bio and website updated' : 'Official bio updated';

  const oldExcerpt = excerpt(field === 'website' ? oldU : field === 'both' ? `${oldB} | ${oldU}` : oldB);
  const newExcerpt = excerpt(field === 'website' ? newU : field === 'both' ? `${newB} | ${newU}` : newB);
  return { changed, field, isHighSignal, summaryZh, summaryEn, oldExcerpt, newExcerpt };
}

export function deduplicateHistoricalBioDiffs(intelDb: DatabaseSync): { deleted: number } {
  try {
    if (!intelDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_bio_diffs'`).get()) {
      return { deleted: 0 };
    }
    const rows = intelDb.prepare(`
      SELECT id, project_handle, field_name, old_value, new_value, detected_at
      FROM project_bio_diffs
      ORDER BY detected_at DESC, id DESC
    `).all() as Array<{
      id: number; project_handle: string; field_name: string; old_value: string; new_value: string; detected_at: string;
    }>;
    const seen = new Set<string>();
    const toDelete: number[] = [];
    for (const r of rows) {
      const h = String(r.project_handle || '').trim().toLowerCase();
      const f = String(r.field_name || 'bio').trim().toLowerCase();
      if (URL_DIFF_FIELD_RE.test(f)) {
        const cOld = canonicalizeUrlForDiff(r.old_value);
        const cNew = canonicalizeUrlForDiff(r.new_value);
        if (!cNew || cOld === cNew) {
          toDelete.push(Number(r.id));
          continue;
        }
      }
      const key = `${h}|${buildBioDiffCanonicalKey(f, r.old_value, r.new_value)}`;
      if (seen.has(key)) {
        toDelete.push(Number(r.id));
      } else {
        seen.add(key);
      }
    }
    if (toDelete.length === 0) return { deleted: 0 };
    const delStmt = intelDb.prepare(`DELETE FROM project_bio_diffs WHERE id = ?`);
    for (const id of toDelete) delStmt.run(id);
    return { deleted: toDelete.length };
  } catch {
    return { deleted: 0 };
  }
}

export function recordProjectBioDiffIfChanged(
  intelDb: DatabaseSync,
  input: RecordProjectBioDiffInput
): RecordProjectBioDiffResult {
  const noop: RecordProjectBioDiffResult = { recorded: false, initialized: false, highSignal: false, signalInserted: false };
  const handle = normHandle(input.handle);
  const nextBio = normText(input.nextBio);
  if (!handle) return noop;

  let hasCanonicalCol = false;
  try {
    const cols = new Set((intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
    if (!cols.has('last_bio_snapshot')) return noop;
    hasCanonicalCol = cols.has('canonical_root_domain');
  } catch { return noop; }

  const row = intelDb
    .prepare(`SELECT handle, COALESCE(last_bio_snapshot, '') AS last_bio_snapshot, COALESCE(website_url, '') AS website_url FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
    .get(handle) as { handle: string; last_bio_snapshot: string; website_url: string } | undefined;
  if (!row) return noop;

  const nowIso = input.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  if (!row.last_bio_snapshot.trim()) {
    if (!nextBio) return noop;
    intelDb.prepare(`UPDATE projects SET last_bio_snapshot = ?, updated_at = ? WHERE handle = ?`).run(nextBio, nowIso, row.handle);
    return { recorded: false, initialized: true, highSignal: false, signalInserted: false };
  }

  const nextUrlArg = input.nextWebsite !== undefined ? input.nextWebsite : undefined;
  const diff = evaluateProjectBioAndUrlDiff(row.last_bio_snapshot, nextBio || row.last_bio_snapshot, nextUrlArg !== undefined ? row.website_url : undefined, nextUrlArg);
  if (!diff.changed) return { ...noop, diff };

  const cleanNextWebsite = nextUrlArg && String(nextUrlArg).trim() ? normalizeUrlStripUtm(nextUrlArg) : '';
  const nextRootDomain = extractRootDomain(cleanNextWebsite);
  const shouldSyncWebsite =
    (diff.field === 'website' || diff.field === 'both') &&
    Boolean(cleanNextWebsite && /^https:\/\//i.test(cleanNextWebsite) && nextRootDomain && !SOCIAL_ROOT_DOMAINS.has(nextRootDomain));

  if (shouldSyncWebsite) {
    if (hasCanonicalCol) {
      intelDb.prepare(`UPDATE projects SET last_bio_snapshot = ?, website_url = ?, canonical_root_domain = ?, updated_at = ? WHERE handle = ?`)
        .run(nextBio || row.last_bio_snapshot, cleanNextWebsite, nextRootDomain, nowIso, row.handle);
    } else {
      intelDb.prepare(`UPDATE projects SET last_bio_snapshot = ?, website_url = ?, updated_at = ? WHERE handle = ?`)
        .run(nextBio || row.last_bio_snapshot, cleanNextWebsite, nowIso, row.handle);
    }
  } else {
    intelDb.prepare(`UPDATE projects SET last_bio_snapshot = ?, updated_at = ? WHERE handle = ?`).run(nextBio || row.last_bio_snapshot, nowIso, row.handle);
  }

  let alreadyRecordedSame = false;
  try {
    if (intelDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_bio_diffs'`).get()) {
      const incomingKey = buildBioDiffCanonicalKey(diff.field, diff.oldExcerpt, diff.newExcerpt);
      const isUrlDiff = URL_DIFF_FIELD_RE.test(diff.field);
      const incomingOldCanon = isUrlDiff ? canonicalizeUrlForDiff(diff.oldExcerpt) : '';
      const incomingNewCanon = isUrlDiff ? canonicalizeUrlForDiff(diff.newExcerpt) : '';
      if (isUrlDiff && (!incomingNewCanon || incomingOldCanon === incomingNewCanon)) {
        alreadyRecordedSame = true;
      } else {
        const recentRows = intelDb.prepare(
          `SELECT field_name, old_value, new_value, detected_at
           FROM project_bio_diffs
           WHERE LOWER(project_handle) = LOWER(?)
           ORDER BY detected_at DESC, id DESC
           LIMIT 50`,
        ).all(row.handle) as Array<{ field_name?: string; old_value?: string; new_value?: string; detected_at?: string }>;

        let seenSameFieldLatest = false;
        for (const prev of recentRows) {
          const prevField = String(prev.field_name || 'bio').trim().toLowerCase();
          const prevKey = buildBioDiffCanonicalKey(prevField, prev.old_value, prev.new_value);
          const prevMs = prev.detected_at ? Date.parse(prev.detected_at) : NaN;
          const ageMs = Number.isFinite(prevMs) ? Math.abs(nowMs - prevMs) : 0;

          if (prevKey === incomingKey) {
            // Exact same normalized diff: idempotent if it's the latest diff for this field OR within 30d cooldown
            if (!seenSameFieldLatest || ageMs <= BIO_DIFF_IDEMPOTENT_WINDOW_MS) {
              alreadyRecordedSame = true;
              break;
            }
          }
          if (isUrlDiff && URL_DIFF_FIELD_RE.test(prevField) && ageMs <= URL_DIFF_FLIPFLOP_COOLDOWN_MS) {
            const prevOldCanon = canonicalizeUrlForDiff(prev.old_value);
            const prevNewCanon = canonicalizeUrlForDiff(prev.new_value);
            // Suppress scraper flip-flop (A -> B then B -> A within 7d) or repeated landing on same target URL within 7d
            if (
              (prevOldCanon === incomingNewCanon && prevNewCanon === incomingOldCanon) ||
              (prevNewCanon === incomingNewCanon && prevOldCanon === incomingOldCanon)
            ) {
              alreadyRecordedSame = true;
              break;
            }
          }
          if (prevField === diff.field) seenSameFieldLatest = true;
        }
      }

      if (!alreadyRecordedSame) {
        intelDb.prepare(`INSERT INTO project_bio_diffs (project_handle, field_name, old_value, new_value, summary_zh, summary_en, detected_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(row.handle, diff.field, diff.oldExcerpt, diff.newExcerpt, diff.summaryZh, diff.summaryEn, nowIso);
      }
    }
  } catch { /* tolerate pre-migration DB */ }
  if (alreadyRecordedSame) return { recorded: false, initialized: false, highSignal: false, signalInserted: false, diff };

  let signalInserted = false;
  if (diff.isHighSignal) {
    try {
      if (intelDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'signal_pool'`).get()) {
        const day = nowIso.slice(0, 10);
        const hLower = row.handle.toLowerCase();
        const actionUrl = nextUrlArg && /^https?:\/\//i.test(nextUrlArg) ? nextUrlArg : `https://x.com/${row.handle}`;
        const r = intelDb.prepare(
          `INSERT OR IGNORE INTO signal_pool (id, dedup_key, project_handle, source_type, source_url, author_handle, certainty, pool_status, translation_quality, title_zh, title_en, summary_zh, summary_en, raw_text, rule_trace_json, push_reason, action_url, event_occurred_at, created_at, updated_at)
           VALUES (?, ?, ?, 'bio_diff', ?, ?, 'confirmed_actionable', 'held_in_pool', 'verified_zh', ?, ?, ?, ?, ?, ?, 'bio_diff_high_signal', ?, ?, ?, ?)`
        ).run(
          `sig_biodiff_${hLower}_${day.replace(/-/g, '')}`, `bio_diff:${hLower}:${day}`, row.handle, `https://x.com/${row.handle}`, row.handle,
          `@${row.handle} ${diff.summaryZh}`, `@${row.handle} ${diff.summaryEn}`,
          `${diff.summaryZh}：${diff.newExcerpt}`, `${diff.summaryEn}: ${diff.newExcerpt}`,
          diff.newExcerpt, JSON.stringify(['bio_diff_high_signal', diff.field]), actionUrl, nowIso, nowIso, nowIso
        );
        signalInserted = Number(r.changes || 0) > 0;
      }
    } catch { /* tolerate minimal schema */ }
  }
  return { recorded: true, initialized: false, highSignal: diff.isHighSignal, signalInserted, diff };
}
