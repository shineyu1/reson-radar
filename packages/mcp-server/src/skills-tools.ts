import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  applySkillPatch,
  lintSkills,
  listSkillIndex,
  listSkillVersions,
  rollbackSkillVersion,
  verifySoulIntegrity,
} from '@reson/core';
import { createEvidenceRef, errResult, okResult, type ToolResult } from '@reson/tools';

export interface SkillsContext {
  governanceDir: string;
  intelDb?: DatabaseSync;
}

function getSkillsDir(governanceDir: string): string {
  return path.resolve(governanceDir, 'skills');
}

function assertNotSoulPath(targetPath: string): void {
  const norm = String(targetPath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (norm.startsWith('soul/') || norm.includes('/soul/') || norm === 'soul.md' || norm.includes('soul.sha256') || norm.includes('..')) {
    const err = new Error(`SOUL_READONLY_VIOLATION: modifying or escaping into "${targetPath}" is strictly forbidden`);
    (err as Error & { code: string }).code = 'SOUL_READONLY_VIOLATION';
    throw err;
  }
}

export function mcpSkillsList(ctx: SkillsContext): ToolResult<{
  soulIntegrity: ReturnType<typeof verifySoulIntegrity>;
  skills: ReturnType<typeof listSkillIndex>;
}> {
  const skillsDir = getSkillsDir(ctx.governanceDir);
  const soulIntegrity = verifySoulIntegrity(ctx.governanceDir);
  const skills = listSkillIndex(skillsDir);
  return okResult({ soulIntegrity, skills }, [
    createEvidenceRef({
      source_type: 'db_snapshot',
      source_url: 'governance://skills',
      tool_name: 'skills_list',
      excerpt: `${skills.length} skills indexed; soul_ok=${soulIntegrity.ok}`,
    }),
  ]);
}

export function mcpSkillsView(
  ctx: SkillsContext,
  relativePath: string
): ToolResult<{ relativePath: string; content: string; versions: ReturnType<typeof listSkillVersions> }> {
  const clean = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || !clean.endsWith('.md')) {
    return errResult('INVALID_SKILL_PATH', 'Skill path must be a relative .md path inside governance/skills');
  }
  const skillsDir = getSkillsDir(ctx.governanceDir);
  const fullPath = path.resolve(skillsDir, clean);
  if (!fullPath.startsWith(skillsDir + path.sep) || !fs.existsSync(fullPath)) {
    return errResult('SKILL_NOT_FOUND', `Skill file "${clean}" not found`);
  }
  const content = fs.readFileSync(fullPath, 'utf8');
  const versions = listSkillVersions(skillsDir, clean);
  return okResult({ relativePath: clean, content, versions }, [
    createEvidenceRef({
      source_type: 'db_snapshot',
      source_url: `governance://skills/${clean}`,
      tool_name: 'skills_view',
      excerpt: content.slice(0, 180),
    }),
  ]);
}

export function mcpSkillsLint(ctx: SkillsContext): ToolResult<ReturnType<typeof lintSkills>> {
  const skillsDir = getSkillsDir(ctx.governanceDir);
  const report = lintSkills(skillsDir);
  return okResult(report, [
    createEvidenceRef({
      source_type: 'db_snapshot',
      source_url: 'governance://skills',
      tool_name: 'skills_lint',
      excerpt: `ok=${report.ok}, errors=${report.errors.length}, warnings=${report.warnings.length}`,
    }),
  ]);
}

