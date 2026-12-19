import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { updateAllDeliveryPreferences } from '../lib/api';
import {
  buildDeliveryPrefsPatch,
  initialDeliveryPrefsDraft,
  type DeliveryPrefsDraft,
  type DeliveryPrefsSource,
} from '../lib/delivery-prefs';
import { useI18n } from '../lib/i18n';
import type { AlertPrefs } from '../types/api';

interface DeliveryPreferencesFormProps {
  /** Bound channel, or the saved user-level defaults when nothing is bound yet. */
  channel: DeliveryPrefsSource;
  /** Stable key for test hooks: a channel id, or `unbound-user-defaults`. */
  formId: string;
  /** True when the user has no Feishu/TG channel: rules are saved as user-level defaults. */
  unbound?: boolean;
  onSaved: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function DeliveryPreferencesForm({ channel, formId, unbound = false, onSaved, onToast }: DeliveryPreferencesFormProps) {
  const { pick } = useI18n();
  const [draft, setDraft] = useState<DeliveryPrefsDraft>(() => initialDeliveryPrefsDraft(channel));
  const [saving, setSaving] = useState(false);

  const patchDraft = (patch: Partial<DeliveryPrefsDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

  const handleSave = async () => {
    setSaving(true);
    try {
      // Unified settings: one save writes to every Feishu / Telegram channel of this user, or to the
      // user-level defaults when nothing is bound yet (inherited by the next channel).
      await updateAllDeliveryPreferences(buildDeliveryPrefsPatch(channel, draft));
      onToast(
        unbound
          ? pick('已保存为默认偏好，绑定渠道后自动生效', 'Saved as defaults — applied once a channel is bound')
          : pick('通知规则已保存', 'Notification rules saved'),
        'success'
      );
      onSaved();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('保存设置失败', 'Failed to save settings'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const trackedOptions: Array<{
    key: keyof Pick<AlertPrefs, 'tracked_new_stage' | 'tracked_rule_change' | 'tracked_ddl_1h' | 'scam_alert'>;
    title: string;
    en: string;
    testId?: string;
  }> = [
    { key: 'tracked_new_stage', title: '新阶段开启', en: 'New Stage Unlocked' },
    { key: 'tracked_rule_change', title: '时间改期与规则调整', en: 'Schedule & Rule Changes' },
    { key: 'tracked_ddl_1h', title: '开抢与截止倒计时', en: 'Launch & Deadline Countdown' },
    { key: 'scam_alert', title: '安全预警', en: 'Security Alerts', testId: `prefs-scam-alert-${formId}` },
  ];

  return (
    <div
      data-testid={`delivery-prefs-form-${formId}`}
      className="space-y-3.5 text-xs"
    >
      <div className="text-[11.5px] text-[var(--muted)]">
        {pick('只提醒你点过「追踪」的项目，未追踪不推送。', 'Only alerts for projects you manually track.')}
      </div>

      {unbound && (
        <div
          data-testid="prefs-unbound-hint"
          className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface-sub)]/50 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--ink-2)]"
        >
          {pick(
            '还没开启通知渠道 —— 设置会先保存，开启浏览器桌面通知或绑定飞书群后生效。',
            'No channel active yet — your settings are saved and take effect once you enable Browser Alerts or bind Feishu.'
          )}
        </div>
      )}

      {/* Tracked project alert types (titles only) */}
      <div className="space-y-1.5">
        {trackedOptions.map((opt) => (
          <label
            key={opt.key}
            className="flex items-center justify-between gap-2.5 rounded-lg bg-[var(--surface-sub)]/60 px-3 py-2 cursor-pointer hover:bg-[var(--hover)] ar-ease"
          >
            <span className="text-[var(--ink)] font-medium leading-snug">{pick(opt.title, opt.en)}</span>
            <input
              type="checkbox"
              data-testid={opt.testId}
              className="shrink-0"
              checked={draft[opt.key]}
              onChange={(e) => patchDraft({ [opt.key]: e.target.checked })}
            />
          </label>
        ))}
      </div>

      {/* Opt-in featured S/A project picks (default OFF) */}
      <label className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-soft)] px-3 py-2 cursor-pointer hover:bg-[var(--hover)] ar-ease">
        <span className="text-[var(--ink)] font-medium leading-snug">
          {pick('精选项目提醒（新入选精选的 S/A 项目，默认关闭）', 'Featured project alerts (newly featured S/A projects, off by default)')}
        </span>
        <input
          type="checkbox"
          data-testid={`prefs-featured-pick-${formId}`}
          className="shrink-0"
          checked={draft.featured_project_alert}
          onChange={(e) => patchDraft({ featured_project_alert: e.target.checked })}
        />
      </label>

