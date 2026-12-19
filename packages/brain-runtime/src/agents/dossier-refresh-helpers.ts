/**
 * Universal Living Dossier Auto-Refresh Helpers (`<260` lines).
 * Merges official + community evidence (preserving `[X长文]` full text), detects refresh triggers,
 * deterministically anchors relative tweet deadlines/starts to real publish times, and catches geo blocks.
 */

import type { DatabaseSync } from 'node:sqlite';
import { extractHandleString } from '@reson/core';
import {
  canonicalizeMilestoneKey,
  canonicalizeUrlForDiff,
  enforceProjectMilestoneCap,
  findSemanticDuplicateStageKey,
  isCosmeticBioDiff,
  isSocialWebsiteUrl,
  retireLegacyEventMilestones,
  type MilestoneCandidateLike,
} from '@reson/tools';
import { redactSecrets } from '../redaction.js';

export interface DossierEvidenceItem {
  refId: string;
  occurredAt: string;
  sourceRole: 'official' | 'community';
  sourceUrl: string;
  text: string;
  isArticle: boolean;
  photoUrls?: string[];
}

export interface DossierRefreshNeed {
  needed: boolean;
  reason: string;
  latestEvidenceAt: string;
  newerCount: number;
}

export interface RelativeTweetEventResolution {
  kind: 'deadline' | 'start';
  resolvedIso: string;
  stageKey: string;
  stageNameZh: string;
  stageNameEn: string;
  sourceText: string;
}

export const DOSSIER_EVOLUTION_CUE_RE =
  /\b(?:live\s*now|now\s+(?:officially\s+)?live|is\s+now\s+(?:officially\s+)?live|officially\s+live|went\s*live|mainnet|testnet|whitelist|allowlist|\bwl\b|mint|minted\s*out|sold\s*out|transferable|tge|claim|closes?|left|reschedul\w*|postpon\w*|delay\w*|pinned)\b|\[X长文\]|白单|白名单|铸造|测试网|改期|延期|规则|提前|截止|停铸|售罄|开放转账|公售|主网上线|正式上线|现已上线|已启动|二级|玩法|置顶|官网/i;

const SOCIAL_PLACEHOLDER_SITE_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com|t\.me|telegram\.me|discord\.gg|discord\.com)(?:\/|$)/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const UNTRUSTED_TAG_RE = /<\/?untrusted_external_data[^>]*>/gi;

export function extractRawEventText(p: Record<string, unknown>): string {
  const direct = String(p.text ?? p.tweet_text ?? p.raw_text ?? p.content ?? p.title ?? '').trim();
  if (direct) return direct;
  const wrapped = String(p.wrapped_text ?? '').trim();
  return wrapped ? wrapped.replace(UNTRUSTED_TAG_RE, '').trim() : '';
}

export function extractOfficialAppUrlFromEvidence(currentWebsiteUrl: unknown, evidence: DossierEvidenceItem[]): string {
  const cur = String(currentWebsiteUrl || '').trim();
  if (cur && !isSocialWebsiteUrl(cur) && !SOCIAL_PLACEHOLDER_SITE_RE.test(cur)) return '';
  for (const ev of evidence) {
    if (ev.sourceRole !== 'official') continue;
    const matches = String(ev.text || '').match(URL_IN_TEXT_RE) || [];
    for (const raw of matches) {
      const clean = raw.replace(/[.,!?;:]+$/, '').trim();
      if (!/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(clean)) continue;
      if (isSocialWebsiteUrl(clean) || SOCIAL_PLACEHOLDER_SITE_RE.test(clean) || /\b(?:t\.co|pbs\.twimg\.com|pic\.twitter\.com)\b/i.test(clean)) continue;
      return clean;
    }
  }
  return '';
}

export function resolveCanonicalMilestoneTargetKey(
  existingRows: ReadonlyArray<MilestoneCandidateLike>,
  incoming: MilestoneCandidateLike,
): string {
  const dupKey = findSemanticDuplicateStageKey(existingRows, incoming);
  if (dupKey) return dupKey;
  return canonicalizeMilestoneKey(incoming.stage_key) || incoming.stage_key;
}

const RESCHEDULE_DRIFT_MS = 60 * 60_000;

