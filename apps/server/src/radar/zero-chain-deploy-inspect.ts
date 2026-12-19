/**
 * Zero Chain (LayerZero Chain ID 33002) Contract Bytecode & ABI Inspector.
 * Inspects newly deployed contracts for ERC-20 metadata, PUSH4 selectors, ASCII clues,
 * and OpenChain 4-byte function names using injectable fetchFn for unit testing.
 */

export const ZERO_CHAIN_ID = 33002;
export const ZERO_CHAIN_DEFAULT_RPC = 'https://public.evm.zero.layerzero.network';
export const ZERO_KNOWN_INFRA_CONTRACTS = new Set<string>([
  '0x779ded0c9e1022225f8e0630b35a9b54be713736', // Tether USD (USD₮0 / USDT0)
]);

export interface RpcBatchCall {
  id: number;
  method: string;
  params: unknown[];
}

export interface RpcBatchItem<T = unknown> {
  id: number;
  result?: T;
  error?: { code?: number; message?: string };
}

export interface ZeroContractProfile {
  contractAddress: string;
  byteSize: number;
  tokenName: string;
  tokenSymbol: string;
  tokenDecimals: number | null;
  totalSupplyRaw: string;
  functions: string[];
  asciiClues: string[];
  categoryZh: string;
}

const ASCII_MARKERS = [
  'erc20', 'swap', 'pair', 'factory', 'router', 'pool', 'vault',
  'launchpad', 'presale', 'mint', 'stake', 'bridge', 'oft',
  'proxy', 'dex', 'meme', 'zrc',
];

export async function zeroRpcBatch<T = unknown>(
  rpcUrl: string,
  calls: RpcBatchCall[],
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  timeoutMs = 8000,
): Promise<Array<RpcBatchItem<T>>> {
  if (calls.length === 0) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(rpcUrl, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(calls.map((c) => ({ jsonrpc: '2.0', id: c.id, method: c.method, params: c.params }))),
    });
    if (!res.ok) return [];
    const parsed = (await res.json()) as unknown;
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr as Array<RpcBatchItem<T>>;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function cleanPrintableAscii(buf: Buffer): string {
  return buf.toString('utf8').replace(/\0/g, '').replace(/[\x00-\x1F\x7F]/g, '').trim();
}

export function decodeAbiString(hex: string | undefined | null): string {
  const clean = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!clean || clean.length < 64 || !/^[0-9a-f]+$/.test(clean)) return '';
  try {
    if (clean.length >= 128) {
      const offsetBytes = Number(BigInt(`0x${clean.slice(0, 64)}`));
      if (offsetBytes === 32 && clean.length >= 192) {
        const lenBytes = Number(BigInt(`0x${clean.slice(64, 128)}`));
        if (lenBytes > 0 && lenBytes <= 256 && 128 + lenBytes * 2 <= clean.length) {
          return cleanPrintableAscii(Buffer.from(clean.slice(128, 128 + lenBytes * 2), 'hex'));
        }
        return '';
      }
    }
    if (clean.length === 64) {
      return cleanPrintableAscii(Buffer.from(clean, 'hex'));
    }
  } catch {
    return '';
  }
  return '';
}

export function decodeAbiUint(hex: string | undefined | null): string {
  const clean = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!clean || clean.length < 64 || !/^[0-9a-f]{64}/.test(clean)) return '';
  try {
    return BigInt(`0x${clean.slice(0, 64)}`).toString();
  } catch {
    return '';
  }
}

export function extractPush4Selectors(bytecodeHex: string, maxCount = 16): string[] {
  const code = String(bytecodeHex || '').toLowerCase().replace(/^0x/, '');
  const selectors = new Set<string>();
  for (let i = 0; i + 10 <= code.length && selectors.size < maxCount; i += 2) {
    if (code.slice(i, i + 2) === '63') {
      const sel = `0x${code.slice(i + 2, i + 10)}`;
      if (sel !== '0x00000000' && sel !== '0xffffffff') selectors.add(sel);
    }
  }
  return [...selectors];
}

