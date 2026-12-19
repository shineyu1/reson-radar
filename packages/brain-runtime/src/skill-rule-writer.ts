/**
 * Owner Taught-Rule Skill Writer (`skill-rule-writer.ts`, <140L).
 * Appends/updates permanent owner-taught rules inside `governance/skills/triage-and-scam-defense.md`
 * via `@reson/core`'s versioned `applySkillPatch` so `rollbackSkillVersion` works seamlessly,
 * while strictly verifying `governance/soul/*.md` remains untouched.
 */

import fs from 'node:fs';
import path from 'node:path';
import { applySkillPatch, assertSoulIntegrity, computeLineDiff, normalizeLineEndings, parseSkillFrontmatter } from '@reson/core';
import { redactSecrets } from './redaction.js';

export interface AppendTaughtRuleInput {
  repoRoot: string; ruleId: string; ruleKind: string; pattern: string; description?: string; nowIso?: string;
}
export interface AppendTaughtRuleResult {
  skillPath: string; relativeSkillPath: string; versionId: string; previousVersionId: string | null;
  previousContent: string; nextContent: string; sha256: string; diffText: string;
}

const TARGET_REL_SKILL = 'triage-and-scam-defense.md';
const TARGET_REPO_SKILL_PATH = `governance/skills/${TARGET_REL_SKILL}`;
const OWNER_SECTION_HEADER = '## 站长实盘排雷动态铁律 (Owner Taught Rules)';

const sanitizeClause = (raw: string, maxLen: number): string =>
  redactSecrets(String(raw || '')).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);

function ensureSafeTriageSkillFile(skillsDir: string): string {
  const root = path.resolve(skillsDir);
  const abs = path.resolve(root, TARGET_REL_SKILL);
  if (!abs.startsWith(root + path.sep) || abs.toLowerCase().includes(`${path.sep}soul${path.sep}`)) {
    throw new Error(`Unsafe skill path rejected: ${abs}`);
  }
  return abs;
}

function buildUpdatedSkillContent(
  previousContent: string, ruleId: string, ruleKind: string, pattern: string, description: string, nowIso: string,
): string {
  const cleanId = sanitizeClause(ruleId, 64) || 'rule_owner';
  const cleanKind = sanitizeClause(ruleKind, 40) || 'noise_pattern';
  const cleanPattern = sanitizeClause(pattern, 160);
  const cleanDesc = sanitizeClause(description, 220);
  const dateStamp = (Number.isFinite(Date.parse(nowIso)) ? new Date(Date.parse(nowIso)) : new Date()).toISOString().slice(0, 10);
  const ruleTag = `[rule:${cleanId}]`;
  const bullet = `- CHECK ${ruleTag} (${cleanKind} · ${dateStamp}): 「${cleanPattern}」${cleanDesc ? ` — ${cleanDesc}` : ''}`;

  const base = normalizeLineEndings(previousContent).trimEnd() || [
    '---', 'id: triage-and-scam-defense', 'title: Triage, Anti-Scam & Adversarial Defense Playbook',
    'scope: global', 'version: 1.0.0', 'max_chars: 6000',
    'summary: Layer-0 filtering, prompt-injection traps, aged-account rebrand scoring, and owner-taught rules.',
    '---', '', '# Triage, Anti-Scam & Adversarial Defense Playbook',
  ].join('\n');

  const lines = base.split('\n');
  const headerIdx = lines.findIndex((l) => l.trim() === OWNER_SECTION_HEADER);
  let nextLines: string[];
  if (headerIdx < 0) {
    nextLines = [...lines, '', OWNER_SECTION_HEADER, bullet];
  } else {
    let sectionEnd = lines.length;
    for (let i = headerIdx + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i]!)) { sectionEnd = i; break; }
    }
    const existingIdx = lines.findIndex((l, idx) => idx > headerIdx && idx < sectionEnd && l.includes(ruleTag));
    nextLines = existingIdx >= 0
      ? lines.map((l, idx) => (idx === existingIdx ? bullet : l))
      : [...lines.slice(0, sectionEnd), bullet, ...lines.slice(sectionEnd)];
  }

  const maxChars = (parseSkillFrontmatter(base, TARGET_REL_SKILL)?.maxChars ?? 6000) - 80;
  let candidate = `${nextLines.join('\n').trimEnd()}\n`;
  while (candidate.length > maxChars) {
    const hIdx = nextLines.findIndex((l) => l.trim() === OWNER_SECTION_HEADER);
    const oldestIdx = hIdx >= 0 ? nextLines.findIndex((l, idx) => idx > hIdx && l.startsWith('- CHECK [rule:') && !l.includes(ruleTag)) : -1;
    if (oldestIdx < 0) break;
    nextLines.splice(oldestIdx, 1);
    candidate = `${nextLines.join('\n').trimEnd()}\n`;
  }
  return candidate;
}

export function appendTaughtRuleToTriageSkill(input: AppendTaughtRuleInput): AppendTaughtRuleResult {
  const repoRoot = path.resolve(input.repoRoot);
  const governanceDir = path.join(repoRoot, 'governance');
  const skillsDir = path.join(governanceDir, 'skills');
  const hasSoulManifest = fs.existsSync(path.join(governanceDir, 'soul', 'soul.sha256'));
  if (hasSoulManifest) assertSoulIntegrity(governanceDir);

  const absSkillPath = ensureSafeTriageSkillFile(skillsDir);
  const nowIso = input.nowIso || new Date().toISOString();
  const previousContent = fs.existsSync(absSkillPath) ? normalizeLineEndings(fs.readFileSync(absSkillPath, 'utf8')) : '';
  const nextContent = buildUpdatedSkillContent(previousContent, input.ruleId, input.ruleKind, input.pattern, input.description || '', nowIso);
  const applied = applySkillPatch(skillsDir, TARGET_REL_SKILL, nextContent, {
    author: 'owner_teach_rule',
    reason: `Owner taught rule ${input.ruleId} (${input.ruleKind}): ${sanitizeClause(input.pattern, 80)}`,
    nowIso,
  });

  if (hasSoulManifest) assertSoulIntegrity(governanceDir);
  return {
    skillPath: TARGET_REPO_SKILL_PATH, relativeSkillPath: TARGET_REL_SKILL,
    versionId: applied.versionId, previousVersionId: applied.previousVersionId,
    previousContent, nextContent, sha256: applied.sha256,
    diffText: applied.diff || computeLineDiff(previousContent, nextContent),
  };
}
