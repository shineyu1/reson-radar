import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ChevronDown, Eye, Lock, Scale, ShieldCheck } from 'lucide-react';
import type { LandingCopyDict } from '../../lib/landing-copy';
import { SpotlightSurface } from './MotionPrimitives';

interface LandingTrustAndFaqProps {
  charter: LandingCopyDict['charter'];
  faq: LandingCopyDict['faq'];
}

const RULE_ICONS = [Eye, Scale, ShieldCheck, Lock] as const;

export function LandingTrustAndFaq({ charter, faq }: LandingTrustAndFaqProps) {
  const reduced = useReducedMotion();
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  return (
    <>
      {/* User-Facing Zero-Shill Trust Charter (Architectural 2x2 Spotlight Grid) */}
      <section
        id="charter"
        data-testid="landing-zero-shill-charter"
        className="py-20 sm:py-28 border-t border-[var(--border-soft)] bg-[var(--surface)]/35"
      >
        <div className="max-w-[1140px] mx-auto px-6">
          <div className="max-w-2xl space-y-3">
            <h2 className="ar-heading text-[28px] sm:text-[36px] font-semibold tracking-[-0.03em] text-[var(--ink)] m-0 leading-[1.15]">
              {charter.heading}
            </h2>
            <p className="text-[15px] sm:text-[16px] leading-relaxed text-[var(--ink-2)] m-0">
              {charter.subtitle}
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 md:grid-cols-2 border-t border-[var(--border-soft)]">
            {charter.rules.map((rule, idx) => {
              const Icon = RULE_ICONS[idx] ?? ShieldCheck;
              return (
                <SpotlightSurface
                  key={rule.id}
                  spotColor="rgba(139, 116, 255, 0.11)"
                  className={`border-b border-[var(--border-soft)] ${
                    idx % 2 === 0 ? 'md:border-r md:border-[var(--border-soft)]' : ''
                  }`}
                >
                  <div
                    data-testid={`landing-charter-rule-${idx + 1}`}
                    className={`py-8 ${idx % 2 === 0 ? 'md:pr-10' : 'md:pl-10'} space-y-3`}
                  >
                    <span className="h-9 w-9 rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center">
                      <Icon size={17} strokeWidth={1.85} />
                    </span>
                    <h3 className="ar-heading text-[18px] font-semibold text-[var(--ink)] m-0">
                      {rule.title}
                    </h3>
                    <p className="text-[15px] leading-relaxed text-[var(--ink-2)] m-0">
                      {rule.body}
                    </p>
                  </div>
                </SpotlightSurface>
              );
            })}
          </div>

          <div className="mt-6 flex items-center gap-2.5 text-[13px] text-[var(--muted)]">
            <span className="h-2 w-2 rounded-full bg-[var(--green)] shrink-0" />
            <span>{charter.firewallNote}</span>
          </div>
        </div>
      </section>

      {/* Clean Spring Accordion FAQ */}
      <section id="faq" className="py-20 sm:py-28 border-t border-[var(--border-soft)]">
        <div className="max-w-[780px] mx-auto px-6">
          <h2 className="ar-heading text-[28px] sm:text-[36px] font-semibold tracking-[-0.03em] text-[var(--ink)] m-0">
            {faq.heading}
          </h2>

          <div className="mt-10 divide-y divide-[var(--border-soft)] border-y border-[var(--border-soft)]">
            {faq.items.map((item, idx) => {
              const open = openFaqIdx === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpenFaqIdx(open ? null : idx)}
                    className="w-full py-5 text-left flex items-center justify-between gap-4 text-[15px] font-semibold text-[var(--ink)] hover:text-[var(--brand)] ar-ease"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      size={17}
                      className={`shrink-0 text-[var(--muted)] transition-transform duration-200 ${
                        open ? 'rotate-180 text-[var(--brand)]' : ''
                      }`}
                    />
                  </button>
                  <AnimatePresence initial={false}>
                    {open && (
                      <motion.div
                        initial={reduced ? false : { height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={reduced ? undefined : { height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                        className="overflow-hidden"
                      >
                        <p className="pb-5 text-[15px] leading-relaxed text-[var(--ink-2)] m-0 pr-8">
                          {item.a}
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </>
  );
}
