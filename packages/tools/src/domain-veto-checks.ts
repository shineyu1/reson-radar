import { safeJsonParse } from './types.js';

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.cn', 'net.cn', 'org.cn', 'gov.cn',
  'com.au', 'net.au', 'org.au', 'co.jp', 'or.jp', 'ne.jp', 'co.kr', 'or.kr',
  'com.sg', 'com.hk', 'com.tw', 'com.br', 'com.tr', 'com.mx',
]);

const EXCLUDED_SOCIAL_AND_SHORTLINK_DOMAINS = new Set([
  't.me', 'telegram.me', 'telegram.org', 'discord.gg', 'discord.com', 'discordapp.com',
  'x.com', 'twitter.com', 'mobile.twitter.com', 'linktr.ee', 'link3.to', 'bio.link',
  'beacons.ai', 'bit.ly', 'tinyurl.com', 't.co', 'ow.ly', 'goo.gl', 'cutt.ly', 'rb.gy',
  'forms.gle', 'docs.google.com', 'drive.google.com', 'medium.com', 'mirror.xyz',
  'paragraph.xyz', 'substack.com', 'github.com', 'gitlab.com', 'notion.so', 'notion.site',
  'galxe.com', 'zealy.io', 'guild.xyz', 'intract.io', 'layer3.xyz', 'taskon.xyz',
  'youtube.com', 'youtu.be', 'instagram.com', 'linkedin.com', 'facebook.com', 'reddit.com',
]);

const DOMAIN_LOCK_AGE_MS = 72 * 3600 * 1000;
const AUTHORITATIVE_DOMAIN_REF_RE =
  /rootdata|defillama|cryptorank|coingecko|coinmarketcap|chain_official|launchpad|exchange_announcement|tier1_vc_wire|official|官方|权威|核验|交叉/i;
const BARE_DOMAIN_IN_BIO_RE =
  /(?<![@/\w.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|xyz|network|finance|fi|app|ai|gg|co|dev|tech|protocol|exchange|market|money|trade|dao|fund|labs|games|art|club|me|so|to|sh|vc|cc|info|pro|cloud|site|online|world|fun|wtf|eth)\b/gi;

function parseTimestampMs(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return NaN;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw < 1e12 ? raw * 1000 : raw;
  const s = String(raw).trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
    const ms = Date.parse(`${s.replace(/\s+/, 'T')}Z`);
    if (Number.isFinite(ms)) return ms;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : NaN;
}

export function extractRootDomain(rawUrl: unknown): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  let hostname = '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    hostname = String(u.hostname || '').toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
  if (!hostname || !hostname.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname === 'localhost') return '';
  const parts = hostname.split('.').filter(Boolean);
  if (parts.length < 2) return '';
  const lastTwo = parts.slice(-2).join('.');
  const rootDomain = MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3 ? parts.slice(-3).join('.') : lastTwo;
  if (EXCLUDED_SOCIAL_AND_SHORTLINK_DOMAINS.has(hostname) || EXCLUDED_SOCIAL_AND_SHORTLINK_DOMAINS.has(rootDomain)) return '';
  return rootDomain;
}

export interface DomainVerificationResult {
  canonical_root_domain: string | null;
  current_url: string | null;
  current_root_domain: string | null;
  status: 'verified' | 'unverified' | 'changed_alert' | 'none';
  sources: string[];
  previous_root_domain: string | null;
  changed_at: string | null;
}

