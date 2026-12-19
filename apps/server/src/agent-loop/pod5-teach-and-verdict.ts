/**
 * Stage 5 — Owner Teach-Rule Skill Persistence, Retroactive Curated Pool Sweep &
 * Owner 1-Click Project Verdict Orchestrator (`pod5-teach-and-verdict.ts`, <220L).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { appendTaughtRuleToTriageSkill } from '@reson/brain-runtime';
import {
  DynamicRuleRepository,
  OwnerFeedbackRepository,
  ProjectTransitionRepository,
  type DynamicRuleKind,
} from '@reson/db';
import { cleanFeedbackHandle } from './feedback-helpers.js';
import { applyCrossPodOutcomeCredit, type CrossPodCreditSummary } from './rl-cross-pod-credit.js';

const TRIAGE_SKILL_REPO_PATH = 'governance/skills/triage-and-scam-defense.md';

export interface TeachRuleExecutionInput {
  intelDb: DatabaseSync;
  governanceDir: string;
  instruction: string;
  ruleKind: DynamicRuleKind;
  pattern: string;
  description: string;
  actor: string;
  nowIso: string;
}

function buildNoiseMatcher(pattern: string): ((haystack: string) => boolean) | null {
  const raw = String(pattern || '').trim();
  if (!raw) return null;
  const regexLiteral = raw.match(/^\/(.+)\/([a-z]*)$/i);
  if (regexLiteral?.[1]) {
    try {
      const flags = regexLiteral[2]?.includes('i') ? regexLiteral[2] : `${regexLiteral[2] || ''}i`;
      const re = new RegExp(regexLiteral[1], flags);
      return (text) => re.test(text);
    } catch { /* fall through to literal */ }
  }
  const tokens = raw
    .split(/[|｜,，、;；]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2);
  if (tokens.length === 0) {
    const low = raw.toLowerCase();
    return (text) => text.toLowerCase().includes(low);
  }
  return (text) => {
    const hay = text.toLowerCase();
    return tokens.some((tok) => hay.includes(tok));
  };
}

export function runRetroactiveCuratedPoolSweep(
  intelDb: DatabaseSync,
  ruleKind: DynamicRuleKind,
  pattern: string,
  nowIso: string,
): string[] {
  if (ruleKind !== 'noise_pattern' && ruleKind !== 'handle_mute') return [];
  const cleanPat = String(pattern || '').trim();
  if (!cleanPat) return [];

  const rows = intelDb
    .prepare(
      `SELECT handle, COALESCE(pool_tier, 'featured') AS pool_tier,
              COALESCE(display_name, '') AS display_name,
              COALESCE(sector_narrative, '') AS sector_narrative,
              COALESCE(one_liner_zh, '') AS one_liner_zh,
              COALESCE(one_liner_en, '') AS one_liner_en,
              COALESCE(why_worth_zh, '') AS why_worth_zh,
              COALESCE(why_worth_en, '') AS why_worth_en,
              COALESCE(how_to_play_zh, '') AS how_to_play_zh,
              COALESCE(how_to_play_en, '') AS how_to_play_en,
              COALESCE(risk_note_zh, '') AS risk_note_zh,
              COALESCE(website_url, '') AS website_url
       FROM projects
       WHERE pool_tier IN ('featured', 'tracked')`,
    )
    .all() as Array<Record<string, string>>;

  const targetHandle = cleanFeedbackHandle(cleanPat);
  const matcher = ruleKind === 'noise_pattern' ? buildNoiseMatcher(cleanPat) : null;
  const targetTier = ruleKind === 'handle_mute' ? 'dropped' : 'archived';
  const reasonZh =
    ruleKind === 'handle_mute'
      ? `命中站长静音规则 @${targetHandle}，已移出精选池（7日内可撤回）`
      : `命中站长教学排雷规则「${cleanPat.slice(0, 60)}」，已移出精选池（7日内可撤回）`;
  const reasonEn =
    ruleKind === 'handle_mute'
      ? `Matched owner mute rule @${targetHandle}; demoted from curated pool (reversible within 7d)`
      : `Matched owner taught noise rule "${cleanPat.slice(0, 60)}"; demoted from curated pool (reversible within 7d)`;

  const updateStmt = intelDb.prepare(
    `UPDATE projects
     SET pool_tier = ?, pool_reason_zh = ?, pool_reason_en = ?, updated_at = ?
     WHERE handle = ?`,
  );
  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const demoted: string[] = [];

  for (const row of rows) {
    const handle = String(row.handle || '').trim();
    if (!handle) continue;
    let matched = false;
    if (ruleKind === 'handle_mute') {
      matched = handle.toLowerCase() === targetHandle;
    } else if (matcher) {
      const corpus = [
        handle, row.display_name, row.sector_narrative, row.one_liner_zh, row.one_liner_en,
        row.why_worth_zh, row.why_worth_en, row.how_to_play_zh, row.how_to_play_en,
        row.risk_note_zh, row.website_url,
      ].join('\n');
      matched = matcher(corpus);
    }
    if (!matched) continue;

    try {
      updateStmt.run(targetTier, reasonZh, reasonEn, nowIso, handle);
    } catch {
      intelDb
        .prepare(`UPDATE projects SET pool_tier = ?, updated_at = ? WHERE handle = ?`)
        .run(targetTier, nowIso, handle);
    }
    try {
      transitionRepo.record({
        projectHandle: handle,
        transitionType: 'pool_demotion',
        fromValue: row.pool_tier || 'featured',
        toValue: targetTier,
        reasonZh,
        reasonEn,
        actor: 'owner_teach_rule',
        createdAt: nowIso,
      });
    } catch { /* ignore minimal schema */ }
    demoted.push(handle);
  }
  return demoted;
}

