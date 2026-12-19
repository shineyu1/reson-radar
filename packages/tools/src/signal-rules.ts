import { normHandle } from './types.js';
import {
  APP_REFERRAL_GIVEAWAY_RE,
  DEFERRED_FUTURE_TEASER_RE,
  ENDED_STAGE_WIN_RE,
  EXPLICIT_NOW_LIVE_RE,
  GIVEAWAY_FARMING_RE,
  HIGH_PROFILE_BYPASS_EVENT_RE,
  HIGH_SNR_ACTION_RE,
  HIGH_SNR_AIRDROP_CLAIM_RE,
  HIGH_SNR_FLASH_WINDOW_RE,
  HIGH_SNR_GENESIS_MINT_RE,
  HIGH_SNR_PUBLIC_SALE_RE,
  LAUNCHPAD_PLATFORMS,
  MULTILINE_GIVEAWAY_HEAD_RE,
  MULTILINE_GIVEAWAY_TASK_PATTERNS,
  NEGATED_LAUNCH_RE,
  POSTPONED_LAUNCH_RE,
  PUBLIC_NON_BRAND_HOSTS,
  PUMP_METAPHOR_RE,
  PUMP_RUG_LINK_OR_HYPE_RE,
  PURE_HYPE_PHRASE_RE,
  SCAM_WARNING_BLOCK_RE,
  STRONG_BIO_RE,
  SUBSTANTIVE_FIRST_MOVER_RE,
  WATER_POST_RE,
} from './signal-rules-patterns.js';
import {
  detectPhishingClaimRisk,
  extractHostAndRoot,
  extractUrlsFromString,
} from './signal-phishing.js';

export * from './signal-rules-patterns.js';
export * from './signal-phishing.js';

export function matchHighSnrCategories(text: string): string[] {
  const s = String(text || '');
  const categories: string[] = [];
  if (HIGH_SNR_PUBLIC_SALE_RE.test(s)) categories.push('public_sale_ipo');
  if (HIGH_SNR_GENESIS_MINT_RE.test(s)) categories.push('genesis_mint_wl');
  if (HIGH_SNR_AIRDROP_CLAIM_RE.test(s)) categories.push('airdrop_checker_tge');
  if (HIGH_SNR_FLASH_WINDOW_RE.test(s)) categories.push('flash_window');
  return categories;
}

export function detectLaunchpadContext(text = '', urls: string[] = [], handles: string[] = []) {
  const s = String(text || '').toLowerCase();
  const normHandles = new Set((handles || []).map((h) => normHandle(h)).filter(Boolean));
  const urlHosts = (urls || []).map((u) => extractHostAndRoot(u));
  const matched = [];
  for (const lp of LAUNCHPAD_PLATFORMS) {
    let hit = lp.handles.some((h) => normHandles.has(h) || s.includes(`@${h}`));
    if (!hit) hit = urlHosts.some((uh) => lp.domains.includes(uh.host) || lp.domains.includes(uh.root));
    if (!hit) {
      if (lp.key === 'buidlpad' && /\bbuidlpad\b/i.test(s)) hit = true;
      else if (lp.key === 'echo_sonar' && /\b(?:sonar\s*by\s*echo|sonar\.echo|echo\.xyz|\bsonar\b)\b/i.test(s)) hit = true;
      else if (lp.key === 'legion' && /\b(?:legion\s*score|legion\.cc|legiondotcc)\b/i.test(s)) hit = true;
      else if (lp.key === 'kraken_launch' && /\bkraken\s*launch\b/i.test(s)) hit = true;
      else if (lp.key === 'kaito' && /\bkaito\s*(?:capital|studio|launchpad|katalyst)\b/i.test(s)) hit = true;
    }
    if (hit) matched.push(lp);
  }
  return matched;
}

