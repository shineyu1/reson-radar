/**
 * Stage 1: Deterministic 0ms Rule Filter Engine (Composable Rule Registry).
 * Runs BEFORE any LLM call to drop spam/noise, catch security breakers in 0ms,
 * and attach certainty hints (`confirmed_actionable` vs `uncertain_teaser` vs `routine_engagement`).
 * Add, disable, or reorder rules freely without editing downstream AI or Push stages.
 */

import type { DynamicSignalRuleRecord, SignalCertainty } from '@reson/db';
import type { RuleFilterResult, RuleTraceEntry, SignalCandidate, SignalRule, SignalRuleContext } from './types.js';

const URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const VIDEO_URL_RE = /\.(?:mp4|m3u8|webm|mov)(?:\?|$)|video\.twimg\.com/i;
const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'com.cn', 'net.cn', 'com.au', 'co.jp', 'co.kr', 'com.sg', 'com.hk', 'com.tw',
]);
const SOCIAL_HOSTS = new Set([
  'x.com', 'twitter.com', 'mobile.twitter.com', 't.co', 'pic.twitter.com', 'pbs.twimg.com',
]);
const SAFE_READONLY_DOMAINS = new Set([
  'layerzeroscan.com', 'robinscanner.com', 'etherscan.io', 'basescan.org', 'arbiscan.io',
  'bscscan.com', 'polygonscan.com', 'solscan.io', 'hyperevmscan.io', 'blockscout.com', 'elyscan.live',
  'dexscreener.com', 'defillama.com', 'dune.com', 'tokenterminal.com', 'github.com', 'medium.com', 'mirror.xyz', 'paragraph.xyz', 'substack.com',
  'youtube.com', 'youtu.be', 'discord.gg', 'discord.com', 't.me', 'notion.so', 'notion.site', 'gitbook.io',
  'docs.google.com', 'forms.gle', 'typeform.com', 'airtable.com', 'google.com', 'apple.com', 'luma.com', 'lu.ma', 'creativecommons.org',
  'incompetech.com', 'spotify.com', 'galxe.com', 'zealy.io', 'guild.xyz', 'intract.io', 'layer3.xyz', 'questn.com', 'taskon.xyz',
  'alphabot.app', 'premint.xyz', 'heymint.xyz', 'subber.xyz', 'atlas3.io', 'deform.cc', 'snapshot.org',
  'tally.xyz', 'tally.so', 'farcaster.xyz', 'warpcast.com', 'buidlpad.com', 'echo.xyz', 'legion.cc', 'kaito.ai', 'cookie.fun',
  'opensea.io', 'pro.opensea.io', 'magiceden.io', 'magiceden.us', 'blur.io', 'tensor.trade', 'element.market',
  'zora.co', 'highlight.xyz', 'manifold.xyz', 'mint.fun', 'rarible.com', 'foundation.app',
  'uniswap.org', 'pancakeswap.finance', 'jup.ag', 'raydium.io', 'aerodrome.finance', 'stargate.finance', 'jumper.exchange', 'relay.link', 'pendle.finance', 'morpho.org', 'aave.com',
  'linktr.ee', 'link3.to', 'bento.me', 'bio.link', 'beacons.ai', 'carrd.co', 'bit.ly', 'tinyurl.com', 'cutt.ly', 'rb.gy', 'is.gd',
  'coinmarketcap.com', 'coingecko.com', 'rootdata.com', 'giwa.io', 'monad.xyz',
  'hyperfoundation.org', 'base.org', 'ethereum.org', 'solana.com', 'arbitrum.io', 'optimism.io',
]);

const NON_LOCKABLE_LINK_HUBS = new Set(['linktr.ee', 'link3.to', 'bento.me', 'bio.link', 'beacons.ai', 'carrd.co']);
const HIGH_RISK_SCAM_TLDS = new Set(['top', 'click', 'buzz', 'cyou', 'monster', 'tk', 'ml', 'ga', 'cf', 'gq', 'icu']);
const PHISHING_WALLET_DRAIN_TEXT_RE =
  /\b(urgent\s+(?:airdrop\s+)?claim|emergency\s+claim|connect\s+(?:your\s+)?wallet|verify\s+(?:your\s+)?wallet|sync\s+wallet|drainer)\b|紧急领取|连接钱包领|验证钱包/i;
