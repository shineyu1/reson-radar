import { useCallback, useEffect, useState } from 'react';
import { AdminAiCompanyPanel } from '../components/AdminAiCompanyPanel';
import { AdminConsoleHeader } from '../components/AdminConsoleHeader';
import { AdminControlPanel } from '../components/AdminControlPanel';
import { AdminErrorCenterPanel } from '../components/AdminErrorCenterPanel';
import { AdminGrowthBillingPanel } from '../components/AdminGrowthBillingPanel';
import { AdminOrdersTab } from '../components/AdminOrdersTab';
import { AdminPoolsPanel } from '../components/AdminPoolsPanel';
import { AdminProactiveChiefPanel } from '../components/AdminProactiveChiefPanel';
import { AdminRlLoopPanel } from '../components/AdminRlLoopPanel';
import { AdminRuntimeStatusPanel } from '../components/AdminRuntimeStatusPanel';
import { AdminSmartAccountsPanel } from '../components/AdminSmartAccountsPanel';
import { AdminWinsTab } from '../components/AdminWinsTab';
import {
  EMPTY_RL_DASHBOARD,
  EMPTY_RUNTIME_STATUS,
  decideAdminRlProposal,
  fetchAdminDashboard,
  fetchAdminErrorCenter,
  fetchAdminRlDashboard,
  fetchAdminRuntimeStatus,
  publishAdminWin,
  resolveAdminErrorIssue,
  resolveAgentIssue,
  resolveBulkAdminErrors,
  rollbackSkillVersion,
  triggerAdminRlBacktest,
  triggerSchedulerJob,
  verifyAdminOrder,
} from '../lib/api';
import { getJobLabel } from '../lib/admin-labels';
import { getStoredAdminToken, setStoredAdminToken } from '../lib/api-client';
import { useI18n } from '../lib/i18n';
import type {
  AdminErrorCenterResponse,
  AdminOrderRow,
  AdminRlDashboardResponse,
  AdminRuntimeStatusResponse,
  AgentIssueRow,
  AgentTaskRow,
  OracleWinItem,
  ProjectDetail,
  ProjectSummary,
  SkillVersionRow,
} from '../types/api';

export type AdminTab = 'control' | 'chief' | 'status' | 'pools' | 'sources' | 'rl' | 'errors' | 'ai' | 'orders' | 'wins';

