import { ArrowUpRight, Check, Lock, MessageSquareText, Plus, Sparkles } from 'lucide-react';
import { formatFollowers, formatRelativeTime, formatShortChain, gradeBadgeClass, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { LiveResonanceFeedItem, ResonanceFilterMode, ResonanceSignalKind } from '../lib/resonance-api';
import { Avatar } from './Avatar';
import { ChainIcon } from './ChainIcon';
import { DeltaText } from './warroom/WarRoomMicroViz';

export interface ResonanceProjectCardProps {
  item: LiveResonanceFeedItem;
  activeMode?: ResonanceFilterMode;
  selected: boolean;
  isTracked: boolean;
  windowLabel: string;
  onSelect: () => void;
  onToggleTrack: () => void;
  onOpenUpgrade: () => void;
}

function getSignalMeta(kind: ResonanceSignalKind, pick: (zh: string, en: string) => string) {
  if (kind === 'dual') {
    return {
      label: pick('关注 + 热议', 'Follow + Buzz'),
      dotClass: 'bg-[var(--brand)]',
      pillClass: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]',
    };
  }
  if (kind === 'discussion') {
    return {
      label: pick('圈内热议', 'Smart Buzz'),
      dotClass: 'bg-sky-500',
      pillClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/25',
    };
  }
  return {
    label: pick('共同关注', 'Smart Follows'),
    dotClass: 'bg-[var(--green)]',
    pillClass: 'bg-[var(--green)]/10 text-[var(--green)] border-[var(--green)]/25',
  };
}

function conciseGenericRole(raw: string | undefined, pick: (zh: string, en: string) => string): string {
  const s = String(raw || '').toLowerCase();
  if (/vc|fund|capital|机构|基金|投资/.test(s)) return pick('基金', 'VC');
  if (/founder|ceo|co-founder|创始人|联创/.test(s)) return pick('创始人', 'Founder');
  if (/builder|dev|core|生态|协议|公链|官方/.test(s)) return pick('生态核心', 'Builder');
  if (/trader|交易|量化|做市|whale|巨鲸/.test(s)) return pick('交易员', 'Trader');
  return pick('早期猎手', 'Scout');
}

