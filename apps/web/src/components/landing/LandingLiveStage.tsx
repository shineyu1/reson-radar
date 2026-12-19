import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowUpRight, Calendar, Compass, History } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatFollowers, formatShortChain } from '../../lib/format';
import type { LandingCopyDict } from '../../lib/landing-copy';
import type {
  CalendarResponse,
  MilestoneItem,
  NavTab,
  OracleEarlyCaptureProof,
  ProjectSummary,
} from '../../types/api';
import { BorderTrail, TiltStage } from './MotionPrimitives';

type StageTab = 'discover' | 'calendar' | 'oracle';

interface LandingLiveStageProps {
  projects: ProjectSummary[];
  calendar: CalendarResponse | null;
  proofs: OracleEarlyCaptureProof[];
  loading: boolean;
  copy: LandingCopyDict['stage'];
  onEnterWorkspace: (tab?: NavTab, focus?: string | null) => void;
}

function cleanHumanLine(raw?: string | null): string {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

function formatMilestoneTime(iso: string | null | undefined, tbaLabel: string): string {
  if (!iso) return tbaLabel;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return tbaLabel;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function LandingLiveStage({
  projects, calendar, proofs, loading, copy, onEnterWorkspace,
}: LandingLiveStageProps) {
  const reduced = useReducedMotion();
  const [stageTab, setStageTab] = useState<StageTab>('discover');
  const [selectedIdx, setSelectedIdx] = useState(0);

  const visibleProjects = projects.filter((p) => !p.locked).slice(0, 6);
  const activeProject = visibleProjects[selectedIdx] ?? visibleProjects[0] ?? null;
  const upcomingEvents: MilestoneItem[] = calendar
    ? [...calendar.buckets.urgent_48h, ...calendar.buckets.this_week, ...calendar.buckets.later].slice(0, 6)
    : [];
  const topProofs = proofs.slice(0, 6);

  return (
    <TiltStage rotationFactor={1.6} className="w-full max-w-[1140px] mx-auto">
      <div
        data-testid="landing-live-stage"
        className="relative rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-sm shadow-[var(--shadow-lg)] overflow-hidden text-left"
      >
        <BorderTrail size={140} duration={9} colorFrom="#8B74FF" colorTo="#34D399" />

        {/* Interactive Stage Header Bar with Spring layoutId Sliding Pill */}
        <div className="px-5 py-3.5 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/55 flex items-center justify-between gap-4 flex-wrap">
          <div
            role="tablist"
            aria-label={copy.ariaLabel}
            className="inline-flex items-center rounded-lg bg-[var(--bg)] border border-[var(--border)] p-0.5 gap-0.5"
          >
            {([
              { id: 'discover', label: copy.tabs.discover, Icon: Compass },
              { id: 'calendar', label: copy.tabs.calendar, Icon: Calendar },
              { id: 'oracle', label: copy.tabs.oracle, Icon: History },
            ] as const).map(({ id, label, Icon }) => {
              const active = stageTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`landing-stage-tab-${id}`}
                  onClick={() => setStageTab(id)}
                  className={`relative h-8 px-3.5 rounded-md text-[13px] inline-flex items-center gap-1.5 whitespace-nowrap ar-ease ${
                    active ? 'text-[var(--ink)] font-semibold' : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="landing-stage-pill"
                      transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                      className="absolute inset-0 rounded-md bg-[var(--surface)] border border-[var(--border)]/80 shadow-[var(--shadow-sm)]"
                    />
                  )}
                  <Icon
                    size={14}
                    strokeWidth={1.8}
                    className={`relative z-10 ${active ? 'text-[var(--brand)]' : 'text-[var(--muted)]'}`}
                  />
                  <span className="relative z-10">{label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => onEnterWorkspace(stageTab, activeProject?.handle ?? null)}
            className="text-[13px] font-medium text-[var(--brand)] hover:opacity-85 inline-flex items-center gap-1 ar-ease whitespace-nowrap"
          >
            <span>{copy.openFull}</span>
            <ArrowUpRight size={14} strokeWidth={1.8} />
          </button>
        </div>

        {/* Stage Body */}
        <AnimatePresence mode="wait">
          {stageTab === 'discover' && (
            <motion.div
              key="stage-discover"
              initial={reduced ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-soft)] min-h-[376px]"
            >
              {/* Left: Real Live Project Rows */}
              <div className="lg:col-span-7 divide-y divide-[var(--border-soft)]">
                <div className="px-5 py-2.5 flex items-center justify-between text-[13px] text-[var(--muted)] bg-[var(--surface)]">
                  <span>{copy.colProject}</span>
                  <span className="hidden sm:inline">{copy.colMetric}</span>
                </div>

                {loading && visibleProjects.length === 0 ? (
                  <div className="p-10 text-center text-[14px] text-[var(--muted)]">{copy.syncing}</div>
                ) : visibleProjects.length === 0 ? (
                  <div className="p-10 text-center text-[14px] text-[var(--muted)]">{copy.emptyDiscover}</div>
                ) : (
                  visibleProjects.map((item, idx) => {
                    const selected = idx === selectedIdx;
                    const chainName = formatShortChain(item.chain);
                    const oneLiner = cleanHumanLine(item.one_liner_zh);
                    const funding = cleanHumanLine(item.funding_label_zh);
                    return (
                      <button
                        key={item.handle || item.id}
                        type="button"
                        data-testid={`landing-preview-row-${idx}`}
                        onClick={() => setSelectedIdx(idx)}
                        className={`w-full text-left px-5 py-3 flex items-center justify-between gap-4 border-l-[2.5px] ar-ease ${
                          selected
                            ? 'border-l-[var(--brand)] bg-[var(--selected)]'
                            : 'border-l-transparent bg-[var(--surface)] hover:bg-[var(--hover)]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="relative shrink-0">
                            <Avatar src={item.avatar_url} handle={item.handle} name={item.display_name} size={34} />
                            <span className="absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[var(--surface)]">
                              <ChainIcon slug={item.chain} name={chainName} size={14} />
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[14px] font-semibold text-[var(--ink)] truncate">
                                {item.display_name}
                              </span>
                              <span className="text-[13px] font-semibold text-[var(--green)] mono-num shrink-0">
                                {item.grade}
                              </span>
                              {funding && (
                                <span className="hidden sm:inline text-[13px] text-[var(--muted)] truncate">
                                  · {funding}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-[13px] text-[var(--muted)] truncate m-0">
                              {oneLiner || `@${item.handle} · ${chainName}`}
                            </p>
                          </div>
                        </div>

                        <div className="text-right shrink-0 mono-num">
                          <div className="text-[14px] font-semibold text-[var(--ink)]">
                            {item.recommend_score ?? item.signal_score}
                          </div>
                          <div className="text-[13px] text-[var(--muted)]">
                            {item.followers_now ? `${formatFollowers(item.followers_now)} ${copy.followersUnit}` : chainName}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Right: Live Selected Project Dossier */}
              <div className="lg:col-span-5 p-6 bg-[var(--bg)]/40 flex flex-col justify-between gap-6">
                {activeProject ? (
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={activeProject.handle}
                      initial={reduced ? false : { opacity: 0, x: 6 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={reduced ? undefined : { opacity: 0, x: -4 }}
                      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                      className="flex flex-col justify-between gap-6 h-full"
                    >
                      <div className="space-y-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <Avatar src={activeProject.avatar_url} handle={activeProject.handle} name={activeProject.display_name} size={44} />
                            <div className="min-w-0">
                              <div className="text-[17px] font-semibold text-[var(--ink)] truncate">
                                {activeProject.display_name}
                              </div>
                              <div className="text-[13px] text-[var(--muted)] truncate inline-flex items-center gap-1.5">
                                <span>@{activeProject.handle}</span>
                                <span>·</span>
                                <ChainIcon
                                  slug={activeProject.chain}
                                  name={formatShortChain(activeProject.chain)}
                                  size={14}
                                />
                                <span>{formatShortChain(activeProject.chain)}</span>
                              </div>
                            </div>
                          </div>
                          <div className="text-right mono-num shrink-0">
                            <div className="text-[20px] font-bold text-[var(--brand)] leading-none">
                              {activeProject.recommend_score ?? activeProject.signal_score}
                            </div>
                            <div className="text-[13px] text-[var(--muted)] mt-1">{copy.scoreLabel}</div>
                          </div>
                        </div>

                        <p className="text-[14px] leading-relaxed text-[var(--ink-2)] m-0">
                          {cleanHumanLine(activeProject.one_liner_zh) || copy.defaultOneLiner}
                        </p>

                        <div className="pt-4 border-t border-[var(--border-soft)] grid grid-cols-2 gap-y-3 gap-x-4 text-[13px]">
                          <div>
                            <div className="text-[var(--muted)]">{copy.followersLabel}</div>
                            <div className="mt-0.5 font-semibold text-[var(--ink)] mono-num">
                              {activeProject.followers_now ? `${formatFollowers(activeProject.followers_now)} ${copy.followersUnit}` : copy.followersEarly}
                            </div>
                          </div>
                          <div>
                            <div className="text-[var(--muted)]">{copy.smartLabel}</div>
                            <div className="mt-0.5 font-semibold text-[var(--ink)] mono-num">
                              {activeProject.smart_circle?.total_count ? `${activeProject.smart_circle.total_count} ${copy.smartUnit}` : copy.smartWatching}
                            </div>
                          </div>
                          <div>
                            <div className="text-[var(--muted)]">{copy.gradeLabel}</div>
                            <div className="mt-0.5 font-semibold text-[var(--ink)]">{activeProject.grade ? `${activeProject.grade} ${copy.gradeDefault}` : copy.gradeDefault}</div>
                          </div>
                          <div>
                            <div className="text-[var(--muted)]">{copy.chainLabel}</div>
                            <div className="mt-0.5 font-semibold text-[var(--ink)]">{formatShortChain(activeProject.chain)}</div>
                          </div>
                        </div>
                      </div>

                      <div className="pt-4 border-t border-[var(--border-soft)] flex items-center justify-between gap-3">
                        <span className="text-[13px] text-[var(--muted)]">{copy.dossierHint}</span>
                        <button
                          type="button"
                          onClick={() => onEnterWorkspace('discover', activeProject.handle)}
                          className="h-9 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[13px] font-medium hover:opacity-90 active:scale-[0.98] ar-ease shrink-0"
                        >
                          {copy.viewDossierBtn}
                        </button>
                      </div>
                    </motion.div>
                  </AnimatePresence>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-[14px] text-[var(--muted)]">
                    {copy.selectHint}
                  </div>
                )}
              </div>
            </motion.div>
          )}

          {stageTab === 'calendar' && (
            <motion.div
              key="stage-calendar"
              initial={reduced ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.2 }}
              className="divide-y divide-[var(--border-soft)] min-h-[376px]"
            >
              {upcomingEvents.length === 0 ? (
                <div className="p-12 text-center text-[14px] text-[var(--muted)]">{copy.emptyCalendar}</div>
              ) : (
                upcomingEvents.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onEnterWorkspace('calendar', ev.handle ?? null)}
                    className="w-full text-left px-6 py-4 hover:bg-[var(--hover)] flex items-center justify-between gap-4 ar-ease"
                  >
                    <div className="min-w-0 flex-1 flex items-center gap-3">
                      <ChainIcon slug={ev.chain} name={formatShortChain(ev.chain)} size={20} />
                      <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                        <span className="text-[14px] font-semibold text-[var(--ink)]">{ev.project_name || ev.handle}</span>
                        <span className="text-[13px] text-[var(--muted)]">
                          {formatShortChain(ev.chain)} · {ev.stage_name_zh}
                        </span>
                      </div>
                    </div>
                    <span className="shrink-0 text-[13px] font-medium text-[var(--amber-ink)] mono-num">
                      {formatMilestoneTime(ev.effective_at || ev.ends_at || ev.starts_at, copy.tba)}
                    </span>
                  </button>
                ))
              )}
            </motion.div>
          )}

          {stageTab === 'oracle' && (
            <motion.div
              key="stage-oracle"
              initial={reduced ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -4 }}
              transition={{ duration: 0.2 }}
              className="divide-y divide-[var(--border-soft)] min-h-[376px]"
            >
              {topProofs.length === 0 ? (
                <div className="p-12 text-center text-[14px] text-[var(--muted)]">{copy.emptyOracle}</div>
              ) : (
                topProofs.map((c) => {
                  const hasGrowth = c.first_seen_followers > 0 && c.current_followers > c.first_seen_followers;
                  const mult = hasGrowth ? c.current_followers / c.first_seen_followers : 0;
                  const metricText =
                    mult >= 1.3
                      ? `${copy.growthPrefix} ${mult >= 10 ? Math.round(mult) : mult.toFixed(1)}x`
                      : `${c.smart_scout_count} ${copy.resonanceSuffix}`;
                  return (
                    <button
                      key={c.handle}
                      type="button"
                      onClick={() => onEnterWorkspace('discover', c.handle)}
                      className="w-full text-left px-6 py-4 hover:bg-[var(--hover)] flex items-center justify-between gap-4 ar-ease"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <Avatar src={c.avatar_url} handle={c.handle} name={c.display_name} size={34} />
                        <div className="min-w-0 flex-1">
                          <div className="text-[14px] font-semibold text-[var(--ink)] truncate">
                            {c.display_name}
                            <span className="ml-2 font-normal text-[13px] text-[var(--muted)]">
                              @{c.handle} · {formatShortChain(c.chain)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[13px] text-[var(--muted)] truncate m-0">
                            {c.one_liner_zh || copy.oracleFallbackLine}
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right mono-num">
                        <div className={`text-[14px] font-semibold ${mult >= 1.3 ? 'text-[var(--green)]' : 'text-[var(--brand)]'}`}>
                          {metricText}
                        </div>
                        <div className="text-[13px] text-[var(--muted)]">
                          {formatFollowers(c.first_seen_followers)} → {formatFollowers(c.current_followers)} {copy.followersUnit}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </TiltStage>
  );
}
