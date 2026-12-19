import { safeExternalUrl } from './format';
import type { OfficialAnchorItem } from '../types/api';

type AnyRec = Record<string, unknown>;

interface AnchorMeta {
  label_zh: string;
  label_en: string;
  kind_zh: string;
  kind_en: string;
  isXHandle?: boolean;
}

const ANCHOR_META: Record<string, AnchorMeta> = {
  officialsiteurl: { label_zh: '官方网站', label_en: 'Official Site', kind_zh: '官网', kind_en: 'SITE' },
  officialsite: { label_zh: '官方网站', label_en: 'Official Site', kind_zh: '官网', kind_en: 'SITE' },
  websiteurl: { label_zh: '官方网站', label_en: 'Official Site', kind_zh: '官网', kind_en: 'SITE' },
  website: { label_zh: '官方网站', label_en: 'Official Site', kind_zh: '官网', kind_en: 'SITE' },
  canonicalbridgeurl: { label_zh: '官方跨链桥', label_en: 'Canonical Bridge', kind_zh: '跨链桥', kind_en: 'BRIDGE' },
  officialbridge: { label_zh: '官方跨链桥', label_en: 'Canonical Bridge', kind_zh: '跨链桥', kind_en: 'BRIDGE' },
  bridgeurl: { label_zh: '官方跨链桥', label_en: 'Canonical Bridge', kind_zh: '跨链桥', kind_en: 'BRIDGE' },
  bridge: { label_zh: '官方跨链桥', label_en: 'Canonical Bridge', kind_zh: '跨链桥', kind_en: 'BRIDGE' },
  explorerurls: { label_zh: '区块浏览器', label_en: 'Explorer', kind_zh: '浏览器', kind_en: 'EXPLORER' },
  explorerurl: { label_zh: '区块浏览器', label_en: 'Explorer', kind_zh: '浏览器', kind_en: 'EXPLORER' },
  explorer: { label_zh: '区块浏览器', label_en: 'Explorer', kind_zh: '浏览器', kind_en: 'EXPLORER' },
  rpcurls: { label_zh: '官方 RPC', label_en: 'Official RPC', kind_zh: 'RPC', kind_en: 'RPC' },
  officialrpcurls: { label_zh: '官方 RPC', label_en: 'Official RPC', kind_zh: 'RPC', kind_en: 'RPC' },
  rpcurl: { label_zh: '官方 RPC', label_en: 'Official RPC', kind_zh: 'RPC', kind_en: 'RPC' },
  officialrpc: { label_zh: '官方 RPC', label_en: 'Official RPC', kind_zh: 'RPC', kind_en: 'RPC' },
  rpc: { label_zh: '官方 RPC', label_en: 'Official RPC', kind_zh: 'RPC', kind_en: 'RPC' },
  nativegassymbol: { label_zh: '原生 Gas', label_en: 'Native Gas', kind_zh: 'GAS', kind_en: 'GAS' },
  nativegas: { label_zh: '原生 Gas', label_en: 'Native Gas', kind_zh: 'GAS', kind_en: 'GAS' },
  officialxhandle: { label_zh: '官方 X', label_en: 'Official X', kind_zh: 'X', kind_en: 'X', isXHandle: true },
  xhandle: { label_zh: '官方 X', label_en: 'Official X', kind_zh: 'X', kind_en: 'X', isXHandle: true },
  testnetfauceturl: { label_zh: '测试网领水', label_en: 'Faucet', kind_zh: '领水', kind_en: 'FAUCET' },
  fauceturl: { label_zh: '测试网领水', label_en: 'Faucet', kind_zh: '领水', kind_en: 'FAUCET' },
  faucet: { label_zh: '测试网领水', label_en: 'Faucet', kind_zh: '领水', kind_en: 'FAUCET' },
  chainid: { label_zh: '链 ID', label_en: 'Chain ID', kind_zh: 'ID', kind_en: 'ID' },
  officialwrappedassets: { label_zh: '官方资产', label_en: 'Official Asset', kind_zh: '资产', kind_en: 'ASSET' },
  wrappedassets: { label_zh: '官方资产', label_en: 'Official Asset', kind_zh: '资产', kind_en: 'ASSET' },
  nativeusdc: { label_zh: '官方原生 USDC', label_en: 'Native USDC', kind_zh: '资产', kind_en: 'ASSET' },
  canonicalusdc: { label_zh: '官方跨链 USDC', label_en: 'Canonical USDC', kind_zh: '资产', kind_en: 'ASSET' },
  docsurl: { label_zh: '官方文档', label_en: 'Official Docs', kind_zh: '文档', kind_en: 'DOCS' },
};

function normKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function humanizeFallbackKey(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\burl(s)?\b/gi, '')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Anchor';
}

