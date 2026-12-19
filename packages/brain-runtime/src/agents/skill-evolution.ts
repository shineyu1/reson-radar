/**
 * Controlled Self-Evolution & Skill Patch Governance (`proposeSkillPatch`, apply & 1-click rollback).
 * Verifies read-only SOUL.md SHA-256 before & after, generates incremental-only `skills/*.md` patches,
 * runs `skills_lint` conflict checks, builds version snapshots + Feishu Boss Diff & 1-click rollback metadata.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Agent } from '@mastra/core/agent';
import {
  EvolutionFeedbackSchema,
  SkillPatchProposalSchema,
  validateBrainOutput,
  type EvolutionFeedback,
  type SkillPatchProposal,
} from '@reson/brain-contract';
import {
  applySkillPatch,
  assertSoulIntegrity,
  computeLineDiff,
  discoverSkillFiles,
  ensureSkillBaselineSnapshot,
  lintSkillsContentMap,
  normalizeLineEndings,
  rollbackSkillVersion,
} from '@reson/core';
import { ROLE_LIMITS, type SkillPatchGovernanceArtifact } from '../config.js';
import { TurnEvidenceCollector } from '../evidence.js';
import { loadRoleSystemPrompt, resolveSafeSkillAbsolutePath } from '../governance-loader.js';
import { extractJsonObject, sanitizeBilingual, sanitizeBrainText } from '../payload-trimmer.js';
import { createGovernanceMastraTools } from '../tools/gov-tools.js';
import type { ChiefRunContext } from './chief.js';

export interface MastraSkillPatchProposal extends SkillPatchProposal {
  governance: SkillPatchGovernanceArtifact;
}

export interface RollbackSkillPatchResult {
  skillPath: string;
  versionId: string;
  restoredFromVersionId: string;
  diff: string;
  content: string;
  soulIntegrityOk: boolean;
}

function persistSkillVersionRow(
  intelDb: DatabaseSync | null | undefined,
  versionId: string,
  skillPath: string,
  previousVersionId: string,
  sha256: string,
  diff: string,
  content: string,
  reasonZh: string,
  reasonEn: string,
  nowIso: string,
): void {
  if (!intelDb) return;
  try {
    intelDb
      .prepare(
        `INSERT OR IGNORE INTO skill_versions (
          version_id, skill_path, previous_version_id, sha256, diff_text, content,
          author, reason_zh, reason_en, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'chief_mastra', ?, ?, 'active', ?)`,
      )
      .run(versionId, skillPath, previousVersionId, sha256, diff, content, reasonZh, reasonEn, nowIso);
  } catch {
    // non-fatal if skill_versions unavailable
  }
}

export async function executeProposeSkillPatch(
  ctx: ChiefRunContext,
  rawFeedback: EvolutionFeedback,
): Promise<MastraSkillPatchProposal> {
  const soulBefore = assertSoulIntegrity(ctx.config.governanceDir);
  const feedback = EvolutionFeedbackSchema.parse(rawFeedback);
  const nowIso = new Date(ctx.config.nowFn()).toISOString();
  const skillsDir = ctx.config.skillsDir;
  const collector = new TurnEvidenceCollector();

  const absPath = resolveSafeSkillAbsolutePath(skillsDir, feedback.targetSkillPath);
  const relPath = path.relative(path.resolve(skillsDir), absPath).replace(/\\/g, '/');
  const beforeContent = fs.existsSync(absPath) ? normalizeLineEndings(fs.readFileSync(absPath, 'utf8')) : '';
  const baseline = fs.existsSync(absPath) ? ensureSkillBaselineSnapshot(skillsDir, relPath, nowIso) : null;

  const instructions = loadRoleSystemPrompt(ctx.config.governanceDir, 'CHIEF');
  const govTools = createGovernanceMastraTools({
    governanceDir: ctx.config.governanceDir,
    collector,
    nowFn: ctx.config.nowFn,
  });

  const prompt = [
    `Generate a surgical, incremental-only single-line rule patch for governance/skills/${relPath}.`,
    `Feedback source=${feedback.source}, project=${feedback.projectHandle || 'general'}, note="${feedback.note}".`,
    `Current skill file content (${beforeContent.length} chars):\n${beforeContent.slice(0, 3000)}`,
    `Strict Governance Rules:`,
    `1. NEVER touch or override SOUL.md redlines.`,
    `2. NEVER contradict existing ALLOW/BLOCK directives across skills/*.md.`,
    `3. Propose ONE concise incremental rule line starting with "- CHECK: " or "- BLOCK: " or "- ALLOW: " (clean text, zero relative time words, zero internal jargon).`,
    `4. Return ONLY valid JSON:`,
    `{"targetSkillPath":"${relPath}","rationale":{"zh":"...","en":"..."},"proposedRuleLine":"- CHECK: ...","expectedEffect":{"zh":"...","en":"..."}}`,
  ].join('\n\n');

  let parsed: Record<string, unknown> | null = null;
  try {
    const llmRun = await ctx.gateway.runWithModelFallback(
      { preferredModel: ctx.config.primaryModel, priority: ROLE_LIMITS.CHIEF.priority, maxAttempts: 3, caller: 'skill-evolution' },
      async ({ model }) => {
        const agent = new Agent({
          id: 'chief-evolution',
          name: 'AlphaRadar Chief Evolution',
          instructions,
          model,
          tools: {
            verify_soul_integrity: govTools.verify_soul_integrity,
            lint_skills: govTools.lint_skills,
            read_skill_file: govTools.read_skill_file,
            preview_skill_patch: govTools.preview_skill_patch,
          },
        });
        return agent.generate(prompt, {
          maxSteps: 4,
          abortSignal: AbortSignal.timeout(45_000),
          modelSettings: { temperature: 0.1, maxOutputTokens: Math.min(1536, ctx.config.maxOutputTokens) },
        });
      },
    );
    parsed = extractJsonObject<Record<string, unknown>>(llmRun.value.text || '');
  } catch {
    parsed = null;
  }

  const rawRule =
    typeof parsed?.proposedRuleLine === 'string' && parsed.proposedRuleLine.trim()
      ? parsed.proposedRuleLine.trim()
      : `CHECK: ${feedback.note.slice(0, 140)}`;
  const sanitizedRuleBody = sanitizeBrainText(
    rawRule.replace(/^[-*]\s*/, ''),
    'en',
    nowIso,
    `CHECK: ${sanitizeBrainText(feedback.note, 'en', nowIso, 'Verify external project signals before promotion.')}`,
  );
  const cleanRuleLine = /^(?:CHECK|BLOCK|ALLOW)\s*:/i.test(sanitizedRuleBody)
    ? `- ${sanitizedRuleBody}`
    : `- CHECK: ${sanitizedRuleBody}`;

  const afterContent = beforeContent
    ? `${beforeContent.trimEnd()}\n${cleanRuleLine}\n`
    : `---\nid: ${relPath.replace(/[^a-z0-9_-]/gi, '-')}\ntitle: ${relPath}\nscope: global\nversion: 1.0.0\nmax_chars: 6000\nsummary: Auto-initialized skill\n---\n\n${cleanRuleLine}\n`;

  const filesMap: Record<string, string> = {};
  for (const f of discoverSkillFiles(skillsDir)) {
    filesMap[f] = fs.readFileSync(path.join(skillsDir, f), 'utf8');
  }
  filesMap[relPath] = afterContent;

  const lint = lintSkillsContentMap(filesMap);
  if (!lint.ok) {
    const err = new Error(
      `Proposed skill patch failed skills_lint: ${lint.errors.map((e) => `${e.code}: ${e.message}`).join('; ')}`,
    );
    (err as Error & { code: string }).code = 'SKILLS_LINT_REJECTED';
    throw err;
  }

  const rationale = sanitizeBilingual(parsed?.rationale, nowIso, {
    zh: `基于 ${feedback.source} 反馈向 ${relPath} 追加增量核验条目，避免同类误判。`,
    en: `Surgical incremental update to ${relPath} based on ${feedback.source} feedback.`,
  });
  const expectedEffect = sanitizeBilingual(parsed?.expectedEffect, nowIso, {
    zh: '提升同类场景识别精准度，同时保持正常标的零误杀。',
    en: 'Improves detection precision on similar cases with zero false positives on legitimate protocols.',
  });

  const proposalCore = validateBrainOutput(
    SkillPatchProposalSchema,
    {
      targetSkillPath: relPath,
      rationale,
      proposedRuleLine: cleanRuleLine,
      expectedEffect,
      evidenceRefs: feedback.evidenceRefs,
    },
    'proposeSkillPatch',
  );

  let applied = false;
  let versionId: string | null = null;
  let previousVersionId: string | null = baseline?.versionId ?? null;
  let diff = computeLineDiff(beforeContent, afterContent);

  if (ctx.config.autoApplySkillPatches) {
    const res = applySkillPatch(skillsDir, relPath, afterContent, {
      author: 'chief_mastra',
      reason: rationale.en,
      nowIso,
    });
    applied = true;
    versionId = res.versionId;
    previousVersionId = res.previousVersionId;
    diff = res.diff;
    persistSkillVersionRow(ctx.intelDb, res.versionId, relPath, res.previousVersionId || '', res.sha256, res.diff, afterContent, rationale.zh, rationale.en, nowIso);
  }

  const soulAfter = assertSoulIntegrity(ctx.config.governanceDir);
  const rollbackTarget = previousVersionId || baseline?.versionId || null;
  const rollbackUrl = rollbackTarget
    ? `${ctx.config.publicAppUrl}/?tab=admin&rollback_skill=${encodeURIComponent(relPath)}&version=${encodeURIComponent(rollbackTarget)}`
    : `${ctx.config.publicAppUrl}/?tab=admin&rollback_skill=${encodeURIComponent(relPath)}`;

  const governance: SkillPatchGovernanceArtifact = {
    targetSkillPath: relPath,
    proposedRuleLine: proposalCore.proposedRuleLine,
    beforeContent,
    afterContent,
    diff,
    lint: {
      ok: lint.ok,
      errors: lint.errors.map((e) => ({ code: e.code, file: e.file, message: e.message })),
      warnings: lint.warnings.map((w) => ({ code: w.code, file: w.file, message: w.message })),
    },
    soulIntegrity: {
      ok: soulBefore.ok && soulAfter.ok,
      checked: soulAfter.checked,
      manifestPath: soulAfter.manifestPath,
    },
    applied,
    versionId,
    previousVersionId: rollbackTarget,
    feishuBossDiff: {
      channel: 'feishu_boss_private',
      title: `[Skill Patch ${applied ? 'Applied' : 'Proposal'}] ${relPath}${versionId ? ` (${versionId})` : ''}`,
      rationaleZh: rationale.zh,
      rationaleEn: rationale.en,
      diffText: diff,
      rollbackUrl,
      rollbackVersionId: rollbackTarget,
      rollbackCommand: `POST /api/v1/admin/ai-company/skills/${encodeURIComponent(relPath)}/rollback {"version_id":"${rollbackTarget || 'baseline'}"}`,
    },
    createdAt: nowIso,
  };

  if (applied && ctx.onBossSkillPatchDiff) {
    await ctx.onBossSkillPatchDiff(governance);
  }

  return { ...proposalCore, governance };
}

