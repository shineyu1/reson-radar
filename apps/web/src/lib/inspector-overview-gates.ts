import type {
  LangCode,
  ParticipationGateItem,
  ParticipationGateSummary,
  ProjectDetail,
  ProjectSummary,
  VetoBadgeCode,
} from '../types/api';

const VETO_LABELS: Record<VetoBadgeCode, { zh: string; en: string }> = {
  kyc_required: { zh: '需 KYC', en: 'KYC Required' },
  geo_restricted: { zh: '地区受限', en: 'Geo-Restricted' },
  lockup_required: { zh: '需锁仓', en: 'Lockup' },
  fcfs_limited: { zh: '名额有限', en: 'Limited Cap' },
};

const CLAUSE_SPLIT_RE = /[。！？!?\n；;，,]+/;

function hasPositiveTextGate(corpus: string, posRe: RegExp, negRe: RegExp): boolean {
  const clauses = corpus.split(CLAUSE_SPLIT_RE);
  const re = new RegExp(posRe.source, posRe.flags.includes('g') ? posRe.flags : `${posRe.flags}g`);
  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    for (const m of trimmed.matchAll(re)) {
      const idx = m.index ?? 0;
      const win = trimmed.slice(Math.max(0, idx - 20), Math.min(trimmed.length, idx + m[0].length + 20));
      if (!negRe.test(win)) return true;
    }
  }
  return false;
}

const INVITE_POS_RE = /邀请码|内测码|推荐码|邀请制|凭邀请|仅限受邀|需(?:要)?邀请|激活码|\b(?:invite[\s-]?code|referral[\s-]?code|invite[\s-]?only|by\s+invite|access\s+code)\b/gi;
const INVITE_NEG_RE = /无需(?:邀请|推荐|内测)|免邀请|不用邀请|无邀请码|不需要邀请|\b(?:no\s+invite|without\s+invite)\b/i;
const WL_POS_RE = /仅限白名单|凭白名单|白名单(?:专属|用户方可|资格方可)|需(?:持有|拥有|具备)(?:白名单|NFT|徽章|通行证|Pass|代币|资产)|仅限(?:NFT|徽章|Pass|代币)?持有者|\b(?:whitelist[\s-]?only|allowlist[\s-]?only|holders?[\s-]?only|token[\s-]?gated|nft[\s-]?gated)\b/gi;
const WL_NEG_RE = /无需白名单|免白名单|开放白名单登记|登记白名单|申请白名单|领取白单|公开开放|\b(?:no\s+whitelist|open\s+to\s+(?:all|everyone))\b/i;
const CLIENT_POS_RE = /(?:需|需要|须|先|请)?(?:安装|下载|运行|部署)[^，。；;\n]{0,10}(?:桌面端|客户端|桌面应用|桌面软件|节点(?:客户端|软件|程序)?|本地节点|CLI|命令行|浏览器插件|扩展程序|Chrome\s*插件|App|移动端|软件|程序)|桌面端(?:挂机|节点|运行|挖矿|客户端)|\b(?:install|download|run)\s+(?:the\s+)?(?:desktop(?:\s+app|\s+client)?|client|node|cli|extension|plugin|app|software)\b/gi;
const CLIENT_NEG_RE = /无需(?:安装|下载)|免(?:安装|下载)|不用(?:安装|下载)|纯网页|网页端即可|\b(?:no\s+(?:install|download)|web[- ]?only)\b/i;
const DEPOSIT_POS_RE = /(?:需|需要|先|请)?(?:充值|入金|存入|预存)|\b(?:deposit\s+(?:at\s+least\s+)?(?:\d+|sol|eth|usdc|usdt|bnb|btc|funds?|capital)|fund\s+(?:your\s+)?(?:wallet|account)|top[\s-]?up(?:\s+wallet)?|pre-?deposit\s+required)\b/gi;
const DEPOSIT_NEG_RE = /无需(?:充值|入金|存入|存款|投入资金)|不用(?:充值|入金)|不需要(?:充值|入金)|别充|勿充|不要充|切勿向|0\s*本金|零本金|上线后才|未来|尚未公布|\b(?:no\s+deposit|zero\s+deposit|without\s+deposit)\b/i;
const STAKE_POS_RE = /质押(?:代币|资产|挖矿|节点|生息|锁仓)?|\bstak(?:e|ing)\s+(?:tokens?|assets?|sol|eth|usdc|usdt|bnb|btc|to\s+participate|required)\b|\brequires?\s+staking\b/gi;
const STAKE_NEG_RE = /无需质押|不用质押|免质押|不需要质押|不涉及质押|\b(?:no\s+staking|without\s+staking)\b/i;
const KYC_POS_RE = /\b(?:kyc\s*(?:required|mandatory|needed|verification)|must\s+complete\s+kyc|identity\s+verification)\b|需(?:要)?\s*kyc|强制\s*kyc|必须\s*kyc|实名认证|身份认证/gi;
const KYC_NEG_RE = /\b(?:no\s+kyc|kyc[- ]?free|without\s+kyc)\b|无需\s*kyc|免\s*kyc|不用\s*kyc/i;
const LOCKUP_POS_RE = /\b(?:lock[\s-]?up|locked\s+for\s+\d+|vesting\s+period|cannot\s+withdraw\s+until)\b|锁仓|锁定\s*\d+\s*[天月周]|质押锁定|不可提前赎回/gi;
const LOCKUP_NEG_RE = /\b(?:no\s+lock[\s-]?up|unlock\s+anytime|instant\s+withdraw)\b|无锁仓|随时赎回|随时提现/i;
const GEO_POS_RE = /\b(?:geo[- ]?restrict(?:ed|ion)|restricted\s+jurisdictions?|vpn\s+required)\b|地区限制|限制地区|禁止(?:中国|美国|大陆)|不支持(?:中国|美国)|IP\s*限制/gi;
const GEO_NEG_RE = /\b(?:global\s+access|no\s+geo[- ]?restriction|open\s+worldwide)\b|无地区限制|全球开放/i;
const FCFS_POS_RE = /\b(?:fcfs|first[\s-]?come[\s-]?first[\s-]?served|limited\s+(?:spots|cap|supply|slots)|hard\s*cap)\b|先到先得|限量\s*\d+|名额有限|硬顶/gi;
const FCFS_NEG_RE = /\b(?:unlimited\s+supply|no\s+cap)\b|不限量|无名额上限/i;
const GAS_ONLY_RE = /(?:仅|只)(?:需|付|支付)[^，。；;\n]{0,12}(?:gas|手续费|网络费|矿工费)|\bgas[\s-]?only\b/gi;
const FREE_RE = /免费(?:参与|注册|铸造|mint|体验|测试网|领(?:取|水|卡包)?|报名|开放|使用)|零撸|0\s*撸|零成本|0\s*成本|测试网领水|\b(?:free\s+(?:to\s+play|mint|entry|access|participation|testnet|claim)|zero[\s-]?cost|no[\s-]?cost)\b/gi;
const NO_GATE_RE = /无特殊门槛|无门槛|零门槛|免门槛|所有人均可免费|公开零门槛|\b(?:no\s+(?:special\s+)?(?:gate|barrier|requirements?))\b/gi;

