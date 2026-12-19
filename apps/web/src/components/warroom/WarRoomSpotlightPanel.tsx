import { useEffect, useMemo, useState } from 'react';
import { Archive, Calendar, ExternalLink, Layers, Lock, Plus, Radio, Search, Sparkles, Users, X } from 'lucide-react';
import { formatFollowers, formatGradeLabel, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { SpotlightDetailDto, SpotlightProjectItemDto } from '../../lib/ecosystem-spotlights-api';
import { Avatar, StackedCircleAvatars } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { SpotlightHeatPill, SpotlightPeopleTab } from './WarRoomSpotlightPeopleTab';
import { SpotlightCalendarTab, SpotlightFeedTab, SpotlightSubsectorHeatBar } from './WarRoomSpotlightSubtabs';

interface WarRoomSpotlightPanelProps {
  detail: SpotlightDetailDto;
  isOwner?: boolean;
  trackedHandles: Set<string>;
  onOpenProject: (handle: string) => void;
  onToggleTrack: (handle: string) => void;
  onOpenUpgrade: () => void;
  onArchive?: (slug: string) => Promise<void>;
  onSeedAdded?: () => Promise<void> | void;
  onToast?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function compactAge(iso?: string): { isNew: boolean; text: string } {
  if (!iso) return { isNew: false, text: '' };
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return { isNew: false, text: '' };
  const h = Math.floor(Math.max(0, Date.now() - ms) / 3_600_000);
  if (h < 24) return { isNew: true, text: h < 1 ? '<1h' : `${h}h` };
  const d = Math.floor(h / 24);
  return { isNew: false, text: d < 30 ? `${d}d` : `${Math.floor(d / 30)}mo` };
}

export function WarRoomSpotlightPanel({
  detail, isOwner = false, trackedHandles, onOpenProject, onToggleTrack, onOpenUpgrade, onArchive, onSeedAdded, onToast,
}: WarRoomSpotlightPanelProps) {
  const { lang, pick, bilingual } = useI18n();
  const [activeTab, setActiveTab] = useState<'projects' | 'feed' | 'calendar' | 'people'>('projects');
  const [subsector, setSubsector] = useState<string>('all');
  const [stageTab, setStageTab] = useState<'all' | 'featured' | 'early' | 'funded'>('all');
  const [windowTab, setWindowTab] = useState<'all' | '24h' | '7d'>('all');
  const [query, setQuery] = useState('');

  const sp = detail.spotlight;
  const liveFeed = detail.live_feed || [];
  const milestones = detail.milestones || [];
  const corePeople = detail.core_people || [];

  useEffect(() => {
    setActiveTab('projects');
    setSubsector('all');
    setStageTab('all');
    setWindowTab('all');
    setQuery('');
  }, [sp.slug]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const now = Date.now();
    return detail.projects.filter((p) => {
      if (subsector !== 'all' && p.subsector_id !== subsector) return false;
      const isFeatured = p.pool_tier === 'featured' || p.pool_tier === 'tracked';
      if (stageTab === 'featured' && !isFeatured) return false;
      if (stageTab === 'early' && (isFeatured || p.is_funded)) return false;
      if (stageTab === 'funded' && !p.is_funded) return false;
      if (windowTab !== 'all') {
        const ms = Date.parse(p.first_seen_at || '');
        const maxAge = windowTab === '24h' ? 24 * 3600_000 : 7 * 24 * 3600_000;
        if (!Number.isFinite(ms) || now - ms > maxAge) return false;
      }
      if (q) {
        const hay = `${p.handle || ''} ${p.display_name} ${p.one_liner_zh} ${p.subsector_label_zh}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [detail.projects, query, stageTab, subsector, windowTab]);

  const openItem = (p: SpotlightProjectItemDto) => {
    if (p.locked) { onOpenUpgrade(); return; }
    if (p.handle) onOpenProject(p.handle);
  };

  return (
    <div data-testid={`spotlight-panel-${sp.slug}`} className="space-y-4">
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3.5 shadow-[var(--shadow-sm)]">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-3 min-w-0">
            {sp.kind === 'chain' ? (
              <ChainIcon slug={sp.slug} name={sp.display_name_zh} size={36} />
            ) : (
              <span className="h-9 w-9 rounded-xl bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
                <Layers size={18} />
              </span>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="ar-heading text-lg font-semibold text-[var(--ink)] m-0">{bilingual(sp.display_name_zh, sp.display_name_en)}</h1>
                <span className="rounded-md bg-[var(--brand-soft)] text-[var(--brand)] px-2 py-0.5 text-[11px] font-medium">
                  {sp.kind === 'chain' ? pick('大生态专题', 'Chain Ecosystem') : pick('协议子生态', 'Sub-Ecosystem')}
                </span>
              </div>
              {sp.tagline_zh && <p className="text-xs text-[var(--ink-2)] m-0 leading-relaxed">{bilingual(sp.tagline_zh, sp.tagline_en)}</p>}
            </div>
          </div>

          {isOwner && onArchive && (
            <button
              type="button"
              onClick={() => void onArchive(sp.slug)}
              className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--rose-border)] hover:text-[var(--rose)] text-2xs font-medium text-[var(--muted)] inline-flex items-center gap-1 ar-ease"
            >
              <Archive size={11.5} />
              <span>{pick('归档此板块', 'Archive')}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-lg bg-[var(--surface-sub)] px-3 py-2">
            <div className="text-[11px] text-[var(--muted)]">{pick('有效收录项目', 'Clean Projects')}</div>
            <div className="mt-0.5 text-base font-semibold text-[var(--ink)] mono-num">{detail.metrics.total_projects}</div>
          </div>
          <div className="rounded-lg bg-[var(--surface-sub)] px-3 py-2">
            <div className="text-[11px] text-[var(--muted)]">{pick('近 7 天新捕获', 'New (7d)')}</div>
            <div className="mt-0.5 text-base font-semibold text-[var(--green)] mono-num">+{detail.metrics.new_7d_count}</div>
          </div>
          <div className="rounded-lg bg-[var(--surface-sub)] px-3 py-2">
            <div className="text-[11px] text-[var(--muted)]">{pick('早鸟 / 融资项目', 'Early / Funded')}</div>
            <div className="mt-0.5 text-sm font-semibold text-[var(--ink)] mono-num">
              {detail.metrics.early_bird_count} <span className="text-[var(--muted)] font-normal">/ {detail.metrics.funded_count}</span>
            </div>
          </div>
          <div className="rounded-lg bg-[var(--surface-sub)] px-3 py-2">
            <div className="text-[11px] text-[var(--muted)]">{pick('累计聪明钱共振', 'Smart Backing')}</div>
            <div className="mt-0.5 text-base font-semibold text-[var(--brand)] mono-num">{detail.metrics.smart_total}</div>
          </div>
        </div>

        <SpotlightSubsectorHeatBar
          subsectors={detail.subsectors}
          activeSubsector={subsector}
          onSelectSubsector={(id) => { setSubsector(id); setActiveTab('projects'); }}
        />

        {sp.seed_handles.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-[var(--muted)]">
            <span className="font-medium text-[var(--ink-2)]">{pick('核心监听种子：', 'Seed Accounts: ')}</span>
            {sp.seed_handles.map((h) => (
              <a
                key={h}
                href={`https://x.com/${encodeURIComponent(h)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] hover:text-[var(--brand)] hover:border-[var(--brand-border)] ar-ease mono-num"
              >
                <span>@{h}</span>
                <ExternalLink size={9.5} />
              </a>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)]">
        <div data-testid="spotlight-main-tabs" className="px-4 pt-2.5 border-b border-[var(--border-soft)] flex items-center gap-1 overflow-x-auto no-scrollbar">
          {([
            ['projects', Layers, pick('生态项目', 'Projects'), detail.projects.length],
            ['feed', Radio, pick('生态动态', 'Live Feed'), liveFeed.length],
            ['calendar', Calendar, pick('生态日历', 'Calendar'), milestones.length],
            ['people', Users, pick('核心人物 / OG', 'Core OGs'), corePeople.length],
          ] as const).map(([id, Icon, label, count]) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`spotlight-tab-btn-${id}`}
                onClick={() => setActiveTab(id)}
                className={`px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 border-b-2 -mb-px shrink-0 ar-ease ${
                  active ? 'border-[var(--brand)] text-[var(--ink)] font-semibold' : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Icon size={13} className={active ? 'text-[var(--brand)]' : 'opacity-75'} />
                <span>{label}</span>
                <span className={`mono-num rounded-full px-1.5 py-0 text-[10.5px] ${active ? 'bg-[var(--brand-soft)] text-[var(--brand)]' : 'bg-[var(--surface-sub)] text-[var(--muted)]'}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {activeTab === 'projects' && (
          <div>
            <div className="px-4 py-3 border-b border-[var(--border-soft)] space-y-2.5">
              <div className="flex items-center gap-1.5 flex-wrap" data-testid="spotlight-subsector-bar">
                <button
                  type="button"
                  onClick={() => setSubsector('all')}
                  className={`h-7 px-2.5 rounded-lg text-xs font-medium ar-ease ${subsector === 'all' ? 'bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)]' : 'bg-[var(--surface-sub)] text-[var(--ink-2)] hover:bg-[var(--hover)]'}`}
                >
                  {pick('全部细分', 'All')} <span className="mono-num opacity-80">{detail.projects.length}</span>
                </button>
                {detail.subsectors.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    data-testid={`spotlight-subsector-${s.id}`}
                    onClick={() => setSubsector(subsector === s.id ? 'all' : s.id)}
                    className={`h-7 px-2.5 rounded-lg text-xs font-medium ar-ease ${
                      subsector === s.id
                        ? 'bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] font-semibold'
                        : 'bg-[var(--surface-sub)] text-[var(--ink-2)] hover:bg-[var(--hover)]'
                    }`}
                  >
                    {bilingual(s.label_zh, s.label_en)} <span className="mono-num opacity-75">{s.count}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5 text-2xs">
                    {([['all', pick('全部', 'All')], ['featured', pick('精选重点', 'Curated')], ['early', pick('早期观察', 'Early')], ['funded', pick('融资龙头', 'Funded')]] as const).map(([id, lbl]) => (
                      <button key={id} type="button" onClick={() => setStageTab(id)} className={`h-6 px-2 rounded-md ar-ease ${stageTab === id ? 'bg-[var(--surface-elev)] text-[var(--ink)] font-semibold shadow-2xs' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5 text-2xs">
                    {([['all', pick('全部时间', 'All time')], ['24h', pick('今天', 'Today')], ['7d', pick('近7天', '7d')]] as const).map(([id, lbl]) => (
                      <button key={id} type="button" onClick={() => setWindowTab(id)} className={`h-6 px-2 rounded-md ar-ease ${windowTab === id ? 'bg-[var(--surface-elev)] text-[var(--ink)] font-semibold shadow-2xs' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative w-full sm:w-52">
                  <Search size={12.5} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={pick('搜索本生态项目…', 'Search projects…')}
                    className="w-full h-7 pl-7 pr-6 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)]/70 focus:bg-[var(--surface)] focus:border-[var(--brand-border)] text-xs text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
                  />
                  {query && (
                    <button type="button" onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]">
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="p-10 text-center space-y-1.5 text-xs text-[var(--muted)]">
                <Sparkles size={18} className="mx-auto opacity-50" />
                <div className="font-medium text-[var(--ink-2)]">
                  {detail.projects.length === 0
                    ? pick('该生态已建立种子监听，新捕获的衍生项目会自动汇入这里。', 'Seed monitoring active; new ecosystem projects will stream in automatically.')
                    : pick('当前筛选条件下暂无匹配项目。', 'No matching projects under this filter.')}
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-soft)]">
                {filtered.map((p, idx) => {
                  const age = compactAge(p.first_seen_at);
                  const tracked = Boolean(p.handle && trackedHandles.has(p.handle.toLowerCase()));
                  const site = !p.locked ? safeExternalUrl(p.website_url) : null;
                  return (
                    <div
                      key={p.handle || `sp-${idx}`}
                      onClick={() => openItem(p)}
                      className="px-4 py-3 hover:bg-[var(--hover)] cursor-pointer flex items-center justify-between gap-3 ar-ease"
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <Avatar src={p.avatar_url} handle={p.locked ? null : p.handle} name={p.display_name} size={34} locked={p.locked} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[13.5px] font-semibold text-[var(--ink)] truncate max-w-[210px]">
                              {p.locked ? <span className="inline-flex items-center gap-1 text-[var(--amber-ink)]"><Lock size={11} />{p.display_name}</span> : p.display_name}
                            </span>
                            <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0 text-[10.5px] font-medium text-[var(--ink-2)] mono-num">
                              {formatGradeLabel(p.grade, lang)}
                            </span>
                            <SpotlightHeatPill status={p.heat_status || 'steady'} />
                            <span className="rounded bg-[var(--brand-soft)]/70 text-[var(--brand)] px-1.5 py-0 text-[10.5px] font-medium">
                              {bilingual(p.subsector_label_zh, p.subsector_label_en)}
                            </span>
                            {age.isNew ? (
                              <span className="rounded bg-[var(--green-soft)] text-[var(--green)] px-1.5 py-0 text-[10px] font-semibold mono-num">NEW · {age.text}</span>
                            ) : age.text ? (
                              <span className="text-[10.5px] text-[var(--muted-2)] mono-num">{age.text}</span>
                            ) : null}
                            {p.funding_label_zh && <span className="text-[11px] text-[var(--muted)] truncate max-w-[140px]">· {p.funding_label_zh}</span>}
                          </div>
                          <div className="text-xs text-[var(--muted)] truncate">
                            {bilingual(p.one_liner_zh, p.one_liner_en) || pick('早期生态项目跟进中…', 'Tracking early ecosystem project…')}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 mono-num text-xs">
                        <div className="hidden md:flex items-center gap-2.5">
                          {p.smart_circle && p.smart_circle.total_count > 0 ? (
                            <StackedCircleAvatars summary={p.smart_circle} maxAvatars={3} />
                          ) : (
                            <span className="text-[11px] text-[var(--muted)]">{p.smart_count} {pick('聪明钱', 'smart')}</span>
                          )}
                          <div className="text-right leading-tight min-w-[66px]">
                            <div className="text-[11.5px] font-medium text-[var(--ink-2)]">
                              {p.followers_now > 0 ? formatFollowers(p.followers_now) : (p.locked_band || '—')}
                            </div>
                            {p.followers_24h_delta > 0 && <div className="text-[10.5px] text-[var(--green)]">+{formatFollowers(p.followers_24h_delta)}</div>}
                          </div>
                        </div>
                        {site && (
                          <a href={site} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="h-7 w-7 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] inline-flex items-center justify-center text-[var(--muted)] ar-ease" title={pick('打开官网', 'Open website')}>
                            <ExternalLink size={12} />
                          </a>
                        )}
                        {!p.locked && p.handle && (
                          <button type="button" onClick={(e) => { e.stopPropagation(); onToggleTrack(p.handle!); }} className={`h-7 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 ar-ease ${tracked ? 'bg-[var(--brand-soft)] text-[var(--brand)]' : 'border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--brand)]'}`}>
                            {!tracked && <Plus size={11} />}
                            <span>{tracked ? pick('已追踪', 'Tracked') : pick('追踪', 'Track')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'feed' && <SpotlightFeedTab items={liveFeed} onOpenProject={onOpenProject} onOpenUpgrade={onOpenUpgrade} />}
        {activeTab === 'calendar' && <SpotlightCalendarTab milestones={milestones} onOpenProject={onOpenProject} onOpenUpgrade={onOpenUpgrade} />}
        {activeTab === 'people' && (
          <SpotlightPeopleTab
            slug={sp.slug}
            people={corePeople}
            isOwner={isOwner}
            onOpenProject={onOpenProject}
            onOpenUpgrade={onOpenUpgrade}
            onSeedAdded={onSeedAdded}
            onToast={onToast}
          />
        )}
      </section>
    </div>
  );
}
