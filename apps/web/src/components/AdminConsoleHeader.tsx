import {
  Activity,
  AlertTriangle,
  Award,
  Bot,
  Eye,
  KeyRound,
  Receipt,
  RefreshCw,
  Shield,
  TrendingUp,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { AdminTab } from '../views/AdminConsole';

interface AdminConsoleHeaderProps {
  tab: AdminTab;
  onSelectTab: (tab: AdminTab) => void;
  pendingProposalsCount: number;
  openErrorsCount: number;
  authError: string | null;
  tokenInput: string;
  onTokenChange: (val: string) => void;
  onApplyToken: () => void;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

export function AdminConsoleHeader({
  tab,
  onSelectTab,
  pendingProposalsCount,
  openErrorsCount,
  authError,
  tokenInput,
  onTokenChange,
  onApplyToken,
  loading,
  onRefresh,
  onClose,
}: AdminConsoleHeaderProps) {
  const { pick } = useI18n();

  const tabs: Array<{ id: AdminTab; label: string; Icon: typeof Zap }> = [
    { id: 'control', label: pick('控制面板', 'Control Panel'), Icon: Shield },
    { id: 'chief', label: pick('主动参谋', 'Proactive Chief'), Icon: Zap },
    { id: 'status', label: pick('运行状态', 'Runtime'), Icon: Activity },
    { id: 'pools', label: pick('观察与移出', 'Obs & Removed'), Icon: Eye },
    { id: 'sources', label: pick('聪明钱信源', 'Smart Sources'), Icon: Users },
    { id: 'rl', label: pick('进化闭环', 'Evolution'), Icon: TrendingUp },
    { id: 'errors', label: pick('问题反馈', 'Feedback'), Icon: AlertTriangle },
    { id: 'ai', label: pick('AI 公司看板', 'AI Company'), Icon: Bot },
    { id: 'orders', label: pick('BEpusdt 订单', 'Orders'), Icon: Receipt },
    { id: 'wins', label: pick('历史捕获', 'Captures'), Icon: Award },
  ];

  return (
    <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 font-bold text-title text-[var(--ink)]">
          <Shield size={16} className="text-[var(--brand)]" />
          <span>{pick('站长控制台 & AI 公司看板', 'Admin Console & AI Company')}</span>
        </div>

        <div className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 flex-wrap">
          {tabs.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              data-testid={`admin-tab-${id}`}
              onClick={() => onSelectTab(id)}
              className={`h-7 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1 ar-ease ${
                tab === id
                  ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Icon size={12} />
              <span>{label}</span>
              {id === 'rl' && pendingProposalsCount > 0 && (
                <span className="rounded-full bg-[var(--brand)] px-1.5 py-0 text-2xs font-bold text-white mono-num">
                  {pendingProposalsCount}
                </span>
              )}
              {id === 'errors' && openErrorsCount > 0 && (
                <span className="rounded-full bg-[var(--rose)] px-1.5 py-0 text-2xs font-bold text-white mono-num">
                  {openErrorsCount}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {authError && (
          <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 h-8">
            <KeyRound size={12} className="text-[var(--muted)]" />
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => onTokenChange(e.target.value)}
              placeholder={pick('X-Admin-Token (可选)', 'X-Admin-Token')}
              data-testid="admin-token-input"
              className="w-36 bg-transparent text-xs text-[var(--ink)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="admin-token-apply"
              onClick={onApplyToken}
              className="text-2xs font-bold text-[var(--brand)] hover:underline"
            >
              {pick('验证', 'Apply')}
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={onRefresh}
          aria-label={pick('刷新', 'Refresh')}
          className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] inline-flex items-center justify-center text-[var(--ink-2)] ar-ease"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="h-8 px-3 rounded-full border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
        >
          <X size={13} />
          <span>{pick('返回工作台', 'Back')}</span>
        </button>
      </div>
    </div>
  );
}