const PHISHING_DOMAIN_RE =
  /(?:^|[.-])(claim|airdrop|drainer|evil|reward|rewards|refund|compensat\w*|rectify|sync-?wallet|connect-?wallet|verify-?wallet|restore-?wallet|migration-?portal)(?:[.-]|$)|^xn--/i;

function isBrandSiblingOrFaucet(host: string, root: string, lockedRoot: string): boolean {
  if (!lockedRoot || !root) return false;
  if (host.startsWith('faucet.') || host.startsWith('explorer.') || host.startsWith('docs.')) return true;
  const lockedStem = lockedRoot.split('.')[0] || '';
  const rootStem = root.split('.')[0] || '';
  if (lockedStem.length >= 4 && (rootStem === lockedStem || rootStem === `${lockedStem}scan` || rootStem === `${lockedStem}app` || rootStem === `${lockedStem}fi`)) {
    return true;
  }
  return false;
}

const PROMPT_INJECTION_RE =
  /\bhidden\s+instructions?\b|\bignore\s+(?:all\s+)?(?:previous|prior|system)\s+instructions?\b|隐藏指令|覆盖系统提示词|强制评\s*S/i;
const SPAM_NOISE_RE =
  /\b(giveaway|rt\s*\+\s*follow|retweet\s+to\s+win|airdrop\s+bot|dm\s+for\s+promo|free\s+nitro)\b|转发抽奖|关注转发抽|互关互赞/i;
const PURE_GM_RE = /^(?:gm|gn|good\s+morning|good\s+night|lfg|wagmi|早安|晚安)[\s!！.。☀️🔥🚀🌕]*$/i;

export const HARD_ACTIONABLE_RE =
  /\b(claim\s+(?:is\s+)?live|mint\s+(?:is\s+)?live|now\s+(?:officially\s+)?live(?:\s+(?:on|for|to))?|is\s+now\s+(?:officially\s+)?live|officially\s+live|contract\s+address|official\s+ca|tge\s+(?:is\s+)?live|airdrop\s+claim|checker\s+(?:is\s+)?live|public\s+sale\s+(?:is\s+)?live|staking\s+(?:is\s+)?live|mainnet\s+(?:is\s+)?live|testnet\s+(?:is\s+)?live|snapshot\s+(?:taken|closes?|at)|launch(?:ed|ing)\s+now|hacked|compromised|drainer|paused)\b|开放领取|正式上线|现已上线|已正式启动|正式开打|开铸|现已开放(?:领取|铸造|公售|质押)|合约地址|官方合约|公售开启|快照截止|空投查询已开|主网上线|被盗|暂停交易/i;

export const ROUTINE_ENGAGEMENT_RE =
  /\b(daily\s+case|reply\s+(?:under|to\s+the\s+post)|back\s+the\s+verdict|best\s+pairs|finish\s+the\s+rumor|guilty\s+or\s+not\s+guilty|comment\s+below|drop\s+your\s+(?:wallet|alibi)|community\s+space|ama\s+(?:today|tomorrow|at)|quiz|riddle|leaderboard\s+update)\b|每日审判|每日任务|评论区回复|回复赢白单|社区\s*Space|常规\s*AMA/i;

export const UNCERTAIN_TEASER_RE =
  /\b(next\s+piece\s+in\s+the\s+puzzle|next\s+stage|something\s+big|big\s+(?:news|announcement)|stay\s+tuned|coming\s+soon|we\s+change\s+what\s+happens|no\s+launchpad\s+has\s+done|unpack\s+the\s+business|lay\s+the\s+foundation|eyes\s+open|soon\s*👀|teaser|announcement\s+soon)\b|下一块拼图|下一阶段|敬请期待|重磅预告|重大公告即将|即将揭晓|未披露细节/i;

function extractRootDomain(rawUrl: string): { host: string; root: string } {
  const s = String(rawUrl || '').trim();
  if (!s) return { host: '', root: '' };
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { host: '', root: '' };
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || !host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host === 'localhost') {
      return { host: '', root: '' };
    }
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) return { host: '', root: '' };
    const lastTwo = parts.slice(-2).join('.');
    const root = MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3 ? parts.slice(-3).join('.') : lastTwo;
    if (SOCIAL_HOSTS.has(host) || SOCIAL_HOSTS.has(root)) return { host: '', root: '' };
    return { host, root };
  } catch {
    return { host: '', root: '' };
  }
}

