import { AlertTriangle, ArrowUpRight, Globe, Landmark, Target, Wrench } from 'lucide-react';
import { formatFollowers, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { BackingQualitySummary, InboundEliteItem, RenameHistoryItem, SmartBackingBreakdown } from '../types/api';
import { Avatar } from './Avatar';
import { BackingQualityCard } from './BackingQualityCard';

interface InspectorSmartBackingSectionProps {
  smartBacking?: SmartBackingBreakdown | null;
  backingQuality?: BackingQualitySummary | null;
  inboundElites?: InboundEliteItem[] | null;
  renameHistory?: RenameHistoryItem[] | null;
  currentHandle?: string;
  isOwner?: boolean;
}

const ROLE_FALLBACK_ZH: Record<string, string> = {
  vc_fund: '风投机构',
  chain_official: '公链官方',
  launchpad_exchange: '平台与孵化',
  founder_builder: '项目联创',
};

export function InspectorSmartBackingSection({
  smartBacking,
  backingQuality,
  inboundElites,
  renameHistory,
  currentHandle = '',
  isOwner = false,
}: InspectorSmartBackingSectionProps) {
  const { pick, bilingual } = useI18n();

  const ownerScouts = isOwner && smartBacking?.owner_scouts?.length ? smartBacking.owner_scouts : null;
  const publicEntities = smartBacking?.public_entities || [];
  const privateCount = smartBacking?.private_hunter_count || 0;
  const elites = inboundElites || [];
  const renames = (renameHistory || []).filter((r) => r.old_handle || r.new_handle);
  const grouped = smartBacking?.grouped_counts;
  const totalCount =
    smartBacking?.total_count ||
    (ownerScouts ? ownerScouts.length : publicEntities.length + privateCount + elites.length);

  if (!backingQuality && !ownerScouts && publicEntities.length === 0 && privateCount <= 0 && elites.length === 0 && renames.length === 0) {
    return null;
  }

  const groupPills = [
    { key: 'vc', count: grouped?.vc_count ?? 0, label: pick('机构与VC', 'VCs'), Icon: Landmark },
    { key: 'builder', count: grouped?.builder_official_count ?? 0, label: pick('公链与联创', 'Builders'), Icon: Wrench },
    { key: 'hunter', count: grouped?.hunter_count ?? 0, label: pick('早期猎手', 'Scouts'), Icon: Target },
    { key: 'elite', count: grouped?.external_elite_count ?? elites.length, label: pick('圈外大神', 'Inbound Elites'), Icon: Globe },
  ].filter((g) => g.count > 0);

  return (
    <section
      data-testid="inspector-smart-backing"
      className="rounded-2xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/65 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h4 className="text-[13px] font-semibold tracking-tight text-[var(--ink)] m-0 mono-num">
          {ownerScouts
            ? pick(`关注阵容 · ${totalCount} 位聪明钱`, `Smart Backing · ${totalCount}`)
            : pick('关注阵容与机构背书', 'Smart Backing & Institutions')}
        </h4>
        {ownerScouts ? (
          <span
            data-testid="smart-backing-owner-badge"
            className="rounded-md bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand)]"
          >
            {pick('仅站长可见完整名单', 'Owner Only')}
          </span>
        ) : (
          totalCount > 0 && (
            <span className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium mono-num text-[var(--muted)]">
              {pick(`共 ${totalCount} 位关注`, `${totalCount} following`)}
            </span>
          )
        )}
      </div>

      {backingQuality && <BackingQualityCard quality={backingQuality} variant="detailed" />}

      {renames.length > 0 && (
        <div
          data-testid="rename-history-banner"
          className="rounded-xl bg-[var(--amber-soft)] px-3.5 py-2.5 text-xs text-[var(--amber-ink)] flex items-start gap-2"
        >
          <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0 mt-0.5" />
          <div className="min-w-0 leading-relaxed">
            <span className="font-medium">{pick('历史曾用名：', 'Previous Handles: ')}</span>
            {renames.map((r, idx) => (
              <span key={`${r.old_handle}-${idx}`} className="mono-num">
                {idx > 0 ? ' · ' : ''}@{r.old_handle || '?'} → @{r.new_handle || currentHandle || '?'}
              </span>
            ))}
          </div>
        </div>
      )}

      {groupPills.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {groupPills.map(({ key, count, label, Icon }) => (
            <span
              key={key}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--ink-2)] mono-num"
            >
              <Icon size={11} strokeWidth={1.6} className="text-[var(--muted)]" />
              <span>{label}</span>
              <span className="font-semibold text-[var(--ink)]">{count}</span>
            </span>
          ))}
        </div>
      )}

      {elites.length > 0 && (
        <div data-testid="inbound-elites-list" className="rounded-xl bg-[var(--brand-soft)]/55 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--brand)]">
            <Globe size={12} strokeWidth={1.6} />
            <span>{pick('圈外权威 / 硅谷与 AI 大神关注', 'Inbound Tech / AI / VC Elites')}</span>
          </div>
          <div className="divide-y divide-[var(--border-soft)]">
            {elites.map((el) => {
              const clean = el.handle.replace(/^@+/, '');
              const xHref = `https://x.com/${encodeURIComponent(clean)}`;
              const credText = [bilingual(el.badge_zh, el.badge_en), ...(el.credentials || [])]
                .filter(Boolean)
                .join(' · ');
              return (
                <div key={clean} className="py-2 first:pt-0.5 last:pb-0 flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar src={el.avatar_url} handle={clean} name={el.display_name || clean} size={26} rounded="full" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <a
                          href={xHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-xs font-semibold text-[var(--ink)] hover:text-[var(--brand)] hover:underline ar-ease"
                        >
                          <span>@{clean}</span>
                          <ArrowUpRight size={11} strokeWidth={1.6} className="opacity-65" />
                        </a>
                        {el.followers > 0 && (
                          <span className="text-[11px] mono-num text-[var(--muted)]">
                            {formatFollowers(el.followers)} {pick('粉', 'fol')}
                          </span>
                        )}
                      </div>
                      {credText && (
                        <div className="text-[11.5px] font-medium text-[var(--brand)] truncate max-w-[340px]">
                          {credText}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {ownerScouts ? (
        <div className="divide-y divide-[var(--border-soft)]">
          {ownerScouts.map((scout) => {
            const cleanHandle = scout.handle.replace(/^@+/, '');
            const xHref =
              safeExternalUrl(scout.twitter_url) ||
              (cleanHandle ? `https://x.com/${encodeURIComponent(cleanHandle)}` : null);
            const intro =
              bilingual(scout.short_intro_zh, scout.short_intro_en) ||
              (ROLE_FALLBACK_ZH[scout.entity_type] ?? '聪明钱猎手');

            return (
              <div
                key={cleanHandle || scout.display_name}
                data-testid={`owner-scout-row-${cleanHandle}`}
                className="py-2 first:pt-0.5 last:pb-0.5 flex items-center justify-between gap-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar src={scout.avatar_url} handle={cleanHandle} name={scout.display_name || cleanHandle} size={26} rounded="full" />
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span className="text-xs font-medium text-[var(--ink)] truncate max-w-[165px]">
                      {scout.display_name || `@${cleanHandle}`}
                    </span>
                    {cleanHandle && xHref && (
                      <a
                        href={xHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-xs text-[var(--muted)] hover:text-[var(--brand)] hover:underline mono-num ar-ease"
                      >
                        <span>@{cleanHandle}</span>
                        <ArrowUpRight size={11} strokeWidth={1.6} className="shrink-0 opacity-65" />
                      </a>
                    )}
                  </div>
                </div>
                <span className="shrink-0 rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)] whitespace-nowrap">
                  {intro}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2.5">
          {publicEntities.length > 0 && (
            <div className="divide-y divide-[var(--border-soft)]">
              {publicEntities.map((ent, idx) => {
                const intro =
                  bilingual(ent.short_intro_zh, ent.short_intro_en) ||
                  (ROLE_FALLBACK_ZH[ent.entity_type] ?? '生态机构');
                const xHref = safeExternalUrl(ent.twitter_url);

                return (
                  <div
                    key={`${ent.display_name}-${idx}`}
                    data-testid="public-backing-entity-row"
                    className="py-2 first:pt-0.5 last:pb-0.5 flex items-center justify-between gap-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar src={ent.avatar_url} name={ent.display_name} size={26} />
                      {xHref ? (
                        <a
                          href={xHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ink)] hover:text-[var(--brand)] truncate ar-ease"
                        >
                          <span className="truncate">{ent.display_name}</span>
                          <ArrowUpRight size={11} strokeWidth={1.6} className="shrink-0 opacity-55" />
                        </a>
                      ) : (
                        <span className="text-xs font-medium text-[var(--ink)] truncate">{ent.display_name}</span>
                      )}
                    </div>
                    <span className="shrink-0 rounded-md bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)] whitespace-nowrap">
                      {intro}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {privateCount > 0 && (
            <div
              data-testid="smart-backing-private-summary"
              className="rounded-xl bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--muted)] leading-relaxed"
            >
              {pick(
                `另有 ${privateCount} 位聪明账号关注（为保护核心信源库已隐藏具体账号）`,
                `Plus ${privateCount} curated smart accounts following (anonymized to protect core sources)`,
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
