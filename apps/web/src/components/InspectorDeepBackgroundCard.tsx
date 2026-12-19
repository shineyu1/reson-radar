import { useEffect, useState } from 'react';
import { ExternalLink, FileSearch, Loader2, RefreshCw, SearchCheck } from 'lucide-react';
import { triggerProjectDeepResearch } from '../lib/api';
import { formatRelativeTime, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { DeepResearchDossier } from '../types/api';

interface InspectorDeepBackgroundCardProps {
  handle: string;
  initialDossier?: DeepResearchDossier | null;
  isPro?: boolean;
  onOpenAuth?: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const PREACHY_PUA_RE = /反\s*pua|pua\s*警告|pua\s*评级|反撸预警|pua/i;

function filterObjectiveFacts(list: string[]): string[] {
  return list
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !PREACHY_PUA_RE.test(s))
    .slice(0, 4);
}

export function InspectorDeepBackgroundCard({
  handle,
  initialDossier,
  isPro = true,
  onOpenAuth,
  onToast,
}: InspectorDeepBackgroundCardProps) {
  const { lang } = useI18n();
  const [dossier, setDossier] = useState<DeepResearchDossier | null>(initialDossier ?? null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    setDossier(initialDossier ?? null);
    setRunning(false);
  }, [handle, initialDossier]);

  const handleRun = async () => {
    if (!handle || running) return;
    if (!isPro && onOpenAuth) {
      onOpenAuth();
      return;
    }
    setRunning(true);
    try {
      const res = await triggerProjectDeepResearch(handle, Boolean(dossier));
      if (res.deep_research) {
        setDossier(res.deep_research);
        onToast('深度背景核验已更新', 'success');
      } else {
        onToast('暂未获取到新的公开背景记录', 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : '背景核验失败，请稍后重试', 'error');
    } finally {
      setRunning(false);
    }
  };

  if (!dossier) {
    return (
      <section
        data-testid="inspector-deep-background"
        className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 px-3.5 py-3 flex items-center justify-between gap-2 flex-wrap"
      >
        <div className="min-w-0 flex items-center gap-2 text-xs text-[var(--muted)]">
          <FileSearch size={13.5} className="text-[var(--brand)] shrink-0" />
          <span>暂无深度背景核验记录 · 可核验团队溯源、关联盘与文档锁仓 / KYC 条款</span>
        </div>
        <button
          type="button"
          disabled={running}
          data-testid="inspector-deep-research-btn"
          onClick={() => void handleRun()}
          className="shrink-0 h-7 px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] hover:bg-[var(--brand)] hover:text-white text-[11px] font-semibold text-[var(--brand)] inline-flex items-center gap-1 ar-ease disabled:opacity-55"
        >
          {running ? <Loader2 size={11} className="animate-spin" /> : <SearchCheck size={11} />}
          <span>{running ? '核验中…' : '核验背景'}</span>
        </button>
      </section>
    );
  }

  const factCards = [
    { label: '团队背景核验', text: (dossier.team_check_zh || '').trim() },
    { label: '文档规则与锁仓 / KYC 条款', text: (dossier.docs_findings_zh || '').trim() },
    { label: '链上与关联盘核验', text: (dossier.onchain_check_zh || '').trim() },
  ].filter((c) => c.text.length > 0 && !PREACHY_PUA_RE.test(c.text));

  const riskFacts = filterObjectiveFacts(dossier.red_flags_zh || []);
  const positiveFacts = filterObjectiveFacts(dossier.green_flags_zh || []);
  const cleanSummary = (dossier.summary_zh || '').trim();

  return (
    <section
      data-testid="inspector-deep-background"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/50 p-3.5 space-y-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <h4 className="ar-heading text-xs font-semibold text-[var(--ink)] inline-flex items-center gap-1.5 m-0">
            <SearchCheck size={13.5} className="text-[var(--brand)]" />
            <span>深度背景核验</span>
          </h4>
          {dossier.verified_at && (
            <span className="text-[11px] mono-num text-[var(--muted)]">
              {formatRelativeTime(dossier.verified_at, lang)}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={running}
          data-testid="inspector-deep-research-btn"
          onClick={() => void handleRun()}
          className="h-6 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease disabled:opacity-55"
        >
          {running ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
          <span>{running ? '更新中…' : '重新核验'}</span>
        </button>
      </div>

      {cleanSummary && !PREACHY_PUA_RE.test(cleanSummary) && (
        <p className="text-xs text-[var(--ink)] bg-[var(--surface)] border border-[var(--border-soft)] rounded-lg px-3 py-2 m-0 leading-relaxed">
          {cleanSummary}
        </p>
      )}

      {factCards.length > 0 && (
        <div className="grid grid-cols-1 gap-2">
          {factCards.map((card) => (
            <div
              key={card.label}
              className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2.5 space-y-1"
            >
              <div className="text-[11px] font-semibold text-[var(--muted)]">{card.label}</div>
              <div className="text-xs text-[var(--ink-2)] leading-relaxed">{card.text}</div>
            </div>
          ))}
        </div>
      )}

      {(riskFacts.length > 0 || positiveFacts.length > 0) && (
        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
          {positiveFacts.map((f, i) => (
            <span
              key={`pos-${i}`}
              className="rounded-md border border-[var(--green-border)] bg-[var(--green-soft)] px-2 py-0.5 font-medium text-[var(--green)]"
            >
              {f}
            </span>
          ))}
          {riskFacts.map((f, i) => (
            <span
              key={`risk-${i}`}
              className="rounded-md border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2 py-0.5 font-medium text-[var(--amber-ink)]"
            >
              {f}
            </span>
          ))}
        </div>
      )}

      {dossier.sources.length > 0 && (
        <div className="pt-2 border-t border-[var(--border-soft)] flex items-center gap-2 flex-wrap text-[11px]">
          <span className="text-[var(--muted)]">核验来源：</span>
          {dossier.sources.slice(0, 5).map((s, idx) => {
            const href = safeExternalUrl(s.url);
            if (!href) return null;
            return (
              <a
                key={idx}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--brand)] hover:underline inline-flex items-center gap-0.5 font-medium"
              >
                <span>{s.label}</span>
                <ExternalLink size={9.5} />
              </a>
            );
          })}
        </div>
      )}
    </section>
  );
}
