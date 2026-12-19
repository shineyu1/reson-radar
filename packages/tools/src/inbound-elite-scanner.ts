/**
 * Wave 19 — Inbound Follower Elite Classifier & Sustainable Official ICM Evaluator (<220L).
 * Identifies both in-DB vetted smart money (`smart_money_db`) and out-of-DB Silicon Valley / AI /
 * YC / Tier-1 institutional elites (`external_tech_vc_elite`), plus evaluates ongoing official ICM tokens.
 */

import { normHandle } from './types.js';
import type { XUserProfile } from './x-fetcher-helpers.js';

export interface InboundEliteHit {
  handle: string; displayName: string; avatarUrl: string; followers: number;
  eliteKind: 'smart_money_db' | 'external_tech_vc_elite'; authorityScore: number;
  badgeZh: string; badgeEn: string; credentials: string[]; bioExcerpt: string;
}

export interface DbScoutRef { score: number; roleAxis: string; orgOrTitle?: string; }

export interface SustainableOfficialIcmInput {
  handle: string; poolTier?: string | null; grade?: string | null; tokenStatus?: string | null;
  contractAddress?: string | null; cashtag?: string | null; websiteUrl?: string | null; githubUrl?: string | null;
  smartBackingCount?: number | null; inboundEliteCount?: number | null; followers?: number | null; oneLinerZh?: string | null;
}

export interface SustainableOfficialIcmResult { eligible: boolean; icmScore: number; reasonZh: string; }

const PARODY_OR_BOT_BIO_RE =
  /\b(?:parody|fan\s*account|unofficial|not\s+affiliated|giveaway\s+promoter|airdrop\s+bot|bot\s+account)\b|高仿|粉丝号|非官方|搬运号/i;

const ELITE_ROLE_CUE_RE =
  /\b(?:founder|co-?founder|partner|engineer|researcher|scientist|ceo|cto|staff\s+eng|principal|director|investor|advisor|ex-)\b|创始人|联创|合伙人|工程师|研究员|科学家|顾问/i;

const PASSIVE_BACKING_CLAUSE_RE =
  /\b(?:backed|invested|incubated|supported|funded|accelerated|powered|audited|built|deployed|grant(?:ed|s)?)\s+(?:by|on|from)\s+[^.;\n•｜|]{1,100}|\bportfolio\s+(?:company\s+|project\s+)?of\s+[^.;\n•｜|]{1,80}|\b(?:[a-z0-9_]+\s+)?[a-z0-9_]+-backed\b|获[^。；\n|｜•]{0,28}(?:投资|领投|孵化|支持)|由[^。；\n|｜•]{0,24}(?:领投|投资|孵化|支持)|基于[^。；\n|｜•]{0,20}(?:构建|打造)/gi;

const ALUMNI_PREFIX_RE =
  /\b(?:previously|prev\.?|formerly|former|before:?|earlier:?|past:?|alumni)(?=\s|$|:)|\bex[-–—\s]+|前任|曾任|曾就职/i;
const ACTIVE_VC_ROLE_RE =
  /\b(?:partner|investor|managing\s+director|principal|gp|general\s+partner|investment|ventures?|research(?:er)?|analyst|director|head\s+of|vp|associate|lead|founder|co-?founder|ceo|cto)\b|合伙人|投资|研究|总监|负责人|创始人/i;

const YC_COHORT_RE = /\bYC\s*([WSF]\d{2})\b/i;

function stripPassiveBackingClauses(text: string): string {
  return String(text || '').replace(PASSIVE_BACKING_CLAUSE_RE, ' ').replace(/\s+/g, ' ').trim();
}

function matchCredentialWithAlumniStatus(
  clauses: string[],
  re: RegExp,
): { matched: boolean; isAlumni: boolean; clauseText: string } {
  let alumniClause = '';
  for (const clause of clauses) {
    const m = re.exec(clause);
    if (!m || m.index === undefined) continue;
    const prefix = clause.slice(0, m.index);
    if (ALUMNI_PREFIX_RE.test(prefix)) {
      if (!alumniClause) alumniClause = clause;
    } else {
      return { matched: true, isAlumni: false, clauseText: clause };
    }
  }
  return alumniClause ? { matched: true, isAlumni: true, clauseText: alumniClause } : { matched: false, isAlumni: false, clauseText: '' };
}

