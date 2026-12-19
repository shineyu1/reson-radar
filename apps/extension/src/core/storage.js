/**
 * Configuration storage wrapper for Reson Chrome Companion (MV3).
 */

export const STORAGE_KEY = 'reson_companion_config_v1';

export const DEFAULT_CONFIG = Object.freeze({
  apiBaseUrl: 'http://127.0.0.1:3480',
  enableXBadge: true,
  enableGmgn: true,
  gmgnMode: 'floating',
  highlightKeywords: [],
  muteKeywords: [],
});

export function normalizeApiBaseUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return DEFAULT_CONFIG.apiBaseUrl;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return DEFAULT_CONFIG.apiBaseUrl;
    }
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return DEFAULT_CONFIG.apiBaseUrl;
  }
}

export function parseKeywordList(input) {
  if (Array.isArray(input)) {
    return Array.from(
      new Set(input.map((s) => String(s || '').trim()).filter(Boolean))
    ).slice(0, 40);
  }
  if (typeof input === 'string') {
    return Array.from(
      new Set(
        input
          .split(/[\n,，;；]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    ).slice(0, 40);
  }
  return [];
}

export function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = src.gmgnMode === 'inline' ? 'inline' : 'floating';
  return {
    apiBaseUrl: normalizeApiBaseUrl(src.apiBaseUrl ?? DEFAULT_CONFIG.apiBaseUrl),
    enableXBadge: src.enableXBadge !== undefined ? Boolean(src.enableXBadge) : DEFAULT_CONFIG.enableXBadge,
    enableGmgn: src.enableGmgn !== undefined ? Boolean(src.enableGmgn) : DEFAULT_CONFIG.enableGmgn,
    gmgnMode: mode,
    highlightKeywords: parseKeywordList(src.highlightKeywords ?? DEFAULT_CONFIG.highlightKeywords),
    muteKeywords: parseKeywordList(src.muteKeywords ?? DEFAULT_CONFIG.muteKeywords),
  };
}

function resolveStorageArea(storageArea) {
  if (storageArea) return storageArea;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return chrome.storage.local;
  }
  return null;
}

export async function getExtensionConfig(storageArea) {
  const area = resolveStorageArea(storageArea);
  if (!area) return normalizeConfig(DEFAULT_CONFIG);
  const result = await area.get(STORAGE_KEY);
  return normalizeConfig(result?.[STORAGE_KEY]);
}

export async function setExtensionConfig(patch, storageArea) {
  const area = resolveStorageArea(storageArea);
  const current = await getExtensionConfig(area);
  const next = normalizeConfig({ ...current, ...(patch || {}) });
  if (area) {
    await area.set({ [STORAGE_KEY]: next });
  }
  return next;
}