export function detectLowSnrNoise(
  text = '',
  urls: string[] = [],
  opts: { hasOfficialPortal?: boolean } = {}
): { isNoise: boolean; reason: string; firstMoverProtected: boolean } {
  const raw = String(text || '').trim();
  if (!raw) return { isNoise: false, reason: '', firstMoverProtected: false };

  const allUrls = [...new Set([...(urls || []), ...extractUrlsFromString(raw)])];
  const launchpads = detectLaunchpadContext(raw, allUrls, []);
  const hasRealPortal =
    Boolean(opts.hasOfficialPortal) ||
    launchpads.length > 0 ||
    allUrls.some((u) => {
      const { host, root } = extractHostAndRoot(u);
      return Boolean(host && !PUBLIC_NON_BRAND_HOSTS.has(host) && !PUBLIC_NON_BRAND_HOSTS.has(root));
    });
  const hasFirstMoverSubstance = SUBSTANTIVE_FIRST_MOVER_RE.test(raw);

  if (APP_REFERRAL_GIVEAWAY_RE.test(raw) && !hasFirstMoverSubstance) return { isNoise: true, reason: 'app_referral_giveaway_spam', firstMoverProtected: false };
  if (GIVEAWAY_FARMING_RE.test(raw) && !hasFirstMoverSubstance) return { isNoise: true, reason: 'giveaway_farming_spam', firstMoverProtected: false };
  if (!hasFirstMoverSubstance && MULTILINE_GIVEAWAY_HEAD_RE.test(raw)) {
    let hits = 0;
    for (const pat of MULTILINE_GIVEAWAY_TASK_PATTERNS) {
      if (pat.test(raw)) hits++;
      if (hits >= 2) return { isNoise: true, reason: 'giveaway_wl_farming', firstMoverProtected: false };
    }
  }
  if (WATER_POST_RE.test(raw) && !hasRealPortal) return { isNoise: true, reason: 'water_post_no_portal', firstMoverProtected: false };
  const isPumpMetaphorOnFirstMover = PUMP_METAPHOR_RE.test(raw) && hasFirstMoverSubstance;
  if (PUMP_RUG_LINK_OR_HYPE_RE.test(raw) && launchpads.length === 0 && !isPumpMetaphorOnFirstMover) {
    return { isNoise: true, reason: 'pump_memecoin_rug', firstMoverProtected: false };
  }
  if (/\bbonding\s*curve\b/i.test(raw) && /\b(ape\s+now|100x|gem|dev\s+bought|pump\.fun)\b/i.test(raw) && !hasFirstMoverSubstance && launchpads.length === 0) {
    return { isNoise: true, reason: 'pump_memecoin_rug', firstMoverProtected: false };
  }
  const hasConcreteWindowOrRule =
    /\b(\d{1,2}:\d{2}|utc|bj|snapshot|kyc\s*open|claim\s*portal|eligibility\s*checker|community\s*sale|public\s*sale|pre-?deposit|genesis\s*mint|free\s*mint|fair\s*mint|ends?\s+in\s+\d+h|0x[a-fA-F0-9]{40})\b|北京时间|快照|公售|预存|资格查询|开放领取/i.test(raw);
  if (PURE_HYPE_PHRASE_RE.test(raw) && !hasRealPortal && !hasConcreteWindowOrRule && !hasFirstMoverSubstance) {
    return { isNoise: true, reason: 'pure_hype_or_hollow_points', firstMoverProtected: false };
  }
  return { isNoise: false, reason: '', firstMoverProtected: hasFirstMoverSubstance };
}

