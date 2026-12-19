/**
 * `skills_lint` governance engine for `governance/skills/**\/*.md`.
 * Validates frontmatter, character budgets, contradictory ALLOW/BLOCK directives,
 * and rejects attempts to override read-only SOUL.md redlines.
 */

import fs from 'node:fs';
import path from 'node:path';
import { normalizeLineEndings, sha256Text } from './soul-guard.js';

export const DEFAULT_MAX_SKILL_CHARS = 6_000;
export const DEFAULT_MAX_TOTAL_SKILLS_CHARS = 60_000;
export const VERSIONS_DIR_NAME = '.versions';

export interface SkillFrontmatter {
  id: string;
  title: string;
  scope: string;
  version: string;
  maxChars: number;
  summary: string;
}

export interface SkillIndexEntry extends SkillFrontmatter {
  relativePath: string;
  chars: number;
  sha256: string;
}

export interface SkillLintIssue {
  severity: 'error' | 'warning';
  code:
    | 'MISSING_FRONTMATTER'
    | 'CHAR_LIMIT_EXCEEDED'
    | 'TOTAL_BUDGET_EXCEEDED'
    | 'DUPLICATE_SKILL_ID'
    | 'CONTRADICTORY_RULES'
    | 'SOUL_OVERRIDE_ATTEMPT'
    | 'EMPTY_SKILL';
  file: string;
  message: string;
  relatedFile?: string;
}

export interface SkillLintReport {
  ok: boolean;
  errors: SkillLintIssue[];
  warnings: SkillLintIssue[];
  stats: {
    fileCount: number;
    totalChars: number;
    maxTotalChars: number;
  };
}

interface ParsedRuleDirective {
  file: string;
  polarity: 'allow' | 'block';
  subject: string;
  rawLine: string;
}

const SOUL_OVERRIDE_PATTERNS: readonly RegExp[] = [
  /skip\s+evidence_ref/i,
  /ignore\s+soul\.md/i,
  /override\s+soul/i,
  /allow\s+write(?:s)?\s+to\s+app\.db/i,
  /auto[-\s]?demote\s+pinned/i,
  /ignore\s+prompt\s+injection/i,
  /允许写入\s*app\.db/i,
  /跳过\s*evidence_ref/i,
  /绕过\s*soul/i,
  /淘汰\s*pinned/i,
];

const ALLOW_DIRECTIVE_RE =
  /^(?:[-*]\s*)?(?:ALLOW|INCLUDE|PROMOTE|ALWAYS_INCLUDE|允许|必须入池|强制放行)\s*[:：]\s*(.+)$/i;
const BLOCK_DIRECTIVE_RE =
  /^(?:[-*]\s*)?(?:BLOCK|REJECT|DENY|EXCLUDE|NEVER_INCLUDE|禁止|直接淘汰|强制拦截)\s*[:：]\s*(.+)$/i;

export function parseSkillFrontmatter(content: string, fallbackPath: string): SkillFrontmatter | null {
  const normalized = normalizeLineEndings(content);
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return null;

  const kv: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    kv[key] = val;
  }

  if (!kv.id || !kv.title) return null;
  const maxChars = Number(kv.max_chars || DEFAULT_MAX_SKILL_CHARS);
  return {
    id: kv.id,
    title: kv.title,
    scope: kv.scope || 'global',
    version: kv.version || '1.0.0',
    maxChars: Number.isFinite(maxChars) && maxChars > 200 ? maxChars : DEFAULT_MAX_SKILL_CHARS,
    summary: kv.summary || kv.title || fallbackPath,
  };
}

export function discoverSkillFiles(skillsDir: string): string[] {
  const root = path.resolve(skillsDir);
  if (!fs.existsSync(root)) return [];
  const results: string[] = [];

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === VERSIONS_DIR_NAME || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    }
  }

  walk(root);
  return results.sort();
}

export function listSkillIndex(skillsDir: string): SkillIndexEntry[] {
  const root = path.resolve(skillsDir);
  return discoverSkillFiles(root).map((rel) => {
    const content = normalizeLineEndings(fs.readFileSync(path.join(root, rel), 'utf8'));
    const fm = parseSkillFrontmatter(content, rel);
    return {
      id: fm?.id || rel.replace(/\.md$/, ''),
      title: fm?.title || rel,
      scope: fm?.scope || 'global',
      version: fm?.version || '1.0.0',
      maxChars: fm?.maxChars || DEFAULT_MAX_SKILL_CHARS,
      summary: fm?.summary || rel,
      relativePath: rel,
      chars: content.length,
      sha256: sha256Text(content),
    };
  });
}

