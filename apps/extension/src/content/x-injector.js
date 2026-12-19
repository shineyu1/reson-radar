(() => {
  'use strict';

  const HOST_ID = 'reson-x-companion-host';
  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings',
    'compose', 'intent', 'login', 'signup', 'tos', 'privacy', 'about', 'help',
    'jobs', 'hashtag', 'lists', 'bookmarks', 'communities', 'premium',
    'verified-orgs-signup', 'account', 'oauth', 'share', 'download', 'logout',
  ]);
  const HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/;

  let lastHandle = '';
  let currentReqId = 0;
  let hostEl = null;
  let shadowRoot = null;
  let isEnabled = true;

  function extractHandle(urlStr) {
    try {
      const u = new URL(urlStr);
      const segs = u.pathname.split('/').map((s) => s.trim()).filter(Boolean);
      if (!segs.length) return null;
      const first = segs[0].replace(/^@+/, '');
      const lower = first.toLowerCase();
      if (!first || RESERVED.has(lower) || !HANDLE_RE.test(first)) return null;
      const second = (segs[1] || '').toLowerCase();
      if (['status', 'statuses', 'lists', 'followers', 'following'].includes(second)) return null;
      return lower;
    } catch {
      return null;
    }
  }

  function detectLightTheme() {
    try {
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
      if (!m) return false;
      const lum = (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000;
      return lum > 165;
    } catch {
      return false;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createResonMark(size) {
    const wrap = el('span', 'rm-mark');
    wrap.style.width = `${size}px`;
    wrap.style.height = `${size}px`;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 64 64');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');

    const g = document.createElementNS(ns, 'g');
    g.setAttribute('stroke', '#8B74FF');
    g.setAttribute('stroke-width', '3.8');
    g.setAttribute('stroke-linecap', 'round');

    const paths = [
      ['M10 32A22 22 0 0 1 32 10', '1'],
      ['M16.5 32A15.5 15.5 0 0 1 32 16.5', '0.82'],
      ['M23 32A9 9 0 0 1 32 23', '0.66'],
      ['M54 32A22 22 0 0 1 32 54', '1'],
      ['M47.5 32A15.5 15.5 0 0 1 32 47.5', '0.82'],
      ['M41 32A9 9 0 0 1 32 41', '0.66'],
    ];
    for (const [d, op] of paths) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      if (op !== '1') p.setAttribute('stroke-opacity', op);
      g.appendChild(p);
    }
    const core = document.createElementNS(ns, 'circle');
    core.setAttribute('cx', '32');
    core.setAttribute('cy', '32');
    core.setAttribute('r', '5');
    core.setAttribute('fill', '#34D399');

    svg.appendChild(g);
    svg.appendChild(core);
    wrap.appendChild(svg);
    return wrap;
  }

  function createBadge(text, tone, withDot) {
    const b = el('span', `rm-badge rm-tone-${tone}`);
    if (withDot) b.appendChild(el('span', `rm-dot rm-dot-${tone}`));
    b.appendChild(el('span', '', text));
    return b;
  }

  function buildStyles() {
    return `
      :host {
        --bg: #0B0C10; --surface: #12131A; --surface-sub: #191B25;
        --border: rgba(255,255,255,0.085); --border-soft: rgba(255,255,255,0.055);
        --ink: #F5F6FA; --ink-2: #D2D7E4; --muted: #8E96AA;
        --brand: #8B74FF; --brand-soft: rgba(139,116,255,0.13); --brand-border: rgba(139,116,255,0.30);
        --accent-btn-bg: #7C5CFC; --accent-btn-fg: #FFFFFF;
        --green: #34D399; --green-soft: rgba(52,211,153,0.12); --green-border: rgba(52,211,153,0.25);
        --amber: #F59E0B; --amber-ink: #FBBF24; --amber-soft: rgba(245,158,11,0.11); --amber-border: rgba(245,158,11,0.24);
        --rose: #FB7185; --rose-soft: rgba(251,113,133,0.12); --rose-border: rgba(251,113,133,0.25);
        --shadow: 0 2px 10px rgba(0,0,0,0.34);
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
        display: block;
      }
      :host([data-theme="light"]) {
        --bg: #F7F8FA; --surface: #FFFFFF; --surface-sub: #F2F4F8;
        --border: #E6E8F0; --border-soft: #EFF1F6;
        --ink: #0F1117; --ink-2: #2A303E; --muted: #646D80;
        --brand: #6E56CF; --brand-soft: rgba(110,86,207,0.095); --brand-border: rgba(110,86,207,0.26);
        --accent-btn-bg: #6E56CF; --accent-btn-fg: #FFFFFF;
        --green: #059669; --green-soft: rgba(16,185,129,0.10); --green-border: rgba(16,185,129,0.24);
        --amber: #D97706; --amber-ink: #B45309; --amber-soft: rgba(245,158,11,0.10); --amber-border: rgba(245,158,11,0.24);
        --rose: #E11D48; --rose-soft: rgba(225,29,72,0.09); --rose-border: rgba(225,29,72,0.22);
        --shadow: 0 2px 10px rgba(15,23,42,0.07);
      }
      .rm-card {
        background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
        box-shadow: var(--shadow); color: var(--ink); padding: 10px 12px;
        display: flex; flex-direction: column; gap: 8px; max-width: 560px; box-sizing: border-box;
      }
      .rm-card.rm-floating {
        position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;
        width: 348px; max-width: calc(100vw - 24px);
      }
      .rm-card.rm-risk { border-color: var(--rose-border); }
      .rm-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .rm-brand-group { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
      .rm-mark {
        display: inline-flex; align-items: center; justify-content: center; border-radius: 6px;
        background: #11101C; border: 1px solid rgba(139,116,255,0.35); flex-shrink: 0; overflow: hidden;
      }
      .rm-title { font-size: 12px; font-weight: 600; color: var(--ink); letter-spacing: -0.01em; }
      .rm-sub { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
      .rm-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .rm-badge {
        display: inline-flex; align-items: center; gap: 5px; border-radius: 6px; border: 1px solid transparent;
        padding: 2px 8px; font-size: 11px; font-weight: 500; line-height: 1.3; white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .rm-dot { width: 6px; height: 6px; border-radius: 9999px; flex-shrink: 0; }
      .rm-tone-neutral { background: var(--surface-sub); color: var(--ink-2); border-color: var(--border-soft); }
      .rm-dot-neutral { background: var(--muted); }
      .rm-tone-brand { background: var(--brand-soft); color: var(--brand); border-color: var(--brand-border); }
      .rm-dot-brand { background: var(--brand); }
      .rm-tone-success { background: var(--green-soft); color: var(--green); border-color: var(--green-border); }
      .rm-dot-success { background: var(--green); }
      .rm-tone-warning { background: var(--amber-soft); color: var(--amber-ink); border-color: var(--amber-border); }
      .rm-dot-warning { background: var(--amber); }
      .rm-tone-danger { background: var(--rose-soft); color: var(--rose); border-color: var(--rose-border); }
      .rm-dot-danger { background: var(--rose); }
      .rm-alert {
        background: var(--rose-soft); border: 1px solid var(--rose-border); color: var(--rose);
        border-radius: 8px; padding: 6px 8px; font-size: 11px; line-height: 1.45;
      }
      .rm-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .rm-btn {
        height: 26px; padding: 0 10px; border-radius: 6px; font-size: 11px; font-weight: 600;
        border: 1px solid var(--border); background: var(--surface-sub); color: var(--ink-2);
        cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 4px;
        transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
      }
      .rm-btn:hover { border-color: var(--brand-border); color: var(--ink); }
      .rm-btn-primary {
        background: var(--accent-btn-bg); border-color: var(--brand-border); color: var(--accent-btn-fg);
      }
      .rm-btn-primary:hover { opacity: 0.92; color: #FFFFFF; }
      .rm-btn-tracked {
        background: var(--green-soft); border-color: var(--green-border); color: var(--green);
      }
      .rm-btn:disabled { opacity: 0.55; cursor: default; }
      .rm-status-msg { font-size: 11px; color: var(--muted); }
    `;
  }

  function removeHost() {
    if (hostEl && hostEl.parentNode) {
      hostEl.parentNode.removeChild(hostEl);
    }
    hostEl = null;
    shadowRoot = null;
  }

  function ensureHost() {
    const existing = document.getElementById(HOST_ID);
    if (existing && existing.shadowRoot) {
      hostEl = existing;
      shadowRoot = existing.shadowRoot;
    } else {
      if (existing) existing.remove();
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      shadowRoot = hostEl.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = buildStyles();
      shadowRoot.appendChild(style);
      shadowRoot.appendChild(el('div', 'rm-mount'));
    }

    hostEl.setAttribute('data-theme', detectLightTheme() ? 'light' : 'dark');

    const userNameBox = document.querySelector('[data-testid="UserName"]');
    if (userNameBox && userNameBox.parentNode) {
      if (hostEl.parentNode !== userNameBox.parentNode) {
        hostEl.style.margin = '8px 0 4px 0';
        userNameBox.parentNode.insertBefore(hostEl, userNameBox.nextSibling);
      }
      return false; // inline
    }
    if (hostEl.parentNode !== document.body && document.body) {
      hostEl.style.margin = '0';
      document.body.appendChild(hostEl);
    }
    return true; // floating fallback
  }

  function walletTone(state) {
    if (state === 'social_plus_buy') return 'success';
    if (state === 'shill_and_dump') return 'danger';
    if (state === 'watching_only') return 'warning';
    return 'neutral';
  }

  function renderCard(state) {
    const floating = ensureHost();
    const mount = shadowRoot.querySelector('.rm-mount');
    if (!mount) return;
    mount.replaceChildren();

    const card = el('div', `rm-card${floating ? ' rm-floating' : ''}${state.intel?.rename_risk ? ' rm-risk' : ''}`);
    const top = el('div', 'rm-row');
    const brand = el('div', 'rm-brand-group');
    brand.appendChild(createResonMark(20));
    brand.appendChild(el('span', 'rm-title', 'Reson 情报'));
    brand.appendChild(el('span', 'rm-sub', `@${state.handle}`));
    top.appendChild(brand);

    if (state.loading) {
      top.appendChild(createBadge('查询中…', 'neutral', true));
      card.appendChild(top);
      mount.appendChild(card);
      return;
    }

    if (state.error) {
      top.appendChild(createBadge('未连接 Reson', 'warning', true));
      card.appendChild(top);
      card.appendChild(el('div', 'rm-status-msg', state.error));
      mount.appendChild(card);
      return;
    }

    const intel = state.intel;
    if (intel.grade) {
      const gradeTone = intel.grade === 'S' ? 'success' : intel.grade === 'A' ? 'brand' : 'neutral';
      top.appendChild(createBadge(`${intel.grade} 级`, gradeTone, false));
    }
    card.appendChild(top);

    const pills = el('div', 'rm-pills');
    if (!intel.found) {
      pills.appendChild(createBadge('Reson 暂未收录', 'neutral', true));
    } else if (intel.paywall_locked) {
      pills.appendChild(createBadge('48h Pro 优先窗口', 'warning', true));
    } else {
      pills.appendChild(createBadge(`聪明钱共振 ${intel.smart_count}`, intel.smart_count >= 2 ? 'brand' : 'neutral', true));
      if (intel.chain) pills.appendChild(createBadge(intel.chain, 'neutral', false));
      if (intel.rename_risk) {
        pills.appendChild(createBadge('改名/排雷告警', 'danger', true));
      }
      pills.appendChild(createBadge(intel.wallet_signal_label, walletTone(intel.wallet_signal_state), false));
    }
    card.appendChild(pills);

    if (intel.rename_risk && intel.rename_summary) {
      card.appendChild(el('div', 'rm-alert', `风险提示：${intel.rename_summary}`));
    }

    const actions = el('div', 'rm-actions');
    const trackBtn = el(
      'button',
      `rm-btn ${intel.is_tracked ? 'rm-btn-tracked' : 'rm-btn-primary'}`,
      intel.is_tracked ? '已追踪' : '一键追踪'
    );
    trackBtn.type = 'button';
    trackBtn.disabled = Boolean(intel.is_tracked);
    trackBtn.addEventListener('click', () => {
      trackBtn.disabled = true;
      trackBtn.textContent = '追踪中…';
      chrome.runtime.sendMessage({ type: 'RESON_TRACK_HANDLE', handle: intel.handle }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) {
          trackBtn.disabled = false;
          trackBtn.textContent = '一键追踪';
          const errText = res?.error || chrome.runtime.lastError?.message || '追踪失败';
          card.appendChild(el('div', 'rm-status-msg', errText));
          return;
        }
        intel.is_tracked = true;
        trackBtn.className = 'rm-btn rm-btn-tracked';
        trackBtn.textContent = '已追踪';
      });
    });

    const detailLink = el('a', 'rm-btn', '打开 Reson 详情');
    detailLink.href = intel.detail_url;
    detailLink.target = '_blank';
    detailLink.rel = 'noopener noreferrer';

    actions.appendChild(trackBtn);
    actions.appendChild(detailLink);
    card.appendChild(actions);
    mount.appendChild(card);
  }

  function refreshForCurrentUrl() {
    if (!isEnabled) {
      removeHost();
      return;
    }
    const handle = extractHandle(window.location.href);
    if (!handle) {
      lastHandle = '';
      removeHost();
      return;
    }
    if (handle === lastHandle && document.getElementById(HOST_ID)) {
      return;
    }
    lastHandle = handle;
    const reqId = ++currentReqId;
    renderCard({ handle, loading: true });

    chrome.runtime.sendMessage({ type: 'RESON_LOOKUP_HANDLE', handle }, (res) => {
      if (reqId !== currentReqId) return;
      if (chrome.runtime.lastError) {
        renderCard({ handle, error: '插件后台通信中断，请刷新页面重试' });
        return;
      }
      if (!res?.ok) {
        renderCard({ handle, error: res?.error || '无法连接 Reson 本地服务' });
        return;
      }
      renderCard({ handle, intel: res.intel });
    });
  }

  function boot() {
    chrome.runtime.sendMessage({ type: 'RESON_GET_CONFIG' }, (res) => {
      isEnabled = res?.config ? Boolean(res.config.enableXBadge) : true;
      refreshForCurrentUrl();
    });

    const wrapHistory = (method) => {
      const orig = history[method];
      history[method] = function (...args) {
        const ret = orig.apply(this, args);
        setTimeout(refreshForCurrentUrl, 120);
        return ret;
      };
    };
    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', () => setTimeout(refreshForCurrentUrl, 120));
    setInterval(refreshForCurrentUrl, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
