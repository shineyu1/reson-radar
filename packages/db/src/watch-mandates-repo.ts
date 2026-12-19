/**
 * Wave 12 L4 Watch Mandates Repository (`watch-mandates-repo.ts`, <215 lines).
 * Stores structured Owner/Chief directives (`spinoff_watch`, `window_watch`, `topic_rescope`)
 * in `intel.db.watch_mandates` with active dedup, triggers, expiry, and candidate matching.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const WATCH_MANDATE_KINDS = ['spinoff_watch', 'window_watch', 'topic_rescope'] as const;
export type WatchMandateKind = (typeof WATCH_MANDATE_KINDS)[number];
export const WATCH_MANDATE_STATUSES = ['active', 'fulfilled', 'expired', 'cancelled'] as const;
export type WatchMandateStatus = (typeof WATCH_MANDATE_STATUSES)[number];

export interface WatchMandateRecord {
  id: string;
  mandate_kind: WatchMandateKind;
  target_handle: string;
  chain_slug: string;
  pattern_text: string;
  instruction_zh: string;
  status: WatchMandateStatus;
  priority: number;
  triggered_count: number;
  last_triggered_at: string | null;
  expires_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertWatchMandateInput {
  id?: string;
  mandateKind?: WatchMandateKind;
  targetHandle?: string;
  chainSlug?: string;
  patternText?: string;
  instructionZh?: string;
  priority?: number;
  expiresAt?: string | null;
  createdBy?: string;
  nowIso?: string;
}

export interface MatchMandatesCandidateInput {
  handle?: string;
  parentHandle?: string;
  chainSlug?: string;
  text?: string;
  nowIso?: string;
}

const VALID_KINDS = new Set<string>(WATCH_MANDATE_KINDS);
const VALID_STATUSES = new Set<string>(WATCH_MANDATE_STATUSES);
const cleanHandle = (raw?: string | null): string => String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
const cleanSlug = (raw?: string | null): string =>
  String(raw ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');

function mapMandateRow(r: Record<string, unknown>): WatchMandateRecord {
  const kind = String(r.mandate_kind || 'spinoff_watch');
  const status = String(r.status || 'active');
  return {
    id: String(r.id),
    mandate_kind: (VALID_KINDS.has(kind) ? kind : 'spinoff_watch') as WatchMandateKind,
    target_handle: String(r.target_handle || ''),
    chain_slug: String(r.chain_slug || ''),
    pattern_text: String(r.pattern_text || ''),
    instruction_zh: String(r.instruction_zh || ''),
    status: (VALID_STATUSES.has(status) ? status : 'active') as WatchMandateStatus,
    priority: Number(r.priority ?? 90),
    triggered_count: Number(r.triggered_count ?? 0),
    last_triggered_at: r.last_triggered_at ? String(r.last_triggered_at) : null,
    expires_at: r.expires_at ? String(r.expires_at) : null,
    created_by: String(r.created_by || 'owner'),
    created_at: String(r.created_at || ''),
    updated_at: String(r.updated_at || ''),
  };
}

export class WatchMandatesRepository {
  constructor(private readonly db: DatabaseSync) {}

  getById(id: string): WatchMandateRecord | null {
    const row = this.db.prepare('SELECT * FROM watch_mandates WHERE id = ? LIMIT 1').get(String(id || '').trim()) as Record<string, unknown> | undefined;
    return row ? mapMandateRow(row) : null;
  }

  upsertMandate(input: UpsertWatchMandateInput): { record: WatchMandateRecord; created: boolean } {
    const kind: WatchMandateKind = input.mandateKind && VALID_KINDS.has(input.mandateKind) ? input.mandateKind : 'spinoff_watch';
    const targetHandle = cleanHandle(input.targetHandle);
    const chainSlug = cleanSlug(input.chainSlug);
    const patternText = String(input.patternText ?? '').trim().slice(0, 200);
    const instructionZh = String(input.instructionZh ?? '').trim().slice(0, 400);
    const priority = Math.max(1, Math.min(100, Math.round(Number(input.priority ?? 90))));
    const expiresAt = input.expiresAt ? String(input.expiresAt).trim() : null;
    const nowIso = input.nowIso || new Date().toISOString();
    const createdBy = String(input.createdBy || 'owner').trim() || 'owner';

    const existing = this.db.prepare(
      `SELECT id FROM watch_mandates
       WHERE status = 'active' AND mandate_kind = ? AND LOWER(target_handle) = LOWER(?)
         AND LOWER(chain_slug) = LOWER(?) AND LOWER(pattern_text) = LOWER(?) LIMIT 1`,
    ).get(kind, targetHandle, chainSlug, patternText) as { id?: string } | undefined;

    if (existing?.id) {
      this.db.prepare(
        `UPDATE watch_mandates
         SET instruction_zh = CASE WHEN ? != '' THEN ? ELSE instruction_zh END,
             priority = MAX(priority, ?), expires_at = COALESCE(?, expires_at), updated_at = ?
         WHERE id = ?`,
      ).run(instructionZh, instructionZh, priority, expiresAt, nowIso, existing.id);
      return { record: this.getById(existing.id)!, created: false };
    }

    const id = input.id?.trim() || `mandate_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    this.db.prepare(
      `INSERT INTO watch_mandates (
        id, mandate_kind, target_handle, chain_slug, pattern_text, instruction_zh,
        status, priority, triggered_count, last_triggered_at, expires_at, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0, NULL, ?, ?, ?, ?)`,
    ).run(id, kind, targetHandle, chainSlug, patternText, instructionZh, priority, expiresAt, createdBy, nowIso, nowIso);
    return { record: this.getById(id)!, created: true };
  }

  listMandates(opts: { status?: WatchMandateStatus | string; mandateKind?: WatchMandateKind; limit?: number } = {}): WatchMandateRecord[] {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.status && VALID_STATUSES.has(opts.status)) { clauses.push('status = ?'); params.push(opts.status); }
    if (opts.mandateKind && VALID_KINDS.has(opts.mandateKind)) { clauses.push('mandate_kind = ?'); params.push(opts.mandateKind); }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);
    return (this.db.prepare(`SELECT * FROM watch_mandates ${whereSql} ORDER BY priority DESC, updated_at DESC, created_at DESC LIMIT ?`).all(...params) as Record<string, unknown>[]).map(mapMandateRow);
  }

  cancelMandate(id: string, nowIso = new Date().toISOString()): WatchMandateRecord | null {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const res = this.db.prepare(`UPDATE watch_mandates SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(nowIso, cleanId);
    return Number(res.changes || 0) > 0 ? this.getById(cleanId) : null;
  }

  cancelByTargetHandle(handle: string, nowIso = new Date().toISOString()): number {
    const h = cleanHandle(handle);
    if (!h) return 0;
    return Number(this.db.prepare(`UPDATE watch_mandates SET status = 'cancelled', updated_at = ? WHERE status = 'active' AND LOWER(target_handle) = ?`).run(nowIso, h).changes || 0);
  }

  recordTrigger(id: string, nowIso = new Date().toISOString(), markFulfilled = false): WatchMandateRecord | null {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const res = this.db.prepare(
      `UPDATE watch_mandates
       SET triggered_count = triggered_count + 1, last_triggered_at = ?,
           status = CASE WHEN ? = 1 THEN 'fulfilled' ELSE status END, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, markFulfilled ? 1 : 0, nowIso, cleanId);
    return Number(res.changes || 0) > 0 ? this.getById(cleanId) : null;
  }

  expireStaleMandates(nowIso = new Date().toISOString()): number {
    return Number(
      this.db.prepare(
        `UPDATE watch_mandates SET status = 'expired', updated_at = ?
         WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at != '' AND expires_at <= ?`,
      ).run(nowIso, nowIso).changes || 0,
    );
  }

  matchActiveMandatesForCandidate(input: MatchMandatesCandidateInput): WatchMandateRecord[] {
    const nowIso = input.nowIso || new Date().toISOString();
    const handle = cleanHandle(input.handle);
    const parentHandle = cleanHandle(input.parentHandle);
    const chainSlug = cleanSlug(input.chainSlug);
    const haystack = `${String(input.text ?? '')} ${handle} ${parentHandle}`.toLowerCase();

    const rows = this.db.prepare(
      `SELECT * FROM watch_mandates
       WHERE status = 'active' AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)
       ORDER BY priority DESC, updated_at DESC LIMIT 200`,
    ).all(nowIso) as Record<string, unknown>[];

    const matched: WatchMandateRecord[] = [];
    for (const row of rows) {
      const m = mapMandateRow(row);
      if (!m.target_handle && !m.chain_slug && !m.pattern_text) continue;
      if (m.target_handle) {
        const hitHandle = m.target_handle === handle || (Boolean(parentHandle) && m.target_handle === parentHandle)
          || haystack.includes(`@${m.target_handle}`) || haystack.includes(`x.com/${m.target_handle}`);
        if (!hitHandle) continue;
      }
      if (m.chain_slug && m.chain_slug !== chainSlug && (chainSlug || !haystack.includes(m.chain_slug))) continue;
      if (m.pattern_text) {
        const terms = m.pattern_text.toLowerCase().split(/[|,，/]+/).map((s) => s.trim()).filter(Boolean);
        if (terms.length > 0 && !terms.some((t) => haystack.includes(t))) continue;
      }
      matched.push(m);
    }
    return matched;
  }
}
