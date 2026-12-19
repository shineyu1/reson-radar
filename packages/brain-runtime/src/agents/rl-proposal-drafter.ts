/**
 * Chinese Approval Proposal & Growth Case Drafter (`<220` lines).
 * Produces concrete, plain-Chinese L2 approval cards for `upgrade_chain_heat`,
 * `promote_hunter_s`, and `promote_win` (with publish-ready `tweetDraftZh`),
 * with optional free local Magpie (`group/group`) polish and deterministic fallback.
 */

import { Agent } from '@mastra/core/agent';
import { ROLE_LIMITS, type ResolvedBrainRuntimeConfig } from '../config.js';
import type { MastraGatewayClient } from '../gateway.js';
import { extractJsonObject, sanitizeBrainText } from '../payload-trimmer.js';
import { redactSecrets } from '../redaction.js';

export type RlProposalKind = 'upgrade_chain_heat' | 'promote_hunter_s' | 'promote_win';

export interface RlProposalDraftInput {
  kind: RlProposalKind;
  targetKey: string;
  displayName?: string;
  metrics: Record<string, string | number>;
  evidenceBullets?: string[];
  baselineNote?: string;
}

export interface RlProposalDraftOutput {
  titleZh: string;
  summaryZh: string;
  actionLabelZh: string;
  tweetDraftZh?: string;
  usedLlm: boolean;
}

export interface RlProposalDraftOptions {
  gateway?: MastraGatewayClient;
  config?: ResolvedBrainRuntimeConfig;
  enableLlm?: boolean;
}

const DRAFT_LLM_TIMEOUT_MS = 6_000;
const CJK_RE = /[\u4e00-\u9fff]{4,}/;

const SYSTEM_INSTRUCTIONS = [
  'You are AlphaRadar Chinese Operations Editor. Polish the L2 approval card into crisp, plain Chinese.',
  '- Keep ALL concrete numbers, handles, dates, and ratios accurate (never invent metrics).',
  '- NEVER use relative time words (今日/今天/明天/昨天/today/tomorrow/yesterday) or internal system jargon (SQLite/MCP/Mastra/JSON/WriteGate).',
  '- Return ONLY JSON: {"summaryZh":"简明中文审批摘要（<=220字）","tweetDraftZh":"仅 promote_win 需填，可直接发推的中文复盘文案（<=240字）"}',
].join('\n');