function buildAnchorEntry(rawKey: string, rawVal: string, idxSuffix?: number): OfficialAnchorItem {
  const meta = ANCHOR_META[normKey(rawKey)];
  const trimmed = rawVal.trim();
  const suffix = idxSuffix && idxSuffix > 1 ? ` #${idxSuffix}` : '';

  if (meta?.isXHandle) {
    const cleanHandle = trimmed
      .replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '')
      .replace(/^@+/, '')
      .split(/[/?#]/)[0];
    return {
      kind: meta.kind_en,
      kind_zh: meta.kind_zh,
      kind_en: meta.kind_en,
      label: `${meta.label_zh}${suffix}`,
      label_zh: `${meta.label_zh}${suffix}`,
      label_en: `${meta.label_en}${suffix}`,
      value: cleanHandle ? `@${cleanHandle}` : trimmed,
      href: cleanHandle ? `https://x.com/${encodeURIComponent(cleanHandle)}` : null,
    };
  }

  const labelZh = meta ? `${meta.label_zh}${suffix}` : `${humanizeFallbackKey(rawKey)}${suffix}`;
  const labelEn = meta ? `${meta.label_en}${suffix}` : `${humanizeFallbackKey(rawKey)}${suffix}`;
  return {
    kind: meta ? meta.kind_en : 'ANCHOR',
    kind_zh: meta ? meta.kind_zh : '锚定',
    kind_en: meta ? meta.kind_en : 'ANCHOR',
    label: labelZh,
    label_zh: labelZh,
    label_en: labelEn,
    value: trimmed,
    href: safeExternalUrl(trimmed),
  };
}

function buildObjectAnchorEntry(rawKey: string, obj: AnyRec, idxSuffix?: number): OfficialAnchorItem | null {
  const meta = ANCHOR_META[normKey(rawKey)];
  const sym = String(obj.symbol ?? obj.name ?? obj.label ?? '').trim();
  const addr = String(obj.address ?? obj.contract ?? obj.value ?? '').trim();
  const url = String(obj.url ?? '').trim();
  const note = String(obj.note ?? obj.description ?? '').trim();
  const value = [addr, note, !addr && !note ? url : ''].filter(Boolean).join(' · ') || sym;
  if (!value) return null;

  const suffix = idxSuffix && idxSuffix > 1 ? ` #${idxSuffix}` : '';
  const baseZh = meta?.label_zh || humanizeFallbackKey(rawKey);
  const baseEn = meta?.label_en || humanizeFallbackKey(rawKey);
  const labelZh = sym ? `${baseZh} · ${sym}` : `${baseZh}${suffix}`;
  const labelEn = sym ? `${baseEn} · ${sym}` : `${baseEn}${suffix}`;
  const kindZh = meta?.kind_zh || '资产';
  const kindEn = meta?.kind_en || 'ASSET';

  return {
    kind: kindEn,
    kind_zh: kindZh,
    kind_en: kindEn,
    label: labelZh,
    label_zh: labelZh,
    label_en: labelEn,
    value,
    href: safeExternalUrl(url || addr),
  };
}

export function normalizeAnchors(raw: unknown): OfficialAnchorItem[] {
  if (Array.isArray(raw)) {
    const out: OfficialAnchorItem[] = [];
    for (const a of raw as AnyRec[]) {
      if (!a || typeof a !== 'object') continue;
      const key = String(a.kind || a.type || a.label || a.name || '');
      const val = String(a.value ?? a.url ?? a.address ?? '').trim();
      if (!val) {
        const objEntry = buildObjectAnchorEntry(key || 'officialWrappedAssets', a);
        if (objEntry) out.push(objEntry);
        continue;
      }
      const entry = buildAnchorEntry(key, val);
      out.push({
        ...entry,
        label_zh: typeof a.label_zh === 'string' && a.label_zh ? a.label_zh : entry.label_zh,
        label_en: typeof a.label_en === 'string' && a.label_en ? a.label_en : entry.label_en,
      });
    }
    return out;
  }
  if (raw && typeof raw === 'object') {
    const out: OfficialAnchorItem[] = [];
    for (const [k, v] of Object.entries(raw as AnyRec)) {
      if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) {
        out.push(buildAnchorEntry(k, String(v)));
      } else if (Array.isArray(v)) {
        const nonEmpty = v.filter((item) => item !== null && item !== undefined && item !== '');
        nonEmpty.forEach((item, idx) => {
          const suffix = nonEmpty.length > 1 ? idx + 1 : undefined;
          if (typeof item === 'object' && item !== null) {
            const entry = buildObjectAnchorEntry(k, item as AnyRec, suffix);
            if (entry) out.push(entry);
          } else {
            const str = String(item).trim();
            if (str) out.push(buildAnchorEntry(k, str, suffix));
          }
        });
      } else if (v && typeof v === 'object') {
        const entry = buildObjectAnchorEntry(k, v as AnyRec);
        if (entry) out.push(entry);
      }
    }
    return out;
  }
  return [];
}