function extractRootDomainsFromProfile(project: Record<string, unknown>, prof: Record<string, unknown>): Set<string> {
  const roots = new Set<string>();
  const add = (val: unknown) => {
    const r = extractRootDomain(val);
    if (r) roots.add(r);
  };
  add(project.bio_url);
  add(prof.website);
  add(prof.website_url);
  add(prof.url);
  add(prof.profile_url);
  if (Array.isArray(prof.urls)) {
    for (const u of prof.urls) {
      if (typeof u === 'string') add(u);
      else if (u && typeof u === 'object') {
        const obj = u as Record<string, unknown>;
        add(obj.expanded_url ?? obj.url ?? obj.display_url);
      }
    }
  }
  const bioText = [project.bio, prof.bio, prof.description].filter(Boolean).join(' ');
  if (bioText) {
    for (const m of bioText.match(/https?:\/\/[^\s)）\]】>,"'`]+/gi) || []) add(m);
    for (const m of bioText.match(BARE_DOMAIN_IN_BIO_RE) || []) add(m);
  }
  return roots;
}

export function deriveDomainVerification(
  project: Record<string, unknown> = {},
  opts: {
    nowMs?: number;
    endorsers?: Array<Record<string, unknown>>;
    signals?: Array<Record<string, unknown>>;
    profileChanges?: Array<Record<string, unknown>>;
  } = {}
): DomainVerificationResult {
  const clockMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const persisted = safeJsonParse<Record<string, unknown>>(project.domain_verification_json, {});
  const prof = safeJsonParse<Record<string, unknown>>(project.profile_json, {});

  const explicitWebsiteUrl = String(project.website_url || '').trim();
  const persistedUrl = String(persisted.current_url || '').trim();
  const profileWebsiteUrl = String(project.bio_url || prof.website || prof.website_url || prof.url || prof.profile_url || '').trim();

  const currentUrl = explicitWebsiteUrl || persistedUrl || profileWebsiteUrl;
  const currentRoot = extractRootDomain(currentUrl);
  const websiteRoot = extractRootDomain(explicitWebsiteUrl || persistedUrl);
  const lockedCanonical = String(project.canonical_root_domain || persisted.canonical_root_domain || '').trim().toLowerCase();

  const sources: string[] = Array.isArray(persisted.sources) ? persisted.sources.map(String) : [];
  if (websiteRoot && !sources.includes('website_url')) sources.push('website_url');
  else if (!websiteRoot && currentRoot && !sources.includes('x_profile')) sources.push('x_profile');

  const targetRoot = lockedCanonical || websiteRoot || currentRoot;
  const matchedByXProfile = Boolean(targetRoot && (websiteRoot || lockedCanonical) && extractRootDomainsFromProfile(project, prof).has(targetRoot));
  if (matchedByXProfile && !sources.includes('x_bio')) sources.push('x_bio');

  if (String(persisted.status || '').toLowerCase() === 'changed_alert') {
    return {
      canonical_root_domain: lockedCanonical || String(persisted.previous_root_domain || '') || currentRoot || null,
      current_url: currentUrl || null,
      current_root_domain: currentRoot || null,
      status: 'changed_alert',
      sources,
      previous_root_domain: String(persisted.previous_root_domain || lockedCanonical || '') || null,
      changed_at: String(persisted.changed_at || new Date(clockMs).toISOString()),
    };
  }

  if (lockedCanonical && currentRoot && currentRoot !== lockedCanonical) {
    return {
      canonical_root_domain: lockedCanonical,
      current_url: currentUrl || null,
      current_root_domain: currentRoot,
      status: 'changed_alert',
      sources,
      previous_root_domain: lockedCanonical,
      changed_at: new Date(clockMs).toISOString(),
    };
  }

  let hasMutation = Boolean(persisted.changed_at || persisted.previous_root_domain || Number(persisted.domain_change_count || 0) > 0);
  let mutatedFromRoot: string | null = null;
  let mutatedAt: string | null = null;
  for (const ch of opts.profileChanges || []) {
    const fn = String(ch?.field_name || '').toLowerCase();
    if (fn !== 'website' && fn !== 'website_url') continue;
    const oldRoot = extractRootDomain(ch?.old_val ?? ch?.old_value);
    const newRoot = extractRootDomain(ch?.new_val ?? ch?.new_value);
    if (oldRoot && newRoot && oldRoot !== newRoot) {
      hasMutation = true;
      mutatedFromRoot = oldRoot;
      mutatedAt = ch?.detected_at ? String(ch.detected_at) : null;
      break;
    }
  }
  if (mutatedFromRoot && currentRoot && currentRoot !== mutatedFromRoot) {
    return {
      canonical_root_domain: lockedCanonical || mutatedFromRoot,
      current_url: currentUrl || null,
      current_root_domain: currentRoot,
      status: 'changed_alert',
      sources: Array.from(new Set([...sources, 'profile_change_mutation'])),
      previous_root_domain: mutatedFromRoot,
      changed_at: mutatedAt || new Date(clockMs).toISOString(),
    };
  }

  let matchedAuth = Boolean(
    String(persisted.status || '').toLowerCase() === 'verified' ||
      persisted.authoritative_verified === true ||
      AUTHORITATIVE_DOMAIN_REF_RE.test(String(project.verified_source || ''))
  );
  if (!matchedAuth) {
    matchedAuth = (opts.endorsers || []).some((e) => {
      const et = String(e?.entity_type || '').toLowerCase();
      return et === 'chain_official' || et === 'launchpad_exchange' || AUTHORITATIVE_DOMAIN_REF_RE.test(`${e?.source_type || ''} ${e?.source || ''} ${e?.cluster_tag || ''}`);
    });
  }
  if (!matchedAuth) {
    matchedAuth = (opts.signals || []).some((s) => {
      const et = String(s?.seed_entity_type || '').toLowerCase();
      return et === 'chain_official' || et === 'launchpad_exchange' || AUTHORITATIVE_DOMAIN_REF_RE.test(`${s?.channel || ''} ${s?.source || ''} ${s?.source_type || ''}`);
    });
  }
  if (matchedAuth && targetRoot && !sources.includes('authoritative_ref')) sources.push('authoritative_ref');

  const firstSeenMs = parseTimestampMs(project.first_seen_at || project.created_at || persisted.first_seen_at);
  const matched72h = Boolean(targetRoot && !hasMutation && Number.isFinite(firstSeenMs) && clockMs - firstSeenMs >= DOMAIN_LOCK_AGE_MS);
  if (matched72h && !sources.includes('first_seen_72h_lock')) sources.push('first_seen_72h_lock');

  if (lockedCanonical || currentRoot) {
    const verified = (lockedCanonical ? persisted.status !== 'unverified' : false) || matchedByXProfile || matchedAuth || matched72h || sources.length >= 2;
    return {
      canonical_root_domain: lockedCanonical || currentRoot,
      current_url: currentUrl || null,
      current_root_domain: currentRoot || lockedCanonical,
      status: verified ? 'verified' : 'unverified',
      sources: sources.length > 0 ? sources : lockedCanonical ? ['canonical_lock'] : [],
      previous_root_domain: null,
      changed_at: null,
    };
  }

  return { canonical_root_domain: null, current_url: currentUrl || null, current_root_domain: null, status: 'none', sources: [], previous_root_domain: null, changed_at: null };
}

export const VETO_BADGE_DEFINITIONS = [
  {
    key: 'kyc_required', priority: 1, label_zh: '需 KYC', label_en: 'KYC Required',
    yesRe: /\b(kyc\s*(?:required|mandatory|needed|verification)|must\s+complete\s+kyc|passport\s+verification|identity\s+verification)\b|需(?:要)?\s*kyc|强制\s*kyc|必须\s*kyc|实名认证|身份认证/i,
    noRe: /\b(no\s+kyc|kyc[- ]?free|without\s+kyc)\b|无需\s*kyc|免\s*kyc|不用\s*kyc/i,
  },
  {
    key: 'lockup_required', priority: 2, label_zh: '需锁仓', label_en: 'Lockup Required',
    yesRe: /\b(lock[\s-]?up|locked\s+for\s+\d+|vesting\s+period|cliff|stake\s+and\s+lock|cannot\s+withdraw\s+until)\b|锁仓|锁定\s*\d+\s*[天月周]|质押锁定|不可提前赎回|解锁周期/i,
    noRe: /\b(no\s+lock[\s-]?up|unlock\s+anytime|instant\s+withdraw|100%\s+unlocked)\b|无锁仓|随时赎回|随时提现|TGE\s*100%\s*解锁/i,
  },
  {
    key: 'fcfs_limited', priority: 3, label_zh: 'FCFS / 限量抢', label_en: 'FCFS / Limited Cap',
    yesRe: /\b(fcfs|first[\s-]?come[\s-]?first[\s-]?served|limited\s+(?:spots|cap|supply|slots)|hard\s*cap|capped\s+at)\b|先到先得|限量\s*\d+|名额有限|抢购|硬顶/i,
    noRe: /\b(guaranteed\s+allocation|unlimited\s+supply|no\s+cap)\b|保底额度|不限量|无名额上限/i,
  },
  {
    key: 'geo_restricted', priority: 4, label_zh: '地区限制', label_en: 'Geo Restricted',
    yesRe: /\b(geo[- ]?restrict(?:ed|ion)|us\s+persons?\s+(?:excluded|restricted|prohibited)|not\s+available\s+in\s+(?:the\s+)?(?:us|usa|china)|vpn\s+required|restricted\s+jurisdictions?)\b|地区限制|限制地区|禁止(?:中国|美国|大陆)|不支持(?:中国|美国)|需梯子|IP\s*限制/i,
    noRe: /\b(global\s+access|no\s+geo[- ]?restriction|open\s+worldwide)\b|无地区限制|全球开放/i,
  },
] as const;

export type VetoBadgeState = 'yes' | 'no' | 'unknown';

function normalizeBadgeState(val: unknown): VetoBadgeState {
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'yes' || s === 'true' || s === '1' || s === 'required') return 'yes';
  if (s === 'no' || s === 'false' || s === '0' || s === 'none') return 'no';
  return 'unknown';
}

