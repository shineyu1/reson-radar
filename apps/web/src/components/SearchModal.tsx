import { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, Sparkles, X } from 'lucide-react';
import { searchProjects, triggerResearchNow } from '../lib/api';
import { formatGradeLabel, formatShortChain, gradeBadgeClass } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { normalizeUserSearchQuery } from '../lib/search-query';
import type { ProjectSummary } from '../types/api';

interface SearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectProject: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function SearchModal({ open, onClose, onSelectProject, onToast }: SearchModalProps) {
  const { lang, pick, bilingual } = useI18n();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<ProjectSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [researching, setResearching] = useState(false);

  useEffect(() => {
    if (!open) {
      setQ('');
      setResults([]);
    }
  }, [open]);

  const parsed = useMemo(() => normalizeUserSearchQuery(q), [q]);
  const cleanHandle = parsed.extractedHandle;
  const looksLikeHandle = /^[a-z0-9_]{2,30}$/.test(cleanHandle);
  const searchTerm = parsed.explicitHandle
    ? parsed.extractedHandle
    : parsed.normalizedQuery || parsed.rawTrimmed;

  useEffect(() => {
    if (!open) return;
    if (!searchTerm) {
      setResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        setResults(await searchProjects(searchTerm));
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, searchTerm]);

  const exactMatch = useMemo(
    () => (cleanHandle ? results.find((r) => (r.handle || '').toLowerCase() === cleanHandle) || null : null),
    [results, cleanHandle]
  );

  const orderedResults = useMemo(
    () => (exactMatch ? [exactMatch, ...results.filter((r) => r !== exactMatch)] : results),
    [results, exactMatch]
  );

  if (!open) return null;

  const handleResearchNow = async () => {
    if (!looksLikeHandle || researching) return;
    setResearching(true);
    try {
      const res = await triggerResearchNow(cleanHandle);
      onToast(res.message || pick(`已提交 @${cleanHandle}，正在为您整理项目资料`, `Queued profile check for @${cleanHandle}`), 'success');
      onSelectProject(cleanHandle);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('提交分析失败', 'Failed to submit analysis'), 'error');
    } finally {
      setResearching(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[85] flex items-start justify-center pt-[12vh] bg-black/55 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="search-modal"
        className="w-full max-w-[560px] rounded-lg border border-[var(--border)] bg-[var(--surface-elev)] overflow-hidden shadow-[var(--shadow-lg)]"
      >
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center gap-2.5">
          <Search size={15} className="text-[var(--muted)] shrink-0" />
          <input
            autoFocus
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter') {
                if (exactMatch?.handle) {
                  e.preventDefault();
                  onSelectProject(exactMatch.handle);
                  onClose();
                } else if (results.length === 0 && looksLikeHandle) {
                  e.preventDefault();
                  void handleResearchNow();
                }
              }
            }}
            placeholder={pick('搜索项目名称、@推特账号，或直接粘贴 X / 官网链接…', 'Search projects, @account, or paste X / website URL…')}
            data-testid="search-modal-input"
            className="flex-1 bg-transparent text-sm text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:outline-none"
          />
          {searching && <Loader2 size={14} className="animate-spin text-[var(--muted)]" />}
          <button
            type="button"
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            className="h-7 w-7 rounded inline-flex items-center justify-center text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] ar-ease"
          >
            <X size={15} />
          </button>
        </div>

        <div className="max-h-[380px] overflow-y-auto divide-y divide-[var(--border-soft)]">
          {orderedResults.map((item) => {
            const isExact = Boolean(exactMatch && item === exactMatch);
            return (
              <button
                key={item.handle || item.id}
                type="button"
                data-testid={isExact ? 'search-exact-match-row' : undefined}
                onClick={() => { if (item.handle) onSelectProject(item.handle); onClose(); }}
                className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 ar-ease ${
                  isExact ? 'bg-[var(--selected)] hover:bg-[var(--selected)]' : 'hover:bg-[var(--hover)]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-semibold text-sm text-[var(--ink)] truncate max-w-[220px]">{item.display_name}</span>
                    {item.handle && <span className="text-xs mono-num text-[var(--muted)]">@{item.handle}</span>}
                    {isExact && (
                      <span className="shrink-0 rounded bg-[var(--green-soft)] px-1.5 py-0 text-2xs font-semibold text-[var(--green)]">
                        {pick('已收录 · 回车直达', 'Exact Match · Enter')}
                      </span>
                    )}
                    {item.chain && (
                      <span className="shrink-0 rounded bg-[var(--surface-sub)] px-1.5 py-0 text-2xs font-medium text-[var(--ink-2)] whitespace-nowrap">
                        {formatShortChain(item.chain)}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--muted)] truncate mt-0.5">
                    {bilingual(item.one_liner_zh, item.one_liner_en)}
                  </div>
                </div>
                <span className={`rounded border px-1.5 py-0.5 text-2xs font-bold mono-num shrink-0 ${gradeBadgeClass(item.grade)}`}>
                  {formatGradeLabel(item.grade, lang)}
                </span>
              </button>
            );
          })}

          {looksLikeHandle && (
            <div className="px-4 py-3 bg-[var(--surface-sub)] flex items-center justify-between gap-3">
              <div className="text-xs text-[var(--ink-2)]">
                {pick(`立即分析 @${cleanHandle} 并生成项目详情`, `Analyze @${cleanHandle} and build project profile`)}
              </div>
              <button
                type="button"
                disabled={researching}
                data-testid="search-research-now-btn"
                onClick={handleResearchNow}
                className="h-8 px-3.5 rounded bg-[var(--brand)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 hover:opacity-90 ar-ease disabled:opacity-50"
              >
                {researching ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                <span>{pick('立即分析', 'Analyze Now')}</span>
              </button>
            </div>
          )}

          {!q.trim() && (
            <div className="p-6 text-center text-xs text-[var(--muted)]">
              {pick('支持搜索项目名称、@推特账号，或直接粘贴 X 主页 / 推文 / 官网链接。', 'Search by name, @account, or paste any X / website link.')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