export interface ResolvedInspectorGate {
  status: 'gated' | 'low_friction' | 'unknown';
  labels: string[];
  displayText: string;
  tone: 'restrictive' | 'low_friction' | 'muted';
}

export function resolveInspectorParticipationGates(
  item: ProjectSummary,
  detail: ProjectDetail | null,
  lang: LangCode,
  pick: (zh: string, en: string) => string,
): ResolvedInspectorGate {
  const serverGates: ParticipationGateSummary | null | undefined = detail?.participation_gates || item.participation_gates;
  if (serverGates && serverGates.status !== 'unknown' && serverGates.items.length > 0) {
    const labels = serverGates.items.map((g: ParticipationGateItem) => (lang === 'en' ? g.label_en : g.label_zh)).filter(Boolean);
    if (labels.length > 0) {
      return {
        status: serverGates.status,
        labels,
        displayText: labels.join(' · '),
        tone: serverGates.status === 'gated' ? 'restrictive' : 'low_friction',
      };
    }
  }

  const corpus = [
    detail?.one_liner_zh, detail?.one_liner_en, item.one_liner_zh, item.one_liner_en,
    detail?.gameplay?.narrative_zh, detail?.gameplay?.entry_and_cost_zh, detail?.gameplay?.entry_and_cost_en,
    ...(detail?.gameplay?.steps_zh || []), ...(detail?.gameplay?.steps_en || []),
    detail?.gameplay?.risk_warning_zh, detail?.campaign?.summary, item.entry_play_tag_zh,
    ...(detail?.campaign?.recent_updates || []).slice(0, 3).map((u) => u.summary),
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join('\n');

  const restrictive: string[] = [];
  const add = (zh: string, en: string) => {
    const lbl = lang === 'en' ? en : zh;
    if (!restrictive.includes(lbl)) restrictive.push(lbl);
  };

  for (const b of item.veto_badges || []) {
    if (!b || b.state !== 'yes') continue;
    const code = (b.code || b.key) as VetoBadgeCode | undefined;
    if (code && VETO_LABELS[code]) add(VETO_LABELS[code].zh, VETO_LABELS[code].en);
  }
  if (corpus) {
    if (hasPositiveTextGate(corpus, KYC_POS_RE, KYC_NEG_RE)) add('需 KYC', 'KYC Required');
    if (hasPositiveTextGate(corpus, GEO_POS_RE, GEO_NEG_RE)) add('地区受限', 'Geo-Restricted');
    if (hasPositiveTextGate(corpus, LOCKUP_POS_RE, LOCKUP_NEG_RE) || detail?.cost_display?.is_locked_capital || item.cost_display?.is_locked_capital) {
      add('需锁仓', 'Lockup');
    }
    if (hasPositiveTextGate(corpus, FCFS_POS_RE, FCFS_NEG_RE)) add('名额有限', 'Limited Cap');
    if (hasPositiveTextGate(corpus, INVITE_POS_RE, INVITE_NEG_RE)) add('需邀请码', 'Invite Code');
    if (hasPositiveTextGate(corpus, WL_POS_RE, WL_NEG_RE)) add('需白名单/持仓', 'Whitelist / Holder');
    if (hasPositiveTextGate(corpus, CLIENT_POS_RE, CLIENT_NEG_RE)) add('需安装客户端', 'Client Required');

    const hasDeposit = hasPositiveTextGate(corpus, DEPOSIT_POS_RE, DEPOSIT_NEG_RE);
    const hasStake = hasPositiveTextGate(corpus, STAKE_POS_RE, STAKE_NEG_RE);
    if (hasDeposit && hasStake) add('需充值/质押', 'Deposit / Stake');
    else if (hasDeposit) add('需充值', 'Deposit Required');
    else if (hasStake) add('需质押', 'Staking Required');
  }

  const costDisp = detail?.cost_display || item.cost_display;
  if (!restrictive.some((r) => /充值|质押|付费|资金|Deposit|Stake|Paid|Capital/i.test(r))) {
    if (costDisp?.mode === 'fixed_price') {
      const up = costDisp.unit_price_text && costDisp.unit_price_text.length <= 14 ? ` (${costDisp.unit_price_text})` : '';
      add(`需付费${up}`, `Paid${up}`);
    } else if (costDisp?.mode === 'paid_tba') {
      add('需付费参与', 'Paid Entry');
    } else if (costDisp?.mode === 'flexible_capital') {
      add('需投入资金', 'Capital Required');
    }
  }

  if (restrictive.length > 0) {
    const top = restrictive.slice(0, 3);
    return { status: 'gated', labels: top, displayText: top.join(' · '), tone: 'restrictive' };
  }

  if (costDisp?.mode === 'gas_only' || (corpus && hasPositiveTextGate(corpus, GAS_ONLY_RE, /无需支付\s*(?:任何)?\s*gas/i))) {
    const lbl = pick('仅付 Gas', 'Gas Only');
    return { status: 'low_friction', labels: [lbl], displayText: lbl, tone: 'low_friction' };
  }
  if (costDisp?.mode === 'free' || (corpus && hasPositiveTextGate(corpus, FREE_RE, /非免费|不是免费|收费|付费/i))) {
    const lbl = pick('免费参与', 'Free');
    return { status: 'low_friction', labels: [lbl], displayText: lbl, tone: 'low_friction' };
  }
  if (corpus && hasPositiveTextGate(corpus, NO_GATE_RE, /并非无门槛|不是无门槛|有门槛/i)) {
    const lbl = pick('明确无门槛', 'No Gate');
    return { status: 'low_friction', labels: [lbl], displayText: lbl, tone: 'low_friction' };
  }

  return {
    status: 'unknown',
    labels: [],
    displayText: pick('待确认', 'TBD'),
    tone: 'muted',
  };
}
