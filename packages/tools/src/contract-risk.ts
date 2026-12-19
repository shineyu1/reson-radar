import {
  createEvidenceRef,
  errResult,
  okResult,
  type EvidenceRef,
  type FetchFn,
  type ToolResult,
} from './types.js';

/**
 * 4 Hard Contract Risk Metrics (Blueprint Section 2.4 & B3):
 * 1) Verified source code check (Sourcify / GoPlus is_open_source)
 * 2) Deployer 1-hop funding source trace (cross-chain serial rug linkage)
 * 3) Free GoPlus Security fatal flags (honeypot, unlimited mint, high tax, blacklist, hidden owner)
 * 4) On-chain real activity snapshot (holder count, LP holders, liquidity/activity proxy)
 */

const CHAIN_TO_EVM_ID: Record<string, string> = {
  ethereum: '1',
  optimism: '10',
  bsc: '56',
  polygon: '137',
  base: '8453',
  arbitrum: '42161',
  avalanche: '43114',
  linea: '59144',
  scroll: '534352',
  blast: '81457',
  berachain: '80094',
  hyperevm: '999',
};

const EXPLORER_API_BASE: Record<string, string> = {
  ethereum: 'https://api.etherscan.io/api',
  base: 'https://api.basescan.org/api',
  arbitrum: 'https://api.arbiscan.io/api',
  optimism: 'https://api-optimistic.etherscan.io/api',
  bsc: 'https://api.bscscan.com/api',
  polygon: 'https://api.polygonscan.com/api',
};

export interface ContractRiskReport {
  address: string;
  chain: string;
  chainId: string;
  verifiedSource: {
    verified: boolean | null;
    provider: 'sourcify' | 'goplus' | 'unknown';
  };
  deployerTrace: {
    deployerAddress: string | null;
    oneHopFunderAddress: string | null;
    fundingTxHash: string | null;
    traceStatus: 'traced' | 'deployer_only' | 'unavailable';
  };
  goplusFlags: {
    queried: boolean;
    isHoneypot: boolean | null;
    isMintable: boolean | null;
    isBlacklisted: boolean | null;
    hiddenOwner: boolean | null;
    canTakeBackOwnership: boolean | null;
    buyTaxPct: number | null;
    sellTaxPct: number | null;
    fatalFlags: string[];
  };
  activitySnapshot: {
    holderCount: number | null;
    lpHolderCount: number | null;
    totalSupplyText: string | null;
    lowRealActivityFlag: boolean;
  };
  riskLevel: 'low' | 'medium' | 'high' | 'critical' | 'unknown';
}

function parseGoPlusFlag(val: unknown): boolean | null {
  if (val === '1' || val === 1 || val === true) return true;
  if (val === '0' || val === 0 || val === false) return false;
  return null;
}

function parseTaxPct(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return n <= 1 ? Number((n * 100).toFixed(2)) : Number(n.toFixed(2));
}

