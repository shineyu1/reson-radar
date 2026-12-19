import { AlertTriangle, Check, ExternalLink, Globe, Lock, Plus } from 'lucide-react';
import { formatFollowers, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { EcosystemAppItem } from '../../types/warroom-pulse';
import { Avatar } from '../Avatar';
import { CAT_LABEL, ROLE_META, fmtCompactUsd } from './ecosystem-meta';

export type EcosystemSortKey = 'weight' | 'followers' | 'surge' | 'tvl' | 'volume' | 'smart' | 'latest';

interface WarRoomEcosystemTableProps {
  items: EcosystemAppItem[];
  isPro: boolean;
  trackedHandles: Set<string>;
  onSort: (key: EcosystemSortKey) => void;
  onOpenCard: (item: EcosystemAppItem) => void;
  onToggleTrack: (handle: string) => void;
}

export function WarRoomEcosystemTable({
  items, isPro, trackedHandles, onSort, onOpenCard, onToggleTrack,
}: WarRoomEcosystemTableProps) {
  const { lang, pick, bilingual } = useI18n();

  return (
    <>
      <div data-testid="warroom-ecosystem-mobile-cards" className="sm:hidden divide-y divide-[var(--border-soft)]">
        {items.map((item) => {
          const rm = ROLE_META[item.role];
          const cm = CAT_LABEL[item.category];
          const isTracked = Boolean(item.handle && trackedHandles.has(item.handle.toLowerCase()));
          const webUrl = !item.locked ? safeExternalUrl(item.website_url) : null;
          return (
            <div key={item.id} onClick={() => onOpenCard(item)} className="px-3.5 py-3 hover:bg-[var(--hover)] cursor-pointer space-y-1.5 ar-ease">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar src={item.avatar_url} handle={item.locked ? null : item.handle} name={item.display_name} size={28} locked={item.locked} />
                  <div className="min-w-0">
                    <div className="font-semibold text-[13px] text-[var(--ink)] truncate">{item.display_name}</div>
                    <div className="text-[11px] text-[var(--muted)]">{lang === 'en' ? cm.en : cm.zh} · {lang === 'en' ? rm.en : rm.zh}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {webUrl && (
                    <a href={webUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="h-7 w-7 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] inline-flex items-center justify-center text-[var(--muted)]">
                      <ExternalLink size={11} />
                    </a>
                  )}
                  {!item.locked && item.handle && item.source !== 'defillama' && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onToggleTrack(item.handle!); }}
                      className={`h-7 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 ar-ease ${isTracked ? 'bg-[var(--accent-btn-bg)] border-transparent text-[var(--accent-btn-fg)]' : 'bg-[var(--surface-sub)] border-[var(--border)] text-[var(--ink-2)]'}`}
                    >
                      <span>{isTracked ? pick('已追踪', 'Tracked') : pick('追踪', 'Track')}</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="text-xs text-[var(--ink-2)] line-clamp-1">{bilingual(item.one_liner_zh, item.one_liner_en)}</div>
            </div>
          );
        })}
      </div>

      <div data-testid="warroom-ecosystem-table" className="hidden sm:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/45 text-2xs text-[var(--muted)]">
              <th className="py-2.5 pl-4 pr-2 font-medium">{pick('项目与一句话看点', 'Project & Summary')}</th>
              <th className="py-2.5 px-2 font-medium whitespace-nowrap">{pick('赛道', 'Sector')}</th>
              <th className="py-2.5 px-2 font-medium whitespace-nowrap">{pick('阶段定位', 'Stage')}</th>
              <th className="py-2.5 px-2 font-medium text-right cursor-pointer hover:text-[var(--ink)] whitespace-nowrap" onClick={() => onSort('smart')}>
                {pick('聪明钱 ↓', 'Smart ↓')}
              </th>
              <th className="py-2.5 px-2 font-medium text-right cursor-pointer hover:text-[var(--ink)] whitespace-nowrap" onClick={() => onSort('followers')}>
                {pick('社区规模', 'Scale')}
              </th>
              <th className="py-2.5 pl-2 pr-4 font-medium text-right whitespace-nowrap">{pick('官方入口 / 操作', 'Links & Track')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-soft)]">
            {items.map((item) => {
              const rm = ROLE_META[item.role];
              const cm = CAT_LABEL[item.category];
              const isTracked = Boolean(item.handle && trackedHandles.has(item.handle.toLowerCase()));
              const webUrl = !item.locked ? safeExternalUrl(item.website_url) : null;
              const xUrl = !item.locked && item.handle ? `https://x.com/${encodeURIComponent(item.handle)}` : null;
              const roleText = item.role === 'pre_tge_gem' && item.grade ? `${item.grade} ${pick('早鸟 Pre-TGE', 'Pre-TGE')}` : lang === 'en' ? rm.en : rm.zh;
              const hasSevereRisk = Boolean(item.risk_note_zh && /(?:高危|钓鱼|被盗|黑客|跑路|蜜罐|骗局|\bscam\b|\bphishing\b|\bexploit\b|rug\s*pull)/i.test(item.risk_note_zh));
              const warnTip = !item.locked
                ? hasSevereRisk
                  ? item.risk_note_zh
                  : item.has_rename_flag
                    ? pick('近期检测到改名记录，请核对官方入口', 'Recent rename detected')
                    : ''
                : '';
              const summaryText =
                !item.locked && item.fresh_change_zh
                  ? item.fresh_change_zh
                  : bilingual(item.one_liner_zh, item.one_liner_en) || pick('生态应用信息持续补充中', 'Profile updating');

              return (
                <tr key={item.id} onClick={() => onOpenCard(item)} className="group hover:bg-[var(--hover)] cursor-pointer ar-ease">
                  <td className="py-3 pl-4 pr-2 max-w-[270px]">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Avatar src={item.avatar_url} handle={item.locked ? null : item.handle} name={item.display_name} size={30} locked={item.locked} className="mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                            {item.locked ? pick('Pro 抢先看项目', 'Pro Early Project') : item.display_name}
                          </span>
                          {item.is_native && (
                            <span className="rounded bg-[var(--brand-soft)] px-1.5 py-0 text-[10px] font-medium text-[var(--brand)] shrink-0">
                              {pick('原生', 'Native')}
                            </span>
                          )}
                          {item.token_symbol && !item.locked && (
                            <span className="text-[11px] mono-num text-[var(--muted)] shrink-0">${item.token_symbol}</span>
                          )}
                          {warnTip && (
                            <span title={warnTip} className="text-[var(--amber-ink)] shrink-0">
                              <AlertTriangle size={11.5} />
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[var(--muted)] truncate">
                          {!item.locked && item.fresh_change_zh ? (
                            <span className="inline-flex items-center gap-1 text-[var(--ink-2)]">
                              <span className="ar-dot bg-[var(--green)] shrink-0" />
                              <span className="truncate">{summaryText}</span>
                            </span>
                          ) : (
                            summaryText
                          )}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="py-3 px-2.5 text-xs text-[var(--ink-2)] whitespace-nowrap">
                    {lang === 'en' ? cm.en : cm.zh}
                  </td>

                  <td className="py-3 px-2.5 whitespace-nowrap">
                    <span className={`rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${rm.cls}`}>
                      {roleText}
                    </span>
                  </td>

                  <td className="py-3 px-2.5 text-right mono-num whitespace-nowrap">
                    {item.smart_count > 0 ? (
                      <span className="font-semibold text-[13px] text-[var(--brand)]">{item.smart_count}</span>
                    ) : (
                      <span className="text-[var(--muted-2)]">—</span>
                    )}
                  </td>

                  <td className="py-3 px-2.5 text-right mono-num whitespace-nowrap">
                    <div className="text-[var(--ink)] font-medium">
                      {item.followers_count > 0 ? `${formatFollowers(item.followers_count)} 粉` : item.tvl_usd ? `TVL ${fmtCompactUsd(item.tvl_usd)}` : '—'}
                      {item.followers_24h_pct >= 5 && (
                        <span className="ml-1 text-[11px] text-[var(--green)]">+{Math.round(item.followers_24h_pct)}%</span>
                      )}
                    </div>
                    {item.followers_count > 0 && Boolean(item.tvl_usd && item.tvl_usd > 0) && (
                      <div className="text-[10.5px] text-[var(--muted)]">TVL {fmtCompactUsd(item.tvl_usd)}</div>
                    )}
                  </td>

                  <td className="py-3 pl-2.5 pr-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {webUrl && (
                        <a
                          href={webUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={pick('已收录官网', 'Official Website')}
                          className="h-7 px-2 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/70 hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
                        >
                          <Globe size={11} />
                          <span>{pick('官网', 'Site')}</span>
                        </a>
                      )}
                      {xUrl && (
                        <a
                          href={xUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={pick('官方 X 主页', 'Official X')}
                          className="h-7 w-7 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/70 hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-semibold text-[var(--ink-2)] inline-flex items-center justify-center ar-ease"
                        >
                          X
                        </a>
                      )}
                      {item.locked ? (
                        <span className="h-7 px-2 rounded-lg border border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)] text-[11px] font-medium inline-flex items-center gap-1">
                          <Lock size={10} />
                          <span>Pro</span>
                        </span>
                      ) : item.handle && item.source !== 'defillama' ? (
                        <button
                          type="button"
                          onClick={() => onToggleTrack(item.handle!)}
                          className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-medium inline-flex items-center gap-1 ar-ease ${
                            isTracked
                              ? 'bg-[var(--brand-soft)] border-[var(--brand-border)] text-[var(--brand)]'
                              : 'bg-[var(--surface)] border-[var(--border)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--brand)]'
                          }`}
                        >
                          {!isPro && !isTracked ? <Lock size={10} /> : isTracked ? <Check size={11} /> : <Plus size={11} />}
                          <span>{isTracked ? pick('已追踪', 'Tracked') : pick('追踪', 'Track')}</span>
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
