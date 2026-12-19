import { useI18n } from '../lib/i18n';
import type { V3ParticipationProfileDto } from '../types/api';

interface InspectorParticipationStripProps {
  profile: V3ParticipationProfileDto;
}

export function InspectorParticipationStrip({ profile }: InspectorParticipationStripProps) {
  const { pick } = useI18n();
  const accessBadgeCls =
    profile.access_status === 'public_open'
      ? 'bg-[var(--green-soft)] text-[var(--green)]'
      : profile.access_status === 'gated'
        ? 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
        : profile.access_status === 'restricted'
          ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
          : 'bg-[var(--surface)] text-[var(--muted)]';

  return (
    <div
      data-testid="inspector-participation-3piece"
      className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 pt-1 text-[11px]"
    >
      <div className={`rounded-lg border border-[var(--border-soft)] px-2 py-1 ${accessBadgeCls}`}>
        <span className="opacity-75">{pick('参与：', 'Access: ')}</span>
        <span className="font-semibold">{profile.access_label_zh}</span>
      </div>
      <div className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-2 py-1 text-[var(--ink-2)]">
        <span className="text-[var(--muted)]">{pick('耗时：', 'Effort: ')}</span>
        <span className="font-semibold text-[var(--ink)]">{profile.effort_label_zh}</span>
      </div>
      <div
        className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-2 py-1 text-[var(--ink-2)] truncate"
        title={profile.hard_limits_zh}
      >
        <span className="text-[var(--muted)]">{pick('限制：', 'Limits: ')}</span>
        <span className="font-semibold text-[var(--ink)]">{profile.hard_limits_zh}</span>
      </div>
    </div>
  );
}
