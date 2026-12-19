import { useState } from 'react';
import { useI18n } from '../lib/i18n';
import type { OracleWinItem } from '../types/api';

interface AdminWinsTabProps {
  wins: OracleWinItem[];
  busy: boolean;
  onPublish: (payload: {
    handle: string;
    display_name: string;
    chain?: string;
    real_cost_zh: string;
    peak_multiple: string;
    notes_zh?: string;
  }) => Promise<void>;
}

export function AdminWinsTab({ wins, busy, onPublish }: AdminWinsTabProps) {
  const { pick } = useI18n();
  const [form, setForm] = useState({
    handle: '',
    display_name: '',
    chain: '',
    real_cost_zh: '',
    peak_multiple: '',
    notes_zh: '',
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.handle.trim() || !form.peak_multiple.trim()) return;
    await onPublish({
      handle: form.handle.trim().replace(/^@+/, ''),
      display_name: form.display_name.trim() || form.handle.trim(),
      chain: form.chain.trim() || undefined,
      real_cost_zh: form.real_cost_zh.trim() || '仅 Gas',
      peak_multiple: form.peak_multiple.trim(),
      notes_zh: form.notes_zh.trim() || undefined,
    });
    setForm({ handle: '', display_name: '', chain: '', real_cost_zh: '', peak_multiple: '', notes_zh: '' });
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5"
      >
        <input
          required
          placeholder="@handle"
          value={form.handle}
          onChange={(e) => setForm((f) => ({ ...f, handle: e.target.value }))}
          className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs"
        />
        <input
          placeholder={pick('项目名称', 'Display Name')}
          value={form.display_name}
          onChange={(e) => setForm((f) => ({ ...f, display_name: e.target.value }))}
          className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs"
        />
        <input
          placeholder={pick('生态 (如 zero)', 'Chain (e.g. zero)')}
          value={form.chain}
          onChange={(e) => setForm((f) => ({ ...f, chain: e.target.value }))}
          className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs"
        />
        <input
          placeholder={pick('真实成本（含平台费）', 'True cost')}
          value={form.real_cost_zh}
          onChange={(e) => setForm((f) => ({ ...f, real_cost_zh: e.target.value }))}
          className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs"
        />
        <input
          required
          placeholder={pick('实证倍数（如 8.5x）', 'Peak multiple (e.g. 8.5x)')}
          value={form.peak_multiple}
          onChange={(e) => setForm((f) => ({ ...f, peak_multiple: e.target.value }))}
          className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs"
        />
        <button
          type="submit"
          disabled={busy}
          className="h-8 rounded-md bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold"
        >
          {pick('发布实证战绩', 'Publish Verified Win')}
        </button>
      </form>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border-soft)]">
        {wins.length === 0 ? (
          <div className="p-5 text-xs text-[var(--muted)]">{pick('暂无已发布实证战绩。', 'No verified wins yet.')}</div>
        ) : (
          wins.map((w) => (
            <div key={w.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
              <div>
                <span className="font-bold text-[var(--ink)]">{w.display_name}</span>{' '}
                <span className="mono-num text-[var(--muted)]">@{w.handle}</span>
              </div>
              <span className="font-extrabold mono-num text-[var(--green)]">{w.peak_multiple}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
