import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowUpRight, Compass, Flame, Radar, ShieldCheck, Users } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { ResonMark } from '../ResonMark';
import { formatFollowers, formatShortChain } from '../../lib/format';
import type { LandingCopyDict } from '../../lib/landing-copy';
import type { NavTab, OracleEarlyCaptureProof } from '../../types/api';
import { AnimatedBeam, BorderTrail, SpotlightSurface } from './MotionPrimitives';

interface LandingResonanceEngineProps {
  copy: LandingCopyDict['engine'];
  proofs: OracleEarlyCaptureProof[];
  risksAvoided: number;
  onEnterWorkspace: (tab?: NavTab, focus?: string | null) => void;
}

const SOURCE_ICONS = [Users, Radar, Compass, Flame] as const;

const FALLBACK_OUTPUTS: OracleEarlyCaptureProof[] = [
  {
    handle: 'longyunetwork',
    display_name: 'LONGYU Network',
    chain: 'bsc',
    grade: 'S',
    avatar_url: '',
    one_liner_zh: 'BNB 链上可挖矿的 EVM L2，250ms 出块与早期锁仓窗口',
    first_seen_at: '2026-11-25',
    first_seen_followers: 496,
    current_followers: 11000,
    growth_multiple: 22.2,
    smart_scout_count: 11,
  },
  {
    handle: 'gama_giwa',
    display_name: 'GAMA',
    chain: 'giwa',
    grade: 'A',
    avatar_url: '',
    one_liner_zh: 'GIWA 生态早期发射台，低粉阶段即获 18 位聪明钱同步关注',
    first_seen_at: '2026-11-24',
    first_seen_followers: 944,
    current_followers: 6100,
    growth_multiple: 6.5,
    smart_scout_count: 18,
  },
  {
    handle: 'one_launchpad',
    display_name: 'ONE LaunchPad',
    chain: 'bsc',
    grade: 'A',
    avatar_url: '',
    one_liner_zh: 'BNB Chain 早期 Meme 预售发射台，250 粉阶段即被雷达捕获',
    first_seen_at: '2026-11-22',
    first_seen_followers: 250,
    current_followers: 1300,
    growth_multiple: 5.2,
    smart_scout_count: 12,
  },
];

