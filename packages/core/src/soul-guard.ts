/**
 * Read-only SOUL.md cryptographic integrity verification.
 * Agents are strictly prohibited from modifying governance/soul/*.md.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SOUL_FILES = ['chief.md', 'analyst.md', 'patrol.md'] as const;

export interface SoulMismatch {
  file: string;
  expected: string;
  actual: string;
}

export interface SoulVerificationResult {
  ok: boolean;
  checked: string[];
  mismatches: SoulMismatch[];
  manifestPath: string;
}

export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n/g, '\n');
}

export function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(normalizeLineEndings(content), 'utf8').digest('hex');
}

export function computeSoulHashes(governanceDir: string): Record<string, string> {
  const soulDir = path.resolve(governanceDir, 'soul');
  const hashes: Record<string, string> = {};
  for (const file of SOUL_FILES) {
    const fullPath = path.join(soulDir, file);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing required SOUL file: ${fullPath}`);
    }
    hashes[file] = sha256Text(fs.readFileSync(fullPath, 'utf8'));
  }
  return hashes;
}

export function formatSoulManifest(hashes: Record<string, string>): string {
  return `${SOUL_FILES.map((file) => `${hashes[file]}  ${file}`).join('\n')}\n`;
}

export function parseSoulManifest(content: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const rawLine of normalizeLineEndings(content).split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (match) {
      map[match[2].trim()] = match[1].toLowerCase();
    }
  }
  return map;
}

export function verifySoulIntegrity(governanceDir: string): SoulVerificationResult {
  const soulDir = path.resolve(governanceDir, 'soul');
  const manifestPath = path.join(soulDir, 'soul.sha256');
  const checked: string[] = [];
  const mismatches: SoulMismatch[] = [];

  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      checked,
      mismatches: [{ file: 'soul.sha256', expected: 'present', actual: 'missing' }],
      manifestPath,
    };
  }

  const expectedMap = parseSoulManifest(fs.readFileSync(manifestPath, 'utf8'));

  for (const file of SOUL_FILES) {
    checked.push(file);
    const expected = expectedMap[file];
    const fullPath = path.join(soulDir, file);
    if (!expected) {
      mismatches.push({ file, expected: 'listed in soul.sha256', actual: 'missing from manifest' });
      continue;
    }
    if (!fs.existsSync(fullPath)) {
      mismatches.push({ file, expected, actual: 'FILE_MISSING' });
      continue;
    }
    const actual = sha256Text(fs.readFileSync(fullPath, 'utf8'));
    if (actual !== expected) {
      mismatches.push({ file, expected, actual });
    }
  }

  return {
    ok: mismatches.length === 0,
    checked,
    mismatches,
    manifestPath,
  };
}

export function assertSoulIntegrity(governanceDir: string): SoulVerificationResult {
  const result = verifySoulIntegrity(governanceDir);
  if (!result.ok) {
    const detail = result.mismatches
      .map((m) => `${m.file} (expected=${m.expected}, actual=${m.actual})`)
      .join('; ');
    const err = new Error(`SOUL.md integrity check failed: ${detail}`);
    (err as Error & { code: string }).code = 'SOUL_TAMPER_DETECTED';
    throw err;
  }
  return result;
}
