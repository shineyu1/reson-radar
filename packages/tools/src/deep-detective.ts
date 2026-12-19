/**
 * Wave 20 Multi-Hop Deep Detective (`deep-detective.ts`, <340 lines).
 * Zero-key 4-dimension evidence gatherer: Docs/GitBook + DeFiLlama + Team/Siblings + Anti-PUA.
 */

import { normHandle, type FetchFn } from './types.js';
import { extractRootDomain } from './domain-veto-checks.js';
import { checkProjectDocs } from './doc-watcher.js';
import { formatUsdCompact } from './chain-tvl-fetcher.js';

export interface DetectiveEvidenceInput {
  handle: string;
  displayName?: string;
  websiteUrl?: string;
  chainSlug?: string;
  followers?: number | null;
  recentTweetTexts?: string[];
  teamMembers?: Array<{ handle: string; role_label?: string; verified?: boolean }>;
  siblingProjects?: Array<{ handle: string; grade?: string; security_alert?: boolean }>;
  endorsementsSummary?: { total?: number; institutional_count?: number };
  costTier?: string;
}

export interface DetectiveDocsHop {
  checked_urls: string[];
  found_url: string;
  platform: string;
  policy_alerts: Array<{ category: string; matchedTerms: string[]; excerpt: string }>;
  excerpt: string;
  status: 'found' | 'not_found' | 'degraded';
}

export interface DetectiveOnchainHop {
  defillama_matched: boolean;
  protocol_name: string;
  tvl_usd: number | null;
  tvl_label: string;
  change_7d_pct: number | null;
  category: string;
  audits_count: number;
  chains: string[];
  hype_vs_tvl_warning: boolean;
  status: 'verified' | 'unlisted' | 'degraded';
}

export interface DetectiveTeamHop {
  verified_count: number;
  total_members: number;
  institutional_backers: number;
  sibling_count: number;
  rug_sibling_count: number;
  summary_zh: string;
  summary_en: string;
}

export interface DetectiveAntiPuaHop {
  pua_risk_level: 'low' | 'medium' | 'high';
  red_flags_zh: string[];
  red_flags_en: string[];
  green_flags_zh: string[];
  green_flags_en: string[];
}

export interface DetectiveEvidenceBundle {
  handle: string;
  collected_at: string;
  docs: DetectiveDocsHop;
  onchain: DetectiveOnchainHop;
  team: DetectiveTeamHop;
  anti_pua: DetectiveAntiPuaHop;
  sources: Array<{ label: string; url: string }>;
}

export interface CollectDetectiveOptions {
  fetchFn?: FetchFn;
  nowFn?: () => number;
  timeoutMs?: number;
}

interface LlamaProtocolRaw {
  name?: unknown; slug?: unknown; twitter?: unknown; url?: unknown;
  tvl?: unknown; change_7d?: unknown; category?: unknown;
  audits?: unknown; audit_links?: unknown; chains?: unknown;
}

