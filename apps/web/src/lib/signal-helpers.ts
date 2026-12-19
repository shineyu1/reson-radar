import { sanitizeUserCopy } from './copy-guard';
import { asArr, asNum, asStr, type AnyRec } from './adapters-domain';
import type {
  LangCode,
  ProjectLatestSignal,
  SignalCertainty,
  SignalEventItem,
  SignalPoolCounts,
  SignalPoolResponse,
} from '../types/api';

const VALID_CERTAINTIES = new Set<SignalCertainty>([
  'security_alert',
  'confirmed_actionable',
  'uncertain_teaser',
  'routine_engagement',
  'noise',
]);

export function normalizeCertainty(raw: unknown): SignalCertainty | undefined {
  const val = asStr(raw).toLowerCase() as SignalCertainty;
  return VALID_CERTAINTIES.has(val) ? val : undefined;
}

export function getCertaintyMeta(certainty: SignalCertainty | undefined, lang: LangCode) {
  switch (certainty) {
    case 'security_alert':
      return {
        label: lang === 'en' ? 'Risk Alert' : '风险提醒',
        cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]',
      };
    case 'confirmed_actionable':
      return {
        label: lang === 'en' ? 'Official Update' : '官方进展',
        cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]',
      };
    case 'uncertain_teaser':
      return {
        label: lang === 'en' ? 'Routine' : '常规动态',
        cls: 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]',
      };
    case 'routine_engagement':
      return {
        label: lang === 'en' ? 'Routine' : '常规动态',
        cls: 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]',
      };
    case 'noise':
      return {
        label: lang === 'en' ? 'Filtered Noise' : '已过滤噪音',
        cls: 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted-2)]',
      };
    default:
      return null;
  }
}

export function getPoolStatusMeta(
  poolStatus: string | undefined,
  translationQuality: string | undefined,
  lang: LangCode
) {
  const st = (poolStatus || '').toLowerCase();
  const tq = (translationQuality || '').toLowerCase();
  if (st === 'pending_retranslate' || tq === 'degraded' || tq === 'raw_fallback') {
    return {
      label: lang === 'en' ? 'Pending Translation' : '待翻译',
      cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
    };
  }
  if (st === 'pushed') {
    return {
      label: lang === 'en' ? 'Notified' : '已推送',
      cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]',
    };
  }
  if (st === 'held_in_pool') {
    return {
      label: lang === 'en' ? 'Watching' : '观察中',
      cls: 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]',
    };
  }
  if (st === 'dismissed') {
    return {
      label: lang === 'en' ? 'Dismissed' : '已忽略',
      cls: 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted-2)]',
    };
  }
  if (st === 'suppressed') {
    return {
      label: lang === 'en' ? 'Deferred' : '暂缓提醒',
      cls: 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]',
    };
  }
  return null;
}

export function sanitizeRawTweetText(raw?: string | null): string | null {
  if (!raw) return null;
  let txt = raw.trim();
  if (!txt) return null;
  if (/^\[Milestone[^\]]*\]/i.test(txt) || /\|\s*starts_at=/i.test(txt)) {
    txt = txt
      .replace(/^\[Milestone[^\]]*\]\s*/i, '')
      .replace(/\s*\|\s*(?:starts_at|ends_at|status|stage|source|kind)=[^|]*/gi, '')
      .trim();
    if (!txt || /^starts_at=/i.test(txt)) return null;
  }
  return txt || null;
}

export function adaptLatestSignal(raw: unknown): ProjectLatestSignal | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as AnyRec;
  const summaryZh = sanitizeUserCopy(asStr(s.summary_zh || s.title_zh));
  const summaryEn = sanitizeUserCopy(asStr(s.summary_en || s.title_en)) || null;
  if (!summaryZh && !summaryEn) return null;
  return {
    id: String(s.id || 'sig'),
    title_zh: sanitizeUserCopy(asStr(s.title_zh)) || null,
    title_en: sanitizeUserCopy(asStr(s.title_en)) || null,
    summary_zh: summaryZh,
    summary_en: summaryEn,
    occurred_at: asStr(s.occurred_at || s.event_occurred_at),
    source_url: asStr(s.source_url || s.action_url) || null,
    certainty: normalizeCertainty(s.certainty),
  };
}

export function adaptSignalEventItem(s: AnyRec, idx = 0): SignalEventItem {
  const certainty = normalizeCertainty(s.certainty);
  const titleZh = sanitizeUserCopy(asStr(s.title_zh));
  const titleEn = sanitizeUserCopy(asStr(s.title_en));
  const summaryZh = sanitizeUserCopy(asStr(s.summary_zh || s.summary || titleZh));
  const summaryEn = sanitizeUserCopy(asStr(s.summary_en || titleEn)) || null;

  return {
    id: String(s.id ?? `sig-${idx}`),
    occurred_at: asStr(s.occurred_at || s.event_occurred_at || s.published_at || s.created_at || s.timestamp),
    sequence_no: asNum(s.sequence_no ?? s.seq) ?? idx + 1,
    certainty,
    pool_status: asStr(s.pool_status) || undefined,
    translation_quality: asStr(s.translation_quality) || undefined,
    signal_type_zh: sanitizeUserCopy(
      asStr(s.signal_type_zh || s.certainty_label_zh || s.type_zh || s.kind || s.type, '项目动态')
    ),
    signal_type_en:
      sanitizeUserCopy(asStr(s.signal_type_en || s.certainty_label_en || s.type_en || s.kind)) || null,
    title_zh: titleZh || null,
    title_en: titleEn || null,
    summary_zh: summaryZh,
    summary_en: summaryEn,
    raw_text: asStr(s.raw_text) || null,
    parent_context_text: asStr(s.parent_context_text) || null,
    push_reason: sanitizeUserCopy(asStr(s.push_reason)) || null,
    evidence_url: asStr(s.evidence_url || s.source_url || s.action_url) || null,
    project_handle: asStr(s.project_handle).replace(/^@+/, '') || undefined,
    project_name: sanitizeUserCopy(asStr(s.project_name)) || undefined,
    project_chain: asStr(s.project_chain) || undefined,
    project_grade: asStr(s.project_grade) ? asStr(s.project_grade).toUpperCase() : undefined,
    project_one_liner_zh: sanitizeUserCopy(asStr(s.project_one_liner_zh)) || undefined,
    author_handle: asStr(s.author_handle).replace(/^@+/, '') || null,
    pushed_at: asStr(s.pushed_at) || null,
  };
}

export function adaptSignalPoolResponse(raw: AnyRec): SignalPoolResponse {
  const items = asArr<AnyRec>(raw.items).map((it, idx) => adaptSignalEventItem(it, idx));
  const c = (raw.counts && typeof raw.counts === 'object' ? raw.counts : {}) as AnyRec;
  const counts: SignalPoolCounts = {
    total: asNum(c.total) ?? items.length,
    security_alert: asNum(c.security_alert) ?? 0,
    confirmed_actionable: asNum(c.confirmed_actionable) ?? 0,
    uncertain_teaser: asNum(c.uncertain_teaser) ?? 0,
    routine_engagement: asNum(c.routine_engagement) ?? 0,
    pushed: asNum(c.pushed) ?? 0,
    held_in_pool: asNum(c.held_in_pool) ?? 0,
  };
  return {
    items,
    counts,
    is_pro: Boolean(raw.is_pro),
  };
}
