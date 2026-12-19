import { INFRA_HANDLES } from '@reson/core';
import { TIER_1_VC_HANDLE_SET, detectPromptInjection } from './security-sanitizer.js';

export type TeamMemberRole =
  | 'founder'
  | 'co_founder'
  | 'core_dev'
  | 'operator'
  | 'advisor'
  | 'creator_studio';

export const ROLE_LABELS: Readonly<Record<TeamMemberRole, { zh: string; en: string; priority: number }>> = {
  founder: { zh: '创始人', en: 'Founder', priority: 6 },
  co_founder: { zh: '联合创始人', en: 'Co-Founder', priority: 5 },
  core_dev: { zh: '核心开发', en: 'Core Dev', priority: 4 },
  operator: { zh: '运营/增长', en: 'Operator / BD', priority: 3 },
  advisor: { zh: '顾问', en: 'Advisor', priority: 2 },
  creator_studio: { zh: '出品团队', en: 'Creator Studio', priority: 1 },
};

export const EXCLUDED_NON_PERSON_HANDLES = new Set<string>([
  ...INFRA_HANDLES,
  ...TIER_1_VC_HANDLE_SET,
  'monad', 'monad_xyz', 'megaeth', 'megaeth_labs', 'berachain', 'bnbchain', 'sui', 'suinetwork',
  'aptos', 'scroll_zkp', 'zksync', 'linea', 'starknet', 'blast', 'inkonchain', 'abstractchain',
  'enter_elysium', 'robinhoodapp', 'hyperliquidx', 'buidlpad', 'echodotxyz', 'legiondotcc',
  'kaitoai', 'certik', 'peckshield', 'trailofbits', 'openzeppelin', 'halbornsecurity',
  'slowmist_team', 'spearbitdao', 'cantinaxyz', 'sherlockdefi', 'code4rena', 'immunefi',
]);

export const EXCLUDED_ENTITY_TYPES = new Set([
  'vc_fund',
  'chain_official',
  'launchpad_exchange',
  'media',
  'exchange',
]);

export const PROJECT_NEGATIVE_PREFIX_RE =
  /(?:\b(?:backed\s+by|invested\s+(?:in\s+)?by|led\s+by|funded\s+by|live\s+on|built\s+on|building\s+on|deployed\s+on|powered\s+by|launching\s+on|running\s+on|settled\s+on|partner(?:ing|ed|ship)?\s+with|in\s+partnership\s+with|collaborat(?:ing|ion)\s+with|audit(?:ed)?\s+by|secured\s+by|incubated\s+by|supported\s+by|integrat(?:ed|ing)\s+with|available\s+on|listed\s+on|on)|(?:投资|领投|背书|审计|合作|部署在|基于|上线于|由[^，。]{0,12}投资))\s*(?:@[a-z0-9_]{1,30}\s*(?:,|&|\band\b|、)\s*)*$/i;

export const BIO_DISCLAIMER_RE =
  /\b(?:not\s+affiliated|unaffiliated|unofficial|fan\s+(?:account|page|club)|community[- ]?run|parody|news\s+(?:account|page|feed)|window\s+to|ambassador|supporting|gamer|player|collector|enjoyer|holder|maxi|bullish\s+on|farming)\b|非官方|非关联|粉丝号|爱好者|社区自发|社区大使|玩家/i;

export const BIO_CHAIN_OR_INVESTOR_PREFIX_RE =
  /\b(?:built\s+on|building\s+on|live\s+on|deployed\s+on|trading\s+on|investing\s+in|investor\s+(?:at|in)|backed|on)\s+$/i;

export const ROLE_PATTERNS: ReadonlyArray<{ role: TeamMemberRole; re: RegExp }> = [
  { role: 'co_founder', re: /\bco[- ]?founders?\b|联合创始人|联创/i },
  { role: 'founder', re: /\b(?:founded\s+by|founders?|ceo)\b|创始人/i },
  {
    role: 'core_dev',
    re: /\b(?:cto|core\s+(?:dev|devs|eng|engineer|engineers|contributor)|lead\s+(?:dev|eng|engineer)|protocol\s+(?:dev|eng)|smart\s+contract\s+dev|engineer|dev(?:eloper)?)\b|核心开发|核心技术|主程|技术负责|开发/i,
  },
  { role: 'advisor', re: /\badvisors?\b|顾问/i },
  {
    role: 'operator',
    re: /\b(?:coo|cmo|head\s+of(?:\s+[a-z0-9_]+){0,3}|bd\b|business\s+dev(?:elopment)?|ops\b|operations|growth|marketing|community\s+(?:lead|manager)|mod\b|intern\b|lead\b)\b|运营|商务|增长|市场/i,
  },
  {
    role: 'creator_studio',
    re: /\b(?:built\s+by|created\s+by|creators?\s+of|developed\s+by|crafted\s+by|made\s+by|core\s+team|team\s+behind|by)\b|出品|打造|核心团队/i,
  },
];

export const PERSON_BIO_TEAM_ROLE_RE =
  /\b(?:co[- ]?founders?|founders?|ceo|cto|coo|cmo|building|core(?:\s+(?:dev|eng|team|contributor))?|lead|dev(?:eloper)?|engineer|bd|ops|operations|growth|marketing|mod|intern|advisor|creator)\b|创始人|联创|联合创始人|核心|开发|运营|商务|顾问/i;

export function classifyRoleFromText(text: string): TeamMemberRole | null {
  for (const { role, re } of ROLE_PATTERNS) {
    if (re.test(text)) return role;
  }
  return null;
}

export function classifyRoleForPersonBio(clause: string): TeamMemberRole | null {
  const role = classifyRoleFromText(clause);
  if (role) return role;
  if (/\bbuilding\b/i.test(clause)) return 'core_dev';
  if (/\bcreator\b/i.test(clause)) return 'creator_studio';
  return null;
}

export function sanitizeTeamBioText(rawBio: string): { text: string; poisoned: boolean } {
  const clean = String(rawBio || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { text: '', poisoned: false };
  if (detectPromptInjection(clean).autoScamVerdict) {
    return { text: '[PROMPT_INJECTION_STRIPPED]', poisoned: true };
  }
  return { text: clean.slice(0, 240), poisoned: false };
}

export function isExcludedTeamHandle(handle: string, projectHandle: string): boolean {
  return !handle || handle === projectHandle || EXCLUDED_NON_PERSON_HANDLES.has(handle);
}

export function splitBioClauses(text: string): string[] {
  return String(text || '')
    .split(/(?:\r?\n|[|•·;。！？!?]|\.\s+)/)
    .map((c) => c.trim())
    .filter(Boolean);
}
