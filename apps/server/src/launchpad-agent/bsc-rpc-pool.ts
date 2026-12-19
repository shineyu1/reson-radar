/**
 * Resilient Multi-Node BSC JSON-RPC Pool with Hard Timeout & Cooldown Failover (`bsc-rpc-pool.ts`).
 * Wraps BOTH fetch and response body reading inside a hard AbortController + race timeout so stalled sockets never hang.
 */

export class BscRpcPool {
  private cursors = new Map<string, number>();
  private cooldownUntil = new Map<string, number>();

  constructor(
    private fetchFn: typeof globalThis.fetch = globalThis.fetch,
    private timeoutMs = 8000,
    private cooldownMs = 30_000
  ) {}

  async call<T>(poolKey: string, urls: string[], method: string, params: unknown[]): Promise<T | null> {
    if (urls.length === 0) return null;
    const now = Date.now();
    const startIdx = (this.cursors.get(poolKey) ?? 0) % urls.length;
    const ordered: Array<{ url: string; idx: number }> = [];

    for (let i = 0; i < urls.length; i += 1) {
      const idx = (startIdx + i) % urls.length;
      const url = urls[idx]!;
      if ((this.cooldownUntil.get(url) ?? 0) <= now) ordered.push({ url, idx });
    }
    if (ordered.length === 0) {
      for (let i = 0; i < urls.length; i += 1) {
        const idx = (startIdx + i) % urls.length;
        ordered.push({ url: urls[idx]!, idx });
      }
    }

    for (const { url, idx } of ordered) {
      const ctrl = new AbortController();
      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const res = await Promise.race([
          (async () => {
            const resp = await this.fetchFn(url, {
              method: 'POST',
              signal: ctrl.signal,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            });
            if (!resp.ok) return { ok: false as const, val: null };
            const text = await resp.text();
            const parsed = JSON.parse(text) as { result?: T; error?: { message?: string } };
            if (parsed.error || parsed.result === undefined) return { ok: false as const, val: null };
            return { ok: true as const, val: parsed.result };
          })(),
          new Promise<never>((_, reject) => {
            hardTimer = setTimeout(() => {
              try { ctrl.abort(); } catch { /* ignore */ }
              reject(new Error('rpc_hard_timeout'));
            }, this.timeoutMs);
          }),
        ]);
        if (!res.ok) {
          this.cooldownUntil.set(url, Date.now() + this.cooldownMs);
          continue;
        }
        this.cursors.set(poolKey, idx);
        return res.val;
      } catch {
        this.cooldownUntil.set(url, Date.now() + this.cooldownMs);
        continue;
      } finally {
        if (hardTimer) clearTimeout(hardTimer);
      }
    }
    return null;
  }
}
