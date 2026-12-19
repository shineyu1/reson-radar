import { AlertTriangle, Bot, CheckCircle2, FileCode2, RotateCcw } from 'lucide-react';
import { getRoleLabel, getStatusLabel, getTaskTypeLabel } from '../lib/admin-labels';
import { formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AgentIssueRow, AgentTaskRow, SkillVersionRow } from '../types/api';

interface AdminAiCompanyPanelProps {
  tasks: AgentTaskRow[];
  issues: AgentIssueRow[];
  skillVersions: SkillVersionRow[];
  busyId: string | null;
  onResolveIssue: (issueId: string) => void;
  onRollbackSkill: (skillPath: string, versionId: string) => void;
}

export function AdminAiCompanyPanel({
  tasks,
  issues,
  skillVersions,
  busyId,
  onResolveIssue,
  onRollbackSkill,
}: AdminAiCompanyPanelProps) {
  const { lang, pick } = useI18n();

  return (
    <div data-testid="admin-ai-company-panel" className="space-y-4">
      {/* 1. Agent Tasks Board */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--ink)] m-0 flex items-center gap-1.5">
            <Bot size={14} className="text-[var(--brand)]" />
            <span>{pick('AI 投研公司共享工单板', 'AI Company Task Board')}</span>
          </h3>
          <span className="text-2xs mono-num text-[var(--muted)]">{tasks.length}</span>
        </div>
        {tasks.length === 0 ? (
          <div className="p-5 text-xs text-[var(--muted)]">
            {pick('暂无活跃工单。', 'No agent tasks yet.')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[var(--surface-sub)] border-b border-[var(--border-soft)] text-2xs text-[var(--muted)]">
                  <th className="py-2 px-3">{pick('岗位', 'Role')}</th>
                  <th className="py-2 px-3">{pick('任务类型', 'Task')}</th>
                  <th className="py-2 px-3">{pick('目标', 'Target')}</th>
                  <th className="py-2 px-3">{pick('状态', 'Status')}</th>
                  <th className="py-2 px-3">{pick('步数', 'Steps')}</th>
                  <th className="py-2 px-3">{pick('时间', 'Time')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-soft)]">
                {tasks.map((task) => (
                  <tr key={task.id}>
                    <td className="py-2 px-3 font-semibold text-[var(--brand)]" title={task.role}>
                      {getRoleLabel(task.role, lang)}
                    </td>
                    <td className="py-2 px-3 text-[var(--ink)]" title={task.task_type}>
                      {getTaskTypeLabel(task.task_type, lang)}
                    </td>
                    <td className="py-2 px-3 mono-num text-[var(--ink-2)]">
                      {task.target_handle ? `@${task.target_handle}` : task.chain_slug || '—'}
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={`rounded px-1.5 py-0.5 text-2xs font-bold ${
                          task.status === 'done' || task.status === 'completed'
                            ? 'bg-[var(--green-soft)] text-[var(--green)]'
                            : task.status === 'failed'
                              ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
                              : 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                        }`}
                      >
                        {getStatusLabel(task.status, lang)}
                      </span>
                    </td>
                    <td className="py-2 px-3 mono-num text-[var(--muted)]">
                      {task.steps_used ?? 0}/{task.max_steps ?? '—'}
                    </td>
                    <td className="py-2 px-3 mono-num text-[var(--muted)]">
                      {formatRelativeTime(task.updated_at || task.created_at, lang)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. Agent Issues Board */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--ink)] m-0 flex items-center gap-1.5">
            <AlertTriangle size={14} className="text-[var(--amber)]" />
            <span>{pick('异常报错与熔断看板', 'Agent Issues & Circuit Breakers')}</span>
          </h3>
          <span className="text-2xs mono-num text-[var(--muted)]">{issues.length}</span>
        </div>
        {issues.length === 0 ? (
          <div className="p-5 text-xs text-[var(--muted)]">
            {pick('当前无未处理异常报错。', 'No open agent issues.')}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-soft)]">
            {issues.map((issue) => (
              <div key={issue.id} className="px-4 py-2.5 flex items-start justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                    <span
                      className={`rounded px-1.5 py-0 text-2xs font-bold ${
                        issue.severity === 'critical'
                          ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
                          : 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                      }`}
                    >
                      {getStatusLabel(issue.severity, lang)}
                    </span>
                    <span className="font-semibold text-[var(--ink)]">{getRoleLabel(issue.source_agent, lang)}</span>
                    <span className="mono-num text-2xs text-[var(--muted)]">{issue.code}</span>
                    {issue.target_handle && (
                      <span className="mono-num text-2xs text-[var(--brand)]">@{issue.target_handle}</span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--ink-2)] m-0">{issue.message}</p>
                </div>
                {issue.resolved ? (
                  <span className="inline-flex items-center gap-1 text-2xs font-semibold text-[var(--green)] shrink-0">
                    <CheckCircle2 size={12} />
                    {pick('已处理', 'Resolved')}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busyId === issue.id}
                    data-testid={`resolve-issue-${issue.id}`}
                    onClick={() => onResolveIssue(issue.id)}
                    className="h-7 px-2.5 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-2xs font-semibold text-[var(--ink)] shrink-0"
                  >
                    {pick('标记已处理', 'Resolve')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Skills/*.md Evolution Diffs & 1-Click Rollback */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--ink)] m-0 flex items-center gap-1.5">
            <FileCode2 size={14} className="text-[var(--violet)]" />
            <span>{pick('实战兵法进化 Diff 与一键回滚 (skills/*.md)', 'Skills Evolution Diffs & 1-Click Rollback')}</span>
          </h3>
          <span className="text-2xs mono-num text-[var(--muted)]">{skillVersions.length}</span>
        </div>
        {skillVersions.length === 0 ? (
          <div className="p-5 text-xs text-[var(--muted)]">
            {pick('暂无兵法版本补丁记录。', 'No skill patch versions recorded yet.')}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-soft)]">
            {skillVersions.map((sv) => (
              <div key={sv.id} data-testid={`skill-version-${sv.id}`} className="p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <span className="font-bold mono-num text-[var(--ink)]">{sv.skill_path}</span>
                    <span className="rounded bg-[var(--brand-soft)] px-1.5 py-0 text-2xs font-bold mono-num text-[var(--brand)]">
                      v{sv.version}
                    </span>
                    <span className="text-2xs text-[var(--muted)]">by {sv.author_agent}</span>
                    <span
                      className={`rounded px-1.5 py-0 text-2xs font-bold ${
                        sv.status === 'active'
                          ? 'bg-[var(--green-soft)] text-[var(--green)]'
                          : 'bg-[var(--surface-sub)] text-[var(--muted)]'
                      }`}
                    >
                      {getStatusLabel(sv.status, lang)}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={busyId === sv.id || sv.status === 'rolled_back'}
                    data-testid={`rollback-skill-${sv.id}`}
                    onClick={() => onRollbackSkill(sv.skill_path, sv.id)}
                    className="h-7 px-2.5 rounded-md border border-[var(--rose-border)] bg-[var(--rose-soft)] hover:brightness-95 text-2xs font-bold text-[var(--rose)] inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RotateCcw size={11} />
                    <span>{pick('一键回滚', '1-Click Rollback')}</span>
                  </button>
                </div>
                <div className="text-xs text-[var(--ink-2)]">{sv.summary}</div>
                <pre className="m-0 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-2xs mono-num overflow-x-auto leading-relaxed">
                  {(sv.diff_text || '').split('\n').map((line, i) => {
                    const cls = line.startsWith('+')
                      ? 'text-[var(--green)]'
                      : line.startsWith('-')
                        ? 'text-[var(--rose)]'
                        : 'text-[var(--muted)]';
                    return (
                      <div key={i} className={cls}>
                        {line || ' '}
                      </div>
                    );
                  })}
                </pre>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
