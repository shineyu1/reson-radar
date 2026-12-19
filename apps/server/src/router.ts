/**
 * Deny-by-Default API v1 Router.
 * Security guarantees:
 * 1. ZERO legacy `/api/*` or `/legacy*` routes -> always returns 404.
 * 2. Every registered route explicitly declares `access: 'public' | 'authenticated' | 'admin' | 'internal'`.
 * 3. Admin routes strictly call `verifyStrictAdminAccess` (NEVER trusts 127.0.0.1!).
 * 4. Internal routes strictly call `verifyInternalIngestAccess` (503 if unset, 403 if mismatch).
 * 5. Bounded-Map sliding-window rate limiter on high-risk endpoints.
 * 6. Strict CORS Origin allowlist (never reflects arbitrary Origins with credentials).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { redactSecrets } from '@reson/core';
import { getClientIp } from './middleware/client-ip.js';
import {
  isLegacyApiPath,
  verifyInternalIngestAccess,
  verifyStrictAdminAccess,
} from './middleware/security-guards.js';
import { createApiRateLimiter, type ApiRateLimiter } from './middleware/rate-limit.js';
import {
  HttpError,
  resolveAllowedCorsOrigin,
  sendV1Error,
  sendV1Response,
} from './middleware/envelope.js';
import {
  LOCAL_PREVIEW_USER_ID,
  ensureLocalPreviewUser,
  extractAuthContext,
  isOpenBetaProPreviewEnabled,
} from './middleware/auth-context.js';
import { authRoutes } from './routes/auth.js';
import { billingRoutes } from './routes/billing.js';
import { campaignControlRoutes } from './routes/campaign-control.js';
import { computeUserAccessState } from './auth/campaign-access-service.js';
import { projectRoutes } from './routes/projects.js';
import { projectWave13Routes } from './routes/projects-wave13.js';
import { projectWave20Routes } from './routes/projects-wave20.js';
import { projectsInboxRoutes } from './routes/projects-inbox.js';
import { projectsWave21Routes } from './routes/projects-wave21.js';
import { v3Wave1Routes } from './routes/v3-wave1.js';
import { v3AlertRoutes } from './routes/v3-alerts.js';
import { opportunityRoutes } from './routes/opportunities.js';
import { warroomReadinessRoutes } from './routes/warroom-readiness.js';
import { warroomRoutes } from './routes/warrooms.js';
import { chainOpportunityRoutes } from './routes/chain-opportunities.js';
import { ecosystemSpotlightRoutes } from './routes/ecosystem-spotlights.js';
import { resonanceRoutes } from './routes/resonance.js';
import { calendarRoutes } from './routes/calendar.js';
import { oracleRoutes } from './routes/oracle.js';
import { feedbackRoadmapRoutes } from './routes/feedback-roadmap.js';
import { flapMonitorRoutes } from './routes/flap-monitor.js';
import { launchpadRoutes } from './routes/launchpads.js';
import { deliveryRoutes } from './routes/delivery.js';
import { signalRoutes } from './routes/signals.js';
import { errorCenterRoutes } from './routes/error-center.js';
import { rlLoopRoutes } from './routes/rl-loop.js';
import { adminSmartAccountRoutes } from './routes/admin-smart-accounts.js';
import { adminProactiveChiefRoutes } from './routes/admin-proactive-chief.js';
import { adminBillingGrowthRoutes } from './routes/admin-billing-growth.js';
import { pod5RlHealthRoutes } from './routes/pod5-rl-health.js';
import { adminRoutes } from './routes/admin.js';
import { internalRoutes } from './routes/internal.js';
import { radarRoutes } from './radar/index.js';
import { walletRadarRoutes } from './wallet-radar/index.js';
import { createStaticWebHandler } from './static-web.js';
import { tryServeXAvatarProxy } from './routes/avatar-proxy.js';
import { recordHttpRequestDuration } from './middleware/runtime-perf-monitor.js';
import type { RouteDef, ServerAppDeps } from './types.js';

interface CompiledRoute {
  def: RouteDef;
  paramNames: string[];
  regex: RegExp;
}

function compilePattern(pattern: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const escaped = pattern
    .replace(/\/+$/, '')
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        paramNames.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${escaped || '/'}$`), paramNames };
}

export function createV1Router(
  deps: ServerAppDeps,
  opts: { rateLimiter?: ApiRateLimiter; webDistDir?: string } = {}
) {
  const staticWeb = createStaticWebHandler({ webDistDir: opts.webDistDir, env: deps.env });
  const allRoutes: RouteDef[] = [
    {
      method: 'GET',
      pattern: '/api/v1/health',
      access: 'public',
      handler: (ctx) => ({
        data: {
          status: 'ok',
          brain_engine: ctx.deps.brain.engineName,
          server_time: new Date(ctx.deps.nowFn()).toISOString(),
        },
      }),
    },
    ...authRoutes,
    ...billingRoutes,
    ...projectWave13Routes,
    ...projectWave20Routes,
    ...projectsInboxRoutes,
    ...projectsWave21Routes,
    ...v3Wave1Routes,
    ...v3AlertRoutes,
    ...projectRoutes,
    ...opportunityRoutes,
    ...warroomReadinessRoutes,
    ...warroomRoutes,
    ...chainOpportunityRoutes,
    ...ecosystemSpotlightRoutes,
    ...resonanceRoutes,
    ...radarRoutes,
    ...walletRadarRoutes,
    ...calendarRoutes,
    ...oracleRoutes,
    ...feedbackRoadmapRoutes,
    ...flapMonitorRoutes,
    ...launchpadRoutes,
    ...deliveryRoutes,
    ...signalRoutes,
    ...errorCenterRoutes,
    ...rlLoopRoutes,
    ...adminSmartAccountRoutes,
    ...adminProactiveChiefRoutes,
    ...adminBillingGrowthRoutes,
    ...pod5RlHealthRoutes,
    ...adminRoutes,
    ...campaignControlRoutes,
    ...internalRoutes,
  ];

  const compiled: CompiledRoute[] = allRoutes.map((def) => {
    const { regex, paramNames } = compilePattern(def.pattern);
    return { def, paramNames, regex };
  });

  const rateLimiter = opts.rateLimiter ?? createApiRateLimiter({ env: deps.env, nowFn: deps.nowFn });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqStartMs = Date.now();
    const hostHeader = String(req.headers.host || '127.0.0.1');
    const rawReqUrl = String(req.url || '/');
    const safeUrlInput = rawReqUrl.startsWith('//') ? '/' + rawReqUrl.replace(/^\/+/, '') : rawReqUrl;
    const url = new URL(safeUrlInput, `http://${hostHeader}`);
    const rawPathname = rawReqUrl.split(/[?#]/, 1)[0] || '/';
    const normalizedPath = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    res.once('finish', () => {
      recordHttpRequestDuration({ method, path: normalizedPath, status: res.statusCode, durationMs: Date.now() - reqStartMs });
    });

    // Strict CORS allowlist
    const corsOrigin = resolveAllowedCorsOrigin(req.headers.origin as string | undefined, {
      allowedOriginsEnv: deps.env.CORS_ALLOWED_ORIGINS,
      nodeEnv: deps.env.NODE_ENV,
    });
    const corsHeaders: Record<string, string> = corsOrigin
      ? {
          'Access-Control-Allow-Origin': corsOrigin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Internal-Token',
          Vary: 'Origin',
        }
      : {};

    if (method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    // Hard 404 on ANY legacy /api/* or /legacy/* route (ZERO legacy routes!)
    if (isLegacyApiPath(rawPathname)) {
      sendV1Error(req, res, 404, { code: 'NOT_FOUND', message: 'Endpoint not found' }, { extraHeaders: corsHeaders });
      return;
    }

    // Same-origin cached X avatar proxy (`/api/avatar/x/:handle`)
    if (normalizedPath.startsWith('/api/avatar/x/')) {
      if (await tryServeXAvatarProxy(req, res, normalizedPath, deps)) return;
    }

    // Match route
    let matched: CompiledRoute | null = null;
    const params: Record<string, string> = {};
    for (const entry of compiled) {
      if (entry.def.method !== method) continue;
      const m = normalizedPath.match(entry.regex);
      if (m) {
        matched = entry;
        entry.paramNames.forEach((name, idx) => {
          params[name] = decodeURIComponent(m[idx + 1] || '');
        });
        break;
      }
    }

    if (!matched) {
      if (
        (method === 'GET' || method === 'HEAD') &&
        normalizedPath !== '/api' &&
        !normalizedPath.startsWith('/api/') &&
        staticWeb.tryServe(req, res, rawPathname)
      ) {
        return;
      }
      sendV1Error(req, res, 404, { code: 'NOT_FOUND', message: `Route not found: ${method} ${normalizedPath}` }, { extraHeaders: corsHeaders });
      return;
    }

    // Bounded-Map Rate Limiter check
    const rl = rateLimiter.checkRequest(req, normalizedPath, method);
    if (!rl.allowed) {
      sendV1Error(
        req,
        res,
        429,
        { code: 'RATE_LIMITED', message: rl.error || 'Too many requests', retry_after_seconds: rl.retryAfterSeconds },
        { extraHeaders: { ...corsHeaders, ...(rl.headers || {}) } }
      );
      return;
    }

    // Extract session auth context (strictly defaults to guest=free)
    const auth = extractAuthContext(deps.appDb, req, url, { nowMs: deps.nowFn(), env: deps.env });
    const clientIp = getClientIp(req, deps.env);

    // Deny-by-Default RBAC Enforcement
    let adminActor: string | null = null;
    if (matched.def.access === 'internal') {
      const check = verifyInternalIngestAccess(req, deps.env);
      if (!check.ok) {
        sendV1Error(req, res, check.status, { code: check.code, message: check.error }, { lang: auth.lang, plan: auth.plan, extraHeaders: corsHeaders });
        return;
      }
    } else if (matched.def.access === 'admin') {
      const check = verifyStrictAdminAccess(req, { authCtx: auth, env: deps.env });
      if (!check.ok) {
        // Stealth 404: never reveal admin endpoint existence to non-owners
        sendV1Error(req, res, 404, { code: 'NOT_FOUND', message: 'Endpoint not found' }, { lang: auth.lang, plan: auth.plan, extraHeaders: corsHeaders });
        return;
      }
      adminActor = check.actor;
    } else if (matched.def.access === 'authenticated') {
      const isPreviewTrackingAllowed =
        !auth.authenticated &&
        isOpenBetaProPreviewEnabled(deps.env) &&
        auth.activeUserId === LOCAL_PREVIEW_USER_ID &&
        (normalizedPath === '/api/v1/tracking' ||
          normalizedPath === '/api/v1/tracking/export' ||
          normalizedPath === '/api/v1/projects/mark-read-batch' ||
          normalizedPath === '/api/v1/projects/mark-seen' ||
          normalizedPath === '/api/v1/projects/manual-track' ||
          normalizedPath === '/api/v1/projects/report-missing' ||
          normalizedPath === '/api/v1/delivery/channels' ||
          normalizedPath === '/api/v1/delivery/history' ||
          normalizedPath === '/api/v1/delivery/official-tg/init' ||
          normalizedPath === '/api/v1/delivery/official-tg/status' ||
          normalizedPath === '/api/v1/delivery/official-tg/preferences' ||
          normalizedPath === '/api/v1/auth/play-profile' ||
          normalizedPath === '/api/v1/delivery/daily-action-plan' ||
          normalizedPath === '/api/v1/delivery/daily-action-plan/send' ||
          normalizedPath === '/api/v1/delivery/test' ||
          normalizedPath === '/api/v1/alerts/in-app' ||
          /^\/api\/v1\/alerts\/in-app\/[^/]+\/ack$/.test(normalizedPath) ||
          /^\/api\/v1\/delivery\/channels\/[^/]+$/.test(normalizedPath) ||
          /^\/api\/v1\/projects\/[^/]+\/(?:state|viewed|seen|feedback|outcome|deep-research)$/.test(normalizedPath));
      if (isPreviewTrackingAllowed) {
        ensureLocalPreviewUser(deps.appDb, new Date(deps.nowFn()).toISOString());
      } else if (!auth.authenticated || !auth.activeUserId) {
        sendV1Error(
          req,
          res,
          401,
          { code: 'UNAUTHORIZED', message: 'Authentication required' },
          { lang: auth.lang, plan: 'free', extraHeaders: corsHeaders }
        );
        return;
      }
    }

    // Hard access gate on terminal data endpoints when gate_enabled=true
    const isGateExempt =
      matched.def.access === 'admin' ||
      matched.def.access === 'internal' ||
      normalizedPath === '/api/v1/health' ||
      normalizedPath.startsWith('/api/v1/auth/') ||
      normalizedPath.startsWith('/api/v1/campaign/') ||
      normalizedPath.startsWith('/api/v1/billing/') ||
      normalizedPath.startsWith('/api/v1/landing/');
    if (!isGateExempt && String(deps.env.NODE_ENV || '').toLowerCase() !== 'test') {
      const accessState = computeUserAccessState(deps.appDb, auth.user, deps.nowFn());
      if (!accessState.has_access) {
        sendV1Error(
          req,
          res,
          403,
          { code: 'ACCESS_GATE_LOCKED', message: '请先使用 X 登录并完成转发解锁或升级 Pro 后进入系统' },
          { lang: auth.lang, plan: auth.plan, extraHeaders: corsHeaders },
        );
        return;
      }
    }

    try {
      const result = await matched.def.handler({
        req,
        res,
        url,
        pathname: normalizedPath,
        params,
        auth,
        adminActor,
        clientIp,
        deps,
      });

      if (result.raw) {
        const buf = Buffer.isBuffer(result.raw.body) ? result.raw.body : Buffer.from(result.raw.body, 'utf8');
        res.writeHead(result.status ?? 200, {
          'Content-Type': result.raw.contentType,
          'Content-Length': String(buf.length),
          ...corsHeaders,
          ...(result.raw.headers || {}),
          ...(result.extraHeaders || {}),
        });
        res.end(buf);
        return;
      }

      sendV1Response(req, res, {
        status: result.status ?? 200,
        data: result.data ?? null,
        error: null,
        lang: auth.lang,
        plan: auth.plan,
        extraHeaders: { ...corsHeaders, ...(result.extraHeaders || {}) },
      });
    } catch (err) {
      if (err instanceof HttpError) {
        sendV1Error(
          req,
          res,
          err.status,
          { code: err.code, message: err.message, ...(err.extra || {}) },
          { lang: auth.lang, plan: auth.plan, extraHeaders: corsHeaders }
        );
        return;
      }
      const message = redactSecrets(String((err as Error)?.message || err || 'Internal server error'));
      sendV1Error(
        req,
        res,
        500,
        { code: 'INTERNAL_ERROR', message },
        { lang: auth.lang, plan: auth.plan, extraHeaders: corsHeaders }
      );
    }
  }

  return { handle, rateLimiter, routeCount: compiled.length };
}
