/**
 * Deterministic World Timezone -> Beijing Time (UTC+8) Normalizer.
 * Converts explicit clock times (`13:00 UTC`, `8pm EST`, `10:30 AM PST`, `GMT`, `EDT`, `PDT`,
 * `CET`, `CEST`, `KST`, `JST`, `SGT`, `HKT`, plus ISO UTC timestamps) to 北京时间 (UTC+8),
 * and annotates ambiguous/unconverted timezone tokens so no raw world timezone goes unlabeled.
 * Strictly idempotent: running twice produces identical output.
 */

const TZ_OFFSET_HOURS: Readonly<Record<string, number>> = Object.freeze({
  UTC: 0,
  GMT: 0,
  EST: -5,
  EDT: -4,
  PST: -8,
  PDT: -7,
  CET: 1,
  CEST: 2,
  KST: 9,
  JST: 9,
  SGT: 8,
  HKT: 8,
});

const KNOWN_TZ_GROUP = Object.keys(TZ_OFFSET_HOURS).join('|');
const AMBIGUOUS_TZ_GROUP = 'CST|ET|PT|CT|MT|BST|IST|AST|MST|MDT|CDT';

// Matches ISO UTC strings like `2026-11-27T13:00:00Z` or `2026-11-27T13:00:00.000Z`
const ISO_UTC_RE = /\b(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?Z\b/g;

// Matches `13:00 UTC`, `11:30 AM PST`, `8pm EST`, `8:00 PM EDT`, `14:00 KST`
const EXPLICIT_TIME_TZ_RE = new RegExp(
  `\\b(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?\\s*(${KNOWN_TZ_GROUP})\\b`,
  'gi',
);

// Matches ambiguous/unconverted timezone mentions like `9:00 PM ET` or `10:00 CST`
const AMBIGUOUS_TIME_TZ_RE = new RegExp(
  `\\b(\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?\\s*(?:${AMBIGUOUS_TZ_GROUP}))\\b`,
  'gi',
);

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isAlreadyAnnotated(source: string, matchStart: number): boolean {
  const before = source.slice(Math.max(0, matchStart - 36), matchStart);
  return /UTC\+8,\s*原[^)]*$|原\s*(?:\d{4}-\d{2}-\d{2}\s+)?$|原时区\s*$/i.test(before);
}

/**
 * Formats an ISO timestamp string (e.g. `2026-11-27T13:00:00.000Z`) directly into
 * `YYYY-MM-DD HH:mm 北京时间 (UTC+8)`. Returns empty string if invalid.
 */
export function formatIsoToUtc8Label(rawIso: string | null | undefined): string {
  const s = String(rawIso || '').trim();
  if (!s) return '';
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return normalizeTimezonesToUtc8(s);
  const bj = new Date(ms + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const mo = pad2(bj.getUTCMonth() + 1);
  const d = pad2(bj.getUTCDate());
  const h = pad2(bj.getUTCHours());
  const mi = pad2(bj.getUTCMinutes());
  return `${y}-${mo}-${d} ${h}:${mi} 北京时间 (UTC+8)`;
}

function convertClockToUtc8(
  hourRaw: number,
  minRaw: number,
  meridiem: string,
  tzUpper: string,
): { dayPrefix: string; hhmm: string } | null {
  if (!Number.isInteger(hourRaw) || !Number.isInteger(minRaw) || minRaw < 0 || minRaw > 59) return null;
  const offset = TZ_OFFSET_HOURS[tzUpper];
  if (offset === undefined) return null;

  let hour24 = hourRaw;
  const mer = meridiem.toLowerCase();
  if (mer === 'pm') {
    if (hourRaw < 1 || hourRaw > 12) return null;
    hour24 = hourRaw === 12 ? 12 : hourRaw + 12;
  } else if (mer === 'am') {
    if (hourRaw < 1 || hourRaw > 12) return null;
    hour24 = hourRaw === 12 ? 0 : hourRaw;
  } else if (hourRaw < 0 || hourRaw > 23) {
    return null;
  }

  const bjTotalMins = hour24 * 60 + minRaw - offset * 60 + 8 * 60;
  const dayShift = Math.floor(bjTotalMins / 1440);
  const normMins = ((bjTotalMins % 1440) + 1440) % 1440;
  const hhmm = `${pad2(Math.floor(normMins / 60))}:${pad2(normMins % 60)}`;
  const dayPrefix = dayShift > 0 ? '次日 ' : dayShift < 0 ? '前一日 ' : '';
  return { dayPrefix, hhmm };
}

/**
 * Converts explicit world timezones in `text` to 北京时间 (UTC+8) and explicitly annotates
 * ambiguous timezones. Preserves original token in parentheses for full auditability.
 */
export function normalizeTimezonesToUtc8(text: string): string {
  const input = String(text ?? '');
  if (!input) return '';

  // 1. Convert full ISO UTC timestamps (e.g., `2026-11-27T13:00:00.000Z`)
  let out = input.replace(ISO_UTC_RE, (full, _datePart, _h, _m, offsetIndex: number, src: string) => {
    if (isAlreadyAnnotated(src, offsetIndex)) return full;
    const ms = Date.parse(full);
    if (!Number.isFinite(ms)) return full;
    const bj = new Date(ms + 8 * 3600 * 1000);
    const bjStr = `${bj.getUTCFullYear()}-${pad2(bj.getUTCMonth() + 1)}-${pad2(bj.getUTCDate())} ${pad2(bj.getUTCHours())}:${pad2(bj.getUTCMinutes())}`;
    const origShort = `${full.slice(0, 10)} ${full.slice(11, 16)} UTC`;
    return `北京时间 ${bjStr} (UTC+8, 原 ${origShort})`;
  });

  // 2. Convert explicit clock + known timezone (e.g., `13:00 UTC`, `8pm EST`, `10:30 AM PST`)
  out = out.replace(
    EXPLICIT_TIME_TZ_RE,
    (full, hStr: string, mStr: string | undefined, mer: string | undefined, tz: string, offsetIndex: number, src: string) => {
      if (isAlreadyAnnotated(src, offsetIndex)) return full;
      // Require either `:MM` or `am/pm` so bare numbers like `5 UTC` are not misconverted
      if (mStr === undefined && !mer) return full;
      const converted = convertClockToUtc8(Number(hStr), mStr ? Number(mStr) : 0, mer || '', tz.toUpperCase());
      if (!converted) return full;
      return `北京时间 ${converted.dayPrefix}${converted.hhmm} (UTC+8, 原 ${full.trim()})`;
    },
  );

  // 3. Explicitly annotate ambiguous/unconverted timezones so no world timezone goes unlabeled
  out = out.replace(AMBIGUOUS_TIME_TZ_RE, (full, _grp: string, offsetIndex: number, src: string) => {
    if (isAlreadyAnnotated(src, offsetIndex)) return full;
    const after = src.slice(offsetIndex + full.length, offsetIndex + full.length + 24);
    if (/^\s*[（(]\s*原时区/.test(after)) return full;
    return `${full.trim()}（原时区未自动换算，请核对北京时间 UTC+8）`;
  });

  return out;
}
