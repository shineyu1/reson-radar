import { useState } from 'react';
import { Loader2, Plus } from 'lucide-react';
import { manualTrackProject } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface TrackingManualAddBarProps {
  enabledChannelCount?: number | null;
  onOpenDelivery?: () => void;
  onAdded: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function TrackingManualAddBar({
  enabledChannelCount,
  onOpenDelivery,
  onAdded,
  onToast,
}: TrackingManualAddBarProps) {
  const { pick } = useI18n();
  const [input, setInput] = useState('');
  const [category, setCategory] = useState('new_project');
  const [note, setNote] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || busy) return;
    setBusy(true);
    try {
      const res = await manualTrackProject({
        input: input.trim(),
        category,
        note: note.trim() || undefined,
      });
      setInput('');
      setNote('');
      setExpanded(false);
      onToast(
        res.created
          ? pick(`已添加 @${res.handle}，正在后台补充项目资料`, `Added @${res.handle} & fetching project info`)
          : pick(`已将 @${res.handle} 加入我的追踪`, `Tracked @${res.handle}`),
        'success'
      );
      if (res.handle) onAdded(res.handle);
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('添加追踪失败', 'Manual track failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const connected = typeof enabledChannelCount === 'number' && enabledChannelCount > 0;

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="tracking-manual-add-bar"
      className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 space-y-1.5"
    >
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          data-testid="manual-track-input"
          value={input}
          onFocus={() => setExpanded(true)}
          onChange={(e) => setInput(e.target.value)}
          placeholder={pick('输入 @推特账号 或链接快速追踪…', 'Paste @handle or URL to track…')}
          className="flex-1 min-w-0 h-7 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 text-xs text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:outline-none focus:border-[var(--brand)] ar-ease"
        />
        <button
          type="submit"
          data-testid="manual-track-submit"
          disabled={busy || !input.trim()}
          className="h-7 px-2.5 rounded bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 shrink-0 disabled:opacity-45 ar-ease"
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Plus size={12} />}
          <span>{pick('添加', 'Add')}</span>
        </button>

        {connected && onOpenDelivery && (
          <button
            type="button"
            onClick={onOpenDelivery}
            title={pick(`${enabledChannelCount} 个提醒通道已连通`, `${enabledChannelCount} alert channels active`)}
            className="h-7 px-2 rounded border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--hover)] text-2xs text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 shrink-0 ar-ease"
          >
            <span className="ar-dot bg-[var(--green)]" />
            <span className="mono-num">{enabledChannelCount}</span>
          </button>
        )}
      </div>

      {expanded && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            aria-label={pick('项目类型', 'Category')}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="h-6 rounded border border-[var(--border)] bg-[var(--bg)] px-2 text-2xs font-medium text-[var(--ink-2)] focus:outline-none focus:border-[var(--brand)]"
          >
            <option value="new_project">{pick('早期新项目', 'New Project')}</option>
            <option value="old_protocol_play">{pick('成熟协议新活动', 'Existing Project Campaign')}</option>
          </select>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={140}
            placeholder={pick('一句话备注（勿填私钥/助记词）', '1-line note (no private keys)')}
            className="flex-1 min-w-[150px] h-6 rounded border border-[var(--border)] bg-[var(--bg)] px-2 text-2xs text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:outline-none focus:border-[var(--brand)]"
          />
        </div>
      )}
    </form>
  );
}
