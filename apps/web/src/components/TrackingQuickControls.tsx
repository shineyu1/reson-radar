import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import { patchUserProjectState } from '../lib/api';
import { containsPotentialSecret } from '../lib/copy-guard';
import { useI18n } from '../lib/i18n';
import type { UserProjectState } from '../types/api';

interface TrackingQuickControlsProps {
  handle: string;
  userState: UserProjectState | null | undefined;
  compact?: boolean;
  collapsibleNote?: boolean;
  onStateUpdated: (handle: string, next: UserProjectState) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function TrackingQuickControls({
  handle,
  userState,
  compact = false,
  collapsibleNote = false,
  onStateUpdated,
  onToast,
}: TrackingQuickControlsProps) {
  const { pick, t } = useI18n();
  const [noteDraft, setNoteDraft] = useState(userState?.user_note || '');
  const [noteOpen, setNoteOpen] = useState(Boolean(userState?.user_note));
  const [secretBlocked, setSecretBlocked] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setNoteDraft(userState?.user_note || '');
    setNoteOpen(Boolean(userState?.user_note));
    setSecretBlocked(false);
  }, [handle, userState?.user_note]);

  const persistNote = async (trimmed: string) => {
    if (!handle || saving) return;
    setSaving(true);
    try {
      const next = await patchUserProjectState(handle, {
        is_tracked: true,
        user_note: trimmed,
        expected_version: userState?.version,
      });
      onStateUpdated(handle, next);
      onToast(pick('备注已保存', 'Note saved'), 'success');
    } catch (err) {
      const message = err instanceof Error ? err.message : pick('保存失败', 'Save failed');
      onToast(message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveNote = () => {
    const trimmed = noteDraft.trim().slice(0, 160);
    if (containsPotentialSecret(trimmed)) {
      setSecretBlocked(true);
      onToast(t('status.secretBlocked'), 'error');
      return;
    }
    setSecretBlocked(false);
    if (trimmed === (userState?.user_note || '').trim()) return;
    void persistNote(trimmed);
  };

  return (
    <div data-testid={`tracking-controls-${handle}`} className="space-y-1.5">
      {collapsibleNote && !noteOpen && !noteDraft.trim() ? (
        <button
          type="button"
          data-testid={`tracking-add-note-${handle}`}
          onClick={() => setNoteOpen(true)}
          className="text-2xs font-medium text-[var(--muted)] hover:text-[var(--brand)] ar-ease"
        >
          {pick('+ 添加个人备忘', '+ Add personal note')}
        </button>
      ) : (
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={noteDraft}
            maxLength={160}
            placeholder={t('status.notePlaceholder')}
            data-testid={`tracking-note-input-${handle}`}
            onChange={(e) => {
              const val = e.target.value;
              setNoteDraft(val);
              setSecretBlocked(containsPotentialSecret(val));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveNote();
            }}
            onBlur={handleSaveNote}
            className={`flex-1 min-w-0 h-7 rounded border px-2 text-xs bg-[var(--bg)] text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:outline-none ${
              secretBlocked
                ? 'border-[var(--rose)]'
                : 'border-[var(--border)] focus:border-[var(--brand)]'
            }`}
          />
          <button
            type="button"
            disabled={saving || secretBlocked}
            onClick={handleSaveNote}
            aria-label={pick('保存备注', 'Save note')}
            className="h-7 px-2 rounded border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--ink-2)] disabled:opacity-50 inline-flex items-center gap-1 ar-ease"
          >
            {saving ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
          </button>
        </div>
      )}

      {secretBlocked ? (
        <div
          data-testid="secret-blocked-warning"
          className="flex items-center gap-1.5 text-2xs font-semibold text-[var(--rose)]"
        >
          <AlertTriangle size={11} className="shrink-0" />
          <span>{t('status.secretBlocked')}</span>
        </div>
      ) : (
        !compact && <div className="text-2xs text-[var(--muted-2)]">{t('status.noteWarning')}</div>
      )}
    </div>
  );
}
