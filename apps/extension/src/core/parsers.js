/**
 * Pure ESM parsers & normalizers for Reson Chrome Companion (MV3).
 * Shared by background service worker and offline unit tests.
 */

export const RESERVED_X_PATHS = new Set([
  'home',
  'explore',
  'notifications',
  'messages',
  'i',
  'search',
  'settings',
  'compose',
  'intent',
  'login',
  'signup',
  'tos',
  'privacy',
  'about',
  'help',
  'jobs',
  'hashtag',
  'lists',
  'bookmarks',
  'communities',
  'premium',
  'verified-orgs-signup',
  'account',
  'oauth',
  'share',
  'download',
  'logout',
  'sessions',
  'directory',
]);

const VALID_X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);

const VALID_HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/;
const EVM_CA_RE = /\b(0x[a-fA-F0-9]{40})\b/;
const SOL_CA_RE = /\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/g;

const WALLET_STATE_LABELS = {
  watching_only: '👀 仅关注（观望）',
  social_plus_buy: '🔥 关注+链上真买',
  shill_and_dump: '🚨 喊单+钱包出货',
  none: '钱包联动待绑定',
};

export function normalizeBaseUrl(rawBaseUrl) {
  const s = String(rawBaseUrl || 'http://127.0.0.1:3480').trim();
  return s.replace(/\/+$/, '') || 'http://127.0.0.1:3480';
}

export function extractXHandleFromUrl(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!VALID_X_HOSTS.has(parsed.hostname.toLowerCase())) return null;

  const segments = parsed.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;

  const first = segments[0].replace(/^@+/, '');
  const lower = first.toLowerCase();
  if (!first || RESERVED_X_PATHS.has(lower)) return null;
  if (!VALID_HANDLE_RE.test(first)) return null;

  // Exclude individual tweet status pages or non-profile subpaths
  const second = (segments[1] || '').toLowerCase();
  if (second === 'status' || second === 'statuses' || second === 'lists' || second === 'followers' || second === 'following') {
    return null;
  }
  return lower;
}

export function extractTokenCaFromText(text) {
  const raw = String(text || '');
  if (!raw) return '';
  const evm = raw.match(EVM_CA_RE);
  if (evm?.[1]) return evm[1];

  let match;
  SOL_CA_RE.lastIndex = 0;
  while ((match = SOL_CA_RE.exec(raw)) !== null) {
    const candidate = match[1];
    // Skip pure hex or obvious English words without digits/mixed case
    const hasDigit = /\d/.test(candidate);
    const hasUpper = /[A-Z]/.test(candidate);
    const hasLower = /[a-z]/.test(candidate);
    if (hasDigit && (hasUpper || hasLower)) {
      return candidate;
    }
  }
  return '';
}

function resolveWalletSignalState(obj) {
  const raw =
    obj?.wallet_signal_state ??
    obj?.wallet_signal?.state ??
    obj?.wallet_radar?.state ??
    obj?.dual_track_state ??
    'none';
  const norm = String(raw || '').trim().toLowerCase();
  if (norm === 'watching_only' || norm === 'social_plus_buy' || norm === 'shill_and_dump') {
    return norm;
  }
  return 'none';
}

function unwrapProjectRecord(payload, targetHandle) {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload.data && typeof payload.data === 'object' ? payload.data : payload;

  // Handle GET /api/v1/search?q=... shape: { items: [...] }
  if (Array.isArray(root.items)) {
    const cleanTarget = String(targetHandle || '').trim().replace(/^@+/, '').toLowerCase();
    const exact = root.items.find(
      (item) => String(item?.handle || item?.project_handle || '').trim().toLowerCase() === cleanTarget
    );
    return exact || null;
  }

  if (root.handle || root.project_handle || root.display_name || root.name || root.paywall_locked) {
    return root;
  }
  return null;
}

