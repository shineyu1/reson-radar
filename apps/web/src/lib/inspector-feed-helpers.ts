import type {
  CampaignMilestoneItem,
  MilestoneItem,
  ProjectBioDiffItem,
  ProjectDetail,
  ProjectSummary,
  SignalCertainty,
} from '../types/api';
import { isFrontendMilestoneExpired } from './inspector-overview-helpers';
export {
  resolveInspectorEmptyFeedGuide,
  type InspectorEmptyFeedGuide,
} from './inspector-monitoring-helpers';

export interface NormalizedMilestone {
  id: string | number;
  stage_name: string;
  milestone_kind: string;
  progress_text: string;
  change_note: string;
  starts_at: string | null;
  ends_at: string | null;
  previous_starts_at: string | null;
  time_label: string;
  status: string;
  source_url: string;
}

export interface UnifiedFeedRow {
  id: string;
  kind: 'tracking_change' | 'official';
  occurred_at: string;
  badge: string;
  certainty?: SignalCertainty;
  title: string;
  summary: string;
  raw_text?: string | null;
  parent_context_text?: string | null;
  evidence_url?: string | null;
  was_pushed?: boolean;
  is_new?: boolean;
}

interface FeedProjectMeta {
  handle: string;
  displayName: string;
}

export const normKey = (s: string) => s.replace(/[\s·,，。:：()（）]+/g, '').toLowerCase();

const GENERIC_TITLE_RE =
  /^(?:[🟡⚪🔴🟢]\s*)?(?:不确定预告|早期风声|日常互动|常规动态)\s*[·•]\s*@\S+\s*动向待进一步确认$/i;
const PROFILE_ECHO_PREFIX_RE = /^@?[A-Za-z0-9_]+\s*发布动态[：:]\s*\[项目档案\]/i;
const SYNTHETIC_MILESTONE_ECHO_RE =
  /^(?:新增活动节点[：:]|新阶段开启定于\s*\d{4}-\d{2}-\d{2}|项目已正式上线开放访问|官方披露最新阶段数据与动态（\d+[KkMm]?）$|项目池升级[：:]|评级变更[：:])/i;
const LEADING_EMOJI_RE =
  /^(?:[\u{1F680}\u{23F0}\u{1F514}\u{1F525}\u{1F7E1}\u{26A1}\u{1F7E2}\u{1F534}\u{26AA}\u{26AB}\u{1F4CC}\u{1F4E3}\u{2728}\u{1F3AF}\u{1F4A1}\u{26A0}\u{FE0F}]+\s*)+/gu;

function escRe(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scrubFeedCopy(raw: string | null | undefined, meta: FeedProjectMeta): string {
  if (!raw) return '';
  let txt = raw
    .replace(LEADING_EMOJI_RE, '')
    .replace(/[（(]命中[^）)]*词(?:[（(][^）)]*[）)]|[^）)])*[）)]/g, '')
    .replace(/[（(]历史动态回填(?:[（(][^）)]*[）)]|[^）)])*[）)]/g, '')
    .replace(/\[项目档案\]\s*/g, '')
    .replace(/已收录原推文至信号池供核验。?/g, '')
    .replace(/已收录并保留原推对照。?/g, '')
    .replace(/^项目定位[:：][^。\n]*[。\n]?\s*/g, '')
    .trim();

  for (let i = 0; i < 3; i += 1) {
    const next = txt
      .replace(LEADING_EMOJI_RE, '')
      .replace(/^你追踪的\s*[^：:\n]{1,65}[：:]\s*/u, '')
      .replace(/^(?:进入新进展|关键节点调整|解锁新阶段|节点改期|新增动态|最新进展|项目进展|阶段提醒)[：:]\s*/u, '')
      .trim();
    if (next === txt) break;
    txt = next;
  }

  txt = txt
    .replace(/节点预告/gu, '活动预告')
    .replace(/节点日程/gu, '时间提醒')
    .replace(/\s*[·•-]\s*[^()（）\n]{1,42}[（(][^()（）]{1,28}\s*[·•]\s*[SABC](?:级)?[)）]\s*$/iu, '')
    .replace(/\s*[（(][^()（）]{1,28}\s*[·•]\s*[SABC]级[)）]/giu, '');

  if (meta.handle) {
    const eh = escRe(meta.handle);
    txt = txt
      .replace(new RegExp(`\\s*[（(]@?${eh}[)）]`, 'giu'), '')
      .replace(new RegExp(`^@?${eh}(?:\\s*[·•:：-]\\s*|\\s+)`, 'iu'), '')
      .replace(new RegExp(`\\s*[·•]\\s*@${eh}(?:\\s*[·•]\\s*|\\s+)`, 'giu'), ' · ')
      .replace(new RegExp(`\\s*[·•]\\s*@${eh}\\s*$`, 'giu'), '');
  }
  txt = txt.replace(
    /^(活动预告|时间提醒|待揭晓预告|早期风声|官方进展|常规动态)\s*[·•]\s*@[A-Za-z0-9_]{2,32}(?:\s*[·•]\s*|\s+)/u,
    '$1 · ',
  );
  if (meta.displayName && meta.displayName.length >= 2) {
    const en = escRe(meta.displayName);
    txt = txt.replace(new RegExp(`^${en}\\s*[·•:：-]\\s*`, 'iu'), '');
  }

  const fillerMatch = txt.match(/^[^，。；;\n]{1,24}发布动态称任务已更新，请用户再次查看[；;。]\s*(.+)$/su);
  if (fillerMatch && fillerMatch[1].trim().length >= 8) {
    txt = fillerMatch[1].trim();
  }

  return txt.replace(/\s{2,}/g, ' ').trim();
}

