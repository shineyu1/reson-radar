import { useState } from 'react';
import { Check, Database, ExternalLink, Pencil, Radio, Shield, X } from 'lucide-react';
import {
  CIRCLE_LABELS,
  PLAY_TAG_LABELS,
  ROLE_AXIS_LABELS,
  labelOf,
  type AdminSmartAccountItem,
  type AdminSmartAccountPatchPayload,
} from '../lib/admin-smart-accounts-api';
import {
  formatHygieneBadgeZh,
  inferTargetActiveRadarTier,
  RADAR_TIER_META,
  resolveAccountRadarTier,
  resolveWatcherQualityScore,
} from '../lib/admin-smart-radar-helpers';
import { formatFollowers } from '../lib/format';
import { useI18n } from '../lib/i18n';

interface AdminSmartAccountRowProps {
  item: AdminSmartAccountItem;
  busy: boolean;
  onPatch: (handle: string, payload: AdminSmartAccountPatchPayload) => Promise<void>;
}

const ALL_PLAY_TAGS = Object.keys(PLAY_TAG_LABELS);
const ALL_ROLE_AXES = Object.keys(ROLE_AXIS_LABELS);
const ALL_CIRCLES = Object.keys(CIRCLE_LABELS);

function powerBadgeClass(score: number): string {
  if (score >= 75) return 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]';
  if (score >= 50) return 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]';
  if (score >= 25) return 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';
  return 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]';
}

