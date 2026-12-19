import {
  createEvidenceRef,
  errResult,
  normHandle,
  okResult,
  type DbLike,
  type FetchFn,
  type ToolResult,
} from './types.js';
import {
  DEFAULT_CHAIN_RPCS,
  PUBLIC_MINT_SELECTORS,
  SELECTOR_PAUSED,
  SELECTOR_TOTAL_SUPPLY,
  buildExplorerAddressUrl,
  callReadOnlyRpc,
  decodeHexBool,
  decodeHexUint256,
  defaultRpcCircuitBreaker,
  isValidEvmAddress,
  normalizeChainKey,
  type RpcCircuitBreaker,
} from './contract-rpc.js';

export * from './contract-rpc.js';
export * from './contract-risk.js';

/**
 * B2 Defense: Pre-TGE look-alike fake token guard.
 * An unconfirmed look-alike ticker CA NEVER triggers a "launched / TGE live" alert.
 */
export function verifyTokenCaConfirmation(params: {
  contractAddress: string;
  ticker?: string;
  officialTweetCas?: string[];
  lockedWebsiteCas?: string[];
  officialAnchorAddresses?: string[];
}) {
  const target = String(params.contractAddress || '').trim().toLowerCase();
  if ((params.officialTweetCas || []).some((c) => String(c || '').trim().toLowerCase() === target)) {
    return { confirmed: true, blockLaunchedAlert: false, confirmedBy: 'official_tweet' as const, verdict: 'confirmed_official_ca' as const, warning_zh: '', warning_en: '' };
  }
  if ((params.lockedWebsiteCas || []).some((c) => String(c || '').trim().toLowerCase() === target)) {
    return { confirmed: true, blockLaunchedAlert: false, confirmedBy: 'locked_website' as const, verdict: 'confirmed_official_ca' as const, warning_zh: '', warning_en: '' };
  }
  if ((params.officialAnchorAddresses || []).some((c) => String(c || '').trim().toLowerCase() === target)) {
    return { confirmed: true, blockLaunchedAlert: false, confirmedBy: 'official_anchor' as const, verdict: 'confirmed_official_ca' as const, warning_zh: '', warning_en: '' };
  }
  const tickerLabel = params.ticker ? ` (${params.ticker})` : '';
  return {
    confirmed: false,
    blockLaunchedAlert: true,
    confirmedBy: 'none' as const,
    verdict: 'suspected_fake_pretge_token' as const,
    warning_zh: `盘前同名假币拦截：合约 ${target}${tickerLabel} 未获官推或已锁定官网显式确认，已阻止触发已发币推送并标为疑似假币`,
    warning_en: `Pre-TGE fake token guard: CA ${target}${tickerLabel} is NOT confirmed by official X or locked website; launched alert blocked.`,
  };
}

export interface ContractPrevState {
  contract_address?: string | null;
  code_deployed?: number;
  paused_state?: number | null;
  public_mint_state?: number | null;
  total_supply_gt0?: number;
  supports_paused?: number;
  supports_public_mint?: number;
  supports_total_supply?: number;
}

export interface ContractFlipEvent {
  dimension: 'contract';
  event_type: 'contract_deployed' | 'contract_unpaused' | 'contract_public_mint_open' | 'contract_first_mint';
  summary_zh: string;
  summary_en: string;
  evidence_url: string;
  detected_at: string;
}

export interface ContractWatchData {
  projectHandle: string;
  contractAddress: string;
  chain: string;
  codeDeployed: boolean;
  pausedState: number | null;
  publicMintState: number | null;
  totalSupplyGt0: boolean;
  nextState: Required<ContractPrevState>;
  degradedMethods: string[];
  events: ContractFlipEvent[];
}

