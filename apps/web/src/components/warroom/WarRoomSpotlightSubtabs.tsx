import { useState } from 'react';
import { Calendar, ExternalLink, Flame, Lock, Radio } from 'lucide-react';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type {
  SpotlightFeedItemDto,
  SpotlightMilestoneItemDto,
  SpotlightSubsectorStatDto,
} from '../../lib/ecosystem-spotlights-api';

const HEAT_PALETTE = ['#f59e0b', '#7c3aed', '#0ea5e9', '#10b981', '#f43f5e', '#6366f1'];

export function SpotlightSubsectorHeatBar({
  subsectors,
  activeSubsector,
  onSelectSubsector,
}: {
  subsectors: SpotlightSubsectorStatDto[];
  activeSubsector: string;
  onSelectSubsector: (id: string) => void;
}) {
  const { pick, bilingual } = useI18n();
  const activeSegments = subsectors.filter((s) => s.count > 0 && s.heat_share_pct > 0);
  if (activeSegments.length === 0) return null;

  return (
    <div data-testid="spotlight-heat-bar" className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-2)]">
          <Flame size={12.5} className="text-[var(--amber-ink)]" />
          <span>{pick('子协议热度分布（按聪明钱密度 + 7天上新）', 'Sub-Protocol Heat Share (Smart Density + 7d New)')}</span>
        </span>
        {activeSubsector !== 'all' && (
          <button type="button" onClick={() => onSelectSubsector('all')} className="text-[11px] text-[var(--brand)] hover:underline">
            {pick('重置全部细分', 'Show all')}
          </button>
        )}
      </div>

      <div className="h-2.5 w-full rounded-full overflow-hidden flex bg-[var(--border-soft)] gap-0.5">
        {activeSegments.map((seg, i) => {
          const color = HEAT_PALETTE[i % HEAT_PALETTE.length];
          const isSelected = activeSubsector === seg.id;
          const isDimmed = activeSubsector !== 'all' && !isSelected;
          return (
            <button
              key={seg.id}
              type="button"
              onClick={() => onSelectSubsector(isSelected ? 'all' : seg.id)}
              style={{ width: `${Math.max(seg.heat_share_pct, 5)}%`, backgroundColor: color }}
              className={`h-full transition-opacity cursor-pointer ${isDimmed ? 'opacity-30 hover:opacity-70' : 'opacity-90 hover:opacity-100'}`}
              title={`${bilingual(seg.label_zh, seg.label_en)} · ${seg.heat_share_pct}% · ${seg.count} 项目 · ${seg.smart_total} 聪明钱`}
            />
          );
        })}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {activeSegments.map((seg, i) => {
          const color = HEAT_PALETTE[i % HEAT_PALETTE.length];
          const isSelected = activeSubsector === seg.id;
          return (
            <button
              key={seg.id}
              type="button"
              onClick={() => onSelectSubsector(isSelected ? 'all' : seg.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] ar-ease ${
                isSelected
                  ? 'bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] font-semibold'
                  : 'bg-[var(--surface)] border border-[var(--border-soft)] text-[var(--ink-2)] hover:border-[var(--brand-border)]'
              }`}
            >
              <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
              <span>{bilingual(seg.label_zh, seg.label_en)}</span>
              <span className="mono-num font-semibold text-[var(--ink)]">{Math.round(seg.heat_share_pct)}%</span>
              {seg.new_7d_count > 0 && <span className="mono-num text-[10px] text-[var(--green)]">+{seg.new_7d_count}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SpotlightFeedTab({
  items,
  onOpenProject,
  onOpenUpgrade,
}: {
  items: SpotlightFeedItemDto[];
  onOpenProject: (handle: string) => void;
  onOpenUpgrade: () => void;
}) {
  const { lang, pick } = useI18n();
  const [kindFilter, setKindFilter] = useState<'all' | 'official_signal' | 'profile_change' | 'smart_money'>('all');
  const visible = kindFilter === 'all' ? items : items.filter((it) => it.kind === kindFilter);

  const kindLabel = (k: SpotlightFeedItemDto['kind']) => {
    if (k === 'profile_change') return { text: pick('资料变动', 'Bio Diff'), cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)]' };
    if (k === 'smart_money') return { text: pick('聪明钱动向', 'Smart Move'), cls: 'bg-[var(--brand-soft)] text-[var(--brand)]' };
    return { text: pick('官方进展', 'Official'), cls: 'bg-[var(--green-soft)] text-[var(--green)]' };
  };

  return (
    <div data-testid="spotlight-tab-feed" className="space-y-3">
      <div className="px-4 pt-3 flex items-center gap-1.5 flex-wrap">
        {([
          ['all', pick('全部动态', 'All')],
          ['official_signal', pick('官方进展', 'Official')],
          ['profile_change', pick('资料/官网变动', 'Profile Diff')],
          ['smart_money', pick('聪明钱关注', 'Smart Money')],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setKindFilter(id)}
            className={`h-7 px-2.5 rounded-lg text-xs font-medium ar-ease ${
              kindFilter === id
                ? 'bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)]'
                : 'bg-[var(--surface-sub)] text-[var(--ink-2)] hover:bg-[var(--hover)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="p-10 text-center text-xs text-[var(--muted)] space-y-1">
          <Radio size={18} className="mx-auto opacity-50" />
          <div>{pick('近 30 天该生态暂无此类动态，巡检有新信号会自动流进这里。', 'No recent feed items in the last 30d.')}</div>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-soft)]">
          {visible.map((item) => {
            const badge = kindLabel(item.kind);
            const url = !item.locked ? safeExternalUrl(item.source_url) : null;
            return (
              <div
                key={item.id}
                onClick={() => {
                  if (item.locked) { onOpenUpgrade(); return; }
                  if (item.project_handle) onOpenProject(item.project_handle);
                }}
                className="px-4 py-3 hover:bg-[var(--hover)] cursor-pointer flex items-start justify-between gap-3 ar-ease"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${badge.cls}`}>{badge.text}</span>
                    <span className="text-xs font-semibold text-[var(--ink)] inline-flex items-center gap-1">
                      {item.locked && <Lock size={11} className="text-[var(--amber-ink)]" />}
                      {item.display_name}
                    </span>
                    <span className="text-[11px] text-[var(--muted)] mono-num">{formatRelativeTime(item.occurred_at, lang)}</span>
                  </div>
                  <div className="text-[13px] font-medium text-[var(--ink)] leading-snug">{item.title_zh}</div>
                  {item.summary_zh && item.summary_zh !== item.title_zh && (
                    <div className="text-xs text-[var(--muted)] line-clamp-2 leading-relaxed">{item.summary_zh}</div>
                  )}
                </div>
                {url && (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="h-7 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11px] text-[var(--muted)] inline-flex items-center gap-1 shrink-0"
                  >
                    <span>{pick('原文', 'Source')}</span>
                    <ExternalLink size={10.5} />
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SpotlightCalendarTab({
  milestones,
  onOpenProject,
  onOpenUpgrade,
}: {
  milestones: SpotlightMilestoneItemDto[];
  onOpenProject: (handle: string) => void;
  onOpenUpgrade: () => void;
}) {
  const { pick } = useI18n();
  if (milestones.length === 0) {
    return (
      <div data-testid="spotlight-tab-calendar" className="p-10 text-center text-xs text-[var(--muted)] space-y-1">
        <Calendar size={18} className="mx-auto opacity-50" />
        <div>{pick('本生态近期暂无即将到来的测试网 / 空投 / 主网排期。', 'No upcoming milestones scheduled in this ecosystem yet.')}</div>
      </div>
    );
  }

  return (
    <div data-testid="spotlight-tab-calendar" className="divide-y divide-[var(--border-soft)]">
      {milestones.map((m) => {
        const entry = !m.locked ? safeExternalUrl(m.entry_url) : null;
        const statusCls = m.status === 'live'
          ? 'bg-[var(--green-soft)] text-[var(--green)]'
          : m.status === 'upcoming'
            ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
            : 'bg-[var(--surface-sub)] text-[var(--muted)]';
        const statusTxt = m.status === 'live' ? pick('进行中', 'Live') : m.status === 'upcoming' ? pick('即将开启', 'Upcoming') : pick('待定', 'TBA');
        return (
          <div
            key={m.id}
            onClick={() => {
              if (m.locked) { onOpenUpgrade(); return; }
              if (m.project_handle) onOpenProject(m.project_handle);
            }}
            className="px-4 py-3 hover:bg-[var(--hover)] cursor-pointer flex items-center justify-between gap-3 ar-ease"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${statusCls}`}>{statusTxt}</span>
                <span className="text-[13px] font-semibold text-[var(--ink)] inline-flex items-center gap-1">
                  {m.locked && <Lock size={11} className="text-[var(--amber-ink)]" />}
                  {m.display_name}
                </span>
                <span className="text-xs text-[var(--ink-2)]">{m.stage_name_zh}</span>
              </div>
              <div className="text-xs text-[var(--muted)] mono-num">{m.time_label_zh || m.starts_at?.slice(0, 10) || pick('时间待公布', 'Date TBA')}</div>
            </div>
            {entry && (
              <a
                href={entry}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="h-7 px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] text-xs font-medium inline-flex items-center gap-1 shrink-0"
              >
                <span>{pick('去参与', 'Join')}</span>
                <ExternalLink size={11} />
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
}