      {/* Quiet hours (custom start/end) + Daily digest */}
      <div className="space-y-1.5">
        <label className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-soft)] px-3 py-2 cursor-pointer hover:bg-[var(--hover)] ar-ease">
          <span className="font-medium text-[var(--ink)] leading-snug">
            {pick('夜间免打扰', 'Quiet Hours')}
          </span>
          <input
            type="checkbox"
            data-testid={`prefs-quiet-toggle-${formId}`}
            className="shrink-0"
            checked={draft.quietEnabled}
            onChange={(e) => patchDraft({ quietEnabled: e.target.checked })}
          />
        </label>
        {draft.quietEnabled && (
          <div className="flex items-center gap-2.5 rounded-lg bg-[var(--surface-sub)]/60 px-3 py-2">
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-2)]">
              <span>{pick('开始', 'Start')}</span>
              <input
                type="time"
                data-testid={`prefs-quiet-start-${formId}`}
                value={draft.quietStart}
                onChange={(e) => patchDraft({ quietStart: e.target.value })}
                className="h-7 rounded-md border border-[var(--border)] bg-[var(--bg)]/60 px-1.5 text-xs mono-num"
              />
            </label>
            <span className="text-[var(--muted)]">–</span>
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-2)]">
              <span>{pick('结束', 'End')}</span>
              <input
                type="time"
                data-testid={`prefs-quiet-end-${formId}`}
                value={draft.quietEnd}
                onChange={(e) => patchDraft({ quietEnd: e.target.value })}
                className="h-7 rounded-md border border-[var(--border)] bg-[var(--bg)]/60 px-1.5 text-xs mono-num"
              />
            </label>
          </div>
        )}

        <label className="flex items-center justify-between gap-2.5 rounded-lg border border-[var(--border-soft)] px-3 py-2 cursor-pointer hover:bg-[var(--hover)] ar-ease">
          <span className="font-medium text-[var(--ink)] leading-snug">
            {pick('每日追踪摘要', 'Daily Tracked Digest')}
          </span>
          <input
            type="checkbox"
            data-testid={`prefs-digest-toggle-${formId}`}
            className="shrink-0"
            checked={draft.digestEnabled}
            onChange={(e) => patchDraft({ digestEnabled: e.target.checked })}
          />
        </label>
        {draft.digestEnabled && (
          <div className="flex items-center gap-2.5 rounded-lg bg-[var(--surface-sub)]/60 px-3 py-2">
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--ink-2)]">
              <span>{pick('发送时间（北京时间）', 'Send time (UTC+8)')}</span>
              <input
                type="time"
                data-testid={`prefs-digest-time-${formId}`}
                value={draft.digestTime}
                onChange={(e) => patchDraft({ digestTime: e.target.value })}
                className="h-7 rounded-md border border-[var(--border)] bg-[var(--bg)]/60 px-1.5 text-xs mono-num"
              />
            </label>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          disabled={saving}
          data-testid={`prefs-save-${formId}`}
          onClick={() => void handleSave()}
          className="h-8 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 ar-ease disabled:opacity-50"
        >
          {saving && <Loader2 size={11} className="animate-spin" />}
          <span>{pick('保存通知设置', 'Save Rules')}</span>
        </button>
      </div>
    </div>
  );
}
