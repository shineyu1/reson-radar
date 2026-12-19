import { useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronUp, Copy, Loader2, ShieldCheck } from 'lucide-react';
import { copyTextSafe } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { LocalQrCode } from '../lib/qr';
import type { BillingOrder } from '../types/api';
import { ChainIcon } from './ChainIcon';
import { LiveCountdown } from './LiveCountdown';
import { getPaymentRail } from './upgrade-plan-config';

function formatRemaining(remainingMs: number, expiredLabel: string): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return expiredLabel;
  const totalSec = Math.floor(remainingMs / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

interface UpgradeCheckoutStepProps {
  order: BillingOrder;
  cycleLabel: string;
  durationDays: number;
  txHashInput: string;
  onTxHashChange: (value: string) => void;
  submittingHash: boolean;
  onSubmitTxHash: () => void;
  error: string | null;
  onBack: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function UpgradeCheckoutStep({
  order,
  cycleLabel,
  durationDays,
  txHashInput,
  onTxHashChange,
  submittingHash,
  onSubmitTxHash,
  error,
  onBack,
  onToast,
}: UpgradeCheckoutStepProps) {
  const { pick } = useI18n();
  const [copiedField, setCopiedField] = useState<'amt' | 'addr' | null>(null);
  const [txOpen, setTxOpen] = useState(true);

  const rail = getPaymentRail(order.chain_code);
  const isExpired = order.status === 'expired' || order.status === 'cancelled';
  const tokenSymbol = order.token_symbol || rail.token;

  const handleCopy = async (val: string, field: 'amt' | 'addr') => {
    if (!val) return;
    if (await copyTextSafe(val)) {
      setCopiedField(field);
      onToast(
        field === 'amt'
          ? pick('已复制精确转账金额', 'Exact amount copied')
          : pick('已复制收款地址', 'Deposit address copied'),
        'success'
      );
      window.setTimeout(() => setCopiedField(null), 1600);
    }
  };

  return (
    <div data-testid="checkout-order-card" className="space-y-4">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-[var(--ink)]">Reson Pro</span>
          <span className="text-[var(--muted-2)]">·</span>
          <span className="text-[var(--ink-2)]">
            {cycleLabel} ({durationDays}{pick('天', 'd')})
          </span>
        </div>

        {isExpired ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--rose-border)] bg-[var(--rose-soft)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--rose)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--rose)]" />
            <span>{pick('订单已过期', 'Order expired')}</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--amber-ink)]">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--amber)] opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--amber)]" />
            </span>
            <span>{pick('等待链上到账', 'Awaiting on-chain payment')}</span>
            <span className="opacity-50">·</span>
            <LiveCountdown
              target={order.expires_at}
              render={(_now, rem) => formatRemaining(rem, pick('已过期', 'Expired'))}
            />
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[176px_minmax(0,1fr)] gap-4 items-start">
        <div className="flex flex-col items-center gap-2.5">
          <div className="rounded-xl border border-[var(--border)] bg-white p-3 shadow-[var(--shadow-sm)] flex flex-col items-center">
            <LocalQrCode
              value={order.pay_address || order.order_id}
              size={148}
              ariaLabel="Payment QR"
              className="border-0 rounded-none"
            />
            <span className="mt-1.5 text-[10.5px] font-medium text-[#64748B]">
              {pick('钱包扫码转账', 'Scan with wallet')}
            </span>
          </div>

          <div className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 flex items-center justify-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
            <ChainIcon slug={rail.iconSlug} name={rail.name} size={17} />
            <span>{rail.name} · {tokenSymbol}</span>
          </div>
        </div>

        <div className="space-y-3 min-w-0">
          <div className="rounded-xl border border-[var(--green-border)] bg-[var(--green-soft)] p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
                {pick('精确转账金额', 'Exact Amount')}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(order.actual_amount, 'amt')}
                className="h-6 px-2 rounded-md border border-[var(--green-border)] bg-[var(--surface-elev)] hover:bg-[var(--hover)] text-[11px] font-semibold text-[var(--green)] inline-flex items-center gap-1 ar-ease"
              >
                {copiedField === 'amt' ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedField === 'amt' ? pick('已复制', 'Copied') : pick('复制', 'Copy')}</span>
              </button>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-[22px] leading-tight font-bold tracking-tight mono-num text-[var(--ink)]">
                {order.actual_amount}
              </span>
              <span className="text-xs font-semibold mono-num text-[var(--green)]">{tokenSymbol}</span>
            </div>
            <p className="m-0 text-[11px] leading-snug text-[var(--ink-2)]">
              {pick(
                '请务必按精确金额转账，小数点后金额用于自动匹配订单',
                'Send the exact amount — decimals uniquely match your order.'
              )}
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--muted)]">
                {pick('收款地址', 'Deposit Address')}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(order.pay_address, 'addr')}
                className="h-6 px-2 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[11px] font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
              >
                {copiedField === 'addr' ? <Check size={11} className="text-[var(--green)]" /> : <Copy size={11} />}
                <span>{copiedField === 'addr' ? pick('已复制', 'Copied') : pick('复制', 'Copy')}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy(order.pay_address, 'addr')}
              className="w-full rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] px-2.5 py-2 text-left font-mono mono-num text-[11.5px] leading-relaxed text-[var(--ink)] break-all ar-ease"
            >
              {order.pay_address}
            </button>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--amber-ink)]">
              <AlertTriangle size={12} className="shrink-0" />
              <span>
                {pick(`仅支持通过 ${rail.networkLabel} 转入 ${tokenSymbol}`, `Only send ${tokenSymbol} via ${rail.networkLabel}`)}
              </span>
            </div>
          </div>

          <div className="pt-0.5">
            <button
              type="button"
              data-testid="checkout-txhash-toggle"
              onClick={() => setTxOpen((v) => !v)}
              className="w-full flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] ar-ease text-left"
            >
              <span>
                {pick('转账完成后粘贴交易哈希 (TxHash)，系统秒级查链核验自动开通 Pro', 'Paste your transaction hash (TxHash) after sending for instant on-chain verification')}
              </span>
              {txOpen ? <ChevronUp size={13} className="shrink-0" /> : <ChevronDown size={13} className="shrink-0" />}
            </button>
            {txOpen && (
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  type="text"
                  value={txHashInput}
                  onChange={(e) => onTxHashChange(e.target.value)}
                  placeholder={rail.iconSlug === 'solana' ? pick('输入 Solana 交易签名…', 'Solana tx signature…') : '0x...'}
                  data-testid="checkout-txhash-input"
                  className="flex-1 min-w-0 h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-2xs font-mono mono-num text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
                />
                <button
                  type="button"
                  disabled={submittingHash || !txHashInput.trim()}
                  data-testid="checkout-txhash-submit"
                  onClick={onSubmitTxHash}
                  className="h-8 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-2xs font-semibold inline-flex items-center gap-1 hover:opacity-90 disabled:opacity-50 shrink-0 ar-ease"
                >
                  {submittingHash && <Loader2 size={11} className="animate-spin" />}
                  <span>{submittingHash ? pick('核验中…', 'Verifying…') : pick('提交核验', 'Verify')}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3 py-2 text-xs text-[var(--rose)]">
          {error}
        </div>
      )}

      <div className="pt-3 border-t border-[var(--border-soft)] flex items-center justify-between gap-2 flex-wrap">
        <button
          type="button"
          onClick={onBack}
          className="h-8 px-2.5 rounded-lg text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] inline-flex items-center gap-1.5 ar-ease"
        >
          <ArrowLeft size={13} />
          <span>{pick('返回修改方案或支付网络', 'Change plan or payment network')}</span>
        </button>
        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
          <ShieldCheck size={12} className="text-[var(--green)]" />
          <span>{pick('自动监听链上确认', 'Auto-detects on-chain')}</span>
        </span>
      </div>
    </div>
  );
}
