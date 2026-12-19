/**
 * Launchpad Evidence Ledger & Core-Tier Nomination Repository (`<= 220L`).
 * Records immutable timestamped evidence nodes (first_public, system_received, ingested,
 * first_visible, user_tracked, official_announcement, probe_diff, mainnet_evidence,
 * first_public_token, delivery_receipt) and manual core-tier confirmations.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  INITIAL_LAUNCHPAD_EVIDENCE_SEEDS,
  resolveLaunchpadIdentity,
  type InitialLaunchpadEvidenceSeed,
  type LaunchpadTraceableEvidence,
  type TraceableEvidenceKind,
} from '@reson/core';
import { ensureLaunchpadRadarSchema, toUtcIsoTimestamp } from '@reson/db';

export type EvidenceNodeType =
  | 'first_public'
  | 'system_received'
  | 'ingested'
  | 'first_visible'
  | 'user_tracked'
  | 'official_announcement'
  | 'probe_diff'
  | 'mainnet_evidence'
  | 'first_public_token'
  | 'delivery_receipt'
  | TraceableEvidenceKind;

const TRACEABLE_EVIDENCE_KINDS = new Set<string>([
  'public_open_confirmed',
  'public_create_confirmed',
  'first_public_token_confirmed',
  'first_observed_token',
  'platform_token_live',
  'mature_operating_confirmed',
]);

export interface LaunchpadEvidenceRecord {
  id: string; canonical_id: string; handle: string; chain: string; node_type: EvidenceNodeType;
  occurred_at: string; received_at: string; source_channel: string; source_url: string;
  summary_zh: string; is_historical_backfill: number; meta_json: string; dedup_key: string; created_at: string;
}

export interface RecordEvidenceInput {
  canonical_id: string; handle?: string; chain?: string; node_type: EvidenceNodeType;
  occurred_at?: string; received_at?: string; source_channel?: string; source_url?: string;
  summary_zh: string; is_historical_backfill?: boolean; meta?: Record<string, unknown>;
  dedup_key: string; nowIso?: string;
}

export interface CoreNominationRecord {
  canonical_id: string; handle: string; brand_name: string; primary_chain: string;
  nomination_reason_code: string; nomination_reason_zh: string;
  status: 'nominated' | 'confirmed' | 'rejected';
  nominated_at: string; confirmed_by: string; confirmed_at: string; updated_at: string;
}

export class LaunchpadEvidenceLedger {
  constructor(private readonly db: DatabaseSync) {
    ensureLaunchpadRadarSchema(db);
  }

  recordIfNew(input: RecordEvidenceInput): { inserted: boolean; id: string } {
    const existing = this.db
      .prepare(`SELECT id FROM launchpad_evidence_ledger WHERE dedup_key = ? LIMIT 1`)
      .get(input.dedup_key) as { id?: string } | undefined;
    if (existing?.id) return { inserted: false, id: existing.id };

    const nowIso = input.nowIso || new Date().toISOString();
    const id = `lpe_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const occurredAt = input.occurred_at ? toUtcIsoTimestamp(input.occurred_at, '') : '';
    const receivedAt = input.received_at ? toUtcIsoTimestamp(input.received_at, '') : '';

    this.db
      .prepare(`
        INSERT OR IGNORE INTO launchpad_evidence_ledger (
          id, canonical_id, handle, chain, node_type, occurred_at, received_at,
          source_channel, source_url, summary_zh, is_historical_backfill, meta_json, dedup_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.canonical_id.toLowerCase(),
        String(input.handle || '').trim().replace(/^@+/, '').toLowerCase(),
        String(input.chain || '').trim().toLowerCase(),
        input.node_type,
        occurredAt,
        receivedAt,
        input.source_channel || '',
        input.source_url || '',
        input.summary_zh,
        input.is_historical_backfill ? 1 : 0,
        JSON.stringify(input.meta || {}),
        input.dedup_key,
        nowIso,
      );

    return { inserted: true, id };
  }

  listByCanonicalOrHandle(canonicalId: string, handle?: string, limit = 80): LaunchpadEvidenceRecord[] {
    const cid = String(canonicalId || '').trim().toLowerCase();
    const h = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
    const clamped = Math.max(1, Math.min(200, limit));
    if (h) {
      return this.db
        .prepare(`
          SELECT * FROM launchpad_evidence_ledger
          WHERE canonical_id = ? OR LOWER(handle) = ?
          ORDER BY COALESCE(NULLIF(occurred_at, ''), NULLIF(received_at, ''), created_at) ASC, id ASC
          LIMIT ?
        `)
        .all(cid, h, clamped) as unknown as LaunchpadEvidenceRecord[];
    }
    return this.db
      .prepare(`
        SELECT * FROM launchpad_evidence_ledger
        WHERE canonical_id = ?
        ORDER BY COALESCE(NULLIF(occurred_at, ''), NULLIF(received_at, ''), created_at) ASC, id ASC
        LIMIT ?
      `)
      .all(cid, clamped) as unknown as LaunchpadEvidenceRecord[];
  }

  listAllTraceableEvidenceMap(): Map<string, LaunchpadTraceableEvidence[]> {
    const out = new Map<string, LaunchpadTraceableEvidence[]>();
    const rows = this.db
      .prepare(`
        SELECT id, canonical_id, chain, node_type, occurred_at, received_at, source_url, summary_zh
        FROM launchpad_evidence_ledger
        WHERE node_type IN (
          'public_open_confirmed', 'public_create_confirmed', 'first_public_token_confirmed',
          'first_observed_token', 'platform_token_live', 'mature_operating_confirmed'
        )
        ORDER BY COALESCE(NULLIF(occurred_at, ''), NULLIF(received_at, ''), created_at) ASC
      `)
      .all() as Array<{ id: string; canonical_id: string; chain: string; node_type: string; occurred_at: string; received_at: string; source_url: string; summary_zh: string }>;
    for (const r of rows) {
      if (!TRACEABLE_EVIDENCE_KINDS.has(r.node_type)) continue;
      const cid = String(r.canonical_id || '').toLowerCase();
      if (!cid) continue;
      const list = out.get(cid) ?? [];
      list.push({ evidence_id: r.id, chain: String(r.chain || '').toLowerCase(), evidence_kind: r.node_type as TraceableEvidenceKind, source_url: r.source_url, occurred_at: r.occurred_at, received_at: r.received_at, summary_zh: r.summary_zh });
      out.set(cid, list);
    }
    return out;
  }

  recordTraceableEvidence(input: {
    canonical_id: string;
    handle?: string;
    chain: string;
    evidence_kind: TraceableEvidenceKind;
    source_url: string;
    occurred_at: string;
    received_at?: string;
    source_channel?: string;
    summary_zh: string;
    is_historical_backfill?: boolean;
    dedup_key?: string;
    nowIso?: string;
  }): { inserted: boolean; id: string } {
    const nowIso = input.nowIso || new Date().toISOString();
    const dedupKey =
      input.dedup_key ||
      `ev:${input.canonical_id.toLowerCase()}:${input.chain.toLowerCase()}:${input.evidence_kind}:${input.source_url.trim()}`;
    return this.recordIfNew({
      canonical_id: input.canonical_id,
      handle: input.handle,
      chain: input.chain,
      node_type: input.evidence_kind,
      occurred_at: input.occurred_at,
      received_at: input.received_at || nowIso,
      source_channel: input.source_channel || 'verified_ledger',
      source_url: input.source_url,
      summary_zh: input.summary_zh,
      is_historical_backfill: input.is_historical_backfill,
      dedup_key: dedupKey,
      nowIso,
    });
  }

  upsertCoreNomination(input: {
    canonical_id: string;
    handle?: string;
    brand_name: string;
    primary_chain: string;
    nomination_reason_code: string;
    nomination_reason_zh: string;
    nowIso?: string;
  }): CoreNominationRecord {
    const cid = input.canonical_id.toLowerCase();
    const nowIso = input.nowIso || new Date().toISOString();
    const existing = this.getCoreNomination(cid);
    if (existing) {
      this.db
        .prepare(`
          UPDATE launchpad_core_nominations
          SET handle = ?, brand_name = ?, primary_chain = ?,
              nomination_reason_code = ?, nomination_reason_zh = ?, updated_at = ?
          WHERE canonical_id = ?
        `)
        .run(
          String(input.handle || existing.handle).toLowerCase(),
          input.brand_name || existing.brand_name,
          input.primary_chain || existing.primary_chain,
          input.nomination_reason_code,
          input.nomination_reason_zh,
          nowIso,
          cid,
        );
      return this.getCoreNomination(cid)!;
    }

    this.db
      .prepare(`
        INSERT INTO launchpad_core_nominations (
          canonical_id, handle, brand_name, primary_chain,
          nomination_reason_code, nomination_reason_zh, status,
          nominated_at, confirmed_by, confirmed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'nominated', ?, '', '', ?)
      `)
      .run(
        cid,
        String(input.handle || '').toLowerCase(),
        input.brand_name,
        input.primary_chain,
        input.nomination_reason_code,
        input.nomination_reason_zh,
        nowIso,
        nowIso,
      );
    return this.getCoreNomination(cid)!;
  }

  confirmCoreNomination(
    canonicalId: string,
    decision: 'confirmed' | 'rejected',
    confirmedBy: string,
    nowIso = new Date().toISOString(),
  ): CoreNominationRecord | null {
    const cid = canonicalId.toLowerCase();
    const existing = this.getCoreNomination(cid);
    if (!existing) return null;
    this.db
      .prepare(`
        UPDATE launchpad_core_nominations
        SET status = ?, confirmed_by = ?, confirmed_at = ?, updated_at = ?
        WHERE canonical_id = ?
      `)
      .run(decision, confirmedBy, nowIso, nowIso, cid);
    return this.getCoreNomination(cid);
  }

  getCoreNomination(canonicalId: string): CoreNominationRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM launchpad_core_nominations WHERE canonical_id = ? LIMIT 1`)
      .get(canonicalId.toLowerCase()) as unknown as CoreNominationRecord | undefined;
    return row ? { ...row } : null;
  }

  listAllCoreNominations(): Map<string, CoreNominationRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM launchpad_core_nominations`)
      .all() as unknown as CoreNominationRecord[];
    const map = new Map<string, CoreNominationRecord>();
    for (const r of rows) map.set(r.canonical_id, { ...r });
    return map;
  }
}

const EXCLUDED_SOURCE_DOMAIN_SHA256 = new Set<string>([
  '3b7fadc491b89eb426588abc6b111ac59e679587bac465154ffd7ceeb703edbd',
]);

function isExcludedSourceHostname(hostname: string): boolean {
  const parts = hostname.trim().toLowerCase().replace(/\.+$/, '').split('.').filter(Boolean);
  for (let i = 0; i < parts.length - 1; i += 1) {
    const candidate = parts.slice(i).join('.');
    const digest = crypto.createHash('sha256').update(candidate).digest('hex');
    if (EXCLUDED_SOURCE_DOMAIN_SHA256.has(digest)) return true;
  }
  return false;
}

export function validateTraceableEvidenceInput(input: {
  rawId: string;
  chain: string;
  sourceUrl: string;
  occurredAt: string;
  summaryZh: string;
}): { ok: true; canonicalId: string; primaryHandle: string; chain: string; sourceUrl: string } | { ok: false; code: string; message: string } {
  const chain = String(input.chain || '').trim().toLowerCase();
  const sourceUrl = String(input.sourceUrl || '').trim();
  const occurredAt = String(input.occurredAt || '').trim();
  const summaryZh = String(input.summaryZh || '').trim();
  if (!chain || !sourceUrl || !occurredAt || !summaryZh) {
    return { ok: false, code: 'MISSING_EVIDENCE_FIELDS', message: 'chain, source_url, occurred_at, and summary_zh are required' };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(sourceUrl);
  } catch {
    return { ok: false, code: 'INVALID_SOURCE_URL', message: 'source_url must be a valid http/https URL' };
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    return { ok: false, code: 'INVALID_SOURCE_URL', message: 'source_url must use http or https protocol' };
  }
  if (isExcludedSourceHostname(parsedUrl.hostname)) {
    return { ok: false, code: 'EXCLUDED_SOURCE_URL', message: 'Excluded source domain is forbidden' };
  }
  if (!Number.isFinite(Date.parse(occurredAt))) {
    return { ok: false, code: 'INVALID_OCCURRED_AT', message: 'occurred_at must be a valid timestamp' };
  }
  const identity = resolveLaunchpadIdentity({ id: input.rawId, handle: input.rawId });
  const knownChains = identity.watchlist_entry?.chains.map((c) => String(c).trim().toLowerCase()).filter(Boolean) ?? [];
  if (knownChains.length > 0 && !knownChains.includes(chain)) {
    return {
      ok: false,
      code: 'CHAIN_MISMATCH',
      message: `Chain "${chain}" does not match deployments [${knownChains.join(', ')}] for ${identity.canonical_id}`,
    };
  }
  return { ok: true, canonicalId: identity.canonical_id, primaryHandle: identity.primary_handle, chain, sourceUrl };
}

export interface ImportInitialEvidenceOptions {
  platform?: string;
  chain?: string;
  kind?: string;
  dryRun?: boolean;
  nowMs?: number;
  seeds?: ReadonlyArray<InitialLaunchpadEvidenceSeed>;
}

/**
 * Granular, idempotent, non-overwriting importer for verifiable first-batch initial public evidence.
 * Supports selective filtering by `platform`, `chain`, `kind`, and `dryRun` preview.
 * Uses `INSERT OR IGNORE` by `dedup_key` and NEVER writes `launchpad_core_nominations`.
 */
