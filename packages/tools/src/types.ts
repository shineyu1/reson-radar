import crypto from 'node:crypto';

export type EvidenceSourceType =
  | 'x_tweet'
  | 'x_profile'
  | 'website'
  | 'doc_page'
  | 'github'
  | 'contract_rpc'
  | 'security_api'
  | 'tg_channel'
  | 'db_snapshot'
  | 'manual';

export interface EvidenceRef {
  source_type: EvidenceSourceType;
  source_url: string;
  tool_name: string;
  fetched_at: string;
  ok: true;
  hash?: string;
  excerpt?: string;
}

export interface ToolSuccess<T> {
  ok: true;
  data: T;
  evidence_ref: EvidenceRef[];
  error_code?: undefined;
  error?: undefined;
}

export interface ToolFailure<T = undefined> {
  ok: false;
  data?: T;
  error_code: string;
  error: string;
  evidence_ref: EvidenceRef[];
}

export type ToolResult<T> = ToolSuccess<T> | ToolFailure<T>;

export interface DbStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}

export interface DbLike {
  prepare(sql: string): DbStatementLike;
  exec(sql: string): void;
}

export const STRICT_HANDLE_RE = /^[a-z0-9_]{1,30}$/;

/**
 * Safely extract a clean lowercase X/Twitter handle string.
 * Defends against object stringification bugs like "[object object]" (Pitfall 9).
 */
export function extractHandleString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const candidate =
      obj.screen_name ??
      obj.screenName ??
      obj.userName ??
      obj.username ??
      obj.handle ??
      '';
    if (typeof candidate !== 'string') return '';
    return normHandle(candidate);
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const cleaned = String(raw).trim().replace(/^@+/, '').toLowerCase();
  if (!cleaned || cleaned.includes('[object') || !STRICT_HANDLE_RE.test(cleaned)) {
    return '';
  }
  return cleaned;
}

export function normHandle(raw: unknown): string {
  if (typeof raw === 'object' && raw !== null) {
    return extractHandleString(raw);
  }
  const cleaned = String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
  if (!cleaned || cleaned.includes('[object')) return '';
  return cleaned;
}

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

export function sha256Short(input: string, len = 16): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, len);
}

export function createEvidenceRef(params: {
  source_type: EvidenceSourceType;
  source_url: string;
  tool_name: string;
  fetched_at?: string;
  contentForHash?: string;
  excerpt?: string;
}): EvidenceRef {
  return {
    source_type: params.source_type,
    source_url: params.source_url,
    tool_name: params.tool_name,
    fetched_at: params.fetched_at || new Date().toISOString(),
    ok: true,
    ...(params.contentForHash ? { hash: sha256Short(params.contentForHash) } : {}),
    ...(params.excerpt ? { excerpt: params.excerpt.slice(0, 240) } : {}),
  };
}

export function okResult<T>(data: T, evidence_ref: EvidenceRef[]): ToolSuccess<T> {
  return { ok: true, data, evidence_ref };
}

export function errResult<T = undefined>(
  error_code: string,
  error: string,
  data?: T
): ToolFailure<T> {
  return {
    ok: false,
    error_code,
    error,
    evidence_ref: [],
    ...(data !== undefined ? { data } : {}),
  };
}

export function getHeader(
  headers: Headers | Record<string, string | string[] | undefined> | undefined | null,
  name: string
): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? (headers as Headers).get(name.toLowerCase()) ?? null;
  }
  const low = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === low) {
      if (Array.isArray(v)) return v[0] ? String(v[0]) : null;
      return v != null ? String(v) : null;
    }
  }
  return null;
}

export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const count = Math.max(1, Math.min(concurrency, items.length));
  const runners = Array.from({ length: count }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx] as T, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;
