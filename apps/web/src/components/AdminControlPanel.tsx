import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import {
  fetchAdminControlOverview,
  normalizeAdminControlOverview,
  runAdminUserAction,
  triggerAdminRetentionCheck,
  updateAdminControlSettings,
  type AdminControlOverviewResponse,
  type AdminControlUserRow,
} from '../lib/campaign-api';
import { fetchAdminLabSettings, updateAdminLabSettings } from '../lib/admin-api';
import { AdminControlUsersTable } from './AdminControlUsersTable';

interface AdminControlPanelProps {
  adminToken: string;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function AdminControlPanel({ adminToken, onToast }: AdminControlPanelProps) {
  const [data, setData] = useState<AdminControlOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);

  const [gateEnabled, setGateEnabled] = useState(false);
  const [campaignEnabled, setCampaignEnabled] = useState(true);
  const [labEnabled, setLabEnabled] = useState(false);
  const [labSaving, setLabSaving] = useState(false);
  const [targetHandle, setTargetHandle] = useState('');
  const [targetTweetUrl, setTargetTweetUrl] = useState('');
  const [retentionDays, setRetentionDays] = useState(7);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, labRes] = await Promise.all([
        fetchAdminControlOverview(adminToken),
        fetchAdminLabSettings(adminToken).catch(() => ({ lab_enabled: false, updated_at: '' })),
      ]);
      const normalized = normalizeAdminControlOverview(res);
      setData(normalized);
      setGateEnabled(normalized.settings?.gate_enabled ?? false);
      setCampaignEnabled(normalized.settings?.campaign_enabled ?? true);
      setLabEnabled(Boolean(labRes?.lab_enabled ?? false));
      setTargetHandle(normalized.settings?.target_x_handle ?? '');
      setTargetTweetUrl(normalized.settings?.target_tweet_url ?? '');
      setRetentionDays(normalized.settings?.retention_days_required ?? 7);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '加载控制面板失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [adminToken, onToast]);

  const handleToggleLab = async (next: boolean) => {
    setLabEnabled(next);
    setLabSaving(true);
    try {
      const res = await updateAdminLabSettings(next, adminToken);
      const enabled = Boolean(res?.lab_enabled ?? next);
      setLabEnabled(enabled);
      onToast(enabled ? '已开放「实验室」模块，对外恢复实时展示' : '已切换「实验室」为待上线静默态（0 轮询消耗）', 'success');
    } catch (err) {
      setLabEnabled(!next);
      onToast(err instanceof Error ? err.message : '切换实验室开关失败', 'error');
    } finally {
      setLabSaving(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      await updateAdminControlSettings(
        {
          gate_enabled: gateEnabled,
          campaign_enabled: campaignEnabled,
          target_x_handle: targetHandle,
          target_tweet_url: targetTweetUrl,
          retention_days_required: retentionDays,
        },
        adminToken,
      );
      onToast('门禁与运营活动配置已保存并立即生效', 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRunRetention = async () => {
    setChecking(true);
    try {
      const r = await triggerAdminRetentionCheck(adminToken);
      onToast(`复检完成：检测 ${r?.checked ?? 0} 人，满期免复检 ${r?.graduated ?? 0} 人，删推收回 ${r?.revoked ?? 0} 人`, 'info');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '留存复检失败', 'error');
    } finally {
      setChecking(false);
    }
  };

  const handleUserAction = async (u: AdminControlUserRow, action: 'grant_free' | 'revoke' | 'grant_pro_30d' | 'ban' | 'unban') => {
    setBusyUid(u.id);
    try {
      await runAdminUserAction(u.id, action, adminToken);
      onToast(`已更新 @${u.x_username || u.display_name} 的访问权限`, 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setBusyUid(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--muted)]">
        <Loader2 size={15} className="animate-spin" />
        <span>正在加载站长控制面板…</span>
      </div>
    );
  }

  const stats = data?.stats;
  const users = Array.isArray(data?.users) ? data.users : [];

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {[
          { label: '注册用户', value: stats?.total_users ?? 0 },
          { label: '已解锁进入', value: stats?.unlocked_users ?? 0, accent: 'text-[var(--green)]' },
          { label: '活动验证中', value: stats?.campaign_active ?? 0, accent: 'text-[var(--brand)]' },
          { label: '满7天免复检', value: stats?.retention_graduated ?? 0, accent: 'text-sky-500' },
          { label: '付费 Pro', value: stats?.paid_users ?? 0, accent: 'text-amber-500' },
          { label: '收回 / 封禁', value: stats?.revoked_or_banned ?? 0, accent: 'text-[var(--rose)]' },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--muted)]">{card.label}</div>
            <div className={`mt-1 text-xl font-bold mono-num ${card.accent || 'text-[var(--ink)]'}`}>{card.value}</div>
          </div>
        ))}
      </div>

      {/* Access Gate & Campaign Config Card */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-[var(--brand)]" />
            <h3 className="m-0 text-sm font-semibold text-[var(--ink)]">门禁开关 & 转发活动控制</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={checking}
              onClick={handleRunRetention}
              className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1.5"
            >
              <RefreshCw size={12.5} className={checking ? 'animate-spin' : ''} />
              <span>立即执行7天留存复检</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveSettings}
              className="h-8 px-3.5 rounded-lg bg-[var(--brand)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
            >
              <Save size={12.5} />
              <span>{saving ? '保存中…' : '保存配置'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-[var(--ink)]">全站强门禁（未解锁仅看官网首页）</div>
              <div className="text-[11px] text-[var(--muted)]">开启后，游客与未解锁用户无法看到内部页面与接口数据</div>
            </div>
            <input type="checkbox" checked={gateEnabled} onChange={(e) => setGateEnabled(e.target.checked)} className="h-4 w-4 accent-[var(--brand)]" />
          </label>

          <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-[var(--ink)]">免费转发解锁活动</div>
              <div className="text-[11px] text-[var(--muted)]">关闭后只保留付费通道，随时可一键切回收费模式</div>
            </div>
            <input type="checkbox" checked={campaignEnabled} onChange={(e) => setCampaignEnabled(e.target.checked)} className="h-4 w-4 accent-[var(--brand)]" />
          </label>

          <label
            data-testid="admin-lab-switch-card"
            className="md:col-span-2 flex items-center justify-between gap-3 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] px-3.5 py-2.5 cursor-pointer"
          >
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--ink)]">开放实验室模块（新玩法 / 发射台监控）</span>
                <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${labEnabled ? 'bg-[var(--green-soft)] text-[var(--green)]' : 'bg-[var(--surface)] text-[var(--muted)] border border-[var(--border)]'}`}>
                  {labEnabled ? '已开放' : '待上线静默'}
                </span>
              </div>
              <div className="text-[11px] text-[var(--muted)]">
                关闭时导航栏保留「实验室」入口但对外显示「打磨升级中 · 待上线」且零后台轮询消耗；打磨成熟后可随时一键开启。
              </div>
            </div>
            <input
              type="checkbox"
              data-testid="admin-lab-enabled-toggle"
              disabled={labSaving}
              checked={labEnabled}
              onChange={(e) => void handleToggleLab(e.target.checked)}
              className="h-4 w-4 shrink-0 accent-[var(--brand)]"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">要求关注的 X 账号</label>
            <input
              type="text"
              value={targetHandle}
              onChange={(e) => setTargetHandle(e.target.value)}
              placeholder="your_x_handle"
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-xs text-[var(--ink)]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">指定活动推文链接（留空则支持任意推文）</label>
            <input
              type="url"
              value={targetTweetUrl}
              onChange={(e) => setTargetTweetUrl(e.target.value)}
              placeholder="https://x.com/your_x_handle/status/..."
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-xs text-[var(--ink)]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--muted)] mb-1">转发保留免复检天数</label>
            <input
              type="number"
              min={1}
              max={30}
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value) || 7)}
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-xs mono-num text-[var(--ink)]"
            />
          </div>
        </div>
      </div>

      <AdminControlUsersTable
        users={users}
        retentionDays={retentionDays}
        busyUid={busyUid}
        onRefresh={() => void load()}
        onUserAction={(u, action) => void handleUserAction(u, action)}
      />
    </div>
  );
}
