import { Radar, Users } from 'lucide-react';
import { formatFollowers } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { ProjectDetail, ProjectSummary } from '../types/api';

interface InspectorEarlyBirdStripProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
  onJumpToBacking?: () => void;
}

/**
 * Compact Moni-inspired Early-Bird Capture Proof + Smart-Money Role Breakdown strip.
 * Zero private handle leakage for non-owners — displays pure role distribution counts.
 */
export function InspectorEarlyBirdStrip({ item, detail, onJumpToBacking }: InspectorEarlyBirdStripProps) {
  const { pick } = useI18n();
  const firstMs = item.first_discovered_at ? Date.parse(item.first_discovered_at) : NaN;
  const firstDate = Number.isFinite(firstMs)
    ? (() => {
        const d = new Date(firstMs);
        return pick(`${d.getMonth() + 1}月${d.getDate()}日`, `${d.getMonth() + 1}/${d.getDate()}`);
      })()
    : null;

  const firstFol = item.followers_first_seen ?? null;
  const nowFol = item.followers_now ?? null;
  const growthX =
    firstFol != null && firstFol >= 20 && nowFol != null && nowFol > firstFol
      ? Math.round((nowFol / firstFol) * 10) / 10
      : null;

  const rc = detail?.smart_backing?.role_counts;
  const gc = detail?.smart_backing?.grouped_counts;
  const rolePills: Array<{ key: string; label: string; count: number; cls: string }> = [];
  if (rc) {
    if (rc.vc_fund > 0) rolePills.push({ key: 'vc', label: pick('VC/机构', 'VC'), count: rc.vc_fund, cls: 'bg-[var(--brand-soft)] text-[var(--brand)]' });
    if (rc.founder_builder > 0) rolePills.push({ key: 'founder', label: pick('创始人/开发', 'Founders'), count: rc.founder_builder, cls: 'bg-[var(--green-soft)] text-[var(--green)]' });
    if (rc.chain_official > 0) rolePills.push({ key: 'official', label: pick('公链官方', 'Chain'), count: rc.chain_official, cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)]' });
    if (rc.launchpad_exchange > 0) rolePills.push({ key: 'plat', label: pick('平台/孵化', 'Incubator'), count: rc.launchpad_exchange, cls: 'bg-[var(--surface-sub)] text-[var(--ink-2)]' });
    const scouts = rc.community_hunter + rc.sensor;
    if (scouts > 0) rolePills.push({ key: 'hunter', label: pick('早期猎手', 'Scouts'), count: scouts, cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' });
  } else if (gc) {
    if (gc.vc_count > 0) rolePills.push({ key: 'vc', label: pick('VC/机构', 'VC'), count: gc.vc_count, cls: 'bg-[var(--brand-soft)] text-[var(--brand)]' });
    if (gc.builder_official_count > 0) rolePills.push({ key: 'builder', label: pick('联创/官方', 'Builders'), count: gc.builder_official_count, cls: 'bg-[var(--green-soft)] text-[var(--green)]' });
    if (gc.hunter_count > 0) rolePills.push({ key: 'hunter', label: pick('早期猎手', 'Scouts'), count: gc.hunter_count, cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' });
  }

  if (!firstDate && rolePills.length === 0) return null;

  return (
    <div
      data-testid="inspector-early-bird-strip"
      className="shrink-0 px-4 sm:px-6 py-2 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/40 flex items-center justify-between gap-2 flex-wrap text-[11.5px]"
    >
      {firstDate && (
        <div className="inline-flex items-center gap-1.5 text-[var(--ink-2)] min-w-0 flex-wrap mono-num">
          <Radar size={12} className="text-[var(--brand)] shrink-0" />
          <span className="text-[var(--muted)]">{pick('首次捕获', 'First seen')}</span>
          <span className="font-medium text-[var(--ink)]">{firstDate}</span>
          {firstFol != null && firstFol > 0 && (
            <span className="text-[var(--muted)]">
              {pick(`(当时 ${formatFollowers(firstFol)} 粉`, `(${formatFollowers(firstFol)}`)}
              {nowFol != null && nowFol > 0 && nowFol !== firstFol ? ` → ${formatFollowers(nowFol)}` : ''}
              {')'}
            </span>
          )}
          {growthX != null && growthX >= 1.3 && (
            <span className="rounded bg-[var(--green-soft)] px-1.5 py-0 text-[10.5px] font-semibold text-[var(--green)]">
              {growthX}x
            </span>
          )}
        </div>
      )}

      {rolePills.length > 0 && (
        <button
          type="button"
          data-testid="inspector-role-pills"
          onClick={() => onJumpToBacking?.()}
          className="inline-flex items-center gap-1 flex-wrap hover:opacity-85 ar-ease"
          title={pick('点击查看完整聪明钱阵容', 'View full smart-money backing')}
        >
          <Users size={11.5} className="text-[var(--muted)] shrink-0 mr-0.5" />
          {rolePills.map((p) => (
            <span
              key={p.key}
              className={`rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium mono-num ${p.cls}`}
            >
              {p.label} {p.count}
            </span>
          ))}
        </button>
      )}
    </div>
  );
}
