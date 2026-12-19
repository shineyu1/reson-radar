/**
 * Zero-dependency Monorepo Root Auto-Detection, `.env` Loader & Relative Path Resolver.
 * Ensures `npm run start --workspace=@reson/server` ALWAYS loads `<repoRoot>/.env`
 * (without overriding already-set process.env vars) and resolves relative `DATA_DIR`,
 * `APP_DB_PATH`, `INTEL_DB_PATH`, `GOVERNANCE_DIR`, and `WEB_DIST_DIR` against `<repoRoot>`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EnvMap } from './middleware/client-ip.js';

export function resolveMonorepoRoot(fromUrl: string = import.meta.url): string {
  const startDir = path.dirname(fileURLToPath(fromUrl));
  let cur = startDir;
  for (let i = 0; i < 6; i++) {
    const soulPath = path.join(cur, 'governance', 'SOUL.md');
    const pkgPath = path.join(cur, 'package.json');
    if (fs.existsSync(soulPath) && fs.existsSync(pkgPath)) {
      return cur;
    }
    if (fs.existsSync(pkgPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { workspaces?: unknown };
        if (Array.isArray(raw.workspaces)) {
          return cur;
        }
      } catch {
        // continue walking upward
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(startDir, '../../..');
}

export function parseDotEnvContent(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = String(raw || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let val = withoutExport.slice(eqIdx + 1).trim();
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      const quote = val[0];
      val = val.slice(1, -1);
      if (quote === '"') {
        val = val.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"');
      }
    } else {
      const commentIdx = val.indexOf(' #');
      if (commentIdx >= 0) {
        val = val.slice(0, commentIdx).trim();
      }
    }
    result[key] = val;
  }
  return result;
}

export function loadRepoDotEnv(
  repoRoot: string = resolveMonorepoRoot(),
  targetEnv: EnvMap = process.env,
): { loaded: boolean; envPath: string; keysLoaded: number } {
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) {
    return { loaded: false, envPath, keysLoaded: 0 };
  }
  const parsed = parseDotEnvContent(fs.readFileSync(envPath, 'utf8'));
  let keysLoaded = 0;
  for (const [k, v] of Object.entries(parsed)) {
    const existing = targetEnv[k];
    if (existing === undefined || existing === '') {
      targetEnv[k] = v;
      keysLoaded += 1;
    }
  }
  return { loaded: true, envPath, keysLoaded };
}

function resolveIfRelative(rawValue: string | undefined, repoRoot: string): string | undefined {
  const s = String(rawValue ?? '').trim();
  if (!s || s === ':memory:') return rawValue;
  if (path.isAbsolute(s)) return s;
  return path.resolve(repoRoot, s);
}

export function resolveRepoRelativePaths(targetEnv: EnvMap, repoRoot: string): void {
  const dataDir = resolveIfRelative(targetEnv.DATA_DIR || './data', repoRoot);
  if (dataDir) targetEnv.DATA_DIR = dataDir;

  const govDir = resolveIfRelative(targetEnv.GOVERNANCE_DIR || './governance', repoRoot);
  if (govDir) targetEnv.GOVERNANCE_DIR = govDir;

  if (targetEnv.APP_DB_PATH) {
    targetEnv.APP_DB_PATH = resolveIfRelative(targetEnv.APP_DB_PATH, repoRoot);
  }
  if (targetEnv.INTEL_DB_PATH) {
    targetEnv.INTEL_DB_PATH = resolveIfRelative(targetEnv.INTEL_DB_PATH, repoRoot);
  }
  if (targetEnv.WEB_DIST_DIR) {
    targetEnv.WEB_DIST_DIR = resolveIfRelative(targetEnv.WEB_DIST_DIR, repoRoot);
  }
}

export function bootstrapServerEnv(targetEnv: EnvMap = process.env): {
  repoRoot: string;
  dotEnvLoaded: boolean;
  envPath: string;
  keysLoaded: number;
  webDistDir: string;
} {
  const repoRoot = resolveMonorepoRoot();
  const dot = loadRepoDotEnv(repoRoot, targetEnv);
  resolveRepoRelativePaths(targetEnv, repoRoot);
  const webDistDir = targetEnv.WEB_DIST_DIR
    ? path.resolve(repoRoot, targetEnv.WEB_DIST_DIR)
    : path.join(repoRoot, 'apps', 'web', 'dist');
  return {
    repoRoot,
    dotEnvLoaded: dot.loaded,
    envPath: dot.envPath,
    keysLoaded: dot.keysLoaded,
    webDistDir,
  };
}
