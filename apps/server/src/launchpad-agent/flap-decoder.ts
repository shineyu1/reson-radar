/**
 * Flap PoolLaunchPortal ABI Event Decoder & Dragon-1..3 Token CA Extractor (`flap-decoder.ts`).
 * - Decodes `setLauncherFactoryMultiplier` (0x371bbc46) including `enabled` bool (word[2]).
 * - Decodes `NewLauncher` (0xea7f50fa) including `launcher`, `factory`, `creator`, and UTF-8 JSON metadata.
 * - Extracts `...7777` / `...8888` vanity token CAs from block/receipt logs without touching private keys.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { FastLaneSignalEvent } from './fast-lane.js';
import type { PikaWebhookPayload } from './pika-webhook.js';

export const FLAP_DLP_ADDRESS = '0x000042108465206185a077edc3f3fd2b49060000';
export const FLAP_DLP_APPROVE_TOPIC0 = '0x371bbc4618382c3efbc6b1c8bc8f358ea7516bb78de30fe73d039bfd28801ef3';
export const FLAP_DLP_LAUNCH_TOPIC0 = '0xea7f50fa3b1e6ae1ab196f7eac047851a7e3ae23feb2ec0c8098f4ca1181ca03';

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

export interface RpcLogLike {
  address?: string;
  topics?: string[];
  data?: string;
  blockNumber?: string;
  transactionHash?: string;
  logIndex?: string;
}

export interface FlapLaunchMeta {
  launcherAddress?: string;
  factoryAddress?: string;
  creatorAddress?: string;
  tokenAddress?: string;
  tokenName?: string;
  tokenSymbol?: string;
  targetRaiseWei?: string;
  targetRaiseBnb?: string;
  titleZh?: string;
  summaryZh?: string;
}

export interface DecodedFactoryMultiplier {
  factory: string | null;
  multiplier: string | null;
  enabled: boolean;
}

export interface DecodedNewLauncher {
  launcher: string | null;
  factory: string | null;
  creator: string | null;
  name: string | null;
  symbol: string | null;
  targetRaiseWei: string | null;
  targetRaiseBnb: string | null;
  titleZh: string | null;
  summaryZh: string | null;
  isBlankTest: boolean;
}

export function wordToAddress(wordHex: string): string | null {
  const clean = wordHex.toLowerCase().replace(/^0x/, '');
  if (clean.length !== 64 || !/^0{24}[0-9a-f]{40}$/.test(clean)) return null;
  const addr = `0x${clean.slice(24)}`;
  return addr === ZERO_ADDR ? null : addr;
}

export function extractAddressFromLog(log: RpcLogLike): string | null {
  for (const t of (log.topics || []).slice(1)) {
    const addr = wordToAddress(String(t || ''));
    if (addr) return addr;
  }
  const data = String(log.data || '').replace(/^0x/, '');
  for (let i = 0; i + 64 <= data.length; i += 64) {
    const addr = wordToAddress(data.slice(i, i + 64));
    if (addr) return addr;
  }
  return null;
}

export function formatWeiToBnb(weiRaw: string | number | null | undefined): string | null {
  const s = String(weiRaw ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  try {
    const wei = BigInt(s);
    const whole = wei / 1_000_000_000_000_000_000n;
    const rem = wei % 1_000_000_000_000_000_000n;
    if (rem === 0n) return `${whole.toString()} BNB`;
    const frac = rem.toString().padStart(18, '0').slice(0, 4).replace(/0+$/, '');
    return frac ? `${whole.toString()}.${frac} BNB` : `${whole.toString()} BNB`;
  } catch {
    return null;
  }
}

/**
 * Decodes PoolLaunchPortal `setLauncherFactoryMultiplier(address factory, uint256 multiplier, bool enabled)`.
 * Word[0]=factory, Word[1]=multiplier, Word[2]=enabled. Minimal legacy mocks (<3 words) default to enabled=true.
 */
export function decodeFlapFactoryMultiplierEvent(log: RpcLogLike): DecodedFactoryMultiplier {
  const data = String(log.data || '').replace(/^0x/i, '');
  if (data.length >= 192) {
    const factory = wordToAddress(data.slice(0, 64)) || extractAddressFromLog(log);
    let multiplier: string | null = null;
    let enabled = false;
    try {
      multiplier = BigInt(`0x${data.slice(64, 128)}`).toString();
      enabled = BigInt(`0x${data.slice(128, 192)}`) !== 0n;
    } catch {
      enabled = false;
    }
    return { factory, multiplier, enabled };
  }
  return { factory: extractAddressFromLog(log), multiplier: null, enabled: true };
}