export function deriveVetoBadges(project: Record<string, unknown> = {}, opts: { lang?: 'zh' | 'en' } = {}) {
  const lang = opts.lang || 'zh';
  const persisted = safeJsonParse<Record<string, unknown>>(project.veto_badges_json, {});
  const structured = safeJsonParse<Record<string, unknown>>(project.structured_zh_json, {});
  const structuredBadges = (structured.veto_badges && typeof structured.veto_badges === 'object' ? structured.veto_badges : {}) as Record<string, unknown>;
  const enObj = safeJsonParse<Record<string, unknown>>(project.i18n_en_json, {});
  const enVetoEvidences = (enObj.veto_evidences && typeof enObj.veto_evidences === 'object' ? enObj.veto_evidences : {}) as Record<string, unknown>;
  const costObj = safeJsonParse<Record<string, unknown>>(project.cost_breakdown_json, {});

  const fallbackCorpus = [project.how_to_play, project.one_liner, project.risk_note, costObj.detail_zh, costObj.label_zh, costObj.note, structured.risk_summary, structured.how_to_play_summary]
    .filter(Boolean)
    .join(' \n ');

  const allItems = VETO_BADGE_DEFINITIONS.map((def) => {
    const rawEntry = persisted[def.key] ?? structuredBadges[def.key] ?? null;
    let state: VetoBadgeState = 'unknown';
    let evidenceZh = '';
    let evidenceEn = '';

    if (rawEntry && typeof rawEntry === 'object') {
      const entry = rawEntry as Record<string, unknown>;
      state = normalizeBadgeState(entry.state ?? entry.value);
      evidenceZh = String(entry.evidence_zh || entry.evidence || '').trim().slice(0, 120);
      evidenceEn = String(entry.evidence_en || enVetoEvidences[def.key] || '').trim().slice(0, 120);
    } else if (rawEntry !== null && rawEntry !== undefined && rawEntry !== '') {
      state = normalizeBadgeState(rawEntry);
    }

    if (state === 'unknown' && fallbackCorpus) {
      if (def.noRe.test(fallbackCorpus)) state = 'no';
      else {
        const m = fallbackCorpus.match(def.yesRe);
        if (m) {
          state = 'yes';
          evidenceZh = evidenceZh || `命中规则文本：${String(m[0]).slice(0, 48)}`;
        }
      }
    }
    if (!evidenceEn && enVetoEvidences[def.key]) evidenceEn = String(enVetoEvidences[def.key]).trim().slice(0, 120);

    return {
      key: def.key, code: def.key, state, label_zh: def.label_zh, label_en: def.label_en,
      label: lang === 'en' ? def.label_en : def.label_zh,
      evidence_zh: evidenceZh, evidence_en: evidenceEn || evidenceZh,
      evidence: lang === 'en' ? evidenceEn || evidenceZh : evidenceZh,
    };
  });

  const activeYes = allItems.filter((item) => item.state === 'yes');
  return { all: allItems, list_top2: activeYes.slice(0, 2), overflow_count: Math.max(0, activeYes.length - 2), active_count: activeYes.length };
}
