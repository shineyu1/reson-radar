#!/usr/bin/env node
/**
 * Reson Production & Local Health Check CLI.
 * Safely loads `.env` (NEVER prints tokens or secrets), checks:
 *   1. GET /api/v1/health
 *   2. GET /api/v1/admin/scheduler-health
 *   3. GET /api/v1/admin/ai-company/brain-health
 * Prints a clean human + JSON health summary and exits 0 (healthy) or 1 (unhealthy).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SECRET_REDACT_RE = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,})\b/g;

function redact(text) {
  return String(text ?? '').replace(SECRET_REDACT_RE, '[REDACTED]');
}

function loadDotEnvSafe(repoRoot) {
  const envFile = path.join(repoRoot, '.env');
  const loaded = {};
  if (!fs.existsSync(envFile)) return loaded;
  const raw = fs.readFileSync(envFile, 'utf8');
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key) loaded[key] = val;
  }
  return loaded;
}

function parseArgs(argv) {
  // Default 30s timeout avoids false timeouts on cold-start /api/v1/admin/ai-company/brain-health probes
  const opts = { url: '', jsonOnly: false, timeoutMs: 30000 };
  for (const arg of argv) {
    if (arg === '--json') {
      opts.jsonOnly = true;
    } else if (arg.startsWith('--url=')) {
      opts.url = arg.slice('--url='.length).trim().replace(/\/+$/, '');
    } else if (arg.startsWith('--timeout=')) {
      const n = Number(arg.slice('--timeout='.length));
      if (Number.isFinite(n) && n >= 500) opts.timeoutMs = Math.floor(n);
    }
  }
  return opts;
}

async function probeEndpoint(url, headers, timeoutMs) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', headers, signal: ctrl.signal });
    const latencyMs = Date.now() - started;
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const ok = res.ok && (body?.ok !== false);
    return { ok, status: res.status, latencyMs, data: body?.data ?? body ?? null, error: ok ? null : redact(body?.error?.message || `HTTP ${res.status}`) };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      data: null,
      error: redact(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dotEnv = loadDotEnvSafe(repoRoot);
  const env = { ...dotEnv, ...process.env };
  const args = parseArgs(process.argv.slice(2));

  const host = (env.HOST === '0.0.0.0' ? '127.0.0.1' : env.HOST) || '127.0.0.1';
  const port = env.PORT || '3480';
  const baseUrl = args.url || `http://${host}:${port}`;
  const adminToken = String(env.ADMIN_API_TOKEN || '').trim();
  const hasAdminToken = adminToken.length > 0 && !/^(change_me|your_|placeholder)/i.test(adminToken);

  const health = await probeEndpoint(`${baseUrl}/api/v1/health`, {}, args.timeoutMs);

  const adminHeaders = hasAdminToken ? { 'X-Admin-Token': adminToken } : {};
  const scheduler = hasAdminToken
    ? await probeEndpoint(`${baseUrl}/api/v1/admin/scheduler-health`, adminHeaders, args.timeoutMs)
    : { ok: true, skipped: true, status: 0, latencyMs: 0, data: null, error: 'ADMIN_API_TOKEN not configured; skipped admin check' };

  const brain = hasAdminToken
    ? await probeEndpoint(`${baseUrl}/api/v1/admin/ai-company/brain-health`, adminHeaders, args.timeoutMs)
    : { ok: true, skipped: true, status: 0, latencyMs: 0, data: null, error: 'ADMIN_API_TOKEN not configured; skipped admin check' };

  const brainDataOk = brain.skipped ? true : brain.ok && brain.data?.ok !== false && brain.data?.soul_integrity?.ok !== false;
  const overallOk = Boolean(health.ok && scheduler.ok && brainDataOk);

  const summary = {
    ok: overallOk,
    checked_at: new Date().toISOString(),
    target_url: baseUrl,
    checks: {
      health: {
        ok: health.ok,
        status: health.status,
        latency_ms: health.latencyMs,
        brain_engine: health.data?.brain_engine ?? null,
        error: health.error,
      },
      scheduler_health: {
        ok: scheduler.ok,
        skipped: Boolean(scheduler.skipped),
        status: scheduler.status,
        latency_ms: scheduler.latencyMs,
        job_count: Array.isArray(scheduler.data?.jobs) ? scheduler.data.jobs.length : null,
        error: scheduler.error,
      },
      brain_health: {
        ok: brainDataOk,
        skipped: Boolean(brain.skipped),
        status: brain.status,
        latency_ms: brain.latencyMs,
        engine: brain.data?.engine ?? health.data?.brain_engine ?? null,
        soul_ok: brain.data?.soul_integrity?.ok ?? null,
        detail: brain.data?.detail ? redact(brain.data.detail) : null,
        error: brain.error,
      },
    },
  };

  if (args.jsonOnly) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const icon = (ok, skipped) => (skipped ? 'SKIP' : ok ? 'PASS' : 'FAIL');
    console.log(`Reson Health Check (${baseUrl}) => ${overallOk ? 'HEALTHY' : 'UNHEALTHY'}`);
    console.log(`  [${icon(summary.checks.health.ok, false)}] /api/v1/health (${summary.checks.health.status}, ${summary.checks.health.latency_ms}ms, brain=${summary.checks.health.brain_engine ?? 'unknown'})`);
    console.log(`  [${icon(summary.checks.scheduler_health.ok, summary.checks.scheduler_health.skipped)}] /api/v1/admin/scheduler-health (${summary.checks.scheduler_health.skipped ? 'skipped: no ADMIN_API_TOKEN' : `status=${summary.checks.scheduler_health.status}, jobs=${summary.checks.scheduler_health.job_count ?? '?'}, ${summary.checks.scheduler_health.latency_ms}ms`})`);
    console.log(`  [${icon(summary.checks.brain_health.ok, summary.checks.brain_health.skipped)}] /api/v1/admin/ai-company/brain-health (${summary.checks.brain_health.skipped ? 'skipped: no ADMIN_API_TOKEN' : `status=${summary.checks.brain_health.status}, soul=${summary.checks.brain_health.soul_ok}, ${summary.checks.brain_health.latency_ms}ms`})`);
    console.log('\nJSON Summary:');
    console.log(JSON.stringify(summary, null, 2));
  }

  process.exit(overallOk ? 0 : 1);
}

void main();
