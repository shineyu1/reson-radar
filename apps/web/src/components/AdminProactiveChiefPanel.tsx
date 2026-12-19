import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Layers, Loader2, RefreshCw, Send, Terminal, Zap } from 'lucide-react';
import {
  EMPTY_PROACTIVE_INBOX,
  cancelAdminWatchMandate,
  disableAdminDynamicRule,
  fetchAdminProactiveInbox,
  sendAdminChiefCommand,
  type AdminChiefCommandResponse,
  type AdminProactiveInboxResponse,
} from '../lib/admin-chief-api';
import { formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { AdminProactiveActionCards } from './AdminProactiveActionCards';
import { AdminProactiveGovernanceLedger } from './AdminProactiveGovernanceLedger';

interface AdminProactiveChiefPanelProps {
  adminToken?: string;
  authReady: boolean;
  onFocusProject: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const QUICK_COMMANDS = [
  '盯紧 @montraxyz 有发新盘或新合作通知我',
  '重点关注 GIWA 链早期发射台',
  '以后别推纯嘴撸填表抽奖盘',
  '深研 @ammalgam',
];

export function AdminProactiveChiefPanel({
  adminToken,
  authReady,
  onFocusProject,
  onToast,
}: AdminProactiveChiefPanelProps) {
  const { lang } = useI18n();
  const [inbox, setInbox] = useState<AdminProactiveInboxResponse>(EMPTY_PROACTIVE_INBOX);
  const [loading, setLoading] = useState(false);
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const [lastReply, setLastReply] = useState<AdminChiefCommandResponse | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    if (!authReady) return;
    setLoading(true);
    try {
      const data = await fetchAdminProactiveInbox(adminToken);
      setInbox(data);
    } catch {
      // keep existing state cleanly if endpoint is temporarily unavailable
    } finally {
      setLoading(false);
    }
  }, [adminToken, authReady]);

  useEffect(() => {
    if (authReady) void loadInbox();
  }, [authReady, loadInbox]);

  const handleSubmitCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = command.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const res = await sendAdminChiefCommand(text, adminToken);
      setLastReply(res);
      setCommand('');
      onToast('指令已下达至主 Agent', 'success');
      await loadInbox();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '指令发送失败', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleCancelMandate = async (id: string) => {
    if (busyId) return;
    setBusyId(`mandate:${id}`);
    try {
      await cancelAdminWatchMandate(id, adminToken);
      onToast('已取消该条定向盯防', 'info');
      await loadInbox();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '取消盯防失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDisableRule = async (id: string) => {
    if (busyId) return;
    setBusyId(`rule:${id}`);
    try {
      await disableAdminDynamicRule(id, adminToken);
      onToast('已停用该条动态过滤规则', 'info');
      await loadInbox();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '停用规则失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const c = inbox.l0_to_l4_counts;
  const layerPills = [
    { tier: 'L1', label: '原始证据/言论', value: c.l1_raw_events + c.l1_scout_mentions, sub: `事件 ${c.l1_raw_events} · 言论 ${c.l1_scout_mentions}`, tone: 'text-[var(--ink)]' },
    { tier: 'L2', label: '纯未发币精选', value: c.l2_pure_pretge_featured, sub: 'Pre-TGE 精选', tone: 'text-[var(--green)]' },
    { tier: 'L2', label: '验真聪明号', value: c.l2_vetted_scouts, sub: '反串清洗后', tone: 'text-[var(--brand)]' },
    { tier: 'L3', label: '水下蹲点悬案', value: c.l3_active_hypotheses, sub: '高频蹲守 · 亮牌转正', tone: 'text-[var(--amber-ink)]' },
    { tier: 'L4', label: '生效盯防与规则', value: c.l4_active_mandates + c.l4_active_rules, sub: `盯防 ${c.l4_active_mandates} · 规则 ${c.l4_active_rules}`, tone: 'text-[var(--ink)]' },
  ];

  return (
    <div data-testid="admin-proactive-chief-panel" className="space-y-4">
      <section data-testid="chief-l0-l4-strip" className="rounded-[20px] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--ink)]">
            <Layers size={14} className="text-[var(--ink-2)]" />
            <span>五层数据底座健康快照</span>
            {inbox.generated_at && (
              <span className="text-2xs font-normal text-[var(--muted)] mono-num">
                更新于 {formatRelativeTime(inbox.generated_at, lang)}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={loading || !authReady}
            onClick={() => void loadInbox()}
            className="h-7 px-3 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease disabled:opacity-50"
          >
            <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
            <span>刷新参谋匣</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {layerPills.map((item) => (
            <div key={`${item.tier}-${item.label}`} className="rounded-2xl bg-[var(--surface-sub)] px-3.5 py-2.5">
              <div className="text-2xs font-semibold text-[var(--muted)] truncate">
                {item.tier} {item.label}
              </div>
              <div className={`text-base font-extrabold mono-num mt-0.5 ${item.tone}`}>
                {item.value.toLocaleString('zh-CN')}
              </div>
              <div className="text-2xs text-[var(--muted)] truncate mt-0.5">{item.sub}</div>
            </div>
          ))}
        </div>
      </section>

      <section data-testid="chief-command-box" className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Zap size={15} className="text-[var(--ink)]" />
            <h3 className="text-sm font-bold text-[var(--ink)] m-0">一句话调控主 Agent 指令舱</h3>
          </div>
          <span className="text-2xs text-[var(--muted)]">
            L1 定向盯防与规则即时生效 · L2 生成审批提案 · 资金与灵魂红线永久拦截
          </span>
        </div>

        <form onSubmit={(e) => void handleSubmitCommand(e)} className="flex items-center gap-2">
          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            data-testid="chief-command-input"
            placeholder="例如：盯紧 @montraxyz 有发新盘或新合作通知我，或 以后别推纯嘴撸填表盘…"
            className="flex-1 min-w-0 h-10 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] px-4 text-xs text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:outline-none focus:border-[var(--ink)]"
          />
          <button
            type="submit"
            disabled={sending || !command.trim() || !authReady}
            data-testid="chief-command-submit"
            className="h-10 px-5 rounded-full bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 hover:opacity-90 ar-ease disabled:opacity-50"
          >
            {sending ? <Loader2 size={13} className="animate-spin" /> : <Send size={12} />}
            <span>发送指令</span>
          </button>
        </form>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-2xs text-[var(--muted)] mr-0.5">快捷示例：</span>
          {QUICK_COMMANDS.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setCommand(example)}
              className="h-7 px-3 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-2xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease"
            >
              {example}
            </button>
          ))}
        </div>

        {lastReply && (
          <div data-testid="chief-command-reply" className="rounded-2xl border border-[var(--border)] bg-[var(--surface-sub)] px-4 py-3 space-y-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Terminal size={12} className="text-[var(--ink-2)]" />
              <span className="text-2xs font-bold text-[var(--ink)]">主 Agent 回复</span>
              {lastReply.applied_actions.map((act, idx) => (
                <span
                  key={`${act.type}-${idx}`}
                  className={`rounded-full border px-2 py-0 text-2xs font-semibold ${
                    act.requires_approval || act.level === 'L2'
                      ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                      : 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                  }`}
                >
                  {act.level ? `${act.level} · ` : ''}
                  {act.summary_zh || act.type}
                </span>
              ))}
              {lastReply.blocked_forbidden_count > 0 && (
                <span className="rounded-full border border-[var(--rose-border)] bg-[var(--rose-soft)] px-2 py-0 text-2xs font-semibold text-[var(--rose)]">
                  红线拦截 {lastReply.blocked_forbidden_count}
                </span>
              )}
            </div>
            <p className="m-0 text-xs text-[var(--ink-2)] whitespace-pre-wrap leading-relaxed">
              {lastReply.reply_zh || '指令已处理。'}
            </p>
          </div>
        )}

        {inbox.recent_chat.length > 0 && (
          <div className="pt-1 border-t border-[var(--border-soft)]">
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              className="text-2xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1"
            >
              <span>最近指令历史（{inbox.recent_chat.length}）</span>
              {historyOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
            {historyOpen && (
              <div className="mt-2 space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {inbox.recent_chat.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      msg.role === 'owner'
                        ? 'bg-[var(--surface-sub)] text-[var(--ink)]'
                        : 'border border-[var(--border-soft)] bg-[var(--surface-elev)] text-[var(--ink-2)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-2xs text-[var(--muted)] mb-0.5">
                      <span className="font-semibold">{msg.role === 'owner' ? '站长指令' : '主 Agent'}</span>
                      {msg.created_at && <span className="mono-num">{formatRelativeTime(msg.created_at, lang)}</span>}
                    </div>
                    <div className="whitespace-pre-wrap">{msg.content}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <AdminProactiveActionCards cards={inbox.action_cards} onFocusProject={onFocusProject} onToast={onToast} />

      <AdminProactiveGovernanceLedger
        mandates={inbox.watch_mandates}
        rules={inbox.dynamic_rules}
        hypotheses={inbox.discourse_hypotheses}
        busyId={busyId}
        onCancelMandate={(id) => void handleCancelMandate(id)}
        onDisableRule={(id) => void handleDisableRule(id)}
        onFocusProject={onFocusProject}
      />
    </div>
  );
}
