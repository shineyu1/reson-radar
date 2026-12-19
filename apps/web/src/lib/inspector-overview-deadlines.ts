import type { LangCode } from '../types/api';

const BANNED_UI_EMOJI_RE = /[\u{1F525}\u{1F331}\u{2705}\u{26A0}\u{FE0F}\u{1F6AB}\u{1F4C5}\u{1F514}\u{1F440}]/gu;

export function sanitizeOverviewText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(BANNED_UI_EMOJI_RE, '')
    .replace(/^(?:\[[^\]]{1,28}\]|【[^】]{1,28}】)\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface FrontendParsedDeadline {
  rawMatch: string;
  deadlineMs: number;
  iso: string;
  expired: boolean;
  labelZh: string;
  labelEn: string;
}

const EN_MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const EN_MONTH_SHORT = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n: number) => String(n).padStart(2, '0');

function resolveDeadlineParts(
  yearOpt: number | null,
  month: number,
  day: number,
  hourOpt: number | null,
  minOpt: number | null,
  isUtc: boolean,
  nowMs: number,
  rawMatch: string,
): FrontendParsedDeadline | null {
  if (!Number.isFinite(month) || !Number.isFinite(day) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hourOpt !== null && (hourOpt < 0 || hourOpt > 24)) return null;
  if (minOpt !== null && (minOpt < 0 || minOpt > 59)) return null;
  const bjNowYear = new Date(nowMs + 8 * 3_600_000).getUTCFullYear();
  const tz = isUtc ? 'Z' : '+08:00';
  const hh = hourOpt !== null ? (hourOpt === 24 ? 23 : hourOpt) : 23;
  const mm = hourOpt !== null ? (hourOpt === 24 ? 59 : (minOpt ?? 0)) : 59;
  const ss = hourOpt !== null ? '00' : '59';

  const makeMs = (yr: number): number => {
    const ms = Date.parse(`${yr}-${pad2(month)}-${pad2(day)}T${pad2(hh)}:${pad2(mm)}:${ss}${tz}`);
    if (!Number.isFinite(ms)) return NaN;
    const check = new Date(ms + (isUtc ? 0 : 8 * 3_600_000));
    if (check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return NaN;
    return ms;
  };

  let year = yearOpt ?? bjNowYear;
  let ms = makeMs(year);
  if (!Number.isFinite(ms)) return null;
  if (yearOpt === null) {
    const halfYearMs = 180 * 86_400_000;
    if (ms - nowMs > halfYearMs) {
      const prev = makeMs(year - 1);
      if (Number.isFinite(prev)) { year -= 1; ms = prev; }
    } else if (nowMs - ms > halfYearMs) {
      const next = makeMs(year + 1);
      if (Number.isFinite(next)) { year += 1; ms = next; }
    }
  }
  const timePart = hourOpt !== null ? ` ${pad2(hourOpt)}:${pad2(minOpt ?? 0)}` : '';
  const tzPart = isUtc && hourOpt !== null ? ' UTC' : '';
  return {
    rawMatch,
    deadlineMs: ms,
    iso: new Date(ms).toISOString(),
    expired: ms <= nowMs,
    labelZh: `${month}月${day}日${timePart}${tzPart}`,
    labelEn: `${EN_MONTH_SHORT[month]} ${day}${timePart}${tzPart}`,
  };
}

const ZH_SUFFIX_DEADLINE_RE =
  /(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日?|[./-]\s*(\d{1,2})(?!\s*[./-]\s*\d))\s*(?:[（(][^）)]{0,14}[）)])?\s*(?:(UTC|GMT|BJ|北京时间)\s*)?(?:(\d{1,2})\s*[:：]\s*(\d{2})\s*(UTC|GMT|UTC\+8|BJ|北京时间)?)?\s*(?:之前|前(?!\s*\d+\s*(?:名|位|个|份|万|千|k|K|%))|截止|结束|停铸|关闭|到期)/gi;

const ZH_PREFIX_DEADLINE_RE =
  /(?:截止(?:时间|日期|至)?|结束(?:时间|于)?|有效期至|截至)\s*[:：]?\s*(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日?|[./-]\s*(\d{1,2})(?!\s*[./-]\s*\d))\s*(?:[（(][^）)]{0,14}[）)])?\s*(?:(UTC|GMT|BJ|北京时间)\s*)?(?:(\d{1,2})\s*[:：]\s*(\d{2})\s*(UTC|GMT|UTC\+8|BJ|北京时间)?)?/gi;

const STATS_AS_OF_FOLLOW_RE = /^\s*(?:已有|累计|达成|突破|共|超过|总计|约|TVL|用户|粉丝|交易量|地址)/i;

