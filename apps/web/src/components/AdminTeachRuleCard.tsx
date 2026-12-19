import { useCallback, useEffect, useState } from 'react';
import { BookOpenCheck, Loader2, Power, Send } from 'lucide-react';
import {
  fetchAdminDynamicRules,
  teachAdminRule,
  toggleAdminDynamicRule,
  type AdminDynamicRuleItem,
  type DynamicRuleKind,
} from '../lib/admin-rl-api';
import { useI18n } from '../lib/i18n';

interface AdminTeachRuleCardProps {
  adminToken?: string;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const KIND_OPTIONS: Array<{ id: '' | DynamicRuleKind; zh: string; en: string }> = [
  { id: '', zh: '自动识别', en: 'Auto' },
  { id: 'noise_pattern', zh: '噪音拦截', en: 'Noise Filter' },
  { id: 'teaser_pattern', zh: '仅当预告', en: 'Teaser Only' },
  { id: 'actionable_pattern', zh: '重点放行', en: 'Priority Pass' },
  { id: 'handle_mute', zh: '拉黑账号', en: 'Mute Handle' },
];

const KIND_BADGE: Record<string, { zh: string; en: string; cls: string }> = {
  noise_pattern: { zh: '噪音拦截', en: 'Noise', cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]' },
  teaser_pattern: { zh: '仅当预告', en: 'Teaser', cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]' },
  actionable_pattern: { zh: '重点放行', en: 'Actionable', cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]' },
  handle_mute: { zh: '拉黑账号', en: 'Muted', cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]' },
};

export function AdminTeachRuleCard({ adminToken, onToast }: AdminTeachRuleCardProps) {
  const { pick } = useI18n();
  const [instruction, setInstruction] = useState('');
  const [ruleKind, setRuleKind] = useState<'' | DynamicRuleKind>('');
  const [rules, setRules] = useState<AdminDynamicRuleItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    try {
      const list = await fetchAdminDynamicRules(adminToken);
      setRules(list);
    } catch {
      // non-blocking
    }
  }, [adminToken]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = instruction.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    try {
      const res = await teachAdminRule(
        { instruction: text, ...(ruleKind ? { rule_kind: ruleKind } : {}) },
        adminToken
      );
      setInstruction('');
      setRuleKind('');
      const demoted = Array.isArray(res.retroactive_demoted_handles) ? res.retroactive_demoted_handles : [];
      if (demoted.length > 0) {
        const msg = pick(
          `规则已写入研判 Skill，并当场清退 ${demoted.length} 个撞规项目（可在近7天移出撤回）`,
          `Rule saved to triage Skill & demoted ${demoted.length} matching projects (reversible in Removed 7d)`
        );
        const sample = demoted.slice(0, 6).map((h) => `@${h.replace(/^@+/, '')}`).join(', ');
        setLastFeedback(`${msg}：${sample}${demoted.length > 6 ? '…' : ''}`);
        onToast(msg, 'success');
      } else {
        const msg =
          res.summary_zh ||
          pick('规则已写入研判 Skill，后续自动生效且可随时一键停用', 'Rule saved to triage Skill and active immediately');
        setLastFeedback(msg);
        onToast(msg, 'success');
      }
      await loadRules();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('保存规矩失败', 'Failed to teach rule'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (r: AdminDynamicRuleItem) => {
    if (togglingId) return;
    setTogglingId(r.id);
    try {
      await toggleAdminDynamicRule(r.id, adminToken);
      onToast(r.enabled ? pick('已停用该条规矩', 'Rule disabled') : pick('已恢复启用该条规矩', 'Rule re-enabled'), 'info');
      await loadRules();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('切换规则状态失败', 'Toggle failed'), 'error');
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <section
      data-testid="admin-teach-rule-card"
      className="rounded-xl border border-[var(--brand-border)] bg-[var(--surface)] p-3.5 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h4 className="text-xs font-bold text-[var(--ink)] flex items-center gap-1.5 m-0">
          <BookOpenCheck size={14} className="text-[var(--brand)]" />
          <span>{pick('教 AI 一条排雷规矩（永久写入 Skill · 当场洗池）', 'Teach AI a Filter Rule (Persists to Skill & Sweeps Pool)')}</span>
        </h4>
        <span className="text-2xs mono-num text-[var(--muted)]">
          {pick(`${rules.filter((r) => r.enabled).length} 条生效中`, `${rules.filter((r) => r.enabled).length} active`)}
        </span>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {KIND_OPTIONS.map((opt) => (
            <button
              key={opt.id || 'auto'}
              type="button"
              onClick={() => setRuleKind(opt.id)}
              className={`h-6 px-2 rounded-full border text-2xs font-semibold transition-colors ${
                ruleKind === opt.id
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {pick(opt.zh, opt.en)}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            data-testid="teach-rule-input"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder={pick('例如：纯转发抽奖推文直接判噪音，或 拉黑 @xxx', 'e.g. Mute retweet giveaways as noise, or mute @handle')}
            className="flex-1 min-w-0 h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:outline-none focus:border-[var(--brand)]"
          />
          <button
            type="submit"
            disabled={submitting || !instruction.trim()}
            data-testid="teach-rule-submit"
            className="h-8 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
          >
            {submitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={11} />}
            <span>{pick('教给系统', 'Teach Rule')}</span>
          </button>
        </div>
      </form>

      {lastFeedback && (
        <div
          data-testid="teach-rule-feedback"
          className="rounded-lg border border-[var(--green-border)] bg-[var(--green-soft)] px-2.5 py-1.5 text-2xs font-semibold text-[var(--green)] leading-relaxed"
        >
          {lastFeedback}
        </div>
      )}

      {rules.length > 0 && (
        <div className="pt-2 border-t border-[var(--border-soft)] space-y-1.5 max-h-44 overflow-y-auto">
          {rules.slice(0, 12).map((r) => {
            const meta = KIND_BADGE[r.rule_kind] || {
              zh: r.rule_kind,
              en: r.rule_kind,
              cls: 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)]',
            };
            return (
              <div
                key={r.id}
                className={`rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 px-2.5 py-1.5 flex items-center justify-between gap-2 text-2xs ${
                  r.enabled ? '' : 'opacity-55'
                }`}
              >
                <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                  <span className={`shrink-0 rounded border px-1.5 py-0 font-semibold ${meta.cls}`}>
                    {pick(meta.zh, meta.en)}
                  </span>
                  <span className="font-semibold text-[var(--ink)] truncate max-w-[260px]">
                    {r.description_zh || r.label_zh || r.pattern}
                  </span>
                  {r.pattern && r.description_zh && r.pattern !== r.description_zh && (
                    <span className="mono-num text-[var(--muted)] truncate max-w-[140px]">{r.pattern}</span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={togglingId === r.id}
                  data-testid={`dynamic-rule-toggle-${r.id}`}
                  onClick={() => void handleToggle(r)}
                  className={`shrink-0 h-6 px-2 rounded border text-2xs font-semibold inline-flex items-center gap-1 ${
                    r.enabled
                      ? 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:text-[var(--rose)]'
                      : 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                  }`}
                >
                  <Power size={10} />
                  <span>{r.enabled ? pick('停用', 'Disable') : pick('恢复', 'Restore')}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