interface AdminConsoleProps {
  initialTab?: AdminTab;
  onClose: () => void;
  onFocusProject?: (handle: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export default function AdminConsole({
  initialTab = 'control',
  onClose,
  onFocusProject,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onToast,
}: AdminConsoleProps) {
  const { lang, pick } = useI18n();
  const [tab, setTab] = useState<AdminTab>(initialTab);
  const [tokenInput, setTokenInput] = useState(getStoredAdminToken);
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [orders, setOrders] = useState<AdminOrderRow[]>([]);
  const [wins, setWins] = useState<OracleWinItem[]>([]);
  const [tasks, setTasks] = useState<AgentTaskRow[]>([]);
  const [issues, setIssues] = useState<AgentIssueRow[]>([]);
  const [skillVersions, setSkillVersions] = useState<SkillVersionRow[]>([]);
  const [errorCenter, setErrorCenter] = useState<AdminErrorCenterResponse>({ items: [], counts_by_category: {}, open_count: 0 });
  const [runtimeStatus, setRuntimeStatus] = useState<AdminRuntimeStatusResponse>(EMPTY_RUNTIME_STATUS);
  const [rlWindow, setRlWindow] = useState<7 | 30>(7);
  const [rlDashboard, setRlDashboard] = useState<AdminRlDashboardResponse>(EMPTY_RL_DASHBOARD);

  const loadAll = useCallback(
    async (explicitToken?: string, explicitWindow?: 7 | 30) => {
      const tok = explicitToken ?? tokenInput;
      const win = explicitWindow ?? rlWindow;
      setLoading(true);
      setAuthError(null);
      try {
        const res = await fetchAdminDashboard(tok);
        setAuthReady(true);
        setOrders(res.orders);
        setWins(res.wins);
        setTasks(res.agent_tasks);
        setIssues(res.agent_issues);
        setSkillVersions(res.skill_versions);

        const nextEc = await fetchAdminErrorCenter(tok).catch(() => {
          const counts: Record<string, number> = {};
          for (const it of res.agent_issues) counts[it.code] = (counts[it.code] || 0) + 1;
          return { items: res.agent_issues, counts_by_category: counts, open_count: res.agent_issues.filter((it) => !it.resolved).length };
        });
        setErrorCenter(nextEc);

        const [rt, rl] = await Promise.all([
          fetchAdminRuntimeStatus(tok).catch(() => ({
            ...EMPTY_RUNTIME_STATUS,
            overall_status: (nextEc.open_count > 0 ? 'warning' : 'healthy') as 'warning' | 'healthy',
            scheduler: { total: res.scheduler.length, enabled: res.scheduler.length, jobs: res.scheduler },
            error_center: { open_count: nextEc.open_count, critical_count: 0, error_count: 0, warn_count: nextEc.open_count, counts_by_category: nextEc.counts_by_category },
          })),
          fetchAdminRlDashboard(win, tok).catch(() => ({ ...EMPTY_RL_DASHBOARD, window_days: win })),
        ]);
        setRuntimeStatus(rt);
        setRlDashboard(rl);
      } catch (err) {
        setAuthReady(false);
        setAuthError(err instanceof Error ? err.message : pick('需要 Owner 会话或有效的管理员令牌', 'Admin auth required'));
      } finally {
        setLoading(false);
      }
    },
    [tokenInput, rlWindow, pick]
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runAction = async (id: string, fn: () => Promise<void>, okMsg: string) => {
    setBusyId(id);
    try {
      await fn();
      onToast(okMsg, 'success');
      void loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleFocusFromAdmin = (handle: string) => {
    onClose();
    onFocusProject?.(handle);
  };

  const authNotice = authError ? (
    <div
      data-testid="admin-auth-error"
      className="rounded-xl border border-[var(--amber-border)] bg-[var(--amber-soft)] px-4 py-3 text-xs font-semibold text-[var(--amber-ink)]"
    >
      {authError} — {pick('反代环境下已禁本机回环免鉴权，请使用 Owner 会话或输入 X-Admin-Token。', 'Proxy-safe auth enforced: sign in as owner or provide X-Admin-Token.')}
    </div>
  ) : null;

  return (
    <div data-testid="admin-console" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg)]">
      <AdminConsoleHeader
        tab={tab}
        onSelectTab={setTab}
        pendingProposalsCount={rlDashboard.pending_proposals.length}
        openErrorsCount={errorCenter.open_count}
        authError={authError}
        tokenInput={tokenInput}
        onTokenChange={setTokenInput}
        onApplyToken={() => {
          setStoredAdminToken(tokenInput.trim());
          void loadAll(tokenInput.trim());
        }}
        loading={loading}
        onRefresh={() => void loadAll()}
        onClose={onClose}
      />

      {tab === 'pools' ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {authNotice && <div className="m-3">{authNotice}</div>}
          <div className="flex-1 min-h-0 overflow-hidden">
            <AdminPoolsPanel
              adminToken={tokenInput}
              onOpenSharePoster={onOpenSharePoster}
              onOpenCuratorBrief={onOpenCuratorBrief}
              onFocusHandle={handleFocusFromAdmin}
              onToast={onToast}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4">
          <div className="max-w-6xl mx-auto space-y-4">
            {authNotice}

            {tab === 'control' && <AdminControlPanel adminToken={tokenInput} onToast={onToast} />}

            {tab === 'chief' && (
              <AdminProactiveChiefPanel
                adminToken={tokenInput}
                authReady={authReady}
                onFocusProject={handleFocusFromAdmin}
                onToast={onToast}
              />
            )}

            {tab === 'status' && (
              <AdminRuntimeStatusPanel
                status={runtimeStatus}
                busyId={busyId}
                onTriggerJob={(jobName) => {
                  const jobTitle = getJobLabel(jobName, lang).title;
                  void runAction(
                    jobName,
                    async () => { await triggerSchedulerJob(jobName, tokenInput); },
                    pick(`已触发任务：${jobTitle}`, `Triggered ${jobTitle}`)
                  );
                }}
              />
            )}

            {tab === 'sources' && <AdminSmartAccountsPanel adminToken={tokenInput} onToast={onToast} />}

            {tab === 'rl' && (
              <AdminRlLoopPanel
                data={rlDashboard}
                windowDays={rlWindow}
                busyId={busyId}
                onWindowChange={(days) => {
                  setRlWindow(days);
                  void loadAll(tokenInput, days);
                }}
                onRunBacktest={() =>
                  void runAction(
                    'rl-backtest',
                    async () => { await triggerAdminRlBacktest(tokenInput); },
                    pick('已完成强化学习回测与提案扫描', 'RL backtest & proposal scan complete')
                  )
                }
                onDecideProposal={(id, decision) =>
                  void runAction(
                    `rl-prop-${id}`,
                    async () => { await decideAdminRlProposal(id, decision, tokenInput); },
                    decision === 'approve'
                      ? pick('已批准执行提案', 'Proposal approved & executed')
                      : pick('已拒绝该提案', 'Proposal rejected')
                  )
                }
                adminToken={tokenInput}
                onToast={onToast}
              />
            )}

            {tab === 'errors' && (
              <AdminErrorCenterPanel
                data={errorCenter}
                busyId={busyId}
                onResolve={(id) =>
                  void runAction(
                    id,
                    async () => { await resolveAdminErrorIssue(id, tokenInput); },
                    pick('已标记解决', 'Issue resolved')
                  )
                }
                onResolveAll={() =>
                  void runAction(
                    'bulk-resolve',
                    async () => { await resolveBulkAdminErrors({ all_open: true }, tokenInput); },
                    pick('已清空全部未解报错', 'Cleared all open errors')
                  )
                }
              />
            )}

            {tab === 'ai' && (
              <AdminAiCompanyPanel
                tasks={tasks}
                issues={issues}
                skillVersions={skillVersions}
                busyId={busyId}
                onResolveIssue={(id) =>
                  void runAction(id, async () => { await resolveAgentIssue(id, tokenInput); }, pick('已标记解决', 'Issue resolved'))
                }
                onRollbackSkill={(skillPath, versionId) =>
                  void runAction(
                    versionId,
                    async () => { await rollbackSkillVersion(skillPath, versionId, tokenInput); },
                    pick(`已一键回滚 ${skillPath}`, `Rolled back ${skillPath}`)
                  )
                }
              />
            )}

            {tab === 'orders' && (
              <div className="space-y-4">
                <AdminOrdersTab
                  orders={orders}
                  busyId={busyId}
                  onVerify={(orderId) =>
                    void runAction(
                      orderId,
                      async () => { await verifyAdminOrder(orderId, tokenInput); },
                      pick('订单已核销生效', 'Order verified')
                    )
                  }
                />
                <AdminGrowthBillingPanel adminToken={tokenInput} onToast={onToast} />
              </div>
            )}

            {tab === 'wins' && (
              <AdminWinsTab
                wins={wins}
                busy={busyId === 'publish-win'}
                onPublish={(payload) =>
                  runAction(
                    'publish-win',
                    async () => { await publishAdminWin(payload, tokenInput); },
                    pick('实证案例已发布至历史捕获', 'Verified capture published')
                  )
                }
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