export function extractBytecodeAsciiClues(bytecodeHex: string): string[] {
  const code = String(bytecodeHex || '').toLowerCase().replace(/^0x/, '');
  if (!code) return [];
  return ASCII_MARKERS.filter((m) => code.includes(Buffer.from(m, 'ascii').toString('hex').toLowerCase()));
}

function classifyZeroContract(profile: {
  tokenName: string;
  tokenSymbol: string;
  functions: string[];
  asciiClues: string[];
}): string {
  if (profile.tokenName || profile.tokenSymbol) return '🪙 ERC-20 代币合约';
  const combined = `${profile.functions.join(' ')} ${profile.asciiClues.join(' ')}`.toLowerCase();
  if (/factory|router|swap|pair|pool|launch|presale|curve|dex/.test(combined)) {
    return '🚀 疑似发射台 / DEX 核心合约';
  }
  if (/oft|endpoint|bridge|vault|proxy|upgrade|stake/.test(combined)) {
    return '🌉 跨链 / 金库 / 协议基建合约';
  }
  return '📦 认证合作方新智能合约';
}

export async function inspectZeroDeployedContract(opts: {
  rpcUrl?: string;
  contractAddress: string;
  fetchFn?: typeof globalThis.fetch;
  skipOpenChain?: boolean;
}): Promise<ZeroContractProfile> {
  const rpcUrl = opts.rpcUrl || ZERO_CHAIN_DEFAULT_RPC;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const addr = opts.contractAddress.toLowerCase();

  const resList = await zeroRpcBatch<string>(
    rpcUrl,
    [
      { id: 1, method: 'eth_getCode', params: [addr, 'latest'] },
      { id: 2, method: 'eth_call', params: [{ to: addr, data: '0x06fdde03' }, 'latest'] }, // name()
      { id: 3, method: 'eth_call', params: [{ to: addr, data: '0x95d89b41' }, 'latest'] }, // symbol()
      { id: 4, method: 'eth_call', params: [{ to: addr, data: '0x313ce567' }, 'latest'] }, // decimals()
      { id: 5, method: 'eth_call', params: [{ to: addr, data: '0x18160ddd' }, 'latest'] }, // totalSupply()
    ],
    fetchFn,
    8000,
  );

  const byId = new Map(resList.map((r) => [r.id, r]));
  const code = String(byId.get(1)?.result || '').toLowerCase().replace(/^0x/, '');
  const byteSize = code && code !== '0' ? Math.floor(code.length / 2) : 0;
  const tokenName = decodeAbiString(byId.get(2)?.result);
  const tokenSymbol = decodeAbiString(byId.get(3)?.result);
  const decStr = decodeAbiUint(byId.get(4)?.result);
  const tokenDecimals = decStr !== '' && Number(decStr) <= 36 ? Number(decStr) : null;
  const totalSupplyRaw = decodeAbiUint(byId.get(5)?.result);

  const asciiClues = extractBytecodeAsciiClues(code);
  const selectors = extractPush4Selectors(code, 12);
  const functions: string[] = [];

  if (!opts.skipOpenChain && selectors.length > 0) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const ocUrl = `https://api.openchain.xyz/signature-database/v1/lookup?function=${encodeURIComponent(selectors.join(','))}&filter=true`;
      const r = await fetchFn(ocUrl, { signal: ctrl.signal, headers: { 'User-Agent': 'ResonZeroMonitor/1.0' } });
      if (r.ok) {
        const j = (await r.json()) as { result?: { function?: Record<string, Array<{ name?: string }>> } };
        for (const list of Object.values(j?.result?.function || {})) {
          const fnName = list?.[0]?.name;
          if (fnName && !functions.includes(fnName)) functions.push(fnName);
        }
      }
    } catch {
      // non-fatal external signature lookup failure
    } finally {
      clearTimeout(timer);
    }
  }

  const categoryZh = classifyZeroContract({ tokenName, tokenSymbol, functions, asciiClues });
  return {
    contractAddress: addr,
    byteSize,
    tokenName,
    tokenSymbol,
    tokenDecimals,
    totalSupplyRaw,
    functions: functions.slice(0, 12),
    asciiClues,
    categoryZh,
  };
}