export function detectFlashWindow(text = '', opts: { eventTimeBj?: string; nowMs?: number } = {}) {
  const raw = String(text || '');
  const nowMs = opts.nowMs ?? Date.now();
  if (ENDED_STAGE_WIN_RE.test(raw)) return { isFlash: false, reason: '' };
  const mHours = raw.match(/\b(?:ends?\s+in|closes?\s+in|live\s+for|only|window)\s*(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)\b|(\d+(?:\.\d+)?)\s*小时内?(?:截止|结束|窗口)|限时\s*(\d+(?:\.\d+)?)\s*小时/i);
  if (mHours) {
    const hrs = Number(mHours[1] || mHours[3] || mHours[4] || 99);
    if (Number.isFinite(hrs) && hrs > 0 && hrs <= 6) return { isFlash: true, reason: `极短 ${hrs}h 闪电窗口` };
  }
  if (/\b(?:ends?\s+in|closes?\s+in)\s*(\d+)\s*(?:m|min|mins|minutes)\b|(\d+)\s*分钟内?(?:截止|结束)/i.test(raw)) {
    return { isFlash: true, reason: '极短分钟级闪电窗口' };
  }
  if (/\b(fcfs\s+while\s+supply\s+lasts|while\s+supply\s+lasts|first\s+come\s+first\s+served|limited\s+allocation\s+remaining)\b|先到先得|限量先到先得|剩余额度/i.test(raw)) {
    return { isFlash: true, reason: 'FCFS 限量先到先得' };
  }
  if (/\b(?:mint|kyc|sale|claim)\s+opens\s+at\s+\d{1,2}:\d{2}\s*(?:utc|bj|cst)?\b/i.test(raw)) {
    return { isFlash: true, reason: '明确整点开抢窗口' };
  }
  if (opts.eventTimeBj) {
    const mClock = String(opts.eventTimeBj).trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/);
    if (mClock) {
      const ms = Date.parse(`${mClock[1]}T${mClock[2]!.padStart(2, '0')}:${mClock[3]}:00+08:00`);
      if (Number.isFinite(ms)) {
        const hrsLeft = (ms - nowMs) / 3600000;
        if (hrsLeft >= -0.25 && hrsLeft <= 6) return { isFlash: true, reason: `≤6h 临近开打窗口(${mClock[1]} ${mClock[2]!.padStart(2, '0')}:${mClock[3]})` };
      }
    }
  }
  return { isFlash: false, reason: '' };
}

export function extractBioClues(bio = '') {
  const raw = String(bio || '').trim();
  if (!raw) return { hasClue: false, urls: [] as string[], ca: '', ticker: '', hasDate: false, hasActionKeyword: false };
  const urls = extractUrlsFromString(raw);
  const caMatch = raw.match(/\b0x[a-fA-F0-9]{40}\b/);
  const tickerMatch = raw.match(/\$[A-Z]{2,10}\b/);
  const hasDate = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b|\b\d{1,2}\/\d{1,2}\b|\d{1,2}月\d{1,2}日|\d{1,2}:\d{2}\s*utc/i.test(raw);
  const hasActionKeyword = STRONG_BIO_RE.test(raw);
  return { hasClue: Boolean(urls.length || caMatch || tickerMatch || hasDate || hasActionKeyword), urls, ca: caMatch ? caMatch[0] : '', ticker: tickerMatch ? tickerMatch[0] : '', hasDate, hasActionKeyword };
}

export function detectNegatedOrDeferredLaunch(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return { blocked: false, kind: '', isPostponed: false, isScamWarning: false, reason: '' };
  if (SCAM_WARNING_BLOCK_RE.test(raw)) return { blocked: true, kind: 'scam_warning', isPostponed: false, isScamWarning: true, reason: '反诈骗警示语境，0ms拦截' };
  if (NEGATED_LAUNCH_RE.test(raw)) return { blocked: true, kind: 'negated_launch', isPostponed: POSTPONED_LAUNCH_RE.test(raw), isScamWarning: false, reason: '否定词修饰，尚未开打' };
  if (POSTPONED_LAUNCH_RE.test(raw)) return { blocked: true, kind: 'postponed', isPostponed: true, isScamWarning: false, reason: '延期改期公告' };
  if (DEFERRED_FUTURE_TEASER_RE.test(raw) && !EXPLICIT_NOW_LIVE_RE.test(raw)) return { blocked: true, kind: 'deferred_soon', isPostponed: false, isScamWarning: false, reason: '未来预告词，尚未开打' };
  return { blocked: false, kind: '', isPostponed: false, isScamWarning: false, reason: '' };
}

