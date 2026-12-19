import { useEffect, useMemo, useState } from 'react';
import { Calendar, ExternalLink, LayoutGrid, Lock, Radio, Users } from 'lucide-react';
import { cleanChainDisplayName, formatLocalDateTime, formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type {
  ChainPulseFeedItem,
  ChainPulseFeedKind,
  EcosystemAppItem,
  EcosystemCategoryId,
  WarRoomPulseDetailPayload,
} from '../../types/warroom-pulse';
import { FEED_KIND_META, cleanWarroomFeedCopy } from './ecosystem-meta';
import { WarRoomChainCockpit } from './WarRoomChainCockpit';
import { WarRoomChainPassport } from './WarRoomChainPassport';
import { WarRoomChainPeopleTab } from './WarRoomChainPeopleTab';
import { WarRoomEcosystemGrid } from './WarRoomEcosystemGrid';
import { WarRoomMainnetReadinessCard } from './WarRoomMainnetReadinessCard';

interface WarRoomChainPulsePanelProps {
  payload: WarRoomPulseDetailPayload;
  isPro: boolean;
  trackedHandles: Set<string>;
  onOpenProject: (handle: string) => void;
  onToggleTrack: (handle: string) => void;
  onToggleLaunchAlert?: (slug: string, subscribed: boolean) => Promise<void>;
  onOpenUpgrade: () => void;
  onToast?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type ChainTab = 'apps' | 'feed' | 'calendar' | 'people';

export function WarRoomChainPulsePanel({
  payload, isPro, trackedHandles, onOpenProject, onToggleTrack, onToggleLaunchAlert, onOpenUpgrade, onToast,
}: WarRoomChainPulsePanelProps) {
  const { lang, pick } = useI18n();
  const [activeTab, setActiveTab] = useState<ChainTab>('apps');
  const [selectedCategory, setSelectedCategory] = useState<'all' | EcosystemCategoryId>('all');
  const [feedFilter, setFeedFilter] = useState<'all' | ChainPulseFeedKind>('all');
  const [trackedOnly, setTrackedOnly] = useState(false);

  const { detail, pulse, briefing, official_anchors, tg_channels } = payload;
  const chainSlug = pulse?.chain.slug || detail.chain.slug;
  const chainName = cleanChainDisplayName(pulse?.chain.name || detail.chain.name) || detail.chain.name;

  useEffect(() => {
    setActiveTab('apps');
    setSelectedCategory('all');
    setFeedFilter('all');
    setTrackedOnly(false);
  }, [chainSlug, detail.chain.slug]);

  const tvlLabel = pulse?.metrics.tvl_label || pulse?.chain.tvl_label || '';
  const onchainPulse = pulse?.onchain_pulse;

  const ecosystemApps: EcosystemAppItem[] = useMemo(() => {
    if (pulse?.ecosystem_directory && pulse.ecosystem_directory.length > 0) return pulse.ecosystem_directory;
    const matrix = pulse?.projects_matrix ?? [];
    if (matrix.length > 0) {
      return matrix.map((p, idx) => ({
        id: p.handle ? `intel:${p.handle}` : `matrix:${idx}`, handle: p.handle, display_name: p.display_name,
        avatar_url: p.avatar_url, website_url: p.website_url, category: 'tools_community' as const,
        role: ['S', 'A'].includes(p.grade.toUpperCase()) ? ('pre_tge_gem' as const) : ('observation_newcomer' as const),
        is_native: true, grade: p.grade, signal_score: p.signal_score, followers_count: p.followers_count,
        followers_24h_pct: p.followers_24h_pct, smart_count: p.smart_count, tvl_usd: null, tvl_change_7d: null,
        token_symbol: '', one_liner_zh: p.one_liner_zh, one_liner_en: p.one_liner_en, risk_note_zh: p.risk_note_zh,
        latest_signal_zh: '', latest_signal_at: '', source: 'intel' as const, locked: p.locked,
      }));
    }
    return detail.leaderboard.map((row, idx) => ({
      id: row.handle ? `lb:${row.handle}` : `lb:${idx}`, handle: row.locked ? null : row.handle,
      display_name: row.display_name, avatar_url: '', website_url: '', category: 'tools_community' as const,
      role: 'pre_tge_gem' as const, is_native: true, grade: row.grade, signal_score: row.score,
      followers_count: 0, followers_24h_pct: 0, smart_count: 0, tvl_usd: null, tvl_change_7d: null, token_symbol: '',
      one_liner_zh: row.edge_summary_zh || '', one_liner_en: row.edge_summary_en || '', risk_note_zh: row.risk_note_zh || '',
      latest_signal_zh: '', latest_signal_at: '', source: 'intel' as const, locked: Boolean(row.locked),
    }));
  }, [detail.leaderboard, pulse?.ecosystem_directory, pulse?.projects_matrix]);

  const liveFeed: ChainPulseFeedItem[] = useMemo(() => {
    if (pulse && pulse.live_feed.length > 0) return pulse.live_feed;
    return detail.radar_feed.map((r) => ({
      id: r.id, kind: r.layer === 'L1' ? 'official_signal' : r.layer === 'L2' ? 'smart_money' : 'funding_or_dev',
      chain_slug: chainSlug, chain_name: chainName, project_handle: r.related_handle || null,
      display_name: r.source_name || r.related_handle || chainName, title_zh: r.summary_zh, summary_zh: '',
      source_url: r.evidence_url || '', occurred_at: r.occurred_at, locked: false,
    }));
  }, [chainName, chainSlug, detail.radar_feed, pulse]);

  const filteredFeed = useMemo(() => {
    let list = feedFilter === 'all' ? liveFeed : liveFeed.filter((i) => i.kind === feedFilter);
    if (trackedOnly && trackedHandles.size > 0) {
      list = list.filter((i) => Boolean(i.project_handle && trackedHandles.has(i.project_handle.toLowerCase())));
    }
    return list;
  }, [feedFilter, liveFeed, trackedOnly, trackedHandles]);

  const milestones = pulse?.upcoming_milestones || [];
  const people = pulse?.ecosystem_people;
  const peopleCount = (people?.l1.length || 0) + (people?.l2.length || 0) + (people?.l3.length || 0);
  const coreInfraCount = ecosystemApps.filter((a) => a.role === 'core_infra' || a.role === 'live_token').length;
  const preTgeCount = ecosystemApps.filter((a) => a.role === 'pre_tge_gem').length;

  const metrics = pulse?.metrics ?? {
    sa_count: preTgeCount, curated_count: detail.chain.project_count || ecosystemApps.length,
    surging_24h_count: ecosystemApps.filter((p) => p.followers_24h_pct >= 15).length,
    upcoming_milestones_count: milestones.length, smart_endorsements_count: ecosystemApps.reduce((s, p) => s + (p.smart_count || 0), 0),
    live_signals_count: liveFeed.length, tvl_usd: null, tvl_label: '',
  };

  return (
    <div className="space-y-4">
      <WarRoomChainPassport
        slug={chainSlug} chainName={chainName} passport={pulse?.chain_passport} metrics={metrics}
        ecosystemTotalCount={ecosystemApps.length} coreInfraCount={coreInfraCount} preTgeCount={preTgeCount}
        tvlLabel={tvlLabel} onchainPulse={onchainPulse} onchainFlow={pulse?.onchain_flow}
        smartInflow7d={pulse?.smart_money_migration?.smart_inflow_7d}
        briefing={briefing} officialAnchors={official_anchors}
        updatedIso={onchainPulse?.updated_at || detail.sitrep?.generated_at}
      />

      {pulse?.mainnet_readiness && (
        <WarRoomMainnetReadinessCard
          readiness={pulse.mainnet_readiness}
          subscribed={Boolean(pulse.launch_alert_subscribed)}
          onToggleSubscribe={(next) => (onToggleLaunchAlert ? onToggleLaunchAlert(chainSlug, next) : Promise.resolve())}
          onToast={(text, tone) => onToast?.(text, tone)}
        />
      )}

      <WarRoomChainCockpit
        chainSlug={chainSlug}
        sectorHeat={pulse?.sector_heat}
        hotProjects={pulse?.hot_projects_top5}
        smartMigration={pulse?.smart_money_migration}
        selectedCategory={selectedCategory}
        onSelectCategory={(cat) => { setSelectedCategory(cat); setActiveTab('apps'); }}
        onOpenProject={onOpenProject}
        onOpenUpgrade={onOpenUpgrade}
      />

      {/* 4 Primary Tabs */}
      <div className="flex items-center gap-1 border-b border-[var(--border)] overflow-x-auto no-scrollbar">
        {([
          { id: 'apps' as const, label: pick('生态应用', 'Ecosystem Apps'), count: ecosystemApps.length, icon: LayoutGrid },
          { id: 'feed' as const, label: pick('生态动态', 'Live Feed'), count: liveFeed.length, icon: Radio },
          { id: 'calendar' as const, label: pick('本链日历', 'Calendar'), count: milestones.length, icon: Calendar },
          { id: 'people' as const, label: pick('核心人物', 'Core People'), count: peopleCount, icon: Users },
        ]).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id} type="button" data-testid={`warroom-subtab-${tab.id}`} onClick={() => setActiveTab(tab.id)}
              className={`h-9 px-3.5 border-b-2 text-xs inline-flex items-center gap-1.5 whitespace-nowrap ar-ease ${active ? 'border-b-[var(--brand)] text-[var(--ink)] font-semibold' : 'border-b-transparent text-[var(--muted)] hover:text-[var(--ink)] font-medium'}`}
            >
              <Icon size={13} className={active ? 'text-[var(--brand)]' : ''} />
              <span>{tab.label}</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] mono-num ${active ? 'bg-[var(--brand-soft)] text-[var(--brand)]' : 'bg-[var(--surface-sub)] text-[var(--muted)]'}`}>{tab.count}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'apps' && (
        <WarRoomEcosystemGrid
          items={ecosystemApps} isPro={isPro} trackedHandles={trackedHandles}
          selectedCategory={selectedCategory} onSelectCategory={setSelectedCategory}
          onOpenProject={onOpenProject} onToggleTrack={onToggleTrack} onOpenUpgrade={onOpenUpgrade}
        />
      )}

      {activeTab === 'feed' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border-soft)] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="ar-dot bg-[var(--brand)]" />
              <h2 className="ar-heading text-sm font-semibold text-[var(--ink)] m-0">{pick('生态动态流', 'Chain Live Feed')}</h2>
              <span className="text-xs text-[var(--muted)] mono-num">{filteredFeed.length}</span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5 flex-wrap">
                {(['all', 'official_signal', 'smart_money', 'funding_or_dev'] as const).map((k) => (
                  <button key={k} type="button" onClick={() => setFeedFilter(k)} className={`h-6 px-2.5 rounded text-xs ar-ease ${feedFilter === k ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)] shadow-2xs' : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'}`}>
                    {k === 'all' ? pick('全部', 'All') : lang === 'en' ? FEED_KIND_META[k].en : FEED_KIND_META[k].zh}
                  </button>
                ))}
              </div>
              {trackedHandles.size > 0 && (
                <button type="button" data-testid="warroom-chain-tracked-toggle" onClick={() => setTrackedOnly((v) => !v)} className={`h-7 px-2.5 rounded border text-xs ar-ease ${trackedOnly ? 'bg-[var(--selected)] border-[var(--brand)] font-semibold text-[var(--ink)]' : 'bg-[var(--surface-sub)] border-[var(--border)] font-medium text-[var(--muted)] hover:text-[var(--ink)]'}`}>
                  {pick('仅看我追踪', 'Tracked Only')}
                </button>
              )}
            </div>
          </div>
          {filteredFeed.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--muted)]">{pick('暂无该分类下的最新动态。', 'No live updates for this filter yet.')}</div>
          ) : (
            <div className="divide-y divide-[var(--border-soft)]">
              {filteredFeed.slice(0, 20).map((item) => {
                const ks = FEED_KIND_META[item.kind];
                const ext = !item.locked ? safeExternalUrl(item.source_url) : null;
                const cleanTitle = item.title_zh ? cleanWarroomFeedCopy(item.title_zh, item) : '';
                const cleanSummary = item.summary_zh ? cleanWarroomFeedCopy(item.summary_zh, item) : '';
                const showSummary = Boolean(cleanSummary && cleanSummary.toLowerCase() !== cleanTitle.toLowerCase() && (!cleanTitle || !cleanTitle.toLowerCase().includes(cleanSummary.toLowerCase())));
                const kindLabel = cleanWarroomFeedCopy(item.source_tag_zh || (lang === 'en' ? ks.en : ks.zh), item);
                return (
                  <div key={item.id} onClick={() => { if (item.locked) onOpenUpgrade(); else if (item.project_handle) onOpenProject(item.project_handle); }} className={`px-4 py-3 border-l-2 border-l-transparent hover:border-l-[var(--brand-border)] hover:bg-[var(--hover)] ar-ease ${item.locked || item.project_handle ? 'cursor-pointer' : ''}`}>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap text-xs">
                        <span className={`ar-dot ${ks.dotCls}`} />
                        {item.locked ? <span className="font-semibold text-[var(--amber-ink)] inline-flex items-center gap-1"><Lock size={11} /><span>{item.display_name || pick('Pro 抢先看项目', 'Pro Early Access')}</span></span> : <span className="ar-heading font-semibold text-[var(--ink)] truncate">{item.display_name}</span>}
                        {kindLabel && <><span className="text-[var(--muted-2)]">·</span><span className="text-[var(--muted)]">{kindLabel}</span></>}
                      </div>
                      <div className="flex items-center gap-2.5 text-2xs text-[var(--muted)] mono-num shrink-0">
                        <span>{formatRelativeTime(item.occurred_at, lang)}</span>
                        {ext && <a href={ext} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-[var(--ink-2)] hover:text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"><span>{pick('来源', 'Source')}</span><ExternalLink size={10} /></a>}
                      </div>
                    </div>
                    {cleanTitle && <div className="mt-1 text-sm text-[var(--ink)] leading-snug">{cleanTitle}</div>}
                    {showSummary && <div className="mt-0.5 text-xs text-[var(--muted)] leading-relaxed">{cleanSummary}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {activeTab === 'calendar' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border-soft)] flex items-center justify-between">
            <div className="inline-flex items-center gap-2"><span className="ar-dot bg-[var(--amber)]" /><h2 className="ar-heading text-sm font-semibold text-[var(--ink)] m-0">{pick('本链近期活动与里程碑', 'Chain Upcoming Milestones')}</h2></div>
            <span className="text-xs mono-num text-[var(--muted)]">{milestones.length}</span>
          </div>
          {milestones.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--muted)]">{pick('该公链近期暂无已登记的时间节点。', 'No upcoming milestones scheduled for this chain yet.')}</div>
          ) : (
            <div className="divide-y divide-[var(--border-soft)]">
              {milestones.map((m) => {
                const entry = !m.locked ? safeExternalUrl(m.entry_url) : null;
                return (
                  <div key={m.id} onClick={() => (m.locked ? onOpenUpgrade() : m.project_handle && onOpenProject(m.project_handle))} className="px-4 py-3 hover:bg-[var(--hover)] cursor-pointer ar-ease flex items-center justify-between gap-3 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="ar-heading text-sm font-semibold text-[var(--ink)] truncate">{m.display_name}</span>
                        <span className="rounded border border-[var(--border)] bg-[var(--surface-sub)] px-2 py-0.5 text-2xs font-medium mono-num text-[var(--amber-ink)] shrink-0">{m.time_label_zh || formatLocalDateTime(m.ends_at || m.starts_at, lang)}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-[var(--ink-2)]">{m.stage_name_zh}</div>
                    </div>
                    {entry && <a href={entry} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="h-7 px-3 rounded border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)] inline-flex items-center gap-1 text-xs font-medium text-[var(--ink)] shrink-0 ar-ease"><span>{pick('去参与', 'Join')}</span><ExternalLink size={11} /></a>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {activeTab === 'people' && <WarRoomChainPeopleTab people={people} tgChannels={tg_channels} onOpenProject={onOpenProject} />}
    </div>
  );
}
