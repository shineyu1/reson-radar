import type { LangCode, MilestoneItem } from '../types/api';

const ZH_DAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const EN_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function formatHumanCountdown(remainingMs: number, lang: LangCode = 'zh'): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return lang === 'en' ? 'Live now' : '已到达';
  const totalMin = Math.floor(remainingMs / 60_000);
  const totalHr = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (totalHr < 1) {
    const m = Math.max(1, totalMin);
    return lang === 'en' ? `${m}m left` : `剩 ${m}分`;
  }
  if (totalHr < 24) return lang === 'en' ? `${totalHr}h ${mins}m left` : `剩 ${totalHr}小时${mins}分`;
  const days = Math.floor(totalHr / 24);
  const hrs = totalHr % 24;
  if (totalHr <= 72) {
    if (lang === 'en') return hrs > 0 ? `${days}d ${hrs}h left` : `${days}d left`;
    return hrs > 0 ? `剩 ${days}天${hrs}小时` : `剩 ${days}天`;
  }
  return lang === 'en' ? `${days}d left` : `剩 ${days}天`;
}

export function getLocalDayKey(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDayGroupLabel(iso: string, lang: LangCode = 'zh'): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return lang === 'en' ? 'Upcoming' : '近期排期';
  const now = new Date();
  const todayKey = getLocalDayKey(now.toISOString());
  const tomorrowKey = getLocalDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString());
  const targetKey = getLocalDayKey(iso);
  const prefix =
    targetKey === todayKey
      ? lang === 'en' ? 'Today · ' : '今天 · '
      : targetKey === tomorrowKey
        ? lang === 'en' ? 'Tomorrow · ' : '明天 · '
        : '';
  return lang === 'en'
    ? `${prefix}${EN_MONTHS[d.getMonth()]} ${d.getDate()} · ${EN_DAYS[d.getDay()]}`
    : `${prefix}${d.getMonth() + 1}月${d.getDate()}日 · ${ZH_DAYS[d.getDay()]}`;
}

function toIcsUtc(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function escIcs(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

export function exportMilestonesToIcs(items: MilestoneItem[], filename = 'reson-calendar.ics'): number {
  const events: string[] = [];
  const stamp = toIcsUtc(Date.now());
  for (const m of items) {
    if (m.locked) continue;
    const rawStart = m.effective_at || m.starts_at || m.ends_at;
    const startMs = rawStart ? Date.parse(rawStart) : NaN;
    if (!Number.isFinite(startMs)) continue;
    const endParsed = m.ends_at ? Date.parse(m.ends_at) : NaN;
    const endMs = Number.isFinite(endParsed) && endParsed > startMs ? endParsed : startMs + 3_600_000;
    const proj = m.project_name || (m.handle ? `@${m.handle}` : 'Project');
    const desc = [m.chain ? `Chain: ${m.chain}` : '', m.action_label_zh ? `Type: ${m.action_label_zh}` : '', m.source_url ? `Link: ${m.source_url}` : ''].filter(Boolean).join(' | ');
    events.push([
      'BEGIN:VEVENT',
      `UID:reson-${m.id}@reson.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${toIcsUtc(startMs)}`,
      `DTEND:${toIcsUtc(endMs)}`,
      `SUMMARY:${escIcs(`[Reson] ${proj} — ${m.stage_name_zh}`)}`,
      ...(desc ? [`DESCRIPTION:${escIcs(desc)}`] : []),
      ...(m.source_url && /^https?:\/\//i.test(m.source_url) ? [`URL:${m.source_url}`] : []),
      'END:VEVENT',
    ].join('\r\n'));
  }
  if (events.length === 0) return 0;
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Reson//Action Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...events, 'END:VCALENDAR'].join('\r\n');
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return events.length;
}
