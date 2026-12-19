import { Lightbulb, Power, ShieldCheck, XCircle } from 'lucide-react';
import { formatShortChain } from '../lib/format';
import type {
  ActiveDynamicRuleItem,
  ActiveHypothesisBrief,
  ActiveWatchMandateItem,
} from '../lib/admin-chief-api';

interface AdminProactiveGovernanceLedgerProps {
  mandates: ActiveWatchMandateItem[];
  rules: ActiveDynamicRuleItem[];
  hypotheses: ActiveHypothesisBrief[];
  busyId: string | null;
  onCancelMandate: (id: string) => void;
  onDisableRule: (id: string) => void;
  onFocusProject: (handle: string) => void;
}

const MANDATE_KIND_LABEL: Record<string, { label: string; cls: string }> = {
  spinoff_watch: { label: '老盘孵新盯防', cls: 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]' },
  window_watch: { label: '窗口盯防', cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]' },
  topic_rescope: { label: '72h 改题聚焦', cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]' },
};

const RULE_KIND_LABEL: Record<string, { label: string; cls: string }> = {
  noise_pattern: { label: '噪音拦截', cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]' },
  teaser_pattern: { label: '仅当预告', cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]' },
  actionable_pattern: { label: '重点放行', cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]' },
  handle_mute: { label: '拉黑账号', cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]' },
};

export function AdminProactiveGovernanceLedger({
  mandates,
  rules,
  hypotheses,
  busyId,
  onCancelMandate,
  onDisableRule,
  onFocusProject,
}: AdminProactiveGovernanceLedgerProps) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      <div data-testid="chief-governance-controls" className="space-y-4">
        <section className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-5 py-3 border-b border-[var(--border-soft)] flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[var(--ink)] inline-flex items-center gap-1.5">
              <ShieldCheck size={14} className="text-[var(--ink-2)]" />
              <span>生效中的 L4 定向盯防与改题契约</span>
            </span>
            <span className="text-2xs mono-num text-[var(--muted)]">{mandates.length} 条</span>
          </div>
          {mandates.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--muted)]">
              暂无生效中的盯防单，可在上方指令舱输入「盯紧 @账号 有发新盘通知我」。
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-soft)]">
              {mandates.map((m) => {
                const meta = MANDATE_KIND_LABEL[m.mandate_kind] || MANDATE_KIND_LABEL.spinoff_watch;
                return (
                  <div key={m.id} data-testid={`watch-mandate-${m.id}`} className="px-5 py-3 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`rounded-full border px-2 py-0 text-2xs font-semibold ${meta.cls}`}>{meta.label}</span>
                        {m.target_handle && <span className="text-xs font-bold mono-num text-[var(--ink)]">@{m.target_handle}</span>}
                        {m.chain_slug && (
                          <span className="rounded-full bg-[var(--surface-sub)] px-2 py-0 text-2xs font-medium text-[var(--ink-2)]">
                            {formatShortChain(m.chain_slug)}
                          </span>
                        )}
                        {m.triggered_count > 0 && (
                          <span className="text-2xs mono-num text-[var(--green)]">已触发 {m.triggered_count} 次</span>
                        )}
                      </div>
                      <div className="text-xs text-[var(--ink-2)] leading-snug">
                        {m.instruction_zh || m.pattern_text || '定向盯防中'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === `mandate:${m.id}`}
                      data-testid={`cancel-mandate-${m.id}`}
                      onClick={() => onCancelMandate(m.id)}
                      className="h-7 px-2.5 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--rose-soft)] hover:text-[var(--rose)] hover:border-[var(--rose-border)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 shrink-0 ar-ease disabled:opacity-50"
                    >
                      <XCircle size={11} />
                      <span>取消盯防</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-5 py-3 border-b border-[var(--border-soft)] flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[var(--ink)] inline-flex items-center gap-1.5">
              <Power size={14} className="text-[var(--ink-2)]" />
              <span>生效中的动态过滤规则</span>
            </span>
            <span className="text-2xs mono-num text-[var(--muted)]">{rules.length} 条</span>
          </div>
          {rules.length === 0 ? (
            <div className="p-5 text-center text-xs text-[var(--muted)]">
              暂无生效中的动态规则，可通过指令舱一句话教导系统过滤偏好。
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-soft)]">
              {rules.map((r) => {
                const meta = RULE_KIND_LABEL[r.rule_kind] || {
                  label: r.rule_kind,
                  cls: 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)]',
                };
                return (
                  <div key={r.id} data-testid={`chief-rule-${r.id}`} className="px-5 py-3 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`rounded-full border px-2 py-0 text-2xs font-semibold ${meta.cls}`}>{meta.label}</span>
                        {r.pattern && (
                          <span className="text-2xs mono-num text-[var(--muted)] truncate max-w-[180px]">{r.pattern}</span>
                        )}
                        {r.hit_count > 0 && <span className="text-2xs mono-num text-[var(--muted)]">命中 {r.hit_count}</span>}
                      </div>
                      <div className="text-xs text-[var(--ink-2)] leading-snug">{r.description_zh}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === `rule:${r.id}`}
                      data-testid={`disable-rule-${r.id}`}
                      onClick={() => onDisableRule(r.id)}
                      className="h-7 px-2.5 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--rose-soft)] hover:text-[var(--rose)] hover:border-[var(--rose-border)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 shrink-0 ar-ease disabled:opacity-50"
                    >
                      <Power size={11} />
                      <span>停用规则</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section data-testid="chief-discourse-hypotheses" className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-5 py-3 border-b border-[var(--border-soft)] flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-[var(--ink)] inline-flex items-center gap-1.5">
            <Lightbulb size={14} className="text-[var(--amber-ink)]" />
            <span>L3 水下重点蹲点悬案（高频盯梢 · 亮牌自动转正）</span>
          </span>
          <span className="text-2xs mono-num text-[var(--muted)]">{hypotheses.length} 条蹲点中</span>
        </div>
        {hypotheses.length === 0 ? (
          <div className="p-6 text-center text-xs text-[var(--muted)]">
            暂无水下重点蹲点悬案，命中强关注水下新盘、联创隐身号或跨圈言论共振后自动入池高频盯梢。
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-soft)] max-h-[520px] overflow-y-auto">
            {hypotheses.map((h) => (
              <div key={h.id} className="px-5 py-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => h.project_handle && onFocusProject(h.project_handle)}
                      className="text-xs font-bold mono-num text-[var(--ink)] hover:underline"
                    >
                      @{h.project_handle}
                    </button>
                    <span className="rounded-full bg-[var(--surface-sub)] px-2 py-0 text-2xs font-medium text-[var(--muted)]">
                      {h.route_label_zh}
                    </span>
                  </div>
                  <span className="rounded-full border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2 py-0 text-2xs font-semibold text-[var(--amber-ink)]">
                    高频蹲点中
                  </span>
                </div>
                <p className="m-0 text-xs text-[var(--ink-2)] leading-relaxed">{h.hypothesis_text_zh}</p>
                {h.validation_criteria_zh && (
                  <div className="text-2xs text-[var(--muted)] leading-snug">转正条件：{h.validation_criteria_zh}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
