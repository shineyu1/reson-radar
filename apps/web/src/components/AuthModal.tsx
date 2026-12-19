import { useEffect, useState } from 'react';
import { Loader2, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse } from '../types/api';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (auth: AuthMeResponse) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function XBrandIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

export function AuthModal({ open, onClose }: AuthModalProps) {
  const { pick } = useI18n();
  const [redirecting, setRedirecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setRedirecting(false);
      setErrorMsg(null);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get('auth_error');
    if (authErr) {
      setErrorMsg(
        authErr === 'cancelled'
          ? pick('你已取消 X 授权登录，可随时重新点击登录。', 'X sign-in was cancelled. You can try again anytime.')
          : pick(`X 登录失败：${authErr}`, `X sign-in failed: ${authErr}`)
      );
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, pick]);

  if (!open) return null;

  const handleXLogin = () => {
    if (redirecting) return;
    setRedirecting(true);
    setErrorMsg(null);
    const currentPath = `${window.location.pathname}${window.location.search.replace(/([?&])auth_error=[^&]*&?/g, '$1').replace(/[?&]$/, '')}` || '/';
    const refCode = (() => {
      try {
        return window.localStorage.getItem('ar_ref_code') || window.localStorage.getItem('ar_referral_code') || '';
      } catch {
        return '';
      }
    })();
    const qs = new URLSearchParams({ return_to: currentPath });
    if (refCode) qs.set('referral_code', refCode);
    window.location.assign(`/api/v1/auth/x/start?${qs.toString()}`);
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="auth-modal"
        className="w-full max-w-[400px] rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] overflow-hidden shadow-[var(--shadow-lg)]"
      >
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-2">
          <div>
            <h3 className="ar-heading text-title text-[var(--ink)] m-0 flex items-center gap-1.5">
              <ShieldCheck size={15} className="text-[var(--green)]" />
              <span>{pick('登录 Reson', 'Sign in to Reson')}</span>
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5 m-0">
              {pick('3 秒完成 X 官方安全授权登录', 'Official X OAuth 2.0 sign-in')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            className="h-7 w-7 rounded inline-flex items-center justify-center text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] ar-ease"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {errorMsg && (
            <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3 py-2 text-xs text-[var(--rose)]">
              {errorMsg}
            </div>
          )}

          <div className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] px-3.5 py-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
              <Sparkles size={13} className="text-[var(--brand)] shrink-0" />
              <span>{pick('绑定 X 账号即可解锁', 'Connect your X account to unlock')}</span>
            </div>
            <ul className="m-0 pl-4 space-y-1 text-xs text-[var(--muted)] leading-relaxed">
              <li>{pick('同步你的追踪清单、项目笔记与个人打法画像', 'Sync your watchlist, notes & play profile')}</li>
              <li>{pick('仅申请只读公开资料（用户名与头像），绝不代发推文', 'Read-only profile access (handle & avatar), never posts')}</li>
              <li>{pick('自动登记早期用户身份，优先参与后续社区活动', 'Register early-supporter identity for upcoming campaigns')}</li>
            </ul>
          </div>

          <button
            type="button"
            data-testid="auth-x-login-btn"
            disabled={redirecting}
            onClick={handleXLogin}
            className="w-full h-11 rounded-lg bg-[#0F1419] hover:bg-[#272C30] dark:bg-white dark:hover:bg-[#E6E6E6] text-white dark:text-[#0F1419] text-sm font-semibold inline-flex items-center justify-center gap-2.5 shadow-sm active:scale-[0.99] ar-ease disabled:opacity-60"
          >
            {redirecting ? <Loader2 size={16} className="animate-spin" /> : <XBrandIcon size={15} />}
            <span>{redirecting ? pick('正在跳转 X 官方授权…', 'Redirecting to X…') : pick('使用 X (Twitter) 账号一键登录', 'Continue with X (Twitter)')}</span>
          </button>

          <p className="text-[11px] text-center text-[var(--muted)] m-0 leading-relaxed">
            {pick('仅用于读取公开用户名与头像，随时可一键退出。', 'Read-only profile access; sign out anytime.')}
          </p>
        </div>
      </div>
    </div>
  );
}