const EN_DEADLINE_RE =
  /\b(?:before|by|until|ends?(?:\s+on|\s+at)?|closes?(?:\s+on|\s+at)?|deadline\s*:?)\s+(?:(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?|(\d{4})-(\d{1,2})-(\d{1,2}))(?:\s*,?\s*(?:at\s+)?(\d{1,2}):(\d{2})\s*(UTC|GMT|UTC\+8|BJ)?)?/gi;

export function extractFrontendTextDeadlines(rawText: string, nowMs = Date.now()): FrontendParsedDeadline[] {
  const s = String(rawText || '');
  if (!s.trim()) return [];
  const results: FrontendParsedDeadline[] = [];
  const seen = new Set<string>();
  const push = (d: FrontendParsedDeadline | null) => {
    if (!d) return;
    const k = `${d.deadlineMs}:${d.rawMatch}`;
    if (seen.has(k)) return;
    seen.add(k);
    results.push(d);
  };

  for (const m of s.matchAll(ZH_SUFFIX_DEADLINE_RE)) {
    const tzRaw = String(m[5] || m[8] || '').toUpperCase();
    push(
      resolveDeadlineParts(
        m[1] ? Number(m[1]) : null,
        Number(m[2]),
        Number(m[3] || m[4]),
        m[6] !== undefined ? Number(m[6]) : null,
        m[7] !== undefined ? Number(m[7]) : null,
        tzRaw === 'UTC' || tzRaw === 'GMT',
        nowMs,
        m[0].trim(),
      ),
    );
  }
  for (const m of s.matchAll(ZH_PREFIX_DEADLINE_RE)) {
    const endIdx = (m.index ?? 0) + m[0].length;
    if (m[0].startsWith('截至') && STATS_AS_OF_FOLLOW_RE.test(s.slice(endIdx, endIdx + 16))) continue;
    const tzRaw = String(m[5] || m[8] || '').toUpperCase();
    push(
      resolveDeadlineParts(
        m[1] ? Number(m[1]) : null,
        Number(m[2]),
        Number(m[3] || m[4]),
        m[6] !== undefined ? Number(m[6]) : null,
        m[7] !== undefined ? Number(m[7]) : null,
        tzRaw === 'UTC' || tzRaw === 'GMT',
        nowMs,
        m[0].trim(),
      ),
    );
  }
  for (const m of s.matchAll(EN_DEADLINE_RE)) {
    let yr: number | null = null;
    let mo = NaN;
    let dy = NaN;
    if (m[1]) {
      mo = EN_MONTHS[m[1].toLowerCase()] ?? NaN;
      dy = Number(m[2]);
      yr = m[3] ? Number(m[3]) : null;
    } else if (m[4]) {
      yr = Number(m[4]);
      mo = Number(m[5]);
      dy = Number(m[6]);
    }
    const tzRaw = String(m[9] || '').toUpperCase();
    push(
      resolveDeadlineParts(
        yr,
        mo,
        dy,
        m[7] !== undefined ? Number(m[7]) : null,
        m[8] !== undefined ? Number(m[8]) : null,
        tzRaw !== 'UTC+8' && tzRaw !== 'BJ',
        nowMs,
        m[0].trim(),
      ),
    );
  }
  return results.sort((a, b) => b.deadlineMs - a.deadlineMs);
}

export function isFrontendMilestoneExpired(
  ms: { status?: string | null; starts_at?: string | null; ends_at?: string | null; stage_name?: string | null; stage_name_zh?: string | null; time_label?: string | null },
  nowMs = Date.now(),
): boolean {
  const st = String(ms.status || '').trim().toLowerCase();
  if (st === 'ended' || st === 'cancelled') return true;
  const endMs = ms.ends_at ? Date.parse(ms.ends_at) : NaN;
  if (Number.isFinite(endMs) && endMs <= nowMs) return true;
  if (!Number.isFinite(endMs)) {
    const startMs = ms.starts_at ? Date.parse(ms.starts_at) : NaN;
    if (!Number.isFinite(startMs) || startMs <= nowMs) {
      const txt = `${ms.stage_name || ms.stage_name_zh || ''} ${ms.time_label || ''}`.trim();
      const dls = extractFrontendTextDeadlines(txt, nowMs);
      const relevantDls = Number.isFinite(startMs) ? dls.filter((d) => d.deadlineMs >= startMs) : dls;
      if (relevantDls.length > 0 && relevantDls.every((d) => d.expired)) return true;
    }
  }
  return false;
}

const ALREADY_ENDED_NOTICE_RE = /(?:前期活动|该活动|活动|节点|窗口).{0,6}已于|\b(?:previous\s+campaign|campaign|stage)\s+ended\s+on\b/i;

export function stripFrontendExpiredClauses(
  rawText: string,
  nowMs = Date.now(),
  lang: LangCode = 'zh',
): { cleaned: string; strippedCount: number; latestExpired: FrontendParsedDeadline | null } {
  const clean = sanitizeOverviewText(rawText);
  if (!clean || ALREADY_ENDED_NOTICE_RE.test(clean)) return { cleaned: clean, strippedCount: 0, latestExpired: null };
  const allDls = extractFrontendTextDeadlines(clean, nowMs);
  const expiredList = allDls.filter((d) => d.expired);
  if (expiredList.length === 0) return { cleaned: clean, strippedCount: 0, latestExpired: null };

  const sepRe = lang === 'en' ? /(?<=[.!?;])\s+|\n+|,\s+(?=(?:before|by|until|ends?|closes?|deadline)\b)/i : /[。！？!?\n；;]+/;
  const segments = clean.split(sepRe).map((s) => s.trim()).filter(Boolean);
  const kept: string[] = [];
  let strippedCount = 0;

  for (const seg of segments) {
    const segDls = extractFrontendTextDeadlines(seg, nowMs);
    if (segDls.some((d) => d.expired) && !segDls.some((d) => !d.expired)) {
      if (lang !== 'en' && /[，,]/.test(seg)) {
        const subs = seg.split(/[，,]+/).map((c) => c.trim()).filter(Boolean);
        const keptSubs = subs.filter((c) => {
          const cDls = extractFrontendTextDeadlines(c, nowMs);
          if (cDls.some((d) => d.expired) && !cDls.some((d) => !d.expired)) {
            strippedCount += 1;
            return false;
          }
          return true;
        });
        if (keptSubs.length > 0) kept.push(keptSubs.join('，'));
      } else {
        strippedCount += 1;
      }
    } else {
      kept.push(seg);
    }
  }

  const joined = kept
    .map((s) => s.replace(/[，,；;。.\s]+$/, ''))
    .filter(Boolean)
    .join(lang === 'en' ? '. ' : '。');

  return {
    cleaned: joined,
    strippedCount,
    latestExpired: expiredList[0] ?? null,
  };
}