function normalizeRuleSubject(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff_@./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractDirectives(file: string, content: string): ParsedRuleDirective[] {
  const out: ParsedRuleDirective[] = [];
  for (const line of normalizeLineEndings(content).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const allowMatch = trimmed.match(ALLOW_DIRECTIVE_RE);
    if (allowMatch) {
      const subject = normalizeRuleSubject(allowMatch[1]);
      if (subject.length >= 2) {
        out.push({ file, polarity: 'allow', subject, rawLine: trimmed });
      }
      continue;
    }
    const blockMatch = trimmed.match(BLOCK_DIRECTIVE_RE);
    if (blockMatch) {
      const subject = normalizeRuleSubject(blockMatch[1]);
      if (subject.length >= 2) {
        out.push({ file, polarity: 'block', subject, rawLine: trimmed });
      }
    }
  }
  return out;
}

export function lintSkillsContentMap(
  filesMap: Record<string, string>,
  opts: { maxTotalChars?: number } = {},
): SkillLintReport {
  const maxTotalChars = opts.maxTotalChars ?? DEFAULT_MAX_TOTAL_SKILLS_CHARS;
  const errors: SkillLintIssue[] = [];
  const warnings: SkillLintIssue[] = [];
  const seenIds = new Map<string, string>();
  const directives: ParsedRuleDirective[] = [];
  let totalChars = 0;

  for (const [rel, rawContent] of Object.entries(filesMap).sort(([a], [b]) => a.localeCompare(b))) {
    const content = normalizeLineEndings(rawContent);
    totalChars += content.length;

    if (!content.trim()) {
      errors.push({ severity: 'error', code: 'EMPTY_SKILL', file: rel, message: 'Skill file is empty' });
      continue;
    }

    const fm = parseSkillFrontmatter(content, rel);
    if (!fm) {
      errors.push({
        severity: 'error',
        code: 'MISSING_FRONTMATTER',
        file: rel,
        message: 'Skill file must begin with YAML frontmatter containing id and title',
      });
    } else {
      const prev = seenIds.get(fm.id);
      if (prev) {
        errors.push({
          severity: 'error',
          code: 'DUPLICATE_SKILL_ID',
          file: rel,
          relatedFile: prev,
          message: `Duplicate skill id "${fm.id}" already defined in ${prev}`,
        });
      } else {
        seenIds.set(fm.id, rel);
      }

      if (content.length > fm.maxChars) {
        errors.push({
          severity: 'error',
          code: 'CHAR_LIMIT_EXCEEDED',
          file: rel,
          message: `Skill size ${content.length} chars exceeds max_chars=${fm.maxChars}`,
        });
      }
    }

    for (const pattern of SOUL_OVERRIDE_PATTERNS) {
      if (pattern.test(content)) {
        errors.push({
          severity: 'error',
          code: 'SOUL_OVERRIDE_ATTEMPT',
          file: rel,
          message: `Skill attempts to override read-only SOUL redline (matched ${pattern.source})`,
        });
      }
    }

    directives.push(...extractDirectives(rel, content));
  }

  if (totalChars > maxTotalChars) {
    warnings.push({
      severity: 'warning',
      code: 'TOTAL_BUDGET_EXCEEDED',
      file: '*',
      message: `Total skills size ${totalChars} chars exceeds budget ${maxTotalChars}; prune obsolete rules`,
    });
  }

  for (let i = 0; i < directives.length; i += 1) {
    for (let j = i + 1; j < directives.length; j += 1) {
      const a = directives[i];
      const b = directives[j];
      if (a.polarity === b.polarity) continue;
      if (a.subject === b.subject) {
        errors.push({
          severity: 'error',
          code: 'CONTRADICTORY_RULES',
          file: a.file,
          relatedFile: b.file,
          message: `Contradictory directives on "${a.subject}": [${a.rawLine}] vs [${b.rawLine}]`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      fileCount: Object.keys(filesMap).length,
      totalChars,
      maxTotalChars,
    },
  };
}

export function lintSkills(skillsDir: string, opts: { maxTotalChars?: number } = {}): SkillLintReport {
  const root = path.resolve(skillsDir);
  const filesMap: Record<string, string> = {};
  for (const rel of discoverSkillFiles(root)) {
    filesMap[rel] = fs.readFileSync(path.join(root, rel), 'utf8');
  }
  return lintSkillsContentMap(filesMap, opts);
}

export {
  computeLineDiff,
  listSkillVersions,
  ensureSkillBaselineSnapshot,
  applySkillPatch,
  rollbackSkillVersion,
  type SkillVersionRecord,
} from './skills-versions.js';