export function assessTrackerTweet(
  text = '',
  urls: string[] = [],
  project: { handle?: string; website_url?: string; canonical_root_domain?: string } | null = null
) {
  const raw = String(text || '').trim();
  const allUrls = [...new Set([...(urls || []), ...extractUrlsFromString(raw)])];
  if (!raw) {
    return {
      matched: false, categories: [] as string[], launchpads: [] as string[], isFlashWindow: false, flashReason: '',
      isNoise: false, noiseReason: '', phishingRisk: false, phishingReasons: [] as string[], suspiciousUrls: [] as string[],
      negatedLaunch: false, negationKind: '', negationReason: '', isPostponed: false, isScamWarning: false,
    };
  }
  const negated = detectNegatedOrDeferredLaunch(raw);
  const phishing = detectPhishingClaimRisk(raw, allUrls, project);
  const noise = detectLowSnrNoise(raw, allUrls, { hasOfficialPortal: Boolean(project?.website_url) });
  const categories = matchHighSnrCategories(raw);
  const launchpads = detectLaunchpadContext(raw, allUrls, [project?.handle || '']);
  const flash = detectFlashWindow(raw);
  const rawMatched = Boolean(HIGH_SNR_ACTION_RE.test(raw) || categories.length > 0 || launchpads.length > 0 || flash.isFlash);
  const matched = negated.blocked && (negated.kind === 'negated_launch' || negated.kind === 'scam_warning') ? false : rawMatched;

  return {
    matched, categories, launchpads: launchpads.map((x) => x.name), isFlashWindow: flash.isFlash, flashReason: flash.reason,
    isNoise: noise.isNoise, noiseReason: noise.reason, phishingRisk: phishing.phishingRisk, phishingReasons: phishing.reasons,
    suspiciousUrls: phishing.suspiciousUrls, negatedLaunch: negated.blocked, negationKind: negated.kind,
    negationReason: negated.reason, isPostponed: negated.isPostponed, isScamWarning: negated.isScamWarning,
  };
}

const STRONG_PERSONAL_ZH_RE = /自由身的产品经理|产品经理|撸毛玩家|不专业撸毛|专业撸毛|职业撸毛|普通人|在币圈.{0,12}普通人|生活碎片|交易员|研究员|博主|个人号|个人观点|不构成投资建议/;
const STRONG_PERSONAL_EN_RE = /\b(full-?time\s+(?:crypto\s+|defi\s+|web3\s+)?trader|crypto\s+trader|airdrop\s+farmer|crypto\s+researcher|defi\s+researcher|web3\s+researcher|yapper|ambassador\s+(?:at\s+|for\s+|of\s+)?@|head\s+of\s+(?:[a-z0-9_.\s-]{0,28})?@|prev(?:iously)?:\s*(?:head|eng|engineer|lead|pm|product|founder|co-?founder|vp|director|research|@)|core\s+eng(?:ineer)?\s+(?:at\s+)?@|engineer\s+at\s+@|angel\s+investor|personal\s+account|views\s+are\s+my\s+own|nfa\s*[/|·]\s*dyor)\b/i;
const STRONG_EXEC_RESUME_RE = /(?:^|[\s|·•\-–—,;/])(?:co-?founder|founder|ceo|cto|cmo|coo|vp|head\s+of(?:\s+[a-z0-9_]+){0,3}|core\s+(?:eng|dev|contributor)|lead\s+(?:eng|dev)|dev\s+at|builder\s+at|building\s+at)\s*(?:at|of|for|:|-)?\s*@[a-z0-9_]{2,15}\b/i;
const FOUNDED_BY_GUARD_RE = /\b(?:founded|built|created|backed|incubated|powered|launched)\s+by\b/i;
const MEDIA_OUTLET_BIO_RE = /\b(real[-\s]?time\s+(?:curated\s+)?(?:market[\s-]+moving\s+)?headlines|breaking\s+(?:crypto\s+|web3\s+|market\s+)?news|24\/7\s+(?:crypto\s+|market\s+)?news|news\s+aggregator|news\s+wire|crypto\s+news\s+(?:outlet|feed|wire|media))\b|实时快讯|加密媒体|行业快讯|财经快讯|每日资讯/i;
const OFFICIAL_PROJECT_BIO_RE = /\b(official\s+(?:account|x|twitter|channel|page)|protocol|launchpad|marketplace|on-?chain|built\s+on\s+@|building\s+on\s+@|coming\s+soon(?:\s+to)?|mint(?:ing)?|testnet|mainnet|whitelist|allowlist|powered\s+by\s+\$)\b|官方(?:账号|推特|官推|协议|发射台|平台)/i;

