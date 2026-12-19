/**
 * Dual-channel Handoff Notifier to wake Pika for deep Launchpad research (`pika-webhook.ts`).
 * - Channel A (optional HTTP Webhook): `LAUNCHPAD_PIKA_WEBHOOK_URL` (env or hot-read from `.env`).
 * - Channel B (default zero-config local Orca CLI): `orca orchestration send --to bot:<name> --type handoff --body-file -`.
 * - Never logs any Webhook URL or secret token; dedupes by `case_key` within TTL (default 6h).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { FastLaneSignalEvent } from './fast-lane.js';
import type { InvestigationResult } from './investigator.js';
import type { LaunchpadPlatformId } from './manifests.js';
import { clearOrcaBinaryProbeCache, isBinaryInPath } from './runner-helpers.js';
import type { SentinelClue } from './slow-sentinels.js';

export { clearOrcaBinaryProbeCache, isBinaryInPath };

export type PikaWebhookSource = 'fast_lane' | 'website' | 'chain' | 'github' | 'twitter' | 'crtsh';

export interface PikaWebhookPayload {
  case_key: string; platform: LaunchpadPlatformId; source: PikaWebhookSource; event_type: string;
  title: string; summary: string; contract_address?: string; auto_armed_address?: string;
  impl_address?: string; product_name?: string; catalog_status?: string; business_strings?: string[];
  tx_hash?: string; block_number?: number; source_url?: string; detected_at: string;
}

export interface PikaWebhookNotifyResult {
  ok: boolean; sent: boolean; status: number; reason: string; channel?: 'webhook' | 'orca_cli' | 'off';
}

export type RunOrcaCliFn = (
  bin: string, args: string[], stdinBody: string, timeoutMs: number, env?: NodeJS.ProcessEnv
) => Promise<{ ok: boolean; code: number | null; reason: string }>;

export interface PikaWebhookOptions {
  webhookUrl?: string; env?: Record<string, string | undefined>; envFilePath?: string;
  fetchFn?: typeof globalThis.fetch; runOrcaCliFn?: RunOrcaCliFn;
  platform?: NodeJS.Platform; checkBinaryExistsFn?: (bin: string, env: Record<string, string | undefined>) => boolean;
  dedupeTtlMs?: number; timeoutMs?: number; orcaTimeoutMs?: number; retryDelayMs?: number;
}

const DEFAULT_DEDUPE_TTL_MS = 6 * 60 * 60_000;

export function buildCleanOrcaCliEnv(baseEnv: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    const up = k.toUpperCase();
    if (v === undefined || (up.startsWith('ORCA_') && up !== 'ORCA_CLI_BIN') || up === 'NO_PROXY' || up === 'ALL_PROXY') continue;
    out[k] = v;
  }
  const parts = String(baseEnv.NO_PROXY || baseEnv.no_proxy || '').split(',').map((s) => s.trim()).filter(Boolean);
  out.NO_PROXY = [...new Set([...parts, '127.0.0.1', 'localhost', '::1'])].join(',');
  return out;
}

function sanitizeCliStderr(raw: string): string {
  return raw.replace(/https?:\/\/\S+/gi, '<url>').replace(/([?&](?:token|secret|key|sign)=)[^&\s]+/gi, '$1****')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ****').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function readEnvFileKey(envFilePath: string | undefined, key: string): string {
  if (!envFilePath || !fs.existsSync(envFilePath)) return '';
  try {
    for (const line of fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      const eq = t.indexOf('=');
      if (t && !t.startsWith('#') && eq > 0 && t.slice(0, eq).trim() === key) return t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    }
  } catch { /* ignore unreadable .env */ }
  return '';
}

function defaultRunOrcaCli(
  bin: string, args: string[], stdinBody: string, timeoutMs: number, env: NodeJS.ProcessEnv = buildCleanOrcaCliEnv(process.env)
): Promise<{ ok: boolean; code: number | null; reason: string }> {
  return new Promise((resolve) => {
    let done = false, stderrBuf = '';
    const finish = (r: { ok: boolean; code: number | null; reason: string }) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env });
    child.stderr?.on('data', (c: Buffer | string) => { if (stderrBuf.length < 1024) stderrBuf += String(c); });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish({ ok: false, code: null, reason: 'orca_timeout' }); }, timeoutMs);
    child.on('error', () => finish({ ok: false, code: null, reason: 'orca_spawn_error' }));
    child.on('close', (code) => {
      if (code === 0) return finish({ ok: true, code: 0, reason: 'ok' });
      const detail = sanitizeCliStderr(stderrBuf);
      finish({ ok: false, code: code ?? null, reason: detail ? `orca_exit_${code ?? 'null'}: ${detail}` : `orca_exit_${code ?? 'null'}` });
    });
    try { child.stdin?.write(stdinBody, 'utf8'); child.stdin?.end(); } catch { finish({ ok: false, code: null, reason: 'orca_stdin_error' }); }
  });
}

function formatOrcaHandoffBody(p: PikaWebhookPayload): string {
  return [
    `请对以下 BSC 发射台高价值异动执行自主深度研究（case_key=${p.case_key}）：`,
    '1. 先查阅 `memory/launchpad-playbook.md` 对照历史模式与判断准则；',
    '2. 核查链上代理实现、官网目录/前端接口与官推社媒线索；',
    '3. 输出简明人话定性结论与可执行盯盘建议；',
    '4. 完成后将本次新案例与可复用规律沉淀回 `memory/launchpad-playbook.md`。',
    '', '```json', JSON.stringify(p, null, 2), '```',
  ].join('\n');
}

export class PikaWebhookNotifier {
  private sentCache = new Map<string, number>();
  constructor(private opts: PikaWebhookOptions = {}) {}