export async function checkProjectContract(params: {
  handle: string;
  contractAddress: string;
  chain?: string;
  rpcUrls?: string[];
  prevState?: ContractPrevState | null;
  circuitBreaker?: RpcCircuitBreaker;
  db?: DbLike;
  fetchFn?: FetchFn;
  nowMs?: number;
  timeoutMs?: number;
}): Promise<ToolResult<ContractWatchData>> {
  const handle = normHandle(params.handle);
  if (!handle || !isValidEvmAddress(params.contractAddress)) {
    return errResult('INVALID_CONTRACT_TARGET', 'Valid project handle and 0x 42-char EVM address required');
  }

  const address = params.contractAddress.trim().toLowerCase();
  const chain = normalizeChainKey(params.chain || 'ethereum');
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const breaker = params.circuitBreaker || defaultRpcCircuitBreaker;

  const circuitStatus = breaker.isOpen(chain, nowMs);
  if (circuitStatus.open) {
    return errResult('RPC_CIRCUIT_OPEN', `RPC circuit breaker open for ${chain} until ${circuitStatus.backoffUntilIso}`);
  }

  const urls = params.rpcUrls?.length ? params.rpcUrls : DEFAULT_CHAIN_RPCS[chain] || DEFAULT_CHAIN_RPCS.ethereum!;
  const explorerUrl = buildExplorerAddressUrl(chain, address);
  const prev = params.prevState;
  const sameRow = Boolean(prev?.contract_address && prev.contract_address.toLowerCase() === address);

  let codeDeployed = sameRow ? Number(prev!.code_deployed || 0) : 0;
  let pausedState: number | null = sameRow ? (prev!.paused_state ?? null) : null;
  let publicMintState: number | null = sameRow ? (prev!.public_mint_state ?? null) : null;
  let totalSupplyGt0 = sameRow ? Number(prev!.total_supply_gt0 || 0) : 0;
  let supportsPaused = sameRow ? Number(prev!.supports_paused ?? 1) : 1;
  let supportsPublicMint = sameRow ? Number(prev!.supports_public_mint ?? 1) : 1;
  let supportsTotalSupply = sameRow ? Number(prev!.supports_total_supply ?? 1) : 1;

  const codeRes = await callReadOnlyRpc(urls, 'eth_getCode', [address, 'latest'], {
    fetchFn: params.fetchFn,
    timeoutMs: params.timeoutMs,
  });
  if (!codeRes.ok) {
    if (codeRes.timedOut || codeRes.transportError) {
      const trip = breaker.recordTimeout(chain, codeRes.error || 'rpc_error', nowMs, params.db);
      if (trip.tripped) return errResult('RPC_CIRCUIT_TRIPPED', `RPC circuit breaker tripped on ${chain} after consecutive timeouts`);
    }
    return errResult('RPC_UNAVAILABLE', codeRes.error || 'RPC unavailable');
  }

  breaker.recordSuccess(chain);
  const events: ContractFlipEvent[] = [];
  const degradedMethods: string[] = [];
  const isNowDeployed = String(codeRes.result || '0x').trim().length > 10;

  if (sameRow && codeDeployed === 0 && isNowDeployed) {
    events.push({ dimension: 'contract', event_type: 'contract_deployed', summary_zh: '合约正式部署上链', summary_en: 'Smart contract bytecode deployed on-chain', evidence_url: explorerUrl, detected_at: nowIso });
  }
  codeDeployed = isNowDeployed ? 1 : 0;

  if (isNowDeployed) {
    if (supportsPaused !== 0) {
      const pRes = await callReadOnlyRpc(urls, 'eth_call', [{ to: address, data: SELECTOR_PAUSED }, 'latest'], { fetchFn: params.fetchFn, timeoutMs: params.timeoutMs });
      if (pRes.reverted || (pRes.ok && decodeHexBool(pRes.result) === null)) {
        supportsPaused = 0;
        degradedMethods.push('paused');
      } else if (pRes.ok) {
        const curr = decodeHexBool(pRes.result) ? 1 : 0;
        if (sameRow && pausedState === 1 && curr === 0) {
          events.push({ dimension: 'contract', event_type: 'contract_unpaused', summary_zh: '合约解除暂停', summary_en: 'Contract unpaused on-chain', evidence_url: explorerUrl, detected_at: nowIso });
        }
        pausedState = curr;
      }
    }

    if (supportsPublicMint !== 0) {
      let decoded: boolean | null = null;
      let sawTransport = false;
      let sawRevert = false;
      for (const entry of PUBLIC_MINT_SELECTORS) {
        const pmRes = await callReadOnlyRpc(urls, 'eth_call', [{ to: address, data: entry.selector }, 'latest'], { fetchFn: params.fetchFn, timeoutMs: params.timeoutMs });
        if (pmRes.transportError) {
          sawTransport = true;
          break;
        }
        const b = pmRes.ok ? decodeHexBool(pmRes.result) : null;
        if (pmRes.ok && b !== null) {
          decoded = b;
          break;
        }
        if (pmRes.reverted || (pmRes.ok && b === null)) sawRevert = true;
      }
      if (decoded !== null) {
        const curr = decoded ? 1 : 0;
        if (sameRow && publicMintState === 0 && curr === 1) {
          events.push({ dimension: 'contract', event_type: 'contract_public_mint_open', summary_zh: '公开铸造已开放', summary_en: 'Public mint enabled on-chain', evidence_url: explorerUrl, detected_at: nowIso });
        }
        publicMintState = curr;
      } else if (!sawTransport && sawRevert) {
        supportsPublicMint = 0;
        degradedMethods.push('public_mint');
      }
    }

    if (supportsTotalSupply !== 0) {
      const tsRes = await callReadOnlyRpc(urls, 'eth_call', [{ to: address, data: SELECTOR_TOTAL_SUPPLY }, 'latest'], { fetchFn: params.fetchFn, timeoutMs: params.timeoutMs });
      const val = tsRes.ok ? decodeHexUint256(tsRes.result) : null;
      if (tsRes.reverted || (tsRes.ok && val === null)) {
        supportsTotalSupply = 0;
        degradedMethods.push('total_supply');
      } else if (tsRes.ok && val !== null) {
        const currGt0 = val > 0n ? 1 : 0;
        if (sameRow && totalSupplyGt0 === 0 && currGt0 === 1) {
          events.push({ dimension: 'contract', event_type: 'contract_first_mint', summary_zh: '链上首笔 Mint 出块', summary_en: 'First on-chain mint detected (totalSupply > 0)', evidence_url: explorerUrl, detected_at: nowIso });
        }
        totalSupplyGt0 = currGt0;
      }
    }
  }

  return okResult(
    {
      projectHandle: handle,
      contractAddress: address,
      chain,
      codeDeployed: Boolean(codeDeployed),
      pausedState,
      publicMintState,
      totalSupplyGt0: Boolean(totalSupplyGt0),
      nextState: {
        contract_address: address,
        code_deployed: codeDeployed,
        paused_state: pausedState,
        public_mint_state: publicMintState,
        total_supply_gt0: totalSupplyGt0,
        supports_paused: supportsPaused,
        supports_public_mint: supportsPublicMint,
        supports_total_supply: supportsTotalSupply,
      },
      degradedMethods,
      events,
    },
    [
      createEvidenceRef({
        source_type: 'contract_rpc',
        source_url: explorerUrl,
        tool_name: 'contract_watch_check',
        fetched_at: nowIso,
        excerpt: `deployed=${Boolean(codeDeployed)}, paused=${pausedState}, publicMint=${publicMintState}, supplyGt0=${Boolean(totalSupplyGt0)}`,
      }),
    ]
  );
}