export function executeTeachRuleAndRetroSweep(input: TeachRuleExecutionInput) {
  const ruleRepo = new DynamicRuleRepository(input.intelDb);
  const fbRepo = new OwnerFeedbackRepository(input.intelDb);
  const rule = ruleRepo.createRule({
    ruleKind: input.ruleKind,
    pattern: input.pattern,
    description: input.description,
    enabled: true,
    createdBy: input.actor,
    nowIso: input.nowIso,
  });

  let versionId = `sv_rule_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  let previousVersionId = '';
  let diffText = `+ [${input.ruleKind}] ${input.pattern}`;
  let content = JSON.stringify({
    rule_id: rule.id, rule_kind: input.ruleKind, pattern: input.pattern, instruction: input.instruction,
  });
  let sha256 = crypto.createHash('sha256').update(content).digest('hex');

  const resolvedGov = path.resolve(input.governanceDir);
  const repoRoot = path.basename(resolvedGov).toLowerCase() === 'governance' ? path.dirname(resolvedGov) : resolvedGov;
  if (fs.existsSync(path.join(repoRoot, 'governance'))) {
    const written = appendTaughtRuleToTriageSkill({
      repoRoot,
      ruleId: rule.id,
      ruleKind: input.ruleKind,
      pattern: input.pattern,
      description: input.description,
      nowIso: input.nowIso,
    });
    versionId = written.versionId;
    previousVersionId = written.previousVersionId || '';
    diffText = written.diffText;
    content = written.nextContent;
    sha256 = written.sha256;
  }

  try {
    if (!previousVersionId) {
      const prev = input.intelDb
        .prepare(`SELECT version_id FROM skill_versions WHERE skill_path = ? ORDER BY created_at DESC LIMIT 1`)
        .get(TRIAGE_SKILL_REPO_PATH) as { version_id?: string } | undefined;
      previousVersionId = prev?.version_id || '';
    }
    input.intelDb
      .prepare(
        `INSERT INTO skill_versions (
          version_id, skill_path, previous_version_id, sha256, diff_text, content,
          author, reason_zh, reason_en, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      )
      .run(
        versionId, TRIAGE_SKILL_REPO_PATH, previousVersionId, sha256,
        diffText, content, input.actor, input.description,
        `Teach rule (${input.ruleKind}): ${input.pattern}`, input.nowIso,
      );
  } catch { /* ignore minimal schema */ }

  const retroactiveDemoted = runRetroactiveCuratedPoolSweep(
    input.intelDb,
    input.ruleKind,
    input.pattern,
    input.nowIso,
  );

  const fb = fbRepo.create({
    targetType: 'source',
    targetId: rule.id,
    projectHandle: input.ruleKind === 'handle_mute' ? input.pattern : '',
    feedbackKind: 'instruction',
    noteText: input.description,
    appliedAction: {
      type: 'teach_rule',
      rule_id: rule.id,
      rule_kind: input.ruleKind,
      pattern: input.pattern,
      skill_path: TRIAGE_SKILL_REPO_PATH,
      skill_version_id: versionId,
      retroactive_demoted_handles: retroactiveDemoted,
    },
    rollbackRef: rule.id,
    status: 'applied',
    nowIso: input.nowIso,
  });

  const summaryZh = retroactiveDemoted.length > 0
    ? `规则已写入研判 Skill，并当场清退 ${retroactiveDemoted.length} 个撞规项目（可在近7天移出撤回）`
    : '规则已写入研判 Skill 并立即生效';

  return {
    rule,
    skill_path: TRIAGE_SKILL_REPO_PATH,
    skill_version_id: versionId,
    feedback_id: fb.id,
    compiled_kind: input.ruleKind,
    compiled_pattern: input.pattern,
    retroactive_demoted_handles: retroactiveDemoted,
    summary_zh: summaryZh,
  };
}

export function executeOwnerProjectVerdict(input: {
  appDb?: DatabaseSync | null;
  intelDb: DatabaseSync;
  handle: string;
  verdict: 'profit' | 'rekt' | 'noise';
  note?: string;
  actor: string;
  nowIso: string;
}): { handle: string; feedback_id: string } & CrossPodCreditSummary {
  const cleanHandle = cleanFeedbackHandle(input.handle);
  const note = String(input.note || '').trim().slice(0, 300);
  const fbRepo = new OwnerFeedbackRepository(input.intelDb);
  const fb = fbRepo.create({
    targetType: 'project',
    targetId: cleanHandle,
    projectHandle: cleanHandle,
    feedbackKind: input.verdict === 'profit' ? 'good' : 'noise',
    noteText: note || (input.verdict === 'profit' ? '站长裁决：已赚' : input.verdict === 'rekt' ? '站长裁决：反撸/假盘' : '站长裁决：噪音'),
    attribution: { verdict: input.verdict, actor: input.actor },
    status: 'applied',
    nowIso: input.nowIso,
  });

  const credit = applyCrossPodOutcomeCredit({
    appDb: input.appDb,
    intelDb: input.intelDb,
    handle: cleanHandle,
    verdict: input.verdict,
    note,
    actor: input.actor,
    feedbackId: fb.id,
    nowIso: input.nowIso,
  });

  try {
    input.intelDb
      .prepare(`UPDATE owner_feedback SET applied_action_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(credit), input.nowIso, fb.id);
  } catch { /* ignore */ }

  return { handle: cleanHandle, feedback_id: fb.id, ...credit };
}
