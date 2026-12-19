/**
 * Static Built SPA Server for `apps/web/dist`.
 * Hooked into `router.ts` ONLY for non-`/api/*` & non-`/legacy*` GET/HEAD requests.
 * Guarantees:
 * - Zero path traversal outside `webDistDir`
 * - Zero interception of `/api/*` or `/legacy*` (preserves 100% 404 legacy guard & v1 RBAC)
 * - Proper MIME types + immutable caching for hashed `/assets/*`
 * - SPA `index.html` fallback for extensionless client routes (`/?tab=...&focus=...`)
 */

import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveMonorepoRoot } from './env-loader.js';
import type { EnvMap } from './middleware/client-ip.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export interface StaticWebHandlerOptions {
  webDistDir?: string;
  env?: EnvMap;
}

export interface StaticWebHandler {
  readonly distDir: string;
  isAvailable(): boolean;
  tryServe(req: IncomingMessage, res: ServerResponse, rawPathname: string): boolean;
}

export function resolveWebDistDir(options: StaticWebHandlerOptions = {}): string {
  const raw = options.webDistDir || options.env?.WEB_DIST_DIR || '';
  if (raw.trim()) {
    const repoRoot = resolveMonorepoRoot();
    return path.isAbsolute(raw) ? raw : path.resolve(repoRoot, raw);
  }
  return path.join(resolveMonorepoRoot(), 'apps', 'web', 'dist');
}

export function createStaticWebHandler(options: StaticWebHandlerOptions = {}): StaticWebHandler {
  const distDir = path.resolve(resolveWebDistDir(options));
  const distPrefix = distDir.endsWith(path.sep) ? distDir : `${distDir}${path.sep}`;

  function isAvailable(): boolean {
    return fs.existsSync(path.join(distDir, 'index.html'));
  }

  function sendFile(res: ServerResponse, filePath: string, isHead: boolean, isImmutableAsset: boolean): boolean {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return false;
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const cacheControl = isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache';
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Content-Length': String(stat.size),
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      };
      if (isHead) {
        res.writeHead(200, headers);
        res.end();
        return true;
      }
      const buf = fs.readFileSync(filePath);
      res.writeHead(200, { ...headers, 'Content-Length': String(buf.length) });
      res.end(buf);
      return true;
    } catch {
      return false;
    }
  }

  function tryServe(req: IncomingMessage, res: ServerResponse, rawPathname: string): boolean {
    const method = String(req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') return false;

    const cleanRaw = String(rawPathname || '/').split(/[?#]/, 1)[0] ?? '/';
    let decoded = cleanRaw;
    try {
      decoded = decodeURIComponent(cleanRaw);
    } catch {
      return false;
    }
    if (decoded.includes('\0')) return false;

    const normalizedPosix = path.posix.normalize('/' + decoded.replace(/^\/+/, ''));
    const lowerPosix = normalizedPosix.toLowerCase();
    // Never intercept any /api/* or /legacy* namespace
    if (
      lowerPosix === '/api' ||
      lowerPosix.startsWith('/api/') ||
      lowerPosix === '/legacy' ||
      lowerPosix.startsWith('/legacy/')
    ) {
      return false;
    }

    const indexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      return false;
    }

    const isHead = method === 'HEAD';
    const relSegments = normalizedPosix.replace(/^\/+/, '');
    if (relSegments) {
      const candidate = path.resolve(distDir, relSegments);
      if (candidate !== distDir && !candidate.startsWith(distPrefix)) {
        return false;
      }
      if (fs.existsSync(candidate)) {
        try {
          if (fs.statSync(candidate).isFile()) {
            const isHashedAsset = normalizedPosix.startsWith('/assets/');
            return sendFile(res, candidate, isHead, isHashedAsset);
          }
        } catch {
          return false;
        }
      }
      // If request looks like a missing static file (has extension), do NOT serve HTML
      if (path.posix.extname(normalizedPosix) !== '') {
        return false;
      }
    }

    return sendFile(res, indexPath, isHead, false);
  }

  return { distDir, isAvailable, tryServe };
}
