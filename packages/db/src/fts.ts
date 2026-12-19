/**
 * SQLite FTS5 (`intel_fts`) indexing and hardened full-text search helpers.
 * Defends against FTS5 operator injection (`AND`/`OR`/`NOT`/`NEAR`),
 * invisible/Bidi/control characters, and unbounded token lengths.
 */

import type { DatabaseSync } from 'node:sqlite';

export interface FtsDocument {
  docId: string;
  docType: 'project' | 'memory' | 'opportunity' | 'tweet' | 'task' | 'sitrep' | 'scout_mention';
  projectHandle: string;
  chainSlug?: string;
  title: string;
  body: string;
}

export interface FtsSearchHit {
  docId: string;
  docType: string;
  projectHandle: string;
  chainSlug: string;
  title: string;
  snippet: string;
  rank: number;
}

const CONTROL_AND_INVISIBLE_RE = /[\u0000-\u001F\u007F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const FTS5_SYNTAX_CHAR_RE = /["'`*():^~{}[\]\\+\-/;<>|]/g;
const FTS5_OPERATOR_TOKEN_RE = /^(?:and|or|not|near)$/i;
const MAX_FTS_TOKEN_LEN = 48;
const MAX_FTS_TOKENS = 12;

export function sanitizeFtsQuery(rawQuery: string): string {
  const cleaned = String(rawQuery || '')
    .replace(CONTROL_AND_INVISIBLE_RE, '')
    .replace(FTS5_SYNTAX_CHAR_RE, ' ')
    .trim();

  if (!cleaned) return '';

  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim().slice(0, MAX_FTS_TOKEN_LEN))
    .filter((t) => t.length > 0 && !FTS5_OPERATOR_TOKEN_RE.test(t))
    .slice(0, MAX_FTS_TOKENS);

  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

export function upsertFtsDocument(db: DatabaseSync, doc: FtsDocument): void {
  db.prepare('DELETE FROM intel_fts WHERE doc_id = ?').run(doc.docId);
  db.prepare(
    `INSERT INTO intel_fts (doc_id, doc_type, project_handle, chain_slug, title, body)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    doc.docId,
    doc.docType,
    doc.projectHandle.toLowerCase(),
    (doc.chainSlug || '').toLowerCase(),
    doc.title,
    doc.body,
  );
}

export function deleteFtsDocument(db: DatabaseSync, docId: string): void {
  db.prepare('DELETE FROM intel_fts WHERE doc_id = ?').run(docId);
}

export function searchIntelFts(
  db: DatabaseSync,
  rawQuery: string,
  opts: { limit?: number; docType?: string; chainSlug?: string } = {},
): FtsSearchHit[] {
  const query = sanitizeFtsQuery(rawQuery);
  if (!query) return [];
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));

  const clauses = ['intel_fts MATCH ?'];
  const params: Array<string | number> = [query];

  if (opts.docType) {
    clauses.push('doc_type = ?');
    params.push(opts.docType);
  }
  if (opts.chainSlug) {
    clauses.push('chain_slug = ?');
    params.push(opts.chainSlug.toLowerCase());
  }
  params.push(limit);

  const sql = `
    SELECT
      doc_id AS docId,
      doc_type AS docType,
      project_handle AS projectHandle,
      chain_slug AS chainSlug,
      title,
      snippet(intel_fts, 5, '[', ']', '…', 20) AS snippet,
      bm25(intel_fts) AS rank
    FROM intel_fts
    WHERE ${clauses.join(' AND ')}
    ORDER BY rank ASC
    LIMIT ?
  `;

  return db.prepare(sql).all(...params) as unknown as FtsSearchHit[];
}
