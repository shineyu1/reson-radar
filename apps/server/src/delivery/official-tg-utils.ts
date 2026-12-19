/**
 * Quiet-Hours Evaluator, Telegram Webhook Secret Verifier & Telegram Bot API Call Helper.
 */

import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { readHeaderFirstValue } from '../middleware/client-ip.js';
import { sanitizeTelegramSecret, telegramFetch } from './telegram-transport.js';

function parseHhMm(str: unknown): number | null {
  const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function isValidHhMm(str: unknown): boolean {
  if (str === '' || str === null || str === undefined) return true;
  return parseHhMm(str) !== null;
}

export function isValidTimeZone(tz: unknown): boolean {
  const s = String(tz || '').trim();
  if (!s) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isWithinQuietHours(
  prefs: { quiet_hours_start?: string; quiet_hours_end?: string; timezone?: string },
  nowMs = Date.now()
): boolean {
  const startMin = parseHhMm(prefs.quiet_hours_start);
  const endMin = parseHhMm(prefs.quiet_hours_end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const tz = isValidTimeZone(prefs.timezone) ? String(prefs.timezone) : 'Asia/Shanghai';
  let curMin = 0;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(nowMs));
    const hh = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
    const mm = Number(parts.find((p) => p.type === 'minute')?.value || 0);
    curMin = hh * 60 + mm;
  } catch {
    const d = new Date(nowMs);
    curMin = d.getUTCHours() * 60 + d.getUTCMinutes();
  }

  return startMin < endMin ? (curMin >= startMin && curMin < endMin) : (curMin >= startMin || curMin < endMin);
}

function getLocalClockSeconds(tz: string, tsMs: number): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(tsMs));
    const hh = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
    const mm = Number(parts.find((p) => p.type === 'minute')?.value || 0);
    const ss = Number(parts.find((p) => p.type === 'second')?.value || 0);
    return hh * 3600 + mm * 60 + ss;
  } catch {
    const d = new Date(tsMs);
    return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  }
}

export function computeNextQuietEndIso(
  prefs: { quiet_hours_start?: string; quiet_hours_end?: string; timezone?: string },
  nowMs = Date.now(),
): string {
  const endMin = parseHhMm(prefs.quiet_hours_end);
  if (endMin === null) return new Date(nowMs).toISOString();
  const tz = isValidTimeZone(prefs.timezone) ? String(prefs.timezone) : 'Asia/Shanghai';
  const curSec = getLocalClockSeconds(tz, nowMs);
  const endSec = endMin * 60;
  let deltaSec = endSec > curSec ? endSec - curSec : 86_400 - curSec + endSec;
  let targetMs = nowMs + deltaSec * 1000;
  // Refine once for DST transitions so local wall-clock lands squarely on quiet_hours_end
  const landingSec = getLocalClockSeconds(tz, targetMs);
  let driftSec = endSec - landingSec;
  if (driftSec > 43_200) driftSec -= 86_400;
  if (driftSec < -43_200) driftSec += 86_400;
  if (driftSec !== 0) {
    targetMs += driftSec * 1000;
    if (targetMs <= nowMs) targetMs += 86_400_000;
  }
  return new Date(targetMs).toISOString();
}

export function checkOfficialTelegramWebhookSecret(
  req: Pick<IncomingMessage, 'headers'>,
  expectedSecret = process.env.OFFICIAL_TG_WEBHOOK_SECRET || ''
): { ok: true } | { ok: false; status: 503 | 403; code: string; message: string } {
  const expected = String(expectedSecret || '').trim();
  if (!expected) {
    return { ok: false, status: 503, code: 'TG_WEBHOOK_SECRET_NOT_CONFIGURED', message: 'Official Telegram webhook secret is not configured' };
  }
  const provided = readHeaderFirstValue(req.headers, 'x-telegram-bot-api-secret-token');
  if (!provided || provided.length !== expected.length) {
    return { ok: false, status: 403, code: 'INVALID_WEBHOOK_SECRET', message: 'Invalid Telegram webhook secret token' };
  }
  const matched = crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
  if (!matched) {
    return { ok: false, status: 403, code: 'INVALID_WEBHOOK_SECRET', message: 'Invalid Telegram webhook secret token' };
  }
  return { ok: true };
}

export async function callTelegramApi(
  method: string,
  payload: Record<string, unknown>,
  opts: { botToken?: string; fetchFn?: typeof globalThis.fetch; dryRun?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}
) {
  const token = String(opts.botToken ?? process.env.OFFICIAL_TG_BOT_TOKEN ?? '').trim();
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  if (opts.dryRun || !token) return { ok: true, dry_run: true, method, payload };

  const effectiveFetch = fetchFn === globalThis.fetch ? telegramFetch : fetchFn;
  try {
    const resp = await effectiveFetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: opts.signal ?? AbortSignal.timeout(Math.max(1000, opts.timeoutMs ?? 15000)),
    });
    const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: Boolean(resp.ok && json.ok !== false), status: resp.status, data: json };
  } catch (err) {
    return { ok: false, error: sanitizeTelegramSecret((err as Error)?.message || err, token) };
  }
}
