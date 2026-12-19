import { Ban, CheckCircle2, Crown, ExternalLink, Lock, RefreshCw, Unlock, Users } from 'lucide-react';
import type { AdminControlUserRow } from '../lib/campaign-api';
import { Avatar } from './Avatar';

const REASON_LABELS: Record<string, { text: string; cls: string }> = {
  owner: { text: '站长', cls: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]' },
  paid: { text: '付费 Pro', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/25' },
  campaign: { text: '活动已解锁', cls: 'bg-[var(--green)]/10 text-[var(--green)] border-[var(--green)]/25' },
  manual: { text: '手动放行', cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/25' },
  locked: { text: '未解锁', cls: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]' },
  revoked: { text: '已收回', cls: 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)]' },
  banned: { text: '已封禁', cls: 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)]' },
};

interface AdminControlUsersTableProps {
  users: AdminControlUserRow[];
  retentionDays: number;
  busyUid: string | null;
  onRefresh: () => void;
  onUserAction: (u: AdminControlUserRow, action: 'grant_free' | 'revoke' | 'grant_pro_30d' | 'ban' | 'unban') => void;
}

export function AdminControlUsersTable({
  users,
  retentionDays,
  busyUid,
  onRefresh,
  onUserAction,
}: AdminControlUsersTableProps) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border-soft)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Users size={15} className="text-[var(--brand)]" />
          <h3 className="m-0 text-sm font-semibold text-[var(--ink)]">用户列表与权限管理（{users.length}）</h3>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="h-7 px-2.5 rounded-md border border-[var(--border)] text-xs text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1"
        >
          <RefreshCw size={11.5} />
          <span>刷新</span>
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/60 text-[11px] text-[var(--muted)]">
              <th className="py-2.5 px-3.5 font-medium">用户</th>
              <th className="py-2.5 px-3 font-medium">访问状态</th>
              <th className="py-2.5 px-3 font-medium">留存进度</th>
              <th className="py-2.5 px-3 font-medium">转发证明</th>
              <th className="py-2.5 px-3 font-medium">注册时间</th>
              <th className="py-2.5 px-3.5 font-medium text-right">快捷控制</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-soft)]">
            {users.map((u) => {
              const badge = REASON_LABELS[u.access_reason] || REASON_LABELS.locked;
              const isOwnerRow = u.role === 'owner' || u.access_reason === 'owner';
              return (
                <tr key={u.id} className="hover:bg-[var(--hover)]/40">
                  <td className="py-2.5 px-3.5">
                    <div className="flex items-center gap-2">
                      <Avatar src={u.x_avatar_url} handle={u.x_username} name={u.display_name || u.x_username || u.id} size={26} rounded="full" />
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ink)] truncate max-w-[140px]">
                          {u.display_name || (u.x_username ? `@${u.x_username}` : u.id)}
                        </div>
                        <div className="text-[11px] text-[var(--muted)] truncate max-w-[140px]">
                          {u.x_username ? `@${u.x_username}` : u.email || u.id}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-2.5 px-3">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium ${badge.cls}`}>
                      {u.has_access ? <CheckCircle2 size={11} /> : <Lock size={11} />}
                      <span>{badge.text}</span>
                    </span>
                  </td>
                  <td className="py-2.5 px-3 mono-num text-[11.5px] text-[var(--ink-2)]">
                    {u.access_reason === 'campaign'
                      ? u.retention_locked
                        ? '已满7天 · 免复检'
                        : `${u.retention_days}/${retentionDays} 天`
                      : u.access_reason === 'owner' || u.access_reason === 'manual'
                        ? '永久免检'
                        : '—'}
                  </td>
                  <td className="py-2.5 px-3">
                    {u.proof_tweet_url ? (
                      <a
                        href={u.proof_tweet_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--brand)] hover:underline"
                      >
                        <span>查看原推</span>
                        <ExternalLink size={11} />
                      </a>
                    ) : (
                      <span className="text-[var(--muted-2)]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 mono-num text-[11px] text-[var(--muted)]">
                    {u.created_at ? u.created_at.slice(0, 10) : '—'}
                  </td>
                  <td className="py-2.5 px-3.5 text-right">
                    {isOwnerRow ? (
                      <span className="text-[11px] text-[var(--muted)]">站长账号</span>
                    ) : (
                      <div className="inline-flex items-center gap-1">
                        {!u.has_access && (
                          <button
                            type="button"
                            disabled={busyUid === u.id}
                            onClick={() => onUserAction(u, 'grant_free')}
                            className="h-6 px-2 rounded border border-[var(--green)]/30 bg-[var(--green)]/10 text-[var(--green)] text-[11px] font-medium inline-flex items-center gap-1"
                          >
                            <Unlock size={10.5} />
                            <span>放行</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyUid === u.id}
                          onClick={() => onUserAction(u, 'grant_pro_30d')}
                          className="h-6 px-2 rounded border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <Crown size={10.5} />
                          <span>赠Pro</span>
                        </button>
                        {u.has_access && (
                          <button
                            type="button"
                            disabled={busyUid === u.id}
                            onClick={() => onUserAction(u, 'revoke')}
                            className="h-6 px-2 rounded border border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)] text-[11px]"
                          >
                            收回
                          </button>
                        )}
                        {u.access_reason !== 'banned' && (
                          <button
                            type="button"
                            disabled={busyUid === u.id}
                            onClick={() => onUserAction(u, 'ban')}
                            className="h-6 px-2 rounded border border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)] text-[11px] inline-flex items-center gap-0.5"
                          >
                            <Ban size={10.5} />
                            <span>封禁</span>
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
