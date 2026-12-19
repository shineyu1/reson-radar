import { ArrowRight, Check, Loader2, ShieldCheck } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { BillingOrder, PersonalBillingCycle } from '../types/api';
import { ChainIcon } from './ChainIcon';
import {
  FREE_FEATURES,
  getPaymentRail,
  PAYMENT_RAILS,
  PERSONAL_CYCLES,
  PRO_FEATURES,
} from './upgrade-plan-config';
import { UpgradeRedeemInline } from './UpgradeRedeemAndAffiliatePanel';

interface UpgradePlanStepProps {
  cycle: PersonalBillingCycle;
  onSelectCycle: (cycle: PersonalBillingCycle) => void;
  chain: BillingOrder['chain_code'];
  onSelectChain: (chain: BillingOrder['chain_code']) => void;
  isAuthenticated: boolean;
  busy: boolean;
  error: string | null;
  onCreateOrder: () => void;
  onRequireAuth: () => void;
  onRedeemed: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function UpgradePlanStep({
  cycle,
  onSelectCycle,
  chain,
  onSelectChain,
  isAuthenticated,
  busy,
  error,
  onCreateOrder,
  onRequireAuth,
  onRedeemed,
  onToast,
}: UpgradePlanStepProps) {
  const { pick } = useI18n();
  const selectedPlan = PERSONAL_CYCLES.find((c) => c.cycle === cycle) || PERSONAL_CYCLES[2];
  const selectedRail = getPaymentRail(chain);

  return (
    <div className="space-y-4">
      <div className="flex justify-center">
        <div className="w-full sm:w-auto rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] p-1 grid grid-cols-3 sm:inline-flex items-center gap-1">
          {PERSONAL_CYCLES.map((item) => {
            const active = cycle === item.cycle;
            return (
              <button
                key={item.cycle}
                type="button"
                data-testid={`cycle-${item.cycle}`}
                onClick={() => onSelectCycle(item.cycle)}
                className={`px-2.5 sm:px-3.5 py-1.5 rounded-lg inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 text-xs ar-ease ${
                  active
                    ? 'bg-[var(--surface-elev)] text-[var(--ink)] font-semibold border border-[var(--border)] shadow-[var(--shadow-sm)]'
                    : 'border border-transparent text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                <span className="whitespace-nowrap">{pick(item.labelZh, item.labelEn)}</span>
                <span
                  className={`text-[11px] mono-num whitespace-nowrap ${
                    active ? 'text-[var(--ink-2)]' : 'text-[var(--muted)]'
                  }`}
                >
                  {item.perMonth}/{pick('月', 'mo')}
                </span>
                {item.pillZh && (
                  <span className="rounded-full bg-[var(--green-soft)] border border-[var(--green-border)] px-1.5 py-0.5 text-[10px] leading-none font-semibold text-[var(--green)] whitespace-nowrap">
                    {pick(item.pillZh, item.pillEn || item.pillZh)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 items-stretch">
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/75 p-4 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <span className="ar-heading text-[15px] text-[var(--ink)]">{pick('Free 体验版', 'Free')}</span>
            <span className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
              {pick('基础权限', 'Starter')}
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-1.5">
            <span className="ar-heading text-[28px] leading-none font-bold mono-num text-[var(--ink)]">$0</span>
            <span className="text-xs text-[var(--muted)]">/ {pick('永久免费', 'forever')}</span>
          </div>
          <p className="mt-1.5 mb-0 text-[11.5px] text-[var(--muted)]">
            {pick('公开延迟情报流与多链生态基础浏览', 'Public delayed signals & basic chain explorer')}
          </p>
          <div className="my-3 border-t border-[var(--border)]" />
          <ul className="m-0 p-0 list-none space-y-2.5 text-xs text-[var(--ink-2)]">
            {FREE_FEATURES.map((f) => (
              <li key={f.en} className="flex items-start gap-2">
                <span className="mt-0.5 h-4 w-4 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[var(--muted)] inline-flex items-center justify-center shrink-0">
                  <Check size={10.5} strokeWidth={2.4} />
                </span>
                <span className="leading-snug">{pick(f.zh, f.en)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-auto pt-4 text-[11px] text-[var(--muted)]">
            {pick('免连钱包 · 随时可按需升级', 'Wallet-free · Upgrade anytime')}
          </div>
        </section>

        <section
          data-testid="tier-pro"
          className="rounded-xl border border-[var(--brand)] bg-[var(--surface)] p-4 flex flex-col relative overflow-hidden"
          style={{
            backgroundImage: 'linear-gradient(180deg, var(--brand-soft) 0%, transparent 42%)',
            boxShadow: '0 0 0 1px var(--brand-border), 0 12px 28px -14px rgba(110, 86, 207, 0.30)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="ar-heading text-[15px] text-[var(--ink)]">{pick('Reson Pro 会员', 'Reson Pro')}</span>
            <span className="rounded-md bg-[var(--brand)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-btn-fg)]">
              {pick('推荐', 'Recommended')}
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 flex-wrap">
            <span className="ar-heading text-[28px] leading-none font-bold mono-num text-[var(--ink)]">
              {selectedPlan.perMonth}
            </span>
            <span className="text-xs text-[var(--muted)]">/ {pick('月', 'mo')}</span>
            {selectedPlan.saveUsd && (
              <>
                <span className="text-xs mono-num text-[var(--muted-2)] line-through">$29</span>
                <span className="rounded-md bg-[var(--green-soft)] border border-[var(--green-border)] px-1.5 py-0.5 text-[10.5px] leading-none font-semibold mono-num text-[var(--green)]">
                  {pick(`省 $${selectedPlan.saveUsd}`, `Save $${selectedPlan.saveUsd}`)}
                </span>
              </>
            )}
          </div>
          <p className="mt-1.5 mb-0 text-[11.5px] mono-num text-[var(--ink-2)]">
            {pick(selectedPlan.billedZh, selectedPlan.billedEn)}
          </p>
          <div className="my-3 border-t border-[var(--brand-border)]/50" />
          <ul className="m-0 p-0 list-none space-y-2 text-xs">
            {PRO_FEATURES.map((f) => (
              <li key={f.titleEn} className="flex items-start gap-2">
                <span className="mt-0.5 h-4 w-4 rounded-full bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
                  <Check size={11} strokeWidth={2.6} />
                </span>
                <span className="leading-snug">
                  <strong className="font-semibold text-[var(--ink)]">{pick(f.titleZh, f.titleEn)}</strong>
                  <span className="text-[var(--muted)]">
                    {pick('：', ': ')}
                    {pick(f.descZh, f.descEn)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--ink-2)]">
            {pick('选择链上支付网络', 'Select Payment Network')}
          </span>
          <span className="text-[11px] text-[var(--muted)]">
            {pick('稳定币直付 · 1–2 分钟自动开通', 'Direct stablecoin · Auto-activates in 1–2 min')}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {PAYMENT_RAILS.map((r) => {
            const active = chain === r.code;
            return (
              <button
                key={r.code}
                type="button"
                data-testid={`rail-${r.code}`}
                onClick={() => onSelectChain(r.code)}
                className={`last:col-span-2 sm:last:col-span-1 rounded-xl border px-2.5 py-2 text-left ar-ease ${
                  active
                    ? 'border-[var(--brand)] bg-[var(--brand-soft)] shadow-[0_0_0_1px_var(--brand-border)]'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)]'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <ChainIcon slug={r.iconSlug} name={r.name} size={17} />
                  <span className="text-xs font-semibold text-[var(--ink)] truncate">{r.name}</span>
                  <span className="ml-auto text-[10px] font-semibold mono-num text-[var(--muted)] shrink-0">
                    {r.token}
                  </span>
                </div>
                <div
                  className={`mt-1 text-[10.5px] truncate ${
                    r.recommended ? 'font-medium text-[var(--green)]' : 'text-[var(--muted)]'
                  }`}
                >
                  {pick(r.hintZh, r.hintEn)}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3 py-2 text-xs text-[var(--rose)]">
          {error}
        </div>
      )}

      <div className="space-y-2">
        <button
          type="button"
          disabled={busy}
          data-testid="create-order-btn"
          onClick={onCreateOrder}
          className="w-full h-11 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.99] ar-ease ar-cta-sheen disabled:opacity-60"
        >
          {busy && <Loader2 size={15} className="animate-spin" />}
          <span>
            {isAuthenticated
              ? pick(
                  `继续链上支付 · $${selectedPlan.priceUsd} USD (${selectedRail.name} ${selectedRail.token})`,
                  `Continue to Pay · $${selectedPlan.priceUsd} USD (${selectedRail.name} ${selectedRail.token})`
                )
              : pick('请先登录后订阅', 'Sign in to Subscribe')}
          </span>
          {!busy && <ArrowRight size={15} />}
        </button>
        <div className="flex items-center justify-center gap-1.5 text-[11.5px] text-[var(--muted)] text-center">
          <ShieldCheck size={13} className="text-[var(--green)] shrink-0" />
          <span>
            {pick('链上直付自动开通 · 无需绑卡 · 无自动扣费', 'Instant on-chain activation · No card · No auto-renew')}
          </span>
        </div>
      </div>

      <UpgradeRedeemInline
        isAuthenticated={isAuthenticated}
        onRequireAuth={onRequireAuth}
        onRedeemed={onRedeemed}
        onToast={onToast}
      />
    </div>
  );
}
