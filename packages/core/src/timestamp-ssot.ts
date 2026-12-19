/**
 * Reson V3 — Canonical UTC ISO-8601 Timestamp SSOT (`<= 60` lines).
 * Single source of truth for normalizing RFC2822 / non-ISO timestamps into UTC ISO-8601
 * (`YYYY-MM-DDTHH:mm:ss.sssZ`) and comparing timestamps strictly by epoch ms (`Date.parse`).
 * Eliminates ASCII string comparison bugs like `"2026-12-13" < "Thu Nov 26"`.
 */

const CANONICAL_UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const RFC2822_LIKE_RE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i;

export function isCanonicalUtcIsoTimestamp(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  return CANONICAL_UTC_ISO_RE.test(s) && Number.isFinite(Date.parse(s));
}

export function isRfc2822Timestamp(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (!s || CANONICAL_UTC_ISO_RE.test(s)) return false;
  return RFC2822_LIKE_RE.test(s) && Number.isFinite(Date.parse(s));
}

/**
 * Parses any valid ISO-8601, RFC2822, or finite epoch ms into canonical UTC ISO-8601
 * (`YYYY-MM-DDTHH:mm:ss.sssZ`). Returns `null` if empty or unparseable.
 */
export function normalizeIsoTimestamp(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? new Date(raw).toISOString() : null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

/**
 * Normalizes a timestamp to canonical UTC ISO-8601, returning `fallback` (default `''`) if invalid.
 */
export function normalizeIsoTimestampOrEmpty(raw: unknown, fallback = ''): string {
  return normalizeIsoTimestamp(raw) ?? fallback;
}

/**
 * Compares two timestamps strictly by epoch ms (`Date.parse`).
 * Returns `> 0` if `a > b`, `< 0` if `a < b`, `0` if equal or both unparseable.
 */
export function compareTimestampsMs(a: unknown, b: unknown): number {
  const aMs = typeof a === 'number' ? a : Date.parse(String(a ?? '').trim());
  const bMs = typeof b === 'number' ? b : Date.parse(String(b ?? '').trim());
  const aOk = Number.isFinite(aMs) && aMs > 0;
  const bOk = Number.isFinite(bMs) && bMs > 0;
  if (!aOk && !bOk) return 0;
  if (aOk && !bOk) return 1;
  if (!aOk && bOk) return -1;
  return aMs - bMs;
}

/**
 * Returns true iff `candidate` is a valid timestamp strictly newer than `existing`
 * (or `existing` is empty/unparseable). Never uses ASCII string ordering.
 */
export function isNewerTimestamp(candidate: unknown, existing: unknown): boolean {
  const cMs = typeof candidate === 'number' ? candidate : Date.parse(String(candidate ?? '').trim());
  if (!Number.isFinite(cMs) || cMs <= 0) return false;
  const eMs = typeof existing === 'number' ? existing : Date.parse(String(existing ?? '').trim());
  if (!Number.isFinite(eMs) || eMs <= 0) return true;
  return cMs > eMs;
}