export function detectPersonalOrMediaBio(profile: { handle?: string; bio?: string; description?: string } = {}) {
  const bio = String(profile.bio || profile.description || '').trim();
  if (!bio) return { isPersonal: false, kind: '' as '' | 'personal' | 'media', reason: '' };
  const zhMatch = bio.match(STRONG_PERSONAL_ZH_RE);
  if (zhMatch) return { isPersonal: true, kind: 'personal' as const, reason: `命中中文个人号特征(${zhMatch[0]})` };
  const enMatch = bio.match(STRONG_PERSONAL_EN_RE);
  if (enMatch) return { isPersonal: true, kind: 'personal' as const, reason: `命中英文个人身份特征(${enMatch[0]})` };
  if (STRONG_EXEC_RESUME_RE.test(bio) && !FOUNDED_BY_GUARD_RE.test(bio)) {
    const m = bio.match(STRONG_EXEC_RESUME_RE);
    return { isPersonal: true, kind: 'personal' as const, reason: `命中个人高管/开发者履历(${String(m?.[0] || '').trim()})` };
  }
  const mediaMatch = bio.match(MEDIA_OUTLET_BIO_RE);
  if (mediaMatch && !/\bofficial\s+account\b|\b(?:protocol|launchpad|marketplace|testnet|mainnet|whitelist|mint(?:ing)?)\b/i.test(bio)) {
    return { isPersonal: true, kind: 'media' as const, reason: `命中纯资讯媒体号特征(${mediaMatch[0]})` };
  }
  if (OFFICIAL_PROJECT_BIO_RE.test(bio)) return { isPersonal: false, kind: '' as const, reason: '' };
  return { isPersonal: false, kind: '' as const, reason: '' };
}

export function evaluateHighProfileEventBypass(params: {
  handle?: string;
  profile?: { website?: string; bio?: string; followers?: number } | null;
  sig?: { hasManualSignal?: boolean; cleanSACount?: number; cleanSeedCount?: number; bestExtractedUrl?: string; contextSnippets?: string[] };
  ownTweets?: Array<{ createdAt?: string; text?: string; urls?: string[] }>;
  isHardInfra?: boolean;
  nowMs?: number;
}) {
  const h = normHandle(params.handle || '');
  if (params.isHardInfra) return { bypass: false, reason: 'hard_infra_blocked', categories: [] as string[], launchpads: [] as string[] };
  const sig = params.sig || {};
  const hasBacking = Boolean(sig.hasManualSignal) || Number(sig.cleanSACount || 0) >= 1 || Number(sig.cleanSeedCount || 0) >= 2;
  if (!hasBacking) return { bypass: false, reason: 'no_valid_smart_backing', categories: [] as string[], launchpads: [] as string[] };

  const cutoff7d = (params.nowMs ?? Date.now()) - 7 * 86400_000;
  const recentTexts: string[] = [];
  const allUrls: string[] = [];
  if (params.profile?.website) allUrls.push(params.profile.website);
  if (sig.bestExtractedUrl) allUrls.push(sig.bestExtractedUrl);
  for (const tw of params.ownTweets || []) {
    const ms = Date.parse(tw.createdAt || '');
    if (!Number.isFinite(ms) || ms >= cutoff7d) {
      if (tw.text) recentTexts.push(tw.text);
      for (const u of tw.urls || []) allUrls.push(u);
    }
  }
  const combined = [...(sig.contextSnippets || []), ...recentTexts, params.profile?.bio || ''].filter(Boolean).join('\n');
  if (!combined.trim()) return { bypass: false, reason: 'no_event_context', categories: [] as string[], launchpads: [] as string[] };

  const phishing = detectPhishingClaimRisk(combined, allUrls, { handle: h, website_url: params.profile?.website });
  if (phishing.phishingRisk) return { bypass: false, reason: `phishing_blocked:${phishing.reasons[0] || ''}`, categories: [] as string[], launchpads: [] as string[] };

  const launchpads = detectLaunchpadContext(combined, allUrls, [h]);
  if (!HIGH_PROFILE_BYPASS_EVENT_RE.test(combined) && launchpads.length === 0) {
    return { bypass: false, reason: 'routine_chatter_no_event', categories: [] as string[], launchpads: [] as string[] };
  }
  const noise = detectLowSnrNoise(combined, allUrls, { hasOfficialPortal: Boolean(params.profile?.website) });
  if (noise.isNoise) return { bypass: false, reason: `noise_blocked:${noise.reason}`, categories: [] as string[], launchpads: [] as string[] };

  const categories = matchHighSnrCategories(combined);
  return { bypass: true, reason: `event_bypass:${categories.join('+') || 'launchpad'}`, categories, launchpads: launchpads.map((x) => x.name) };
}
