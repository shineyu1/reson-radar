/**
 * API v1 Unified Envelope, Weak ETag, Native Gzip, Strict CORS Allowlist & Safe JSON Body Reader.
 */

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface ApiErrorPayload {
  code: string;
  message: string;
  message_zh?: string;
  message_en?: string;
  retryable?: boolean;
  locked_meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface SendV1Options {
  status?: number;
  data?: unknown;
  error?: ApiErrorPayload | null;
  lang?: 'zh' | 'en';
  plan?: string;
  requestId?: string | null;
  extraHeaders?: Record<string, string | string[]>;
}

export function sendV1Response(
  req: IncomingMessage,
  res: ServerResponse,
  options: SendV1Options = {}
): void {
  const {
    status = 200,
    data = null,
    error = null,
    lang = 'zh',
    plan = 'free',
    requestId = null,
    extraHeaders = {},
  } = options;

  const ok = error === null && status < 400;
  const dataJson = JSON.stringify(data === undefined ? null : data);
  const errorJson = JSON.stringify(error);
  const metaJson = JSON.stringify({
    version: '1',
    server_time: new Date().toISOString(),
    request_id: requestId || `req_${crypto.randomBytes(6).toString('hex')}`,
    content_lang: lang,
    plan_code: plan,
  });
  const jsonStr = `{"ok":${ok},"data":${dataJson},"meta":${metaJson},"error":${errorJson}}`;
  const jsonBuf = Buffer.from(jsonStr, 'utf8');

  const contentHash = crypto
    .createHash('md5')
    .update(ok ? '1' : '0')
    .update('|')
    .update(lang)
    .update('|')
    .update(plan)
    .update('|')
    .update(dataJson)
    .update('|')
    .update(errorJson)
    .digest('base64url')
    .slice(0, 16);
  const etag = `W/"${contentHash}"`;

  const ifNoneMatch = req.headers['if-none-match'];
  if (
    req.method === 'GET' &&
    ifNoneMatch &&
    (ifNoneMatch === etag || ifNoneMatch === `"${contentHash}"` || ifNoneMatch === contentHash) &&
    status === 200
  ) {
    res.writeHead(304, {
      ETag: etag,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    });
    res.end();
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const shouldGzip = acceptEncoding.includes('gzip') && jsonBuf.length > 256;

  if (shouldGzip) {
    const gz = zlib.gzipSync(jsonBuf);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      ETag: etag,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    });
    res.end(gz);
  } else {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(jsonBuf.length),
      ETag: etag,
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    });
    res.end(jsonBuf);
  }
}

export function sendV1Error(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  errorObj: string | ApiErrorPayload,
  ctx: { lang?: 'zh' | 'en'; plan?: string; extraHeaders?: Record<string, string | string[]> } = {}
): void {
  const formattedError: ApiErrorPayload =
    typeof errorObj === 'string' ? { code: 'INTERNAL_ERROR', message: errorObj } : errorObj;

  sendV1Response(req, res, {
    status,
    data: null,
    error: formattedError,
    lang: ctx.lang ?? 'zh',
    plan: ctx.plan ?? 'free',
    extraHeaders: ctx.extraHeaders ?? {},
  });
}

export function resolveAllowedCorsOrigin(
  rawOrigin: string | undefined,
  options: { allowedOriginsEnv?: string; nodeEnv?: string } = {}
): string | null {
  const origin = String(rawOrigin || '').trim();
  if (!origin) return null;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== origin) {
    return null;
  }

  const allowlist = String(options.allowedOriginsEnv ?? process.env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s && s !== '*');

  if (allowlist.includes(origin)) return origin;

  const isProd = String(options.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  if (!isProd && parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
    return origin;
  }
  return null;
}

export const MAX_JSON_BODY_BYTES = 1_048_576; // 1 MB

export class HttpError extends Error {
  status: number;
  code: string;
  extra?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES
): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  if (total === 0) return {} as T;
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
}
