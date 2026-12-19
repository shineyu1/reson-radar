/**
 * Pod 2 (Analyst / 研判舱) — Self-QA Health Audit (`pod2-qa.ts`, <130 lines).
 * Inspects analyst task failures, signal retranslation backlog, fallback_raw rate,
 * template campaign summaries, 4-hop Deep Detective coverage, bought-account S-grade leaks,
 * and active dynamic rules.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isEarlyTeaserPipelineEnabled } from '../signal-pipeline/index.js';

export interface Pod2SelfQaReport {
  overall_status: 'pass' | 'warn';
  failed_tasks_24h: number;
  pending_retranslate_count: number;
  fallback_raw_24h: number;
  template_campaign_summaries: number;
  real_deep_detective_count: number;
  curated_total: number;
  bought_gt70_s_grade_count: number;
  active_dynamic_rules_count: number;
  issues: string[];
}

function safeCount(db: DatabaseSync, sql: string, ...params: Array<string | number>): number {
  try {
    const row = db.prepare(sql).get(...params) as { c?: number } | undefined;
    return Number(row?.c || 0);
  } catch {
    return 0;
  }
}

export function runPod2SelfQaAudit(intelDb: DatabaseSync, nowMs = Date.now()): Pod2SelfQaReport {
  const since24h = new Date(nowMs - 24 * 3_600_000).toISOString();

  const failed_tasks_24h = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM agent_tasks WHERE status = 'failed' AND created_at >= ?`,
    since24h,
  );
  const teaserFilter = isEarlyTeaserPipelineEnabled() ? '' : ` AND certainty != 'uncertain_teaser'`;
  const pending_retranslate_count = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM signal_pool WHERE pool_status = 'pending_retranslate'${teaserFilter}`,
  );
  const fallback_raw_24h = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM signal_pool WHERE translation_quality = 'fallback_raw' AND pool_status != 'dismissed'${teaserFilter} AND created_at >= ?`,
    since24h,
  );
  const template_campaign_summaries = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM projects
     WHERE pool_tier IN ('featured', 'tracked')
       AND (campaign_summary_zh LIKE '%待深度核验%' OR campaign_summary_zh LIKE '%项目定位：%' OR campaign_summary_zh LIKE '%[项目档案]%')`,
  );
  const real_deep_detective_count = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM projects
     WHERE pool_tier IN ('featured', 'tracked') AND COALESCE(deep_research_json, '') LIKE '%"handle"%'`,
  );
  const curated_total = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM projects WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')`,
  );
  const bought_gt70_s_grade_count = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM projects
     WHERE bought_account_score >= 70 AND UPPER(grade) = 'S'
       AND COALESCE(funding_verification_status, '') != 'verified'`,
  );
  const active_dynamic_rules_count = safeCount(
    intelDb,
    `SELECT COUNT(*) AS c FROM dynamic_signal_rules WHERE enabled = 1`,
  );

  const issues: string[] = [];
  if (pending_retranslate_count > 0) issues.push(`${pending_retranslate_count} signals awaiting retranslation`);
  if (bought_gt70_s_grade_count > 0) issues.push(`${bought_gt70_s_grade_count} high bought-account (>=70) projects still graded S without VC verification`);
  if (failed_tasks_24h >= 5) issues.push(`${failed_tasks_24h} failed analyst tasks in last 24h`);
  if (fallback_raw_24h >= 5) issues.push(`${fallback_raw_24h} fallback_raw signals in last 24h`);

  return {
    overall_status: issues.length === 0 ? 'pass' : 'warn',
    failed_tasks_24h,
    pending_retranslate_count,
    fallback_raw_24h,
    template_campaign_summaries,
    real_deep_detective_count,
    curated_total,
    bought_gt70_s_grade_count,
    active_dynamic_rules_count,
    issues,
  };
}