export function ResonanceProjectCard({
  item: p,
  activeMode = 'all',
  selected,
  isTracked,
  windowLabel,
  onSelect,
  onToggleTrack,
  onOpenUpgrade,
}: ResonanceProjectCardProps) {
  const { lang, pick } = useI18n();
  const sig = getSignalMeta(p.resonance_kind, pick);
  const cleanHandle = p.handle ? p.handle.replace(/^@+/, '') : '';
  const isFollower = (act: string) => act === 'follow' || act === 'both';
  const orderedActors =
    activeMode === 'follows'
      ? p.actors.filter((a) => isFollower(a.action))
      : activeMode === 'discussed'
        ? p.actors.filter((a) => a.action === 'mention' || a.action === 'both')
        : p.actors;
  const shownActors = (orderedActors.length > 0 ? orderedActors : p.actors).slice(0, 6);
  const distinctWindowCount =
    activeMode === 'follows'
      ? Math.max(shownActors.length, p.window_follow_count)
      : activeMode === 'discussed'
        ? Math.max(shownActors.length, p.window_mention_count)
        : Math.max(shownActors.length, p.actors.length);
  const displayTime =
    activeMode === 'follows'
      ? p.latest_follow_at || p.latest_event_at
      : activeMode === 'discussed'
        ? p.latest_mention_at || p.latest_event_at
        : p.latest_event_at;
  const shownMentions = activeMode === 'follows' ? [] : p.mentions.slice(0, 2);

  const countSummary =
    activeMode === 'follows'
      ? pick(`${windowLabel} +${p.window_follow_count} 位聪明钱关注`, `${windowLabel} +${p.window_follow_count} smart follows`)
      : activeMode === 'discussed'
        ? pick(`${windowLabel} ${p.window_mention_count} 位聪明钱热议`, `${windowLabel} ${p.window_mention_count} smart tweets`)
        : p.window_follow_count > 0 && p.window_mention_count > 0
          ? pick(
              `${windowLabel} +${p.window_follow_count} 关注 · ${p.window_mention_count} 人热议`,
              `${windowLabel} +${p.window_follow_count} follows · ${p.window_mention_count} tweets`,
            )
          : p.window_mention_count > 0
            ? pick(`${windowLabel} ${p.window_mention_count} 位聪明钱热议`, `${windowLabel} ${p.window_mention_count} smart tweets`)
            : pick(`${windowLabel} +${p.window_follow_count} 位聪明钱关注`, `${windowLabel} +${p.window_follow_count} smart follows`);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={cleanHandle ? `resonance-card-${cleanHandle}` : 'resonance-card-locked'}
      onClick={() => (p.locked || !cleanHandle ? onOpenUpgrade() : onSelect())}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (p.locked || !cleanHandle) onOpenUpgrade();
          else onSelect();
        }
      }}
      className={`group rounded-xl border p-3.5 space-y-2.5 cursor-pointer ar-ease ${
        selected
          ? 'border-[var(--brand-border)] bg-[var(--selected)] shadow-[var(--shadow-sm)]'
          : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)]/70 hover:bg-[var(--hover)]/45'
      }`}
    >
      {/* Row 1: Timely Event Timestamp + Resonance Kind + Plain Factual Counts */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium mono-num text-[var(--muted)]">
            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${sig.dotClass}`} />
            <span>{formatRelativeTime(displayTime, lang)}</span>
          </span>
          <span className={`px-1.5 py-0.5 rounded-md border text-[10.5px] font-semibold leading-none ${sig.pillClass}`}>
            {sig.label}
          </span>
          {p.is_early_discovery && !p.locked && (
            <span
              title={pick('先于常规精选池捕获的实时早期共振标的', 'Real-time signal captured ahead of curated digest')}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border border-[var(--amber-ink)]/20 bg-[var(--amber-soft)] text-[var(--amber-ink)] text-[10.5px] font-semibold leading-none"
            >
              <Sparkles size={10} />
              <span>{pick('新捕获', 'Early')}</span>
            </span>
          )}
        </div>

        <span className="text-[11px] font-medium mono-num text-[var(--muted)] shrink-0">
          {countSummary}
        </span>
      </div>

      {/* Row 2: Project Identity + Chain + Followers + Track Action */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar src={p.avatar_url} handle={cleanHandle} name={p.display_name} size={36} rounded="md" locked={p.locked} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[14px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                {p.display_name}
              </span>
              {!p.locked && cleanHandle && (
                <a
                  href={`https://x.com/${encodeURIComponent(cleanHandle)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="text-[11.5px] text-[var(--muted)] hover:text-[var(--brand)] truncate hidden sm:inline"
                >
                  @{cleanHandle}
                </a>
              )}
              {p.grade && (
                <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold mono-num leading-none shrink-0 ${gradeBadgeClass(p.grade)}`}>
                  {p.grade}
                </span>
              )}
            </div>

            <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--muted)] truncate">
              {p.chain_slug && <ChainIcon slug={p.chain_slug} name={p.chain_name} size={13} />}
              <span className="truncate">{p.chain_name || formatShortChain(p.chain_slug)}</span>
              {!p.locked && p.followers_count > 0 && (
                <span className="mono-num text-[var(--muted)]">
                  · {formatFollowers(p.followers_count)} {pick('粉', 'fol.')}
                </span>
              )}
              {!p.locked && <DeltaText value={p.followers_24h_pct} className="text-[11px]" />}
              {!p.locked && p.total_smart_count > 0 && (
                <span className="mono-num text-[var(--muted-2)] hidden sm:inline">
                  · {pick(`累计 ${p.total_smart_count} 位聪明账号关注`, `${p.total_smart_count} total smart follows`)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          {p.locked ? (
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="h-7 px-2.5 rounded-lg bg-[var(--amber-soft)] text-[var(--amber-ink)] text-[11px] font-semibold inline-flex items-center gap-1"
            >
              <Lock size={11} />
              <span>Pro</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onToggleTrack}
              className={`h-7 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 ar-ease ${
                isTracked
                  ? 'bg-[var(--brand-soft)] border-[var(--brand-border)] text-[var(--brand)]'
                  : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--brand)]'
              }`}
            >
              {isTracked ? <Check size={11} /> : <Plus size={11} />}
              <span>{isTracked ? pick('已追踪', 'Tracked') : pick('追踪', 'Track')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 3: Concise One-Liner */}
      {p.one_liner_zh && (
        <p className="m-0 text-xs text-[var(--ink-2)] leading-relaxed line-clamp-1">{p.one_liner_zh}</p>
      )}

      {/* Row 4: Compact Stacked Avatars ("叠叠乐") + Minimal Generic Role Tooltip (No AI Label Leaks) */}
      <div className="rounded-lg bg-[var(--surface-sub)]/65 border border-[var(--border-soft)] px-3 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center -space-x-2 shrink-0">
              {shownActors.map((a, idx) => {
                const roleTag = conciseGenericRole(a.brief_who, pick);
                const tip = a.locked ? pick('聪明账号', 'Smart account') : `${a.display_name} · ${roleTag}`;
                return (
                  <span
                    key={`${a.handle || a.display_name}-${idx}`}
                    title={tip}
                    className="inline-flex rounded-full ring-2 ring-[var(--surface)]"
                  >
                    {a.locked ? (
                      <span className="h-6 w-6 rounded-full bg-[var(--surface-sub)] border border-[var(--border)] flex items-center justify-center text-[var(--muted)] shrink-0">
                        <Lock size={10} />
                      </span>
                    ) : (
                      <Avatar src={a.avatar_url} handle={a.handle} name={a.display_name} size={24} rounded="full" />
                    )}
                  </span>
                );
              })}
              {distinctWindowCount > shownActors.length && (
                <span className="h-6 min-w-[26px] px-1.5 rounded-full bg-[var(--surface)] border border-[var(--border)] ring-2 ring-[var(--surface)] text-[10.5px] font-semibold text-[var(--ink-2)] mono-num inline-flex items-center justify-center">
                  +{distinctWindowCount - shownActors.length}
                </span>
              )}
            </div>
            <span className="text-[11.5px] text-[var(--muted)] truncate">
              {shownActors
                .filter((a) => !a.locked)
                .slice(0, 2)
                .map((a) => a.display_name)
                .join('、')}
              {distinctWindowCount > 2 ? pick(` 等 ${distinctWindowCount} 位`, ` +${distinctWindowCount - 2}`) : ''}
            </span>
          </div>
          {shownActors.length > 0 && !shownActors[0].locked && (
            <span className="text-[10.5px] text-[var(--muted-2)] shrink-0 hidden sm:inline">
              {conciseGenericRole(shownActors[0].brief_who, pick)}
            </span>
          )}
        </div>

        {shownMentions.length > 0 && (
          <div className="pt-1.5 border-t border-[var(--border-soft)]/80 space-y-1.5">
            {shownMentions.map((m, idx) => {
              const safeUrl = m.tweet_url ? safeExternalUrl(m.tweet_url) : null;
              return (
                <div key={`${m.scout_handle || m.scout_name}-${idx}`} className="flex items-start justify-between gap-2 text-[11.5px] leading-relaxed">
                  <div className="min-w-0 flex-1 text-[var(--ink-2)] line-clamp-2">
                    <MessageSquareText size={11.5} className="inline-block mr-1 -mt-0.5 text-[var(--muted)]" />
                    <span className="font-medium text-[var(--ink)]">{m.scout_name}</span>
                    <span className="text-[10.5px] text-[var(--muted)] mono-num">
                      （{formatRelativeTime(m.posted_at, lang)}）
                    </span>
                    <span>：“{m.snippet}”</span>
                  </div>
                  {safeUrl && !m.locked && (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--brand)] hover:underline mt-0.5"
                    >
                      <span>{pick('原推', 'Tweet')}</span>
                      <ArrowUpRight size={11} />
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
