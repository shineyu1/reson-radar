import { ArrowUpRight, Users } from 'lucide-react';
import { formatFollowers, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AffiliatedFounderItem } from '../types/api';

interface InspectorAffiliatedFoundersStripProps {
  founders?: AffiliatedFounderItem[] | null;
}

export function InspectorAffiliatedFoundersStrip({
  founders,
}: InspectorAffiliatedFoundersStripProps) {
  const { pick } = useI18n();
  const list = (founders || []).filter((f) => Boolean(f.handle));
  if (list.length === 0) return null;

  return (
    <section
      data-testid="inspector-affiliated-founders"
      className="shrink-0 px-4 sm:px-6 py-2.5 border-b border-[var(--border-soft)] bg-[var(--surface)]"
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink-2)]">
          <Users size={12.5} strokeWidth={1.75} className="text-[var(--brand)] shrink-0" />
          <span>{pick('关联创始人 / 团队', 'Affiliated Founders & Team')}</span>
        </div>
        <span className="text-[11px] font-medium mono-num text-[var(--muted)]">
          {list.length}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {list.map((founder) => {
          const cleanHandle = founder.handle.replace(/^@+/, '').trim();
          const href = safeExternalUrl(founder.x_url) || `https://x.com/${encodeURIComponent(cleanHandle)}`;
          const followersText = founder.followers_count > 0 ? formatFollowers(founder.followers_count) : null;
          return (
            <a
              key={cleanHandle}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`affiliated-founder-${cleanHandle}`}
              title={`${founder.role_zh} · ${founder.display_name} (@${cleanHandle})`}
              className="group inline-flex items-center gap-1.5 max-w-full rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/75 hover:border-[var(--brand-border)] hover:bg-[var(--brand-soft)]/50 px-2.5 py-1.5 text-xs ar-ease"
            >
              <span className="shrink-0 rounded-md bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--brand)] whitespace-nowrap">
                {founder.role_zh || pick('创始人', 'Founder')}
              </span>
              <span className="font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate max-w-[120px] sm:max-w-[150px]">
                {founder.display_name || cleanHandle}
              </span>
              <span className="text-[11.5px] text-[var(--muted)] mono-num truncate max-w-[110px]">
                @{cleanHandle}
              </span>
              {followersText && (
                <span
                  data-testid={`affiliated-founder-followers-${cleanHandle}`}
                  className="shrink-0 text-[11px] text-[var(--muted)] mono-num whitespace-nowrap"
                >
                  · {followersText}
                </span>
              )}
              <ArrowUpRight size={11.5} strokeWidth={1.7} className="shrink-0 text-[var(--muted)] group-hover:text-[var(--brand)] ar-ease" />
            </a>
          );
        })}
      </div>
    </section>
  );
}