function buildRenameRiskInfo(rec) {
  const reasons = [];
  const renameHistory = Array.isArray(rec?.risk_evidence?.rename_history)
    ? rec.risk_evidence.rename_history
    : Array.isArray(rec?.rename_history)
      ? rec.rename_history
      : [];
  const aliases = Array.isArray(rec?.aliases) ? rec.aliases : [];

  if (renameHistory.length > 0) {
    reasons.push(`历史改名 ${renameHistory.length} 次`);
  } else if (aliases.length > 0) {
    reasons.push(`曾用名 ${aliases.length} 个`);
  }

  const boughtScore = Number(rec?.bought_account_score ?? 0);
  if (Number.isFinite(boughtScore) && boughtScore >= 60) {
    reasons.push(`疑似买号/换皮风险 (${Math.round(boughtScore)})`);
  }

  const secAlert = rec?.security_alert;
  if (secAlert && typeof secAlert === 'object' && Object.keys(secAlert).length > 0) {
    const alertText = secAlert.summary || secAlert.title || secAlert.reason || '存在安全告警';
    reasons.push(String(alertText));
  } else if (typeof secAlert === 'string' && secAlert.trim()) {
    reasons.push(secAlert.trim());
  }

  const veto = rec?.veto_badges && typeof rec.veto_badges === 'object' ? rec.veto_badges : {};
  if (veto.rename_risk || veto.bought_account || veto.impersonation || rec?.rename_risk === true) {
    if (reasons.length === 0) {
      reasons.push(String(rec?.rename_summary || '检测到改名/换皮排雷标记'));
    }
  }

  const renameRisk = reasons.length > 0 || Boolean(rec?.rename_risk);
  return {
    rename_risk: renameRisk,
    rename_summary: reasons.join(' · '),
  };
}

export function normalizeProjectIntel(payload, handle, baseUrl = 'http://127.0.0.1:3480') {
  const cleanHandle = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  const cleanBase = normalizeBaseUrl(baseUrl);
  const detailUrl = `${cleanBase}/?tab=discover&project=${encodeURIComponent(cleanHandle)}`;

  const rec = unwrapProjectRecord(payload, cleanHandle);
  if (!rec) {
    return {
      found: false,
      paywall_locked: false,
      handle: cleanHandle,
      name: cleanHandle ? `@${cleanHandle}` : '',
      grade: '',
      pool_tier: '',
      chain: '',
      one_liner: '',
      smart_count: 0,
      top_tier_count: 0,
      rename_risk: false,
      rename_summary: '',
      wallet_signal_state: 'none',
      wallet_signal_label: WALLET_STATE_LABELS.none,
      is_tracked: false,
      detail_url: detailUrl,
    };
  }

  const resolvedHandle = String(rec.handle || rec.project_handle || cleanHandle).trim().replace(/^@+/, '').toLowerCase();
  const endorsements = rec.endorsements && typeof rec.endorsements === 'object' ? rec.endorsements : {};
  const smartCount = Number(
    endorsements.total ?? rec.smart_count ?? rec.smart_money_count ?? rec.endorser_count ?? 0
  ) || 0;
  const topTierCount = Number(
    endorsements.top_tier_count ?? endorsements.institutional_count ?? rec.top_tier_count ?? 0
  ) || 0;

  const { rename_risk, rename_summary } = buildRenameRiskInfo(rec);
  const walletState = resolveWalletSignalState(rec);
  const workState = String(rec?.user_state?.work_state || '').trim().toLowerCase();
  const isTracked =
    rec.is_tracked === true ||
    ['tracking', 'participated', 'claimable', 'claimed'].includes(workState);

  return {
    found: true,
    paywall_locked: Boolean(rec.paywall_locked),
    handle: resolvedHandle,
    name: String(rec.display_name || rec.name || resolvedHandle || cleanHandle),
    grade: String(rec.grade || '').toUpperCase(),
    pool_tier: String(rec.pool_tier || ''),
    chain: String(rec.chain_label || rec.chain || ''),
    one_liner: String(rec.one_liner || rec.one_liner_zh || ''),
    smart_count: smartCount,
    top_tier_count: topTierCount,
    rename_risk,
    rename_summary,
    wallet_signal_state: walletState,
    wallet_signal_label: WALLET_STATE_LABELS[walletState],
    is_tracked: isTracked,
    detail_url: `${cleanBase}/?tab=discover&project=${encodeURIComponent(resolvedHandle)}`,
  };
}

export function applyWalletRadarOverlay(intel, walletPayload) {
  if (!intel || !walletPayload || typeof walletPayload !== 'object') return intel;
  const root = walletPayload.data && typeof walletPayload.data === 'object' ? walletPayload.data : walletPayload;
  const state = resolveWalletSignalState(root);
  if (state === 'none') return intel;
  return {
    ...intel,
    wallet_signal_state: state,
    wallet_signal_label: WALLET_STATE_LABELS[state],
  };
}

function mapSeverity(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'danger' || s === 'critical' || s === 'security_alert' || s === 'alert') return 'danger';
  if (s === 'high' || s === 'confirmed_actionable' || s === 's' || s === 'urgent') return 'high';
  if (s === 'medium' || s === 'warn' || s === 'uncertain_teaser') return 'medium';
  return 'info';
}

