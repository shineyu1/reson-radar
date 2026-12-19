import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Share2, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { renderPosterCanvas, type PosterPreset } from '../lib/poster-renderer';
import type { ProjectDetail, ProjectSummary } from '../types/api';

interface SharePosterModalProps {
  open: boolean;
  item: ProjectDetail | ProjectSummary | null;
  onClose: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function SharePosterModal({ open, item, onClose, onToast }: SharePosterModalProps) {
  const { lang, pick } = useI18n();
  const [preset, setPreset] = useState<PosterPreset>('vertical');
  const [copied, setCopied] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !item || !canvasRef.current) return;
    try {
      renderPosterCanvas(canvasRef.current, item, preset, lang);
    } catch {
      // keep modal open even if canvas rendering hits a browser edge case
    }
  }, [open, item, preset, lang]);

  if (!open || !item) return null;

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `reson-${item.handle || item.id}-${preset}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    onToast(pick('分享图已下载', 'Share image downloaded'), 'success');
  };

  const handleCopyPng = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob && navigator.clipboard && 'ClipboardItem' in window) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setCopied(true);
        onToast(pick('分享图已复制到剪贴板', 'Share image copied to clipboard'), 'success');
        setTimeout(() => setCopied(false), 1800);
        return;
      }
      handleDownload();
    } catch {
      handleDownload();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/30 dark:bg-black/55 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="share-poster-modal"
        className="w-full max-w-[680px] rounded-[24px] border border-[var(--border)] bg-[var(--surface-elev)] overflow-hidden shadow-[var(--shadow-lg)]"
      >
        <div className="px-6 py-4 border-b border-[var(--border-soft)] flex items-center justify-between">
          <h3 className="text-title font-bold text-[var(--ink)] m-0 flex items-center gap-2">
            <Share2 size={16} className="text-[var(--ink-2)]" />
            <span>{pick('生成项目分享图', 'Generate Share Image')}</span>
          </h3>
          <button
            type="button"
            aria-label={pick('关闭', 'Close')}
            onClick={onClose}
            className="h-8 w-8 rounded-full inline-flex items-center justify-center text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] ar-ease"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex rounded-full bg-[var(--surface-sub)] p-1">
              <button
                type="button"
                data-testid="poster-preset-vertical"
                onClick={() => setPreset('vertical')}
                className={`h-7 px-3.5 rounded-full text-xs font-semibold ar-ease ${
                  preset === 'vertical'
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {pick('竖版 1080×1440（适合群聊）', 'Vertical 1080×1440')}
              </button>
              <button
                type="button"
                data-testid="poster-preset-horizontal"
                onClick={() => setPreset('horizontal')}
                className={`h-7 px-3.5 rounded-full text-xs font-semibold ar-ease ${
                  preset === 'horizontal'
                    ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                {pick('横版 1200×675（适合 X / 推特）', 'Horizontal 1200×675')}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="poster-copy-btn"
                onClick={handleCopyPng}
                className="h-9 px-4 rounded-full border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease"
              >
                {copied ? <Check size={13} className="text-[var(--green)]" /> : <Copy size={13} />}
                <span>{copied ? pick('已复制', 'Copied') : pick('复制图片', 'Copy Image')}</span>
              </button>
              <button
                type="button"
                data-testid="poster-download-btn"
                onClick={handleDownload}
                className="h-9 px-4 rounded-full bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 ar-ease"
              >
                <Download size={13} />
                <span>{pick('下载图片', 'Download Image')}</span>
              </button>
            </div>
          </div>

          <div className="rounded-2xl bg-[var(--surface-sub)] p-4 flex items-center justify-center max-h-[58vh] overflow-auto">
            <canvas
              ref={canvasRef}
              data-testid="share-poster-canvas"
              className="max-w-full max-h-[52vh] h-auto rounded-xl shadow-[var(--shadow-sm)]"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
