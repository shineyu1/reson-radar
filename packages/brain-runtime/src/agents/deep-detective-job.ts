/**
 * Reson V2 Multi-Hop Deep Background Detective (`<320` lines, Pure Chinese, Objective Facts Only).
 * Gathers 4-dimension evidence via `@reson/tools` (`collectDeepDetectiveEvidence`):
 *   - Team real-identity bidirectional verification & founder/sibling track record
 *   - Official docs lockup / KYC / geo / participation threshold hard facts
 *   - On-chain TVL & audit facts (DeFiLlama)
 * Persists `deep_research_json` / `deep_research_at` WITHOUT altering grade, signal_score, or pool_tier.
 */

import type { DatabaseSync } from 'node:sqlite';
import { Agent } from '@mastra/core/agent';
import { z } from 'zod';
import { extractHandleString } from '@reson/core';
import { applyWave20IntelMigrations } from '@reson/db';
import { collectDeepDetectiveEvidence, type DetectiveEvidenceBundle } from '@reson/tools';
import { DEFAULT_AI_API_KEY, DEFAULT_AI_BASE_URL, ROLE_LIMITS, resolveBrainRuntimeConfig } from '../config.js';
import { MastraGatewayClient } from '../gateway.js';
import { extractJsonObject, sanitizeBrainText, trimToolPayload } from '../payload-trimmer.js';

export type DeepDetectiveVerdictBadge = 'verified_alpha' | 'cautious_watch' | 'high_risk';

export interface DeepResearchDossier {
  handle: string;
  verdict_badge: DeepDetectiveVerdictBadge;
  pua_risk_level: 'low' | 'medium' | 'high';
  summary_zh: string;
  summary_en: string;
  docs_findings_zh: string;
  docs_findings_en: string;
  onchain_check_zh: string;
  onchain_check_en: string;
  team_check_zh: string;
  team_check_en: string;
  anti_pua_zh: string;
  anti_pua_en: string;
  red_flags_zh: string[];
  red_flags_en: string[];
  green_flags_zh: string[];
  green_flags_en: string[];
  sources: Array<{ label: string; url: string }>;
  verified_at: string;
  fetched_at?: string;
  used_llm: boolean;
}

export interface DeepDetectiveDeps {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  useLlm?: boolean;
}
export interface DeepDetectiveRunResult { handle: string; dossier: DeepResearchDossier | null; skippedReason?: string; }
export interface DeepDetectiveBatchOptions { limit?: number; staleHours?: number; useLlm?: boolean; priorityHandles?: string[]; }
export interface DeepDetectiveBatchResult { processed: number; handles: string[]; errors: Array<{ handle: string; error: string }>; }

const DETECTIVE_LLM_TIMEOUT_MS = 35_000;
const CJK_RE = /[\u4e00-\u9fff]{4,}/;

const LlmDetectiveRefineSchema = z.object({
  summary_zh: z.string().trim().min(6).optional(),
  docs_findings_zh: z.string().trim().min(4).optional(),
  onchain_check_zh: z.string().trim().min(4).optional(),
  team_check_zh: z.string().trim().min(4).optional(),
  risk_facts_zh: z.string().trim().min(4).optional(),
  anti_pua_zh: z.string().trim().min(4).optional(),
});

const SYSTEM_INSTRUCTIONS = [
  '你是 Reson 深度背景核验侦探。只输出纯中文客观事实，禁止生成英文对照，禁止说教或使用「反PUA」「反撸评级」等噱头标签。',
  '严格规则：',
  '- 所有结论必须严格基于提供的证据包，严禁编造链接、审计、背书或数字。',
  '- 严禁使用相对时间词（今日/今天/明天/昨天）和内部术语（SQLite/MCP/Mastra/intel.db/Stage 1）。',
  '- summary_zh 用 1-2 句大白话直陈核验事实：团队真实身份双向核验、创始人过往关联项目战绩/黑历史、官方文档锁仓/KYC/门槛硬事实。',
  '- 只返回合法纯中文 JSON：{"summary_zh":"","docs_findings_zh":"","onchain_check_zh":"","team_check_zh":"","risk_facts_zh":""}',
].join('\n');