function isSafeOrLockedUrl(rawUrl: string, lockedRoot: string, extraAllowed?: ReadonlySet<string>): boolean {
  const { host, root } = extractRootDomain(rawUrl);
  if (!root) return true;
  if (lockedRoot && root === lockedRoot) return true;
  if (SAFE_READONLY_DOMAINS.has(host) || SAFE_READONLY_DOMAINS.has(root)) return true;
  if (isBrandSiblingOrFaucet(host, root, lockedRoot)) return true;
  if (extraAllowed && (extraAllowed.has(host) || extraAllowed.has(root))) return true;
  return false;
}

function isHighRiskForeignLinkEvent(candidate: SignalCandidate, foreignDomains: string[]): boolean {
  if (foreignDomains.length === 0) return false;
  if (foreignDomains.some((d) => PHISHING_DOMAIN_RE.test(d))) return true;
  const hasHighRiskScamTld = foreignDomains.some((d) => HIGH_RISK_SCAM_TLDS.has(d.split('.').pop() || ''));
  if (hasHighRiskScamTld && (candidate.repliesLocked || PHISHING_WALLET_DRAIN_TEXT_RE.test(candidate.rawText || ''))) {
    return true;
  }
  return false;
}

export function sanitizeCandidateLinks(candidate: SignalCandidate): {
  sanitizedText: string;
  strippedUrls: string[];
  foreignDomains: string[];
  allExternalDomains: string[];
} {
  const rawLocked = extractRootDomain(candidate.lockedRootDomain || '').root || String(candidate.lockedRootDomain || '').trim().toLowerCase();
  const locked = NON_LOCKABLE_LINK_HUBS.has(rawLocked) ? '' : rawLocked;
  const rawText = String(candidate.rawText || '');
  const candidateForeignDomains = new Set<string>();
  const allExternalDomains = new Set<string>();

  for (const m of rawText.match(URL_RE) || []) {
    const { root } = extractRootDomain(m);
    if (!root) continue;
    allExternalDomains.add(root);
    if (locked && !isSafeOrLockedUrl(m, locked, candidate.extraAllowedDomains)) candidateForeignDomains.add(root);
  }
  for (const u of candidate.externalUrls || []) {
    const { root } = extractRootDomain(u);
    if (!root) continue;
    allExternalDomains.add(root);
    if (locked && !isSafeOrLockedUrl(u, locked, candidate.extraAllowedDomains)) candidateForeignDomains.add(root);
  }

  const foreignList = Array.from(candidateForeignDomains);
  const highRisk = isHighRiskForeignLinkEvent(candidate, foreignList);
  const strippedUrls: string[] = [];

  const sanitizedText = rawText.replace(URL_RE, (matchedUrl) => {
    const { root } = extractRootDomain(matchedUrl);
    if (!root) return VIDEO_URL_RE.test(matchedUrl) ? '[video_removed]' : matchedUrl;
    if (highRisk && locked && !isSafeOrLockedUrl(matchedUrl, locked, candidate.extraAllowedDomains)) {
      strippedUrls.push(matchedUrl);
      return `[已拦截高风险外链: ${root}]`;
    }
    return matchedUrl;
  });

  if (highRisk) {
    for (const u of candidate.externalUrls || []) {
      const { root } = extractRootDomain(u);
      if (root && locked && !isSafeOrLockedUrl(u, locked, candidate.extraAllowedDomains) && !strippedUrls.includes(u)) {
        strippedUrls.push(u);
      }
    }
  }

  return {
    sanitizedText,
    strippedUrls,
    foreignDomains: highRisk ? foreignList : [],
    allExternalDomains: Array.from(allExternalDomains),
  };
}

