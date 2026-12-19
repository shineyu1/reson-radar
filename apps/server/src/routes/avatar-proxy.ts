/**
 * Same-Origin Disk-Cached X Avatar Proxy (`GET /api/avatar/x/:handle`).
 * - Resolves avatars via VPS (unrestricted network) + Cloudflare CDN caching.
 * - Eliminates client-side unavatar.io / pbs.twimg.com timeouts & 404s.
 * - Strict handle validation (^[a-zA-Z0-9_]{1,30}$), zero path traversal.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveMonorepoRoot } from '../env-loader.js';
import type { ServerAppDeps } from '../types.js';

const HANDLE_RE = /^\/api\/avatar\/x\/([a-zA-Z0-9_]{1,30})$/;
const IMG_TTL_MS = 14 * 86_400_000;
const MISS_TTL_MS = 2 * 3_600_000;
const MAX_IMAGE_BYTES = 512 * 1024;
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);

interface CachedImage {
  buf: Buffer;
  contentType: string;
}

const inFlight = new Map<string, Promise<CachedImage | null>>();

function getCacheDir(deps: ServerAppDeps): string {
  const override = String(deps.env?.AVATAR_CACHE_DIR || '').trim();
  const dir = override || path.join(resolveMonorepoRoot(), 'data', 'avatar-cache');
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return dir;
}

function readDiskCache(dir: string, key: string, nowMs: number): CachedImage | 'miss' | null {
  const missPath = path.join(dir, `${key}.miss`);
  try {
    const st = fs.statSync(missPath);
    if (nowMs - st.mtimeMs < MISS_TTL_MS) return 'miss';
  } catch {
    /* no miss marker */
  }

  const imgPath = path.join(dir, `${key}.img`);
  const metaPath = path.join(dir, `${key}.type`);
  try {
    const st = fs.statSync(imgPath);
    if (nowMs - st.mtimeMs >= IMG_TTL_MS || st.size === 0) return null;
    const buf = fs.readFileSync(imgPath);
    const contentType = fs.existsSync(metaPath) ? fs.readFileSync(metaPath, 'utf8').trim() : 'image/png';
    return { buf, contentType: ALLOWED_MIME.has(contentType) ? contentType : 'image/png' };
  } catch {
    return null;
  }
}

