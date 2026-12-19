import type { DbLike, FetchFn } from './types.js';

export const CONTRACT_RPC_TIMEOUT_MS = 3_000;
export const RPC_CIRCUIT_FAILURE_THRESHOLD = 3;
export const RPC_CIRCUIT_BACKOFF_MS = 5 * 60_000;
export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export const SELECTOR_PAUSED = '0x5c975abb';
export const PUBLIC_MINT_SELECTORS = [
  { name: 'isPublicMintEnabled', selector: '0x0116bc2d' },
  { name: 'saleIsActive', selector: '0xeb8d2444' },
  { name: 'isPublicMintEnabled:alt', selector: '0x0e5c94c9' },
  { name: 'saleIsActive:alt', selector: '0x9e120f2d' },
] as const;
export const SELECTOR_TOTAL_SUPPLY = '0x18160ddd';

export const DEFAULT_CHAIN_RPCS: Record<string, readonly string[]> = {
  ethereum: ['https://ethereum-rpc.publicnode.com', 'https://rpc.ankr.com/eth'],
  base: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'],
  arbitrum: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'],
  optimism: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'],
  bsc: ['https://bsc-dataseed.binance.org', 'https://bsc-rpc.publicnode.com'],
  polygon: ['https://polygon-rpc.com', 'https://polygon-bor-rpc.publicnode.com'],
  abstract: ['https://api.mainnet.abs.xyz'],
  berachain: ['https://rpc.berachain.com'],
  hyperevm: ['https://rpc.hyperliquid.xyz/evm'],
  monad: ['https://rpc.monad.xyz'],
};

const CHAIN_EXPLORER_BASE: Record<string, string> = {
  ethereum: 'https://etherscan.io/address/',
  base: 'https://basescan.org/address/',
  arbitrum: 'https://arbiscan.io/address/',
  optimism: 'https://optimistic.etherscan.io/address/',
  bsc: 'https://bscscan.com/address/',
  polygon: 'https://polygonscan.com/address/',
  abstract: 'https://abscan.org/address/',
  berachain: 'https://berascan.com/address/',
  hyperevm: 'https://hyperevmscan.io/address/',
  monad: 'https://monadvision.com/address/',
};

const REVERT_ERROR_RE =
  /revert|execution reverted|invalid opcode|bad instruction|vm exception|out of gas|function selector was not recognized|cannot call/i;

export interface RpcCircuitIssue {
  chain: string;
  consecutiveTimeouts: number;
  backoffUntilIso: string;
  lastError: string;
}

export function isValidEvmAddress(addr: unknown): addr is string {
  return typeof addr === 'string' && EVM_ADDRESS_RE.test(addr.trim());
}

export function normalizeChainKey(rawChain = ''): string {
  const s = String(rawChain || '').trim().toLowerCase();
  if (!s) return 'ethereum';
  if (s.includes('base')) return 'base';
  if (s.includes('arb')) return 'arbitrum';
  if (s.includes('opt') || s === 'op') return 'optimism';
  if (s.includes('bsc') || s.includes('bnb')) return 'bsc';
  if (s.includes('poly') || s.includes('matic')) return 'polygon';
  if (s.includes('abstract') || s === 'abs') return 'abstract';
  if (s.includes('bera')) return 'berachain';
  if (s.includes('hyper') || s.includes('elysium')) return 'hyperevm';
  if (s.includes('monad')) return 'monad';
  return s;
}

export function buildExplorerAddressUrl(chain: string, address: string): string {
  const key = normalizeChainKey(chain);
  return `${CHAIN_EXPLORER_BASE[key] || CHAIN_EXPLORER_BASE.ethereum}${address}`;
}

export function decodeHexUint256(hexResult: unknown): bigint | null {
  const s = String(hexResult || '').trim();
  if (!s || s === '0x' || !/^0x[0-9a-fA-F]+$/.test(s)) return null;
  try {
    return BigInt(s);
  } catch {
    return null;
  }
}

export function decodeHexBool(hexResult: unknown): boolean | null {
  const val = decodeHexUint256(hexResult);
  return val === null ? null : val !== 0n;
}

/**
 * B1 Defense: RPC Congestion Circuit Breaker.
 * 3 consecutive timeouts on a chain -> 5-minute backoff + emits issue for `agent_issues`.
 */
export class RpcCircuitBreaker {
  private states = new Map<string, { consecutiveTimeouts: number; backoffUntilMs: number }>();
  private threshold: number;
  private backoffMs: number;
  private onIssue?: (issue: RpcCircuitIssue) => void;

