/**
 * Zero-dependency native SMTP mailer (node:net + node:tls).
 * Supports implicit TLS (465) and STARTTLS (587) with AUTH LOGIN and UTF-8 bilingual OTP emails.
 */

import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  configured: boolean;
}

export interface SmtpOverrides {
  host?: string;
  port?: number | string;
  secure?: boolean | string;
  user?: string;
  pass?: string;
  from?: string;
}

export interface SmtpTransport {
  connectSocket?: (opts: { host: string; port: number; secure: boolean; timeoutMs: number }) => Promise<Duplex>;
  upgradeToTls?: (socket: Duplex, opts: { host: string; port: number; timeoutMs: number }) => Promise<Duplex>;
}

function sanitizeHeaderValue(raw: unknown): string {
  return String(raw ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function extractBareEmailAddress(raw: unknown): string {
  const cleaned = sanitizeHeaderValue(raw);
  const angleMatch = cleaned.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  if (angleMatch?.[1]) return angleMatch[1].trim();
  const bareMatch = cleaned.match(/([^\s<>@]+@[^\s<>@]+)/);
  return bareMatch?.[1] ? bareMatch[1].trim() : cleaned;
}

function encodeMimeHeaderWord(str: string): string {
  const s = sanitizeHeaderValue(str);
  if (!s) return '';
  if (/^[\x20-\x7E]*$/.test(s)) return s;
  return `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

function formatFromHeader(fromRaw: string, fallbackEmail: string): string {
  const cleaned = sanitizeHeaderValue(fromRaw || fallbackEmail);
  const m = cleaned.match(/^(.*?)<([^<>@\s]+@[^<>@\s]+)>$/);
  if (m) {
    const display = (m[1] || '').trim().replace(/^["']|["']$/g, '');
    const addr = (m[2] || '').trim();
    if (!display) return `<${addr}>`;
    return `${encodeMimeHeaderWord(display)} <${addr}>`;
  }
  return extractBareEmailAddress(cleaned) || sanitizeHeaderValue(fallbackEmail);
}

function dotStuffBody(text: string): string {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return normalized
    .split('\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

function sanitizeSmtpError(message: unknown, pass = ''): string {
  let out = String(message || 'SMTP_ERROR');
  if (pass) {
    const passB64 = Buffer.from(pass, 'utf8').toString('base64');
    out = out.split(pass).join('****').split(passB64).join('****');
  }
  return out;
}

export function resolveSmtpConfig(overrides: SmtpOverrides = {}, env = process.env): SmtpConfig {
  const host = String(overrides.host ?? env.SMTP_HOST ?? '').trim();
  const user = String(overrides.user ?? env.SMTP_USER ?? '').trim();
  const pass = String(overrides.pass ?? env.SMTP_PASS ?? '');
  const from = String(overrides.from ?? env.SMTP_FROM ?? '').trim() || user;
  const rawSecure = overrides.secure !== undefined ? overrides.secure : env.SMTP_SECURE;
  const rawPort = overrides.port !== undefined ? overrides.port : env.SMTP_PORT;

  let secure: boolean;
  if (typeof rawSecure === 'boolean') {
    secure = rawSecure;
  } else if (rawSecure !== undefined && rawSecure !== null && String(rawSecure).trim() !== '') {
    const norm = String(rawSecure).trim().toLowerCase();
    secure = norm === '1' || norm === 'true';
  } else {
    const p = Number(rawPort);
    secure = Number.isFinite(p) && p > 0 ? p === 465 : true;
  }

  const parsedPort = Number(rawPort);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? Math.trunc(parsedPort) : secure ? 465 : 587;
  return { host, port, secure, user, pass, from, configured: Boolean(host && user && pass) };
}

interface SmtpResponse {
  code: number;
  lines: string[];
  message: string;
}

function createLineResponseReader(socket: Duplex, timeoutMs: number) {
  let buffer = '';
  let currentLines: string[] = [];
  let closed = false;
  let fatalError: Error | null = null;
  const completed: SmtpResponse[] = [];
  const waiters: Array<{ resolve: (r: SmtpResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null }> = [];

  function flushWaiters(): void {
    while (waiters.length > 0 && (completed.length > 0 || fatalError || closed)) {
      const waiter = waiters.shift()!;
      if (waiter.timer) clearTimeout(waiter.timer);
      if (completed.length > 0) waiter.resolve(completed.shift()!);
      else waiter.reject(fatalError || new Error('SMTP connection closed unexpectedly'));
    }
  }

  const onData = (chunk: Buffer | string) => {
    buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
    while (true) {
      const nlIdx = buffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = buffer.slice(0, nlIdx).replace(/\r$/, '');
      buffer = buffer.slice(nlIdx + 1);
      if (!line && currentLines.length === 0) continue;
      currentLines.push(line);
      const m = line.match(/^(\d{3})([ -])?(.*)$/);
      if (m && m[2] !== '-') {
        const lines = currentLines;
        currentLines = [];
        completed.push({ code: Number(m[1]), lines, message: lines.join('\n') });
        flushWaiters();
      }
    }
  };
  const onError = (err: Error) => { if (!fatalError) fatalError = err; flushWaiters(); };
  const onClose = () => { closed = true; flushWaiters(); };

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);
  socket.on('end', onClose);

  return {
    readResponse(ms = timeoutMs): Promise<SmtpResponse> {
      if (completed.length > 0) return Promise.resolve(completed.shift()!);
      if (fatalError) return Promise.reject(fatalError);
      if (closed) return Promise.reject(new Error('SMTP connection closed unexpectedly'));
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, timer: null as ReturnType<typeof setTimeout> | null };
        if (ms > 0) {
          waiter.timer = setTimeout(() => {
            const idx = waiters.indexOf(waiter);
            if (idx >= 0) waiters.splice(idx, 1);
            reject(new Error(`SMTP response timeout after ${ms}ms`));
          }, ms);
          waiter.timer.unref?.();
        }
        waiters.push(waiter);
      });
    },
    detach(): void {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      socket.off('end', onClose);
      while (waiters.length > 0) {
        const w = waiters.shift()!;
        if (w.timer) clearTimeout(w.timer);
      }
    },
  };
}

function writeSocket(socket: Duplex, data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(data, 'utf8', (err) => (err ? reject(err) : resolve()));
  });
}

function defaultConnectSocket(opts: { host: string; port: number; secure: boolean; timeoutMs: number }): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sock = opts.secure
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host })
      : net.connect({ host: opts.host, port: opts.port });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error(`SMTP connect timeout (${opts.host}:${opts.port})`));
    }, opts.timeoutMs);
    timer.unref?.();
    const ev = opts.secure ? 'secureConnect' : 'connect';
    const cleanup = () => { clearTimeout(timer); sock.off(ev, onOk); sock.off('error', onErr); };
    const onOk = () => { if (!settled) { settled = true; cleanup(); resolve(sock); } };
    const onErr = (err: Error) => { if (!settled) { settled = true; cleanup(); reject(err); } };
    sock.once(ev, onOk);
    sock.once('error', onErr);
  });
}

function defaultUpgradeToTls(plainSocket: Duplex, opts: { host: string; timeoutMs: number }): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const tlsSock = tls.connect({ socket: plainSocket as net.Socket, servername: opts.host });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      tlsSock.destroy();
      reject(new Error(`SMTP STARTTLS handshake timeout (${opts.host})`));
    }, opts.timeoutMs);
    timer.unref?.();
    const cleanup = () => { clearTimeout(timer); tlsSock.off('secureConnect', onOk); tlsSock.off('error', onErr); };
    const onOk = () => { if (!settled) { settled = true; cleanup(); resolve(tlsSock); } };
    const onErr = (err: Error) => { if (!settled) { settled = true; cleanup(); reject(err); } };
    tlsSock.once('secureConnect', onOk);
    tlsSock.once('error', onErr);
  });
}

function assertCode(res: SmtpResponse, allowed: number | number[], stage: string): void {
  const list = Array.isArray(allowed) ? allowed : [allowed];
  if (!list.includes(res.code)) {
    const err = new Error(`SMTP ${stage} failed: expected ${list.join('/')}, got ${res.code} (${res.message})`) as Error & { code?: string; smtpCode?: number };
    err.code = 'SMTP_PROTOCOL_ERROR';
    err.smtpCode = res.code;
    throw err;
  }
}

export async function sendSmtpMail(options: SmtpOverrides & {
  to: string;
  subject: string;
  text: string;
  ehloHost?: string;
  timeoutMs?: number;
  transport?: SmtpTransport;
  env?: NodeJS.ProcessEnv;
}): Promise<{ ok: true; message_id: string; host: string; port: number; secure: boolean; to: string }> {
  const cfg = resolveSmtpConfig(options, options.env ?? process.env);
  if (!cfg.configured) {
    const err = new Error('SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS required)') as Error & { code?: string };
    err.code = 'SMTP_NOT_CONFIGURED';
    throw err;
  }
  const envelopeTo = extractBareEmailAddress(options.to);
  const envelopeFrom = extractBareEmailAddress(cfg.from || cfg.user);
  if (!envelopeTo.includes('@')) throw new Error('Invalid recipient email address');
  if (!envelopeFrom.includes('@')) throw new Error('Invalid sender email address');

  const connect = options.transport?.connectSocket ?? defaultConnectSocket;
  const upgrade = options.transport?.upgradeToTls ?? defaultUpgradeToTls;
  const safeTimeout = Math.max(500, Number(options.timeoutMs) || 15000);
  const safeEhlo = sanitizeHeaderValue(options.ehloHost || 'alpharadar.local').replace(/[^A-Za-z0-9.-]/g, '') || 'alpharadar.local';
  const messageId = `<${Date.now().toString(36)}.${crypto.randomBytes(6).toString('hex')}@${envelopeFrom.split('@')[1] || safeEhlo}>`;

  let socket: Duplex | null = null;
  let reader: ReturnType<typeof createLineResponseReader> | null = null;
  const sendCmd = async (cmd: string, expected: number | number[], stage: string) => {
    await writeSocket(socket!, `${cmd}\r\n`);
    const resp = await reader!.readResponse(safeTimeout);
    assertCode(resp, expected, stage);
    return resp;
  };

  try {
    socket = await connect({ host: cfg.host, port: cfg.port, secure: cfg.secure, timeoutMs: safeTimeout });
    reader = createLineResponseReader(socket, safeTimeout);
    assertCode(await reader.readResponse(safeTimeout), 220, 'GREETING');
    await sendCmd(`EHLO ${safeEhlo}`, 250, 'EHLO');

    if (!cfg.secure) {
      await sendCmd('STARTTLS', 220, 'STARTTLS');
      reader.detach();
      socket = await upgrade(socket, { host: cfg.host, port: cfg.port, timeoutMs: safeTimeout });
      reader = createLineResponseReader(socket, safeTimeout);
      await sendCmd(`EHLO ${safeEhlo}`, 250, 'EHLO_AFTER_STARTTLS');
    }

    await sendCmd('AUTH LOGIN', 334, 'AUTH_LOGIN');
    await sendCmd(Buffer.from(cfg.user, 'utf8').toString('base64'), 334, 'AUTH_USER');
    await sendCmd(Buffer.from(cfg.pass, 'utf8').toString('base64'), 235, 'AUTH_PASS');
    await sendCmd(`MAIL FROM:<${envelopeFrom}>`, 250, 'MAIL_FROM');
    await sendCmd(`RCPT TO:<${envelopeTo}>`, [250, 251], 'RCPT_TO');
    await sendCmd('DATA', 354, 'DATA');

    const headers = [
      `From: ${formatFromHeader(cfg.from, envelopeFrom)}`,
      `To: <${envelopeTo}>`,
      `Subject: ${encodeMimeHeaderWord(options.subject || 'Reson Notification')}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
    ];
    await writeSocket(socket, `${headers.join('\r\n')}\r\n\r\n${dotStuffBody(options.text)}\r\n.\r\n`);
    assertCode(await reader.readResponse(safeTimeout), 250, 'DATA_END');

    try {
      await writeSocket(socket, 'QUIT\r\n');
      await reader.readResponse(Math.min(2000, safeTimeout));
    } catch { /* ignore post-acceptance close */ }

    return { ok: true, message_id: messageId, host: cfg.host, port: cfg.port, secure: cfg.secure, to: envelopeTo };
  } catch (err) {
    const safeErr = new Error(sanitizeSmtpError((err as Error)?.message || err, cfg.pass)) as Error & { code?: string };
    safeErr.code = (err as { code?: string })?.code || 'SMTP_SEND_FAILED';
    throw safeErr;
  } finally {
    reader?.detach();
    socket?.end();
    socket?.destroy();
  }
}

export async function sendEmailOtpViaSmtp(options: SmtpOverrides & {
  to: string;
  code: string;
  ttlMinutes?: number;
  transport?: SmtpTransport;
  env?: NodeJS.ProcessEnv;
}) {
  const safeCode = String(options.code || '').trim();
  const mins = Math.max(1, Number(options.ttlMinutes) || 10);
  return sendSmtpMail({
    ...options,
    subject: `[Reson] 登录验证码 ${safeCode} / Sign-in Code`,
    text: [
      `您的 Reson 登录验证码是：${safeCode}`,
      `该验证码在 ${mins} 分钟内有效，请勿泄露给任何人。`,
      '',
      `Your Reson sign-in verification code is: ${safeCode}`,
      `This code expires in ${mins} minutes. Please do not share it with anyone.`,
    ].join('\n'),
  });
}
