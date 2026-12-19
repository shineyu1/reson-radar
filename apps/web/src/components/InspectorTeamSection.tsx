import { BadgeCheck, ExternalLink, History, Users } from 'lucide-react';
import { formatFollowers, formatGradeLabel, gradeBadgeClass } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { TeamMemberItem } from '../types/api';

interface InspectorTeamSectionProps {
  members: TeamMemberItem[];
  onFocusHandle?: (handle: string) => void;
}

function roleToneClass(role: string): string {
  switch (role.toLowerCase()) {
    case 'founder':
    case 'co_founder':
      return 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]';
    case 'core_dev':
      return 'border-[var(--violet-border)] bg-[var(--violet-soft)] text-[var(--violet)]';
    case 'operator':
      return 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';
    case 'creator_studio':
      return 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]';
    default:
      return 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-2)]';
  }
}

export function InspectorTeamSection({
  members,
  onFocusHandle,
}: InspectorTeamSectionProps) {
  const { lang, pick, bilingual } = useI18n();
  if (members.length === 0) return null;

  return (
    <section
      data-testid="inspector-zone-team"
      className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/45 p-3.5 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="ar-heading text-xs font-semibold text-[var(--ink)] flex items-center gap-1.5 m-0">
          <Users size={13} className="text-[var(--brand)]" />
          <span>{pick('核心团队与关联履历', 'Team & Founder Trace')}</span>
        </h4>
        <span className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0 text-2xs font-semibold mono-num text-[var(--muted)]">
          {members.length}
        </span>
      </div>

      <div className="divide-y divide-[var(--border-soft)] rounded-md border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {members.map((m) => {
          const cleanHandle = m.person_handle.replace(/^@+/, '');
          const xUrl = `https://x.com/${encodeURIComponent(cleanHandle)}`;
          const otherProjects = m.other_projects || [];

          return (
            <div
              key={`${cleanHandle}-${m.role}`}
              data-testid={`team-member-${cleanHandle}`}
              className="p-2.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                  <span className={`rounded border px-1.5 py-0 text-2xs font-medium whitespace-nowrap ${roleToneClass(m.role)}`}>
                    {bilingual(m.role_label_zh, m.role_label_en)}
                  </span>
                  <span className="text-xs font-semibold text-[var(--ink)] truncate max-w-[160px]">{m.display_name}</span>
                  <a href={xUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-[var(--brand)] hover:underline mono-num inline-flex items-center gap-0.5">
                    <span>@{cleanHandle}</span>
                    <ExternalLink size={10} />
                  </a>
                  {m.bidirectional_verified && (
                    <span
                      data-testid={`team-verified-${cleanHandle}`}
                      className="inline-flex items-center gap-0.5 rounded border border-[var(--green-border)] bg-[var(--green-soft)] px-1.5 py-0 text-2xs font-medium text-[var(--green)]"
                      title={pick('官推与成员简介双向交叉核验', 'Bidirectionally verified via project & member X bios')}
                    >
                      <BadgeCheck size={10} />
                      <span>{pick('双向核验', 'Verified')}</span>
                    </span>
                  )}
                </div>
                {m.followers != null && m.followers > 0 && (
                  <span className="text-2xs mono-num text-[var(--muted)] shrink-0">
                    {formatFollowers(m.followers)} {pick('粉', 'fol.')}
                  </span>
                )}
              </div>

              {m.bio && <p className="text-xs text-[var(--ink-2)] m-0 truncate" title={m.bio}>{m.bio}</p>}

              {otherProjects.length > 0 && (
                <div data-testid={`team-serial-projects-${cleanHandle}`} className="pt-1 border-t border-[var(--border-soft)] flex items-center gap-1.5 flex-wrap">
                  <span className="inline-flex items-center gap-1 text-2xs font-medium text-[var(--muted)] shrink-0">
                    <History size={10} />
                    <span>{pick('连续创业 / 关联项目：', 'Serial / Related:')}</span>
                  </span>
                  {otherProjects.map((proj) => (
                    <button
                      key={proj.handle}
                      type="button"
                      onClick={() => onFocusHandle?.(proj.handle)}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--brand-soft)] hover:border-[var(--brand-border)] px-1.5 py-0.5 text-2xs font-medium text-[var(--ink)] hover:text-[var(--brand)] ar-ease"
                    >
                      <span>{proj.display_name || `@${proj.handle}`}</span>
                      {proj.grade && (
                        <span className={`rounded border px-1 py-0 text-2xs font-semibold mono-num ${gradeBadgeClass(proj.grade)}`}>
                          {formatGradeLabel(proj.grade, lang)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
