/**
 * Versioned snapshot, line Diff, and 1-click rollback support for `governance/skills/**\/*.md`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeLineEndings, sha256Text } from './soul-guard.js';
import {
  VERSIONS_DIR_NAME,
  discoverSkillFiles,
  lintSkillsContentMap,
  type SkillLintReport,
} from './skills-lint.js';

export interface SkillVersionRecord {
  versionId: string;
  skillPath: string;
  previousVersionId: string | null;
  sha256: string;
  author: string;
  reason: string;
  diff: string;
  createdAt: string;
}

export function computeLineDiff(before: string, after: string): string {
  const a = normalizeLineEndings(before).split('\n');
  const b = normalizeLineEndings(after).split('\n');
  const out: string[] = [];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === right) continue;
    if (left !== undefined) out.push(`- L${i + 1}: ${left}`);
    if (right !== undefined) out.push(`+ L${i + 1}: ${right}`);
  }
  return out.length > 0 ? out.join('\n') : '(no changes)';
}

function resolveSafeSkillPath(skillsDir: string, relativeSkillPath: string): {
  root: string;
  rel: string;
  abs: string;
  versionBucketDir: string;
} {
  const root = path.resolve(skillsDir);
  const normalizedRel = relativeSkillPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalizedRel.endsWith('.md') || normalizedRel.includes('..') || normalizedRel.startsWith('soul/')) {
    throw new Error(`Invalid skill path "${relativeSkillPath}" (must be a .md inside skills dir)`);
  }
  const abs = path.resolve(root, normalizedRel);
  if (!abs.startsWith(root + path.sep)) {
    throw new Error(`Path traversal rejected for skill path "${relativeSkillPath}"`);
  }
  const bucketKey = normalizedRel.replace(/\//g, '__').replace(/\.md$/, '');
  const versionBucketDir = path.join(root, VERSIONS_DIR_NAME, bucketKey);
  return { root, rel: normalizedRel, abs, versionBucketDir };
}

export function listSkillVersions(skillsDir: string, relativeSkillPath: string): SkillVersionRecord[] {
  const { versionBucketDir } = resolveSafeSkillPath(skillsDir, relativeSkillPath);
  if (!fs.existsSync(versionBucketDir)) return [];
  const records: SkillVersionRecord[] = [];
  for (const file of fs.readdirSync(versionBucketDir)) {
    if (!file.endsWith('.json')) continue;
    try {
      records.push(JSON.parse(fs.readFileSync(path.join(versionBucketDir, file), 'utf8')));
    } catch {
      // skip malformed metadata
    }
  }
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function ensureSkillBaselineSnapshot(
  skillsDir: string,
  relativeSkillPath: string,
  nowIso = new Date().toISOString(),
): SkillVersionRecord | null {
  const { root, rel, abs, versionBucketDir } = resolveSafeSkillPath(skillsDir, relativeSkillPath);
  if (!fs.existsSync(abs)) return null;
  const existing = listSkillVersions(root, rel);
  if (existing.length > 0) return existing[0];

  const content = normalizeLineEndings(fs.readFileSync(abs, 'utf8'));
  fs.mkdirSync(versionBucketDir, { recursive: true });
  const baseId = `v0-baseline-${sha256Text(content).slice(0, 8)}`;
  const rec: SkillVersionRecord = {
    versionId: baseId,
    skillPath: rel,
    previousVersionId: null,
    sha256: sha256Text(content),
    author: 'system',
    reason: 'Initial baseline snapshot',
    diff: '(baseline)',
    createdAt: nowIso,
  };
  fs.writeFileSync(path.join(versionBucketDir, `${baseId}.md`), content, 'utf8');
  fs.writeFileSync(path.join(versionBucketDir, `${baseId}.json`), JSON.stringify(rec, null, 2), 'utf8');
  return rec;
}

export function applySkillPatch(
  skillsDir: string,
  relativeSkillPath: string,
  newContent: string,
  meta: { author: string; reason: string; nowIso?: string },
): SkillVersionRecord & { lint: SkillLintReport } {
  const { root, rel, abs, versionBucketDir } = resolveSafeSkillPath(skillsDir, relativeSkillPath);
  const normalizedNew = normalizeLineEndings(newContent);

  const filesMap: Record<string, string> = {};
  for (const f of discoverSkillFiles(root)) {
    filesMap[f] = fs.readFileSync(path.join(root, f), 'utf8');
  }
  filesMap[rel] = normalizedNew;

  const lint = lintSkillsContentMap(filesMap);
  if (!lint.ok) {
    const err = new Error(
      `Skill patch rejected by skills_lint: ${lint.errors.map((e) => e.message).join('; ')}`,
    );
    (err as Error & { code: string; lint: SkillLintReport }).code = 'SKILLS_LINT_REJECTED';
    (err as Error & { lint: SkillLintReport }).lint = lint;
    throw err;
  }

  const existed = fs.existsSync(abs);
  const previousContent = existed ? normalizeLineEndings(fs.readFileSync(abs, 'utf8')) : '';
  const nowIso = meta.nowIso || new Date().toISOString();

  let previousVersionId: string | null = listSkillVersions(root, rel)[0]?.versionId ?? null;
  if (existed && !previousVersionId) {
    const baseRec = ensureSkillBaselineSnapshot(
      root,
      rel,
      new Date(Date.parse(nowIso) - 1000).toISOString(),
    );
    previousVersionId = baseRec?.versionId ?? null;
  }

  fs.mkdirSync(versionBucketDir, { recursive: true });
  const stamp = nowIso.replace(/[:.]/g, '-');
  const nonce = crypto.randomBytes(3).toString('hex');
  const versionId = `v-${stamp}-${nonce}`;
  const diff = computeLineDiff(previousContent, normalizedNew);
  const record: SkillVersionRecord = {
    versionId,
    skillPath: rel,
    previousVersionId,
    sha256: sha256Text(normalizedNew),
    author: meta.author,
    reason: meta.reason,
    diff,
    createdAt: nowIso,
  };

  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, normalizedNew, 'utf8');
  fs.writeFileSync(path.join(versionBucketDir, `${versionId}.md`), normalizedNew, 'utf8');
  fs.writeFileSync(path.join(versionBucketDir, `${versionId}.json`), JSON.stringify(record, null, 2), 'utf8');

  return { ...record, lint };
}

export function rollbackSkillVersion(
  skillsDir: string,
  relativeSkillPath: string,
  targetVersionId: string,
  meta: { actor: string; reason?: string; nowIso?: string },
): SkillVersionRecord & { restoredFromVersionId: string; content: string } {
  const { root, rel, versionBucketDir } = resolveSafeSkillPath(skillsDir, relativeSkillPath);
  const snapshotPath = path.join(versionBucketDir, `${targetVersionId}.md`);
  if (!fs.existsSync(snapshotPath)) {
    throw new Error(`Snapshot version "${targetVersionId}" not found for ${rel}`);
  }
  const targetContent = normalizeLineEndings(fs.readFileSync(snapshotPath, 'utf8'));
  const applied = applySkillPatch(root, rel, targetContent, {
    author: meta.actor,
    reason: meta.reason || `Rollback to ${targetVersionId}`,
    nowIso: meta.nowIso,
  });
  return {
    ...applied,
    restoredFromVersionId: targetVersionId,
    content: targetContent,
  };
}
