import { classifyInterception } from '../lib/reson-v21-helpers';
import type { ProjectSummary, RejectionCategory } from '../types/api';

export type ReasonFilterId = 'all' | 'old_token' | 'no_reward' | 'inactive' | 'risk';

export const REASON_FILTERS: Array<{
  id: ReasonFilterId;
  label: string;
  categories?: RejectionCategory[];
}> = [
  { id: 'all', label: '全部原因' },
  { id: 'old_token', label: '老盘 · 已发币', categories: ['post_tge_old'] },
  { id: 'no_reward', label: '无回报 · 噪音', categories: ['no_retail_reward', 'non_crypto_noise'] },
  { id: 'inactive', label: '停更 · 低活', categories: ['inactive_stale'] },
  { id: 'risk', label: '改名 · 风险', categories: ['risk_sybil_shell'] },
];

export function extractInterceptionInfo(item: ProjectSummary) {
  return classifyInterception(item);
}

export function extractInterceptionReason(item: ProjectSummary): string {
  return classifyInterception(item).subtitleText;
}

export function matchesReasonFilter(item: ProjectSummary, filterId: ReasonFilterId): boolean {
  if (filterId === 'all') return true;
  const rule = REASON_FILTERS.find((r) => r.id === filterId);
  if (!rule?.categories?.length) return true;
  const { category } = classifyInterception(item);
  return rule.categories.includes(category);
}

export function interceptionBadgeClass(category: RejectionCategory): string {
  switch (category) {
    case 'post_tge_old':
      return 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)]';
    case 'risk_sybil_shell':
      return 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]';
    case 'inactive_stale':
      return 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';
    case 'non_crypto_noise':
    case 'no_retail_reward':
    default:
      return 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]';
  }
}