  private resolveEnv(key: string): string {
    return String((this.opts.env ?? process.env)[key] || '').trim() || readEnvFileKey(this.opts.envFilePath, key);
  }
  private resolveChannel(): { mode: 'webhook'; url: string } | { mode: 'orca_cli'; botName: string; bin: string } | { mode: 'off'; reason: string } {
    const url = (this.opts.webhookUrl?.trim() || this.resolveEnv('LAUNCHPAD_PIKA_WEBHOOK_URL')).trim();
    if (url) return { mode: 'webhook', url };
    const bot = this.resolveEnv('LAUNCHPAD_PIKA_ORCA_BOT');
    if (['off', 'none', '0', 'false'].includes(bot.toLowerCase())) return { mode: 'off', reason: 'unset' };
    const platform = this.opts.platform ?? process.platform;
    const bin = this.resolveEnv('ORCA_CLI_BIN') || (platform === 'win32' ? 'orca.exe' : 'orca');
    if (!this.opts.runOrcaCliFn) {
      if (platform !== 'win32') return { mode: 'off', reason: 'orca_non_windows' };
      if (!(this.opts.checkBinaryExistsFn ?? isBinaryInPath)(bin, this.opts.env ?? process.env)) return { mode: 'off', reason: 'orca_not_found' };
    }
    return { mode: 'orca_cli', botName: bot || 'pika', bin };
  }
  describeStartupChannel(): string {
    const ch = this.resolveChannel();
    return ch.mode === 'webhook' ? 'webhook' : ch.mode === 'orca_cli' ? `orca_cli(bot:${ch.botName})` : 'off';
  }
  async notify(payload: PikaWebhookPayload, nowMs = Date.now()): Promise<PikaWebhookNotifyResult> {
    const prev = this.sentCache.get(payload.case_key);
    if (prev !== undefined && nowMs - prev < (this.opts.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS)) return { ok: true, sent: false, status: 0, reason: 'deduped' };
    const ch = this.resolveChannel();
    if (ch.mode === 'off') return { ok: true, sent: false, status: 0, reason: ch.reason, channel: 'off' };
    if (ch.mode === 'webhook') {
      if (!/^https?:\/\//i.test(ch.url)) return { ok: false, sent: false, status: 0, reason: 'invalid_url', channel: 'webhook' };
      const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 10_000);
      try {
        const resp = await (this.opts.fetchFn ?? globalThis.fetch)(ch.url, {
          method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json', 'User-Agent': 'ResonLaunchpadMonitor/2.0' }, body: JSON.stringify(payload),
        });
        if (!resp.ok) return { ok: false, sent: false, status: resp.status, reason: `http_${resp.status}`, channel: 'webhook' };
        this.sentCache.set(payload.case_key, nowMs);
        return { ok: true, sent: true, status: resp.status, reason: 'ok', channel: 'webhook' };
      } catch (err) {
        return { ok: false, sent: false, status: 0, reason: (err as Error)?.name === 'AbortError' ? 'timeout' : 'network_error', channel: 'webhook' };
      } finally { clearTimeout(timer); }
    }
    const subject = `[Launchpad:${payload.platform.toUpperCase()}] ${payload.title}`.slice(0, 120);
    const args = ['orchestration', 'send', '--to', `bot:${ch.botName}`, '--type', 'handoff', '--from', 'reson-launchpad-monitor', '--subject', subject, '--body-file', '-', '--json'];
    const runCli = this.opts.runOrcaCliFn ?? defaultRunOrcaCli, body = formatOrcaHandoffBody(payload), timeout = this.opts.orcaTimeoutMs ?? 15_000;
    const cliEnv = buildCleanOrcaCliEnv(this.opts.env ?? process.env);
    let res = await runCli(ch.bin, args, body, timeout, cliEnv);
    if (!res.ok) {
      const waitMs = Math.max(0, this.opts.retryDelayMs ?? 1200);
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      res = await runCli(ch.bin, args, body, timeout, cliEnv);
    }
    if (res.ok) this.sentCache.set(payload.case_key, nowMs);
    return { ok: res.ok, sent: res.ok, status: res.code ?? 0, reason: res.reason, channel: 'orca_cli' };
  }
}

export function mapSlowClueToPikaSource(source: SentinelClue['source'] | 'chain'): PikaWebhookSource | null {
  if (source === 'website' || source === 'llms_txt') return 'website';
  return source === 'contract' || source === 'chain' ? 'chain' : source === 'github' ? 'github' : null;
}

export function buildPikaPayloadFromInvestigation(
  res: InvestigationResult, meta: { source: PikaWebhookSource; eventType: string; ev?: FastLaneSignalEvent; clue?: SentinelClue }
): PikaWebhookPayload {
  const c = res.caseRecord, insp = res.primaryInspection;
  return {
    case_key: c.case_key, platform: c.platform, source: meta.source, event_type: meta.eventType, title: c.headline_zh, summary: c.summary_zh,
    contract_address: meta.ev?.contract_address || insp?.address || meta.clue?.meta?.contracts?.[0],
    auto_armed_address: meta.ev?.auto_armed_address || meta.clue?.meta?.auto_armed_address,
    impl_address: insp?.implAddress ?? undefined, product_name: insp?.productName ?? undefined, catalog_status: insp?.catalogStatus,
    business_strings: insp?.businessStrings?.slice(0, 12), tx_hash: meta.ev?.tx_hash, block_number: meta.ev?.block_number,
    source_url: meta.ev?.action_url || meta.clue?.actionUrl || c.action_url, detected_at: meta.ev?.detected_at || c.updated_at || new Date().toISOString(),
  };
}