function timestampsDifferMeaningfully(aRaw: unknown, bRaw: unknown): boolean {
  const a = typeof aRaw === 'string' && aRaw.trim() ? aRaw.trim() : null;
  const b = typeof bRaw === 'string' && bRaw.trim() ? bRaw.trim() : null;
  if (a === b) return false;
  if (!a || !b) return true;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  return Number.isFinite(aMs) && Number.isFinite(bMs) ? Math.abs(aMs - bMs) >= RESCHEDULE_DRIFT_MS : a !== b;
}

export function isMeaningfulMilestoneReschedule(
  prevStart: unknown,
  prevEnd: unknown,
  nextStart: unknown,
  nextEnd: unknown,
): boolean {
  if (!timestampsDifferMeaningfully(prevStart, nextStart) && !timestampsDifferMeaningfully(prevEnd, nextEnd)) {
    return false;
  }
  const oldPrimary = String(prevStart || prevEnd || '').trim();
  const newPrimary = String(nextStart || nextEnd || '').trim();
  const oldDay = oldPrimary ? oldPrimary.slice(0, 10) : '待定';
  const newDay = newPrimary ? newPrimary.slice(0, 10) : '待定';
  return oldDay !== newDay;
}

export function finalizeProjectMilestoneHygiene(
  intelDb: DatabaseSync,
  projectHandle: string,
  hasDatedMilestone: boolean,
  nowIso: string,
  maxOpen = 4,
): { legacyRetired: number; capRetired: number } {
  let hasDated = hasDatedMilestone;
  if (!hasDated) {
    try {
      const row = intelDb
        .prepare(
          `SELECT 1 AS ok FROM project_milestones
           WHERE project_handle = ? AND status != 'ended' AND LOWER(stage_key) != 'legacy_event'
             AND (COALESCE(starts_at, '') != '' OR COALESCE(ends_at, '') != '') LIMIT 1`,
        )
        .get(projectHandle) as { ok?: number } | undefined;
      hasDated = Boolean(row?.ok);
    } catch { /* ignore */ }
  }
  const legacyRetired = hasDated ? retireLegacyEventMilestones(intelDb, projectHandle, nowIso) : 0;
  const cap = enforceProjectMilestoneCap(intelDb, projectHandle, maxOpen, nowIso);
  return { legacyRetired, capRetired: cap.retired.length };
}

export const RETIRED_STAGE_CUE_RE =
  /\b(?:minted\s*out|sold\s*out|mint\s*(?:ended|closed)|has\s*ended|now\s*closed|window\s*closed)\b|售罄|已售罄|停铸|已结束|已截止|已铸完/i;

const GEO_RESTRICT_RE =
  /isn['’]?t\s+available\s+in\s+your\s+(?:region|country)|not\s+available\s+in\s+your\s+(?:region|country)|geo[- ]?restricted|blocked\s+in\s+your\s+(?:region|country)|restricted\s+jurisdictions?|地区受限|区域限制|所在地区不可用/i;

const UNIT_MS: Record<string, number> = {
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000, 分钟: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000, 小时: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000, 天: 86_400_000,
};

function safeIso(raw: unknown, fallbackIso: string): string {
  const s = String(raw || '').trim();
  const ms = s ? Date.parse(s) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
}

function firstHttpUrl(candidates: unknown[]): string {
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (/^https?:\/\/\S+$/i.test(s)) return s;
  }
  return '';
}

