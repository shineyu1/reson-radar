/**
 * Four.meme Official Token Template Catalog Sentinel (`token_template/search` & `detail`).
 * Monitors https://four.meme/en/contract for newly listed templates, status unblocking
 * (`CREATE_PAUSED -> PUBLISHED`), and pre-launch first deployments (`deploys: 0 -> >0`),
 * while keeping daily deploy growth on already-PUBLISHED templates completely silent.
 */

import { shaShort } from './case-store.js';
import type { SentinelClue } from './slow-sentinels.js';
import type { CheckSnapFn } from './slow-website-sentinels.js';

export const FOUR_TEMPLATES_SEARCH_URL = 'https://four.meme/meme-api/v1/public/token_template/search';
export const FOUR_TEMPLATE_DETAIL_URL = 'https://four.meme/meme-api/v1/public/token_template/detail';
export const FOUR_CONTRACT_URL = 'https://four.meme/en/contract';

const FOUR_API_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  Origin: 'https://four.meme',
  Referer: FOUR_CONTRACT_URL,
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export interface FourTemplateEntry {
  id: string;
  name: string;
  enName: string;
  status: string;
  deploys: number;
  summaryZh: string;
}

export type FourTemplateAlertKind = 'new_template' | 'published' | 'first_deploy';

export interface FourTemplateAlert extends FourTemplateEntry {
  kind: FourTemplateAlertKind;
  prevStatus?: string;
  title: string;
  detail: string;
}

export function normalizeFourTemplate(raw: unknown, fallbackId = ''): FourTemplateEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = (r.id !== undefined && r.id !== null ? String(r.id) : fallbackId).trim();
  if (!id) return null;

  const i18n = (r.i18n && typeof r.i18n === 'object' ? r.i18n : {}) as Record<string, Record<string, unknown> | undefined>;
  const enName = String(r.enName ?? r.name ?? '').trim();
  const name = String(i18n.name?.cn || r.name || enName || id).trim();
  const status = String(r.status ?? '').trim().toUpperCase();
  const deploysNum = Number(r.deploys ?? 0);
  const deploys = Number.isFinite(deploysNum) && deploysNum >= 0 ? deploysNum : 0;
  const rawSummary = String(i18n.summary?.cn || i18n.description?.cn || r.descr || r.summaryZh || '').replace(/\s+/g, ' ').trim();
  return { id, name, enName: enName || name, status, deploys, summaryZh: rawSummary.slice(0, 180) };
}

export function diffFourTemplates(
  prev: Record<string, unknown> | null,
  entries: FourTemplateEntry[]
): { templatesById: Record<string, FourTemplateEntry>; alerts: FourTemplateAlert[] } {
  const templatesById: Record<string, FourTemplateEntry> = {};
  for (const item of entries) {
    if (item?.id) templatesById[item.id] = item;
  }
  if (prev === null) return { templatesById, alerts: [] };
  const prevRaw = prev.templatesById;
  if (!prevRaw || typeof prevRaw !== 'object' || Array.isArray(prevRaw)) {
    return { templatesById, alerts: [] };
  }
  const prevById = prevRaw as Record<string, Partial<FourTemplateEntry>>;
  const alerts: FourTemplateAlert[] = [];

  for (const cur of Object.values(templatesById).sort((a, b) => a.id.localeCompare(b.id))) {
    const old = prevById[cur.id];
    const summaryPart = cur.summaryZh ? `；玩法摘要：${cur.summaryZh}` : '';
    if (!old) {
      const enSuffix = cur.enName && cur.enName !== cur.name ? ` (${cur.enName})` : '';
      alerts.push({
        kind: 'new_template',
        ...cur,
        title: `Four.meme 上架新模式：${cur.name} (${cur.status})`,
        detail: `新增模板 ${cur.name}${enSuffix}，id=${cur.id}，status=${cur.status}，deploys=${cur.deploys}${summaryPart}`,
      });
      continue;
    }
    const oldStatus = String(old.status ?? '').trim().toUpperCase();
    const oldDeploys = Number.isFinite(Number(old.deploys)) ? Number(old.deploys) : 0;
    if (oldStatus !== 'PUBLISHED' && cur.status === 'PUBLISHED') {
      alerts.push({
        kind: 'published',
        ...cur,
        prevStatus: oldStatus,
        title: `Four.meme 新模式正式开放：${cur.name}`,
        detail: `模板 ${cur.name} 状态流转 ${oldStatus || 'UNKNOWN'} -> ${cur.status}，id=${cur.id}，deploys=${cur.deploys}${summaryPart}`,
      });
    } else if (cur.status !== 'PUBLISHED' && oldDeploys === 0 && cur.deploys > 0) {
      alerts.push({
        kind: 'first_deploy',
        ...cur,
        prevStatus: oldStatus,
        title: `Four.meme 预热模式出现首个部署：${cur.name}`,
        detail: `预热模板 ${cur.name} 出现首个部署 (deploys: 0 -> ${cur.deploys})，id=${cur.id}，status=${cur.status}${summaryPart}`,
      });
    }
  }
  return { templatesById, alerts };
}

export async function fetchFourTemplateDetail(
  id: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<FourTemplateEntry | null> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetchFn(`${FOUR_TEMPLATE_DETAIL_URL}?id=${encodeURIComponent(cleanId)}`, {
      method: 'GET',
      signal: ctrl.signal,
      headers: FOUR_API_HEADERS,
    });
    if (!res.ok) return null;
    const parsed = (await res.json()) as { code?: unknown; data?: unknown };
    if (parsed.code !== undefined && parsed.code !== 0) return null;
    return normalizeFourTemplate(parsed.data, cleanId);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkFourTemplatesSentinel(
  checkSnap: CheckSnapFn,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<FourTemplateEntry[] | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  let rawText = '';
  try {
    const res = await fetchFn(FOUR_TEMPLATES_SEARCH_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...FOUR_API_HEADERS },
      body: JSON.stringify({ pageIndex: 1, pageSize: 50 }),
    });
    if (!res.ok) return null;
    rawText = await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }

  if (!rawText || !rawText.trim().startsWith('{')) return null;
  let entries: FourTemplateEntry[] = [];
  try {
    const parsed = JSON.parse(rawText) as { code?: unknown; data?: unknown };
    if ((parsed.code !== undefined && parsed.code !== 0) || !Array.isArray(parsed.data)) return null;
    entries = parsed.data.map((item) => normalizeFourTemplate(item)).filter((x): x is FourTemplateEntry => x !== null);
  } catch {
    return null;
  }
  if (entries.length === 0) return null;

  const { templatesById } = diffFourTemplates(null, entries);
  const fpSource = entries.map((e) => `${e.id}:${e.status}:${e.deploys}`).sort().join('|');
  checkSnap('website:four:templates', 'four', 'website', shaShort(fpSource), { count: entries.length, templatesById }, (prev): SentinelClue | null => {
    if (prev === null) return null;
    const { alerts } = diffFourTemplates(prev, entries);
    if (alerts.length === 0) return null;
    const primary = alerts[0]!;
    return {
      caseKey: `four:template:${primary.id}:${primary.kind}`,
      platform: 'four',
      source: 'website',
      title: alerts.length === 1 ? primary.title : `${primary.title} 等 ${alerts.length} 项模式变更`,
      detail: alerts.length === 1 ? primary.detail : alerts.map((a) => `[${a.kind}] ${a.title} | ${a.detail}`).join('\n').slice(0, 900),
      actionUrl: FOUR_CONTRACT_URL,
    };
  });
  return entries;
}
