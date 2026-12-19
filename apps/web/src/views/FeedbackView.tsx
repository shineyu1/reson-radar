import { useCallback, useEffect, useRef, useState } from 'react';
import { Bug, CheckCircle2, Database, ImagePlus, Lightbulb, Loader2, MessageSquare, MessageSquarePlus, Send, X } from 'lucide-react';
import {
  fetchFeedbackList,
  submitFeedback,
  updateFeedbackStatus,
  type FeedbackCategory,
  type FeedbackStatus,
  type UserFeedbackItem,
} from '../lib/feedback-api';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse } from '../types/api';

interface FeedbackViewProps {
  authMe: AuthMeResponse;
  onOpenAuth: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('不支持的图片格式'));
      img.onload = () => {
        const maxDim = 1280;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

const STATUS_BADGE: Record<FeedbackStatus, { label: string; cls: string }> = {
  open: { label: '已收到', cls: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]' },
  planned: { label: '已排期', cls: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]' },
  resolved: { label: '已处理', cls: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]' },
};

const CAT_META: Record<FeedbackCategory, { label: string; Icon: typeof Lightbulb }> = {
  feature: { label: '功能建议', Icon: Lightbulb },
  bug: { label: 'Bug 反馈', Icon: Bug },
  data: { label: '数据纠错', Icon: Database },
  other: { label: '其他意见', Icon: MessageSquare },
};

export default function FeedbackView({ authMe, onOpenAuth, onToast }: FeedbackViewProps) {
  const { pick } = useI18n();
  const [category, setCategory] = useState<FeedbackCategory>('feature');
  const [content, setContent] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [items, setItems] = useState<UserFeedbackItem[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadList = useCallback(async () => {
    if (!authMe.authenticated) return;
    setLoading(true);
    try {
      const res = await fetchFeedbackList();
      setItems(res.items || []);
      setIsOwner(Boolean(res.is_owner));
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [authMe.authenticated]);

  useEffect(() => { void loadList(); }, [loadList]);

  const addFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (arr.length === 0) return;
    const remain = Math.max(0, 3 - images.length);
    if (remain === 0) {
      onToast(pick('最多上传 3 张截图', 'Up to 3 screenshots allowed'), 'info');
      return;
    }
    const next: string[] = [];
    for (const file of arr.slice(0, remain)) {
      try {
        const dataUrl = await compressImageToDataUrl(file);
        next.push(dataUrl);
      } catch {
        onToast(pick('图片处理失败，请换一张重试', 'Failed to process image'), 'error');
      }
    }
    if (next.length > 0) setImages((prev) => [...prev, ...next].slice(0, 3));
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedFiles = Array.from(e.clipboardData.items)
      .filter((it) => it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void addFiles(pastedFiles);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authMe.authenticated) {
      onOpenAuth();
      return;
    }
    const clean = content.trim();
    if (clean.length < 2) {
      onToast(pick('请先输入反馈内容', 'Please enter your feedback'), 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitFeedback({ category, content: clean, images });
      setItems((prev) => [res.item, ...prev]);
      setContent('');
      setImages([]);
      onToast(pick('提交成功！已同步通知团队处理', 'Feedback submitted!'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('提交失败，请重试', 'Submit failed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (id: string, status: FeedbackStatus) => {
    try {
      await updateFeedbackStatus(id, status);
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, status } : it)));
      onToast(pick('状态已更新', 'Status updated'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('更新失败', 'Update failed'), 'error');
    }
  };

  return (
    <div data-testid="feedback-view" className="flex-1 overflow-y-auto bg-[var(--bg)]/40 p-3.5 sm:p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="pb-4 border-b border-[var(--border-soft)] space-y-1">
          <div className="flex items-center gap-2">
            <MessageSquarePlus size={18} className="text-[var(--brand)]" />
            <h1 className="ar-heading text-xl font-bold text-[var(--ink)] m-0">
              {pick('反馈建议', 'Feedback & Bug Report')}
            </h1>
          </div>
          <p className="text-[13px] text-[var(--muted)] m-0">
            {pick(
              '遇到 Bug、数据问题，或有好用的功能想法，直接文字 + 截图发给我们，团队会第一时间响应。',
              'Report bugs, data issues, or feature ideas with text and screenshots.'
            )}
          </p>
        </div>

        {/* Submission Form */}
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center gap-2 flex-wrap">
            {(Object.keys(CAT_META) as FeedbackCategory[]).map((cat) => {
              const { label, Icon } = CAT_META[cat];
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ar-ease ${
                    active
                      ? 'bg-[var(--brand-soft)] border-[var(--brand-border)] text-[var(--brand)]'
                      : 'bg-[var(--surface-sub)] border-[var(--border)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                  }`}
                >
                  <Icon size={13} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          <textarea
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onPaste={handlePaste}
            placeholder={pick(
              '详细描述你遇到的问题或想要的功能…（支持直接 Ctrl+V 粘贴截图）',
              'Describe the issue or feature request… (Ctrl+V to paste screenshots)'
            )}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 p-3 text-[13.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--brand)] resize-y"
          />

          {/* Image Upload & Thumbnails */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) void addFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={images.length >= 3}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-8 px-3 rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 disabled:opacity-50 ar-ease"
                >
                  <ImagePlus size={13.5} />
                  <span>{pick(`添加截图 (${images.length}/3)`, `Add Screenshot (${images.length}/3)`)}</span>
                </button>
                <span className="text-[11.5px] text-[var(--muted)] hidden sm:inline">
                  {pick('支持点击上传或输入框内 Ctrl+V 直接粘贴', 'Click to upload or Ctrl+V paste')}
                </span>
              </div>

              <button
                type="submit"
                disabled={submitting || content.trim().length < 2}
                className="h-9 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 ar-ease"
              >
                {submitting ? <Loader2 size={13.5} className="animate-spin" /> : <Send size={13} />}
                <span>{submitting ? pick('提交中…', 'Sending…') : pick('提交反馈', 'Submit')}</span>
              </button>
            </div>

            {images.length > 0 && (
              <div className="flex items-center gap-2.5 flex-wrap pt-1">
                {images.map((src, idx) => (
                  <div key={idx} className="relative group h-20 w-28 rounded-lg overflow-hidden border border-[var(--border)] bg-[var(--surface-sub)]">
                    <img
                      src={src}
                      alt={`screenshot-${idx + 1}`}
                      onClick={() => setLightboxSrc(src)}
                      className="h-full w-full object-cover cursor-zoom-in"
                    />
                    <button
                      type="button"
                      onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                      className="absolute top-1 right-1 h-5 w-5 rounded-full bg-black/70 text-white inline-flex items-center justify-center hover:bg-black"
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </form>

        {/* Submitted History */}
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border-soft)] flex items-center justify-between">
            <span className="text-[13.5px] font-semibold text-[var(--ink)] inline-flex items-center gap-1.5">
              <CheckCircle2 size={14} className="text-[var(--brand)]" />
              <span>{isOwner ? pick('全部用户反馈（站长视图）', 'All User Feedback') : pick('我的反馈记录', 'My Submissions')}</span>
            </span>
            <span className="text-xs mono-num text-[var(--muted)]">{items.length}</span>
          </div>

          {loading && items.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--muted)]">{pick('加载中…', 'Loading…')}</div>
          ) : items.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--muted)]">
              {pick('暂无反馈记录，欢迎随时提交你的想法或截图。', 'No submissions yet.')}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-soft)]">
              {items.map((item) => {
                const st = STATUS_BADGE[item.status] || STATUS_BADGE.open;
                const cat = CAT_META[item.category] || CAT_META.other;
                return (
                  <div key={item.id} className="p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-[var(--ink)]">{cat.label}</span>
                        {item.x_username && <span className="mono-num text-[var(--muted)]">@{item.x_username}</span>}
                        <span className="mono-num text-[var(--muted)]">· {item.created_at.slice(0, 16).replace('T', ' ')}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {isOwner ? (
                          (['open', 'planned', 'resolved'] as FeedbackStatus[]).map((s) => (
                            <button
                              key={s}
                              type="button"
                              onClick={() => void handleStatusChange(item.id, s)}
                              className={`px-2 py-0.5 rounded-md border text-[11px] font-medium ar-ease ${
                                item.status === s ? STATUS_BADGE[s].cls : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)]'
                              }`}
                            >
                              {STATUS_BADGE[s].label}
                            </button>
                          ))
                        ) : (
                          <span className={`px-2 py-0.5 rounded-md border text-[11px] font-medium ${st.cls}`}>{st.label}</span>
                        )}
                      </div>
                    </div>
                    <p className="text-[13px] text-[var(--ink-2)] whitespace-pre-wrap leading-relaxed m-0">{item.content}</p>
                    {item.images.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap">
                        {item.images.map((src, i) => (
                          <img
                            key={i}
                            src={src}
                            alt={`feedback-img-${i + 1}`}
                            onClick={() => setLightboxSrc(src)}
                            className="h-16 w-24 object-cover rounded-lg border border-[var(--border)] cursor-zoom-in hover:opacity-90"
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {lightboxSrc && (
        <div
          className="fixed inset-0 z-[95] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setLightboxSrc(null)}
        >
          <img src={lightboxSrc} alt="preview" className="max-h-[90vh] max-w-[92vw] rounded-xl shadow-2xl" />
        </div>
      )}
    </div>
  );
}
