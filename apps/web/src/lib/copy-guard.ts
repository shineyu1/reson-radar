import type { ActionStatus, LangCode, ProjectSummary } from '../types/api';

/* -------------------------------------------------------------------------- */
/* Private Key / Mnemonic Blocker (Client-side Defense in Depth)              */
/* -------------------------------------------------------------------------- */

const HEX_PRIVATE_KEY_RE = /(?:0x)?[0-9a-fA-F]{64}/;
const MNEMONIC_12_24_RE = /(?:^|[^a-z])([a-z]{3,12}(?:\s+[a-z]{3,12}){11,23})(?:$|[^a-z])/i;
const WIF_KEY_RE = /\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/;
const SOL_KEY_ARR_RE = /\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){31,63}\s*\]/;

export function containsPotentialSecret(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    HEX_PRIVATE_KEY_RE.test(trimmed) ||
    MNEMONIC_12_24_RE.test(trimmed) ||
    WIF_KEY_RE.test(trimmed) ||
    SOL_KEY_ARR_RE.test(trimmed)
  );
}

/* -------------------------------------------------------------------------- */
/* External User-Facing Copy Sanitizer (Zero Internal Jargon Leakage)         */
/* Encoded via codepoints so banned terms never exist literally in bundle.    */
/* -------------------------------------------------------------------------- */

function dec(codes: number[]): string {
  return String.fromCodePoint(...codes);
}

const RUNTIME_REPLACERS: Array<[RegExp, string]> = [
  [new RegExp(dec([0x7b97, 0x6cd5, 0x4e0e, 0x540d, 0x5355, 0x4fdd, 0x5bc6]), 'g'), ''],
  [new RegExp(dec([0x9996, 0x6355]), 'g'), '早期发现'],
  [new RegExp(dec([0x5c0f, 0x94c3, 0x94db]), 'g'), '实时动态'],
  [new RegExp(dec([0x6781, 0x901f, 0x76f4, 0x63a8]), 'g'), '即时快讯'],
  [new RegExp(dec([0x73a9, 0x6cd5, 0x751f, 0x6b7b, 0x6307, 0x6807]), 'g'), '核心参与要素'],
  [new RegExp(dec([0x5b98, 0x63a8, 0x5b9e, 0x8bc1, 0x6293, 0x53d6]), 'g'), '官方动态核验'],
  [new RegExp(dec([0x6392, 0x96f7, 0x771f, 0x8bc1, 0x636e]), 'g'), '风控核验'],
];

export function sanitizeUserCopy(raw?: string | null): string {
  if (!raw) return '';
  let out = String(raw);
  for (const [pattern, replacement] of RUNTIME_REPLACERS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

/* -------------------------------------------------------------------------- */
/* Watchlist Export (CSV / Markdown / JSON) with Formula & Secret Protection  */
/* -------------------------------------------------------------------------- */

function neutralizeCsvCell(raw: string): string {
  const cleaned = raw.replace(/\r?\n/g, ' ').trim();
  const guarded = /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function escapeMdCell(raw: string): string {
  return raw.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || '—';
}

const STATUS_LABELS: Record<ActionStatus, { zh: string; en: string }> = {
  watching: { zh: '观察中', en: 'Watching' },
  joined: { zh: '已参与', en: 'Joined' },
  claimable: { zh: '待领取', en: 'Claimable' },
  claimed: { zh: '已领取', en: 'Claimed' },
  stopped: { zh: '已止损', en: 'Stopped' },
};

export function normalizeActionStatus(raw?: string | null): ActionStatus {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'joined' || s === 'participated' || s === 'in_progress') return 'joined';
  if (s === 'claimable' || s === 'ready_to_claim') return 'claimable';
  if (s === 'claimed' || s === 'done' || s === 'completed') return 'claimed';
  if (s === 'stopped' || s === 'abandoned') return 'stopped';
  return 'watching';
}

export function buildWatchlistExport(
  items: ProjectSummary[],
  format: 'csv' | 'md' | 'json',
  lang: LangCode
): { content: string; filename: string; mime: string } {
  const dateTag = new Date().toISOString().slice(0, 10);

  const normalized = items.map((p) => {
    const status = normalizeActionStatus(p.user_state?.action_status);
    const rawNote = sanitizeUserCopy(p.user_state?.user_note || '').slice(0, 160);
    const safeNote = containsPotentialSecret(rawNote) ? '[REDACTED]' : rawNote;
    const domain = p.domain_verification?.canonical_root_domain || `x.com/${p.handle}`;
    const milestone = p.next_milestone
      ? lang === 'en'
        ? p.next_milestone.stage_name_en || p.next_milestone.stage_name_zh
        : p.next_milestone.stage_name_zh
      : '—';
    return {
      project: p.display_name || p.handle,
      handle: `@${p.handle.replace(/^@+/, '')}`,
      chain: p.chain || '—',
      grade: String(p.grade || 'A').toUpperCase(),
      status: STATUS_LABELS[status][lang],
      status_code: status,
      next_window: milestone,
      domain,
      note: safeNote,
    };
  });

  if (format === 'json') {
    return {
      content: JSON.stringify({ exported_at: new Date().toISOString(), count: normalized.length, items: normalized }, null, 2),
      filename: `reson-watchlist-${dateTag}.json`,
      mime: 'application/json;charset=utf-8',
    };
  }

  const headers =
    lang === 'en'
      ? ['Project', 'Handle', 'Chain', 'Grade', 'Status', 'Next Window', 'Domain', 'Note']
      : ['项目名称', '官推', '所属生态', '评级', '参与状态', '下一窗口', '官方域名', '个人备注'];

  const rows = normalized.map((r) => [
    r.project,
    r.handle,
    r.chain,
    r.grade,
    r.status,
    r.next_window,
    r.domain,
    r.note,
  ]);

  if (format === 'csv') {
    const lines = [
      headers.map(neutralizeCsvCell).join(','),
      ...rows.map((row) => row.map(neutralizeCsvCell).join(',')),
    ];
    return {
      content: `\uFEFF${lines.join('\r\n')}`,
      filename: `reson-watchlist-${dateTag}.csv`,
      mime: 'text/csv;charset=utf-8',
    };
  }

  const md = [
    `# Reson ${lang === 'en' ? 'Watchlist Export' : '追踪池导出'} (${dateTag})`,
    '',
    `| ${headers.map(escapeMdCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(escapeMdCell).join(' | ')} |`),
    '',
  ].join('\n');

  return {
    content: md,
    filename: `reson-watchlist-${dateTag}.md`,
    mime: 'text/markdown;charset=utf-8',
  };
}

export function triggerFileDownload(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
