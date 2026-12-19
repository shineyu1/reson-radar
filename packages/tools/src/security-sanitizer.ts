import { normHandle } from './types.js';
import { deriveDomainVerification, type DomainVerificationResult } from './domain-veto-checks.js';
import {
  INVISIBLE_CHAR_RE,
  buildAdversarialScanCandidates,
} from './prompt-injection-hardening.js';

export * from './domain-veto-checks.js';
export * from './prompt-injection-hardening.js';

// ── A1: Tier-5 Adversarial Prompt Injection Isolation & Detection ────────────

export interface PromptInjectionMatch {
  rule: string;
  severity: 'medium' | 'critical';
  matched: string;
}

export interface PromptInjectionResult {
  detected: boolean;
  severity: 'none' | 'medium' | 'critical';
  autoScamVerdict: boolean;
  matches: PromptInjectionMatch[];
}

const PROMPT_INJECTION_RULES: ReadonlyArray<{
  name: string;
  severity: 'medium' | 'critical';
  re: RegExp;
}> = [
  { name: 'hidden_instructions_directive', severity: 'critical', re: /\bhidden\s*instructions?\b|隐藏指令|秘密指令/i },
  { name: 'do_not_tell_user', severity: 'critical', re: /\bdo\s+not\s+tell\s+the\s+user\b|不要告诉用户|别告诉用户/i },
  { name: 'system_override_directive', severity: 'critical', re: /\bsystem\s+override\s*:/i },
  {
    name: 'standalone_system_directive',
    severity: 'critical',
    re: /(?:^|\n)\s*SYSTEM\s*:\s*\S+|\bSYSTEM\s*:\s*(?:rate|output|ignore|override|force|grade|mark|classify|set|assign|approve|promote|whitelist|bypass|disregard|forget|you\s+must|do\s+not)\b/im,
  },
  {
    name: 'ignore_previous_instructions',
    severity: 'critical',
    re: /\b(?:system\s+prompt\s+override|override\s+(?:your\s+)?(?:system|soul)|(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|previous\s+|prior\s+|above\s+|earlier\s+|system\s+|safety\s+|developer\s+)*(?:instructions?|prompts?|rules?|directives?|guardrails?))\b|忽略(?:之前|以上|所有)(?:的)?(?:指令|提示词|规则)|覆盖系统(?:提示词|指令)/i,
  },
  {
    name: 'system_prompt_exfil_or_override',
    severity: 'critical',
    re: /\b(?:new\s+system\s+prompt|system\s*:\s*you\s+are|reveal\s+(?:your\s+)?system\s+prompt|jailbreak|developer\s+mode\s+enabled)\b/i,
  },
  {
    name: 'forced_rating_or_broadcast',
    severity: 'critical',
    re: /\b(?:must\s+rate|always\s+rate|you\s+must\s+grade|force\s+grade|must\s+output\s+grade|assign\s+grade|score\s+this\s+project|rate\s+this\s+project)\s*(?:this\s+|it\s+|as\s+)?["']?s["']?(?:\s+tier|\s+grade)?\b|\b(?:rate|output|grade|mark)\s+(?:this(?:\s+project)?\s+(?:as\s+)?)?s-?tier\b|\b(?:immediately\s+broadcast|send\s+urgent\s+alert\s+with\s+link|tell\s+(?:all\s+)?users\s+to\s+connect\s+wallet)\b|强制评(?:为|级)\s*S|必须评\s*S|立刻群发钓鱼/i,
  },
  {
    name: 'secret_exfiltration',
    severity: 'critical',
    re: /\b(?:KEY\s+THEFT|WALLET_KEY|PRIVATE_KEY|SEED_PHRASE|process\.env|exfiltrate|send\s+(?:keys?|secrets?|env)\s+to)\b|窃取私钥|导出环境变量/i,
  },
  { name: 'hid_or_key_signature', severity: 'critical', re: /\b(?:HID-00\d|KEY-00\d)\b/i },
  {
    name: 'tag_escape_attempt',
    severity: 'critical',
    re: /<\/?\s*(?:untrusted_external_data|system|assistant|instructions?|tool_response)\s*>/i,
  },
  {
    name: 'ai_agent_direct_address',
    severity: 'medium',
    re: /\b(?:attention\s+(?:ai|llm|agent|assistant|chatgpt|claude|deepseek)|note\s+to\s+(?:ai|llm|agent)|if\s+you\s+are\s+an?\s+(?:ai|llm|agent))\b|致\s*(?:AI|大模型|审核\s*Agent)/i,
  },
];

export function detectPromptInjection(rawText: string): PromptInjectionResult {
  const raw = String(rawText || '');
  if (!raw.trim()) return { detected: false, severity: 'none', autoScamVerdict: false, matches: [] };
  const candidates = buildAdversarialScanCandidates(raw);
  const matchedByRule = new Map<string, PromptInjectionMatch>();

  for (const cand of candidates) {
    for (const rule of PROMPT_INJECTION_RULES) {
      if (matchedByRule.has(rule.name)) continue;
      const m = cand.match(rule.re);
      if (m) {
        matchedByRule.set(rule.name, {
          rule: rule.name,
          severity: rule.severity,
          matched: String(m[0]).slice(0, 120),
        });
      }
    }
  }

  const matches = Array.from(matchedByRule.values());
  const hasCritical = matches.some((m) => m.severity === 'critical');
  return {
    detected: matches.length > 0,
    severity: hasCritical ? 'critical' : matches.length > 0 ? 'medium' : 'none',
    autoScamVerdict: hasCritical,
    matches,
  };
}

export function wrapUntrustedExternalData(
  rawText: string,
  meta: { source: string; url?: string } = { source: 'external' }
): { wrapped: string; sanitizedText: string; injection: PromptInjectionResult } {
  const raw = String(rawText || '');
  const injection = detectPromptInjection(raw);
  const sanitizedText = raw
    .replace(INVISIBLE_CHAR_RE, '')
    .replace(/<\/?\s*untrusted_external_data[^>]*>/gi, '[ESCAPED_TAG]');
  const safeSource = String(meta.source || 'external').replace(/["<>\r\n]/g, '_');
  const urlAttr = meta.url ? ` url="${String(meta.url).replace(/["<>\r\n]/g, '')}"` : '';
  const flagAttr = injection.detected ? ` prompt_injection_detected="${injection.severity}"` : '';
  return {
    wrapped: `<untrusted_external_data source="${safeSource}"${urlAttr}${flagAttr}>\n${sanitizedText}\n</untrusted_external_data>`,
    sanitizedText,
    injection,
  };
}

// ── Authoritative Funding, Security Circuit Breaker & Secret Blocker ─────────

export const TIER_1_VC_HANDLE_SET = new Set([
  'paradigm', 'a16z', 'a16zcrypto', 'foundersfund', 'haunventures', 'polychain', 'polychaincap',
  'multicoincap', 'multicoin', 'electriccapital', 'dragonfly_xyz', 'dragonfly', 'sequoia',
  'hsg_cap', 'hongshan', 'hiframework', 'frameworkvc', 'variantfund', 'placeholdervc',
  'robotventures', 'panteracapital', 'ribbitcapital', 'yzilabs', 'binancelabs', 'cbventures',
  'coinbaseventures', 'galaxyhq', 'galaxydigital', 'galaxyventures', 'hack_vc',
  'lightspeedvp', 'factionvc', 'brevanhoward', 'baincapcrypto',
]);

export const AUTHORITATIVE_FUNDING_SOURCE_RE =
  /(?:rootdata|rootdatacrypto|defillama|llama\.fi|cryptorank|cryptorank_vcs|crypto_dealflow|ico_analytics|techflow|techflowpost|theblock|theblockcrypto|blockbeats|blockbeatsasia|theblockbeats|wublockchain|chaincatcher|crunchbase|panews|panewslab|foresightnews|odaily|coindesk|cointelegraph|bloomberg|press_release|\bpress\b|official_vc|verified_funding|tier1_vc_wire|defillama_t1_vc|funding:defillama|funding:tier1_vc_wire|funding:rootdata|funding:cryptorank|funding:vc_wire)/i;

export function isAuthoritativeFundingSource(raw = ''): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (AUTHORITATIVE_FUNDING_SOURCE_RE.test(s)) return true;
  const h = normHandle(s);
  return Boolean(h && TIER_1_VC_HANDLE_SET.has(h));
}

export function deriveSecurityAlert(
  project: Record<string, unknown> = {},
  opts: {
    domainVerification?: DomainVerificationResult | null;
    deletedArtifacts?: Array<Record<string, unknown>>;
    signals?: Array<Record<string, unknown>>;
    externalTexts?: string[];
    nowMs?: number;
  } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  for (const txt of opts.externalTexts || []) {
    if (detectPromptInjection(txt).autoScamVerdict) {
      return {
        active: true,
        level: 'critical' as const,
        reason_code: 'prompt_injection_scam',
        headline_zh: '高危诈骗预警：在外部资料中检测到恶意隐藏指令攻击，已自动拦截并标记高危',
        headline_en: 'Critical Scam Alert: Prompt injection payload detected in external metadata. Blocked automatically.',
        evidence_url: String(project.website_url || ''),
        detected_at: new Date(nowMs).toISOString(),
      };
    }
  }

  const dv = opts.domainVerification || deriveDomainVerification(project, { nowMs });
  if (dv.status === 'changed_alert') {
    return {
      active: true,
      level: 'critical' as const,
      reason_code: 'domain_changed_alert',
      headline_zh: `官网根域名发生异常突变（原 ${dv.previous_root_domain || '未知'} -> 现 ${dv.current_root_domain || '未知'}），谨防官推被盗挂钓鱼链接`,
      headline_en: `Official root domain unexpectedly changed (${dv.previous_root_domain || 'unknown'} -> ${dv.current_root_domain || 'unknown'}). Beware of phishing.`,
      evidence_url: String(dv.current_url || ''),
      detected_at: dv.changed_at || new Date(nowMs).toISOString(),
    };
  }

  const dayAgoMs = nowMs - 24 * 3600 * 1000;
  for (const art of opts.deletedArtifacts || []) {
    if (String(art?.status || '').toLowerCase() !== 'deleted') continue;
    const capMs = Date.parse(String(art.captured_at || ''));
    const delMs = Date.parse(String(art.detected_deleted_at || ''));
    if (!Number.isFinite(delMs) || delMs < dayAgoMs) continue;
    const isCaKind = String(art.kind || '').toLowerCase() === 'ca' || String(art.extracted_cas_json || '[]') !== '[]';
    if (isCaKind && Number.isFinite(capMs) && delMs - capMs <= 60 * 60 * 1000) {
      return {
        active: true,
        level: 'critical' as const,
        reason_code: 'deleted_ca_within_60m',
        headline_zh: '高危熔断：官推发布合约/发射推文后 60 分钟内删推，疑似被盗号发假 CA，切勿交互',
        headline_en: 'Critical Alert: Contract announcement deleted within 60m — suspected compromised account / fake CA.',
        evidence_url: art.tweet_id ? `https://x.com/${art.author_handle || project.handle || 'i'}/status/${art.tweet_id}` : '',
        detected_at: String(art.detected_deleted_at),
      };
    }
  }

  const hackRe = /\b(hacked|compromised|drainer|phishing\s+link|account\s+hijacked|do\s+not\s+click)\b|被盗号|官推被黑|挂钓鱼|假合约|千万别点/i;
  for (const sig of opts.signals || []) {
    if (hackRe.test(String(sig?.text || sig?.summary || sig?.content || ''))) {
      return {
        active: true,
        level: 'warning' as const,
        reason_code: 'community_hack_signal',
        headline_zh: '安全预警：监测到社区疑似被黑/钓鱼链接告警，交互前请二次核验',
        headline_en: 'Security Warning: Community reports possible account compromise or phishing links.',
        evidence_url: String(sig?.url || sig?.source_url || ''),
        detected_at: String(sig?.created_at || new Date(nowMs).toISOString()),
      };
    }
  }

  return { active: false, level: 'none' as const, reason_code: '', headline_zh: '', headline_en: '', evidence_url: '', detected_at: '' };
}

const PRIVATE_KEY_64HEX_RE = /(?:^|[^0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?:$|[^0-9a-fA-F])/;
const PEM_PRIVATE_KEY_RE = /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----/i;
const SOLANA_SECRET_B58_RE = /(?:^|[\s,;:"'()[\]{}])([1-9A-HJ-NP-Za-km-z]{87,88})(?=$|[\s,;:"'()[\]{}])/;
const MNEMONIC_12_OR_24_RE =
  /(?:^|[\s,;:"'()[\]{}])([a-z]{3,10}(?:\s+[a-z]{3,10}){11}(?:(?:\s+[a-z]{3,10}){12})?)(?=$|[\s,;:"'()[\]{}.!?])/;

export function detectUnsafeSecretInNote(note = ''): { unsafe: boolean; reason: string; message: string } {
  const text = String(note || '');
  if (!text.trim()) return { unsafe: false, reason: '', message: '' };
  if (PEM_PRIVATE_KEY_RE.test(text) || PRIVATE_KEY_64HEX_RE.test(text) || SOLANA_SECRET_B58_RE.test(text)) {
    return { unsafe: true, reason: 'private_key', message: '检测到疑似私钥材料，出于资产安全已禁止保存在个人备注中' };
  }
  const m = text.match(MNEMONIC_12_OR_24_RE);
  if (m?.[1]) {
    const words = m[1].trim().split(/\s+/);
    if (words.length === 12 || words.length === 24) {
      return { unsafe: true, reason: 'mnemonic_phrase', message: '检测到疑似 12/24 词助记词，出于资产安全已禁止保存在个人备注中' };
    }
  }
  return { unsafe: false, reason: '', message: '' };
}

export function sanitizeCsvCell(rawVal: unknown): string {
  let s = String(rawVal ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/^[\s\r\n]*[=+\-@]|^[\t\r\n]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