/**
 * Decodes PoolLaunchPortal `NewLauncher(address launcher, address factory, address creator, string metadataJson)`.
 */
export function decodeFlapNewLauncherEvent(log: RpcLogLike): DecodedNewLauncher {
  const data = String(log.data || '').replace(/^0x/i, '');
  const launcher = data.length >= 64 ? wordToAddress(data.slice(0, 64)) : null;
  const factory = data.length >= 128 ? wordToAddress(data.slice(64, 128)) : null;
  const creator = data.length >= 192 ? wordToAddress(data.slice(128, 192)) : null;

  let jsonText = '';
  if (data.length >= 320) {
    try {
      const offsetBytes = Number(BigInt(`0x${data.slice(192, 256)}`));
      const lenHexStart = offsetBytes * 2;
      if (lenHexStart >= 0 && lenHexStart + 64 <= data.length) {
        const byteLen = Number(BigInt(`0x${data.slice(lenHexStart, lenHexStart + 64)}`));
        const strHexStart = lenHexStart + 64;
        if (byteLen > 0 && byteLen <= 16_384 && strHexStart + byteLen * 2 <= data.length) {
          jsonText = Buffer.from(data.slice(strHexStart, strHexStart + byteLen * 2), 'hex').toString('utf8');
        }
      }
    } catch {
      jsonText = '';
    }
  }
  if (!jsonText && data.length > 0) {
    const utf8 = Buffer.from(data, 'hex').toString('utf8');
    const m = utf8.match(/\{[\s\S]*\}/);
    if (m) jsonText = m[0];
  }

  let parsed: Record<string, unknown> | null = null;
  if (jsonText) {
    try {
      parsed = JSON.parse(jsonText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  const pickStr = (k: string): string | null => {
    const v = parsed?.[k];
    if (v === undefined || v === null) return null;
    const s = String(v).trim();
    return s || null;
  };
  const name = pickStr('name');
  const symbol = pickStr('symbol');
  const targetRaiseWei = pickStr('targetRaise');
  const targetRaiseBnb = formatWeiToBnb(targetRaiseWei);
  const titleZh = pickStr('titleZh') || pickStr('titleEn');
  const summaryZh = pickStr('summaryZh') || pickStr('summaryEn');
  return {
    launcher,
    factory,
    creator,
    name,
    symbol,
    targetRaiseWei,
    targetRaiseBnb,
    titleZh,
    summaryZh,
    isBlankTest: !name && !symbol && !titleZh && !targetRaiseBnb,
  };
}

/** Extracts `...7777` or `...8888` vanity token CA from transaction/block logs, excluding factory/creator/portal. */
export function extractVanityTokenFromLogs(logs: RpcLogLike[], excludeAddrs: Array<string | null | undefined> = []): string | null {
  const excluded = new Set(excludeAddrs.map((a) => String(a || '').toLowerCase()).filter(Boolean));
  const candidates: string[] = [];
  for (const log of logs) {
    const logAddr = String(log.address || '').toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(logAddr) && logAddr !== ZERO_ADDR && !excluded.has(logAddr)) {
      candidates.push(logAddr);
    }
    for (const t of (log.topics || []).slice(1)) {
      const a = wordToAddress(String(t || ''));
      if (a && !excluded.has(a)) candidates.push(a);
    }
    const data = String(log.data || '').replace(/^0x/, '');
    for (let i = 0; i + 64 <= data.length; i += 64) {
      const a = wordToAddress(data.slice(i, i + 64));
      if (a && !excluded.has(a)) candidates.push(a);
    }
  }
  const vanity = candidates.find((a) => a.endsWith('7777') || a.endsWith('8888'));
  return vanity || null;
}

const KNOWN_FLAP_FACTORY_SLUGS: Array<{ prefix: string; slug: string }> = [
  { prefix: '0xafd73309', slug: 'one' },
  { prefix: '0x3c1fe887', slug: 'one' },
  { prefix: '0x05d6615b', slug: 'tapex' },
  { prefix: '0xfba753f8', slug: 'corla' },
];
const BUILTIN_FLAP_APP_SLUGS = ['one', 'tapex', 'corla'];
const SLUG_STOP_WORDS = new Set(['flap', 'pool', 'launch', 'portal', 'dlp', 'auto', 'contract', 'new', 'presale', 'bnb', 'apps']);

/** Reads known Flap miniapp slugs cached in `website:flap:apps` snapshot. */
export function readKnownFlapAppSlugs(appDb?: DatabaseSync): string[] {
  if (!appDb) return [];
  try {
    const row = appDb
      .prepare(`SELECT summary_json FROM launchpad_snapshots WHERE snap_key = 'website:flap:apps' LIMIT 1`)
      .get() as { summary_json?: string } | undefined;
    if (!row?.summary_json) return [];
    const parsed = JSON.parse(row.summary_json) as { slugs?: unknown };
    return Array.isArray(parsed.slugs)
      ? parsed.slugs.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

/** Derives direct `https://flap.sh/apps/<slug>` action URL & Chinese CTA label for a Flap factory hit. */
export function resolveFlapMiniAppAction(
  appDb: DatabaseSync | undefined,
  opts: {
    factoryAddress?: string | null;
    labelZh?: string | null;
    caseKey?: string | null;
    titleZh?: string | null;
    armedActionUrl?: string | null;
  }
): { actionUrl: string; actionLabel: string; slug?: string; listedOnSite: boolean } {
  const hit = (slug: string) => ({
    actionUrl: `https://flap.sh/apps/${slug}`,
    actionLabel: `打开 ${slug.toUpperCase()} 小程序页面`,
    slug,
    listedOnSite: true,
  });

  const urlMatch = String(opts.armedActionUrl || '').match(/^https?:\/\/flap\.sh\/apps\/([a-z0-9_-]+)/i);
  if (urlMatch?.[1]) return hit(urlMatch[1].toLowerCase());

  const fLower = String(opts.factoryAddress || '').toLowerCase();
  const byFactory = KNOWN_FLAP_FACTORY_SLUGS.find((x) => fLower.startsWith(x.prefix));
  if (byFactory) return hit(byFactory.slug);

  const snapshotSlugs = readKnownFlapAppSlugs(appDb);
  const knownMap = new Map<string, string>();
  for (const s of [...BUILTIN_FLAP_APP_SLUGS, ...snapshotSlugs]) {
    knownMap.set(s, s);
    knownMap.set(s.replace(/-/g, ''), s);
  }

  for (const rawText of [opts.caseKey, opts.labelZh, opts.titleZh]) {
    const text = String(rawText || '');
    if (!text) continue;
    const expanded = `${text} ${text.replace(/([a-z0-9])([A-Z])/g, '$1-$2')}`;
    const tokens = expanded.toLowerCase().match(/[a-z][a-z0-9-]{1,32}/g) || [];
    for (const tok of tokens) {
      if (SLUG_STOP_WORDS.has(tok)) continue;
      const matched = knownMap.get(tok) || knownMap.get(tok.replace(/-/g, ''));
      if (matched) return hit(matched);
    }
  }

  return { actionUrl: 'https://flap.sh/apps', actionLabel: '查看 Flap 应用目录（暂未上架）', listedOnSite: false };
}

export function buildPikaPayloadFromFastHit(ev: FastLaneSignalEvent, caseKey: string): PikaWebhookPayload {
  const m = ev.launch_meta;
  const tokenDesc = m?.tokenName || m?.tokenSymbol ? `${m.tokenName || ''} (${m.tokenSymbol || ''})`.trim() : ev.label_zh;
  const summaryParts = [
    `币名: ${tokenDesc}`,
    m?.tokenAddress ? `CA: ${m.tokenAddress}` : m?.launcherAddress ? `发射器: ${m.launcherAddress}` : '',
    m?.titleZh ? `玩法: ${m.titleZh}` : '',
    m?.targetRaiseBnb ? `募资目标: ${m.targetRaiseBnb}` : '',
    m?.factoryAddress ? `新工厂: ${m.factoryAddress}` : '',
  ].filter(Boolean);
  return {
    case_key: caseKey,
    platform: ev.platform,
    source: 'fast_lane',
    event_type: 'armed_launch_hit',
    title: `龙一精准命中 · ${tokenDesc}`,
    summary: summaryParts.join(' | '),
    contract_address: m?.tokenAddress || ev.contract_address,
    auto_armed_address: m?.factoryAddress || ev.contract_address,
    product_name: m?.titleZh || undefined,
    tx_hash: ev.tx_hash,
    block_number: ev.block_number,
    source_url: m?.tokenAddress ? `https://bscscan.com/address/${m.tokenAddress}` : ev.action_url,
    detected_at: ev.detected_at,
  };
}
