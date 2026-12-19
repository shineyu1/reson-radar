import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatFollowers, formatShortChain } from '../../lib/format';
import type { LandingCopyDict } from '../../lib/landing-copy';
import type { NavTab, OracleEarlyCaptureProof, OracleResponse } from '../../types/api';
import { NumberTicker, SpotlightSurface } from './MotionPrimitives';

interface LandingProofAndFlowProps {
  oracle: OracleResponse | null;
  proofs: OracleEarlyCaptureProof[];
  copy: LandingCopyDict;
  onEnterWorkspace: (tab?: NavTab, focus?: string | null) => void;
  onStartTour: () => void;
}

export function LandingProofAndFlow({
  oracle,
  proofs,
  copy,
  onEnterWorkspace,
  onStartTour,
}: LandingProofAndFlowProps) {
  const reduced = useReducedMotion();
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const steps = copy.workflow.steps;
  const activeStep = steps[activeStepIdx] ?? steps[0];
  const denom = oracle?.denominator;

  return (
    <>
      {/* Section: Public Verifiable Proof Ledger with Spring NumberTicker & Spotlight Cards */}
      <section
        id="proof"
        data-testid="landing-proof-section"
        className="py-20 sm:py-28 border-t border-[var(--border-soft)] bg-[var(--surface)]/35"
      >
        <div className="max-w-[1140px] mx-auto px-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-end">
            <motion.div
              initial={reduced ? false : { opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: '-80px' }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              className="lg:col-span-8 space-y-3"
            >
              <h2 className="ar-heading text-[28px] sm:text-[36px] font-semibold tracking-[-0.03em] text-[var(--ink)] m-0 leading-[1.15]">
                {copy.proof.heading}
              </h2>
              <p className="text-[15px] sm:text-[16px] leading-relaxed text-[var(--ink-2)] m-0 max-w-2xl">
                {copy.proof.subtitle}
              </p>
            </motion.div>

            <div className="lg:col-span-4 grid grid-cols-2 gap-6 lg:justify-items-end">
              <div>
                <div className="text-[32px] sm:text-[36px] font-bold text-[var(--ink)] leading-none">
                  <NumberTicker value={denom?.total_featured ?? 275} />
                </div>
                <div className="mt-2 text-[13px] text-[var(--muted)]">{copy.proof.featuredStatLabel}</div>
              </div>
              <div>
                <div className="text-[32px] sm:text-[36px] font-bold text-[var(--amber-ink)] leading-none">
                  <NumberTicker value={denom?.risks_avoided ?? 3509} />
                </div>
                <div className="mt-2 text-[13px] text-[var(--muted)]">{copy.proof.risksStatLabel}</div>
              </div>
            </div>
          </div>

          <div className="mt-10 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {proofs.slice(0, 6).map((c, idx) => {
              const hasGrowth = c.first_seen_followers > 0 && c.current_followers > c.first_seen_followers;
              const mult = hasGrowth ? c.current_followers / c.first_seen_followers : 0;
              const progressPct = hasGrowth
                ? Math.min(100, Math.max(24, Math.round((Math.log10(mult + 1) / Math.log10(25)) * 100)))
                : Math.min(88, Math.max(30, c.smart_scout_count * 2));
              return (
                <motion.button
                  key={c.handle}
                  type="button"
                  initial={reduced ? false : { opacity: 0, y: 14 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, margin: '-40px' }}
                  transition={{ duration: 0.36, delay: idx * 0.05, ease: [0.22, 1, 0.36, 1] }}
                  onClick={() => onEnterWorkspace('discover', c.handle)}
                  className="text-left rounded-2xl border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] ar-ease group"
                >
                  <SpotlightSurface
                    className="rounded-2xl p-5 h-full"
                    spotColor={mult >= 1.3 ? 'rgba(52, 211, 153, 0.12)' : 'rgba(139, 116, 255, 0.13)'}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="relative shrink-0">
                          <Avatar src={c.avatar_url} handle={c.handle} name={c.display_name} size={40} />
                          <span className="absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[var(--surface)]">
                            <ChainIcon slug={c.chain} name={formatShortChain(c.chain)} size={15} />
                          </span>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[15px] font-semibold text-[var(--ink)] truncate group-hover:text-[var(--brand)] ar-ease">
                            {c.display_name}
                          </div>
                          <div className="text-[13px] text-[var(--muted)] truncate">
                            @{c.handle} · {formatShortChain(c.chain)}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 text-[14px] font-semibold mono-num ${
                          mult >= 1.3 ? 'text-[var(--green)]' : 'text-[var(--brand)]'
                        }`}
                      >
                        {mult >= 1.3
                          ? `↑${mult >= 10 ? Math.round(mult) : mult.toFixed(1)}x`
                          : `${c.smart_scout_count} ${copy.proof.resonanceSuffix}`}
                      </span>
                    </div>

                    <div className="mt-4 space-y-1.5">
                      <div className="flex items-center justify-between text-[13px] text-[var(--muted)] mono-num">
                        <span>
                          {copy.proof.thenLabel} {formatFollowers(c.first_seen_followers)} {copy.proof.followersSuffix}
                        </span>
                        <span className="font-semibold text-[var(--ink)]">
                          {copy.proof.nowLabel} {formatFollowers(c.current_followers)} {copy.proof.followersSuffix}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[var(--surface-sub)] overflow-hidden">
                        <motion.div
                          initial={reduced ? false : { scaleX: 0 }}
                          whileInView={{ scaleX: 1 }}
                          viewport={{ once: true }}
                          transition={{ duration: 0.7, delay: 0.1 + idx * 0.06, ease: [0.22, 1, 0.36, 1] }}
                          style={{ width: `${progressPct}%`, transformOrigin: 'left center' }}
                          className={`h-full rounded-full ${
                            mult >= 1.3
                              ? 'bg-gradient-to-r from-[var(--brand)] to-[var(--green)]'
                              : 'bg-[var(--brand)]'
                          }`}
                        />
                      </div>
                    </div>

                    <p className="mt-3.5 text-[13px] leading-relaxed text-[var(--ink-2)] line-clamp-2 m-0">
                      {c.one_liner_zh || copy.stage.oracleFallbackLine}
                    </p>

                    <div className="mt-4 pt-3 border-t border-[var(--border-soft)] flex items-center justify-between text-[13px] text-[var(--muted)] mono-num">
                      <span>
                        {copy.proof.firstSeenPrefix} {c.first_seen_at.slice(0, 10)}
                      </span>
                      <ArrowUpRight
                        size={14}
                        className="text-[var(--muted)] group-hover:text-[var(--brand)] group-hover:translate-x-0.5 group-hover:-translate-y-0.5 ar-ease"
                      />
                    </div>
                  </SpotlightSurface>
                </motion.button>
              );
            })}
          </div>

          <div className="mt-8 flex justify-end">
            <button
              type="button"
              onClick={() => onEnterWorkspace('oracle')}
              className="text-[14px] font-medium text-[var(--brand)] hover:opacity-80 inline-flex items-center gap-1.5 ar-ease"
            >
              <span>{copy.proof.viewFullLedgerBtn}</span>
              <ArrowUpRight size={15} />
            </button>
          </div>
        </div>
      </section>

      {/* Section: Interactive Daily Workflow with Spring Rail + Smooth AnimatePresence Stage */}
      <section id="workflow" className="py-20 sm:py-28 border-t border-[var(--border-soft)]">
        <div className="max-w-[1140px] mx-auto px-6">
          <div className="max-w-2xl">
            <h2 className="ar-heading text-[28px] sm:text-[36px] font-semibold tracking-[-0.03em] text-[var(--ink)] m-0 leading-[1.15]">
              {copy.workflow.heading}
            </h2>
            <p className="mt-4 text-[15px] sm:text-[16px] leading-relaxed text-[var(--ink-2)] m-0">
              {copy.workflow.subtitle}
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-5 divide-y divide-[var(--border-soft)] border-y border-[var(--border-soft)]">
              {steps.map((st, idx) => {
                const active = idx === activeStepIdx;
                return (
                  <button
                    key={st.id}
                    type="button"
                    data-testid={`landing-workflow-step-${idx + 1}`}
                    onClick={() => setActiveStepIdx(idx)}
                    className={`relative w-full text-left py-4 px-4 flex items-start gap-3 ar-ease ${
                      active ? 'bg-[var(--brand-soft)]/45' : 'hover:bg-[var(--hover)]/65'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="landing-flow-rail"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                        className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[var(--brand)]"
                      />
                    )}
                    <div className="min-w-0 flex-1 pl-1">
                      <div className={`text-[13px] font-semibold ${active ? 'text-[var(--brand)]' : 'text-[var(--muted)]'}`}>
                        {st.tag}
                      </div>
                      <div className={`mt-1 text-[15px] font-semibold ${active ? 'text-[var(--ink)]' : 'text-[var(--ink-2)]'}`}>
                        {st.title}
                      </div>
                      <div className="mt-1 text-[13px] text-[var(--muted)]">{st.actionHint}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="lg:col-span-7">
              <SpotlightSurface
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-7 sm:p-9"
                spotColor="rgba(139, 116, 255, 0.13)"
              >
                <AnimatePresence mode="wait">
                  <motion.div
                    key={activeStep.id}
                    initial={reduced ? false : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? undefined : { opacity: 0, y: -8 }}
                    transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                    className="space-y-6"
                  >
                    <div className="space-y-3">
                      <div className="text-[13px] font-semibold text-[var(--brand)]">
                        {activeStep.tag} · {activeStep.actionHint}
                      </div>
                      <h3 className="ar-heading text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink)] m-0">
                        {activeStep.title}
                      </h3>
                      <p className="text-[15px] leading-relaxed text-[var(--ink-2)] m-0">
                        {activeStep.summary}
                      </p>
                    </div>

                    <ul className="space-y-3 pt-5 border-t border-[var(--border-soft)] m-0 p-0 list-none">
                      {activeStep.points.map((pt) => (
                        <li key={pt} className="flex items-start gap-3 text-[15px] text-[var(--ink-2)] leading-relaxed">
                          <span className="mt-2 h-1.5 w-1.5 rounded-full bg-[var(--green)] shrink-0" />
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="pt-5 border-t border-[var(--border-soft)] flex items-center justify-between gap-4 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onEnterWorkspace(activeStep.tab)}
                        className="text-[14px] font-semibold text-[var(--ink)] hover:text-[var(--brand)] inline-flex items-center gap-1.5 ar-ease"
                      >
                        <span>{activeStep.ctaLabel}</span>
                        <ArrowUpRight size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={onStartTour}
                        className="text-[14px] font-medium text-[var(--brand)] hover:opacity-80 inline-flex items-center gap-1.5 ar-ease"
                      >
                        <span>{copy.workflow.startTourBtn}</span>
                        <ArrowRight size={15} />
                      </button>
                    </div>
                  </motion.div>
                </AnimatePresence>
              </SpotlightSurface>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