export function AdminSmartAccountRow({ item, busy, onPatch }: AdminSmartAccountRowProps) {
  const { lang, pick } = useI18n();
  const [editing, setEditing] = useState(false);
  const [roleAxis, setRoleAxis] = useState(item.role_axis);
  const [circle, setCircle] = useState(item.social_circle);
  const [chainsText, setChainsText] = useState(item.chain_tags.join(', '));
  const [playTags, setPlayTags] = useState<string[]>(item.play_tags);
  const [note, setNote] = useState(item.note);

  const openEditor = () => {
    setRoleAxis(item.role_axis);
    setCircle(item.social_circle);
    setChainsText(item.chain_tags.join(', '));
    setPlayTags(item.play_tags);
    setNote(item.note);
    setEditing(true);
  };

  const togglePlay = (tag: string) => {
    setPlayTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
  };

  const handleSave = async () => {
    const chainList = chainsText
      .split(/[,，\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    await onPatch(item.handle, {
      role_axis: roleAxis,
      social_circle: circle.trim() || 'cn_hunter_circle',
      chain_tags: chainList.length ? chainList : ['all_chain_roamer'],
      play_tags: playTags,
      note,
    });
    setEditing(false);
  };

  const noisePct = Math.round((item.noise_ratio || 0) * 100);
  const qualityScore = resolveWatcherQualityScore(item);
  const radarTier = resolveAccountRadarTier(item);
  const radarMeta = RADAR_TIER_META[radarTier];
  const isActiveRadar = radarMeta.isActiveRadar;
  const hygieneBadge = formatHygieneBadgeZh(item.hygiene_tier);
  const bd = item.score_breakdown;
  const breakdownSummary = bd
    ? (bd.role_base_score != null || bd.hit_win_score != null || bd.sniper_hygiene_delta != null
        ? [
            bd.web3_purity != null ? `纯度 ${bd.web3_purity ? 'Web3' : '0'}` : null,
            bd.role_base_score != null ? `身份 ${Math.round(bd.role_base_score)}` : null,
            bd.hit_win_score != null ? `命中 ${Math.round(bd.hit_win_score)}` : null,
            bd.sniper_hygiene_delta != null ? `洁癖 ${bd.sniper_hygiene_delta > 0 ? `+${Math.round(bd.sniper_hygiene_delta)}` : Math.round(bd.sniper_hygiene_delta)}` : null,
            bd.shill_penalty != null && bd.shill_penalty !== 0 ? `喊单 ${Math.round(bd.shill_penalty)}` : null,
          ]
        : [
            bd.identity != null ? `身份 ${Math.round(bd.identity)}` : null,
            bd.hygiene != null ? `洁癖 ${Math.round(bd.hygiene)}` : null,
            bd.accuracy != null ? `胜率 ${Math.round(bd.accuracy)}` : null,
            bd.earliness != null ? `早期 ${Math.round(bd.earliness)}` : null,
            bd.activity != null ? `活跃 ${Math.round(bd.activity)}` : null,
          ]
      )
        .filter(Boolean)
        .join(' · ')
    : '';

  const handleToggleRadarSeat = () => {
    if (isActiveRadar) {
      void onPatch(item.handle, { radar_tier: 'vault_only', status: 'paused' });
    } else {
      const targetTier = inferTargetActiveRadarTier(item);
      void onPatch(item.handle, {
        radar_tier: targetTier,
        status: targetTier === 'probation_kol' ? 'probation' : 'active',
      });
    }
  };

  return (
    <div
      data-testid={`smart-account-row-${item.handle}`}
      className="border-b border-[var(--border-soft)] px-3.5 py-2.5 bg-[var(--surface)] hover:bg-[var(--hover)]/60 transition-colors"
    >
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              data-testid={`smart-account-quality-${item.handle}`}
              className={`inline-flex items-center rounded border px-1.5 py-0.5 text-2xs font-bold mono-num ${powerBadgeClass(qualityScore)}`}
              title={breakdownSummary ? `五维质量分拆解：${breakdownSummary}` : '五维关注人质量分 (0-100)'}
            >
              质量 {qualityScore}
            </span>
            <span
              data-testid={`smart-account-radar-tier-${item.handle}`}
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-2xs font-semibold whitespace-nowrap ${
                isActiveRadar
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]'
              }`}
            >
              {isActiveRadar ? <Radio size={10} /> : <Database size={10} />}
              <span>{radarMeta.labelZh}</span>
              <span className="mono-num opacity-80">· {radarMeta.pollZh}</span>
            </span>
            <a
              href={`https://x.com/${item.handle}`}
              target="_blank"
              rel="noreferrer"
              className="font-bold text-sm text-[var(--ink)] hover:text-[var(--brand)] inline-flex items-center gap-1"
            >
              <span>@{item.handle}</span>
              <ExternalLink size={11} className="opacity-60" />
            </a>
            {item.display_name && item.display_name.toLowerCase() !== item.handle.toLowerCase() && (
              <span className="text-xs text-[var(--muted)] truncate max-w-[180px]">{item.display_name}</span>
            )}
            <span className="rounded border border-[var(--border)] bg-[var(--surface-sub)] px-1.5 py-0.5 text-2xs font-semibold text-[var(--ink-2)]">
              {labelOf(ROLE_AXIS_LABELS, item.role_axis, lang)}
            </span>
            <span className="rounded border border-[var(--violet-border)] bg-[var(--violet-soft)] px-1.5 py-0.5 text-2xs font-semibold text-[var(--violet)]">
              {labelOf(CIRCLE_LABELS, item.social_circle, lang)}
            </span>
            <span
              data-testid={`smart-account-hygiene-${item.handle}`}
              className={`rounded border px-1.5 py-0.5 text-2xs font-semibold whitespace-nowrap ${
                hygieneBadge.tone === 'watery'
                  ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
                  : hygieneBadge.tone === 'sniper'
                    ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                    : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]'
              }`}
            >
              {hygieneBadge.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap text-2xs">
            {item.chain_tags.map((c) => (
              <span key={c} className="rounded bg-[var(--surface-sub)] px-1.5 py-0.5 text-[var(--ink-2)] font-mono">
                #{c}
              </span>
            ))}
            {item.play_tags.map((p) => (
              <span key={p} className="rounded border border-[var(--brand-border)] bg-[var(--brand-soft)] px-1.5 py-0.5 text-[var(--brand)] font-medium">
                {labelOf(PLAY_TAG_LABELS, p, lang)}
              </span>
            ))}
          </div>

          <div className="flex items-center gap-3 flex-wrap text-2xs text-[var(--muted)] mono-num">
            <span>
              {pick('命中/样本', 'Hits/Samples')}: <strong className="text-[var(--ink-2)]">{item.early_hits}/{item.sample_count}</strong>
            </span>
            <span>
              {pick('噪音率', 'Noise')}: <strong className={noisePct >= 50 ? 'text-[var(--rose)]' : 'text-[var(--ink-2)]'}>{noisePct}%</strong>
            </span>
            {item.following_count > 0 && (
              <span>
                {pick('关注', 'Following')}: {formatFollowers(item.following_count)}
              </span>
            )}
            <span>
              {pick('粉丝', 'Followers')}: {formatFollowers(item.followers)}
            </span>
            <span>
              {item.last_scanned_at
                ? `${pick('已扫描', 'Scanned')} ${item.last_scanned_at.slice(0, 10)}`
                : pick('待首次扫描', 'Never scanned')}
            </span>
          </div>

          {(item.note || item.bio) && (
            <p className="m-0 text-xs text-[var(--ink-2)] line-clamp-1">
              {item.note ? `[${pick('备注', 'Note')}] ${item.note}` : item.bio}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <button
            type="button"
            disabled={busy}
            data-testid={`smart-account-toggle-radar-${item.handle}`}
            onClick={handleToggleRadarSeat}
            className={`h-7 px-2.5 rounded-md border text-2xs font-semibold inline-flex items-center gap-1 disabled:opacity-50 whitespace-nowrap ar-ease ${
              isActiveRadar
                ? 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:border-[var(--amber-border)] hover:text-[var(--amber-ink)]'
                : 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-white'
            }`}
          >
            {isActiveRadar ? <Database size={11} /> : <Radio size={11} />}
            <span>{isActiveRadar ? '退回静态底库' : '设为主动雷达'}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            data-testid={`smart-account-pin-${item.handle}`}
            onClick={() => void onPatch(item.handle, { pinned_immune: !item.pinned_immune })}
            className={`h-7 px-2 rounded-md border text-2xs font-semibold inline-flex items-center gap-1 disabled:opacity-50 ${
              item.pinned_immune
                ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            <Shield size={11} />
            <span>{item.pinned_immune ? pick('已免死', 'Pinned') : pick('免死保护', 'Pin Immune')}</span>
          </button>

          <select
            disabled={busy}
            data-testid={`smart-account-status-${item.handle}`}
            value={item.status}
            onChange={(e) =>
              void onPatch(item.handle, { status: e.target.value as AdminSmartAccountPatchPayload['status'] })
            }
            className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-2xs font-semibold text-[var(--ink-2)] disabled:opacity-50"
          >
            <option value="active">{pick('正式启用', 'Active')}</option>
            <option value="probation">{pick('试训中', 'Probation')}</option>
            <option value="paused">{pick('已暂停', 'Paused')}</option>
            <option value="rejected">{pick('已剔除', 'Rejected')}</option>
          </select>

          <button
            type="button"
            disabled={busy}
            onClick={() => (editing ? setEditing(false) : openEditor())}
            className="h-7 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-2xs font-semibold text-[var(--ink-2)] hover:bg-[var(--hover)] inline-flex items-center gap-1"
          >
            <Pencil size={11} />
            <span>{pick('调标签', 'Tags')}</span>
          </button>
        </div>
      </div>

      {editing && (
        <div className="mt-2.5 pt-2.5 border-t border-[var(--border-soft)] space-y-2 bg-[var(--surface-sub)]/60 rounded-lg p-2.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <label className="space-y-1 text-2xs text-[var(--muted)]">
              <span>{pick('身份轴', 'Role Axis')}</span>
              <select
                value={roleAxis}
                onChange={(e) => setRoleAxis(e.target.value)}
                className="w-full h-7 rounded border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink)]"
              >
                {ALL_ROLE_AXES.map((r) => (
                  <option key={r} value={r}>{labelOf(ROLE_AXIS_LABELS, r, lang)}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-2xs text-[var(--muted)]">
              <span>{pick('社交圈层（去回声室）', 'Social Circle')}</span>
              <select
                value={ALL_CIRCLES.includes(circle) ? circle : 'cn_hunter_circle'}
                onChange={(e) => setCircle(e.target.value)}
                className="w-full h-7 rounded border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink)]"
              >
                {ALL_CIRCLES.map((c) => (
                  <option key={c} value={c}>{labelOf(CIRCLE_LABELS, c, lang)}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-2xs text-[var(--muted)]">
              <span>{pick('公链标签（逗号分隔）', 'Chain Tags (comma-separated)')}</span>
              <input
                type="text"
                value={chainsText}
                onChange={(e) => setChainsText(e.target.value)}
                className="w-full h-7 rounded border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink)]"
              />
            </label>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-2xs text-[var(--muted)]">{pick('打法偏好', 'Play Tags')}:</span>
            {ALL_PLAY_TAGS.map((tag) => {
              const on = playTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => togglePlay(tag)}
                  className={`h-6 px-2 rounded border text-2xs font-semibold ${
                    on
                      ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
                  }`}
                >
                  {labelOf(PLAY_TAG_LABELS, tag, lang)}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={pick('站长备注（可选，Agent 自动同步不覆盖已改标签）', 'Owner note (optional)')}
              className="flex-1 h-7 rounded border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink)]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave()}
              className="h-7 px-2.5 rounded bg-[var(--brand)] text-white text-2xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
            >
              <Check size={11} />
              <span>{pick('保存', 'Save')}</span>
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="h-7 px-2 rounded border border-[var(--border)] bg-[var(--surface)] text-2xs text-[var(--muted)] inline-flex items-center gap-1"
            >
              <X size={11} />
              <span>{pick('取消', 'Cancel')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
