/**
 * Cloud & Local Runtime Helpers for Reson 1s On-Chain Launchpad Sniper Engine (`local-runner.ts`).
 * - Strict Feishu isolation (`LAUNCHPAD_FEISHU_ENABLED` defaults to '0'; never reads `FEISHU_ENABLED` / `FEISHU_BOSS_WEBHOOK_URL`).
 * - Parameterized SQLite DB path (`LAUNCHPAD_DB_PATH`) with WAL + busy_timeout=5000 + synchronous=NORMAL.
 * - Optional file logging (`LAUNCHPAD_FILE_LOG=0` delegates logs to stdout/journald).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyLaunchpadSqlitePragmas, ensureLaunchpadAgentV2Tables } from './case-store.js';
import type { SentinelClue } from './slow-sentinels.js';

export function loadLocalEnv(envPath: string): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...process.env };
  if (!fs.existsSync(envPath)) return merged;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!merged[k]) merged[k] = v;
  }
  return merged;
}

export function isLaunchpadFeishuEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return String(env.LAUNCHPAD_FEISHU_ENABLED || '').trim() === '1';
}

export function resolveLaunchpadFeishuWebhook(
  env: Record<string, string | undefined> = process.env,
  cliWebhookArg = ''
): string {
  if (!isLaunchpadFeishuEnabled(env)) return '';
  return String(cliWebhookArg || env.LAUNCHPAD_FEISHU_WEBHOOK_URL || '').trim();
}

export function isLaunchpadFileLogEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.LAUNCHPAD_FILE_LOG ?? '1').trim().toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'off';
}

export function resolveLaunchpadDbPath(
  env: Record<string, string | undefined>,
  repoRoot: string
): string {
  const configured = String(env.LAUNCHPAD_DB_PATH || '').trim();
  if (configured) return path.isAbsolute(configured) ? configured : path.resolve(repoRoot, configured);
  return path.join(repoRoot, 'data', 'launchpad-local-v2.db');
}

export function openLaunchpadDb(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  applyLaunchpadSqlitePragmas(db);
  ensureLaunchpadAgentV2Tables(db);
  return db;
}

export function createLogger(logPath: string | null): (msg: string) => void {
  return (msg: string) => {
    console.log(msg);
    if (logPath) {
      const line = `[${new Date().toISOString()}] ${msg}\n`;
      try {
        fs.appendFileSync(logPath, line, 'utf8');
      } catch {
        // non-fatal file logging failure
      }
    }
  };
}

export function isOfficialLaunchClue(clue: Pick<SentinelClue, 'source' | 'caseKey'>): boolean {
  return (
    clue.source === 'website' ||
    clue.source === 'twitter' ||
    clue.source === 'llms_txt' ||
    clue.caseKey.startsWith('four:preset:')
  );
}

export function readFlapAppsCount(appDb: DatabaseSync): number {
  try {
    const row = appDb
      .prepare(`SELECT summary_json FROM launchpad_snapshots WHERE snap_key = 'website:flap:apps' LIMIT 1`)
      .get() as { summary_json?: string } | undefined;
    if (!row?.summary_json) return 0;
    const parsed = JSON.parse(row.summary_json) as { slugs?: unknown[] };
    return Array.isArray(parsed.slugs) ? parsed.slugs.length : 0;
  } catch {
    return 0;
  }
}

const orcaBinaryProbeCache = new Map<string, boolean>();

export function clearOrcaBinaryProbeCache(): void {
  orcaBinaryProbeCache.clear();
}

export function isBinaryInPath(bin: string, env: Record<string, string | undefined> = process.env): boolean {
  const trimmed = bin.trim();
  if (!trimmed) return false;
  const pathEnv = String(env.PATH || env.Path || '');
  const cacheKey = `${trimmed}::${pathEnv}`;
  const cached = orcaBinaryProbeCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let found = false;
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    try { found = fs.existsSync(trimmed) && fs.statSync(trimmed).isFile(); } catch { found = false; }
  } else {
    for (const dir of pathEnv.split(path.delimiter).map((d) => d.trim()).filter(Boolean)) {
      try {
        const candidate = path.join(dir, trimmed);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) { found = true; break; }
      } catch { /* ignore */ }
    }
  }
  orcaBinaryProbeCache.set(cacheKey, found);
  return found;
}
