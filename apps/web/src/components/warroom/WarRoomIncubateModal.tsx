import { useState } from 'react';
import { Loader2, Plus, Sparkles, X } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import {
  createSpotlightEcosystem,
  type EmergingCandidateDto,
  type SpotlightKind,
} from '../../lib/ecosystem-spotlights-api';

interface WarRoomIncubateModalProps {
  open: boolean;
  candidates: EmergingCandidateDto[];
  onClose: () => void;
  onCreated: (slug: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function WarRoomIncubateModal({
  open,
  candidates,
  onClose,
  onCreated,
  onToast,
}: WarRoomIncubateModalProps) {
  const { pick, bilingual } = useI18n();
  const [nameZh, setNameZh] = useState('');
  const [kind, setKind] = useState<SpotlightKind>('protocol_eco');
  const [seedsRaw, setSeedsRaw] = useState('');
  const [keywordsRaw, setKeywordsRaw] = useState('');
  const [taglineZh, setTaglineZh] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handlePromoteCandidate = async (c: EmergingCandidateDto) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await createSpotlightEcosystem({
        slug: c.slug,
        kind: c.kind,
        display_name_zh: c.display_name_zh,
        display_name_en: c.display_name_en,
        tagline_zh: c.reason_zh,
        parent_chain_slug: c.parent_chain_slug,
        seed_handles: c.seed_handles,
        keywords: c.keywords,
      });
      onToast(pick(`已独立成板块：${c.display_name_zh}`, `Promoted ${c.display_name_en}`), 'success');
      onCreated(res.slug);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('立项失败', 'Failed to promote'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameZh.trim() || busy) return;
    setBusy(true);
    try {
      const seeds = seedsRaw.split(/[,，\s]+/).map((s) => s.replace(/^@+/, '').trim()).filter(Boolean);
      const keywords = keywordsRaw.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean);
      const res = await createSpotlightEcosystem({
        kind,
        display_name_zh: nameZh.trim(),
        tagline_zh: taglineZh.trim(),
        seed_handles: seeds,
        keywords: keywords.length > 0 ? keywords : [nameZh.trim()],
      });
      onToast(
        pick(
          `已孵化「${nameZh.trim()}」板块${res.seeds_registered > 0 ? `，并新增 ${res.seeds_registered} 个种子监听` : ''}`,
          `Created ${nameZh.trim()}`,
        ),
        'success',
      );
      setNameZh(''); setSeedsRaw(''); setKeywordsRaw(''); setTaglineZh('');
      onCreated(res.slug);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('创建失败', 'Create failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="ecosystem-incubate-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-3"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
        <div className="px-5 py-3.5 border-b border-[var(--border-soft)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles size={15} className="text-[var(--brand)]" />
            <h3 className="text-sm font-semibold text-[var(--ink)] m-0">
              {pick('新兴生态发现 & 埋种子孵化', 'Emerging Ecosystems & Seed Incubation')}
            </h3>
          </div>
          <button type="button" onClick={onClose} className="h-7 w-7 rounded-lg hover:bg-[var(--hover)] text-[var(--muted)] inline-flex items-center justify-center">
            <X size={14} />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {candidates.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--ink-2)]">
                {pick('系统自动探测到的起势生态（一键独立成板块）', 'Auto-Detected Rising Ecosystems')}
              </div>
              <div className="space-y-1.5">
                {candidates.slice(0, 5).map((c) => (
                  <div
                    key={c.slug}
                    className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 px-3 py-2 flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-[var(--ink)]">{bilingual(c.display_name_zh, c.display_name_en)}</span>
                        <span className="text-[10.5px] rounded bg-[var(--surface)] border border-[var(--border-soft)] px-1.5 py-0 text-[var(--muted)]">
                          {c.kind === 'chain' ? pick('公链', 'Chain') : pick('子生态', 'Sub-Eco')}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--muted)] truncate">{bilingual(c.reason_zh, c.reason_en)}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePromoteCandidate(c)}
                      className="shrink-0 h-7 px-2.5 rounded-lg bg-[var(--brand-soft)] text-[var(--brand)] hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50 ar-ease"
                    >
                      <Plus size={12} />
                      <span>{pick('独立成板块', 'Promote')}</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmitCustom(e)} className="space-y-3 pt-2 border-t border-[var(--border-soft)]">
            <div className="text-xs font-semibold text-[var(--ink-2)]">
              {pick('主动埋种子新建生态板块（立刻反扫库存 + 持续监听）', 'Incubate Custom Ecosystem by Seeds')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                value={nameZh}
                onChange={(e) => setNameZh(e.target.value)}
                placeholder={pick('生态名，如：IMD 生态 / RGB 生态', 'Name, e.g. IMD Ecosystem')}
                className="h-8.5 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--ink)] outline-none focus:border-[var(--brand)]"
              />
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as SpotlightKind)}
                className="h-8.5 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--ink)] outline-none focus:border-[var(--brand)]"
              >
                <option value="protocol_eco">{pick('协议 / 母体子生态', 'Protocol Sub-Ecosystem')}</option>
                <option value="chain">{pick('公链生态', 'Chain Ecosystem')}</option>
              </select>
            </div>
            <input
              type="text"
              value={seedsRaw}
              onChange={(e) => setSeedsRaw(e.target.value)}
              placeholder={pick('核心种子账号（逗号分隔），如：@surfcoderepeat, @identitymd', 'Seed X handles: @surfcoderepeat, ...')}
              className="w-full h-8.5 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--ink)] outline-none focus:border-[var(--brand)]"
            />
            <input
              type="text"
              value={keywordsRaw}
              onChange={(e) => setKeywordsRaw(e.target.value)}
              placeholder={pick('匹配关键词（逗号分隔），如：identity.md, $IMD, POOL4', 'Keywords: identity.md, $IMD, POOL4')}
              className="w-full h-8.5 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--ink)] outline-none focus:border-[var(--brand)]"
            />
            <input
              type="text"
              value={taglineZh}
              onChange={(e) => setTaglineZh(e.target.value)}
              placeholder={pick('一句话说明（可选）', 'One-line description (optional)')}
              className="w-full h-8.5 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--ink)] outline-none focus:border-[var(--brand)]"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className="h-8 px-3 rounded-lg border border-[var(--border)] text-xs text-[var(--muted)] hover:text-[var(--ink)]">
                {pick('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || !nameZh.trim()}
                className="h-8 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {busy && <Loader2 size={12} className="animate-spin" />}
                <span>{pick('立刻创建并反扫库存', 'Create & Sweep')}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
