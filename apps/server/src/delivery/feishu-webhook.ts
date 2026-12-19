/**
 * Native Feishu / Lark Custom Webhook v2 Adapter (zero external dependencies).
 * - Official v2 HMAC-SHA256 signing: key = `${timestampSec}\n${secret}`, payload = ''
 * - Strict SSRF host allowlist (open.feishu.cn / open.larksuite.com / open.larkoffice.com)
 * - Respects dryRun / DELIVERY_DRY_RUN=1 / FEISHU_ENABLED=0
 * - Never leaks webhook token or secret in errors
 */

import crypto from 'node:crypto';
import { HttpError } from '../middleware/envelope.js';

export const ALLOWED_FEISHU_WEBHOOK_HOSTS = Object.freeze([
  'open.feishu.cn',
  'open.larksuite.com',
  'open.larkoffice.com',
]);

const ALLOWED_FEISHU_HOST_SET = new Set<string>(ALLOWED_FEISHU_WEBHOOK_HOSTS);
const FEISHU_HOOK_PREFIX = '/open-apis/bot/v2/hook/';
const FEISHU_HOOK_TOKEN_RE = /^[A-Za-z0-9_-]{4,128}$/;

export function isDeliveryDryRunEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.DELIVERY_DRY_RUN;
  if (raw === undefined || raw === null || String(raw).trim() === '') return false;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

export function isFeishuEnabledEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.FEISHU_ENABLED;
  if (raw === undefined || raw === null || String(raw).trim() === '') return true;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

export function signFeishuWebhook(timestampSec: string | number, secret: string): string {
  const ts = String(timestampSec ?? '').trim();
  const sec = String(secret ?? '');
  if (!ts || !sec) return '';
  return crypto.createHmac('sha256', `${ts}\n${sec}`).update('').digest('base64');
}

export function sanitizeWebhookError(msg: unknown): string {
  return String(msg || '')
    .replace(/\/hook\/[A-Za-z0-9_-]+/g, '/hook/****')
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot****')
    .replace(/([?&](?:token|secret|key|sign)=)[^&\s]+/gi, '$1****');
}

export function validateFeishuWebhookUrl(rawUrl: unknown): string {
  const allowedFmt = `https://(${ALLOWED_FEISHU_WEBHOOK_HOSTS.join(' | ')})${FEISHU_HOOK_PREFIX}<token>`;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', `Feishu webhook URL required: ${allowedFmt}`);
  }
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', `Invalid Feishu webhook URL: ${allowedFmt}`);
  }
  if (u.protocol !== 'https:') {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', `Feishu webhook URL must use https://: ${allowedFmt}`);
  }
  if (u.username || u.password) {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', 'Feishu webhook URL must not contain credentials');
  }
  const host = u.hostname.toLowerCase();
  if (!ALLOWED_FEISHU_HOST_SET.has(host)) {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', `Feishu webhook host not in official allowlist: ${host}`);
  }
  if (u.port !== '' && u.port !== '443') {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', 'Feishu webhook URL only allows default HTTPS port 443');
  }
  if (u.search || u.hash) {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', 'Feishu webhook URL must not contain query or hash');
  }
  if (!u.pathname.startsWith(FEISHU_HOOK_PREFIX)) {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', `Feishu webhook path must start with ${FEISHU_HOOK_PREFIX}`);
  }
  const hookToken = u.pathname.slice(FEISHU_HOOK_PREFIX.length);
  if (!FEISHU_HOOK_TOKEN_RE.test(hookToken)) {
    throw new HttpError(400, 'INVALID_WEBHOOK_URL', 'Invalid Feishu hook token format');
  }
  return `https://${host}${FEISHU_HOOK_PREFIX}${hookToken}`;
}

export interface FeishuCardField {
  label?: string;
  name?: string;
  value?: string;
  is_short?: boolean;
}

