export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const ADMIN_TOKEN_KEY = 'ar_admin_token';

export function getStoredAdminToken(): string {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredAdminToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

const DEFAULT_TIMEOUT_MS = 12_000;

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { adminToken?: string; timeoutMs?: number } = {}
): Promise<T> {
  const { adminToken, timeoutMs = DEFAULT_TIMEOUT_MS, signal: externalSignal, ...fetchInit } = options;
  const headers = new Headers(fetchInit.headers || {});
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  if (fetchInit.body && !(fetchInit.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = adminToken ?? (path.startsWith('/api/v1/admin') ? getStoredAdminToken() : '');
  if (token) {
    headers.set('X-Admin-Token', token);
  }

  const method = String(fetchInit.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 2 : 1;
  let res: Response | null = null;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (externalSignal?.aborted) {
      throw new DOMException('Request aborted', 'AbortError');
    }
    const ctrl = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => ctrl.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = window.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs);
    try {
      res = await fetch(path, {
        credentials: 'include',
        ...fetchInit,
        headers,
        signal: ctrl.signal,
      });
      window.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      break;
    } catch (err) {
      window.clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (externalSignal?.aborted) throw err;
      lastErr = timedOut ? new ApiError(408, 'REQUEST_TIMEOUT', '请求超时，请点击重试') : err;
      if (attempt < maxAttempts) {
        await new Promise((r) => window.setTimeout(r, 250));
        continue;
      }
      throw lastErr;
    }
  }
  if (!res) throw (lastErr instanceof Error ? lastErr : new Error('Request failed'));

  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  if (!res.ok || (parsed && parsed.ok === false)) {
    const errObj =
      parsed && typeof parsed.error === 'object' && parsed.error !== null
        ? (parsed.error as Record<string, unknown>)
        : null;
    const code = String(errObj?.code || parsed?.error || parsed?.code || `HTTP_${res.status}`);
    const message = String(
      errObj?.message || parsed?.message || parsed?.detail || res.statusText || 'Request failed'
    );
    throw new ApiError(res.status, code, message, errObj || parsed || undefined);
  }

  if (parsed && parsed.ok === true && 'data' in parsed) {
    return parsed.data as T;
  }

  return (parsed ?? {}) as T;
}