interface CredentialRule {
  label: string;
  re: RegExp;
  kind: 'tech_ai' | 'vc_inst';
}

const CREDENTIAL_RULES: ReadonlyArray<CredentialRule> = [
  { label: 'Y Combinator', re: /\bY\s*Combinator\b/i, kind: 'tech_ai' },
  { label: 'OpenAI', re: /\bOpenAI\b/i, kind: 'tech_ai' },
  { label: 'Anthropic', re: /\bAnthropic\b/i, kind: 'tech_ai' },
  { label: 'DeepMind', re: /\bDeepMind\b/i, kind: 'tech_ai' },
  { label: 'Scale AI', re: /\bScale\s*AI\b/i, kind: 'tech_ai' },
  { label: 'xAI', re: /\bxAI\b/, kind: 'tech_ai' },
  { label: 'Google', re: /\bGoogle\b/i, kind: 'tech_ai' },
  { label: 'Meta', re: /\bMeta\b(?:\s+(?:AI|Research|Eng|Reality|Labs))?/, kind: 'tech_ai' },
  { label: 'NASA', re: /\bNASA\b/i, kind: 'tech_ai' },
  { label: 'Nvidia', re: /\bNvidia\b/i, kind: 'tech_ai' },
  { label: 'Apple', re: /\bApple\b/, kind: 'tech_ai' },
  { label: 'Stripe', re: /\bStripe\b/i, kind: 'tech_ai' },
  { label: 'Stanford', re: /\bStanford\b/i, kind: 'tech_ai' },
  { label: 'MIT', re: /\bMIT\b|\bMassachusetts\s+Institute\s+of\s+Technology\b/, kind: 'tech_ai' },
  { label: 'Berkeley', re: /\b(?:UC\s*)?Berkeley\b/i, kind: 'tech_ai' },
  { label: 'a16z', re: /\ba16z(?:\s*crypto)?\b|\bAndreessen\s+Horowitz\b/i, kind: 'vc_inst' },
  { label: 'Paradigm', re: /\bParadigm\b/i, kind: 'vc_inst' },
  { label: 'Sequoia', re: /\bSequoia\b/i, kind: 'vc_inst' },
  { label: 'Dragonfly', re: /\bDragonfly\b/i, kind: 'vc_inst' },
  { label: 'Founders Fund', re: /\bFounders\s+Fund\b/i, kind: 'vc_inst' },
  { label: 'Polychain', re: /\bPolychain\b/i, kind: 'vc_inst' },
  { label: 'Multicoin', re: /\bMulticoin\b/i, kind: 'vc_inst' },
  { label: 'Binance Labs', re: /\bBinance\s+Labs\b/i, kind: 'vc_inst' },
  { label: 'YZi Labs', re: /\bYZi\s*Labs\b/i, kind: 'vc_inst' },
  { label: 'Solana Foundation', re: /\bSolana\s+Foundation\b/i, kind: 'vc_inst' },
  { label: 'Ethereum Foundation', re: /\bEthereum\s+Foundation\b/i, kind: 'vc_inst' },
];

const DB_ROLE_BADGES: Readonly<Record<string, { zh: string; en: string }>> = {
  vc_angel: { zh: '库内顶级机构/天使', en: 'Vetted VC / Angel' },
  founder_builder: { zh: '库内知名创始人', en: 'Vetted Founder / Builder' },
  eco_official: { zh: '库内官方/生态核心', en: 'Vetted Ecosystem Official' },
  launchpad_scout: { zh: '库内打新核心', en: 'Vetted Launchpad Scout' },
};

const ICM_ORIENTED_RE =
  /\b(?:icm|launchpad|believe|pump|four\.meme|clanker|virtuals|flaunch|bags|meme|ai\s+agent)\b|发射台|代币|已发币/i;

const VALID_ICM_HANDLE_RE = /^[a-z0-9_]{3,20}$/;