export function mcpSkillsPatch(
  ctx: SkillsContext,
  params: {
    skill_path: string;
    new_content: string;
    author: string;
    reason_zh: string;
    reason_en: string;
  }
): ToolResult<{
  versionId: string;
  skillPath: string;
  previousVersionId: string | null;
  sha256: string;
  diff: string;
  lintOk: boolean;
}> {
  try {
    assertNotSoulPath(params.skill_path);
  } catch (err) {
    return errResult('SOUL_READONLY_VIOLATION', String((err as Error).message));
  }

  const soul = verifySoulIntegrity(ctx.governanceDir);
  if (!soul.ok) {
    return errResult('SOUL_TAMPER_DETECTED', `Cannot patch skills while SOUL integrity check fails: ${JSON.stringify(soul.mismatches)}`);
  }

  const skillsDir = getSkillsDir(ctx.governanceDir);
  try {
    const applied = applySkillPatch(skillsDir, params.skill_path, params.new_content, {
      author: params.author,
      reason: `${params.reason_zh} | ${params.reason_en}`,
    });

    if (ctx.intelDb) {
      try {
        ctx.intelDb
          .prepare(
            `UPDATE skill_versions SET status = 'superseded' WHERE skill_path = ? AND status = 'active'`
          )
          .run(applied.skillPath);
        ctx.intelDb
          .prepare(
            `INSERT INTO skill_versions (version_id, skill_path, previous_version_id, sha256, diff_text, content, author, reason_zh, reason_en, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
          )
          .run(
            applied.versionId,
            applied.skillPath,
            applied.previousVersionId || '',
            applied.sha256,
            applied.diff,
            params.new_content,
            params.author,
            params.reason_zh,
            params.reason_en,
            applied.createdAt
          );
      } catch {
        // Non-fatal if intelDb has not run schema yet in isolated test
      }
    }

    return okResult(
      {
        versionId: applied.versionId,
        skillPath: applied.skillPath,
        previousVersionId: applied.previousVersionId,
        sha256: applied.sha256,
        diff: applied.diff,
        lintOk: applied.lint.ok,
      },
      [
        createEvidenceRef({
          source_type: 'db_snapshot',
          source_url: `governance://skills/${applied.skillPath}`,
          tool_name: 'skills_patch',
          excerpt: `Patched ${applied.skillPath} -> ${applied.versionId}`,
        }),
      ]
    );
  } catch (err) {
    const typed = err as Error & { code?: string };
    return errResult(typed.code || 'SKILLS_PATCH_FAILED', typed.message);
  }
}

export function mcpSkillsRollback(
  ctx: SkillsContext,
  params: { skill_path: string; target_version_id: string; actor: string; reason?: string }
): ToolResult<{ versionId: string; restoredFromVersionId: string; skillPath: string; diff: string }> {
  try {
    assertNotSoulPath(params.skill_path);
  } catch (err) {
    return errResult('SOUL_READONLY_VIOLATION', String((err as Error).message));
  }
  const skillsDir = getSkillsDir(ctx.governanceDir);
  try {
    const res = rollbackSkillVersion(skillsDir, params.skill_path, params.target_version_id, {
      actor: params.actor,
      reason: params.reason,
    });
    if (ctx.intelDb) {
      try {
        ctx.intelDb
          .prepare(`UPDATE skill_versions SET status = 'rolled_back' WHERE skill_path = ? AND status = 'active'`)
          .run(res.skillPath);
        ctx.intelDb
          .prepare(
            `INSERT INTO skill_versions (version_id, skill_path, previous_version_id, sha256, diff_text, content, author, reason_zh, reason_en, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
          )
          .run(
            res.versionId,
            res.skillPath,
            res.previousVersionId || '',
            res.sha256,
            res.diff,
            res.content,
            params.actor,
            params.reason || `回滚至 ${params.target_version_id}`,
            params.reason || `Rollback to ${params.target_version_id}`,
            res.createdAt
          );
      } catch {}
    }
    return okResult(
      {
        versionId: res.versionId,
        restoredFromVersionId: res.restoredFromVersionId,
        skillPath: res.skillPath,
        diff: res.diff,
      },
      [
        createEvidenceRef({
          source_type: 'db_snapshot',
          source_url: `governance://skills/${res.skillPath}`,
          tool_name: 'skills_rollback',
          excerpt: `Rolled back ${res.skillPath} to ${params.target_version_id}`,
        }),
      ]
    );
  } catch (err) {
    return errResult('SKILLS_ROLLBACK_FAILED', String((err as Error)?.message || err));
  }
}
