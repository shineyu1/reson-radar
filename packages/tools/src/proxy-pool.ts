import type { FetchFn } from './types.js';

export interface ProxyPoolEntry {
  url: string;
  failures: number;
  cooldownUntilMs: number;
}

export class ProxyPoolManager {
  private entries: ProxyPoolEntry[];
  private cursor = 0;

  constructor(urlsInput?: string | string[]) {
    const rawList = Array.isArray(urlsInput)
      ? urlsInput
      : String(urlsInput ?? process.env.PROXY_POOL_URLS ?? '')
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter((s) => /^(?:https?|socks5h?):\/\//i.test(s));
    this.entries = rawList.map((url) => ({ url, failures: 0, cooldownUntilMs: 0 }));
  }

  size(): number {
    return this.entries.length;
  }

  nextProxy(nowMs = Date.now()): string | null {
    if (this.entries.length === 0) return null;
    for (let i = 0; i < this.entries.length; i++) {
      const idx = (this.cursor + i) % this.entries.length;
      const entry = this.entries[idx]!;
      if (entry.cooldownUntilMs <= nowMs) {
        this.cursor = (idx + 1) % this.entries.length;
        return entry.url;
      }
    }
    const fallback = [...this.entries].sort((a, b) => a.cooldownUntilMs - b.cooldownUntilMs)[0]!;
    return fallback.url;
  }

  markFailure(proxyUrl: string | null, nowMs = Date.now(), cooldownMs = 60_000): void {
    if (!proxyUrl) return;
    const found = this.entries.find((e) => e.url === proxyUrl);
    if (!found) return;
    found.failures += 1;
    found.cooldownUntilMs = nowMs + cooldownMs * Math.min(4, found.failures);
  }

  markSuccess(proxyUrl: string | null): void {
    if (!proxyUrl) return;
    const found = this.entries.find((e) => e.url === proxyUrl);
    if (!found) return;
    found.failures = 0;
    found.cooldownUntilMs = 0;
  }

  getStatus(nowMs = Date.now()) {
    return this.entries.map((e) => ({
      proxy: e.url.replace(/\/\/[^@]+@/, '//***@'),
      failures: e.failures,
      coolingDown: e.cooldownUntilMs > nowMs,
    }));
  }
}

const dispatcherCache = new Map<string, unknown>();
let undiciModPromise: Promise<{ ProxyAgent?: new (url: string) => unknown; fetch?: (...args: unknown[]) => Promise<Response> } | null> | null = null;

function loadUndiciOnce() {
  if (!undiciModPromise) {
    const modName = 'undici';
    undiciModPromise = (import(modName) as Promise<{ ProxyAgent?: new (url: string) => unknown; fetch?: (...args: unknown[]) => Promise<Response> }>).catch(() => null);
  }
  return undiciModPromise;
}

export function createDefaultProxyFetchFactory(): (proxyUrl: string) => FetchFn {
  return (proxyUrl: string) => (async (input: Parameters<FetchFn>[0], init?: Parameters<FetchFn>[1]): Promise<Response> => {
    const u = await loadUndiciOnce();
    if (!u?.ProxyAgent || !u?.fetch) return fetch(input, init);
    let agent = dispatcherCache.get(proxyUrl);
    if (!agent) {
      agent = new u.ProxyAgent(proxyUrl);
      dispatcherCache.set(proxyUrl, agent);
    }
    return u.fetch(input, { ...(init || {}), dispatcher: agent });
  }) as FetchFn;
}
