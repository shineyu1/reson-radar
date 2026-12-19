import { useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import { ProjectInspector } from '../components/ProjectInspector';
import { ResonanceLaunchpadCard } from '../components/ResonanceLaunchpadCard';
import { ResonanceProjectCard } from '../components/ResonanceProjectCard';
import { fetchProjectDetail, patchUserProjectState, peekProjectDetailCache, setProjectDetailCache } from '../lib/api';
import { useI18n } from '../lib/i18n';
import {
  fetchLiveResonanceFeed,
  peekLiveResonanceFeed,
  type LiveResonanceFeedItem,
  type LiveResonanceFeedResponse,
  type ResonanceFilterMode,
  type ResonanceWindow,
} from '../lib/resonance-api';
import { isLaunchpadModeResonanceItem } from '../lib/resonance-launchpad-helpers';
import type { AuthMeResponse, ProjectDetail, ProjectSummary, UserProjectState } from '../types/api';

export interface ResonanceViewProps {
  authMe: AuthMeResponse;
  isOwner: boolean;
  onSelectChainWarRoom: (slug: string) => void;
  onSelectLaunchpad?: (launchpadId: string) => void;
  onTrackingDelta?: (delta: number) => void;
  onOpenSharePoster: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function toSummaryPreview(p: LiveResonanceFeedItem, isTracked: boolean): ProjectSummary {
  return {
    id: p.handle || p.display_name, handle: p.handle || '', display_name: p.display_name, avatar_url: p.avatar_url,
    website_url: p.website_url, chain: p.chain_slug, sector: '', pool_tier: p.is_early_discovery ? 'observation' : 'featured',
    opportunity_kind: 'new_project', grade: p.grade || 'A', signal_score: Math.min(98, 68 + p.total_smart_count),
    one_liner_zh: p.one_liner_zh, one_liner_en: p.one_liner_zh, followers_now: p.followers_count,
    followers_7d_growth_pct: p.followers_24h_pct, follower_sparkline: [],
    smart_circle: { total_count: p.total_smart_count, top_tier_count: p.window_mention_count, institutional_count: 0, avatar_urls: p.actors.map((a) => a.avatar_url).filter(Boolean) },
    locked: p.locked,
    user_state: isTracked ? { handle: p.handle || '', is_tracked: true, is_skipped: false, action_status: 'watching', user_note: '' } : null,
  };
}

export default function ResonanceView({
  authMe, isOwner, onSelectLaunchpad, onTrackingDelta, onOpenSharePoster, onOpenCuratorBrief, onOpenUpgrade, onOpenAuth, onToast,
}: ResonanceViewProps) {
  const { lang, pick } = useI18n();
  const isPro = authMe.plan_tier !== 'free';

  const [win, setWin] = useState<ResonanceWindow>('3d');
  const [filterMode, setFilterMode] = useState<ResonanceFilterMode>('all');
  const [earlyOnly, setEarlyOnly] = useState<boolean>(false);
  const [chainFilter, setChainFilter] = useState<string>('all');
  const [reloadNonce, setReloadNonce] = useState(0);

  const effectiveEarlyOnly = filterMode === 'launchpad_mode' ? false : earlyOnly;
  const queryParams = { window: win, filter: filterMode, earlyOnly: effectiveEarlyOnly, chain: chainFilter };
  const [data, setData] = useState<LiveResonanceFeedResponse | null>(() => peekLiveResonanceFeed(queryParams) ?? null);
  const [loading, setLoading] = useState<boolean>(() => !peekLiveResonanceFeed(queryParams));

  const [selectedHandle, setSelectedHandle] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [trackedSet, setTrackedSet] = useState<Set<string>>(() => new Set());
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const params = { window: win, filter: filterMode, earlyOnly: effectiveEarlyOnly, chain: chainFilter };
    const cached = peekLiveResonanceFeed(params);
    if (cached && reloadNonce === 0) setData(cached);
    setLoading(!cached || reloadNonce > 0);

    fetchLiveResonanceFeed(params, reloadNonce > 0)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
        const firstUnlocked = res.items.find((p) => !isLaunchpadModeResonanceItem(p) && !p.locked && p.handle);
        setSelectedHandle((prev) => {
          if (prev && res.items.some((p) => !isLaunchpadModeResonanceItem(p) && p.handle?.toLowerCase() === prev.toLowerCase())) return prev;
          return firstUnlocked?.handle ?? (filterMode === 'launchpad_mode' ? null : prev);
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoading(false);
          onToast(err instanceof Error ? err.message : pick('加载信号共振失败', 'Failed to load resonance feed'), 'error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [win, filterMode, effectiveEarlyOnly, chainFilter, reloadNonce, onToast, pick]);

  useEffect(() => {
    if (!selectedHandle) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const cached = peekProjectDetailCache(selectedHandle, lang);
    if (cached) {
      setDetail(cached);
      setDetailLoading(false);
      if (cached.user_state?.is_tracked) setTrackedSet((prev) => new Set(prev).add(selectedHandle.toLowerCase()));
    } else {
      setDetail(null);
      setDetailLoading(true);
    }
    fetchProjectDetail(selectedHandle, lang)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        if (d.user_state?.is_tracked) setTrackedSet((prev) => new Set(prev).add(selectedHandle.toLowerCase()));
      })
      .catch(() => {
        if (!cancelled && !cached) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedHandle, lang]);

  const handleToggleTrack = async (handleRaw: string) => {
    const h = handleRaw.trim().toLowerCase();
    if (!h) return;
    const nextTracked = !trackedSet.has(h);
    try {
      const nextState = await patchUserProjectState(h, { is_tracked: nextTracked });
      setTrackedSet((prev) => {
        const next = new Set(prev);
        if (nextState.is_tracked) next.add(h);
        else next.delete(h);
        return next;
      });
      setDetail((prev) => (prev && prev.handle.toLowerCase() === h ? { ...prev, user_state: nextState } : prev));
      onTrackingDelta?.(nextTracked ? 1 : -1);
      onToast(nextTracked ? pick('已加入我的跟进', 'Added to Watchlist') : pick('已取消追踪', 'Removed'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('请先登录 Pro 使用追踪功能', 'Sign in to track'), 'error');
    }
  };

  const handleSelectProject = (handle: string) => {
    setSelectedHandle(handle);
    if (window.innerWidth < 1024) setMobileDrawerOpen(true);
  };

  const selectedItem = data?.items.find(
    (p) => !isLaunchpadModeResonanceItem(p) && p.handle && selectedHandle && p.handle.toLowerCase() === selectedHandle.toLowerCase(),
  );
  const previewSummary = selectedItem
    ? toSummaryPreview(selectedItem, Boolean(selectedHandle && trackedSet.has(selectedHandle.toLowerCase())))
    : detail ?? null;

  const handleStateUpdated = (h: string, nextState: UserProjectState) => {
    setTrackedSet((prev) => {
      const next = new Set(prev);
      if (nextState.is_tracked) next.add(h.toLowerCase());
      else next.delete(h.toLowerCase());
      return next;
    });
    setDetail((prev) => (prev && prev.handle.toLowerCase() === h.toLowerCase() ? { ...prev, user_state: nextState } : prev));
  };

  const inspectorProps = {
    preview: previewSummary,
    detail,
    loading: detailLoading,
    isPro,
    isOwner,
    onToggleTrack: (item: ProjectSummary) => void handleToggleTrack(item.handle),
    onStateUpdated: handleStateUpdated,
    onDetailRefreshed: (next: ProjectDetail) => {
      setProjectDetailCache(next, lang);
      setDetail(next);
    },
    onOpenSharePoster,
    onOpenCuratorBrief,
    onOpenUpgrade,
    onOpenAuth,
    onFocusHandle: handleSelectProject,
    onToast,
  };

  const windowLabel = win === '24h' ? '24h' : win === '7d' ? pick('近7天', '7d') : pick('近3天', '3d');
  const items = data?.items ?? [];
  const chains = data?.chains ?? [];
  const counts = data?.counts;
  const streamHeadline =
    filterMode === 'launchpad_mode'
      ? pick(`${windowLabel}共捕获 ${data?.total ?? items.length} 条发射台新模式异动 · 按发布时间排序`, `${data?.total ?? items.length} launchpad new-mode signals · latest first`)
      : filterMode === 'follows'
        ? pick(`${windowLabel}共捕获 ${data?.total ?? items.length} 个共同关注标的 · 按最新关注排序`, `${data?.total ?? items.length} smart-followed projects · latest follows first`)
        : filterMode === 'discussed'
          ? pick(`${windowLabel}共捕获 ${data?.total ?? items.length} 个圈内热议标的 · 按最新发推排序`, `${data?.total ?? items.length} buzzed projects · latest tweets first`)
          : pick(`${windowLabel}共捕获 ${data?.total ?? items.length} 条聪明钱共振动态 · 按最新时间排序`, `${data?.total ?? items.length} live resonance signals · latest activity first`);

  return (
    <div data-testid="resonance-view" className="flex-1 min-h-0 flex overflow-hidden bg-[var(--surface)]">
      <div className="w-full lg:w-[60%] h-full min-h-0 flex flex-col border-r border-[var(--border-soft)] bg-[var(--bg)]">
        {/* Compact Single-Row Filter Bar */}
        <div className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)] px-3.5 py-2 flex items-center justify-between gap-1.5 flex-wrap">
          <div className="max-w-full overflow-x-auto rounded-lg bg-[var(--surface-sub)] border border-[var(--border-soft)] p-0.5 inline-flex items-center gap-0.5">
            {(
              [
                ['all', pick('全部动态', 'All'), counts?.all],
                ['follows', pick('共同关注', 'Follows'), counts?.follows],
                ['discussed', pick('圈内热议', 'Buzz'), counts?.discussed],
                ['launchpad_mode', '🔥 发射台新模式', counts?.launchpad_mode],
              ] as const
            ).map(([key, label, cnt]) => (
              <button
                key={key}
                type="button"
                data-testid={`resonance-filter-${key}`}
                onClick={() => setFilterMode(key)}
                className={`h-7 px-2 rounded-md text-[12px] inline-flex items-center gap-1 whitespace-nowrap ar-ease ${
                  filterMode === key
                    ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)] border border-[var(--border)]/70'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                <span>{label}</span>
                {typeof cnt === 'number' && cnt > 0 && (
                  <span className={`text-[10.5px] mono-num ${filterMode === key ? 'text-[var(--brand)]' : 'text-[var(--muted-2)]'}`}>
                    {cnt}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {filterMode !== 'launchpad_mode' && (
              <button
                type="button"
                data-testid="resonance-early-toggle"
                aria-pressed={earlyOnly}
                title={pick('仅看粉丝 < 3,000 的水下早期项目', 'Only show sub-3,000 follower early projects')}
                onClick={() => setEarlyOnly((v) => !v)}
                className={`h-7 px-2 rounded-lg border text-[11.5px] inline-flex items-center gap-1 whitespace-nowrap ar-ease ${
                  earlyOnly
                    ? 'bg-[var(--brand-soft)] border-[var(--brand-border)] text-[var(--brand)] font-semibold'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:bg-[var(--hover)] font-medium'
                }`}
              >
                <Sparkles size={11} />
                <span>{pick('低粉早鸟', 'Sub-3K')}</span>
                {typeof counts?.early === 'number' && counts.early > 0 && (
                  <span className="text-[10.5px] mono-num opacity-80">{counts.early}</span>
                )}
              </button>
            )}

            <div className="rounded-lg bg-[var(--surface-sub)] border border-[var(--border-soft)] p-0.5 inline-flex items-center gap-0.5">
              {(
                [
                  ['24h', '24h'],
                  ['3d', pick('3天', '3d')],
                  ['7d', pick('7天', '7d')],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  data-testid={`resonance-window-${key}`}
                  onClick={() => setWin(key)}
                  className={`h-6 px-1.5 rounded text-[11px] mono-num ar-ease ${
                    win === key
                      ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              aria-label={pick('按公链筛选', 'Filter by chain')}
              value={chainFilter}
              onChange={(e) => setChainFilter(e.target.value)}
              className="h-7 max-w-[114px] truncate rounded-lg border border-[var(--border)] bg-[var(--surface)] px-1.5 text-[11.5px] text-[var(--ink-2)] focus:outline-none focus:border-[var(--brand-border)]"
            >
              <option value="all">{pick('全部公链', 'All Chains')}</option>
              {chains.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name} ({c.count})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              aria-label={pick('刷新实时共振流', 'Refresh live resonance')}
              title={pick('刷新实时共振流', 'Refresh live resonance')}
              className="h-7 w-7 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--ink)] ar-ease"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* Chronological Live Stream */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2.5">
          {loading && !data ? (
            <div className="py-16 text-center text-xs text-[var(--muted)] flex items-center justify-center gap-2">
              <RefreshCw size={13} className="animate-spin" />
              <span>{pick('正在扫描聪明账号实时共振信号…', 'Scanning live smart-account resonance…')}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-10 text-center space-y-2">
              <div className="text-sm font-medium text-[var(--ink)]">
                {filterMode === 'launchpad_mode'
                  ? '当前筛选窗口内暂无发射台新模式异动'
                  : pick('当前筛选窗口内暂无达到共振阈值的项目', 'No resonant projects in this window')}
              </div>
              <div className="text-xs text-[var(--muted)]">
                {filterMode === 'launchpad_mode'
                  ? '全链发射台探针与官推雷达持续巡检中，可切换至 3天 / 7天 查看历史新模式。'
                  : pick('只有多位聪明账号累计关注或发推讨论达到信号阈值时才会推送至此，可切换至 3天 / 7天 查看。', 'Switch to 3d or 7d window to view broader resonance signals.')}
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 px-0.5 text-[11.5px] text-[var(--muted)]">
                <span>{streamHeadline}</span>
                <span className="hidden sm:inline text-[var(--muted-2)]">
                  {filterMode === 'launchpad_mode'
                    ? '点击卡片前往发射台板块查看详情'
                    : pick('点击卡片在右侧预览详情', 'Click any card to preview')}
                </span>
              </div>

              {items.map((p, idx) =>
                isLaunchpadModeResonanceItem(p) ? (
                  <ResonanceLaunchpadCard
                    key={`lp-${p.launchpad_id || p.handle || idx}-${p.mode_name || idx}`}
                    item={p}
                    onOpenLaunchpad={onSelectLaunchpad}
                  />
                ) : (
                  <ResonanceProjectCard
                    key={`${p.handle || p.display_name}-${idx}`}
                    item={p}
                    activeMode={filterMode}
                    selected={Boolean(p.handle && selectedHandle?.toLowerCase() === p.handle.toLowerCase())}
                    isTracked={Boolean(p.handle && trackedSet.has(p.handle.toLowerCase()))}
                    windowLabel={windowLabel}
                    onSelect={() => p.handle && handleSelectProject(p.handle)}
                    onToggleTrack={() => p.handle && void handleToggleTrack(p.handle)}
                    onOpenUpgrade={onOpenUpgrade}
                  />
                ),
              )}
            </>
          )}
        </div>
      </div>

      <aside className="hidden lg:block lg:w-[40%] h-full min-h-0 overflow-hidden bg-[var(--surface)]">
        <ProjectInspector {...inspectorProps} />
      </aside>

      {mobileDrawerOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMobileDrawerOpen(false);
          }}
        >
          <div className="w-full max-w-[540px] h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden">
            <ProjectInspector {...inspectorProps} isDrawer onCloseDrawer={() => setMobileDrawerOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