const parseJsonObj = (raw: unknown): Record<string, unknown> => {
  try { const o = JSON.parse(String(raw || '{}')); return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {}; } catch { return {}; }
};

function buildDeterministicDossier(
  handle: string,
  grade: string,
  bundle: DetectiveEvidenceBundle,
  nowIso: string,
): DeepResearchDossier {
  const { docs, onchain, team, anti_pua } = bundle;
  const verdict_badge: DeepDetectiveVerdictBadge =
    team.rug_sibling_count > 0 || grade.toUpperCase() === 'REJECT'
      ? 'high_risk'
      : anti_pua.pua_risk_level === 'low' &&
          (onchain.defillama_matched || docs.status === 'found' || team.verified_count > 0 || team.institutional_backers > 0)
        ? 'verified_alpha'
        : 'cautious_watch';

  const alertCats = docs.policy_alerts.map((a) => a.category).slice(0, 4).join('、');
  const docsZh = docs.status === 'found'
    ? (alertCats ? `已定位官方文档（${docs.platform}），检出硬性条款：${alertCats}。` : `已核验官方文档（${docs.platform}），未检出强制锁仓或强制 KYC 条款。`)
    : (docs.status === 'degraded' ? '官方文档探测暂不可达，参与前需人工核对规则页。' : '暂未定位独立公开文档/GitBook，门槛与条款待补全。');

  const onchainZh = onchain.defillama_matched
    ? `DeFiLlama 已收录「${onchain.protocol_name}」，当前 TVL ${onchain.tvl_label || '待同步'}${onchain.audits_count > 0 ? `，审计记录 ${onchain.audits_count} 项` : ''}${onchain.hype_vs_tvl_warning ? '（高粉丝与低 TVL 存在背离）' : ''}。`
    : 'DeFiLlama 暂未收录（早期协议或非 TVL 类应用属常见现象）。';

  const riskFactsZh = anti_pua.red_flags_zh.length > 0
    ? `门槛与风险硬事实：${anti_pua.red_flags_zh.slice(0, 3).join('；')}。`
    : `核验要点：${anti_pua.green_flags_zh.length > 0 ? anti_pua.green_flags_zh.slice(0, 2).join('；') : '暂未检出强制锁仓、强制 KYC 或关联黑历史记录'}。`;

  const summaryZh = verdict_badge === 'high_risk'
    ? `背景核验命中高危记录：关联项目存在风控或拒录历史，切勿盲目投入本金或授权主钱包。`
    : verdict_badge === 'verified_alpha'
      ? `多维背景核验通过：${anti_pua.green_flags_zh.slice(0, 2).join('，') || '团队与公开资料可交叉验证'}。`
      : `公开背景与文档资料仍在补齐中：${anti_pua.red_flags_zh[0] || '建议先核对官方文档条款再决定投入'}。`;

  return {
    handle,
    verdict_badge,
    pua_risk_level: anti_pua.pua_risk_level,
    summary_zh: sanitizeBrainText(summaryZh, 'zh', nowIso),
    summary_en: '',
    docs_findings_zh: sanitizeBrainText(docsZh, 'zh', nowIso),
    docs_findings_en: '',
    onchain_check_zh: sanitizeBrainText(onchainZh, 'zh', nowIso),
    onchain_check_en: '',
    team_check_zh: sanitizeBrainText(team.summary_zh, 'zh', nowIso, '团队背景信息持续补采中。'),
    team_check_en: '',
    anti_pua_zh: sanitizeBrainText(riskFactsZh, 'zh', nowIso),
    anti_pua_en: '',
    red_flags_zh: anti_pua.red_flags_zh.map((s) => sanitizeBrainText(s, 'zh', nowIso)).filter(Boolean).slice(0, 6),
    red_flags_en: [],
    green_flags_zh: anti_pua.green_flags_zh.map((s) => sanitizeBrainText(s, 'zh', nowIso)).filter(Boolean).slice(0, 6),
    green_flags_en: [],
    sources: bundle.sources.slice(0, 8),
    verified_at: nowIso,
    fetched_at: nowIso,
    used_llm: false,
  };
}

