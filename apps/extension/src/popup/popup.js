import { normalizeApiBaseUrl, parseKeywordList } from '../core/storage.js';

const $ = (id) => document.getElementById(id);

const els = {
  healthBadge: $('healthBadge'),
  healthText: $('healthText'),
  apiBaseUrl: $('apiBaseUrl'),
  testConnBtn: $('testConnBtn'),
  connHint: $('connHint'),
  enableXBadge: $('enableXBadge'),
  enableGmgn: $('enableGmgn'),
  modeFloating: $('modeFloating'),
  modeInline: $('modeInline'),
  highlightKeywords: $('highlightKeywords'),
  muteKeywords: $('muteKeywords'),
  saveBtn: $('saveBtn'),
  openWebBtn: $('openWebBtn'),
  toast: $('toast'),
};

let activeGmgnMode = 'floating';

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false, error: '无响应' });
    });
  });
}

function setHealthBadge(tone, text) {
  els.healthBadge.className = `status-badge tone-${tone}`;
  els.healthText.textContent = text;
}

function setModeUi(mode) {
  activeGmgnMode = mode === 'inline' ? 'inline' : 'floating';
  els.modeFloating.classList.toggle('active', activeGmgnMode === 'floating');
  els.modeInline.classList.toggle('active', activeGmgnMode === 'inline');
}

function showToast(msg, isError = false) {
  els.toast.style.color = isError ? 'var(--rose)' : 'var(--green)';
  els.toast.textContent = msg;
  setTimeout(() => {
    if (els.toast.textContent === msg) els.toast.textContent = '';
  }, 2200);
}

async function testConnection() {
  const url = normalizeApiBaseUrl(els.apiBaseUrl.value);
  els.apiBaseUrl.value = url;
  setHealthBadge('neutral', '检测中…');
  const res = await sendMsg({ type: 'RESON_HEALTH', apiBaseUrl: url });
  if (res.ok) {
    setHealthBadge('success', `已连接 · ${res.latencyMs}ms`);
    els.connHint.textContent = `Reson 服务在线 (${res.baseUrl})`;
  } else {
    setHealthBadge('danger', '未连接');
    els.connHint.textContent = `连接失败：${res.error || '请确认 Reson 服务已启动'}`;
  }
}

async function saveConfig() {
  const patch = {
    apiBaseUrl: normalizeApiBaseUrl(els.apiBaseUrl.value),
    enableXBadge: els.enableXBadge.checked,
    enableGmgn: els.enableGmgn.checked,
    gmgnMode: activeGmgnMode,
    highlightKeywords: parseKeywordList(els.highlightKeywords.value),
    muteKeywords: parseKeywordList(els.muteKeywords.value),
  };
  const res = await sendMsg({ type: 'RESON_SET_CONFIG', patch });
  if (res.ok) {
    els.apiBaseUrl.value = res.config.apiBaseUrl;
    showToast('已保存配置，刷新 X / GMGN 页面生效');
  } else {
    showToast(res.error || '保存失败', true);
  }
}

async function init() {
  const res = await sendMsg({ type: 'RESON_GET_CONFIG' });
  const cfg = res?.config || {};
  els.apiBaseUrl.value = cfg.apiBaseUrl || 'http://127.0.0.1:3480';
  els.enableXBadge.checked = cfg.enableXBadge !== false;
  els.enableGmgn.checked = cfg.enableGmgn !== false;
  setModeUi(cfg.gmgnMode || 'floating');
  els.highlightKeywords.value = (cfg.highlightKeywords || []).join(', ');
  els.muteKeywords.value = (cfg.muteKeywords || []).join(', ');

  els.modeFloating.addEventListener('click', () => setModeUi('floating'));
  els.modeInline.addEventListener('click', () => setModeUi('inline'));
  els.testConnBtn.addEventListener('click', testConnection);
  els.saveBtn.addEventListener('click', saveConfig);
  els.openWebBtn.addEventListener('click', () => {
    const base = normalizeApiBaseUrl(els.apiBaseUrl.value);
    chrome.tabs.create({ url: `${base}/` });
  });

  await testConnection();
}

document.addEventListener('DOMContentLoaded', init);