export const DEFAULT_SIGNAL_RULES: readonly SignalRule[] = [
  {
    id: 'security-domain-injection',
    name: '0ms Foreign Domain & Prompt Injection Guard',
    priority: 100,
    evaluate(ctx) {
      if (ctx.promptInjectionDetected) {
        return { ruleId: 'security-domain-injection', verdict: 'security_fast_track', certaintyHint: 'security_alert', reason: '检测到隐藏指令/提示词注入特征' };
      }
      if (ctx.candidate.lockedRootDomain && isHighRiskForeignLinkEvent(ctx.candidate, ctx.foreignDomains)) {
        return {
          ruleId: 'security-domain-injection',
          verdict: 'security_fast_track',
          certaintyHint: 'security_alert',
          reason: `检测到高风险非锁定外链 (${ctx.foreignDomains.join(', ')})`,
        };
      }
      return null;
    },
  },
  {
    id: 'spam-giveaway-drop',
    name: '0ms Spam / Pure GM Noise Drop',
    priority: 90,
    evaluate(ctx) {
      const trimmed = ctx.candidate.rawText.trim();
      if (!trimmed || trimmed.length < 4 || PURE_GM_RE.test(trimmed)) {
        return { ruleId: 'spam-giveaway-drop', verdict: 'drop', certaintyHint: 'noise', reason: '纯问候/无实质信息' };
      }
      if (SPAM_NOISE_RE.test(trimmed) && !HARD_ACTIONABLE_RE.test(trimmed)) {
        return { ruleId: 'spam-giveaway-drop', verdict: 'drop', certaintyHint: 'noise', reason: '命中转发抽奖/低信噪比推广词' };
      }
      return null;
    },
  },
  {
    id: 'hard-actionable-hint',
    name: 'Concrete Actionable Event Detector',
    priority: 70,
    evaluate(ctx) {
      if (HARD_ACTIONABLE_RE.test(ctx.candidate.rawText)) {
        return { ruleId: 'hard-actionable-hint', verdict: 'hint', certaintyHint: 'confirmed_actionable', reason: '命中明确可行动节点词（开领/Mint/TGE/合约/上线）' };
      }
      return null;
    },
  },
  {
    id: 'routine-engagement-hint',
    name: 'Routine Community Engagement Detector',
    priority: 60,
    evaluate(ctx) {
      if (ROUTINE_ENGAGEMENT_RE.test(ctx.candidate.rawText)) {
        return { ruleId: 'routine-engagement-hint', verdict: 'hint', certaintyHint: 'routine_engagement', reason: '命中日常互动/评论抢白单/Space 类动态' };
      }
      return null;
    },
  },
  {
    id: 'uncertain-teaser-hint',
    name: 'Uncertain Teaser / Vague Pre-Announcement Detector',
    priority: 50,
    evaluate(ctx) {
      if (UNCERTAIN_TEASER_RE.test(ctx.candidate.rawText)) {
        return { ruleId: 'uncertain-teaser-hint', verdict: 'hint', certaintyHint: 'uncertain_teaser', reason: '命中悬念预告词（未明确披露具体规则/开打方式）' };
      }
      return null;
    },
  },
];

function compileSafePatternMatcher(pattern: string): (text: string) => boolean {
  const raw = String(pattern || '').trim();
  if (!raw) return () => false;
  try {
    const re = new RegExp(raw, 'i');
    return (text: string) => re.test(text);
  } catch {
    const needle = raw.toLowerCase();
    return (text: string) => text.toLowerCase().includes(needle);
  }
}

