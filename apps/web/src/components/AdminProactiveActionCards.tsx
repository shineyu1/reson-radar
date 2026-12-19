import { useMemo, useState } from 'react';
import { ArrowUpRight, Clock, ExternalLink, Flame, Radar, Sparkles } from 'lucide-react';
import { patchUserProjectState } from '../lib/api';
import { formatGradeLabel, formatShortChain, gradeBadgeClass, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { ProactiveActionCard } from '../lib/admin-chief-api';
import { Avatar } from './Avatar';

interface AdminProactiveActionCardsProps {
  cards: ProactiveActionCard[];
  onFocusProject: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type KindFilter = 'all' | 'fresh_alpha' | 'discourse_resonance' | 'urgent_window';

const KIND_META: Record<string, { label: string; cls: string; Icon: typeof Sparkles }> = {
  fresh_alpha: { label: '新捕获高潜盘', cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]', Icon: Sparkles },
  discourse_resonance: { label: '跨圈言论共振', cls: 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]', Icon: Flame },
  urgent_window: { label: '48h 临期窗口', cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]', Icon: Clock },
};

export function AdminProactiveActionCards({ cards, onFocusProject, onToast }: AdminProactiveActionCardsProps) {
  const { lang } = useI18n();
  const [filter, setFilter] = useState<KindFilter>('all');
  const [trackedMap, setTrackedMap] = useState<Record<string, boolean>>({});
  const [busyHandle, setBusyHandle] = useState<string | null>(null);

  const counts = useMemo(() => {
    const c = { all: cards.length, fresh_alpha: 0, discourse_resonance: 0, urgent_window: 0 };
    for (const card of cards) {
      if (card.kind === 'fresh_alpha') c.fresh_alpha += 1;
      else if (card.kind === 'discourse_resonance') c.discourse_resonance += 1;
      else if (card.kind === 'urgent_window') c.urgent_window += 1;
    }
    return c;
  }, [cards]);

  const visibleCards = useMemo(() => (filter === 'all' ? cards : cards.filter((c) => c.kind === filter)), [cards, filter]);

  const handleToggleTrack = async (card: ProactiveActionCard) => {
    if (!card.handle || busyHandle === card.handle) return;
    const current = trackedMap[card.handle] ?? Boolean(card.is_tracked);
    const next = !current;
    setBusyHandle(card.handle);
    setTrackedMap((prev) => ({ ...prev, [card.handle]: next }));
    try {
      await patchUserProjectState(card.handle, { is_tracked: next });
      onToast(next ? `已加入追踪：@${card.handle}` : `已取消追踪：@${card.handle}`, 'success');
    } catch (err) {
      setTrackedMap((prev) => ({ ...prev, [card.handle]: current }));
      onToast(err instanceof Error ? err.message : '更新追踪状态失败', 'error');
    } finally {
      setBusyHandle(null);
    }
  };

  const tabs: Array<{ id: KindFilter; label: string; count: number }> = [
    { id: 'all', label: '全部预备卡', count: counts.all },
    { id: 'fresh_alpha', label: '新捕获高潜盘', count: counts.fresh_alpha },
    { id: 'discourse_resonance', label: '跨圈言论共振', count: counts.discourse_resonance },
    { id: 'urgent_window', label: '48h 临期窗口', count: counts.urgent_window },
  ];

  return (
    <section data-testid="proactive-action-inbox" className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <Radar size={15} className="text-[var(--ink)]" />
          <h3 className="text-sm font-bold text-[var(--ink)] m-0">90% 主动行动预备匣</h3>
          <span className="text-2xs text-[var(--muted)]">已由后台完成核验与备料，仅需 10 秒拍板</span>
        </div>
        <div className="inline-flex items-center rounded-full bg-[var(--surface-sub)] p-1 gap-0.5 flex-wrap">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`h-7 px-3 rounded-full text-2xs font-semibold inline-flex items-center gap-1 ar-ease ${
                filter === item.id ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <span>{item.label}</span>
              <span className="mono-num opacity-70">{item.count}</span>
            </button>
          ))}
        </div>
      </div>

      {visibleCards.length === 0 ? (
        <div className="px-6 py-10 text-center space-y-1.5">
          <div className="text-sm font-semibold text-[var(--ink-2)]">当前暂无待拍板的行动预备卡</div>
          <p className="text-xs text-[var(--muted)] m-0">
            后台小 Agent 持续监测未发币早期盘、跨圈言论共振与 48h 临期窗口，命中后自动送入此匣。
          </p>
        </div>
      ) : (
        <div className="p-4 grid grid-cols-1 xl:grid-cols-2 gap-3.5">
          {visibleCards.map((card) => {
            const meta = KIND_META[card.kind] || KIND_META.fresh_alpha;
            const KindIcon = meta.Icon;
            const tracked = trackedMap[card.handle] ?? Boolean(card.is_tracked);
            const verifiedUrl = safeExternalUrl(card.website_url);
            const chainText = formatShortChain(card.chain_label || card.chain_slug);
            return (
              <article
                key={card.id}
                data-testid={`proactive-card-${card.handle}`}
                className="rounded-[20px] border border-[var(--border)] bg-[var(--surface-elev)] p-4 flex flex-col justify-between gap-3 hover:border-[var(--ink-2)]/30 ar-ease"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Avatar src={card.avatar_url} handle={card.handle} name={card.display_name} size={36} rounded="md" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => card.handle && onFocusProject(card.handle)}
                            className="font-bold text-sm text-[var(--ink)] hover:underline truncate max-w-[190px] text-left"
                          >
                            {card.display_name}
                          </button>
                          {card.handle && <span className="text-2xs mono-num text-[var(--muted)]">@{card.handle}</span>}
                          <span className={`rounded-full border px-2 py-0 text-2xs font-bold mono-num ${gradeBadgeClass(card.grade)}`}>
                            {formatGradeLabel(card.grade, lang)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0 text-2xs font-semibold ${meta.cls}`}>
                            <KindIcon size={10} />
                            <span>{meta.label}</span>
                          </span>
                          {chainText && (
                            <span className="rounded-full bg-[var(--surface-sub)] px-2 py-0 text-2xs font-medium text-[var(--ink-2)]">{chainText}</span>
                          )}
                          {card.cost_label_zh && (
                            <span className="rounded-full bg-[var(--surface-sub)] px-2 py-0 text-2xs font-medium text-[var(--muted)]">{card.cost_label_zh}</span>
                          )}
                          {card.window_badge_zh && (
                            <span className="rounded-full border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2 py-0 text-2xs font-semibold text-[var(--amber-ink)]">
                              {card.window_badge_zh}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busyHandle === card.handle || !card.handle}
                      aria-pressed={tracked}
                      data-testid={`proactive-track-${card.handle}`}
                      title={tracked ? '点击取消追踪' : '点击追踪'}
                      onClick={() => void handleToggleTrack(card)}
                      className={`w-[56px] h-7 rounded-full text-xs inline-flex items-center justify-center shrink-0 transition-colors duration-150 whitespace-nowrap select-none disabled:opacity-50 ${
                        tracked
                          ? 'border border-transparent bg-[var(--accent-btn-bg)] font-semibold text-[var(--accent-btn-fg)] hover:opacity-90'
                          : 'border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] font-medium text-[var(--ink-2)] hover:text-[var(--ink)]'
                      }`}
                    >
                      追踪
                    </button>
                  </div>

                  {card.headline_zh && <p className="m-0 text-xs text-[var(--ink)] leading-relaxed">{card.headline_zh}</p>}

                  {card.prep_steps_zh.length > 0 && (
                    <ol className="m-0 list-none rounded-2xl bg-[var(--surface-sub)] px-3.5 py-2.5 space-y-1.5">
                      {card.prep_steps_zh.map((step, idx) => (
                        <li key={idx} className="flex items-start gap-2 text-xs text-[var(--ink-2)] leading-snug">
                          <span className="mt-0.5 h-4 w-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-2xs font-bold mono-num text-[var(--muted)] inline-flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-2xs text-[var(--muted)] mono-num">
                    {typeof card.signal_score === 'number' && <span>信号分 {Math.round(card.signal_score)}</span>}
                    {typeof card.scout_count === 'number' && card.scout_count > 0 && <span>{card.scout_count} 位聪明钱关注</span>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {verifiedUrl && (
                      <a
                        href={verifiedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-7 px-2.5 rounded-full border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-2xs font-semibold text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1 ar-ease"
                      >
                        <span>核验官网</span>
                        <ExternalLink size={11} />
                      </a>
                    )}
                    {card.handle && (
                      <button
                        type="button"
                        data-testid={`proactive-detail-${card.handle}`}
                        onClick={() => onFocusProject(card.handle)}
                        className="h-7 px-3 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-2xs font-semibold text-[var(--ink)] inline-flex items-center gap-1 ar-ease"
                      >
                        <span>查看详情</span>
                        <ArrowUpRight size={11} />
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