export function classifyInboundFollowerElite(
  profile: XUserProfile,
  dbScout?: DbScoutRef | null,
): InboundEliteHit | null {
  const handle = normHandle(profile?.handle || profile?.screenName || '');
  if (!handle) return null;
  const bio = String(profile?.bio || '').replace(/\s+/g, ' ').trim();
  const displayName = String(profile?.name || '').trim() || `@${handle}`;
  const followers = Math.max(0, Number(profile?.followers || 0) || 0);
  const avatarUrl = String(profile?.avatarUrl || '').trim();
  const bioExcerpt = bio.slice(0, 160);

  if (PARODY_OR_BOT_BIO_RE.test(`${displayName} ${bio}`)) return null;

  if (dbScout && Number(dbScout.score || 0) >= 58) {
    const roleKey = String(dbScout.roleAxis || '').trim().toLowerCase();
    const roleLabel = DB_ROLE_BADGES[roleKey] ?? { zh: '库内高权聪明钱', en: 'Vetted Smart Money' };
    const titleSuffix = String(dbScout.orgOrTitle || '').trim().slice(0, 36);
    const badgeZh = titleSuffix ? `${roleLabel.zh} (${titleSuffix})` : roleLabel.zh;
    const badgeEn = titleSuffix ? `${roleLabel.en} (${titleSuffix})` : roleLabel.en;
    return {
      handle, displayName, avatarUrl, followers, eliteKind: 'smart_money_db',
      authorityScore: Math.max(58, Math.min(100, Math.round(Number(dbScout.score)))),
      badgeZh, badgeEn, credentials: titleSuffix ? [titleSuffix] : [roleKey || 'smart_money'], bioExcerpt,
    };
  }

  if (followers < 2_000) return null;

  const cleanBio = stripPassiveBackingClauses(bio);
  const cleanName = stripPassiveBackingClauses(displayName);
  const haystack = `${cleanName} ${cleanBio}`.trim();
  const clauses = haystack.split(/[|｜•·;\n]+|(?<!\bprev)\.\s+/i).map((s) => s.trim()).filter(Boolean);
  const hasStrictVcInvestorCue = /\b(?:partner|investor|managing\s+director|principal|gp|general\s+partner|investment|ventures?)\b|合伙人|投资人/i.test(
    clauses.filter((c) => !ALUMNI_PREFIX_RE.test(c)).join(' '),
  );
  const credentials: string[] = [], activeCreds: string[] = [], alumniCreds: string[] = [];
  const seen = new Set<string>();
  let hasActiveTechAi = false;

  const ycMatch = YC_COHORT_RE.exec(haystack);
  if (ycMatch?.[1]) {
    const tag = `YC ${ycMatch[1].toUpperCase()}`;
    seen.add(tag.toLowerCase());
    credentials.push(tag);
    if (matchCredentialWithAlumniStatus(clauses, YC_COHORT_RE).isAlumni) alumniCreds.push(tag);
    else { activeCreds.push(tag); hasActiveTechAi = true; }
  }

  for (const rule of CREDENTIAL_RULES) {
    if (credentials.length >= 4) break;
    if (rule.label === 'Y Combinator' && ycMatch) continue;
    const hit = matchCredentialWithAlumniStatus(clauses, rule.re);
    if (!hit.matched) continue;
    if (rule.kind === 'vc_inst' && !hit.isAlumni) {
      const isOfficialAccount = rule.re.test(handle) || rule.re.test(cleanName);
      if (!isOfficialAccount && !ACTIVE_VC_ROLE_RE.test(hit.clauseText) && !hasStrictVcInvestorCue) continue;
    }
    const k = rule.label.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      credentials.push(rule.label);
      if (hit.isAlumni) alumniCreds.push(rule.label);
      else { activeCreds.push(rule.label); if (rule.kind === 'tech_ai') hasActiveTechAi = true; }
    }
  }

  if (credentials.length === 0) return null;
  const hasRoleCue = ELITE_ROLE_CUE_RE.test(haystack);
  if (followers < 2_500 && !hasRoleCue) return null;

  const isAlumniOnly = activeCreds.length === 0 && alumniCreds.length > 0;
  const followerBonus = followers >= 50_000 ? 10 : followers >= 10_000 ? 6 : followers >= 5_000 ? 3 : 0;
  const authorityScore = isAlumniOnly
    ? Math.max(60, Math.min(72, 60 + Math.min(6, alumniCreds.length * 3) + (hasRoleCue ? 3 : 0) + Math.min(4, followerBonus)))
    : Math.max(60, Math.min(95, 60 + Math.min(20, credentials.length * 6) + (hasRoleCue ? 5 : 0) + followerBonus));
  const credStr = credentials.join(' · ');
  const badgeZh = isAlumniOnly
    ? `前顶级机构/名企成员 (曾任 ${credStr})`
    : hasActiveTechAi ? `硅谷/AI 圈外大神 (${credStr})` : `圈外顶级 VC/机构 (${credStr})`;
  const badgeEn = isAlumniOnly
    ? `Ex-Institutional / Tech Alumni (ex-${credStr})`
    : hasActiveTechAi ? `Tech/AI Elite (${credStr})` : `External Institutional Elite (${credStr})`;

  return { handle, displayName, avatarUrl, followers, eliteKind: 'external_tech_vc_elite', authorityScore, badgeZh, badgeEn, credentials, bioExcerpt };
}