function isEchoNoise(raw: string): boolean {
  const s = raw.trim();
  if (!s || PROFILE_ECHO_PREFIX_RE.test(s) || SYNTHETIC_MILESTONE_ECHO_RE.test(s)) return true;
  if (/项目定位[：:]/.test(s) && /^[^。]{2,60}发布(?:最新|可行动)?动态/.test(s)) {
    const stripped = s
      .replace(/^[^。]{2,60}发布(?:最新|可行动)?动态(?:[（(][^）)]*[）)])*[。.]?\s*/, '')
      .replace(/项目定位[：:][^。\n]*[。\n]?/g, '')
      .replace(/[\s，。；：、,.!！?？()（）]/g, '');
    if (stripped.length < 8) return true;
  }
  return false;
}

function coreComparable(s: string, meta: FeedProjectMeta): string {
  let base = s.replace(/https?:\/\/\S+/gi, '');
  if (meta.handle) base = base.replace(new RegExp(escRe(meta.handle), 'giu'), '');
  if (meta.displayName && meta.displayName.length >= 2) {
    base = base.replace(new RegExp(escRe(meta.displayName), 'giu'), '');
  }
  return base.replace(/[\s·•,，。；;：:()（）【】\[\]"'“”‘’!！?？\-_/@]+/g, '').toLowerCase();
}

function fromCampaignMs(m: CampaignMilestoneItem): NormalizedMilestone {
  return {
    id: m.id,
    stage_name: m.stage_name,
    milestone_kind: m.milestone_kind || 'dated',
    progress_text: m.progress_text || '',
    change_note: m.change_note || '',
    starts_at: m.starts_at || null,
    ends_at: m.ends_at || null,
    previous_starts_at: m.previous_starts_at || null,
    time_label: m.time_label || '',
    status: m.status || 'upcoming',
    source_url: m.source_url || '',
  };
}

function fromLegacyMs(
  m: MilestoneItem,
  bilingual: (zh?: string | null, en?: string | null) => string,
): NormalizedMilestone {
  return {
    id: m.id,
    stage_name: bilingual(m.stage_name_zh, m.stage_name_en),
    milestone_kind: m.starts_at || m.ends_at ? 'dated' : 'condition',
    progress_text: '',
    change_note: bilingual(m.reschedule_note_zh, m.reschedule_note_en),
    starts_at: m.starts_at || null,
    ends_at: m.ends_at || null,
    previous_starts_at: m.previous_starts_at || null,
    time_label: '',
    status: m.status || 'upcoming',
    source_url: m.source_url || '',
  };
}

function dedupeMs(list: NormalizedMilestone[]): NormalizedMilestone[] {
  const seen = new Set<string>();
  return list.filter((m) => {
    const k = `${m.starts_at ? m.starts_at.slice(0, 13) : 'na'}|${normKey(m.stage_name).slice(0, 18)}`;
    if (!m.stage_name || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function isMilestoneEnded(m: NormalizedMilestone, nowMs: number): boolean {
  return isFrontendMilestoneExpired(m, nowMs);
}

function milestonePriorityMs(m: NormalizedMilestone, nowMs: number): number {
  const s = m.starts_at ? Date.parse(m.starts_at) : NaN;
  const e = m.ends_at ? Date.parse(m.ends_at) : NaN;
  if (Number.isFinite(e) && e > nowMs && (!Number.isFinite(s) || s <= nowMs)) return e - nowMs;
  if (Number.isFinite(s) && s > nowMs) return s - nowMs + 1000;
  if (Number.isFinite(e) && e > nowMs) return e - nowMs + 2000;
  return Number.MAX_SAFE_INTEGER;
}

export function partitionInspectorMilestones(
  item: ProjectSummary,
  detail: ProjectDetail | null,
  bilingual: (zh?: string | null, en?: string | null) => string,
  nowMs = Date.now(),
): { activeMilestones: NormalizedMilestone[]; endedMilestones: NormalizedMilestone[] } {
  const up = (detail?.campaign?.upcoming || []).map(fromCampaignMs);
  const end = (detail?.campaign?.ended || []).map(fromCampaignMs);
  const legacy = (detail?.milestones || (item.next_milestone ? [item.next_milestone] : [])).map((m) =>
    fromLegacyMs(m, bilingual),
  );
  const activePool = up.length > 0
    ? up.filter((m) => !isMilestoneEnded(m, nowMs))
    : legacy.filter((m) => !isMilestoneEnded(m, nowMs));
  const sortedActive = dedupeMs(activePool)
    .sort((a, b) => milestonePriorityMs(a, nowMs) - milestonePriorityMs(b, nowMs))
    .slice(0, 3);
  const activeKeys = new Set(
    sortedActive.map((m) => `${m.starts_at ? m.starts_at.slice(0, 13) : 'na'}|${normKey(m.stage_name).slice(0, 18)}`),
  );
  const endedPool = [
    ...end,
    ...up.filter((m) => isMilestoneEnded(m, nowMs)),
    ...legacy.filter((m) => isMilestoneEnded(m, nowMs)),
  ].filter((m) => {
    const k = `${m.starts_at ? m.starts_at.slice(0, 13) : 'na'}|${normKey(m.stage_name).slice(0, 18)}`;
    return !activeKeys.has(k);
  });
  return { activeMilestones: sortedActive, endedMilestones: dedupeMs(endedPool) };
}

function isSameEventDuplicate(a: UnifiedFeedRow, b: UnifiedFeedRow, meta: FeedProjectMeta): boolean {
  const urlA = a.evidence_url ? a.evidence_url.trim().toLowerCase().replace(/\/+$/, '') : '';
  const urlB = b.evidence_url ? b.evidence_url.trim().toLowerCase().replace(/\/+$/, '') : '';
  if (urlA && urlB && urlA === urlB) return true;

  const coreA = coreComparable(a.summary || a.title, meta);
  const coreB = coreComparable(b.summary || b.title, meta);
  if (coreA.length >= 10 && coreB.length >= 10 && coreA.slice(0, 26) === coreB.slice(0, 26)) return true;

  const titleA = a.title ? coreComparable(a.title, meta) : '';
  const titleB = b.title ? coreComparable(b.title, meta) : '';
  if (titleA.length >= 8 && titleB.length >= 8 && titleA.slice(0, 24) === titleB.slice(0, 24)) return true;

  const dayA = (a.occurred_at || '').slice(0, 10);
  const dayB = (b.occurred_at || '').slice(0, 10);
  if (dayA && dayA === dayB) {
    if (coreA.length >= 12 && coreB.length >= 12) {
      const probeLen = Math.min(16, coreA.length, coreB.length);
      if (coreA.includes(coreB.slice(0, probeLen)) || coreB.includes(coreA.slice(0, probeLen))) return true;
    }
    if (titleA.length >= 6 && titleB.length >= 6 && (titleA.includes(titleB) || titleB.includes(titleA))) {
      return true;
    }
  }
  return false;
}

export function canonicalizeUrlForFeedDiff(raw: string | null | undefined): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    for (const k of Array.from(u.searchParams.keys())) {
      const kl = k.toLowerCase();
      if (kl.startsWith('utm_') || ['ref', 'fbclid', 'gclid', 'mc_cid', 'mc_eid', 's', 't'].includes(kl)) {
        u.searchParams.delete(k);
      }
    }
    const qs: Array<[string, string]> = Array.from(u.searchParams.entries())
      .map(([k, v]): [string, string] => [k.toLowerCase(), v.trim().toLowerCase()])
      .sort(([a], [b]) => a.localeCompare(b));
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
    if (!host || !host.includes('.')) return '';
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${pathname}${qs.length ? `?${new URLSearchParams(qs).toString()}` : ''}`;
  } catch {
    return clean
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

/**
 * Display-layer double-insurance deduplicator for `bio_diffs` (URL / bio changes).
 * Normalizes URLs (ignoring http/https, www, trailing slash, case, UTM params, #hash),
 * drops no-op URL diffs, and collapses duplicate pairs keeping the latest entry.
 */
export function dedupeInspectorBioDiffs(diffs: ReadonlyArray<ProjectBioDiffItem>): ProjectBioDiffItem[] {
  if (!diffs || diffs.length === 0) return [];
  const sorted = [...diffs].sort((a, b) => (Date.parse(b.detected_at || '') || 0) - (Date.parse(a.detected_at || '') || 0));
  const seen = new Set<string>();
  const out: ProjectBioDiffItem[] = [];
  for (const d of sorted) {
    const field = String(d.field_name || 'bio').trim().toLowerCase();
    const isUrl = /url|domain|link|website/i.test(field);
    const oldNorm = isUrl
      ? canonicalizeUrlForFeedDiff(d.old_value)
      : String(d.old_value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const newNorm = isUrl
      ? canonicalizeUrlForFeedDiff(d.new_value)
      : String(d.new_value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (isUrl && (!newNorm || oldNorm === newNorm)) continue;
    const key = `${isUrl ? 'website' : field}:${oldNorm}->${newNorm}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

export function buildUnifiedInspectorFeed(
  detail: ProjectDetail | null,
  bilingual: (zh?: string | null, en?: string | null) => string,
  pick: (zh: string, en: string) => string,
  item?: ProjectSummary,
): UnifiedFeedRow[] {
  const meta: FeedProjectMeta = {
    handle: (detail?.handle || item?.handle || '').replace(/^@+/, '').trim(),
    displayName: (detail?.display_name || item?.display_name || '').trim(),
  };
  const raw: UnifiedFeedRow[] = [];

  const cleanTitleField = (rawTitle: string): string => {
    const cleaned = scrubFeedCopy(rawTitle, meta);
    if (!cleaned || GENERIC_TITLE_RE.test(cleaned)) return '';
    if (/任务更新[：:]?\s*请再次查看任务$/u.test(cleaned)) return '';
    if (meta.displayName && cleaned.toLowerCase() === meta.displayName.toLowerCase()) return '';
    if (meta.handle && cleaned.replace(/^@+/, '').toLowerCase() === meta.handle.toLowerCase()) return '';
    return cleaned;
  };

  for (const u of detail?.tracking_updates || []) {
    if (!u.was_pushed) continue;
    const title = cleanTitleField(bilingual(u.title_zh, u.title_en));
    const summary = scrubFeedCopy(bilingual(u.summary_zh, u.summary_en), meta);
    if (!title && !summary) continue;
    raw.push({
      id: `tu-${u.id}`,
      kind: 'tracking_change',
      occurred_at: u.occurred_at,
      badge: scrubFeedCopy(bilingual(u.badge_zh, u.badge_en), meta) || pick('项目进展', 'Progress'),
      title,
      summary,
      evidence_url: u.source_url || null,
      was_pushed: true,
    });
  }

  for (const sig of detail?.signal_timeline || []) {
    const rawTitle = bilingual(sig.title_zh, sig.title_en);
    const rawSummary = bilingual(sig.summary_zh, sig.summary_en);
    if (isEchoNoise(rawSummary || rawTitle) || isEchoNoise(rawTitle)) continue;
    const title = cleanTitleField(rawTitle);
    const summary = scrubFeedCopy(rawSummary, meta);
    if (!title && !summary) continue;
    raw.push({
      id: `sig-${sig.id}`,
      kind: 'official',
      occurred_at: sig.occurred_at,
      badge: bilingual(sig.signal_type_zh, sig.signal_type_en) || pick('官方进展', 'Official'),
      certainty: sig.certainty,
      title,
      summary,
      raw_text: sig.raw_text,
      parent_context_text: sig.parent_context_text,
      evidence_url: sig.evidence_url,
    });
  }

  for (const ru of detail?.campaign?.recent_updates || []) {
    if (isEchoNoise(ru.summary || ru.title) || isEchoNoise(ru.title)) continue;
    const title = cleanTitleField(ru.title);
    const summary = scrubFeedCopy(ru.summary, meta);
    if (!title && !summary) continue;
    raw.push({
      id: `ru-${ru.id}`, kind: 'official', occurred_at: ru.occurred_at, badge: pick('官方进展', 'Official'),
      certainty: (ru.certainty as SignalCertainty) || undefined, title, summary,
      evidence_url: ru.source_url || null, is_new: ru.is_new,
    });
  }

  const deduped: UnifiedFeedRow[] = [];
  for (const row of raw) {
    const idx = deduped.findIndex((cur) => isSameEventDuplicate(cur, row, meta));
    if (idx !== -1) {
      const cur = deduped[idx];
      deduped[idx] = {
        ...cur, title: cur.title || row.title,
        summary: row.summary.length > cur.summary.length ? row.summary : cur.summary,
        raw_text: cur.raw_text || row.raw_text, parent_context_text: cur.parent_context_text || row.parent_context_text,
        evidence_url: cur.evidence_url || row.evidence_url, is_new: cur.is_new || row.is_new,
      };
    } else {
      deduped.push(row);
    }
  }
  return deduped.sort((a, b) => (Date.parse(b.occurred_at || '') || 0) - (Date.parse(a.occurred_at || '') || 0));
}
