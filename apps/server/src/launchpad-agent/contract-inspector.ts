/**
 * On-Chain Contract & Two-Layer Proxy Inspector (`contract-inspector.ts`).
 * - Layer-1: Penetrates EIP-1967 implementation & beacon proxy slots.
 * - Layer-2: Probes `deployer()` (0xd5f39488), `implementation()` (0x5c60da1b), and `launchProtocol()` (0x94cdbe06).
 * - Extracts clean UTF-8 business clues & launchProtocol Chinese/English metadata, filtering EVM opcode noise.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  extractBusinessStringsFromBytecode,
  extractLaunchProtocolMetadata,
  inferProductAndDescription,
} from './contract-bytecode.js';
import {
  BSC_READ_RPCS,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPL_SLOT,
  type LaunchpadPlatformId,
} from './manifests.js';

export { extractBusinessStringsFromBytecode };

export const KNOWN_DEPLOYER_APPS: Record<string, string> = {
  '0x9e4a2ef550d3ba33d571d521b6dcac2d6d38f374': 'one',
};

export interface ContractInspectionResult {
  address: string;
  isContract: boolean;
  byteSize: number;
  proxyType: 'none' | 'erc1967_impl' | 'erc1967_beacon';
  implAddress: string | null;
  implByteSize: number;
  deployerAddress?: string | null;
  knownDeployerApp?: string | null;
  launchProtocolAddress?: string | null;
  functions: string[];
  asciiClues: string[];
  businessStrings: string[];
  productName: string | null;
  descriptionSentence: string | null;
  knownAppCatalogCount: number;
  matchedKnownApps: string[];
  catalogStatus: 'known_app_upgrade' | 'unlisted_new_mode' | 'catalog_unavailable' | 'inconclusive';
}

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const IMPL_SELECTOR = '0x5c60da1b'; // implementation()
const DEPLOYER_SELECTOR = '0xd5f39488'; // deployer()
const LAUNCH_PROTOCOL_SELECTOR = '0x94cdbe06'; // launchProtocol()
const LEGACY_MARKERS = [
  'presale', 'bake', 'pregate', 'arena', 'claim', 'burn', 'refund',
  'agent', 'migrator', 'vault', 'auction', 'buyLots', 'tax', 'weekly',
];

function parseWordAddress(wordHex: string | null | undefined): string | null {
  if (!wordHex) return null;
  const clean = wordHex.trim().toLowerCase();
  if (!/^0x0{24}[0-9a-f]{40}$/.test(clean)) return null;
  const addr = `0x${clean.slice(-40)}`;
  return addr === ZERO_ADDR ? null : addr;
}

async function rpcRead(
  method: string,
  params: unknown[],
  fetchFn: typeof globalThis.fetch
): Promise<string | null> {
  for (const rpc of BSC_READ_RPCS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    try {
      const r = await fetchFn(rpc, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!r.ok) continue;
      const j = (await r.json()) as { result?: string; error?: unknown };
      if (!j.error && typeof j.result === 'string') return j.result;
    } catch {
      continue;
    } finally {
      clearTimeout(t);
    }
  }
  return null;
}

async function fetchCodeHex(address: string, fetchFn: typeof globalThis.fetch): Promise<string> {
  const res = await rpcRead('eth_getCode', [address, 'latest'], fetchFn);
  if (!res || res.length <= 4) return '';
  return res.toLowerCase().replace(/^0x/, '');
}

async function callAddressProbe(address: string, selector: string, fetchFn: typeof globalThis.fetch): Promise<string | null> {
  const raw = await rpcRead('eth_call', [{ to: address, data: selector }, 'latest'], fetchFn);
  return parseWordAddress(raw);
}

export function readKnownAppSlugs(appDb: DatabaseSync, platform: LaunchpadPlatformId): string[] {
  if (platform !== 'flap') return [];
  try {
    const row = appDb
      .prepare(`SELECT summary_json FROM launchpad_snapshots WHERE snap_key = 'website:flap:apps' LIMIT 1`)
      .get() as { summary_json?: string } | undefined;
    if (!row?.summary_json) return [];
    const parsed = JSON.parse(row.summary_json) as { slugs?: unknown[] };
    if (!Array.isArray(parsed.slugs)) return [];
    return parsed.slugs.map((s) => String(s || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function matchKnownApps(
  knownSlugs: string[],
  businessStrings: string[],
  productName: string | null,
  knownDeployerApp: string | null
): string[] {
  const matched: string[] = [];
  if (knownDeployerApp) matched.push(knownDeployerApp);
  if (knownSlugs.length === 0) return matched;

  const allText = [productName || '', ...businessStrings].join(' ');
  const tokens = allText
    .split(/[^a-zA-Z0-9-]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);
  for (const slug of knownSlugs) {
    const sLower = slug.toLowerCase();
    const sCompact = sLower.replace(/-/g, '');
    const hit = tokens.some((tok) => {
      const tCompact = tok.replace(/-/g, '');
      return tok === sLower || (sCompact.length >= 4 && (tCompact === sCompact || tCompact.includes(sCompact)));
    });
    if (hit && !matched.includes(slug)) matched.push(slug);
  }
  return matched;
}

export async function inspectContractOnChain(
  appDb: DatabaseSync,
  platform: LaunchpadPlatformId,
  address: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<ContractInspectionResult> {
  const normAddr = address.trim().toLowerCase();
  const [proxyCode, implSlotRaw] = await Promise.all([
    fetchCodeHex(normAddr, fetchFn),
    rpcRead('eth_getStorageAt', [normAddr, EIP1967_IMPL_SLOT, 'latest'], fetchFn),
  ]);

  if (!proxyCode) {
    return {
      address: normAddr, isContract: false, byteSize: 0, proxyType: 'none',
      implAddress: null, implByteSize: 0, functions: [], asciiClues: [],
      businessStrings: [], productName: null, descriptionSentence: null,
      knownAppCatalogCount: 0, matchedKnownApps: [], catalogStatus: 'inconclusive',
    };
  }

  let proxyType: ContractInspectionResult['proxyType'] = 'none';
  let implAddress = parseWordAddress(implSlotRaw);
  if (implAddress && implAddress !== normAddr) {
    proxyType = 'erc1967_impl';
  } else {
    implAddress = null;
    const beaconSlotRaw = await rpcRead('eth_getStorageAt', [normAddr, EIP1967_BEACON_SLOT, 'latest'], fetchFn);
    const beaconAddr = parseWordAddress(beaconSlotRaw);
    if (beaconAddr) {
      const fromBeacon = await callAddressProbe(beaconAddr, IMPL_SELECTOR, fetchFn);
      if (fromBeacon && fromBeacon !== normAddr) {
        proxyType = 'erc1967_beacon';
        implAddress = fromBeacon;
      }
    }
  }

  // Layer-2 lightweight probes (fault-tolerant silent)
  const [deployerAddress, layer2ImplRaw, launchProtocolRaw] = await Promise.all([
    callAddressProbe(normAddr, DEPLOYER_SELECTOR, fetchFn),
    callAddressProbe(normAddr, IMPL_SELECTOR, fetchFn),
    callAddressProbe(normAddr, LAUNCH_PROTOCOL_SELECTOR, fetchFn),
  ]);
  const knownDeployerApp = deployerAddress ? KNOWN_DEPLOYER_APPS[deployerAddress] || null : null;
  const layer2ImplAddr = layer2ImplRaw && layer2ImplRaw !== normAddr && layer2ImplRaw !== implAddress ? layer2ImplRaw : null;
  const launchProtocolAddr = launchProtocolRaw && launchProtocolRaw !== normAddr ? launchProtocolRaw : null;

  const [implCodeRaw, layer2ImplCode, launchProtocolCode] = await Promise.all([
    implAddress ? fetchCodeHex(implAddress, fetchFn) : Promise.resolve(''),
    layer2ImplAddr ? fetchCodeHex(layer2ImplAddr, fetchFn) : Promise.resolve(''),
    launchProtocolAddr ? fetchCodeHex(launchProtocolAddr, fetchFn) : Promise.resolve(''),
  ]);

  let implCode = implCodeRaw;
  if (!implAddress && layer2ImplAddr) {
    implAddress = layer2ImplAddr;
    implCode = layer2ImplCode;
  }

  const analysisCode = implCode || proxyCode;
  const selectors = new Set<string>();
  for (let i = 0; i < analysisCode.length - 10 && selectors.size < 20; i += 2) {
    if (analysisCode.slice(i, i + 2) === '63') {
      const sel = `0x${analysisCode.slice(i + 2, i + 10)}`;
      if (sel !== '0x00000000' && sel !== '0xffffffff') selectors.add(sel);
    }
  }

  const functions: string[] = [];
  if (selectors.size > 0) {
    const q = [...selectors].join(',');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const ocRes = await fetchFn(
        `https://api.openchain.xyz/signature-database/v1/lookup?function=${encodeURIComponent(q)}&filter=true`,
        { signal: ctrl.signal, headers: { 'User-Agent': 'ResonInvestigator/2.0' } }
      );
      if (ocRes.ok) {
        const oc = (await ocRes.json()) as { result?: { function?: Record<string, Array<{ name?: string }>> } };
        for (const list of Object.values(oc?.result?.function || {})) {
          const name = list?.[0]?.name;
          if (name && !functions.includes(name)) functions.push(name);
        }
      }
    } catch { /* ignore signature lookup failure */ } finally {
      clearTimeout(timer);
    }
  }

  const markerHits = LEGACY_MARKERS.filter((m) =>
    analysisCode.includes(Buffer.from(m, 'ascii').toString('hex').toLowerCase())
  );
  const protoMeta = extractLaunchProtocolMetadata(launchProtocolCode || analysisCode);
  const extraStrings = layer2ImplCode && layer2ImplCode !== implCode ? extractBusinessStringsFromBytecode(layer2ImplCode) : [];
  const baseStrings = extractBusinessStringsFromBytecode(analysisCode);
  const protoClues = [protoMeta.titleZh, protoMeta.titleEn, protoMeta.summaryZh, protoMeta.summaryEn].filter((x): x is string => Boolean(x));

  const seenLower = new Set<string>();
  const businessStrings: string[] = [];
  for (const s of [...protoClues, ...extraStrings, ...baseStrings]) {
    const k = s.toLowerCase();
    if (seenLower.has(k)) continue;
    seenLower.add(k);
    businessStrings.push(s);
    if (businessStrings.length >= 16) break;
  }

  const { productName, descriptionSentence } = inferProductAndDescription(businessStrings, knownDeployerApp, protoMeta);
  const knownSlugs = readKnownAppSlugs(appDb, platform);
  const matchedKnownApps = matchKnownApps(knownSlugs, businessStrings, productName, knownDeployerApp);

  let catalogStatus: ContractInspectionResult['catalogStatus'] = 'inconclusive';
  if (matchedKnownApps.length > 0) {
    catalogStatus = 'known_app_upgrade';
  } else if (knownSlugs.length === 0) {
    catalogStatus = platform === 'flap' ? 'catalog_unavailable' : 'inconclusive';
  } else if (productName || descriptionSentence || businessStrings.length > 0) {
    catalogStatus = 'unlisted_new_mode';
  }

  return {
    address: normAddr,
    isContract: true,
    byteSize: Math.floor(proxyCode.length / 2),
    proxyType,
    implAddress,
    implByteSize: Math.floor(implCode.length / 2),
    deployerAddress,
    knownDeployerApp,
    launchProtocolAddress: launchProtocolAddr,
    functions: functions.slice(0, 14),
    asciiClues: [...new Set([...markerHits, ...businessStrings.slice(0, 6)])],
    businessStrings,
    productName,
    descriptionSentence,
    knownAppCatalogCount: knownSlugs.length,
    matchedKnownApps,
    catalogStatus,
  };
}
