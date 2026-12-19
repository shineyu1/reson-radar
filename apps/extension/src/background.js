/**
 * Reson Chrome Companion — MV3 Service Worker.
 * Centralizes API calls to user's Reson backend with 45s cache & in-flight deduplication.
 */

import {
  applyWalletRadarOverlay,
  filterRadarItems,
  normalizeBaseUrl,
  normalizeProjectIntel,
  normalizeRadarFeed,
} from './core/parsers.js';
import { getExtensionConfig, setExtensionConfig } from './core/storage.js';

const CACHE_TTL_MS = 45_000;
const responseCache = new Map();
const inFlightRequests = new Map();

function readCache(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(key, value) {
  responseCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  if (responseCache.size > 160) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) responseCache.delete(oldestKey);
  }
}

function deduped(key, taskFn, forceRefresh = false) {
  if (!forceRefresh) {
    const cached = readCache(key);
    if (cached) return Promise.resolve(cached);
  }
  if (inFlightRequests.has(key)) {
    return inFlightRequests.get(key);
  }
  const promise = Promise.resolve()
    .then(taskFn)
    .then((result) => {
      if (result && result.ok) {
        writeCache(key, result);
      }
      return result;
    })
    .finally(() => {
      inFlightRequests.delete(key);
    });
  inFlightRequests.set(key, promise);
  return promise;
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, ok: res.ok, body };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      body: null,
      error: err?.name === 'AbortError' ? '请求超时' : String(err?.message || err || '网络不可达'),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleHealth(customBaseUrl) {
  const cfg = await getExtensionConfig();
  const base = normalizeBaseUrl(customBaseUrl || cfg.apiBaseUrl);
  const started = Date.now();
  let res = await fetchJson(`${base}/api/v1/health`);
  if (res.status === 404) {
    res = await fetchJson(`${base}/api/v1/signals/pool?limit=1`);
  }
  const latencyMs = Date.now() - started;
  if (res.ok) {
    return { ok: true, baseUrl: base, latencyMs, status: res.status };
  }
  return {
    ok: false,
    baseUrl: base,
    latencyMs,
    status: res.status,
    error: res.error || `HTTP ${res.status}`,
  };
}

async function enrichWithWalletRadar(base, handle, intel) {
  if (!intel || intel.wallet_signal_state !== 'none') return intel;
  try {
    const walletRes = await fetchJson(`${base}/api/v1/wallet-radar/project/${encodeURIComponent(handle)}`);
    if (walletRes.ok && walletRes.body) {
      return applyWalletRadarOverlay(intel, walletRes.body);
    }
  } catch {
    // Silent fallback when Track B wallet-radar endpoint is not yet deployed
  }
  return intel;
}

async function handleLookupHandle(rawHandle, forceRefresh = false) {
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return { ok: false, error: '无效的 X Handle' };

  const cfg = await getExtensionConfig();
  const base = normalizeBaseUrl(cfg.apiBaseUrl);
  const cacheKey = `lookup:${base}:${handle}`;

  return deduped(
    cacheKey,
    async () => {
      const detailRes = await fetchJson(`${base}/api/v1/projects/${encodeURIComponent(handle)}`);
      if (detailRes.ok && detailRes.body) {
        const intel = await enrichWithWalletRadar(
          base,
          handle,
          normalizeProjectIntel(detailRes.body, handle, base)
        );
        return { ok: true, intel };
      }

      if (detailRes.status === 402) {
        return {
          ok: true,
          intel: normalizeProjectIntel({ handle, paywall_locked: true }, handle, base),
        };
      }

      if (detailRes.status === 404) {
        const searchRes = await fetchJson(`${base}/api/v1/search?q=${encodeURIComponent(handle)}&limit=5`);
        const baseIntel = searchRes.ok && searchRes.body
          ? normalizeProjectIntel(searchRes.body, handle, base)
          : normalizeProjectIntel(null, handle, base);
        const intel = await enrichWithWalletRadar(base, handle, baseIntel);
        return { ok: true, intel };
      }

      return {
        ok: false,
        error: detailRes.error || `Reson 服务返回 HTTP ${detailRes.status}`,
      };
    },
    forceRefresh
  );
}

async function handleTrackHandle(rawHandle) {
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return { ok: false, error: '无效的 X Handle' };

  const cfg = await getExtensionConfig();
  const base = normalizeBaseUrl(cfg.apiBaseUrl);
  let res = await fetchJson(`${base}/api/v1/projects/${encodeURIComponent(handle)}/state`, {
    method: 'PATCH',
    body: JSON.stringify({ work_state: 'tracking', is_tracked: true }),
  });

  if (res.status === 404) {
    res = await fetchJson(`${base}/api/v1/projects/manual-track`, {
      method: 'POST',
      body: JSON.stringify({ handle }),
    });
  }

  if (res.ok) {
    responseCache.delete(`lookup:${base}:${handle}`);
    return { ok: true, handle, is_tracked: true };
  }

  const msg =
    res.status === 401
      ? '请先在 Reson 网页端登录账号'
      : res.status === 403
        ? '个人追踪需要 Pro 权限'
        : res.body?.error?.message || res.error || `追踪失败 (HTTP ${res.status})`;
  return { ok: false, status: res.status, error: msg };
}

async function handleFetchRadar(forceRefresh = false) {
  const cfg = await getExtensionConfig();
  const base = normalizeBaseUrl(cfg.apiBaseUrl);
  const cacheKey = `radar:${base}`;

  const rawResult = await deduped(
    cacheKey,
    async () => {
      let sourceKind = 'radar_events';
      let res = await fetchJson(`${base}/api/v1/radar/events?limit=30`);
      if (res.status === 404) {
        sourceKind = 'signals_pool_fallback';
        res = await fetchJson(`${base}/api/v1/signals/pool?limit=30`);
      }
      if (!res.ok) {
        return {
          ok: false,
          error: res.error || `Reson 雷达接口异常 (HTTP ${res.status})`,
        };
      }
      return {
        ok: true,
        source_kind: sourceKind,
        degraded: sourceKind === 'signals_pool_fallback',
        items: normalizeRadarFeed(res.body, sourceKind, base),
        fetched_at: Date.now(),
      };
    },
    forceRefresh
  );

  if (!rawResult.ok) return rawResult;

  return {
    ...rawResult,
    items: filterRadarItems(rawResult.items, cfg),
    config: cfg,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message?.type;
  const run = async () => {
    switch (type) {
      case 'RESON_HEALTH':
        return handleHealth(message.apiBaseUrl);
      case 'RESON_LOOKUP_HANDLE':
        return handleLookupHandle(message.handle, Boolean(message.forceRefresh));
      case 'RESON_TRACK_HANDLE':
        return handleTrackHandle(message.handle);
      case 'RESON_FETCH_RADAR':
        return handleFetchRadar(Boolean(message.forceRefresh));
      case 'RESON_GET_CONFIG':
        return { ok: true, config: await getExtensionConfig() };
      case 'RESON_SET_CONFIG': {
        const config = await setExtensionConfig(message.patch || {});
        responseCache.clear();
        return { ok: true, config };
      }
      default:
        return { ok: false, error: `Unknown message type: ${String(type)}` };
    }
  };

  run()
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
  return true;
});
