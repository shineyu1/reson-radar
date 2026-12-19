import { useState } from 'react';
import { Check, ExternalLink, Flame, Minus, Plus, Sparkles, TrendingDown, UserCheck } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import {
  addSpotlightSeed,
  type SpotlightCorePersonDto,
  type SpotlightProjectItemDto,
} from '../../lib/ecosystem-spotlights-api';
import { Avatar } from '../Avatar';

export function SpotlightHeatPill({ status }: { status: SpotlightProjectItemDto['heat_status'] }) {
  const { pick } = useI18n();
  if (status === 'heating') {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--green-soft)] text-[var(--green)] px-1.5 py-0 text-[10px] font-semibold">
        <Flame size={9.5} />
        <span>{pick('升温', 'Hot')}</span>
      </span>
    );
  }
  if (status === 'cooling') {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--surface-sub)] text-[var(--muted)] px-1.5 py-0 text-[10px] font-medium">
        <TrendingDown size={9.5} />
        <span>{pick('降温', 'Cool')}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--surface-sub)] text-[var(--ink-2)] px-1.5 py-0 text-[10px] font-medium">
      <Minus size={9} />
      <span>{pick('平稳', 'Flat')}</span>
    </span>
  );
}

export function SpotlightPeopleTab({
  slug,
  people,
  isOwner,
  onOpenProject,
  onOpenUpgrade,
  onSeedAdded,
  onToast,
}: {
  slug: string;
  people: SpotlightCorePersonDto[];
  isOwner: boolean;
  onOpenProject: (handle: string) => void;
  onOpenUpgrade: () => void;
  onSeedAdded?: () => Promise<void> | void;
  onToast?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const { pick } = useI18n();
  const [seedInput, setSeedInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleAddSeed = async (rawHandle: string) => {
    const clean = rawHandle.trim().replace(/^@+/, '');
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      const res = await addSpotlightSeed(slug, clean);
      setSeedInput('');
      onToast?.(pick(`已将 @${res.handle} 加入本生态核心监听种子`, `Added @${res.handle} as ecosystem seed`), 'success');
      await onSeedAdded?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : pick('添加种子失败', 'Failed to add seed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div data-testid="spotlight-tab-people" className="p-4 space-y-3">
      {isOwner && (
        <form
          onSubmit={(e) => { e.preventDefault(); void handleAddSeed(seedInput); }}
          className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)]/70 p-2"
        >
          <Sparkles size={14} className="text-[var(--brand)] shrink-0 ml-1" />
          <input
            type="text"
            data-testid="spotlight-add-seed-input"
            value={seedInput}
            onChange={(e) => setSeedInput(e.target.value)}
            placeholder={pick('补加本生态核心监听种子（输入 @推特账号 或链接）…', 'Add core seed @handle or X URL…')}
            className="flex-1 min-w-0 bg-transparent text-xs text-[var(--ink)] placeholder:text-[var(--muted)] outline-none"
          />
          <button
            type="submit"
            data-testid="spotlight-add-seed-btn"
            disabled={!seedInput.trim() || submitting}
            className="h-7 px-3 rounded-md bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50"
          >
            <Plus size={12} />
            <span>{submitting ? pick('添加中…', 'Adding…') : pick('补加种子', 'Add Seed')}</span>
          </button>
        </form>
      )}

      {people.length === 0 ? (
        <div className="p-8 text-center text-xs text-[var(--muted)] space-y-1">
          <UserCheck size={18} className="mx-auto opacity-50" />
          <div>{pick('暂未匹配到核心人物 / OG，系统会随项目关系网持续积累。', 'No core OGs indexed yet.')}</div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {people.map((person, idx) => (
            <div
              key={person.handle || `${person.display_name}-${idx}`}
              className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/40 p-3 space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar src={person.avatar_url} handle={person.handle} name={person.display_name} size={34} rounded="full" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[13px] font-semibold text-[var(--ink)] truncate">{person.display_name}</span>
                      <span className="rounded bg-[var(--brand-soft)] text-[var(--brand)] px-1.5 py-0 text-[10px] font-semibold">
                        {person.role_label_zh}
                      </span>
                      {person.is_seed && (
                        <span className="rounded bg-[var(--green-soft)] text-[var(--green)] px-1.5 py-0 text-[10px] font-semibold inline-flex items-center gap-0.5">
                          <Check size={9.5} />{pick('核心种子', 'Seed')}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--muted)] truncate mt-0.5">
                      {person.handle && person.twitter_url ? (
                        <a
                          href={person.twitter_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-[var(--brand)] mono-num inline-flex items-center gap-0.5"
                        >
                          <span>@{person.handle}</span>
                          <ExternalLink size={9.5} />
                        </a>
                      ) : (
                        <span>{person.org_or_title}</span>
                      )}
                      {person.backed_count > 0 && (
                        <span className="ml-1.5 mono-num text-[var(--ink-2)]">
                          · {pick(`命中 ${person.backed_count} 个本生态项目`, `Backed ${person.backed_count} here`)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {isOwner && person.handle && !person.is_seed && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleAddSeed(person.handle!)}
                    className="h-6 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[10.5px] font-medium text-[var(--ink-2)] inline-flex items-center gap-0.5 shrink-0"
                  >
                    <Plus size={10} />
                    <span>{pick('设为种子', 'Seed')}</span>
                  </button>
                )}
              </div>

              {person.recent_targets.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                  <span className="text-[10.5px] text-[var(--muted)]">{pick('最近关注：', 'Backed:')}</span>
                  {person.recent_targets.map((t, ti) => (
                    <button
                      key={`${t.handle || t.display_name}-${ti}`}
                      type="button"
                      onClick={() => {
                        if (t.locked) { onOpenUpgrade(); return; }
                        if (t.handle) onOpenProject(t.handle);
                      }}
                      className="rounded-md border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] px-1.5 py-0.5 text-[11px] text-[var(--ink-2)] ar-ease"
                    >
                      {t.display_name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
