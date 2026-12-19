/**
 * Native Telegram HTTP Transport with explicit proxy support (TG_PROXY_URL / HTTPS_PROXY)
 * and strict bot-token redaction in all error strings.
 */

import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export function sanitizeTelegramSecret(message: unknown, botToken = ''): string {
  let out = String(message ?? '');
  if (botToken) {
    out = out.split(String(botToken)).join('****');
  }
  return out
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot****')
    .replace(/\/hook\/[A-Za-z0-9_-]+/g, '/hook/****');
}

function isSupportedHttpProxyUrl(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) {
      return u.toString().replace(/\/$/, '');
    }
  } catch { /* ignore */ }
  return '';
}

export function resolveTelegramProxyUrl(explicitProxyUrl = '', env: Record<string, string | undefined> = process.env): string {
  const candidates = [explicitProxyUrl, env.TG_PROXY_URL, env.HTTPS_PROXY, env.https_proxy, env.ALL_PROXY, env.all_proxy];
  for (const c of candidates) {
    const valid = isSupportedHttpProxyUrl(c);
    if (valid) return valid;
  }
  return '';
}

function normalizeHeaders(rawHeaders: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders) return out;
  if (rawHeaders instanceof Headers) {
    rawHeaders.forEach((v, k) => { out[k.toLowerCase()] = v; });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const [k, v] of rawHeaders) out[k.toLowerCase()] = v;
    return out;
  }
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v !== undefined) out[k.toLowerCase()] = String(v);
  }
  return out;
}

export function requestViaHttpProxy(targetUrl: string, init: RequestInit = {}, proxyUrl = ''): Promise<Response> {
  const target = new URL(targetUrl);
  const proxy = new URL(proxyUrl);
  const signal = init.signal ?? null;

  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
  }

  const method = String(init.method || 'GET').toUpperCase();
  const headers = normalizeHeaders(init.headers);
  const bodyBuf = init.body ? Buffer.from(String(init.body), 'utf8') : null;
  if (bodyBuf && !headers['content-length']) headers['content-length'] = String(bodyBuf.length);
  headers.connection = 'close';

  const targetPort = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
  const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
  const authority = `${target.hostname}:${targetPort}`;

  const connectHeaders: Record<string, string> = { Host: authority, 'Proxy-Connection': 'Keep-Alive' };
  if (proxy.username || proxy.password) {
    const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`, 'utf8').toString('base64');
    connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let tlsSocket: tls.TLSSocket | null = null;
    const proxyTransport = proxy.protocol === 'https:' ? https : http;
    const connectReq = proxyTransport.request({
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      agent: false,
    });

    const onAbort = () => fail(new Error('Aborted'));
    const cleanup = () => { signal?.removeEventListener('abort', onAbort); };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      tlsSocket?.destroy();
      connectReq.destroy();
      reject(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    connectReq.on('error', (err) => fail(err));
    connectReq.on('connect', (proxyRes, socket, head) => {
      if (proxyRes.statusCode !== 200) {
        fail(new Error(`Proxy CONNECT rejected: HTTP ${proxyRes.statusCode}`));
        return;
      }
      if (head?.length) socket.unshift(head);

      const isHttps = target.protocol === 'https:';
      const innerTransport = isHttps ? https : http;
      const innerReq = innerTransport.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method,
          headers: { host: target.host, ...headers },
          agent: false,
          createConnection: () => {
            if (!isHttps) return socket;
            tlsSocket = tls.connect({ socket, servername: target.hostname });
            return tlsSocket;
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('error', (err) => fail(err));
          res.on('end', () => {
            if (settled) return;
            settled = true;
            cleanup();
            const status = Number(res.statusCode || 200);
            const respHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers || {})) {
              if (v === undefined) continue;
              if (Array.isArray(v)) v.forEach((item) => respHeaders.append(k, item));
              else respHeaders.set(k, String(v));
            }
            const buf = Buffer.concat(chunks);
            const nullBody = status === 101 || status === 204 || status === 205 || status === 304;
            resolve(new Response(nullBody ? null : buf, { status, statusText: res.statusMessage || '', headers: respHeaders }));
          });
        }
      );
      innerReq.on('error', (err) => fail(err));
      if (bodyBuf?.length) innerReq.write(bodyBuf);
      innerReq.end();
    });
    connectReq.end();
  });
}

export function createTelegramFetch(options: {
  baseFetch?: typeof globalThis.fetch;
  proxyUrl?: string;
  env?: Record<string, string | undefined>;
} = {}): typeof globalThis.fetch {
  const baseFetch = options.baseFetch ?? globalThis.fetch;
  const env = options.env ?? process.env;
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const explicitProxy = resolveTelegramProxyUrl(options.proxyUrl, env);
    if (explicitProxy) {
      return requestViaHttpProxy(urlStr, init, explicitProxy);
    }
    return baseFetch(input, init);
  };
}

export const telegramFetch = createTelegramFetch();
