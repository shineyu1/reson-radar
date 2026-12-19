import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, GitCompare, History, Link2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { extractRootDomain, formatRelativeTime, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { LangCode, ProjectDetail } from '../types/api';

interface InspectorMemorySectionProps {
  detail: ProjectDetail;
  onFocusHandle?: (handle: string) => void;
}

const TRANSITION_LABELS: Record<string, [string, string]> = {
  pool_promotion: ['升入精选', 'Promoted'],
  pool_demotion: ['移出精选', 'Demoted'],
  verdict_change: ['评级变化', 'Grade Change'],
  stage_unlock: ['新阶段解锁', 'Stage Unlocked'],
  milestone_reschedule: ['时间改期', 'Rescheduled'],
  rewake_triggered: ['老树新芽', 'Rewaked'],
  zombie_sunk: ['沉寂移出', 'Sunk Inactive'],
};

const PROFILE_FIELD_LABELS: Record<string, [string, string]> = {
  bio: ['官推简介', 'Bio'],
  website: ['官网链接', 'Website'],
  display_name: ['账号名称', 'Display Name'],
  handle: ['账号 Handle', 'Handle'],
};

const FIELD_LABELS: Record<string, [string, string]> = {
  memory_update: ['档案更新', 'Archive Update'],
  analyst_deep_update: ['深度研报更新', 'Deep Archive Update'],
  dossier_refresh: ['自动刷新', 'Auto-Refresh'],
  living_dossier_refresh: ['自动刷新', 'Auto-Refresh'],
  deep_check: ['深度核验', 'Deep Check'],
  milestone: ['节点更新', 'Milestone'],
  milestones: ['节点更新', 'Milestones'],
  risk_check: ['风控体检', 'Risk Check'],
  team_members: ['团队信息', 'Team Info'],
};

function labelField(raw: string, lang: LangCode): string {
  const cleaned = raw.trim().toLowerCase();
  const hit = FIELD_LABELS[cleaned];
  if (hit) return lang === 'en' ? hit[1] : hit[0];
  return raw.replace(/\bdossier_refresh\b/gi, lang === 'en' ? 'Auto-Refresh' : '自动刷新');
}

function humanizeEvidenceLabel(ref: string, labelZh: string, labelEn: string | null | undefined, lang: LangCode): string {
  const isGeneric = /^核验来源\s*#\d+$/i.test(labelZh) || /^Evidence\s*#\d+$/i.test(labelEn || '');
  if (!isGeneric) return lang === 'en' && labelEn ? labelEn : labelZh;
  const host = extractRootDomain(ref).toLowerCase();
  if (host === 'x.com' || host === 'twitter.com') return lang === 'en' ? 'Official X' : 'X 官推';
  if (host === 'github.com') return 'GitHub';
  if (host.includes('defillama.com')) return 'DefiLlama';
  if (host.includes('rootdata.com')) return 'RootData';
  if (host === 't.me' || host === 'telegram.me') return 'Telegram';
  if (host.startsWith('docs.')) return lang === 'en' ? 'Official Docs' : '官方文档';
  if (host) return host;
  const raw = String(ref || '').toLowerCase();
  if (raw.includes('x_profile') || raw.includes('fxtwitter') || raw.includes('x_tweet')) return lang === 'en' ? 'X Profile Check' : 'X 账号核验';
  if (raw.includes('website') || raw.includes('http')) return lang === 'en' ? 'Site Check' : '官网核验';
  if (raw.includes('github')) return 'GitHub';
  if (raw.includes('memory') || raw.includes('upsert') || raw.includes('dossier')) return lang === 'en' ? 'Archive Sync' : '档案核验';
  return '';
}

export function InspectorMemorySection({ detail, onFocusHandle }: InspectorMemorySectionProps) {
  const { lang, pick, bilingual } = useI18n();
  const [openPanel, setOpenPanel] = useState<'ledger' | 'profile' | 'evidence' | null>(null);

  useEffect(() => {
    setOpenPanel(null);
  }, [detail.handle]);

  const diffs = detail.memory_diffs || [];
  const transitions = detail.transitions || [];
  const profileChanges = detail.profile_changes || [];
  const links = detail.entity_links || [];
  const evidence = detail.verification_evidence || [];

  const dedupedEvidence = useMemo(
    () =>
      Array.from(
        new Map(
          evidence
            .map((ev) => ({ ev, display: humanizeEvidenceLabel(ev.ref, ev.label_zh, ev.label_en, lang) }))
            .filter((x) => Boolean(x.display))
            .map((x) => [`${x.display}:${safeExternalUrl(x.ev.ref) || ''}`, x])
        ).values()
      ).slice(0, 6),
    [evidence, lang]
  );

  const ledgerCount = transitions.length + diffs.length;
  const updatedAt = diffs[0]?.updated_at || transitions[0]?.created_at || detail.latest_activity_at || null;
  const togglePanel = (key: 'ledger' | 'profile' | 'evidence') => setOpenPanel((cur) => (cur === key ? null : key));

  return (
    <div className="space-y-2.5">
      {/* Real Cross-Project Entity Links (rendered ONLY when links exist) */}
      {links.length > 0 && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5">
          <div className="text-xs font-bold text-[var(--ink)] flex items-center gap-1.5">
            <Link2 size={13} className="text-[var(--brand)]" />
            <span>{pick('跨项目关联图谱', 'Cross-Project Entity Links')}</span>
          </div>
          <div className="space-y-1">
            {links.map((lk) => (
              <div
                key={lk.id}
                className={`rounded-lg border px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 ${
                  lk.risk_flag
                    ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
                    : 'border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--ink-2)]'
                }`}
              >
                <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                  <span className="font-semibold">{bilingual(lk.relation_label_zh, lk.relation_label_en)}</span>
                  <span>→</span>
                  {onFocusHandle && lk.related_handle ? (
                    <button
                      type="button"
                      onClick={() => onFocusHandle(lk.related_handle)}
                      className="font-bold text-[var(--brand)] hover:underline mono-num"
                    >
                      @{lk.related_handle}
                    </button>
                  ) : (
                    <span className="font-semibold mono-num">{lk.related_name || `@${lk.related_handle}`}</span>
                  )}
                </div>
                {lk.confidence != null && (
                  <span data-testid="entity-link-confidence" className="text-2xs mono-num opacity-75 shrink-0">
                    {Math.min(100, Math.max(0, Math.round(lk.confidence > 1 ? lk.confidence : lk.confidence * 100)))}%
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Low-Profile Audit Footer Bar (ZERO developer jargon like v2 / dossier_refresh) */}
      <section
        data-testid="inspector-zone-memory"
        className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 text-2xs text-[var(--muted)]"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="mono-num">
            {updatedAt
              ? pick(`档案更新于 ${formatRelativeTime(updatedAt, lang)}`, `Archive updated ${formatRelativeTime(updatedAt, lang)}`)
              : pick('档案持续监测中', 'Archive continuously monitored')}
          </span>

          <div className="flex items-center gap-2.5 flex-wrap">
            {ledgerCount > 0 && (
              <button
                type="button"
                data-testid="inspector-radar-ledger-toggle"
                onClick={() => togglePanel('ledger')}
                className={`inline-flex items-center gap-1 font-semibold transition-colors ${
                  openPanel === 'ledger' ? 'text-[var(--brand)]' : 'text-[var(--ink-2)] hover:text-[var(--brand)]'
                }`}
              >
                <History size={11} />
                <span>{pick(`变更记录 (${ledgerCount})`, `History (${ledgerCount})`)}</span>
                {openPanel === 'ledger' ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            )}

            {profileChanges.length > 0 && (
              <button
                type="button"
                data-testid="inspector-profile-changes-toggle"
                onClick={() => togglePanel('profile')}
                className={`inline-flex items-center gap-1 font-semibold transition-colors ${
                  openPanel === 'profile' ? 'text-[var(--brand)]' : 'text-[var(--ink-2)] hover:text-[var(--brand)]'
                }`}
              >
                <GitCompare size={11} />
                <span>{pick(`资料变动 (${profileChanges.length})`, `Profile Diff (${profileChanges.length})`)}</span>
                {detail.has_strong_profile_change && <span className="h-1.5 w-1.5 rounded-full bg-[var(--rose)]" />}
                {openPanel === 'profile' ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            )}

            {dedupedEvidence.length > 0 && (
              <button
                type="button"
                data-testid="inspector-evidence-toggle"
                onClick={() => togglePanel('evidence')}
                className={`inline-flex items-center gap-1 font-semibold transition-colors ${
                  openPanel === 'evidence' ? 'text-[var(--brand)]' : 'text-[var(--ink-2)] hover:text-[var(--brand)]'
                }`}
              >
                <ShieldCheck size={11} />
                <span>{pick(`核验溯源 (${dedupedEvidence.length})`, `Sources (${dedupedEvidence.length})`)}</span>
                {openPanel === 'evidence' ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            )}
          </div>
        </div>

        {openPanel === 'ledger' && ledgerCount > 0 && (
          <div className="mt-2 pt-2 border-t border-[var(--border-soft)] space-y-1.5 max-h-52 overflow-y-auto">
            {transitions.map((tr) => {
              const meta = TRANSITION_LABELS[tr.transition_type];
              return (
                <div key={`tr-${tr.id}`} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[var(--muted)]">
                    <span className="font-bold text-[var(--ink-2)]">{meta ? pick(meta[0], meta[1]) : tr.transition_type}</span>
                    <span className="mono-num">{formatRelativeTime(tr.created_at, lang)}</span>
                  </div>
                  <div className="text-[var(--ink-2)]">{bilingual(tr.reason_zh, tr.reason_en) || `${tr.from_value} → ${tr.to_value}`}</div>
                </div>
              );
            })}
            {diffs.slice(0, 6).map((d) => (
              <div key={`diff-${d.version}-${d.updated_at}`} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-[var(--muted)]">
                  <span className="font-bold text-[var(--ink-2)]">
                    {d.changed_fields?.length
                      ? Array.from(new Set(d.changed_fields.slice(0, 3).map((f) => labelField(f, lang)))).join(' · ')
                      : pick('档案更新', 'Archive Update')}
                  </span>
                  <span className="mono-num">{formatRelativeTime(d.updated_at, lang)}</span>
                </div>
                <div className="text-[var(--ink-2)]">{labelField(bilingual(d.summary_zh, d.summary_en), lang)}</div>
              </div>
            ))}
          </div>
        )}

        {openPanel === 'profile' && profileChanges.length > 0 && (
          <div className="mt-2 pt-2 border-t border-[var(--border-soft)] space-y-1.5 max-h-52 overflow-y-auto">
            {profileChanges.map((ch) => {
              const fm = PROFILE_FIELD_LABELS[ch.field_name.toLowerCase()];
              return (
                <div key={ch.id} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[var(--muted)]">
                    <span className="font-bold text-[var(--ink-2)]">{fm ? pick(fm[0], fm[1]) : ch.field_name}</span>
                    <span className="mono-num">{formatRelativeTime(ch.detected_at, lang)}</span>
                  </div>
                  <div className="text-[var(--muted)] line-through truncate">{ch.old_value || '—'}</div>
                  <div className="text-[var(--ink)] font-medium break-words">→ {ch.new_value || '—'}</div>
                </div>
              );
            })}
          </div>
        )}

        {openPanel === 'evidence' && dedupedEvidence.length > 0 && (
          <div className="mt-2 pt-2 border-t border-[var(--border-soft)] flex flex-wrap gap-1.5">
            {dedupedEvidence.map(({ ev, display }, i) => {
              const href = safeExternalUrl(ev.ref);
              const Icon = ev.status === 'warning' ? ShieldAlert : ShieldCheck;
              const cls =
                ev.status === 'warning'
                  ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                  : 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]';
              return href ? (
                <a key={i} href={href} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${cls}`}>
                  <Icon size={10} />
                  <span>{display}</span>
                  <ExternalLink size={9} />
                </a>
              ) : (
                <span key={i} className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${cls}`}>
                  <Icon size={10} />
                  <span>{display}</span>
                </span>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