export interface FeishuCardPayload {
  msg_type: 'interactive';
  card: {
    config: { wide_screen_mode: boolean };
    header: { title: { tag: 'plain_text'; content: string }; template: string };
    elements: unknown[];
  };
  timestamp?: string;
  sign?: string;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function buildFeishuInteractiveCard(options: {
  title?: string;
  headerTemplate?: string;
  fields?: FeishuCardField[];
  summary?: string;
  markdownBlocks?: string[];
  actionUrl?: string;
  actionText?: string;
  secondaryAction?: { url: string; text: string; type?: 'default' | 'danger' | 'primary' } | null;
  extraActions?: Array<{ url: string; text: string; type?: 'default' | 'danger' | 'primary' }>;
  footerNote?: string;
} = {}): FeishuCardPayload {
  const elements: unknown[] = [];

  if (options.summary?.trim()) {
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: options.summary.trim() },
    });
  }

  for (const md of options.markdownBlocks ?? []) {
    if (md?.trim()) {
      elements.push({
        tag: 'div',
        text: { tag: 'lark_md', content: md.trim() },
      });
    }
  }

  const cleanFields = (options.fields ?? [])
    .filter((f) => f && (f.label || f.name || f.value))
    .map((f) => {
      const label = String(f.label ?? f.name ?? '').trim();
      const value = String(f.value ?? '').trim();
      return {
        is_short: f.is_short !== false,
        text: {
          tag: 'lark_md',
          content: label ? `**${label}**\n${value || '-'}` : value,
        },
      };
    });

  if (cleanFields.length > 0) {
    elements.push({ tag: 'div', fields: cleanFields });
  }

  const actions: unknown[] = [];
  if (options.actionUrl && isValidHttpUrl(options.actionUrl)) {
    actions.push({
      tag: 'button',
      text: { tag: 'plain_text', content: String(options.actionText || '查看详情').trim() },
      type: 'primary',
      url: options.actionUrl.trim(),
    });
  }
  if (options.secondaryAction?.url && isValidHttpUrl(options.secondaryAction.url)) {
    actions.push({
      tag: 'button',
      text: { tag: 'plain_text', content: options.secondaryAction.text.trim() },
      type: options.secondaryAction.type || 'danger',
      url: options.secondaryAction.url.trim(),
    });
  }
  for (const extra of options.extraActions ?? []) {
    if (extra?.url && isValidHttpUrl(extra.url)) {
      actions.push({
        tag: 'button',
        text: { tag: 'plain_text', content: extra.text.trim() },
        type: extra.type || 'default',
        url: extra.url.trim(),
      });
    }
  }
  if (actions.length > 0) {
    elements.push({ tag: 'action', actions });
  }

  if (options.footerNote?.trim()) {
    elements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: options.footerNote.trim() }],
    });
  }

  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: String(options.title || 'Reson Alert').trim() },
        template: String(options.headerTemplate || 'blue').trim() || 'blue',
      },
      elements,
    },
  };
}

export interface FeishuSendResult {
  ok: boolean;
  sent: boolean;
  dryRun: boolean;
  disabled?: boolean;
  reason?: string;
  status?: number;
  timedOut?: boolean;
  error?: string;
  preview?: FeishuCardPayload;
  response?: unknown;
}

export async function sendFeishuWebhook(options: {
  webhookUrl: string;
  secret?: string;
  card: FeishuCardPayload;
  fetchFn?: typeof globalThis.fetch;
  dryRun?: boolean;
  bypassEnvDryRun?: boolean;
  nowMs?: number;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  retryDelaysMs?: number[];
}): Promise<FeishuSendResult> {
  const urlStr = String(options.webhookUrl || '').trim();
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' || !u.hostname) throw new Error('bad url');
  } catch {
    return { ok: false, sent: false, dryRun: Boolean(options.dryRun), error: 'INVALID_WEBHOOK_URL' };
  }

  const timestampSec = String(Math.floor(Number(options.nowMs || Date.now()) / 1000));
  const payload: FeishuCardPayload = { ...options.card };
  if (options.secret?.trim()) {
    payload.timestamp = timestampSec;
    payload.sign = signFeishuWebhook(timestampSec, options.secret);
  }

  const allowBypass = Boolean(options.bypassEnvDryRun) && fetchFn !== globalThis.fetch;
  const feishuDisabled = !allowBypass && !isFeishuEnabledEnv(env);
  const envDryRun = !allowBypass && isDeliveryDryRunEnv(env);
  if (options.dryRun || feishuDisabled || envDryRun) {
    return {
      ok: true,
      sent: false,
      dryRun: true,
      disabled: feishuDisabled,
      reason: feishuDisabled ? 'feishu_disabled' : 'dry_run',
      preview: payload,
    };
  }

  const timeoutMs = Math.max(50, Number(options.timeoutMs) || 15000);
  const retryDelays = options.retryDelaysMs ?? [800, 2000];
  let lastResult: FeishuSendResult = { ok: false, sent: false, dryRun: false, error: 'NETWORK_ERROR: unknown' };

  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    if (attempt > 0) {
      const waitMs = Math.max(0, Number(retryDelays[attempt - 1]) || 0);
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    }
    try {
      const res = await fetchFn(urlStr, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const okCode = Boolean(body && (Number(body.code) === 0 || Number(body.StatusCode) === 0));
      if (res.ok && okCode) {
        return { ok: true, sent: true, dryRun: false, status: res.status, response: body };
      }
      const errMsg = String(body?.msg || body?.StatusMessage || `HTTP_${res.status}`);
      lastResult = { ok: false, sent: false, dryRun: false, status: res.status, error: sanitizeWebhookError(`FEISHU_API_ERROR: ${errMsg}`) };
      if (res.status !== 429 && res.status < 500) return lastResult;
    } catch (err) {
      const e = err as Error;
      const isTimeout = e?.name === 'TimeoutError' || e?.name === 'AbortError' || /timeout|timed?\s*out|aborted/i.test(String(e?.message || e));
      lastResult = {
        ok: false,
        sent: false,
        dryRun: false,
        timedOut: isTimeout,
        error: sanitizeWebhookError(`${isTimeout ? 'TIMEOUT_ERROR' : 'NETWORK_ERROR'}: ${e?.message || err}`),
      };
    }
  }
  return lastResult;
}