function buildTaxChipHint(item) {
  if (typeof item?.tax_chip_hint === 'string' && item.tax_chip_hint.trim()) {
    return item.tax_chip_hint.trim();
  }
  const parts = [];
  if (item?.buy_tax !== undefined || item?.sell_tax !== undefined) {
    parts.push(`税 ${item.buy_tax ?? 0}%/${item.sell_tax ?? 0}%`);
  }
  if (item?.top10_pct !== undefined && item?.top10_pct !== null) {
    parts.push(`Top10 ${item.top10_pct}%`);
  }
  if (item?.tax_info) parts.push(String(item.tax_info));
  if (item?.chip_hint) parts.push(String(item.chip_hint));
  return parts.join(' · ');
}

export function normalizeRadarFeed(payload, sourceKind = 'radar_events', baseUrl = 'http://127.0.0.1:3480') {
  const cleanBase = normalizeBaseUrl(baseUrl);
  let rawList = [];
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (payload && typeof payload === 'object') {
    const root = payload.data && typeof payload.data === 'object' ? payload.data : payload;
    if (Array.isArray(root)) rawList = root;
    else if (Array.isArray(root.items)) rawList = root.items;
    else if (Array.isArray(root.events)) rawList = root.events;
  }

  return rawList.map((item, idx) => {
    const handle = String(item?.matched_project_handle || item?.project_handle || item?.handle || '')
      .trim()
      .replace(/^@+/, '')
      .toLowerCase();
    const title = String(item?.title || item?.title_zh || item?.project_name || item?.symbol || 'Reson 共振信号').trim();
    const summary = String(item?.summary || item?.summary_zh || item?.push_reason || '').trim();
    const rawText = String(item?.raw_text || '');
    const explicitCa = String(item?.token_ca || item?.contract_address || item?.ca || '').trim();
    const tokenCa = explicitCa || extractTokenCaFromText(`${title} ${summary} ${rawText}`);
    const symbol = String(item?.symbol || item?.token_symbol || '').trim().toUpperCase();
    const chain = String(item?.chain || item?.chain_slug || item?.project_chain || '').trim();
    const sourceLabel = String(
      item?.source_label ||
        item?.source_name ||
        item?.certainty_label_zh ||
        item?.source_type ||
        (sourceKind === 'signals_pool_fallback' ? 'Reson 信号池' : 'Reson 雷达')
    ).trim();
    const smartCount =
      Number(
        item?.smart_resonance_count ??
          item?.smart_count ??
          item?.smart_money_count ??
          item?.endorsements?.total ??
          0
      ) || 0;
    const renameRisk = Boolean(item?.rename_risk || item?.has_rename_risk || item?.certainty === 'security_alert');
    const detailFallback = handle
      ? `${cleanBase}/?tab=discover&project=${encodeURIComponent(handle)}`
      : `${cleanBase}/?tab=discover`;

    return {
      id: String(item?.id ?? `${sourceKind}_${idx}`),
      title,
      summary,
      symbol,
      chain,
      source_label: sourceLabel,
      token_ca: tokenCa,
      smart_count: smartCount,
      rename_risk: renameRisk,
      tax_chip_hint: buildTaxChipHint(item),
      severity: mapSeverity(item?.severity || item?.level || item?.certainty),
      occurred_at: String(item?.occurred_at || item?.created_at || ''),
      project_handle: handle,
      url: String(item?.url || item?.action_url || item?.source_url || detailFallback),
      paywall_locked: Boolean(item?.paywall_locked),
      source_kind: sourceKind,
    };
  });
}

export function filterRadarItems(items, prefs = {}) {
  const list = Array.isArray(items) ? items : [];
  const highlights = (Array.isArray(prefs.highlightKeywords) ? prefs.highlightKeywords : [])
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
  const mutes = (Array.isArray(prefs.muteKeywords) ? prefs.muteKeywords : [])
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);

  const out = [];
  for (const item of list) {
    const haystack = [
      item.title,
      item.summary,
      item.symbol,
      item.chain,
      item.source_label,
      item.project_handle,
      item.token_ca,
      item.tax_chip_hint,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (mutes.some((kw) => haystack.includes(kw))) {
      continue;
    }

    const matchedKeywords = highlights.filter((kw) => haystack.includes(kw));
    out.push({
      ...item,
      highlighted: matchedKeywords.length > 0,
      matched_keywords: matchedKeywords,
    });
  }
  return out;
}
