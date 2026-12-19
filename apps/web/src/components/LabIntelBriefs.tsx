import { ArrowUpRight, Flame } from 'lucide-react';
import { formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';

export type LaunchpadPlatformId = 'flap' | 'four' | 'gang' | 'bsc_other';

export interface FlapTopLaunch {
  id: string;
  app_slug: string;
  app_title: string;
  rank_no: 1 | 2 | 3;
  token_name: string;
  token_symbol: string;
  launch_url: string;
  created_at: string;
}

export interface FlapMiniAppItem {
  slug: string;
  title_zh: string;
  title_en: string;
  desc_zh: string;
  desc_en: string;
  icon_url: string;
  cover_url: string;
  app_url: string;
  trending: boolean;
  is_new: boolean;
  first_seen_at: string;
  top_launches: FlapTopLaunch[];
}

export interface LaunchpadIntelReport {
  id: string;
  platform: LaunchpadPlatformId;
  change_source: 'contract' | 'website' | 'twitter' | 'miniapp';
  severity: 'critical' | 'high' | 'normal';
  headline_zh: string;
  summary_zh: string;
  bullets: string[];
  action_url: string;
  ai_status: 'ai_analyzed' | 'needs_researcher' | 'baseline';
  created_at: string;
}

export interface LaunchpadPlatformStatus {
  id: LaunchpadPlatformId;
  name: string;
  subtitle_zh: string;
  official_url: string;
  twitter_handle: string;
  last_checked_at: string;
  alerts_count: number;
  status: 'monitoring' | 'alert';
}

export interface LabOverviewResponse {
  lab_enabled?: boolean;
  updated_at?: string;
  platforms?: LaunchpadPlatformStatus[];
  flap_snapshot?: {
    updated_at: string;
    total_apps: number;
    new_apps_count: number;
    apps: FlapMiniAppItem[];
  };
  reports: LaunchpadIntelReport[];
}

const PLATFORM_LABEL: Record<LaunchpadPlatformId, { label: string; cls: string }> = {
  flap: { label: 'Flap.sh', cls: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25' },
  four: { label: 'Four.meme', cls: 'bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25' },
  gang: { label: 'Gang.fun', cls: 'bg-violet-500/12 text-violet-600 dark:text-violet-400 border-violet-500/25' },
  bsc_other: { label: 'BSC 监控', cls: 'bg-sky-500/12 text-sky-600 dark:text-sky-400 border-sky-500/25' },
};

const SOURCE_LABEL: Record<LaunchpadIntelReport['change_source'], string> = {
  contract: '链上合约异动',
  website: '官网 / 配置更新',
  twitter: '官推 / 情报源',
  miniapp: '新小程序上线',
};

const RANK_BADGE: Record<1 | 2 | 3, { label: string; cls: string }> = {
  1: { label: '龙一', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30' },
  2: { label: '龙二', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30' },
  3: { label: '龙三', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
};

export function LabIntelBriefsList({ reports }: { reports: LaunchpadIntelReport[] }) {
  const { lang, pick } = useI18n();
  return (
    <div className="space-y-3.5">
      {reports.map((rep) => {
        const pMeta = PLATFORM_LABEL[rep.platform] || PLATFORM_LABEL.bsc_other;
        return (
          <article
            key={rep.id}
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3 hover:border-[var(--brand-border)] ar-ease"
          >
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${pMeta.cls}`}>
                    {pMeta.label}
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-[var(--surface-sub)] text-[11px] font-medium text-[var(--ink-2)]">
                    {SOURCE_LABEL[rep.change_source] || rep.change_source}
                  </span>
                  <span className="text-[11px] mono-num text-[var(--muted)]">
                    {formatRelativeTime(rep.created_at, lang)}
                  </span>
                </div>
                <h2 className="ar-heading text-[16px] font-bold text-[var(--ink)] m-0">
                  {rep.headline_zh}
                </h2>
              </div>

              {rep.action_url && (
                <a
                  href={rep.action_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-3 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 shrink-0 hover:opacity-90 ar-ease"
                >
                  <span>{pick('去看看', 'Open')}</span>
                  <ArrowUpRight size={13} />
                </a>
              )}
            </div>

            <p className="text-[13.5px] text-[var(--ink-2)] leading-relaxed m-0">
              {rep.summary_zh}
            </p>

            {rep.bullets.length > 0 && (
              <ul className="m-0 pl-4 space-y-1.5 text-[12.5px] text-[var(--ink-2)] rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/55 p-3.5">
                {rep.bullets.map((b, i) => (
                  <li key={i} className="leading-relaxed">{b}</li>
                ))}
              </ul>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function LabFlapMiniAppGrid({ apps }: { apps: FlapMiniAppItem[] }) {
  const { pick, bilingual } = useI18n();
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {apps.map((app) => (
        <div
          key={app.slug}
          className={`rounded-2xl border bg-[var(--surface)] p-5 flex flex-col justify-between gap-4 hover:border-[var(--brand-border)] ar-ease ${
            app.is_new ? 'border-[var(--green-border)]' : 'border-[var(--border)]'
          }`}
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {app.icon_url ? (
                  <img
                    src={app.icon_url}
                    alt={app.title_zh}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-11 w-11 rounded-xl object-cover ring-1 ring-[var(--border)] bg-[var(--surface-sub)] shrink-0"
                  />
                ) : (
                  <span className="h-11 w-11 rounded-xl bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] font-bold text-base inline-flex items-center justify-center shrink-0">
                    {app.title_zh.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h2 className="ar-heading text-[15px] font-bold text-[var(--ink)] m-0 truncate">
                      {bilingual(app.title_zh, app.title_en)}
                    </h2>
                    {app.is_new && (
                      <span className="px-1.5 py-0.5 rounded-md bg-[var(--green-soft)] border border-[var(--green-border)] text-[10.5px] font-semibold text-[var(--green)]">
                        新上线
                      </span>
                    )}
                    {app.trending && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-500/12 border border-amber-500/25 text-[10.5px] font-semibold text-amber-600 dark:text-amber-400">
                        <Flame size={10} />
                        <span>热门</span>
                      </span>
                    )}
                  </div>
                  <div className="text-[11.5px] text-[var(--muted)] mt-0.5">flap.sh/apps/{app.slug}</div>
                </div>
              </div>

              <a
                href={app.app_url}
                target="_blank"
                rel="noopener noreferrer"
                className="h-8 px-3 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 shrink-0 hover:opacity-90 ar-ease"
              >
                <span>{pick('打开看看', 'Open')}</span>
                <ArrowUpRight size={13} />
              </a>
            </div>

            <p className="text-[13px] text-[var(--ink-2)] leading-relaxed m-0 line-clamp-2">
              {bilingual(app.desc_zh, app.desc_en) || pick('Flap 官方模块化新玩法小程序。', 'Official Flap Mini-App.')}
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--muted)]">
              <span>{pick('前 3 盘追踪（龙一 / 龙二 / 龙三）', 'Top-3 Launches')}</span>
              <span className="mono-num">{app.top_launches.length}/3</span>
            </div>
            {app.top_launches.length > 0 ? (
              <div className="space-y-1.5">
                {app.top_launches.map((launch) => {
                  const badge = RANK_BADGE[launch.rank_no];
                  return (
                    <a
                      key={launch.id}
                      href={launch.launch_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-2.5 py-1.5 hover:border-[var(--brand-border)] ar-ease"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`px-1.5 py-0.5 rounded border text-[10.5px] font-bold shrink-0 ${badge.cls}`}>{badge.label}</span>
                        <span className="text-xs font-semibold text-[var(--ink)] truncate">{launch.token_name}</span>
                      </div>
                      <span className="text-[11px] font-medium text-[var(--brand)] inline-flex items-center gap-0.5 shrink-0">
                        <span>去看</span>
                        <ArrowUpRight size={11} />
                      </span>
                    </a>
                  );
                })}
              </div>
            ) : (
              <div className="text-[11.5px] text-[var(--muted)]">
                {pick('已接入实时监听，新盘出现自动标记龙一/龙二/龙三并推送。', 'Listening live for Top-3 launches.')}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