export function formatUtc8Display(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  const d = new Date(ms + 8 * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} (UTC+8)`;
}

export function detectGeoRestrictionCue(text: string, siteHttpStatus?: number): boolean {
  if (siteHttpStatus === 403 || siteHttpStatus === 451) return true;
  return GEO_RESTRICT_RE.test(String(text || ''));
}

export function collectDossierEvidence(intelDb: DatabaseSync, rawHandle: string): DossierEvidenceItem[] {
  const handle = extractHandleString(rawHandle) || String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return [];
  const nowIso = new Date().toISOString();
  const out: DossierEvidenceItem[] = [];
  const seen = new Set<string>();

  const push = (item: DossierEvidenceItem) => {
    const prefix = item.text.toLowerCase().replace(/\s+/g, ' ').slice(0, 80);
    if (!item.text || seen.has(item.refId) || seen.has(prefix)) return;
    seen.add(item.refId);
    seen.add(prefix);
    out.push(item);
  };

  try {
    const rawRows = intelDb.prepare(
      `SELECT id, source_type, external_id, payload_json, received_at FROM raw_events
       WHERE LOWER(project_handle) = ? ORDER BY received_at DESC LIMIT 20`,
    ).all(handle) as Array<Record<string, unknown>>;
    for (const r of rawRows) {
      let p: Record<string, unknown> = {};
      try { p = JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>; } catch { p = {}; }
      const rawText = extractRawEventText(p);
      if (!rawText) continue;
      const isArticle = rawText.includes('[X长文]');
      const cap = isArticle ? 2400 : 1200;
      const author = extractHandleString(p.author_handle ?? p.author ?? '') || '';
      const srcType = String(r.source_type || '').toLowerCase();
      const roleHint = String(p.source_role || '').toLowerCase();
      const sourceRole: 'official' | 'community' =
        roleHint === 'community' || srcType.includes('community') || srcType.includes('scout') || (author && author !== handle)
          ? 'community'
          : 'official';
      const extraUrls = Array.isArray(p.urls) ? p.urls : Array.isArray(p.external_urls) ? p.external_urls : [];
      const rawPhotos = Array.isArray(p.photo_urls) ? p.photo_urls : Array.isArray(p.photoUrls) ? p.photoUrls : Array.isArray(p.photos) ? p.photos : [];
      const photoUrls = rawPhotos
        .map((u) => (typeof u === 'string' ? u.trim() : typeof (u as { url?: string })?.url === 'string' ? String((u as { url?: string }).url).trim() : ''))
        .filter((u) => /^https?:\/\//i.test(u) && !/\.(?:mp4|webm|mov|m3u8)(?:[?#]|$)|video\.twimg\.com/i.test(u))
        .slice(0, 2);
      push({
        refId: String(r.external_id || p.tweet_id || p.id || `raw_${r.id || out.length}`).trim(),
        occurredAt: safeIso(p.created_at ?? p.posted_at ?? p.published_at ?? p.event_occurred_at ?? r.received_at, nowIso),
        sourceRole,
        sourceUrl: firstHttpUrl([p.url, p.tweet_url, p.source_url, p.action_url, ...extraUrls]),
        text: redactSecrets(rawText).slice(0, cap),
        isArticle,
        ...(photoUrls.length > 0 ? { photoUrls } : {}),
      });
    }
  } catch { /* ignore missing table */ }

  try {
    const artRows = intelDb.prepare(
      `SELECT tweet_id, project_handle, author_handle, kind, text_excerpt, extracted_urls_json, captured_at
       FROM tracked_tweet_artifacts WHERE LOWER(project_handle) = ? ORDER BY captured_at DESC LIMIT 20`,
    ).all(handle) as Array<Record<string, unknown>>;
    for (const a of artRows) {
      const rawText = String(a.text_excerpt || '').trim();
      if (!rawText) continue;
      const isArticle = rawText.includes('[X长文]');
      const tid = String(a.tweet_id || `tw_${out.length}`).trim();
      const author = extractHandleString(a.author_handle ?? a.project_handle ?? '') || handle;
      const kind = String(a.kind || '').toLowerCase();
      const sourceRole: 'official' | 'community' =
        kind.includes('community') || kind.includes('scout') || author !== handle ? 'community' : 'official';
      let urls: string[] = [];
      try { const parsed = JSON.parse(String(a.extracted_urls_json || '[]')); if (Array.isArray(parsed)) urls = parsed.map(String); } catch { urls = []; }
      push({
        refId: tid,
        occurredAt: safeIso(a.captured_at, nowIso),
        sourceRole,
        sourceUrl: firstHttpUrl([/^\d+$/.test(tid) ? `https://x.com/${author}/status/${tid}` : '', ...urls]),
        text: redactSecrets(rawText).slice(0, isArticle ? 2400 : 1200),
        isArticle,
      });
    }
  } catch { /* ignore */ }

  return out.sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
}

