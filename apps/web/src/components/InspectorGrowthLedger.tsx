import { ArrowUpRight, CalendarClock } from 'lucide-react';
import { formatRelativeTime, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { GrowthLedgerEntryDto, UpcomingInferredItemDto } from '../types/api';

function formatShortDate(iso?: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function UpcomingInferredBlock({ items }: { items: UpcomingInferredItemDto[] }) {
  const { pick, bilingual } = useI18n();
  if (!items || items.length === 0) return null;

  return (
    <div data-testid="upcoming-inferred-block" className="space-y-1.5 pb-3 mb-2 border-b border-[var(--border-soft)]">
      <div className="text-[11px] font-semibold text-[var(--muted)] flex items-center gap-1.5">
        <CalendarClock size={11.5} className="text-[var(--brand)]" />
        <span>{pick('即将到来（AI 推算日期）', 'Upcoming (Inferred Dates)')}</span>
      </div>
      {items.map((u) => {
        const href = safeExternalUrl(u.source_url);
        return (
          <div
            key={u.id}
            className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 px-3 py-2 flex items-center justify-between gap-2.5 text-xs"
          >
            <div className="min-w-0 flex items-center gap-2 flex-wrap">
              <span className="rounded bg-[var(--brand-soft)] text-[var(--brand)] px-1.5 py-0.5 text-[10.5px] font-semibold mono-num shrink-0">
                {bilingual(u.date_label_zh, u.date_label_en)}
              </span>
              <span className="text-[var(--ink)] font-medium truncate max-w-[260px] sm:max-w-[340px]">
                {bilingual(u.title_zh, u.title_en)}
              </span>
            </div>
            {href && (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--muted)] hover:text-[var(--brand)] ar-ease"
              >
                <span>{pick('原帖', 'Post')}</span>
                <ArrowUpRight size={11} />
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function InspectorGrowthLedger({ entries }: { entries: GrowthLedgerEntryDto[] }) {
  const { lang, pick, bilingual } = useI18n();
  if (!entries || entries.length === 0) {
    return (
      <div className="py-12 text-center text-xs text-[var(--muted)]">
        {pick('暂无资料变动或粉丝成长里程碑记录，系统将持续自动采样。', 'No profile changes or follower milestones recorded yet.')}
      </div>
    );
  }

  return (
    <div data-testid="inspector-growth-ledger" className="space-y-1">
      <div className="text-[11.5px] text-[var(--muted)] pb-2">
        {pick('红点代表官网、置顶或简介等强资料变动，与粉丝成长节点按时间倒序汇总。', 'Red dots highlight strong profile/website/pinned changes interleaved with follower milestones.')}
      </div>
      <div className="divide-y divide-[var(--border-soft)] rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] overflow-hidden">
        {entries.map((e) => {
          const isProfile = e.kind === 'profile_change';
          const dateLabel = formatShortDate(e.occurred_at);
          return (
            <div key={e.id} className="px-3.5 py-2.5 flex items-start gap-2.5 text-xs hover:bg-[var(--hover)]/50 ar-ease">
              <span
                className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${
                  isProfile && e.is_strong
                    ? 'bg-[var(--rose)]'
                    : e.is_strong
                      ? 'bg-[var(--green)]'
                      : 'bg-[var(--muted-2)]'
                }`}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold leading-none ${
                        isProfile
                          ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
                          : 'bg-[var(--surface-sub)] text-[var(--ink-2)]'
                      }`}
                    >
                      {bilingual(e.label_zh, e.label_en)}
                    </span>
                    <span className="text-[11px] text-[var(--muted)] mono-num">{dateLabel}</span>
                  </div>
                  <span className="text-[10.5px] text-[var(--muted)] mono-num shrink-0">
                    {formatRelativeTime(e.occurred_at, lang)}
                  </span>
                </div>

                {isProfile && (e.old_value || e.new_value) ? (
                  <div className="rounded-lg bg-[var(--surface-sub)] px-2.5 py-1.5 text-[11.5px] mono-num space-y-0.5">
                    {e.old_value && (
                      <div className="text-[var(--muted)] line-through break-all">{e.old_value}</div>
                    )}
                    <div className="text-[var(--ink)] font-medium break-all">
                      → {e.new_value || pick('（已清空）', '(cleared)')}
                    </div>
                  </div>
                ) : (
                  <div className="text-[12.5px] font-medium text-[var(--ink)] mono-num">
                    {bilingual(e.detail_zh, e.detail_en)}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
