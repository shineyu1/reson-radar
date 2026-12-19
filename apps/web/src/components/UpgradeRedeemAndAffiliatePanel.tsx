import { useState } from 'react';
import { ChevronDown, ChevronUp, Gift, Loader2 } from 'lucide-react';
import { redeemProCode } from '../lib/api-wave19';
import { useI18n } from '../lib/i18n';

export interface UpgradeRedeemProps {
  isAuthenticated: boolean;
  onRequireAuth: () => void;
  onRedeemed: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
  defaultExpanded?: boolean;
}

export function UpgradeRedeemInline({
  isAuthenticated,
  onRequireAuth,
  onRedeemed,
  onToast,
  defaultExpanded = false,
}: UpgradeRedeemProps) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [code, setCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemErr, setRedeemErr] = useState<string | null>(null);

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    const clean = code.trim().toUpperCase();
    if (!clean || redeeming) return;
    setRedeeming(true);
    setRedeemErr(null);
    try {
      const res = await redeemProCode(clean);
      setCode('');
      onToast(
        pick(`已成功兑换 ${res.duration_days} 天 Pro 权益！`, `Redeemed ${res.duration_days} days of Pro!`),
        'success'
      );
      onRedeemed();
    } catch (err) {
      setRedeemErr(err instanceof Error ? err.message : pick('兑换码无效或已过期', 'Invalid or expired code'));
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <div data-testid="redeem-code-section" className="pt-2 border-t border-[var(--border-soft)]">
      <div className="flex justify-center">
        <button
          type="button"
          data-testid="redeem-code-toggle"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] ar-ease"
        >
          <Gift size={12.5} className="text-[var(--brand)]" />
          <span>{pick('有体验码或兑换码？', 'Have a trial or promo code?')}</span>
          {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>

      {expanded && (
        <div className="mt-2.5 max-w-[440px] mx-auto space-y-1.5">
          <form onSubmit={(e) => void handleRedeem(e)} className="flex items-center gap-2">
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={pick('输入体验码或兑换码，如 RSPRO-XXXX', 'Enter code, e.g. RSPRO-XXXX')}
              data-testid="redeem-code-input"
              className="flex-1 min-w-0 h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-mono mono-num uppercase text-[var(--ink)] placeholder:font-sans placeholder:normal-case placeholder:text-[var(--muted-2)] focus:outline-none focus:border-[var(--brand)]"
            />
            <button
              type="submit"
              disabled={redeeming || (!code.trim() && isAuthenticated)}
              data-testid="redeem-code-submit"
              className="h-8 px-3.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ar-ease disabled:opacity-50"
            >
              {redeeming && <Loader2 size={12} className="animate-spin" />}
              <span>{isAuthenticated ? pick('兑换', 'Redeem') : pick('登录兑换', 'Sign In')}</span>
            </button>
          </form>
          {redeemErr && (
            <div className="text-center text-2xs font-medium text-[var(--rose)]">{redeemErr}</div>
          )}
        </div>
      )}
    </div>
  );
}
