import { safeJsonParse } from './types.js';
import { isAuthoritativeFundingSource, sanitizeCsvCell } from './security-sanitizer.js';
export {
  scoreAgedAccountAnomaly,
  type AgedAccountAnomalyInput,
  type AgedAccountAnomalyResult,
} from './profile-diff.js';

export interface HardScamBoughtAccountInput {
  boughtAccountScore: number;
  endorsementCount: number;
  text?: string;
  hasPhishingOrPresaleSignal?: boolean;
}

const HARD_SCAM_SOLICITATION_RE =
  /(?:\b(?:presale|pre-sale|private\s+sale|send\s+(?:eth|sol|bnb|usdt|usdc|funds|crypto)|(?:send|transfer|deposit)\s+to\s+(?:0x[a-f0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})|drop\s+(?:your\s+)?(?:wallet|eth|sol|evm)\s+address|dm\s+(?:me|us|for\s+(?:wl|whitelist|allocation|presale|access|claim))|connect\s+wallet\s+to\s+claim|claim\s+(?:now|your\s+airdrop)\s+(?:before|urgently|immediately)|drainer|seed\s+phrase|private\s+key|impersonat(?:or|ing)|clone\s+scam|fake\s+(?:official|launch|token)|rug\s*pull|honeypot)\b|(?:发地址|留地址|私信(?:领|买|打币|进群|白单|额度)|打币(?:预售|募资|认购)|私募打款|转入(?:地址|钱包)|连接钱包(?:立即)?领取|助记词|私钥|仿盘|假官号|克隆骗局|买号(?:洗白|诈骗|换皮)|收割盘))/i;

/**
 * Constitution Pod 2 hard-scam detector for zero-endorsement bought/washed accounts.
 * Returns true ONLY when `boughtAccountScore >= 80 && endorsementCount === 0` AND
 * explicit phishing/presale/DM/address/drain solicitation or clone-scam signals are present.
 */
export function isHardScamBoughtAccount(input: HardScamBoughtAccountInput): boolean {
  const score = Number(input.boughtAccountScore || 0);
  const endorsements = Math.max(0, Number(input.endorsementCount || 0));
  if (!Number.isFinite(score) || score < 80 || endorsements > 0) return false;
  if (input.hasPhishingOrPresaleSignal) return true;
  const text = String(input.text || '').trim();
  if (!text) return false;
  return HARD_SCAM_SOLICITATION_RE.test(text);
}

export function derivePuaCheck(
  project: Record<string, unknown> = {},
  opts: { milestones?: Array<Record<string, unknown>>; structuredJson?: Record<string, unknown> | null } = {}
) {
  const mech = String(project.mechanism_type || '').toLowerCase();
  const sJson = opts.structuredJson || {};
  const corpus = [project.how_to_play, project.one_liner, sJson.how_to_play_summary, sJson.risk_summary]
    .filter(Boolean)
    .join(' ');

  if (!/points|testnet|social_farm|airdrop|积分|测试网|挂机/i.test(`${mech} ${corpus}`)) {
    return {
      status: 'not_applicable' as const,
      tge_confirmed: false,
      has_deadline: false,
      pool_transparent: false,
      summary_zh: '非积分/测试网类项目，暂不适用反 PUA 体检',
      summary_en: 'Not applicable (non-points/testnet mechanism)',
    };
  }

  const msArr = Array.isArray(opts.milestones) ? opts.milestones : [];
  const tgeConfirmed =
    msArr.some((m) => /tge|claim|mainnet/i.test(`${m?.stage_key || ''} ${m?.stage_name || ''}`) && Boolean(m?.starts_at || m?.start_time_iso)) ||
    /\b(tge\s+(?:date|confirmed|on\s+\w+)|snapshot\s+on)\b|已公布\s*TGE|明确\s*TGE/i.test(corpus);
  const hasDeadline =
    msArr.some((m) => Boolean(m?.ends_at || m?.end_time_iso || m?.starts_at || m?.start_time_iso)) ||
    /\b(ends?\s+on|deadline|season\s+\d+\s+ends)\b|截止时间|结束日期/i.test(corpus);
  const poolTransparent =
    /\b(\d+%\s+(?:to|for)\s+(?:community|airdrop)|reward\s+pool\s+of)\b|空投占比\s*\d+%|奖池\s*[\d$]+|明确分配比例/i.test(corpus);

  const score = (tgeConfirmed ? 1 : 0) + (hasDeadline ? 1 : 0) + (poolTransparent ? 1 : 0);
  if (score >= 2) {
    return {
      status: 'clean' as const,
      tge_confirmed: tgeConfirmed,
      has_deadline: hasDeadline,
      pool_transparent: poolTransparent,
      summary_zh: '规则较透明：已明确关键节点或奖励分配预期',
      summary_en: 'Transparent terms: timeline or allocation expectations disclosed',
    };
  }
  if (score === 1) {
    return {
      status: 'watch' as const,
      tge_confirmed: tgeConfirmed,
      has_deadline: hasDeadline,
      pool_transparent: poolTransparent,
      summary_zh: '需留意节奏：部分时间或奖励分配细节尚未公开',
      summary_en: 'Watch closely: partial timeline or reward allocation details pending',
    };
  }
  return {
    status: 'high_pua' as const,
    tge_confirmed: false,
    has_deadline: false,
    pool_transparent: false,
    summary_zh: '高 PUA 风险：无明确 TGE/截止时间且未披露奖池比例，谨防无限期刷分',
    summary_en: 'High PUA risk: no confirmed TGE/deadline or transparent reward pool yet',
  };
}