function pickNum(metrics: Record<string, string | number>, keys: string[]): number | null {
  for (const k of keys) {
    const v = metrics[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.replace(/[%xX,]/g, '').trim());
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function pickStr(metrics: Record<string, string | number>, keys: string[]): string {
  for (const k of keys) {
    const v = metrics[k];
    if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
  }
  return '';
}

const formatPct = (raw: number | null): string =>
  raw === null ? '待补充' : `${Math.round((raw > 0 && raw <= 1 ? raw * 100 : raw) * 10) / 10}%`;

const formatCount = (raw: number | null): string =>
  raw === null ? '待补充' : raw >= 10_000 ? `${(raw / 10_000).toFixed(1)}万` : String(Math.round(raw));

const cleanZh = (text: string, fallback: string): string =>
  sanitizeBrainText(redactSecrets(text), 'zh', undefined, fallback);

function formatBullets(bullets?: string[], baselineNote?: string): string {
  const parts = (bullets || []).slice(0, 3).map((b) => cleanZh(String(b || ''), '')).filter(Boolean).map((c) => `• ${c}`);
  if (baselineNote?.trim()) {
    const note = cleanZh(baselineNote, '');
    if (note) parts.push(`• 参考基线：${note}`);
  }
  return parts.length > 0 ? `\n${parts.join('\n')}` : '';
}

export function buildDeterministicProposalDraft(input: RlProposalDraftInput): RlProposalDraftOutput {
  const target = redactSecrets(String(input.targetKey || '')).trim().replace(/^@+/, '');
  const label = cleanZh(input.displayName || target || '目标对象', target || '目标对象');
  const m = input.metrics || {};
  const extra = formatBullets(input.evidenceBullets, input.baselineNote);

  if (input.kind === 'upgrade_chain_heat') {
    const discovered = pickNum(m, ['discoveredCount', 'discovered_count', 'projectCount', 'projects_count', 'totalProjects', 'total']);
    const saCount = pickNum(m, ['saCount', 'sa_count', 'promoted_sa_count']);
    const bCount = pickNum(m, ['bCount', 'b_count', 'promoted_b_count']);
    const saRatio = pickNum(m, ['saRatio', 'sa_ratio', 'saPct']) ?? (discovered && saCount !== null ? saCount / discovered : null);
    const sabRatio = pickNum(m, ['sabRatio', 'sab_ratio', 'sabPct']) ?? (discovered && saCount !== null && bCount !== null ? (saCount + bCount) / discovered : null);
    const ratioDesc = sabRatio !== null
      ? `S/A 级占比 ${formatPct(saRatio)}（S/A/B 合计占比 ${formatPct(sabRatio)}）`
      : `S/A 级占比 ${formatPct(saRatio)}${bCount !== null ? `，B 级 ${Math.round(bCount)} 个` : ''}`;
    return {
      titleZh: cleanZh(`新链升级申请｜${label}（冷链 24h → 热链 6h）`, `新链升级申请｜${label}`),
      summaryZh: cleanZh(
        `公链「${label}」生态活跃度显著提升：累计发现项目 ${discovered !== null ? `${Math.round(discovered)} 个` : '多个'}，其中${ratioDesc}。建议将巡查频率由冷链 24h 升级为热链 6h，更快捕捉早期新盘与关键窗口。${extra}`,
        `建议将公链「${label}」从冷链 24h 升级为热链 6h。`,
      ),
      actionLabelZh: '批准升级为热链（6h 巡查）',
      usedLlm: false,
    };
  }

  if (input.kind === 'promote_hunter_s') {
    const handleLabel = target ? `@${target}` : label;
    const earlyHits = pickNum(m, ['earlyHits', 'early_hits', 'hits']);
    const samples = pickNum(m, ['sampleCount', 'sample_count', 'samples', 'total']);
    const noiseRatio = pickNum(m, ['noiseRatio', 'noise_ratio', 'noisePct', 'noise_rate']);
    return {
      titleZh: cleanZh(`顶级猎手晋级申请｜${handleLabel} → S 级高权信源`, `顶级猎手晋级申请｜${handleLabel}`),
      summaryZh: cleanZh(
        `信源 ${handleLabel}（${label}）表现稳定：统计样本 ${samples !== null ? `${Math.round(samples)} 条` : '达标'}，早期命中 ${earlyHits !== null ? `${Math.round(earlyHits)} 次` : '多次'}，噪音率仅 ${formatPct(noiseRatio)}。建议晋升为 S 级高权信源，提高其新关注与早期信号的发现优先级。${extra}`,
        `建议将信源 ${handleLabel} 晋升为 S 级高权信源。`,
      ),
      actionLabelZh: '批准晋升 S 级高权信源',
      usedLlm: false,
    };
  }

  const handleTag = target ? `@${target}` : label;
  const firstSeenRaw = pickStr(m, ['firstSeenAt', 'first_seen_at', 'firstSeenDate', 'first_seen_date']);
  const firstSeenDate = /^\d{4}-\d{2}-\d{2}/.test(firstSeenRaw) ? firstSeenRaw.slice(0, 10) : (firstSeenRaw || '早期阶段');
  const initF = pickNum(m, ['firstSeenFollowers', 'first_seen_followers', 'initialFollowers', 'initial_followers']);
  const currF = pickNum(m, ['currentFollowers', 'current_followers', 'latestFollowers', 'latest_followers']);
  const mult = pickNum(m, ['multiplier', 'growthMultiplier', 'growth_x']) ??
    (initF && currF && initF > 0 ? Math.round((currF / initF) * 10) / 10 : null);
  const chainLabel = pickStr(m, ['chainLabel', 'chain_label', 'chain', 'chainSlug', 'chain_slug']);
  const growthText = initF !== null && currF !== null
    ? `初始粉丝 ${formatCount(initF)} → 当前 ${formatCount(currF)}${mult !== null ? `（约 ${mult}x 增长）` : ''}`
    : mult !== null ? `关注规模实现约 ${mult}x 增长` : '社区关注度与市场热度持续走强';

  return {
    titleZh: cleanZh(`历史战绩收录申请｜${handleTag}（${label}）`, `历史战绩收录申请｜${handleTag}`),
    summaryZh: cleanZh(
      `项目 ${handleTag}（${label}${chainLabel ? ` / ${chainLabel}` : ''}）于 ${firstSeenDate} 被首次捕获，${growthText}。各项公开进展清晰，建议正式收录至历史战绩并归档复盘。${extra}`,
      `建议将 ${handleTag} 正式收录至历史战绩。`,
    ),
    actionLabelZh: '批准收录历史战绩',
    tweetDraftZh: cleanZh(
      `【早期发现复盘】${firstSeenDate} 我们第一时间捕获早期项目 ${handleTag}${chainLabel ? `（${chainLabel} 生态）` : ''}，当时关注基数仅 ${formatCount(initF)}，截至目前${growthText}。好项目往往在极早期就有可追踪的链上与核心开发者信号，持续追踪比盲目追高更重要。`,
      `【早期发现复盘】${firstSeenDate} 捕获早期项目 ${handleTag}，${growthText}。`,
    ),
    usedLlm: false,
  };
}

export async function draftRlProposalCard(
  input: RlProposalDraftInput,
  opts?: RlProposalDraftOptions,
): Promise<RlProposalDraftOutput> {
  const base = buildDeterministicProposalDraft(input);
  if (!opts?.enableLlm || !opts.gateway || !opts.config) return base;
  const { gateway, config } = opts;

  const prompt = [
    `Proposal kind: ${input.kind}`,
    `Target: ${redactSecrets(String(input.targetKey || ''))} (${redactSecrets(String(input.displayName || ''))})`,
    `Metrics: ${JSON.stringify(input.metrics || {})}`,
    `Draft title: ${base.titleZh}`,
    `Draft summaryZh: ${base.summaryZh}`,
    base.tweetDraftZh ? `Draft tweetDraftZh: ${base.tweetDraftZh}` : '',
    'Polish into concise, natural plain Chinese JSON while preserving every concrete date and number.',
  ].filter(Boolean).join('\n');

  const deadlineAt = Date.now() + DRAFT_LLM_TIMEOUT_MS;
  try {
    const llmRun = await gateway.runWithModelFallback(
      { preferredModel: config.primaryModel, priority: ROLE_LIMITS.CHIEF.priority, maxAttempts: 2, caller: 'rl-drafter' },
      async ({ model }) => {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs < 1_000) throw new Error('DRAFT_PROPOSAL_TIMEOUT');
        const agent = new Agent({ id: 'rl-proposal-drafter', name: 'AlphaRadar RL Proposal Drafter', instructions: SYSTEM_INSTRUCTIONS, model });
        return agent.generate(prompt, { maxSteps: 1, abortSignal: AbortSignal.timeout(remainingMs), modelSettings: { temperature: 0.2, maxOutputTokens: Math.min(700, config.maxOutputTokens) } });
      },
    );
    const parsed = extractJsonObject<Record<string, unknown>>(llmRun.value.text || '');
    const rawSummary = typeof parsed?.summaryZh === 'string' ? parsed.summaryZh.trim() : '';
    if (!rawSummary || !CJK_RE.test(rawSummary)) return base;

    const summaryZh = cleanZh(rawSummary, base.summaryZh).slice(0, 320);
    if (!CJK_RE.test(summaryZh)) return base;

    let tweetDraftZh = base.tweetDraftZh;
    if (input.kind === 'promote_win') {
      const rawTweet = typeof parsed?.tweetDraftZh === 'string' ? parsed.tweetDraftZh.trim() : '';
      if (rawTweet && CJK_RE.test(rawTweet)) {
        const cleaned = cleanZh(rawTweet, base.tweetDraftZh || '').slice(0, 280);
        if (CJK_RE.test(cleaned)) tweetDraftZh = cleaned;
      }
    }
    return { titleZh: base.titleZh, summaryZh, actionLabelZh: base.actionLabelZh, ...(input.kind === 'promote_win' && tweetDraftZh ? { tweetDraftZh } : {}), usedLlm: true };
  } catch {
    return base;
  }
}
