/**
 * Pod 2 Analyst Guards (<120L): dynamic rules loader, pre-contract relative-time auto-sanitization,
 * high bought-account S-grade cap, >=50k old-protocol tagging, and founder personal-account rules.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AnalystDecisionOutput } from '@reson/brain-contract';
import { detectCanonicalHandleMismatch, evaluatePreTgePurityGate, evaluateProjectMaturityPolicy, isMemeLaunchpadCandidate, isNonProtocolEntityKind, isPersonalOrNonPlayableAccount, isSyntheticPlaceholderHandle } from '@reson/core';
import { DynamicRuleRepository } from '@reson/db';
import { isHardScamBoughtAccount, isPureNonCryptoNgoEntity } from '@reson/tools';
import { sanitizeBrainText } from '../payload-trimmer.js';
import { detectNonProjectEntityHandle } from './entity-identity-guard.js';

export interface DynamicRuleSummary { id: string; ruleKind: string; pattern: string; description: string; }
export interface DynamicRulesPromptPack { rules: DynamicRuleSummary[]; promptBlock: string; }
export interface Pod2ProjectGuardSignals {
  handle?: string; displayName?: string; bio?: string; websiteUrl?: string; canonicalRootDomain?: string;
  contractAddress?: string;
  endorsementCount?: number;
  boughtAccountScore: number; currentFollowers: number | null; fundingVerificationStatus: string;
  isOldProtocolWhitelist: boolean; isFounderPersonalHandle: boolean; officialProjectHandles: string[];
  latestTweetAt?: string; accountCreatedAt?: string; isMajorInfra?: boolean;
}

const BOUGHT_WARN_ZH = '⚠️ 高老号换皮/买号风险，已禁止评为 S 级';
const BOUGHT_WARN_EN = '⚠️ High bought/rebranded account risk; capped from S to A grade.';
const HANDLE_MISMATCH_RE =
  /与本项目无关.{0,24}错配|同名.{0,24}错配|已?属错配|网站与.{0,12}账号无关|wrong\s+handle|unrelated.{0,24}account/i;
const DEAD_ACCOUNT_SILENCE_MS = 14 * 86_400_000;
const ZERO_POS_RE = /\b(?:zero\s*chain|layerzero|zerointerop|tzer0|t0dotfun)\b|zero\s*链|zero\s*主网|zero\s*测试网/i;
const ZERO_NEG_RE = /与\s*zero\s*生态无|非\s*zero\s*(?:生态|链)|no\s+confirmed[^.\n]{0,40}zero|not\s+(?:on|built\s+on|affiliated\s+with)\s+zero/i;
const SLUG_ALIAS: Readonly<Record<string, string>> = {
  bnb: 'bsc', binance: 'bsc', 'bnb chain': 'bsc', eth: 'ethereum', sol: 'solana', arb: 'arbitrum', op: 'optimism',
  hyperliquid: 'hyperevm', 'multi-chain': 'multichain', omnichain: 'multichain', '多链': 'multichain',
  'chain-agnostic': 'chain_agnostic', offchain: 'chain_agnostic', '通用': 'chain_agnostic', '链无关': 'chain_agnostic',
  unknown: 'unannounced', unknown_chain: 'unannounced', tba: 'unannounced', none: 'unannounced', 'n/a': 'unannounced', '待公布': 'unannounced',
};
const CHAIN_TEXT_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:multi-?chain|omnichain|cross-?chain)\b|多链|跨链/i, 'multichain'],
  [/\b(?:hyperevm|hyperliquid)\b/i, 'hyperevm'], [/\bmegaeth\b/i, 'megaeth'], [/\bmonad\b/i, 'monad'],
  [/\bsolana\b/i, 'solana'], [/\bbase\s*(?:chain|network|ecosystem|l2)?\b/i, 'base'], [/\barbitrum\b/i, 'arbitrum'],
  [/\boptimism\b/i, 'optimism'], [/\bberachain\b/i, 'berachain'], [/\babstract\b/i, 'abstract'], [/\bgiwa\b/i, 'giwa'],
  [/\bcanton\b/i, 'canton'], [/\brobinhood(?:crypto)?\b/i, 'robinhood'], [/\binkonchain\b|\bink\s*(?:chain|network|l2)\b|ink\s*链/i, 'ink'], [/\belysium\b/i, 'elysium'], [/\bx\s*layer\b|\bxlayer\b/i, 'xlayer'],
  [/\bstarknet\b/i, 'starknet'], [/\bzksync\b/i, 'zksync'], [/\blinea\b/i, 'linea'], [/\bscroll\b/i, 'scroll'],
  [/\bmantle\b/i, 'mantle'], [/\bsonic\b/i, 'sonic'], [/\bpolygon\b/i, 'polygon'], [/\bavalanche\b/i, 'avalanche'], [/\bgensyn\b/i, 'gensyn'], [/\bzcash\b|\bzec\b/i, 'zcash'],
  [/\bsui\b/i, 'sui'], [/\baptos\b/i, 'aptos'], [/\bcosmos\b|\bibc\b/i, 'cosmos'], [/\bnear\s*(?:protocol|intents)?\b/i, 'near'],
  [/\bton\b|\bthe\s+open\s+network\b/i, 'ton'], [/\b(?:bsc|bnb\s*chain|binance\s*smart\s*chain)\b/i, 'bsc'],
  [/\bbitcoin\b|\bbtc\b/i, 'bitcoin'], [/\bethereum\b/i, 'ethereum'],
  [/\b(?:chain[_ -]?agnostic|off[ -]?chain|payment|neobank|prediction\s*market|saas|analytics|api)\b|链无关|通用|支付|法币|预测市场|工具/i, 'chain_agnostic'],
];

function normSlug(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  return SLUG_ALIAS[s] ?? s.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
}

export function isVerifiedZeroChainEvidence(text: string): boolean {
  const s = String(text || '');
  return ZERO_POS_RE.test(s) && !ZERO_NEG_RE.test(s);
}

export function resolveAuthenticChainSlug(args: {
  parsedChainSlug?: unknown; taskChainSlug?: unknown; fallbackChainSlug?: unknown; evidenceText?: string;
}): string {
  const parsed = normSlug(args.parsedChainSlug);
  const task = normSlug(args.taskChainSlug);
  const fb = normSlug(args.fallbackChainSlug);
  const text = String(args.evidenceText || '');
  const pick = (v: string) => (v && v !== 'unannounced' ? v : '');
  let slug = pick(parsed) || pick(task) || pick(fb) || parsed || task || fb || 'unannounced';
  if (slug === 'zero') {
    const contraryChain = CHAIN_TEXT_RULES.find(([re]) => re.test(text))?.[1] || '';
    const hasZeroPos = ZERO_POS_RE.test(text);
    const allowed = !ZERO_NEG_RE.test(text) && (hasZeroPos || (task === 'zero' && !contraryChain && text.trim().length < 20));
    if (!allowed) {
      slug = contraryChain || 'unannounced';
    }
  }
  return slug || 'unannounced';
}

export function formatChainDisplayForFallback(slug: string, lang: 'zh' | 'en'): string {
  if (slug === 'unannounced') return lang === 'zh' ? '加密' : 'crypto';
  if (slug === 'multichain') return lang === 'zh' ? '多链' : 'multichain';
  if (slug === 'chain_agnostic') return lang === 'zh' ? '通用 Web3' : 'chain-agnostic Web3';
  return slug;
}

export function loadActiveDynamicRulesBlock(intelDb: DatabaseSync | null | undefined, limit = 20): DynamicRulesPromptPack {
  if (!intelDb) return { rules: [], promptBlock: '' };
  const rules: DynamicRuleSummary[] = [];
  const seen = new Set<string>();
  const add = (r: DynamicRuleSummary) => {
    const pat = r.pattern.trim();
    const key = `${r.ruleKind}::${pat.toLowerCase()}`;
    if (!pat || seen.has(key)) return;
    seen.add(key);
    rules.push({ ...r, pattern: pat, description: r.description.trim() });
  };
  try {
    for (const r of new DynamicRuleRepository(intelDb).listActiveRules()) {
      add({ id: r.id, ruleKind: r.rule_kind, pattern: r.pattern, description: r.description });
    }
  } catch { /* minimal fixture */ }
  try {
    const extra = intelDb.prepare(`SELECT * FROM agent_dynamic_rules WHERE COALESCE(enabled, 1) = 1 ORDER BY rowid DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
    for (const r of extra) {
      add({ id: String(r.id || `adr_${rules.length + 1}`), ruleKind: String(r.rule_kind || r.category || 'owner_rule'), pattern: String(r.pattern || r.rule_text || r.content || ''), description: String(r.description || r.reason || '') });
    }
  } catch { /* optional table absent */ }
  const sliced = rules.slice(0, Math.max(1, limit));
  if (sliced.length === 0) return { rules: [], promptBlock: '' };
  const lines = sliced.map((r) => `- [${r.ruleKind}] ${r.pattern}${r.description ? `（${r.description}）` : ''}`);
  return { rules: sliced, promptBlock: `【老板动态排雷与偏好铁律】\n${lines.join('\n')}` };
}

export function stripNumberedTutorialFluff(raw: string): string {
  const input = String(raw || '').trim();
  if (!input) return '';
  const hasNumbering = /(?:^|[\s；;。\n])(?:[①②③④⑤⑥⑦⑧⑨⑩]|第[一二三四五六七八九十\d]+[步点项]|Step\s*\d+|\d+\s*[.、)）])\s*/i.test(input);
  const deNumbered = input
    .replace(/(?:^|[\s；;。\n])(?:[①②③④⑤⑥⑦⑧⑨⑩]|第[一二三四五六七八九十\d]+[步点项]|Step\s*\d+|\d+\s*[.、)）])\s*/gi, (m) => (/^[；;。\n]/.test(m) ? '；' : ''))
    .replace(/\r?\n+/g, '；')
    .trim();
  if (!hasNumbering) return input;
  const fluffRe =
    /^(?:首先|先)?(?:准备|下载|安装|配置)?(?:你的|独立|小号)?(?:Web3|EVM|Solana|加密)?钱包(?:并连接(?:官方)?(?:网站|官网|入口))?$|^(?:打开|访问|前往|核验)(?:官方|项目)?(?:渠道|网站|官网|主页|入口)(?:并连接钱包|与入口链接)?$|^(?:关注|订阅|加入|持续关注|持续跟进)(?:官方|项目|后续)?(?:推特|X|Twitter|社媒|公告|社区|Telegram|Discord|快照|动态|更新|开放时间).*$/i;
  const parts = deNumbered
    .split(/[；;。]+/)
    .map((p) => p.replace(/^(?:然后|接着|随后|最后|同时|并)[，,\s]*/, '').trim())
    .filter(Boolean);
  const kept = parts.filter((p) => !fluffRe.test(p));
  const chosen = kept.length > 0 ? kept : parts;
  const joined = chosen.join('；').replace(/；{2,}/g, '；').replace(/[，,；;]+$/, '').trim();
  return joined ? (/[。！？.!?]$/.test(joined) ? joined : `${joined}。`) : deNumbered;
}

export function loadPod2ProjectSignals(
  intelDb: DatabaseSync | null | undefined,
  handle: string,
  fallbackFollowers?: number | null,
  fetchedLatestTweetAt?: string,
  fetchedAccountCreatedAt?: string,
  fetchedMeta?: { displayName?: string; bio?: string; websiteUrl?: string },
): Pod2ProjectGuardSignals {
  const clean = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  const initialFollowers =
    typeof fallbackFollowers === 'number' && Number.isFinite(fallbackFollowers) && fallbackFollowers > 0
      ? Math.round(fallbackFollowers)
      : null;
  const out: Pod2ProjectGuardSignals = {
    handle: clean,
    displayName: String(fetchedMeta?.displayName || '').trim(),
    bio: String(fetchedMeta?.bio || '').trim(),
    websiteUrl: String(fetchedMeta?.websiteUrl || '').trim(),
    canonicalRootDomain: '',
    contractAddress: '',
    endorsementCount: 0,
    boughtAccountScore: 0,
    currentFollowers: initialFollowers,
    fundingVerificationStatus: 'unannounced', isOldProtocolWhitelist: false, isFounderPersonalHandle: false, officialProjectHandles: [],
    latestTweetAt: String(fetchedLatestTweetAt || '').trim(),
    accountCreatedAt: String(fetchedAccountCreatedAt || '').trim(),
    isMajorInfra: false,
  };
  if (!intelDb || !clean) return out;
  try {
    const p = intelDb.prepare(`SELECT display_name, website_url, canonical_root_domain, contract_address, profile_json, bought_account_score, current_followers, first_seen_followers, account_created_at, funding_verification_status, is_old_protocol_whitelist, last_tweet_at FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(clean) as Record<string, unknown> | undefined;
    if (p) {
      if (!out.displayName && p.display_name) out.displayName = String(p.display_name).trim();
      if (!out.websiteUrl && p.website_url) out.websiteUrl = String(p.website_url).trim();
      if (p.canonical_root_domain) out.canonicalRootDomain = String(p.canonical_root_domain).trim().toLowerCase();
      if (p.contract_address) out.contractAddress = String(p.contract_address).trim();
      if (!out.bio && p.profile_json) {
        try { const pj = JSON.parse(String(p.profile_json)) as { bio?: string; description?: string }; out.bio = String(pj.bio || pj.description || '').trim(); } catch { /* ignore */ }
      }
      out.boughtAccountScore = Number(p.bought_account_score || 0) || 0;
      const dbBest = Math.max(Number(p.current_followers || 0) || 0, Number(p.first_seen_followers || 0) || 0);
      if (dbBest > 0) out.currentFollowers = Math.max(out.currentFollowers ?? 0, dbBest);
      if (!out.accountCreatedAt && p.account_created_at) out.accountCreatedAt = String(p.account_created_at).trim();
      out.fundingVerificationStatus = String(p.funding_verification_status || 'unannounced').trim().toLowerCase();
      out.isOldProtocolWhitelist = Number(p.is_old_protocol_whitelist) === 1;
      const dbMs = Date.parse(String(p.last_tweet_at || '').trim());
      const fetMs = Date.parse(out.latestTweetAt || '');
      if (Number.isFinite(dbMs) && (!Number.isFinite(fetMs) || dbMs > fetMs)) out.latestTweetAt = new Date(dbMs).toISOString();
    }
  } catch { /* ignore */ }
  try {
    const endRow = intelDb.prepare(`SELECT COUNT(*) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) = ?`).get(clean) as { cnt?: number } | undefined;
    out.endorsementCount = Number(endRow?.cnt || 0) || 0;
  } catch { /* ignore */ }
  try {
    const sa = intelDb.prepare(`SELECT entity_type FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`).get(clean) as { entity_type?: string } | undefined;
    const et = String(sa?.entity_type || '').trim().toLowerCase();
    if (et === 'founder_builder') out.isFounderPersonalHandle = true;
    if (et === 'chain_official') out.isMajorInfra = true;
  } catch { /* ignore */ }
  try {
    const teamRows = intelDb.prepare(`SELECT DISTINCT LOWER(project_handle) AS project_handle FROM project_team_members WHERE LOWER(person_handle) = ?`).all(clean) as Array<{ project_handle?: string }>;
    if (teamRows.length > 0) {
      out.isFounderPersonalHandle = true;
      for (const row of teamRows) {
        const ph = String(row.project_handle || '').trim().toLowerCase();
        if (!ph || ph === clean) continue;
        const ex = intelDb.prepare(`SELECT handle FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(ph) as { handle?: string } | undefined;
        if (ex?.handle && !out.officialProjectHandles.includes(ex.handle)) out.officialProjectHandles.push(ex.handle);
      }
    }
  } catch { /* ignore */ }
  return out;
}

export function sanitizeAnalystDecision(decision: AnalystDecisionOutput, nowIso: string): AnalystDecisionOutput {
  const bi = (v: { zh: string; en: string }) => ({ zh: sanitizeBrainText(v.zh, 'zh', nowIso), en: sanitizeBrainText(v.en, 'en', nowIso) });
  const cleanSteps = bi(decision.gameplay.steps);
  return {
    ...decision,
    sectorNarrative: sanitizeBrainText(decision.sectorNarrative, 'en', nowIso, 'ecosystem_protocol').slice(0, 60),
    oneLiner: bi(decision.oneLiner), whyWorth: bi(decision.whyWorth),
    gameplay: {
      entryCost: bi(decision.gameplay.entryCost),
      steps: { zh: stripNumberedTutorialFluff(cleanSteps.zh) || cleanSteps.zh, en: cleanSteps.en },
      profitLogic: bi(decision.gameplay.profitLogic),
      coreRisk: bi(decision.gameplay.coreRisk),
    },
    milestones: decision.milestones.map((m) => ({ ...m, stageName: bi(m.stageName), timeLabel: bi(m.timeLabel) })),
    memorySummary: bi(decision.memorySummary),
    securityWarning: decision.securityWarning ? bi(decision.securityWarning) : decision.securityWarning,
  };
}

export function isNonPlayableNoTokenDecision(decision: Pick<AnalystDecisionOutput, 'grade' | 'poolTier' | 'oneLiner' | 'gameplay'> & { projectHandle?: string; sectorNarrative?: string; entityKind?: string }): boolean {
  if (isNonProtocolEntityKind(decision.entityKind)) return true;
  const text = `${decision.oneLiner?.zh || ''} ${decision.oneLiner?.en || ''} ${decision.gameplay?.coreRisk?.zh || ''} ${decision.gameplay?.coreRisk?.en || ''}`;
  if (HANDLE_MISMATCH_RE.test(text)) return true;
  if (!isPersonalOrNonPlayableAccount({ handle: decision.projectHandle, sector_narrative: decision.sectorNarrative, one_liner_zh: decision.oneLiner?.zh, one_liner_en: decision.oneLiner?.en, risk_note_zh: decision.gameplay?.coreRisk?.zh, risk_note_en: decision.gameplay?.coreRisk?.en })) {
    return false;
  }
  return !isMemeLaunchpadCandidate({ handle: decision.projectHandle, sector_narrative: decision.sectorNarrative, one_liner_zh: decision.oneLiner?.zh, one_liner_en: decision.oneLiner?.en, text });
}

export function applyPod2AnalystGuards(decision: AnalystDecisionOutput, signals: Pod2ProjectGuardSignals, nowIso: string): AnalystDecisionOutput {
  const out: AnalystDecisionOutput = {
    ...decision, oneLiner: { ...decision.oneLiner }, whyWorth: { ...decision.whyWorth }, memorySummary: { ...decision.memorySummary },
    gameplay: { entryCost: { ...decision.gameplay.entryCost }, steps: { ...decision.gameplay.steps }, profitLogic: { ...decision.gameplay.profitLogic }, coreRisk: { ...decision.gameplay.coreRisk } },
  };
  if (!out.promptInjectionDetected && out.grade !== 'REJECT') {
    const resolvedEntityKind = String(out.entityKind ?? (out as Record<string, unknown>).entity_kind ?? '').trim().toLowerCase();
    if (isSyntheticPlaceholderHandle({ handle: signals.handle || out.projectHandle, display_name: signals.displayName, website_url: signals.websiteUrl, entity_kind: resolvedEntityKind, sector_narrative: out.sectorNarrative, one_liner_zh: out.oneLiner.zh, one_liner_en: out.oneLiner.en, risk_note_zh: out.gameplay.coreRisk.zh, current_followers: signals.currentFollowers })) {
      out.entityKind = 'synthetic_placeholder'; out.grade = 'REJECT'; out.poolTier = 'dropped';
      out.memorySummary = { zh: '命中合成假占位/无效空壳门禁，直接归入已淘汰。', en: 'Matched synthetic placeholder handle guard; routed directly to dropped.' };
      return sanitizeAnalystDecision(out, nowIso);
    }
    if (isNonProtocolEntityKind(resolvedEntityKind)) {
      out.grade = 'REJECT'; out.poolTier = 'dropped';
      out.memorySummary = { zh: `结构化实体判定为非协议主体（${resolvedEntityKind}），直接归入已淘汰。`, en: `Structured entityKind=${resolvedEntityKind} is non-protocol; routed directly to dropped.` };
      return sanitizeAnalystDecision(out, nowIso);
    }
    if (isPersonalOrNonPlayableAccount({ handle: signals.handle || out.projectHandle, display_name: signals.displayName, bio: signals.bio, website_url: signals.websiteUrl, sector_narrative: out.sectorNarrative, one_liner_zh: out.oneLiner.zh, one_liner_en: out.oneLiner.en, risk_note_zh: out.gameplay.coreRisk.zh, risk_note_en: out.gameplay.coreRisk.en })) {
      out.grade = 'REJECT'; out.poolTier = 'dropped';
      out.memorySummary = { zh: '命中个人交易/KOL/内容号或已结束无参与路径门禁，直接归入已淘汰。', en: 'Matched personal/KOL/content or ended non-playable account guard; routed directly to dropped.' };
      return sanitizeAnalystDecision(out, nowIso);
    }
    const mismatch = detectCanonicalHandleMismatch(signals.handle || out.projectHandle, `${out.oneLiner.zh}\n${out.oneLiner.en}\n${out.gameplay.coreRisk.zh}\n${out.gameplay.coreRisk.en}`);
    if (mismatch.mismatched) {
      out.grade = 'REJECT'; out.poolTier = 'dropped'; out.memorySummary = { zh: mismatch.reasonZh, en: mismatch.reasonEn };
      return sanitizeAnalystDecision(out, nowIso);
    }
    if (isPureNonCryptoNgoEntity({ handle: signals.handle || out.projectHandle, displayName: signals.displayName, bio: signals.bio, oneLinerZh: out.oneLiner.zh, oneLinerEn: out.oneLiner.en, websiteUrl: signals.websiteUrl || signals.canonicalRootDomain, chainSlug: out.chainSlug, contractAddress: signals.contractAddress, extraText: `${out.gameplay.coreRisk.zh} ${out.gameplay.coreRisk.en}` }).isPureNgo) {
      out.grade = 'REJECT'; out.poolTier = 'dropped';
      out.memorySummary = { zh: '研判确认为纯非加密非营利/政策倡导组织（NGO），无链上加密特征，自动归入已淘汰。', en: 'Confirmed pure non-crypto nonprofit/policy advocacy NGO with no Web3/on-chain features; routed to dropped.' };
      return sanitizeAnalystDecision(out, nowIso);
    }
    if (isNonPlayableNoTokenDecision(out)) {
      const isMismatch = HANDLE_MISMATCH_RE.test(`${out.oneLiner.zh} ${out.oneLiner.en} ${out.gameplay.coreRisk.zh} ${out.gameplay.coreRisk.en}`);
      out.grade = 'REJECT'; out.poolTier = 'dropped';
      out.memorySummary = isMismatch
        ? { zh: '研判确认账号与官网错配（无关实体），自动归入已淘汰。', en: 'Confirmed handle/website misattribution (unrelated entity); routed to dropped.' }
        : { zh: '研判确认无代币/无散户参与入口（非打新标的），自动归入已淘汰。', en: 'Confirmed non-token / no retail participation path (non-playable); routed to dropped.' };
      return sanitizeAnalystDecision(out, nowIso);
    }
    const nowMs = Date.parse(nowIso) || Date.now();
    const lastTwMs = Date.parse(String(signals.latestTweetAt || '').trim());
    const hasFutureMs = out.milestones.some((m) => {
      if (m.status === 'ended') return false;
      const sMs = Date.parse(String(m.startsAt || ''));
      const eMs = Date.parse(String(m.endsAt || ''));
      return (Number.isFinite(sMs) && sMs > nowMs) || (Number.isFinite(eMs) && eMs > nowMs);
    });
    if (out.poolTier === 'observation' && Number.isFinite(lastTwMs) && nowMs - lastTwMs > DEAD_ACCOUNT_SILENCE_MS && !hasFutureMs) {
      out.poolTier = 'archived';
      const noteZh = '官方账号超 14 天未更新推文，已自动静默归档';
      const noteEn = 'Official account inactive for >14 days; automatically archived.';
      if (!out.memorySummary.zh.includes(noteZh)) out.memorySummary.zh = `${out.memorySummary.zh} ${noteZh}。`.trim();
      if (!out.memorySummary.en.includes('inactive for >14 days')) out.memorySummary.en = `${out.memorySummary.en} ${noteEn}`.trim();
    }
    if (isHardScamBoughtAccount({
      boughtAccountScore: signals.boughtAccountScore,
      endorsementCount: signals.endorsementCount ?? 0,
      text: `${out.oneLiner.zh}\n${out.oneLiner.en}\n${out.gameplay.steps.zh}\n${out.gameplay.coreRisk.zh}\n${out.gameplay.coreRisk.en}`,
    })) {
      out.grade = 'REJECT'; out.poolTier = 'dropped';
      out.memorySummary = { zh: '零背书买号换皮诈骗高危风险，已强制拦截淘汰。', en: 'Zero-endorsement washed/bought scam account detected; forcibly rejected.' };
      return sanitizeAnalystDecision(out, nowIso);
    }
    if (signals.boughtAccountScore >= 70 && signals.fundingVerificationStatus.toLowerCase() !== 'verified' && out.grade === 'S') {
      out.grade = 'A';
      if (!out.gameplay.coreRisk.zh.includes(BOUGHT_WARN_ZH)) out.gameplay.coreRisk.zh = `${out.gameplay.coreRisk.zh} ${BOUGHT_WARN_ZH}`.trim();
      if (!out.gameplay.coreRisk.en.includes('capped from S to A')) out.gameplay.coreRisk.en = `${out.gameplay.coreRisk.en} ${BOUGHT_WARN_EN}`.trim();
    }
    const purity = evaluatePreTgePurityGate({
      handle: signals.handle || out.projectHandle,
      tokenStatus: out.tokenStatus,
      campaignGen: out.campaignGen,
      sectorNarrative: out.sectorNarrative,
      extractedNewHandles: out.extractedNewHandles,
      poolTier: out.poolTier,
      opportunityKind: out.opportunityKind,
      followers: signals.currentFollowers,
      accountCreatedAt: signals.accountCreatedAt,
      nowMs,
      isOldProtocolWhitelist: signals.isOldProtocolWhitelist,
      oneLinerZh: out.oneLiner.zh,
      oneLinerEn: out.oneLiner.en,
      whyWorthZh: out.whyWorth.zh,
      whyWorthEn: out.whyWorth.en,
      howToPlayZh: out.gameplay.steps.zh,
      howToPlayEn: out.gameplay.steps.en,
      riskNoteZh: out.gameplay.coreRisk.zh,
      riskNoteEn: out.gameplay.coreRisk.en,
    });
    out.tokenStatus = purity.effectiveTokenStatus;
    out.campaignGen = purity.effectiveCampaignGen;
    if (purity.enforcedOpportunityKind === 'old_protocol_play') {
      out.opportunityKind = 'old_protocol_play';
    }
    if (!purity.allowInMainDiscover) {
      out.poolTier = purity.enforcedPoolTier as AnalystDecisionOutput['poolTier'];
      out.memorySummary = { zh: purity.reasonZh, en: purity.reasonEn };
      return sanitizeAnalystDecision(out, nowIso);
    }
    const milestoneText = out.milestones
      .filter((m) => m.status !== 'ended')
      .map((m) => `${m.stageName.zh} ${m.stageName.en} ${m.timeLabel.zh}`)
      .join('\n');
    const maturity = evaluateProjectMaturityPolicy({
      handle: signals.handle || out.projectHandle, followers: signals.currentFollowers, accountCreatedAt: signals.accountCreatedAt,
      grade: out.grade, poolTier: out.poolTier, opportunityKind: out.opportunityKind,
      oneLiner: `${out.oneLiner.zh}\n${out.oneLiner.en}`, howToPlay: `${out.gameplay.steps.zh}\n${out.gameplay.profitLogic.zh}`,
      coreRisk: `${out.gameplay.coreRisk.zh}\n${out.gameplay.coreRisk.en}`, milestoneText,
      isOldProtocolWhitelist: signals.isOldProtocolWhitelist, isMajorInfra: signals.isMajorInfra, nowMs,
    });
    if (maturity.action === 'drop_mature_noise') {
      out.grade = 'REJECT'; out.poolTier = 'dropped'; out.opportunityKind = 'old_protocol_play';
      out.memorySummary = { zh: maturity.reasonZh, en: maturity.reasonEn };
      return sanitizeAnalystDecision(out, nowIso);
    }
    if (maturity.action === 'keep_old_protocol_play') out.opportunityKind = 'old_protocol_play';
    const entityDet = detectNonProjectEntityHandle({
      handle: signals.handle || out.projectHandle, displayName: signals.displayName, bio: signals.bio,
      oneLinerZh: out.oneLiner.zh, oneLinerEn: out.oneLiner.en, stepsZh: out.gameplay.steps.zh, stepsEn: out.gameplay.steps.en,
      contractAddress: signals.contractAddress, coreRiskZh: out.gameplay.coreRisk.zh, coreRiskEn: out.gameplay.coreRisk.en,
      canonicalRootDomain: signals.canonicalRootDomain, websiteUrl: signals.websiteUrl,
      isFounderPersonalHandle: signals.isFounderPersonalHandle, officialProjectHandles: signals.officialProjectHandles, currentFollowers: signals.currentFollowers,
    });
    if (entityDet.isNonProject) {
      if (entityDet.kind === 'personal_founder') {
        const off = entityDet.canonicalProjectHandle || signals.officialProjectHandles[0];
        out.entityKind = 'founder_personal';
        if (off) {
          out.affiliatedProjectHandle = off.toLowerCase();
          if (!out.gameplay.coreRisk.zh.includes(off)) out.gameplay.coreRisk.zh = `${out.gameplay.coreRisk.zh} ⚠️ 该账号为创始人个人号，官方项目主号 @${off} 已建档，请优先归并至官方主号避免重复建档。`.trim();
          if (!out.gameplay.coreRisk.en.includes(off)) out.gameplay.coreRisk.en = `${out.gameplay.coreRisk.en} ⚠️ Founder personal handle; official project @${off} already exists—prefer deduplicating into the official handle.`.trim();
        } else {
          if (!out.oneLiner.zh.includes('【创始人个人号】')) out.oneLiner.zh = `【创始人个人号】${out.oneLiner.zh}`;
          if (!/\[Founder Personal Account\]/i.test(out.oneLiner.en)) out.oneLiner.en = `[Founder Personal Account] ${out.oneLiner.en}`;
        }
        out.poolTier = 'dropped';
        out.grade = 'REJECT';
      } else {
        out.poolTier = 'archived';
        out.grade = 'B';
      }
      out.memorySummary = { zh: entityDet.reasonZh, en: entityDet.reasonEn };
    }
  }
  return sanitizeAnalystDecision(out, nowIso);
}