async function fetchImageUrl(url: string, fetchFn: typeof globalThis.fetch): Promise<CachedImage | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const resp = await fetchFn(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'ResonAvatarProxy/1.0', Accept: 'image/*' },
    });
    if (!resp.ok) return null;
    const rawType = (resp.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase() || '';
    if (!ALLOWED_MIME.has(rawType)) return null;
    const ab = await resp.arrayBuffer();
    if (ab.byteLength < 64 || ab.byteLength > MAX_IMAGE_BYTES) return null;
    return { buf: Buffer.from(ab), contentType: rawType };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveFxTwitterAvatarUrl(
  deps: ServerAppDeps,
  handle: string,
  fetchFn: typeof globalThis.fetch,
): Promise<string | null> {
  const fxBase = String(
    deps.env?.FX_API_BASE ||
      deps.env?.FX_BASE_URL ||
      deps.env?.FXTWITTER_BASE_URL ||
      process.env.RADAR_FX_BASE ||
      'https://api.fxtwitter.com',
  )
    .trim()
    .replace(/\/+$/, '');
  if (!fxBase) return null;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const resp = await fetchFn(`${fxBase}/${encodeURIComponent(handle)}`, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'ResonAvatarProxy/1.0', Accept: 'application/json' },
    });
    if (!resp.ok) return null;
    const body = (await resp.json()) as {
      user?: { avatar_url?: string; profile_image_url_https?: string };
      avatar_url?: string;
    };
    const raw = String(body?.user?.avatar_url || body?.user?.profile_image_url_https || body?.avatar_url || '').trim();
    if (!/^https:\/\//i.test(raw) || raw.includes('default_profile_images')) return null;
    return raw.replace('_normal.', '_200x200.');
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function persistResolvedAvatarUrl(deps: ServerAppDeps, key: string, avatarUrl: string): void {
  const nowIso = new Date(deps.nowFn()).toISOString();
  try {
    deps.intelDb
      .prepare(
        `UPDATE smart_accounts SET avatar_url = ?, updated_at = ?
         WHERE LOWER(handle) = ? AND COALESCE(avatar_url, '') != ?`,
      )
      .run(avatarUrl, nowIso, key, avatarUrl);
  } catch {
    /* ignore minimal schema */
  }
  try {
    deps.intelDb
      .prepare(
        `UPDATE projects SET avatar_url = ?, updated_at = ?
         WHERE LOWER(handle) = ? AND COALESCE(avatar_url, '') != ?`,
      )
      .run(avatarUrl, nowIso, key, avatarUrl);
  } catch {
    /* ignore minimal schema */
  }
}

function writeDiskCache(dir: string, key: string, img: CachedImage): void {
  try {
    fs.writeFileSync(path.join(dir, `${key}.img`), img.buf);
    fs.writeFileSync(path.join(dir, `${key}.type`), img.contentType, 'utf8');
    fs.rmSync(path.join(dir, `${key}.miss`), { force: true });
  } catch {
    /* ignore disk errors */
  }
}

function lookupDbAvatarUrl(deps: ServerAppDeps, key: string): string | null {
  try {
    const row = deps.intelDb
      .prepare(`SELECT avatar_url FROM projects WHERE LOWER(handle) = ? AND COALESCE(avatar_url, '') LIKE 'http%' LIMIT 1`)
      .get(key) as { avatar_url?: string } | undefined;
    if (row?.avatar_url) return row.avatar_url;
  } catch {
    /* ignore */
  }
  try {
    const row = deps.intelDb
      .prepare(`SELECT avatar_url FROM smart_accounts WHERE LOWER(handle) = ? AND COALESCE(avatar_url, '') LIKE 'http%' LIMIT 1`)
      .get(key) as { avatar_url?: string } | undefined;
    if (row?.avatar_url) return row.avatar_url;
  } catch {
    /* ignore */
  }
  return null;
}

async function fetchAndCache(deps: ServerAppDeps, dir: string, handle: string, key: string): Promise<CachedImage | null> {
  const fetchFn = deps.fetchFn || globalThis.fetch;
  const dbUrl = lookupDbAvatarUrl(deps, key);
  if (dbUrl) {
    const img = await fetchImageUrl(dbUrl, fetchFn);
    if (img) {
      writeDiskCache(dir, key, img);
      return img;
    }
  }

  const fxUrl = await resolveFxTwitterAvatarUrl(deps, handle, fetchFn);
  if (fxUrl && fxUrl !== dbUrl) {
    const img = await fetchImageUrl(fxUrl, fetchFn);
    if (img) {
      writeDiskCache(dir, key, img);
      persistResolvedAvatarUrl(deps, key, fxUrl);
      return img;
    }
  }

  const unavatarUrl = `https://unavatar.io/x/${encodeURIComponent(handle)}?fallback=false`;
  const fallbackImg = await fetchImageUrl(unavatarUrl, fetchFn);
  if (fallbackImg) {
    writeDiskCache(dir, key, fallbackImg);
    return fallbackImg;
  }

  try {
    fs.writeFileSync(path.join(dir, `${key}.miss`), '1', 'utf8');
  } catch {
    /* ignore */
  }
  return null;
}

export async function tryServeXAvatarProxy(
  req: IncomingMessage,
  res: ServerResponse,
  normalizedPath: string,
  deps: ServerAppDeps
): Promise<boolean> {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const match = HANDLE_RE.exec(normalizedPath);
  if (!match) return false;

  const handle = match[1]!;
  const key = handle.toLowerCase();
  const dir = getCacheDir(deps);
  const nowMs = deps.nowFn();

  const cached = readDiskCache(dir, key, nowMs);
  let result: CachedImage | null = null;
  if (cached === 'miss') {
    result = null;
  } else if (cached) {
    result = cached;
  } else {
    let job = inFlight.get(key);
    if (!job) {
      job = fetchAndCache(deps, dir, handle, key).finally(() => inFlight.delete(key));
      inFlight.set(key, job);
    }
    result = await job;
  }

  if (!result) {
    res.writeHead(404, { 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    res.end();
    return true;
  }

  res.writeHead(200, {
    'Content-Type': result.contentType,
    'Content-Length': String(result.buf.length),
    'Cache-Control': 'public, max-age=604800, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') res.end();
  else res.end(result.buf);
  return true;
}