export function deriveFundingVerificationStatus(
  project: Record<string, unknown> = {},
  opts: {
    fundingInfo?: Record<string, unknown> | null;
    signals?: Array<Record<string, unknown>>;
    endorsers?: Array<Record<string, unknown>>;
  } = {}
): 'verified' | 'self_claimed' | 'unannounced' {
  const explicit = String(project.funding_verification_status || '').trim().toLowerCase();
  if (explicit === 'verified') return 'verified';

  const structured = safeJsonParse<Record<string, unknown>>(project.structured_zh_json, {});
  const fi =
    opts.fundingInfo ||
    safeJsonParse<Record<string, unknown> | null>(project.funding_info_json, null) ||
    (structured.funding_info as Record<string, unknown> | null) ||
    null;
  const sigArr = opts.signals || [];
  const endArr = opts.endorsers || [];

  const hasFundingInInfo = Boolean(
    fi &&
      typeof fi === 'object' &&
      (fi.amount_usd ||
        fi.amount_label ||
        fi.amount_text ||
        fi.total_raised_usd ||
        fi.round ||
        (Array.isArray(fi.investors) && fi.investors.length > 0) ||
        (Array.isArray(fi.tier1_investors) && fi.tier1_investors.length > 0))
  );
  const hasFundingSignal = sigArr.some((s) => {
    const ch = String(s?.channel || s?.source_type || s?.source || '').toLowerCase();
    return ch.startsWith('funding:') || ch === 'verified_funding' || ch.includes('funding_raise') || ch.includes('defillama_t1_vc');
  });

  if (hasFundingInInfo || hasFundingSignal) {
    if (fi) {
      if (fi.verified === true || String(fi.verification || '').trim().toLowerCase() === 'verified') return 'verified';
      const fiSources = [fi.source, fi.verification, fi.source_url, fi.provider, ...(Array.isArray(fi.sources) ? fi.sources : [])];
      if (fiSources.some((v) => isAuthoritativeFundingSource(String(v || '')))) return 'verified';
    }
    for (const s of sigArr) {
      const meta = safeJsonParse<Record<string, unknown>>(s?.meta_json ?? s?.raw_json, {});
      const candidates = [
        s?.channel, s?.source, s?.source_type, s?.seed_handle, s?.entity_handle, s?.handle,
        s?.tweet_url, s?.source_url, s?.extracted_url, s?.cluster_tag,
        meta.source, meta.wire_account, meta.provider, meta.source_url, meta.url, meta.verification,
      ];
      if (meta.verified === true || candidates.some((v) => isAuthoritativeFundingSource(String(v || '')))) {
        return 'verified';
      }
      if (String(s?.seed_entity_type || '').toLowerCase() === 'vc_fund') return 'verified';
    }
    for (const e of endArr) {
      if ([e?.source_type, e?.source, e?.cluster_tag].some((v) => isAuthoritativeFundingSource(String(v || '')))) {
        return 'verified';
      }
    }
    if (isAuthoritativeFundingSource(String(project.verified_source || ''))) return 'verified';
    return 'self_claimed';
  }

  return explicit === 'self_claimed' ? 'self_claimed' : 'unannounced';
}

const ACTION_STATUS_ZH: Record<string, string> = {
  watching: '观察中',
  joined: '已参与',
  claimable: '可领取',
  claimed: '已领取',
  stopped: '已放弃',
  '': '观察中',
};

const ACTION_STATUS_EN: Record<string, string> = {
  watching: 'Watching',
  joined: 'Joined',
  claimable: 'Claimable',
  claimed: 'Claimed',
  stopped: 'Stopped',
  '': 'Watching',
};

function formatTrackingExportRow(row: Record<string, unknown>, lang: 'zh' | 'en'): string[] {
  const isEn = lang === 'en';
  const statusKey = String(row.action_status || '').trim().toLowerCase();
  const statusLabel = isEn
    ? ACTION_STATUS_EN[statusKey] || statusKey || 'Watching'
    : ACTION_STATUS_ZH[statusKey] || statusKey || '观察中';
  return [
    String(row.display_name || row.handle || ''),
    row.handle ? `@${String(row.handle).trim().replace(/^@+/, '')}` : '',
    String(row.chain || (isEn ? 'Unknown' : '待定')),
    String(row.grade || '-'),
    statusLabel,
    String(row.user_note || ''),
    String(row.cost_label || (isEn ? 'Unknown' : '待定')),
    String(row.next_window || (isEn ? 'TBA' : '暂未公布')),
    String(row.verified_entry || ''),
  ];
}

export function buildTrackingExportCsv(rows: Array<Record<string, unknown>> = [], opts: { lang?: 'zh' | 'en' } = {}): string {
  const lang = opts.lang || 'zh';
  const headers =
    lang === 'en'
      ? ['Project', 'Handle', 'Ecosystem', 'Grade', 'Status', 'Personal Note', 'True Cost', 'Next Window', 'Verified Official Entry']
      : ['项目名称', 'Handle', '生态', '评级', '个人进度', '个人备注', '真实成本', '下一窗口', '核验官方入口'];
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(formatTrackingExportRow(row, lang).map(sanitizeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function buildTrackingExportMarkdown(rows: Array<Record<string, unknown>> = [], opts: { lang?: 'zh' | 'en' } = {}): string {
  const lang = opts.lang || 'zh';
  const headers =
    lang === 'en'
      ? ['Project', 'Handle', 'Ecosystem', 'Grade', 'Status', 'Personal Note', 'True Cost', 'Next Window', 'Verified Official Entry']
      : ['项目名称', 'Handle', '生态', '评级', '个人进度', '个人备注', '真实成本', '下一窗口', '核验官方入口'];
  const escMd = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [
    `| ${headers.map(escMd).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
  ];
  for (const row of rows) {
    lines.push(`| ${formatTrackingExportRow(row, lang).map(escMd).join(' | ')} |`);
  }
  return `${lines.join('\n')}\n`;
}
