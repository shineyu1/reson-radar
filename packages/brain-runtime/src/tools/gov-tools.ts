/**
 * Mastra Governance Tool Bindings (`@reson/core`).
 * Strictly verifies read-only SOUL.md SHA-256 and supports progressive reading & dry-run
 * lint/diff previews of `governance/skills/**\/*.md` (NEVER modifies `soul/`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  computeLineDiff,
  discoverSkillFiles,
  lintSkills,
  lintSkillsContentMap,
  normalizeLineEndings,
  verifySoulIntegrity,
} from '@reson/core';
import type { TurnEvidenceCollector } from '../evidence.js';
import { resolveSafeSkillAbsolutePath } from '../governance-loader.js';
import { trimToolPayload } from '../payload-trimmer.js';
import { redactError } from '../redaction.js';

export interface GovToolsDeps {
  governanceDir: string;
  collector: TurnEvidenceCollector;
  nowFn: () => number;
}

export function createGovernanceMastraTools(deps: GovToolsDeps) {
  const { governanceDir, collector, nowFn } = deps;
  const skillsDir = path.join(governanceDir, 'skills');

  const verifySoulTool = createTool({
    id: 'verify_soul_integrity',
    description: 'Cryptographically verify read-only governance/soul/*.md SHA-256 hashes against soul.sha256.',
    inputSchema: z.object({}),
    execute: async () => {
      const res = verifySoulIntegrity(governanceDir);
      collector.recordToolCall('verify_soul_integrity', res.ok);
      if (res.ok) {
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: 'governance:soul_sha256',
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `SOUL verified: ${res.checked.join(', ')}`,
          toolOk: true,
        });
      }
      return res;
    },
  });

  const lintSkillsTool = createTool({
    id: 'lint_skills',
    description: 'Run skills_lint across governance/skills/**/*.md to verify zero conflicts, valid frontmatter, and zero SOUL overrides.',
    inputSchema: z.object({}),
    execute: async () => {
      const report = lintSkills(skillsDir);
      collector.recordToolCall('lint_skills', report.ok);
      if (report.ok) {
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: 'governance:skills_lint',
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `skills_lint clean: ${report.stats.fileCount} files, ${report.stats.totalChars} chars`,
          toolOk: true,
        });
      }
      return trimToolPayload(report);
    },
  });

  const readSkillFileTool = createTool({
    id: 'read_skill_file',
    description: 'Read a specific markdown file inside governance/skills/ (strictly forbids soul/ or path traversal).',
    inputSchema: z.object({ skill_path: z.string().min(1) }),
    execute: async (input) => {
      try {
        const abs = resolveSafeSkillAbsolutePath(skillsDir, input.skill_path);
        if (!fs.existsSync(abs)) {
          collector.recordToolCall('read_skill_file', false);
          return { ok: false, error_code: 'SKILL_NOT_FOUND', error: `Skill file not found: ${input.skill_path}` };
        }
        const content = normalizeLineEndings(fs.readFileSync(abs, 'utf8'));
        collector.recordToolCall('read_skill_file', true);
        collector.addContractRef({
          sourceType: 'tool_result',
          refId: `skill_read:${input.skill_path}`,
          capturedAt: new Date(nowFn()).toISOString(),
          excerpt: `Read skill ${input.skill_path} (${content.length} chars)`,
          toolOk: true,
        });
        return trimToolPayload({ ok: true, skillPath: input.skill_path, chars: content.length, content });
      } catch (err) {
        collector.recordToolCall('read_skill_file', false);
        return { ok: false, error_code: 'FORBIDDEN_SKILL_PATH', error: redactError(err) };
      }
    },
  });

  const previewSkillPatchTool = createTool({
    id: 'preview_skill_patch',
    description: 'Dry-run skills_lint and line Diff preview for appending a single surgical rule line to a skill file.',
    inputSchema: z.object({
      skill_path: z.string().min(1),
      proposed_rule_line: z.string().min(1),
    }),
    execute: async (input) => {
      try {
        const abs = resolveSafeSkillAbsolutePath(skillsDir, input.skill_path);
        const rel = path.relative(path.resolve(skillsDir), abs).replace(/\\/g, '/');
        const before = fs.existsSync(abs) ? normalizeLineEndings(fs.readFileSync(abs, 'utf8')) : '';
        const ruleLine = input.proposed_rule_line.trim();
        const after = `${before.trimEnd()}\n${ruleLine}\n`;

        const filesMap: Record<string, string> = {};
        for (const f of discoverSkillFiles(skillsDir)) {
          filesMap[f] = fs.readFileSync(path.join(skillsDir, f), 'utf8');
        }
        filesMap[rel] = after;

        const lint = lintSkillsContentMap(filesMap);
        const diff = computeLineDiff(before, after);
        collector.recordToolCall('preview_skill_patch', lint.ok);
        if (lint.ok) {
          collector.addContractRef({
            sourceType: 'tool_result',
            refId: `skill_preview:${rel}`,
            capturedAt: new Date(nowFn()).toISOString(),
            excerpt: `Preview lint OK for ${rel}: ${ruleLine.slice(0, 120)}`,
            toolOk: true,
          });
        }
        return trimToolPayload({ ok: lint.ok, skillPath: rel, lint, diff });
      } catch (err) {
        collector.recordToolCall('preview_skill_patch', false);
        return { ok: false, error_code: 'PREVIEW_FAILED', error: redactError(err) };
      }
    },
  });

  return {
    verify_soul_integrity: verifySoulTool,
    lint_skills: lintSkillsTool,
    read_skill_file: readSkillFileTool,
    preview_skill_patch: previewSkillPatchTool,
  };
}
