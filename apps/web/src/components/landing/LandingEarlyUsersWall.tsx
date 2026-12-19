import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, Lock, Repeat2, Sparkles, UserPlus, X } from 'lucide-react';
import {
  fetchEarlyUsersWall,
  verifyCampaignUnlock,
  type CampaignPublicSettings,
  type EarlyWallUser,
} from '../../lib/campaign-api';
import { Avatar } from '../Avatar';

export function LandingEarlyUsersWall() {
  const [users, setUsers] = useState<EarlyWallUser[]>([]);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchEarlyUsersWall()
      .then((res) => {
        if (cancelled) return;
        setUsers(Array.isArray(res?.users) ? res.users : []);
        setTotal(res?.total_early_users || res?.users?.length || 0);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (users.length === 0) return null;

  return (
    <section
      data-testid="early-users-wall"
      className="max-w-[960px] mx-auto px-6 py-12 text-center"
    >
      <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs font-medium text-[var(--muted)] mb-4">
        <Sparkles size={12.5} className="text-[var(--brand)]" />
        <span>已加入的早期成员 · {total} 位 X 社区玩家</span>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2.5 max-w-[780px] mx-auto">
        {users.map((u) => (
          <a
            key={u.x_username}
            href={`https://x.com/${encodeURIComponent(u.x_username)}`}
            target="_blank"
            rel="noopener noreferrer"
            title={`${u.display_name} (@${u.x_username})`}
            className="group relative inline-flex rounded-full p-0.5 border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)] hover:scale-110 transition-transform shadow-sm"
          >
            <Avatar src={u.avatar_url} handle={u.x_username} name={u.display_name} size={38} rounded="full" />
          </a>
        ))}
      </div>
    </section>
  );
}

interface CampaignUnlockModalProps {
  open: boolean;
  authenticated: boolean;
  xUsername?: string | null;
  revokeReason?: string;
  settings?: CampaignPublicSettings | null;
  onClose: () => void;
  onOpenXLogin: () => void;
  onOpenUpgrade: () => void;
  onLogout?: () => void;
  onUnlocked: () => void;
}

export function CampaignUnlockModal({
  open,
  authenticated,
  xUsername,
  revokeReason,
  settings,
  onClose,
  onOpenXLogin,
  onOpenUpgrade,
  onLogout,
  onUnlocked,
}: CampaignUnlockModalProps) {
  const [proofUrl, setProofUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [step1Done, setStep1Done] = useState(false);
  const [step2Done, setStep2Done] = useState(false);

  useEffect(() => {
    if (!open) {
      setErrorMsg(null);
      setBusy(false);
    }
  }, [open]);

  if (!open) return null;

  const targetHandle = (settings?.target_x_handle || '').replace(/^@+/, '');
  const hasSpecificTweet = Boolean(settings?.target_tweet_url?.trim());
  const followUrl = targetHandle ? `https://x.com/intent/follow?screen_name=${encodeURIComponent(targetHandle)}` : 'https://x.com';
  const repostTargetUrl = settings?.target_tweet_url || (targetHandle ? `https://x.com/${encodeURIComponent(targetHandle)}` : 'https://x.com');
  const campaignEnabled = settings?.campaign_enabled !== false;

  const handleVerify = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await verifyCampaignUnlock(proofUrl.trim());
      onUnlocked();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '验证未通过，请确认已完成转发与评论');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="campaign-unlock-modal"
        className="w-full max-w-[460px] rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] overflow-hidden shadow-[var(--shadow-lg)]"
      >
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-base font-semibold text-[var(--ink)] flex items-center gap-1.5">
              <Lock size={15} className="text-[var(--brand)]" />
              <span>解锁进入 Reson 终端</span>
            </h3>
            <p className="m-0 mt-0.5 text-xs text-[var(--muted)]">
              {campaignEnabled ? '完成下方 X 互动任务即可免费使用，或直接升级 Pro 进入' : '当前仅对 Pro 会员开放进入'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-7 w-7 rounded inline-flex items-center justify-center text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {revokeReason && (
            <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3 py-2 text-xs text-[var(--rose)]">
              {revokeReason}
            </div>
          )}
          {errorMsg && (
            <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] px-3 py-2 text-xs text-[var(--rose)]">
              {errorMsg}
            </div>
          )}

          {!authenticated ? (
            <div className="space-y-3 text-center py-2">
              <p className="m-0 text-xs text-[var(--muted)]">
                请先使用你的 X (Twitter) 账号登录，登录后即可通过转发活动免费进入或付费升级。
              </p>
              <button
                type="button"
                onClick={() => { onClose(); onOpenXLogin(); }}
                className="w-full h-10 rounded-lg bg-[#0F1419] dark:bg-white text-white dark:text-[#0F1419] text-sm font-semibold hover:opacity-90"
              >
                使用 X 账号一键登录
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--muted)]">
                <span>
                  当前已登录：<span className="font-semibold text-[var(--ink)]">@{xUsername || 'X用户'}</span>
                </span>
                {onLogout && (
                  <button
                    type="button"
                    onClick={onLogout}
                    className="text-[11px] font-medium text-[var(--muted)] hover:text-[var(--ink)] underline underline-offset-2"
                  >
                    退出 / 切换账号
                  </button>
                )}
              </div>

              {campaignEnabled && (
                <div className="space-y-3">

                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="h-6 w-6 rounded-full bg-[var(--brand-soft)] text-[var(--brand)] text-xs font-bold inline-flex items-center justify-center shrink-0">1</span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--ink)]">
                          {targetHandle ? `关注 @${targetHandle}` : '关注官方 X 账号'}
                        </div>
                        <div className="text-[11px] text-[var(--muted)]">点击一键跳转 X 关注页</div>
                      </div>
                    </div>
                    <a
                      href={followUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setStep1Done(true)}
                      className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1 shrink-0"
                    >
                      {step1Done ? <CheckCircle2 size={12.5} className="text-[var(--green)]" /> : <UserPlus size={12.5} />}
                      <span>{step1Done ? '已跳转' : '去关注'}</span>
                    </a>
                  </div>

                  <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="h-6 w-6 rounded-full bg-[var(--brand-soft)] text-[var(--brand)] text-xs font-bold inline-flex items-center justify-center shrink-0">2</span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--ink)]">
                          {hasSpecificTweet
                            ? '引用转发或评论活动主帖'
                            : targetHandle
                              ? `引用转发或评论 @${targetHandle} 的推文`
                              : '引用转发或评论官方推文'}
                        </div>
                        <div className="text-[11px] text-[var(--muted)]">
                          {hasSpecificTweet
                            ? '点击直达活动主帖；建议使用「引用转发」或「评论」以便复制你的链接'
                            : '保留转发与关注即可稳定免费使用'}
                        </div>
                      </div>
                    </div>
                    <a
                      href={repostTargetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setStep2Done(true)}
                      className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1 shrink-0"
                    >
                      {step2Done ? <CheckCircle2 size={12.5} className="text-[var(--green)]" /> : <Repeat2 size={12.5} />}
                      <span>{step2Done ? '已跳转' : '去转发评论'}</span>
                      <ExternalLink size={11} />
                    </a>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">
                      粘贴你的引用转发 / 评论推文链接（推荐，粘贴后秒过验证）
                    </label>
                    <input
                      type="url"
                      data-testid="campaign-proof-input"
                      value={proofUrl}
                      onChange={(e) => setProofUrl(e.target.value)}
                      placeholder={`https://x.com/${xUsername || 'yourhandle'}/status/...`}
                      className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
                    />
                  </div>

                  <button
                    type="button"
                    data-testid="campaign-verify-btn"
                    disabled={busy}
                    onClick={handleVerify}
                    className="w-full h-10 rounded-lg bg-[var(--brand)] hover:opacity-90 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {busy && <Loader2 size={15} className="animate-spin" />}
                    <span>{busy ? '正在自动验证…' : '我已完成，立即验证并免费进入'}</span>
                  </button>
                </div>
              )}

              <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--muted)]">不想做转发任务？</span>
                <button
                  type="button"
                  onClick={() => { onClose(); onOpenUpgrade(); }}
                  className="font-semibold text-[var(--brand)] hover:underline"
                >
                  直接付费开通 Pro 进入 →
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
