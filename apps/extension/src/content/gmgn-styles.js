(() => {
  'use strict';
  globalThis.__RESON_GMGN_CSS__ = `
    :host {
      --bg: #0B0C10; --surface: #12131A; --surface-sub: #191B25; --surface-elev: #1F2230;
      --border: rgba(255,255,255,0.085); --border-soft: rgba(255,255,255,0.055);
      --ink: #F5F6FA; --ink-2: #D2D7E4; --muted: #8E96AA; --muted-2: #5D6579;
      --brand: #8B74FF; --brand-soft: rgba(139,116,255,0.13); --brand-border: rgba(139,116,255,0.30);
      --accent-btn-bg: #7C5CFC; --accent-btn-fg: #FFFFFF;
      --green: #34D399; --green-soft: rgba(52,211,153,0.12); --green-border: rgba(52,211,153,0.25);
      --amber: #F59E0B; --amber-ink: #FBBF24; --amber-soft: rgba(245,158,11,0.11); --amber-border: rgba(245,158,11,0.24);
      --rose: #FB7185; --rose-soft: rgba(251,113,133,0.12); --rose-border: rgba(251,113,133,0.25);
      --shadow-lg: 0 20px 48px rgba(0,0,0,0.64), 0 0 0 1px rgba(255,255,255,0.06);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
      color: var(--ink);
      display: block;
    }
    .rg-shell {
      background: var(--bg); border: 1px solid var(--border); border-radius: 14px;
      box-shadow: var(--shadow-lg); overflow: hidden; display: flex; flex-direction: column;
    }
    .rg-shell.rg-floating {
      position: fixed; z-index: 2147483000; width: 376px; max-width: calc(100vw - 24px); max-height: 76vh;
    }
    .rg-shell.rg-inline {
      width: 100%; margin: 8px 0 12px 0; max-height: 440px; box-shadow: 0 2px 8px rgba(0,0,0,0.34);
    }
    .rg-pill {
      position: fixed; z-index: 2147483000; background: var(--surface); border: 1px solid var(--brand-border);
      border-radius: 9999px; padding: 7px 12px; display: inline-flex; align-items: center; gap: 8px;
      box-shadow: var(--shadow-lg); cursor: pointer; color: var(--ink); font-size: 12px; font-weight: 600;
    }
    .rg-header {
      background: var(--surface); border-bottom: 1px solid var(--border-soft);
      padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px;
      user-select: none;
    }
    .rg-floating .rg-header { cursor: grab; }
    .rg-brand { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
    .rg-mark {
      display: inline-flex; align-items: center; justify-content: center; border-radius: 6px;
      background: #11101C; border: 1px solid rgba(139,116,255,0.35); flex-shrink: 0;
    }
    .rg-title { font-size: 13px; font-weight: 600; letter-spacing: -0.02em; }
    .rg-controls { display: flex; align-items: center; gap: 4px; }
    .rg-icon-btn {
      height: 24px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--border);
      background: var(--surface-sub); color: var(--ink-2); font-size: 11px; font-weight: 500;
      cursor: pointer; white-space: nowrap;
    }
    .rg-icon-btn:hover { border-color: var(--brand-border); color: var(--ink); }
    .rg-subbar {
      padding: 6px 12px; background: var(--surface); border-bottom: 1px solid var(--border-soft);
      display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--muted);
    }
    .rg-list { padding: 10px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
    .rg-card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
      overflow: hidden; transition: border-color 150ms ease;
    }
    .rg-card.rg-hi { border-color: var(--brand-border); box-shadow: inset 2px 0 0 var(--brand); }
    .rg-card.rg-danger { border-color: var(--rose-border); }
    .rg-card-head {
      padding: 8px 10px; border-bottom: 1px solid var(--border-soft);
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
    }
    .rg-head-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
    .rg-dot { width: 6px; height: 6px; border-radius: 9999px; flex-shrink: 0; }
    .rg-dot-danger { background: var(--rose); }
    .rg-dot-high { background: var(--green); }
    .rg-dot-medium { background: var(--amber); }
    .rg-dot-info { background: var(--brand); }
    .rg-card-title { font-size: 12px; font-weight: 600; color: var(--ink); word-break: break-word; }
    .rg-time { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; flex-shrink: 0; }
    .rg-card-body { padding: 8px 10px; display: flex; flex-direction: column; gap: 7px; }
    .rg-summary { margin: 0; font-size: 11.5px; color: var(--ink-2); line-height: 1.48; }
    .rg-badges { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
    .rg-badge {
      display: inline-flex; align-items: center; gap: 4px; border-radius: 6px; border: 1px solid var(--border-soft);
      background: var(--surface-sub); color: var(--ink-2); padding: 1px 7px; font-size: 11px; font-weight: 500;
      font-variant-numeric: tabular-nums;
    }
    .rg-badge-brand { background: var(--brand-soft); color: var(--brand); border-color: var(--brand-border); }
    .rg-badge-green { background: var(--green-soft); color: var(--green); border-color: var(--green-border); }
    .rg-badge-rose { background: var(--rose-soft); color: var(--rose); border-color: var(--rose-border); }
    .rg-badge-amber { background: var(--amber-soft); color: var(--amber-ink); border-color: var(--amber-border); }
    .rg-footer { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
    .rg-copy-btn {
      height: 28px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--brand-border);
      background: var(--brand-soft); color: var(--brand); font-size: 11.5px; font-weight: 600;
      cursor: pointer; font-variant-numeric: tabular-nums;
    }
    .rg-copy-btn:hover { background: var(--accent-btn-bg); color: #FFFFFF; }
    .rg-copy-btn.rg-copied { background: var(--green-soft); border-color: var(--green-border); color: var(--green); }
    .rg-link { font-size: 11px; font-weight: 500; color: var(--brand); text-decoration: none; }
    .rg-link:hover { text-decoration: underline; }
    .rg-empty { padding: 20px 12px; text-align: center; font-size: 12px; color: var(--muted); }
  `;
})();
