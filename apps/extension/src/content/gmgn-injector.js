(() => {
  'use strict';

  const HOST_ID = 'reson-gmgn-companion-host';
  let hostEl = null;
  let shadowRoot = null;
  let config = { enableGmgn: true, gmgnMode: 'floating', apiBaseUrl: 'http://127.0.0.1:3480' };
  let radarState = { loading: true, items: [], degraded: false, error: '' };
  let collapsed = false;
  let inlineFallback = false;
  let dragPos = { right: 20, bottom: 20 };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createResonMark(size) {
    const wrap = el('span', 'rg-mark');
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

  function shortCa(ca) {
    if (!ca) return '';
    if (ca.length <= 14) return ca;
    return `${ca.slice(0, 6)}…${ca.slice(-4)}`;
  }

  function formatAgo(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
    return `${Math.floor(sec / 86400)}d`;
  }

  function buildStyles() {
    return globalThis.__RESON_GMGN_CSS__ || '';
  }

  function findGmgnInlineContainer() {
    const selectors = [
      '[data-testid*="twitter"]',
      '[data-testid*="monitor"]',
      '[class*="twitter-feed"]',
      '[class*="MonitorFeed"]',
      'aside',
    ];
    for (const sel of selectors) {
      const node = document.querySelector(sel);
      if (node && node.getBoundingClientRect().width >= 260) {
        return node;
      }
    }
    return null;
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
      shadowRoot.appendChild(el('div', 'rg-mount'));
    }

    inlineFallback = false;
    if (config.gmgnMode === 'inline' && !collapsed) {
      const container = findGmgnInlineContainer();
      if (container) {
        if (hostEl.parentNode !== container) {
          container.insertBefore(hostEl, container.firstChild);
        }
        return 'inline';
      }
      inlineFallback = true;
    }
    if (hostEl.parentNode !== document.body && document.body) {
      document.body.appendChild(hostEl);
    }
    return 'floating';
  }

  function attachDrag(header, shell) {
    header.addEventListener('mousedown', (ev) => {
      if (ev.target && ev.target.closest('button')) return;
      const startX = ev.clientX;
      const startY = ev.clientY;
      const initRight = dragPos.right;
      const initBottom = dragPos.bottom;

      const onMove = (m) => {
        const dx = startX - m.clientX;
        const dy = startY - m.clientY;
        dragPos.right = Math.max(8, Math.min(window.innerWidth - 120, initRight + dx));
        dragPos.bottom = Math.max(8, Math.min(window.innerHeight - 80, initBottom + dy));
        shell.style.right = `${dragPos.right}px`;
        shell.style.bottom = `${dragPos.bottom}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  function copyCa(ca, btn) {
    const prev = btn.textContent;
    const onDone = () => {
      btn.classList.add('rg-copied');
      btn.textContent = '已复制 CA';
      setTimeout(() => {
        btn.classList.remove('rg-copied');
        btn.textContent = prev;
      }, 1400);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(ca).then(onDone).catch(onDone);
    } else {
      onDone();
    }
  }

  function render() {
    if (!config.enableGmgn) {
      if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
      return;
    }
    const mode = ensureHost();
    const mount = shadowRoot.querySelector('.rg-mount');
    if (!mount) return;
    mount.replaceChildren();

    if (collapsed) {
      const pill = el('button', 'rg-pill');
      pill.type = 'button';
      pill.style.right = `${dragPos.right}px`;
      pill.style.bottom = `${dragPos.bottom}px`;
      pill.appendChild(createResonMark(18));
      pill.appendChild(el('span', '', `Reson 雷达 (${radarState.items.length})`));
      pill.addEventListener('click', () => {
        collapsed = false;
        render();
      });
      mount.appendChild(pill);
      return;
    }

    const shell = el('section', `rg-shell ${mode === 'inline' ? 'rg-inline' : 'rg-floating'}`);
    if (mode === 'floating') {
      shell.style.right = `${dragPos.right}px`;
      shell.style.bottom = `${dragPos.bottom}px`;
    }

    const header = el('div', 'rg-header');
    const brand = el('div', 'rg-brand');
    brand.appendChild(createResonMark(20));
    brand.appendChild(el('span', 'rg-title', 'Reson 共振雷达'));
    header.appendChild(brand);

    const ctrls = el('div', 'rg-controls');
    const modeBtn = el('button', 'rg-icon-btn', config.gmgnMode === 'inline' ? '切悬浮' : '切混排');
    modeBtn.type = 'button';
    modeBtn.addEventListener('click', () => {
      const nextMode = config.gmgnMode === 'inline' ? 'floating' : 'inline';
      config = { ...config, gmgnMode: nextMode };
      chrome.runtime.sendMessage({ type: 'RESON_SET_CONFIG', patch: { gmgnMode: nextMode } });
      render();
    });

    const refreshBtn = el('button', 'rg-icon-btn', '刷新');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => fetchRadar(true));

    const minBtn = el('button', 'rg-icon-btn', '收起');
    minBtn.type = 'button';
    minBtn.addEventListener('click', () => {
      collapsed = true;
      render();
    });

    ctrls.appendChild(modeBtn);
    ctrls.appendChild(refreshBtn);
    ctrls.appendChild(minBtn);
    header.appendChild(ctrls);
    shell.appendChild(header);
    if (mode === 'floating') attachDrag(header, shell);

    const subbar = el('div', 'rg-subbar');
    const statusText = radarState.degraded
      ? '数据源：Reson 信号池（自动降级）'
      : '数据源：Reson 发射台与共振雷达';
    subbar.appendChild(el('span', '', inlineFallback ? `${statusText} · 混排未探测到面板已悬浮` : statusText));
    subbar.appendChild(el('span', '', `${radarState.items.length} 条`));
    shell.appendChild(subbar);

    const list = el('div', 'rg-list');
    if (radarState.loading && radarState.items.length === 0) {
      list.appendChild(el('div', 'rg-empty', '正在连接 Reson 雷达…'));
    } else if (radarState.error) {
      list.appendChild(el('div', 'rg-empty', radarState.error));
    } else if (radarState.items.length === 0) {
      list.appendChild(el('div', 'rg-empty', '暂无匹配的 Reson 共振信号'));
    } else {
      for (const item of radarState.items.slice(0, 20)) {
        const card = el(
          'article',
          `rg-card${item.highlighted ? ' rg-hi' : ''}${item.rename_risk || item.severity === 'danger' ? ' rg-danger' : ''}`
        );
        const head = el('div', 'rg-card-head');
        const left = el('div', 'rg-head-left');
        left.appendChild(el('span', `rg-dot rg-dot-${item.severity || 'info'}`));
        left.appendChild(el('span', 'rg-card-title', item.symbol ? `${item.symbol} · ${item.title}` : item.title));
        head.appendChild(left);
        head.appendChild(el('span', 'rg-time', formatAgo(item.occurred_at)));
        card.appendChild(head);

        const body = el('div', 'rg-card-body');
        if (item.summary) body.appendChild(el('p', 'rg-summary', item.summary));

        const badges = el('div', 'rg-badges');
        if (item.chain) badges.appendChild(el('span', 'rg-badge', item.chain));
        if (item.source_label) badges.appendChild(el('span', 'rg-badge rg-badge-brand', item.source_label));
        if (item.smart_count > 0) badges.appendChild(el('span', 'rg-badge rg-badge-green', `聪明钱 ${item.smart_count}`));
        if (item.rename_risk) badges.appendChild(el('span', 'rg-badge rg-badge-rose', '改名/安全告警'));
        if (item.tax_chip_hint) badges.appendChild(el('span', 'rg-badge rg-badge-amber', item.tax_chip_hint));
        if (item.highlighted) badges.appendChild(el('span', 'rg-badge rg-badge-brand', '关键词命中'));
        body.appendChild(badges);

        const footer = el('div', 'rg-footer');
        if (item.token_ca) {
          const copyBtn = el('button', 'rg-copy-btn', `复制 CA · ${shortCa(item.token_ca)}`);
          copyBtn.type = 'button';
          copyBtn.addEventListener('click', () => copyCa(item.token_ca, copyBtn));
          footer.appendChild(copyBtn);
        } else {
          footer.appendChild(el('span', 'rg-time', item.project_handle ? `@${item.project_handle}` : 'Reson 情报'));
        }
        const link = el('a', 'rg-link', '打开 Reson 详情 ↗');
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        footer.appendChild(link);
        body.appendChild(footer);

        card.appendChild(body);
        list.appendChild(card);
      }
    }

    shell.appendChild(list);
    mount.appendChild(shell);
  }

  function fetchRadar(forceRefresh = false) {
    radarState = { ...radarState, loading: true, error: '' };
    render();
    chrome.runtime.sendMessage({ type: 'RESON_FETCH_RADAR', forceRefresh }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        radarState = {
          loading: false,
          items: [],
          degraded: false,
          error: res?.error || chrome.runtime.lastError?.message || '无法连接 Reson 本地服务',
        };
        render();
        return;
      }
      if (res.config) config = res.config;
      radarState = {
        loading: false,
        items: Array.isArray(res.items) ? res.items : [],
        degraded: Boolean(res.degraded),
        error: '',
      };
      render();
    });
  }

  function boot() {
    chrome.runtime.sendMessage({ type: 'RESON_GET_CONFIG' }, (res) => {
      if (res?.config) config = res.config;
      if (!config.enableGmgn) return;
      fetchRadar(false);
      setInterval(() => {
        if (!document.hidden && config.enableGmgn) fetchRadar(false);
      }, 45_000);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