export function evaluateSustainableOfficialIcm(
  input: SustainableOfficialIcmInput,
): SustainableOfficialIcmResult {
  const handle = normHandle(input?.handle || '');
  const poolTier = String(input?.poolTier || '').trim().toLowerCase();
  const grade = String(input?.grade || '').trim().toUpperCase();
  if (!handle || !VALID_ICM_HANDLE_RE.test(handle) || poolTier === 'dropped' || grade === 'REJECT') {
    return { eligible: false, icmScore: 0, reasonZh: '无有效官方 X 账号或已拦截淘汰，不满足官方 ICM 准入条件' };
  }

  const tokenStatus = String(input?.tokenStatus || '').trim().toLowerCase();
  const ca = String(input?.contractAddress || '').trim();
  const cashtag = String(input?.cashtag || '').trim();
  const oneLiner = String(input?.oneLinerZh || '').trim();
  const isTokenIcm = tokenStatus === 'post_tge' || Boolean(ca) || Boolean(cashtag) || ICM_ORIENTED_RE.test(oneLiner);
  if (!isTokenIcm) {
    return { eligible: false, icmScore: 0, reasonZh: '缺少代币/ICM 特征（未挂 CA/Cashtag 且非 Post-TGE/ICM 定位）' };
  }

  const hasWeb = Boolean(String(input?.websiteUrl || '').trim());
  const hasGh = Boolean(String(input?.githubUrl || '').trim());
  const smartCount = Math.max(0, Math.floor(Number(input?.smartBackingCount || 0)));
  const eliteCount = Math.max(0, Math.floor(Number(input?.inboundEliteCount || 0)));
  const followers = Math.max(0, Number(input?.followers || 0) || 0);

  if (!hasWeb && !hasGh && smartCount < 2 && eliteCount < 1) {
    return { eligible: false, icmScore: 0, reasonZh: '缺乏持续建设与背书支撑（无官网/GitHub 且有效聪明钱或圈外大神不足）' };
  }

  const tokenPts = Math.min(18, (ca ? 14 : 0) + (cashtag ? 6 : 0) + (tokenStatus === 'post_tge' ? 4 : 0));
  const buildPts = (hasWeb ? 12 : 0) + (hasGh ? 12 : 0);
  const backingPts = Math.min(18, smartCount * 5) + Math.min(20, eliteCount * 10);
  const scalePts = followers >= 10_000 ? 8 : followers >= 3_000 ? 5 : followers >= 1_000 ? 2 : 0;
  const icmScore = Math.max(30, Math.min(100, 26 + tokenPts + buildPts + backingPts + scalePts));

  const reasons: string[] = [];
  if (ca || cashtag) reasons.push('具备明确官方代币/CA');
  if (hasWeb || hasGh) reasons.push(hasWeb && hasGh ? '官网与 GitHub 开源齐全' : hasGh ? '具备 GitHub 持续开发' : '具备独立官方站点');
  if (eliteCount >= 1) reasons.push(`获 ${eliteCount} 位圈外大神/高权反向关注`);
  if (smartCount >= 2) reasons.push(`获 ${smartCount} 位库内聪明钱背书`);

  return {
    eligible: true,
    icmScore,
    reasonZh: `官方可持续 ICM 标的（${icmScore} 分）：${reasons.slice(0, 3).join('，')}。`,
  };
}