export function importInitialLaunchpadEvidence(
  intelDb: DatabaseSync | null,
  nowOrOpts: number | ImportInitialEvidenceOptions = Date.now(),
  seedsArg?: ReadonlyArray<InitialLaunchpadEvidenceSeed>,
): {
  inserted: number;
  skipped: number;
  total: number;
  dry_run: boolean;
  items: Array<{ canonical_id: string; chain: string; evidence_kind: string; source_url: string; occurred_at: string; status: string; reason?: string }>;
} {
  const opts: ImportInitialEvidenceOptions = typeof nowOrOpts === 'number' ? { nowMs: nowOrOpts, seeds: seedsArg } : nowOrOpts;
  const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString();
  const pF = String(opts.platform || '').trim().toLowerCase();
  const cF = String(opts.chain || '').trim().toLowerCase();
  const kF = String(opts.kind || '').trim().toLowerCase();
  const dryRun = Boolean(opts.dryRun || !intelDb);
  const matched = (opts.seeds ?? INITIAL_LAUNCHPAD_EVIDENCE_SEEDS).filter(
    (s) => (!pF || s.canonical_id.toLowerCase() === pF) && (!cF || s.chain.toLowerCase() === cF) && (!kF || s.evidence_kind.toLowerCase() === kF),
  );
  const ledger = dryRun ? null : new LaunchpadEvidenceLedger(intelDb!);
  let inserted = 0;
  let skipped = 0;
  const items: Array<{ canonical_id: string; chain: string; evidence_kind: string; source_url: string; occurred_at: string; status: string; reason?: string }> = [];
  for (const s of matched) {
    const check = validateTraceableEvidenceInput({ rawId: s.canonical_id, chain: s.chain, sourceUrl: s.source_url, occurredAt: s.occurred_at, summaryZh: s.summary_zh });
    if (!check.ok) {
      skipped += 1;
      items.push({ canonical_id: s.canonical_id, chain: s.chain, evidence_kind: s.evidence_kind, source_url: s.source_url, occurred_at: s.occurred_at, status: 'rejected', reason: check.code });
      continue;
    }
    if (dryRun || !ledger) {
      items.push({ canonical_id: check.canonicalId, chain: check.chain, evidence_kind: s.evidence_kind, source_url: check.sourceUrl, occurred_at: s.occurred_at, status: 'ready' });
      continue;
    }
    const res = ledger.recordTraceableEvidence({
      canonical_id: check.canonicalId, handle: s.handle || check.primaryHandle, chain: check.chain,
      evidence_kind: s.evidence_kind, source_url: check.sourceUrl, occurred_at: s.occurred_at,
      received_at: nowIso, source_channel: s.source_channel, summary_zh: s.summary_zh,
      is_historical_backfill: s.is_historical_backfill, dedup_key: s.dedup_key, nowIso,
    });
    if (res.inserted) { inserted += 1; items.push({ canonical_id: check.canonicalId, chain: check.chain, evidence_kind: s.evidence_kind, source_url: check.sourceUrl, occurred_at: s.occurred_at, status: 'inserted' }); }
    else { skipped += 1; items.push({ canonical_id: check.canonicalId, chain: check.chain, evidence_kind: s.evidence_kind, source_url: check.sourceUrl, occurred_at: s.occurred_at, status: 'duplicate_skipped' }); }
  }
  return { inserted, skipped, total: matched.length, dry_run: dryRun, items };
}