export function needsDossierRefresh(
  intelDb: DatabaseSync,
  rawHandle: string,
  nowMs = Date.now(),
): DossierRefreshNeed {
  const handle = extractHandleString(rawHandle) || String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  const row = intelDb
    .prepare(`SELECT last_researched_at, COALESCE(website_url, '') AS website_url FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
    .get(handle) as { last_researched_at?: string; website_url?: string } | undefined;
  if (!row) return { needed: false, reason: 'project_not_found', latestEvidenceAt: '', newerCount: 0 };

  const evidence = collectDossierEvidence(intelDb, handle);
  const latestEvidenceAt = evidence[0]?.occurredAt || '';
  if (evidence.length === 0) return { needed: false, reason: 'no_evidence', latestEvidenceAt: '', newerCount: 0 };

  const lastResMs = row.last_researched_at ? Date.parse(row.last_researched_at) : NaN;
  const newer = Number.isFinite(lastResMs)
    ? evidence.filter((ev) => Date.parse(ev.occurredAt) > lastResMs)
    : evidence;

  if (newer.some((ev) => DOSSIER_EVOLUTION_CUE_RE.test(ev.text))) {
    return { needed: true, reason: 'evolution_cue', latestEvidenceAt, newerCount: newer.length };
  }
  if (newer.some((ev) => ev.sourceRole === 'official' && Boolean(extractOfficialAppUrlFromEvidence('', [ev])))) {
    return { needed: true, reason: 'official_app_url', latestEvidenceAt, newerCount: newer.length };
  }
  // Strong red-dot check: pinned tweet or substantive website/bio diff recorded after last_researched_at
  if (Number.isFinite(lastResMs)) {
    const lastResIso = new Date(lastResMs).toISOString();
    const curWebCanon = canonicalizeUrlForDiff(row.website_url || '');
    try {
      const diffRows = intelDb.prepare(
        `SELECT field_name, old_value, new_value FROM project_bio_diffs WHERE LOWER(project_handle) = ? AND detected_at > ? ORDER BY detected_at DESC LIMIT 6`,
      ).all(handle, lastResIso) as Array<{ field_name?: string; old_value?: string; new_value?: string }>;
      const hasRealDiff = diffRows.some((r) => {
        const f = String(r.field_name || 'bio').toLowerCase();
        if (f === 'bio') return !isCosmeticBioDiff(r.old_value, r.new_value);
        return canonicalizeUrlForDiff(r.old_value) !== canonicalizeUrlForDiff(r.new_value);
      });
      if (hasRealDiff) return { needed: true, reason: 'bio_or_website_diff', latestEvidenceAt, newerCount: newer.length };
    } catch { /* optional table */ }
    try {
      const profRows = intelDb.prepare(
        `SELECT field_name, old_val, new_val FROM profile_changes WHERE LOWER(project_handle) = ? AND field_name IN ('website','website_url','website_added','website_changed','pinned_tweet','pinned_changed','bio','bio_changed','name','display_name','account_missing') AND detected_at > ? ORDER BY detected_at DESC LIMIT 8`,
      ).all(handle, lastResIso) as Array<{ field_name?: string; old_val?: string; new_val?: string }>;
      const hasRealProf = profRows.some((r) => {
        const f = String(r.field_name || '').toLowerCase();
        const o = String(r.old_val || '').trim();
        const n = String(r.new_val || '').trim();
        if (f === 'bio' || f === 'bio_changed') return !isCosmeticBioDiff(o, n);
        if (f.includes('website')) {
          const nCanon = canonicalizeUrlForDiff(n);
          if (!nCanon) return false;
          const oEmpty = !o || o === '（无）' || o === '(无)' || o === '空';
          if (oEmpty && curWebCanon && curWebCanon === nCanon) return false;
          return canonicalizeUrlForDiff(o) !== nCanon;
        }
        return true;
      });
      if (hasRealProf) return { needed: true, reason: 'profile_or_pinned_change', latestEvidenceAt, newerCount: newer.length };
    } catch { /* optional table */ }
  }
  if (!Number.isFinite(lastResMs) && newer.some((ev) => ev.sourceRole === 'official')) {
    return { needed: true, reason: 'never_refreshed_official_evidence', latestEvidenceAt, newerCount: newer.length };
  }
  return { needed: false, reason: 'up_to_date', latestEvidenceAt, newerCount: newer.length };
}

function inferDeadlineStage(text: string): { key: string; zh: string; en: string } {
  if (/badge|early\s*bird|徽章/i.test(text)) return { key: 'badge_mint_deadline', zh: '早鸟徽章铸造截止', en: 'Early Badge Mint Deadline' };
  if (/whitelist|allowlist|\bwl\b|白名单|白单/i.test(text)) return { key: 'whitelist_deadline', zh: '白名单登记截止', en: 'Whitelist Registration Deadline' };
  if (/claim|airdrop|领取|空投/i.test(text)) return { key: 'claim_deadline', zh: '领取窗口截止', en: 'Claim Window Deadline' };
  if (/mint|铸造|停铸/i.test(text)) return { key: 'mint_deadline', zh: '铸造窗口截止', en: 'Mint Window Deadline' };
  return { key: 'campaign_deadline', zh: '活动窗口截止', en: 'Campaign Window Deadline' };
}

function inferStartStage(text: string): { key: string; zh: string; en: string } {
  if (/transferable|unlock|开放转账|可转/i.test(text)) return { key: 'token_transferable', zh: '代币开放转账', en: 'Token Becomes Transferable' };
  if (/\btge\b|listing|上线交易|发币/i.test(text)) return { key: 'tge_launch', zh: 'TGE 上线节点', en: 'TGE Launch' };
  if (/claim|airdrop|领取|空投/i.test(text)) return { key: 'claim_open', zh: '空投领取开启', en: 'Claim Opens' };
  if (/mainnet|主网/i.test(text)) return { key: 'mainnet_launch', zh: '主网上线', en: 'Mainnet Launch' };
  if (/mint|public\s*rip|公售|铸造/i.test(text)) return { key: 'mint_open', zh: '公开参与开启', en: 'Public Access Opens' };
  return { key: 'upcoming_stage', zh: '新阶段开启', en: 'Next Stage Opens' };
}

export function resolveRelativeTweetEventTime(text: string, tweetIso: string): RelativeTweetEventResolution | null {
  const tweetMs = Date.parse(String(tweetIso || ''));
  if (!Number.isFinite(tweetMs)) return null;
  const s = String(text || '');

  const dlEn = s.match(/\b(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|hr?s?|hours?|days?)\s*(?:left|remaining|until\s*(?:close|end|cutoff))\b/i);
  const dlZh = s.match(/(?:仅剩|还剩|倒计时)\s*(\d+(?:\.\d+)?)\s*(分钟|小时|天)|(\d+(?:\.\d+)?)\s*(分钟|小时|天)后(?:截止|结束|停铸)/);
  if (dlEn || dlZh) {
    const qty = Number(dlEn?.[1] ?? dlZh?.[1] ?? dlZh?.[3] ?? 0);
    const unitKey = String(dlEn?.[2] ?? dlZh?.[2] ?? dlZh?.[4] ?? '').toLowerCase();
    const mult = UNIT_MS[unitKey];
    if (qty > 0 && mult) {
      const stage = inferDeadlineStage(s);
      return {
        kind: 'deadline',
        resolvedIso: new Date(tweetMs + Math.round(qty * mult)).toISOString(),
        stageKey: stage.key,
        stageNameZh: stage.zh,
        stageNameEn: stage.en,
        sourceText: redactSecrets(s).slice(0, 220),
      };
    }
  }

  const stEn = s.match(/\bin\s+(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|hr?s?|hours?|days?)\b/i);
  const stZh = s.match(/(\d+(?:\.\d+)?)\s*(分钟|小时|天)后(?:开放|上线|开启|解锁|可转)/);
  if (stEn || stZh) {
    const qty = Number(stEn?.[1] ?? stZh?.[1] ?? 0);
    const unitKey = String(stEn?.[2] ?? stZh?.[2] ?? '').toLowerCase();
    const mult = UNIT_MS[unitKey];
    if (qty > 0 && mult) {
      const stage = inferStartStage(s);
      return {
        kind: 'start',
        resolvedIso: new Date(tweetMs + Math.round(qty * mult)).toISOString(),
        stageKey: stage.key,
        stageNameZh: stage.zh,
        stageNameEn: stage.en,
        sourceText: redactSecrets(s).slice(0, 220),
      };
    }
  }

  return null;
}
