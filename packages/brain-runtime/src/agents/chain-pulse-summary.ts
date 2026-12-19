/**
 * Zero-Jargon 3-Line Chinese Chain Ecosystem Briefing Generator (`<150` lines).
 * Sanitizes engineering/ops leakage from raw sitreps and deterministically builds
 * 3 actionable, plain-Chinese insights (生态定性 / 主攻方向 / 风控提醒) for any chain.
 */

import { sanitizeBrainText } from '../payload-trimmer.js';
import { redactSecrets } from '../redaction.js';

export interface ChainPulseSummaryInput {
  chainName: string;
  saCount: number;
  curatedCount: number;
  surgingCount: number;
  upcomingMilestones: number;
  smartEndorsements: number;
  liveSignals: number;
  tvlLabel?: string;
  topSectors: string[];
  topProjectNames: string[];
  rawSitrepSummaryZh?: string;
}

export interface ChainPulseBriefing {
  stageLineZh: string;
  opportunityLineZh: string;
  riskLineZh: string;
  cleanBulletsZh: string[];
}

const SITREP_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/featured\s*\/\s*([SAB])\s*级/gi, '精选 $1 级'],
  [/tracked\s*\/\s*([SAB])\s*级/gi, '追踪 $1 级'],
  [/\bwarm\s*热度链/gi, '活跃生态'],
  [/\bhot\s*热度链/gi, '热门生态'],
  [/\bcold\s*热度链/gi, '早期生态'],
  [/\bcanonical_root_domain\b/gi, '官网域名'],
  [/\bofficial_anchors\b/gi, '官方锚定'],
  [/\broster\s*仅/gi, '生态已收录'],
  [/\bchain_rosters?\b|\broster\b/gi, '生态名单'],
  [/Cloudflare\s*(?:503|403|拦截|报错)?/gi, '部分站点访问受限'],
  [/盲区补采工单/g, '待补充线索'],
  [/运维记录/g, '生态动态'],
  [/\b(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/g, '$1'],
  [/\bsubscribers\b/gi, '订阅者'],
  [/战情室|战区|战壕/g, '生态'],
  [/\b(?:pool_tier|signal_score|entity_links|warroom_sitreps|agent_tasks)\b/gi, ''],
];

export function sanitizeSitrepForUser(raw: string): string {
  let text = redactSecrets(String(raw || ''));
  for (const [pattern, replacement] of SITREP_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\s{2,}/g, ' ').replace(/([，。；、])\1+/g, '$1').trim();
  if (!text) return '';
  return sanitizeBrainText(text, 'zh', undefined, '');
}

function cleanList(items: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    const clean = sanitizeSitrepForUser(String(item || '')).replace(/^@+/, '').trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

export function buildPlainChineseChainBriefing(input: ChainPulseSummaryInput): ChainPulseBriefing {
  const chainName = sanitizeSitrepForUser(input.chainName) || '该公链';
  const saCount = Math.max(0, Math.round(Number(input.saCount) || 0));
  const curatedCount = Math.max(0, Math.round(Number(input.curatedCount) || 0));
  const surgingCount = Math.max(0, Math.round(Number(input.surgingCount) || 0));
  const upcomingMilestones = Math.max(0, Math.round(Number(input.upcomingMilestones) || 0));
  const smartEndorsements = Math.max(0, Math.round(Number(input.smartEndorsements) || 0));
  const liveSignals = Math.max(0, Math.round(Number(input.liveSignals) || 0));
  const tvlLabel = input.tvlLabel ? sanitizeSitrepForUser(input.tvlLabel) : '';
  const sectors = cleanList(input.topSectors, 3);
  const projects = cleanList(input.topProjectNames, 3);
  const sanitizedSitrep = input.rawSitrepSummaryZh ? sanitizeSitrepForUser(input.rawSitrepSummaryZh) : '';

  const stageTag =
    saCount >= 5 || curatedCount >= 12 || surgingCount >= 4
      ? '头部活跃扩张期'
      : curatedCount >= 3 || saCount >= 1 || smartEndorsements >= 8
        ? '早期加速成长期'
        : '极早期萌芽观察期';

  const stageMetrics: string[] = [];
  if (tvlLabel) stageMetrics.push(`链上锁仓规模 ${tvlLabel}`);
  stageMetrics.push(`已精选 ${curatedCount} 个项目（其中 S/A 级 ${saCount} 个）`);
  if (surgingCount > 0) stageMetrics.push(`近期飙升异动 ${surgingCount} 个`);
  if (smartEndorsements > 0) stageMetrics.push(`累计聪明钱关注背书 ${smartEndorsements} 次`);

  const stageLineZh = sanitizeBrainText(
    `${chainName} 生态处于${stageTag}：${stageMetrics.join('，')}。`,
    'zh',
    undefined,
    `${chainName} 生态处于${stageTag}，已纳入持续追踪。`,
  );

  const oppParts: string[] = [];
  if (sectors.length > 0) oppParts.push(`主攻赛道集中在 ${sectors.join('、')}`);
  if (projects.length > 0) oppParts.push(`代表关注标的包括 ${projects.join('、')}`);
  if (upcomingMilestones > 0) oppParts.push(`近期有 ${upcomingMilestones} 项明确时间窗口待跟进`);
  if (liveSignals > 0) oppParts.push(`已捕获 ${liveSignals} 条有效生态动态`);
  const oppBody =
    oppParts.length > 0
      ? oppParts.join('，')
      : '目前公开项目样本仍偏早期，建议重点追踪生态官方公告与头部开发者的新动向';

  const opportunityLineZh = sanitizeBrainText(
    `当前主攻方向：${oppBody}。`,
    'zh',
    undefined,
    `当前主攻方向：持续追踪 ${chainName} 官方生态进展与早期项目动态。`,
  );

  const accessNote = /部分站点访问受限/.test(sanitizedSitrep)
    ? '当前存在部分站点访问受限情况，交互前请二次核验官网域名与官方社媒；'
    : '';
  const riskBase =
    saCount === 0 && curatedCount < 3
      ? `${accessNote}该生态仍处极早期，规则与上线节奏变动较快，建议优先零成本测试网或轻仓观察，切勿向未验证合约授权主钱包。`
      : `${accessNote}参与新项目请务必核验官方域名与公告来源，警惕高仿钓鱼链接与未披露锁仓/资格门槛，控制单项目资金敞口并分批交互。`;

  const riskLineZh = sanitizeBrainText(
    `参与与风控提醒：${riskBase}`,
    'zh',
    undefined,
    '参与与风控提醒：交互前请核验官方渠道与域名，控制单项目敞口，切勿盲目授权未知合约。',
  );

  return {
    stageLineZh,
    opportunityLineZh,
    riskLineZh,
    cleanBulletsZh: [stageLineZh, opportunityLineZh, riskLineZh],
  };
}