export async function auditContractHardRisks(params: {
  address: string;
  chain?: string;
  fetchFn?: FetchFn;
  explorerApiKey?: string;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<ToolResult<ContractRiskReport>> {
  const addr = String(params.address || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) {
    return errResult('INVALID_CONTRACT_ADDRESS', 'Valid 0x 42-char EVM address is required');
  }

  const chain = String(params.chain || 'ethereum').trim().toLowerCase();
  const chainId = CHAIN_TO_EVM_ID[chain] || '1';
  const fetchFn = params.fetchFn || fetch;
  const timeoutMs = params.timeoutMs ?? 6_000;
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const evidenceRefs: EvidenceRef[] = [];

  // 1. Free GoPlus Security API
  let goplusToken: Record<string, unknown> | null = null;
  const goplusUrl = `https://api.gopluslabs.io/api/v1/token_security/${encodeURIComponent(chainId)}?contract_addresses=${encodeURIComponent(addr)}`;
  try {
    const res = await fetchFn(goplusUrl, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) {
      const json = (await res.json()) as { result?: Record<string, Record<string, unknown>> };
      goplusToken = json?.result?.[addr] || json?.result?.[Object.keys(json?.result || {})[0] || ''] || null;
      if (goplusToken) {
        evidenceRefs.push(
          createEvidenceRef({
            source_type: 'security_api',
            source_url: goplusUrl,
            tool_name: 'contract_risk_audit',
            fetched_at: nowIso,
            excerpt: `GoPlus token security checked for ${addr}`,
          })
        );
      }
    }
  } catch {
    // Non-fatal; continue with Sourcify / Explorer checks
  }

  // 2. Sourcify open-source verification
  let sourcifyVerified: boolean | null = null;
  const sourcifyUrl = `https://sourcify.dev/server/check-by-addresses?addresses=${encodeURIComponent(addr)}&chainIds=${encodeURIComponent(chainId)}`;
  try {
    const res = await fetchFn(sourcifyUrl, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) {
      const arr = (await res.json()) as Array<{ chainIds?: Array<{ status?: string }> }>;
      const status = arr?.[0]?.chainIds?.[0]?.status;
      if (status === 'perfect' || status === 'partial') sourcifyVerified = true;
      else if (status === 'false') sourcifyVerified = false;
      evidenceRefs.push(
        createEvidenceRef({
          source_type: 'security_api',
          source_url: sourcifyUrl,
          tool_name: 'contract_risk_audit',
          fetched_at: nowIso,
          excerpt: `Sourcify verification status: ${String(status ?? 'unknown')}`,
        })
      );
    }
  } catch {
    // Non-fatal
  }

  const goplusOpenSource = parseGoPlusFlag(goplusToken?.is_open_source);
  const verifiedSource: ContractRiskReport['verifiedSource'] =
    sourcifyVerified !== null
      ? { verified: sourcifyVerified, provider: 'sourcify' }
      : goplusOpenSource !== null
        ? { verified: goplusOpenSource, provider: 'goplus' }
        : { verified: null, provider: 'unknown' };

  // 3. Deployer 1-hop funding source trace (from GoPlus creator_address + Explorer first inbound tx)
  let deployerAddress =
    typeof goplusToken?.creator_address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(goplusToken.creator_address)
      ? goplusToken.creator_address.toLowerCase()
      : null;
  let oneHopFunderAddress: string | null = null;
  let fundingTxHash: string | null = null;

  const explorerBase = EXPLORER_API_BASE[chain];
  const apiKey = params.explorerApiKey ?? process.env.ETHERSCAN_API_KEY ?? '';
  if (explorerBase) {
    const keyQ = apiKey ? `&apikey=${encodeURIComponent(apiKey)}` : '';
    if (!deployerAddress) {
      try {
        const crUrl = `${explorerBase}?module=contract&action=getcontractcreation&contractaddresses=${addr}${keyQ}`;
        const crRes = await fetchFn(crUrl, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
        if (crRes.ok) {
          const crJson = (await crRes.json()) as { result?: Array<{ contractCreator?: string }> };
          const creator = crJson?.result?.[0]?.contractCreator;
          if (creator && /^0x[0-9a-fA-F]{40}$/.test(creator)) {
            deployerAddress = creator.toLowerCase();
            evidenceRefs.push(createEvidenceRef({ source_type: 'security_api', source_url: crUrl, tool_name: 'contract_risk_audit', fetched_at: nowIso, excerpt: `Deployer: ${deployerAddress}` }));
          }
        }
      } catch {}
    }
    if (deployerAddress) {
      try {
        const txUrl = `${explorerBase}?module=account&action=txlist&address=${deployerAddress}&startblock=0&endblock=99999999&page=1&offset=5&sort=asc${keyQ}`;
        const txRes = await fetchFn(txUrl, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
        if (txRes.ok) {
          const txJson = (await txRes.json()) as { result?: Array<{ from?: string; to?: string; hash?: string }> };
          const firstInbound = Array.isArray(txJson?.result)
            ? txJson.result.find((tx) => String(tx.to || '').toLowerCase() === deployerAddress && String(tx.from || '').toLowerCase() !== deployerAddress)
            : undefined;
          if (firstInbound?.from) {
            oneHopFunderAddress = firstInbound.from.toLowerCase();
            fundingTxHash = firstInbound.hash || null;
            evidenceRefs.push(createEvidenceRef({ source_type: 'security_api', source_url: txUrl, tool_name: 'contract_risk_audit', fetched_at: nowIso, excerpt: `1-hop funder: ${oneHopFunderAddress}` }));
          }
        }
      } catch {}
    }
  }

  if (evidenceRefs.length === 0) {
    return errResult('CONTRACT_RISK_SOURCES_UNAVAILABLE', `All risk providers failed/timed out for ${addr} on ${chain}`);
  }

  const isHoneypot = parseGoPlusFlag(goplusToken?.is_honeypot);
  const isMintable = parseGoPlusFlag(goplusToken?.is_mintable);
  const isBlacklisted = parseGoPlusFlag(goplusToken?.is_blacklisted);
  const hiddenOwner = parseGoPlusFlag(goplusToken?.hidden_owner);
  const canTakeBackOwnership = parseGoPlusFlag(goplusToken?.can_take_back_ownership);
  const buyTaxPct = parseTaxPct(goplusToken?.buy_tax);
  const sellTaxPct = parseTaxPct(goplusToken?.sell_tax);

  const fatalFlags: string[] = [];
  if (isHoneypot) fatalFlags.push('honeypot');
  if (isMintable) fatalFlags.push('unlimited_mint');
  if (isBlacklisted) fatalFlags.push('blacklist_enabled');
  if (hiddenOwner) fatalFlags.push('hidden_owner');
  if (canTakeBackOwnership) fatalFlags.push('ownership_takeback');
  if ((buyTaxPct !== null && buyTaxPct >= 10) || (sellTaxPct !== null && sellTaxPct >= 10)) fatalFlags.push('high_tax');
  if (verifiedSource.verified === false) fatalFlags.push('unverified_source');

  const holderCount = goplusToken?.holder_count != null && Number.isFinite(Number(goplusToken.holder_count)) ? Number(goplusToken.holder_count) : null;
  const lpHolderCount = goplusToken?.lp_holder_count != null && Number.isFinite(Number(goplusToken.lp_holder_count)) ? Number(goplusToken.lp_holder_count) : null;
  const lowRealActivityFlag = holderCount !== null && holderCount < 20;

  let riskLevel: ContractRiskReport['riskLevel'] = 'low';
  if (isHoneypot || fatalFlags.length >= 3) riskLevel = 'critical';
  else if (fatalFlags.length >= 1) riskLevel = 'high';
  else if (lowRealActivityFlag || verifiedSource.verified === null) riskLevel = 'medium';

  return okResult(
    {
      address: addr,
      chain,
      chainId,
      verifiedSource,
      deployerTrace: {
        deployerAddress,
        oneHopFunderAddress,
        fundingTxHash,
        traceStatus: oneHopFunderAddress ? 'traced' : deployerAddress ? 'deployer_only' : 'unavailable',
      },
      goplusFlags: {
        queried: Boolean(goplusToken),
        isHoneypot,
        isMintable,
        isBlacklisted,
        hiddenOwner,
        canTakeBackOwnership,
        buyTaxPct,
        sellTaxPct,
        fatalFlags,
      },
      activitySnapshot: {
        holderCount,
        lpHolderCount,
        totalSupplyText: goplusToken?.total_supply ? String(goplusToken.total_supply) : null,
        lowRealActivityFlag,
      },
      riskLevel,
    },
    evidenceRefs
  );
}
