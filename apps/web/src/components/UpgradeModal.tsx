import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import { createBillingOrder, fetchBillingOrderStatus, submitBillingOrderTxHash } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { BillingOrder, PersonalBillingCycle } from '../types/api';
import { ResonMark } from './ResonMark';
import { PERSONAL_CYCLES } from './upgrade-plan-config';
import { UpgradeCheckoutStep } from './UpgradeCheckoutStep';
import { UpgradePlanStep } from './UpgradePlanStep';

interface UpgradeModalProps {
  open: boolean;
  isAuthenticated: boolean;
  onClose: () => void;
  onRequireAuth: () => void;
  onPaid: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function UpgradeModal({
  open,
  isAuthenticated,
  onClose,
  onRequireAuth,
  onPaid,
  onToast,
}: UpgradeModalProps) {
  const { pick, t } = useI18n();
  const [cycle, setCycle] = useState<PersonalBillingCycle>('yearly');
  const [chain, setChain] = useState<BillingOrder['chain_code']>('usdc.base');
  const [order, setOrder] = useState<BillingOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [txHashInput, setTxHashInput] = useState('');
  const [submittingHash, setSubmittingHash] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopPolling();
      setErr(null);
      return () => stopPolling();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      stopPolling();
    };
  }, [open, onClose]);

  if (!open) return null;

  const selectedPlan = PERSONAL_CYCLES.find((c) => c.cycle === cycle) || PERSONAL_CYCLES[2];
  const isCheckout = Boolean(order);

  const handleCreateOrder = async () => {
    if (!isAuthenticated) {
      onClose();
      onRequireAuth();
      return;
    }
    setBusy(true);
    setErr(null);
    stopPolling();
    try {
      const created = await createBillingOrder({
        plan_tier: 'pro',
        billing_cycle: cycle,
        chain_code: chain,
      });
      setOrder(created);
      timerRef.current = window.setInterval(async () => {
        try {
          const latest = await fetchBillingOrderStatus(created.order_id);
          setOrder(latest);
          if (latest.status === 'paid') {
            stopPolling();
            onToast(pick('支付已确认，Pro 权益已立即开通', 'Payment confirmed — Pro unlocked!'), 'success');
            onPaid();
            onClose();
          } else if (latest.status === 'expired' || latest.status === 'cancelled') {
            stopPolling();
          }
        } catch {
          // ignore transient poll error
        }
      }, 2000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : pick('创建订单失败', 'Order creation failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitTxHash = async () => {
    if (!order || !txHashInput.trim() || submittingHash) return;
    setSubmittingHash(true);
    setErr(null);
    try {
      const updated = await submitBillingOrderTxHash(order.order_id, txHashInput.trim());
      setOrder(updated);
      if (updated.status === 'paid') {
        stopPolling();
        onToast(pick('链上交易已核验，Pro 权益已立即开通', 'On-chain tx verified — Pro unlocked!'), 'success');
        onPaid();
        onClose();
      } else {
        onToast(pick('交易哈希已提交，等待区块确认', 'Tx hash submitted for confirmation'), 'info');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : pick('交易哈希核验失败', 'Tx hash verification failed'));
    } finally {
      setSubmittingHash(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-[4px] p-3 sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="upgrade-modal"
        className={`w-full ${isCheckout ? 'max-w-[540px]' : 'max-w-[760px]'} rounded-2xl border border-[var(--border)] bg-[var(--surface-elev)] overflow-hidden shadow-[var(--shadow-lg)] transition-[max-width] duration-200`}
      >
        <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <ResonMark size={24} />
            <h3 className="ar-heading text-title text-[var(--ink)] m-0 truncate">{t('upgrade.title')}</h3>
            <span className="rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10.5px] leading-none font-semibold tracking-wide text-[var(--brand)] shrink-0">
              PRO
            </span>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <span className="sm:hidden rounded-full border border-[var(--border)] bg-[var(--surface-sub)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ink-2)] mono-num">
              {isCheckout ? pick('2/2 链上付款', '2/2 Pay') : pick('1/2 选择方案', '1/2 Plan')}
            </span>

            <div className="hidden sm:flex items-center gap-1.5 text-[11.5px]">
              <span className={`inline-flex items-center gap-1.5 ${isCheckout ? 'text-[var(--muted)]' : 'text-[var(--ink)] font-semibold'}`}>
                <span
                  className={`h-4 w-4 rounded-full text-[10px] font-bold inline-flex items-center justify-center ${
                    isCheckout
                      ? 'bg-[var(--green-soft)] text-[var(--green)] border border-[var(--green-border)]'
                      : 'bg-[var(--brand)] text-[var(--accent-btn-fg)]'
                  }`}
                >
                  {isCheckout ? <Check size={10} strokeWidth={2.6} /> : '1'}
                </span>
                <span>{pick('选择方案', 'Select Plan')}</span>
              </span>
              <ChevronRight size={12} className="text-[var(--muted-2)]" />
              <span className={`inline-flex items-center gap-1.5 ${isCheckout ? 'text-[var(--ink)] font-semibold' : 'text-[var(--muted)]'}`}>
                <span
                  className={`h-4 w-4 rounded-full text-[10px] font-bold inline-flex items-center justify-center ${
                    isCheckout
                      ? 'bg-[var(--brand)] text-[var(--accent-btn-fg)]'
                      : 'bg-[var(--surface-sub)] text-[var(--muted)] border border-[var(--border)]'
                  }`}
                >
                  2
                </span>
                <span>{pick('链上付款', 'On-chain Pay')}</span>
              </span>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={pick('关闭', 'Close')}
              className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] ar-ease"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="p-4 sm:px-6 sm:py-5 max-h-[88vh] overflow-y-auto">
          {!order ? (
            <UpgradePlanStep
              cycle={cycle}
              onSelectCycle={setCycle}
              chain={chain}
              onSelectChain={setChain}
              isAuthenticated={isAuthenticated}
              busy={busy}
              error={err}
              onCreateOrder={() => void handleCreateOrder()}
              onRequireAuth={() => {
                onClose();
                onRequireAuth();
              }}
              onRedeemed={() => {
                onPaid();
                onClose();
              }}
              onToast={onToast}
            />
          ) : (
            <UpgradeCheckoutStep
              order={order}
              cycleLabel={pick(selectedPlan.labelZh, selectedPlan.labelEn)}
              durationDays={order.duration_days ?? selectedPlan.days}
              txHashInput={txHashInput}
              onTxHashChange={setTxHashInput}
              submittingHash={submittingHash}
              onSubmitTxHash={() => void handleSubmitTxHash()}
              error={err}
              onBack={() => {
                stopPolling();
                setOrder(null);
                setErr(null);
                setTxHashInput('');
              }}
              onToast={onToast}
            />
          )}
        </div>
      </div>
    </div>
  );
}