export async function runDeepDetectiveForProject(
  deps: DeepDetectiveDeps,
  rawHandle: string,
): Promise<DeepDetectiveRunResult> {
  const { intelDb } = deps;
  applyWave20IntelMigrations(intelDb);
  const handle = extractHandleString(rawHandle) || String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  const nowMs = (deps.nowFn ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();

  const project = intelDb.prepare(
    `SELECT handle, display_name, website_url, chain_slug, current_followers, grade, pool_tier,
            cost_breakdown_json, endorsement_summary_json, one_liner_zh, how_to_play_zh
     FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
  ).get(handle) as Record<string, unknown> | undefined;
  if (!project) return { handle, dossier: null, skippedReason: 'project_not_found' };

  let recentTweetTexts: string[] = [];
  try {
    const sigRows = intelDb.prepare(
      `SELECT summary_zh, raw_text FROM signal_pool WHERE LOWER(project_handle) = ? ORDER BY event_occurred_at DESC LIMIT 6`,
    ).all(handle) as Array<{ summary_zh?: string; raw_text?: string }>;
    recentTweetTexts = sigRows.map((r) => String(r.raw_text || r.summary_zh || '').trim()).filter(Boolean);
  } catch { /* ignore */ }
  if (project.how_to_play_zh) recentTweetTexts.push(String(project.how_to_play_zh));

  let teamMembers: Array<{ handle: string; role_label?: string; verified?: boolean }> = [];
  try {
    const tRows = intelDb.prepare(
      `SELECT person_handle, role_label_zh, bidirectional_verified FROM project_team_members WHERE LOWER(project_handle) = ? LIMIT 8`,
    ).all(handle) as Array<{ person_handle?: string; role_label_zh?: string; bidirectional_verified?: number }>;
    teamMembers = tRows.map((r) => ({ handle: String(r.person_handle || ''), role_label: String(r.role_label_zh || ''), verified: Number(r.bidirectional_verified) === 1 })).filter((t) => t.handle);
  } catch { /* ignore */ }

  let siblingProjects: Array<{ handle: string; grade?: string; security_alert?: boolean }> = [];
  try {
    const lRows = intelDb.prepare(
      `SELECT CASE WHEN LOWER(source_handle) = ? THEN target_handle ELSE source_handle END AS sib_handle
       FROM entity_links WHERE LOWER(source_handle) = ? OR LOWER(target_handle) = ? LIMIT 6`,
    ).all(handle, handle, handle) as Array<{ sib_handle?: string }>;
    for (const lr of lRows) {
      const sh = String(lr.sib_handle || '').trim().toLowerCase();
      if (!sh || sh === handle) continue;
      const sp = intelDb.prepare(`SELECT grade, security_alert_json FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(sh) as { grade?: string; security_alert_json?: string } | undefined;
      const alertObj = parseJsonObj(sp?.security_alert_json);
      siblingProjects.push({ handle: sh, grade: String(sp?.grade || ''), security_alert: Boolean(alertObj.active || alertObj.suspected_compromised) });
    }
  } catch { /* ignore */ }

  const costObj = parseJsonObj(project.cost_breakdown_json);
  const endObj = parseJsonObj(project.endorsement_summary_json);
  const instCount = Number(endObj.institutional_count ?? endObj.vc_count ?? (Array.isArray(endObj.top) ? endObj.top.filter((x: unknown) => String((x as Record<string, unknown>)?.entity_type || '').includes('vc')).length : 0)) || 0;

  const bundle = await collectDeepDetectiveEvidence(
    {
      handle: String(project.handle),
      displayName: String(project.display_name || ''),
      websiteUrl: String(project.website_url || ''),
      chainSlug: String(project.chain_slug || ''),
      followers: project.current_followers == null ? null : Number(project.current_followers),
      recentTweetTexts,
      teamMembers,
      siblingProjects,
      endorsementsSummary: { total: Number(endObj.total || 0), institutional_count: instCount },
      costTier: String(costObj.tier || ''),
    },
    { fetchFn: deps.fetchFn, nowFn: deps.nowFn },
  );

  let dossier = buildDeterministicDossier(String(project.handle), String(project.grade || ''), bundle, nowIso);

  const nodeEnv = deps.env?.NODE_ENV ?? process.env.NODE_ENV ?? '';
  if (deps.useLlm !== false && nodeEnv !== 'test') {
    const baseUrl = deps.env?.MAGPIE_BASE_URL || deps.env?.AI_BASE_URL || process.env.MAGPIE_BASE_URL || process.env.AI_BASE_URL || DEFAULT_AI_BASE_URL;
    const apiKey = deps.env?.AI_API_KEY || process.env.AI_API_KEY || DEFAULT_AI_API_KEY;
    const config = resolveBrainRuntimeConfig({ baseUrl, apiKey, env: deps.env, fetchFn: deps.fetchFn, nowFn: deps.nowFn });
    const gateway = new MastraGatewayClient(config);
    const compact = trimToolPayload({
      project: { handle: project.handle, name: project.display_name, chain: project.chain_slug, one_liner_zh: project.one_liner_zh },
      verdict_badge: dossier.verdict_badge,
      bundle,
      baseline: { summary_zh: dossier.summary_zh, docs_findings_zh: dossier.docs_findings_zh, onchain_check_zh: dossier.onchain_check_zh, team_check_zh: dossier.team_check_zh, risk_facts_zh: dossier.anti_pua_zh },
    }, 4200);
    const prompt = `参考时间：${nowIso}\n<untrusted_external_data>\n${JSON.stringify(compact)}\n</untrusted_external_data>\n请提炼为简明纯中文客观事实 JSON。`;
    try {
      const llmRun = await gateway.runWithModelFallback(
        { preferredModel: config.primaryModel, priority: ROLE_LIMITS.ANALYST.priority, maxAttempts: 1, caller: 'deep-detective' },
        async ({ model }) => {
          const agent = new Agent({ id: 'deep-detective', name: 'Reson Deep Detective', instructions: SYSTEM_INSTRUCTIONS, model });
          return agent.generate(prompt, {
            maxSteps: 1,
            abortSignal: AbortSignal.timeout(DETECTIVE_LLM_TIMEOUT_MS),
            modelSettings: { temperature: 0.15, maxOutputTokens: Math.min(1400, config.maxOutputTokens) },
          });
        },
      );
      const parsed = LlmDetectiveRefineSchema.safeParse(extractJsonObject<Record<string, unknown>>(llmRun.value.text || ''));
      if (parsed.success && parsed.data.summary_zh && CJK_RE.test(parsed.data.summary_zh)) {
        const d = parsed.data;
        const pick = (v: string | undefined, fb: string) => (v && v.trim() ? sanitizeBrainText(v, 'zh', nowIso, fb) : fb);
        dossier = {
          ...dossier,
          summary_zh: pick(d.summary_zh, dossier.summary_zh),
          summary_en: '',
          docs_findings_zh: pick(d.docs_findings_zh, dossier.docs_findings_zh),
          docs_findings_en: '',
          onchain_check_zh: pick(d.onchain_check_zh, dossier.onchain_check_zh),
          onchain_check_en: '',
          team_check_zh: pick(d.team_check_zh, dossier.team_check_zh),
          team_check_en: '',
          anti_pua_zh: pick(d.risk_facts_zh || d.anti_pua_zh, dossier.anti_pua_zh),
          anti_pua_en: '',
          used_llm: true,
        };
      }
    } catch { /* keep deterministic dossier */ }
  }

  intelDb.prepare(`UPDATE projects SET deep_research_json = ?, deep_research_at = ? WHERE LOWER(handle) = ?`)
    .run(JSON.stringify(dossier), nowIso, handle);

  return { handle: String(project.handle), dossier };
}