export async function applyProposedSkillPatchToDisk(
  ctx: ChiefRunContext,
  proposal: SkillPatchProposal,
  opts: { author?: string; nowIso?: string } = {},
): Promise<SkillPatchGovernanceArtifact> {
  assertSoulIntegrity(ctx.config.governanceDir);
  const validated = validateBrainOutput(SkillPatchProposalSchema, proposal, 'applyProposedSkillPatch');
  const nowIso = opts.nowIso || new Date(ctx.config.nowFn()).toISOString();
  const skillsDir = ctx.config.skillsDir;
  const absPath = resolveSafeSkillAbsolutePath(skillsDir, validated.targetSkillPath);
  const relPath = path.relative(path.resolve(skillsDir), absPath).replace(/\\/g, '/');
  const beforeContent = fs.existsSync(absPath) ? normalizeLineEndings(fs.readFileSync(absPath, 'utf8')) : '';
  const afterContent = `${beforeContent.trimEnd()}\n${validated.proposedRuleLine.trim()}\n`;

  const applied = applySkillPatch(skillsDir, relPath, afterContent, {
    author: opts.author || 'chief_mastra',
    reason: validated.rationale.en,
    nowIso,
  });
  persistSkillVersionRow(ctx.intelDb, applied.versionId, relPath, applied.previousVersionId || '', applied.sha256, applied.diff, afterContent, validated.rationale.zh, validated.rationale.en, nowIso);
  const soulAfter = assertSoulIntegrity(ctx.config.governanceDir);

  const rollbackTarget = applied.previousVersionId;
  const rollbackUrl = rollbackTarget
    ? `${ctx.config.publicAppUrl}/?tab=admin&rollback_skill=${encodeURIComponent(relPath)}&version=${encodeURIComponent(rollbackTarget)}`
    : `${ctx.config.publicAppUrl}/?tab=admin&rollback_skill=${encodeURIComponent(relPath)}`;

  const artifact: SkillPatchGovernanceArtifact = {
    targetSkillPath: relPath,
    proposedRuleLine: validated.proposedRuleLine,
    beforeContent,
    afterContent,
    diff: applied.diff,
    lint: {
      ok: applied.lint.ok,
      errors: applied.lint.errors.map((e) => ({ code: e.code, file: e.file, message: e.message })),
      warnings: applied.lint.warnings.map((w) => ({ code: w.code, file: w.file, message: w.message })),
    },
    soulIntegrity: { ok: soulAfter.ok, checked: soulAfter.checked, manifestPath: soulAfter.manifestPath },
    applied: true,
    versionId: applied.versionId,
    previousVersionId: rollbackTarget,
    feishuBossDiff: {
      channel: 'feishu_boss_private',
      title: `[Skill Patch Applied] ${relPath} (${applied.versionId})`,
      rationaleZh: validated.rationale.zh,
      rationaleEn: validated.rationale.en,
      diffText: applied.diff,
      rollbackUrl,
      rollbackVersionId: rollbackTarget,
      rollbackCommand: `POST /api/v1/admin/ai-company/skills/${encodeURIComponent(relPath)}/rollback {"version_id":"${rollbackTarget || 'baseline'}"}`,
    },
    createdAt: nowIso,
  };

  if (ctx.onBossSkillPatchDiff) {
    await ctx.onBossSkillPatchDiff(artifact);
  }
  return artifact;
}

export async function rollbackAppliedSkillPatch(
  ctx: ChiefRunContext,
  skillPath: string,
  targetVersionId: string,
  opts: { actor?: string; reason?: string; nowIso?: string } = {},
): Promise<RollbackSkillPatchResult> {
  assertSoulIntegrity(ctx.config.governanceDir);
  const nowIso = opts.nowIso || new Date(ctx.config.nowFn()).toISOString();
  const rolled = rollbackSkillVersion(ctx.config.skillsDir, skillPath, targetVersionId, {
    actor: opts.actor || 'boss',
    reason: opts.reason || `1-click rollback to ${targetVersionId}`,
    nowIso,
  });
  persistSkillVersionRow(ctx.intelDb, rolled.versionId, rolled.skillPath, rolled.previousVersionId || '', rolled.sha256, rolled.diff, rolled.content, rolled.reason, rolled.reason, nowIso);
  const soulAfter = assertSoulIntegrity(ctx.config.governanceDir);
  return {
    skillPath: rolled.skillPath,
    versionId: rolled.versionId,
    restoredFromVersionId: rolled.restoredFromVersionId,
    diff: rolled.diff,
    content: rolled.content,
    soulIntegrityOk: soulAfter.ok,
  };
}