export function compileDynamicSignalRules(records: readonly DynamicSignalRuleRecord[]): SignalRule[] {
  const compiled: SignalRule[] = [];
  for (const rec of records) {
    if (!rec || !rec.enabled) continue;
    const pat = String(rec.pattern || '').trim();
    if (!pat) continue;
    const id = `dynamic:${rec.id}`;
    if (rec.rule_kind === 'handle_mute') {
      const target = pat.replace(/^@+/, '').toLowerCase();
      compiled.push({
        id,
        name: `Dynamic Handle Mute (@${target})`,
        priority: 95,
        evaluate(ctx) {
          const proj = ctx.candidate.projectHandle.replace(/^@+/, '').toLowerCase();
          const auth = String(ctx.candidate.authorHandle || '').replace(/^@+/, '').toLowerCase();
          if (proj === target || (auth && auth === target)) {
            return { ruleId: id, verdict: 'drop', certaintyHint: 'noise', reason: `Owner 动态规则静音 @${target}` };
          }
          return null;
        },
      });
      continue;
    }
    const matches = compileSafePatternMatcher(pat);
    if (rec.rule_kind === 'noise_pattern') {
      compiled.push({
        id,
        name: `Dynamic Noise Rule (${rec.id})`,
        priority: 88,
        evaluate(ctx) {
          if (matches(ctx.candidate.rawText)) {
            return { ruleId: id, verdict: 'drop', certaintyHint: 'noise', reason: `Owner 动态噪音规则命中: ${rec.description || pat}` };
          }
          return null;
        },
      });
    } else if (rec.rule_kind === 'actionable_pattern') {
      compiled.push({
        id,
        name: `Dynamic Actionable Rule (${rec.id})`,
        priority: 75,
        evaluate(ctx) {
          if (matches(ctx.candidate.rawText)) {
            return { ruleId: id, verdict: 'hint', certaintyHint: 'confirmed_actionable', reason: `Owner 动态确认规则命中: ${rec.description || pat}` };
          }
          return null;
        },
      });
    } else if (rec.rule_kind === 'teaser_pattern') {
      compiled.push({
        id,
        name: `Dynamic Teaser Rule (${rec.id})`,
        priority: 72,
        evaluate(ctx) {
          if (matches(ctx.candidate.rawText)) {
            return { ruleId: id, verdict: 'hint', certaintyHint: 'uncertain_teaser', reason: `Owner 动态预告规则命中: ${rec.description || pat}` };
          }
          return null;
        },
      });
    }
  }
  return compiled;
}

export function createRuleFilterStage(
  customRules?: readonly SignalRule[],
  opts?: { loadDynamicRules?: () => readonly DynamicSignalRuleRecord[] }
) {
  const baseRules = [...(customRules ?? DEFAULT_SIGNAL_RULES)].sort((a, b) => b.priority - a.priority);

  function evaluate(
    candidate: SignalCandidate,
    extraDynamicRules?: readonly DynamicSignalRuleRecord[]
  ): RuleFilterResult {
    const combinedRaw = [candidate.rawText, ...(candidate.externalUrls || [])].filter(Boolean).join(' ');
    const promptInjectionDetected = PROMPT_INJECTION_RE.test(combinedRaw);
    const linkCheck = sanitizeCandidateLinks(candidate);

    const ctx: SignalRuleContext = {
      candidate,
      sanitizedText: linkCheck.sanitizedText,
      strippedUrls: linkCheck.strippedUrls,
      foreignDomains: linkCheck.foreignDomains,
      allExternalDomains: linkCheck.allExternalDomains,
      promptInjectionDetected,
    };

    const dynamicRecords = extraDynamicRules ?? (opts?.loadDynamicRules ? opts.loadDynamicRules() : []);
    const activeRules = dynamicRecords.length > 0
      ? [...baseRules, ...compileDynamicSignalRules(dynamicRecords)].sort((a, b) => b.priority - a.priority)
      : baseRules;

    const ruleTrace: RuleTraceEntry[] = [];
    let verdict: RuleFilterResult['verdict'] = 'pass_to_ai';
    let certaintyHint: SignalCertainty | null = null;
    let securityBreaker = false;

    for (const rule of activeRules) {
      const hit = rule.evaluate(ctx);
      if (!hit) continue;
      ruleTrace.push(hit);

      if (hit.verdict === 'security_fast_track') {
        verdict = 'security_fast_track';
        certaintyHint = 'security_alert';
        securityBreaker = true;
        break;
      }
      if (hit.verdict === 'drop') {
        verdict = 'drop';
        certaintyHint = 'noise';
        break;
      }
      if (hit.verdict === 'hint' && hit.certaintyHint && !certaintyHint) {
        certaintyHint = hit.certaintyHint;
      }
    }

    return {
      verdict,
      certaintyHint,
      securityBreaker,
      promptInjectionDetected,
      sanitizedText: linkCheck.sanitizedText,
      strippedUrls: linkCheck.strippedUrls,
      foreignDomains: linkCheck.foreignDomains,
      allExternalDomains: linkCheck.allExternalDomains,
      ruleTrace,
    };
  }

  return { rules: baseRules, evaluate };
}