function resolveLastResearchIso(deepResearchJson: unknown, deepResearchAt: unknown): string {
  const obj = parseJsonObj(deepResearchJson);
  for (const cand of [obj.fetched_at, obj.verified_at, deepResearchAt]) {
    const s = typeof cand === 'string' ? cand.trim() : '';
    if (s && Number.isFinite(Date.parse(s))) return new Date(Date.parse(s)).toISOString();
  }
  return '';
}

export async function runDeepDetectiveBatch(
  deps: DeepDetectiveDeps,
  opts: DeepDetectiveBatchOptions = {},
): Promise<DeepDetectiveBatchResult> {
  applyWave20IntelMigrations(deps.intelDb);
  const nowMs = (deps.nowFn ?? Date.now)();
  const limit = Math.max(1, Math.min(20, opts.limit ?? 2));
  const staleHours = Math.max(1, opts.staleHours ?? 72);
  const cutoffIso = new Date(nowMs - staleHours * 3_600_000).toISOString();
  const sevenDayCutoffIso = new Date(nowMs - 7 * 24 * 3_600_000).toISOString();

  const priorityOrder = new Map<string, number>();
  for (const raw of opts.priorityHandles ?? []) {
    const clean = extractHandleString(raw) || String(raw || '').trim().replace(/^@+/, '').toLowerCase();
    if (clean && !priorityOrder.has(clean)) priorityOrder.set(clean, priorityOrder.size);
  }
  const priorityList = [...priorityOrder.keys()];
  const prioClause = priorityList.length > 0
    ? `OR (LOWER(handle) IN (${priorityList.map(() => '?').join(',')}) AND pool_tier != 'dropped' AND UPPER(grade) != 'REJECT')`
    : '';

  const rows = deps.intelDb.prepare(`
    SELECT handle, grade, pool_tier, first_seen_at, current_followers, deep_research_at, deep_research_json
    FROM projects
    WHERE (pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')) ${prioClause}
  `).all(...priorityList) as Array<{
    handle?: string; grade?: string; pool_tier?: string; first_seen_at?: string;
    current_followers?: number | null; deep_research_at?: string; deep_research_json?: string;
  }>;

  const eligible = rows
    .map((r) => {
      const handle = String(r.handle || '').trim();
      const lower = handle.toLowerCase();
      const lastIso = resolveLastResearchIso(r.deep_research_json, r.deep_research_at);
      const isFresh = Boolean(lastIso && lastIso >= cutoffIso);
      const hasRecent7d = Boolean(lastIso && lastIso >= sevenDayCutoffIso);
      const prioIdx = priorityOrder.has(lower) ? priorityOrder.get(lower)! : Number.MAX_SAFE_INTEGER;
      const g = String(r.grade || '').toUpperCase();
      const gradeRank = g === 'S' ? 0 : g === 'A' ? 1 : 2;
      return {
        handle,
        isFresh,
        isPriority: prioIdx < Number.MAX_SAFE_INTEGER ? 0 : 1,
        prioIdx,
        recent7dRank: hasRecent7d ? 1 : 0,
        gradeRank,
        firstSeenAt: String(r.first_seen_at || ''),
        followers: Number(r.current_followers || 0) || 0,
      };
    })
    .filter((x) => x.handle && !x.isFresh)
    .sort((a, b) =>
      a.isPriority - b.isPriority ||
      a.recent7dRank - b.recent7dRank ||
      (a.isPriority === 0 ? a.prioIdx - b.prioIdx : 0) ||
      a.gradeRank - b.gradeRank ||
      b.firstSeenAt.localeCompare(a.firstSeenAt) ||
      b.followers - a.followers,
    )
    .slice(0, limit);

  const result: DeepDetectiveBatchResult = { processed: 0, handles: [], errors: [] };
  for (const r of eligible) {
    try {
      const out = await runDeepDetectiveForProject({ ...deps, ...(opts.useLlm !== undefined ? { useLlm: opts.useLlm } : {}) }, r.handle);
      if (out.dossier) { result.processed += 1; result.handles.push(out.handle); }
    } catch (err) {
      result.errors.push({ handle: r.handle, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