const LLAMA_PROTOCOLS_URL = 'https://api.llama.fi/protocols';
const LLAMA_TTL_MS = 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 6_000;
const DOC_URL_IN_TEXT_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const DOC_HINT_RE = /(?:^https?:\/\/docs\.|gitbook\.(?:io|com)|notion\.(?:site|so)|medium\.com|mirror\.xyz|\/(?:docs|faq|whitepaper)(?:[/?#]|$))/i;
const POINTS_DILUTION_RE =
  /\b(?:season\s*[3-9]|epoch\s*(?:[1-9]\d)|points?\s*(?:dilution|extended|extension|indefinite|uncapped)|no\s+tge\s+date)\b|无限期|积分稀释|延长积分|第[三四五六]季积分|无上限积分|持续刷分/i;

const ALERT_COPY: Readonly<Record<string, { score: number; zh: string; en: string }>> = {
  kyc_mandatory: { score: 1, zh: '官方文档含强制 KYC / 实名认证要求', en: 'Docs specify mandatory KYC verification' },
  vesting_lockup: { score: 2, zh: '官方文档含锁仓 / 线性解锁或提前申领扣税条款', en: 'Docs include vesting/lockup or early-claim penalty' },
  sybil_rules: { score: 1, zh: '官方文档含严格反女巫 / 清退筛查规则', en: 'Docs enforce strict anti-Sybil disqualification rules' },
  geo_restriction: { score: 1, zh: '官方文档含司法管辖区 / 地区访问限制', en: 'Docs include geographic / jurisdiction restrictions' },
  allocation_change: { score: 2, zh: '官方文档提及分配调整 / 积分稀释或快照变更', en: 'Docs mention allocation changes or points dilution' },
};

let llamaCache: LlamaProtocolRaw[] | null = null;
let llamaCacheAt = 0;

export function clearLlamaProtocolsCache(): void {
  llamaCache = null;
  llamaCacheAt = 0;
}

export function discoverCandidateDocsUrls(websiteUrl?: string, recentTweetTexts: string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = String(raw || '').trim().replace(/[.,;!?)]+$/, '');
    if (!/^https?:\/\/\S+$/i.test(clean)) return;
    const key = clean.toLowerCase().replace(/\/+$/, '');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  for (const txt of recentTweetTexts || []) {
    for (const m of String(txt || '').match(DOC_URL_IN_TEXT_RE) || []) {
      if (DOC_HINT_RE.test(m)) add(m);
    }
  }
  const site = String(websiteUrl || '').trim();
  if (site) {
    try {
      const u = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
      const root = extractRootDomain(u.href);
      if (root) add(`https://docs.${root}`);
      add(`${u.origin}/docs`);
      add(`${u.origin}/faq`);
    } catch {}
  }
  return out.slice(0, 3);
}

async function runDocsHop(input: DetectiveEvidenceInput, opts: CollectDetectiveOptions, nowMs: number): Promise<DetectiveDocsHop> {
  if (process.env.NODE_ENV === 'test' && !opts.fetchFn) {
    return { checked_urls: [], found_url: '', platform: '', policy_alerts: [], excerpt: '', status: 'not_found' };
  }
  const checked: string[] = [];
  let sawDegraded = false;
  for (const url of discoverCandidateDocsUrls(input.websiteUrl, input.recentTweetTexts)) {
    checked.push(url);
    const res = await checkProjectDocs({ url, fetchFn: opts.fetchFn, timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, nowMs });
    if (res.ok && res.data && res.data.wrappedExcerpt) {
      return {
        checked_urls: checked,
        found_url: res.data.url,
        platform: res.data.platform,
        policy_alerts: res.data.policyAlerts.map((a) => ({ category: a.category, matchedTerms: a.matchedTerms, excerpt: a.excerpt })),
        excerpt: res.data.wrappedExcerpt.replace(/<\/?untrusted_external_data[^>]*>/gi, '').trim().slice(0, 500),
        status: 'found',
      };
    }
    if (res.data?.degraded) sawDegraded = true;
  }
  return { checked_urls: checked, found_url: '', platform: '', policy_alerts: [], excerpt: '', status: sawDegraded ? 'degraded' : 'not_found' };
}

async function loadLlamaProtocols(opts: CollectDetectiveOptions, nowMs: number): Promise<{ list: LlamaProtocolRaw[] | null; degraded: boolean }> {
  if (llamaCache && nowMs - llamaCacheAt < LLAMA_TTL_MS) return { list: llamaCache, degraded: false };
  if (process.env.NODE_ENV === 'test' && !opts.fetchFn) return { list: null, degraded: false };
  const fetchImpl = opts.fetchFn || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { list: llamaCache, degraded: !llamaCache };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  timer.unref?.();
  try {
    const resp = await fetchImpl(LLAMA_PROTOCOLS_URL, { method: 'GET', headers: { accept: 'application/json' }, signal: controller.signal });
    if (!resp || !resp.ok) return { list: llamaCache, degraded: !llamaCache };
    const data = await resp.json();
    if (Array.isArray(data)) {
      llamaCache = data as LlamaProtocolRaw[];
      llamaCacheAt = nowMs;
      return { list: llamaCache, degraded: false };
    }
    return { list: llamaCache, degraded: !llamaCache };
  } catch {
    return { list: llamaCache, degraded: !llamaCache };
  } finally {
    clearTimeout(timer);
  }
}

const normKey = (s: unknown) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function runOnchainHop(
  input: DetectiveEvidenceInput,
  opts: CollectDetectiveOptions,
  nowMs: number
): Promise<{ hop: DetectiveOnchainHop; sourceUrl: string }> {
  const empty: DetectiveOnchainHop = {
    defillama_matched: false, protocol_name: '', tvl_usd: null, tvl_label: '',
    change_7d_pct: null, category: '', audits_count: 0, chains: [], hype_vs_tvl_warning: false, status: 'unlisted',
  };
  const { list, degraded } = await loadLlamaProtocols(opts, nowMs);
  if (!list) return { hop: { ...empty, status: degraded ? 'degraded' : 'unlisted' }, sourceUrl: '' };

  const handle = normHandle(input.handle), siteRoot = extractRootDomain(input.websiteUrl || '');
  const displayNorm = normKey(input.displayName || ''), handleNorm = normKey(handle);
  const matched = list.find((p) => {
    const tw = normHandle(p.twitter);
    if (handle && tw && tw === handle) return true;
    const pRoot = extractRootDomain(p.url);
    if (siteRoot && pRoot && pRoot === siteRoot) return true;
    const pName = normKey(p.name), pSlug = normKey(p.slug);
    if (handleNorm.length >= 4 && (pName === handleNorm || pSlug === handleNorm)) return true;
    return displayNorm.length >= 4 && (pName === displayNorm || pSlug === displayNorm);
  });
  if (!matched) return { hop: empty, sourceUrl: '' };

  const tvlUsd = Number.isFinite(Number(matched.tvl)) ? Number(matched.tvl) : null;
  const change7d = Number.isFinite(Number(matched.change_7d)) ? Math.round(Number(matched.change_7d) * 10) / 10 : null;
  const auditsNum = Number.isFinite(Number(matched.audits)) ? Number(matched.audits) : Array.isArray(matched.audit_links) ? matched.audit_links.length : 0;
  const slug = String(matched.slug || handle);
  return {
    hop: {
      defillama_matched: true, protocol_name: String(matched.name || ''),
      tvl_usd: tvlUsd, tvl_label: tvlUsd !== null ? formatUsdCompact(tvlUsd) : '',
      change_7d_pct: change7d, category: String(matched.category || ''), audits_count: auditsNum,
      chains: Array.isArray(matched.chains) ? matched.chains.map(String).slice(0, 8) : [],
      hype_vs_tvl_warning: Boolean(tvlUsd !== null && tvlUsd < 50_000 && Number(input.followers || 0) >= 20_000),
      status: 'verified',
    },
    sourceUrl: `https://defillama.com/protocol/${encodeURIComponent(slug)}`,
  };
}

function buildTeamHop(input: DetectiveEvidenceInput): DetectiveTeamHop {
  const members = Array.isArray(input.teamMembers) ? input.teamMembers : [];
  const siblings = Array.isArray(input.siblingProjects) ? input.siblingProjects : [];
  const verifiedCount = members.filter((m) => Boolean(m.verified)).length;
  const instCount = Math.max(0, Number(input.endorsementsSummary?.institutional_count || 0));
  const rugSiblings = siblings.filter((s) => String(s.grade || '').toUpperCase() === 'REJECT' || Boolean(s.security_alert)).length;

  const zh: string[] = [], en: string[] = [];
  if (verifiedCount > 0) { zh.push(`${verifiedCount}/${members.length} 位核心成员已核验`); en.push(`${verifiedCount}/${members.length} core team members verified`); }
  else if (members.length > 0) { zh.push(`发现 ${members.length} 位关联成员（待交叉核验）`); en.push(`${members.length} linked team members (unverified)`); }
  else { zh.push('暂未公开可核验核心团队账号'); en.push('No verified core team accounts disclosed'); }
  if (instCount > 0) { zh.push(`${instCount} 个机构/官方生态背书`); en.push(`${instCount} institutional/official endorsements`); }
  if (rugSiblings > 0) { zh.push(`⚠ 关联 ${rugSiblings} 个高危/拒录历史项目`); en.push(`Warning: ${rugSiblings} high-risk/rejected sibling projects`); }
  else if (siblings.length > 0) { zh.push(`关联 ${siblings.length} 个同系项目无暴雷记录`); en.push(`${siblings.length} sibling projects with clean record`); }

  return {
    verified_count: verifiedCount, total_members: members.length,
    institutional_backers: instCount, sibling_count: siblings.length, rug_sibling_count: rugSiblings,
    summary_zh: zh.join('；'), summary_en: en.join('; '),
  };
}

function buildAntiPuaHop(
  input: DetectiveEvidenceInput, docs: DetectiveDocsHop, onchain: DetectiveOnchainHop, team: DetectiveTeamHop
): DetectiveAntiPuaHop {
  const redZh: string[] = [], redEn: string[] = [], greenZh: string[] = [], greenEn: string[] = [];
  let riskScore = 0;

  if (team.rug_sibling_count > 0) {
    riskScore += 4;
    redZh.push(`关联团队/实体存在 ${team.rug_sibling_count} 个历史高危或拒录项目`);
    redEn.push(`${team.rug_sibling_count} high-risk or rejected sibling project(s) linked`);
  }
  if (onchain.hype_vs_tvl_warning) {
    riskScore += 2;
    redZh.push(`声量与资金严重背离：粉丝 ≥20K 但链上 TVL 仅 ${onchain.tvl_label || '<$50K'}`);
    redEn.push(`Hype vs TVL mismatch: >=20K followers but only ${onchain.tvl_label || '<$50K'} on-chain TVL`);
  }
  for (const a of docs.policy_alerts) {
    const c = ALERT_COPY[a.category];
    if (c) { riskScore += c.score; redZh.push(c.zh); redEn.push(c.en); }
  }
  if (POINTS_DILUTION_RE.test([...(input.recentTweetTexts || []), docs.excerpt].join('\n'))) {
    riskScore += 2;
    redZh.push('存在多季延期 / 无限期刷分与积分稀释风险');
    redEn.push('Multi-season / indefinite points farming dilution risk detected');
  }
  const costTier = String(input.costTier || '').toLowerCase();
  if ((costTier === 'capital' || costTier === 'flexible_capital') && docs.policy_alerts.some((a) => a.category === 'vesting_lockup')) {
    riskScore += 1;
  }

  if (onchain.defillama_matched && (onchain.tvl_usd ?? 0) >= 1_000_000) {
    greenZh.push(`DeFiLlama 已收录，链上真实 TVL 达 ${onchain.tvl_label}`);
    greenEn.push(`Verified on DeFiLlama with ${onchain.tvl_label} TVL`);
  }
  if (onchain.audits_count > 0) { greenZh.push(`已披露 ${onchain.audits_count} 项链上安全审计记录`); greenEn.push(`${onchain.audits_count} security audit(s) reported`); }
  if (team.verified_count > 0 && team.rug_sibling_count === 0) {
    greenZh.push(`${team.verified_count} 位核验核心成员，无关联暴雷史`);
    greenEn.push(`${team.verified_count} verified core team member(s) with clean track record`);
  }
  if (team.institutional_backers > 0) { greenZh.push(`获 ${team.institutional_backers} 个机构/高权生态背书`); greenEn.push(`Backed by ${team.institutional_backers} institutional/official endorser(s)`); }
  if (costTier === 'free' || costTier === 'gas_only') { greenZh.push('参与门槛低（零本金或仅需少量链上 Gas）'); greenEn.push('Low entry barrier (zero principal or gas-only)'); }
  if (docs.status === 'found' && docs.policy_alerts.length === 0) {
    greenZh.push('官方文档公开可读，暂未检出隐蔽锁仓/强制 KYC 条款');
    greenEn.push('Public docs readable with no hidden lockup/KYC red flags');
  }

  const pua_risk_level: DetectiveAntiPuaHop['pua_risk_level'] =
    riskScore >= 4 || team.rug_sibling_count > 0 ? 'high' : riskScore >= 2 ? 'medium' : 'low';
  return { pua_risk_level, red_flags_zh: redZh, red_flags_en: redEn, green_flags_zh: greenZh, green_flags_en: greenEn };
}

export async function collectDeepDetectiveEvidence(
  input: DetectiveEvidenceInput,
  opts: CollectDetectiveOptions = {}
): Promise<DetectiveEvidenceBundle> {
  const nowMs = (opts.nowFn || Date.now)();
  const handle = normHandle(input.handle);
  const [docs, onchainRes] = await Promise.all([runDocsHop(input, opts, nowMs), runOnchainHop(input, opts, nowMs)]);
  const team = buildTeamHop(input);
  const anti_pua = buildAntiPuaHop(input, docs, onchainRes.hop, team);

  const sources: Array<{ label: string; url: string }> = [];
  if (docs.found_url) sources.push({ label: `Docs (${docs.platform || 'web'})`, url: docs.found_url });
  if (onchainRes.sourceUrl) sources.push({ label: `DeFiLlama (${onchainRes.hop.protocol_name})`, url: onchainRes.sourceUrl });
  if (input.websiteUrl && /^https?:\/\//i.test(input.websiteUrl)) sources.push({ label: 'Official Site', url: input.websiteUrl });
  if (handle) sources.push({ label: `X (@${handle})`, url: `https://x.com/${handle}` });

  return { handle, collected_at: new Date(nowMs).toISOString(), docs, onchain: onchainRes.hop, team, anti_pua, sources };
}