  constructor(opts: { threshold?: number; backoffMs?: number; onIssue?: (issue: RpcCircuitIssue) => void } = {}) {
    this.threshold = opts.threshold ?? RPC_CIRCUIT_FAILURE_THRESHOLD;
    this.backoffMs = opts.backoffMs ?? RPC_CIRCUIT_BACKOFF_MS;
    this.onIssue = opts.onIssue;
  }

  isOpen(chain: string, nowMs = Date.now()): { open: boolean; backoffUntilIso: string | null } {
    const key = normalizeChainKey(chain);
    const st = this.states.get(key);
    if (st && st.backoffUntilMs > nowMs) {
      return { open: true, backoffUntilIso: new Date(st.backoffUntilMs).toISOString() };
    }
    return { open: false, backoffUntilIso: null };
  }

  recordSuccess(chain: string): void {
    this.states.set(normalizeChainKey(chain), { consecutiveTimeouts: 0, backoffUntilMs: 0 });
  }

  recordTimeout(chain: string, lastError: string, nowMs = Date.now(), db?: DbLike): { tripped: boolean; issue?: RpcCircuitIssue } {
    const key = normalizeChainKey(chain);
    const prev = this.states.get(key) || { consecutiveTimeouts: 0, backoffUntilMs: 0 };
    const nextCount = prev.consecutiveTimeouts + 1;
    if (nextCount >= this.threshold) {
      const backoffUntilMs = nowMs + this.backoffMs;
      this.states.set(key, { consecutiveTimeouts: nextCount, backoffUntilMs });
      const issue: RpcCircuitIssue = {
        chain: key,
        consecutiveTimeouts: nextCount,
        backoffUntilIso: new Date(backoffUntilMs).toISOString(),
        lastError,
      };
      this.onIssue?.(issue);
      if (db) {
        try {
          db.prepare(
            `INSERT INTO agent_issues (id, severity, source_role, category, project_handle, chain_slug, title, detail_json, status, created_at)
             VALUES (?, 'warn', 'patrol', 'rpc_circuit_open', '', ?, ?, ?, 'open', ?)`
          ).run(`rpc-${key}-${nowMs}`, key, `RPC congestion circuit open on ${key}`, JSON.stringify(issue), new Date(nowMs).toISOString());
        } catch {}
      }
      return { tripped: true, issue };
    }
    this.states.set(key, { consecutiveTimeouts: nextCount, backoffUntilMs: prev.backoffUntilMs });
    return { tripped: false };
  }
}

export const defaultRpcCircuitBreaker = new RpcCircuitBreaker();

export async function callReadOnlyRpc(
  rpcUrls: readonly string[],
  method: string,
  params: unknown[],
  opts: { fetchFn?: FetchFn; timeoutMs?: number } = {}
): Promise<{
  ok: boolean;
  reverted: boolean;
  transportError: boolean;
  timedOut: boolean;
  rpcUrl?: string;
  result?: string;
  error?: string;
}> {
  if (method !== 'eth_getCode' && method !== 'eth_call') {
    throw new Error(`READ_ONLY_VIOLATION: disallowed RPC method "${method}"`);
  }
  if (!rpcUrls.length) {
    return { ok: false, reverted: false, transportError: true, timedOut: false, error: 'NO_RPC_URLS' };
  }

  const fetchFn = opts.fetchFn || fetch;
  const timeoutMs = Math.max(50, opts.timeoutMs ?? CONTRACT_RPC_TIMEOUT_MS);
  let lastError = 'RPC_FAILED';
  let sawTimeout = false;

  for (const url of rpcUrls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('RPC_TIMEOUT')), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (res.status < 200 || res.status >= 300) {
        lastError = `HTTP_${res.status}`;
        continue;
      }
      const payload = (await res.json()) as { result?: unknown; error?: { code?: number; message?: string } };
      if (payload?.error) {
        const msg = String(payload.error.message || '');
        if (Number(payload.error.code) === 3 || REVERT_ERROR_RE.test(msg)) {
          return { ok: false, reverted: true, transportError: false, timedOut: false, rpcUrl: url, error: msg.slice(0, 200) };
        }
        lastError = msg.slice(0, 200) || `RPC_ERR_${payload.error.code ?? 'UNKNOWN'}`;
        continue;
      }
      return { ok: true, reverted: false, transportError: false, timedOut: false, rpcUrl: url, result: String(payload?.result ?? '0x') };
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      if (/timeout|abort/i.test(msg)) sawTimeout = true;
      lastError = msg.slice(0, 200);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, reverted: false, transportError: true, timedOut: sawTimeout, error: lastError };
}