export function LandingResonanceEngine({
  copy,
  proofs,
  risksAvoided,
  onEnterWorkspace,
}: LandingResonanceEngineProps) {
  const reduced = useReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const coreRef = useRef<HTMLDivElement>(null);
  const srcRef0 = useRef<HTMLDivElement>(null);
  const srcRef1 = useRef<HTMLDivElement>(null);
  const srcRef2 = useRef<HTMLDivElement>(null);
  const srcRef3 = useRef<HTMLDivElement>(null);
  const outRef0 = useRef<HTMLButtonElement>(null);
  const outRef1 = useRef<HTMLButtonElement>(null);
  const outRef2 = useRef<HTMLButtonElement>(null);

  const srcRefs = [srcRef0, srcRef1, srcRef2, srcRef3];
  const outRefs = [outRef0, outRef1, outRef2];

  const [selectedOut, setSelectedOut] = useState(0);
  const [filterIdx, setFilterIdx] = useState(0);

  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(() => {
      setFilterIdx((prev) => (prev + 1) % copy.noiseFilters.length);
    }, 2800);
    return () => window.clearInterval(timer);
  }, [copy.noiseFilters.length, reduced]);

  const outputs = (proofs.length >= 3 ? proofs : FALLBACK_OUTPUTS).slice(0, 3);
  const focused = outputs[selectedOut] ?? outputs[0];

  return (
    <section
      id="engine"
      data-testid="landing-resonance-engine"
      className="py-20 sm:py-28 border-t border-[var(--border-soft)]"
    >
      <div className="max-w-[1140px] mx-auto px-6">
        <motion.div
          initial={reduced ? false : { opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-80px' }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="max-w-2xl"
        >
          <h2 className="ar-heading text-[28px] sm:text-[36px] font-semibold tracking-[-0.03em] text-[var(--ink)] m-0 leading-[1.15]">
            {copy.heading}
          </h2>
          <p className="mt-4 text-[15px] sm:text-[16px] leading-relaxed text-[var(--ink-2)] m-0">
            {copy.subtitle}
          </p>
        </motion.div>

        {/* Interactive 3-Column Signal-to-Noise Animated Beam Architecture */}
        <div
          ref={containerRef}
          className="mt-12 relative rounded-2xl border border-[var(--border)] bg-[var(--surface)]/75 p-6 sm:p-10 overflow-hidden"
        >
          {/* Ambient center glow */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(45% 60% at 50% 50%, rgba(139, 116, 255, 0.11) 0%, rgba(52, 211, 153, 0.04) 45%, transparent 78%)',
            }}
          />

          {/* Curved GPU Animated Beams (Desktop lg+) */}
          <div className="hidden lg:block">
            {srcRefs.map((ref, idx) => (
              <AnimatedBeam
                key={`in-${idx}`}
                containerRef={containerRef}
                fromRef={ref}
                toRef={coreRef}
                curvature={(idx - 1.5) * 28}
                duration={3.0 + idx * 0.35}
                delay={idx * 0.4}
                gradientStartColor="#8B74FF"
                gradientStopColor="#A78BFA"
              />
            ))}
            {outRefs.map((ref, idx) => (
              <AnimatedBeam
                key={`out-${idx}`}
                containerRef={containerRef}
                fromRef={coreRef}
                toRef={ref}
                curvature={(idx - 1) * 34}
                duration={2.4}
                delay={idx * 0.25}
                active={idx === selectedOut}
                gradientStartColor="#8B74FF"
                gradientStopColor="#34D399"
              />
            ))}
          </div>

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-6 items-center">
            {/* Left: 4 Signal Sources */}
            <div className="lg:col-span-4 space-y-3">
              <div className="text-[13px] font-medium text-[var(--muted)] mb-2">{copy.sourcesTitle}</div>
              {copy.sources.map((src, idx) => {
                const Icon = SOURCE_ICONS[idx] ?? Radar;
                return (
                  <div
                    key={src.id}
                    ref={srcRefs[idx]}
                    className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/85 px-4 py-3 flex items-start gap-3"
                  >
                    <span className="mt-0.5 h-8 w-8 rounded-lg bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
                      <Icon size={16} strokeWidth={1.8} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold text-[var(--ink)]">{src.title}</div>
                      <div className="mt-0.5 text-[13px] text-[var(--muted)] leading-snug">{src.detail}</div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Center: Reson Aperture Core */}
            <div className="lg:col-span-4 flex flex-col items-center justify-center text-center py-4">
              <div
                ref={coreRef}
                className="relative h-32 w-32 rounded-3xl border border-[var(--brand-border)] bg-[var(--bg)] shadow-[var(--shadow-lg)] flex items-center justify-center"
              >
                <BorderTrail size={92} duration={6} />
                <div
                  aria-hidden="true"
                  className="absolute -inset-4 rounded-full border border-[var(--brand)]/20 pointer-events-none"
                  style={reduced ? undefined : { animation: 'ar-aperture-breathe 4.5s ease-in-out infinite' }}
                />
                <ResonMark size={52} />
              </div>

              <div className="mt-5 text-[16px] font-semibold text-[var(--ink)]">{copy.coreTitle}</div>
              <div className="mt-1 text-[13px] text-[var(--muted)]">{copy.coreCaption}</div>

              <div className="mt-4 h-7 flex items-center justify-center overflow-hidden">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={filterIdx}
                    initial={reduced ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? undefined : { opacity: 0, y: -8 }}
                    transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                    className="inline-flex items-center gap-1.5 text-[13px] text-[var(--green)] font-medium"
                  >
                    <ShieldCheck size={14} strokeWidth={2} />
                    <span>{copy.noiseFilters[filterIdx]}</span>
                  </motion.div>
                </AnimatePresence>
              </div>

              <div className="mt-2 text-[13px] text-[var(--muted)] mono-num">
                {copy.blockedPrefix}{' '}
                <span className="font-semibold text-[var(--amber-ink)]">{risksAvoided.toLocaleString('en-US')}</span>{' '}
                {copy.blockedSuffix}
              </div>
            </div>

            {/* Right: 3 Interactive Captured Winners */}
            <div className="lg:col-span-4 space-y-3">
              <div className="flex items-center justify-between text-[13px] text-[var(--muted)] mb-2">
                <span>{copy.outputsTitle}</span>
                <span>{copy.clickHint}</span>
              </div>
              {outputs.map((item, idx) => {
                const isSelected = idx === selectedOut;
                const mult =
                  item.first_seen_followers > 0 && item.current_followers > item.first_seen_followers
                    ? item.current_followers / item.first_seen_followers
                    : 0;
                return (
                  <button
                    key={item.handle}
                    ref={outRefs[idx]}
                    type="button"
                    data-testid={`landing-engine-output-${idx}`}
                    onClick={() => setSelectedOut(idx)}
                    className={`w-full text-left rounded-xl border p-3.5 ar-ease ${
                      isSelected
                        ? 'border-[var(--green-border)] bg-[var(--bg)] shadow-[var(--shadow-sm)]'
                        : 'border-[var(--border)] bg-[var(--bg)]/60 hover:bg-[var(--bg)]'
                    }`}
                  >
                    <SpotlightSurface
                      spotColor={isSelected ? 'rgba(52, 211, 153, 0.14)' : 'rgba(139, 116, 255, 0.11)'}
                      size={200}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="relative shrink-0">
                            <Avatar src={item.avatar_url} handle={item.handle} name={item.display_name} size={34} />
                            <span className="absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-[var(--bg)]">
                              <ChainIcon slug={item.chain} name={formatShortChain(item.chain)} size={14} />
                            </span>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[14px] font-semibold text-[var(--ink)] truncate">
                              {item.display_name}
                            </div>
                            <div className="text-[13px] text-[var(--muted)] mono-num">
                              {formatFollowers(item.first_seen_followers)} → {formatFollowers(item.current_followers)}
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
                            : `${item.smart_scout_count} 关注`}
                        </span>
                      </div>
                    </SpotlightSurface>
                  </button>
                );
              })}

              {focused && (
                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onEnterWorkspace('discover', focused.handle)}
                    className="text-[13px] font-medium text-[var(--brand)] hover:opacity-80 inline-flex items-center gap-1 ar-ease"
                  >
                    <span>{copy.openProjectBtn}</span>
                    <ArrowUpRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
