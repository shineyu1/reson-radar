import { Bell, CalendarClock, Lock, LogIn, Radar, Sparkles, TrendingUp, Users } from 'lucide-react';
import { formatFollowers, formatGradeLabel, formatShortChain } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { SharePreviewDto } from '../types/api';
import { Avatar } from './Avatar';

export interface FreePlanGateProps {
  scene: 'tracking' | 'calendar' | 'delivery' | 'locked_project';
  sharePreview?: SharePreviewDto | null;
  onUpgradeToPro?: () => void;
  onSignIn?: () => void;
  compact?: boolean;
}

const SCENE_COPY = {
  tracking: {
    zh: {
      badge: 'Pro 专属功能',
      title: '解锁我的追踪与实时动态提醒',
      subtitle: '收藏你关注的新项目，自动跟踪官推、官网与活动进展，不错过重要时间点。',
      cta: '升级 Pro 解锁追踪',
    },
    en: {
      badge: 'Pro Feature',
      title: 'Unlock My Tracking & Live Updates',
      subtitle: 'Follow projects you care about and track official X, website, and event updates automatically.',
      cta: 'Upgrade to Pro',
    },
  },
  calendar: {
    zh: {
      badge: 'Pro 个人日程',
      title: '「我的项目日程」仅对 Pro 开放',
      subtitle: '升级 Pro 后自动汇总你追踪项目的白名单、快照、测试网与上线截止时间，准点提醒。',
      cta: '升级 Pro 开启日程提醒',
    },
    en: {
      badge: 'Pro Schedule',
      title: 'My Project Schedule Requires Pro',
      subtitle: 'Aggregate allowlist, snapshot, testnet, and launch deadlines from your tracked projects with timely alerts.',
      cta: 'Upgrade to Pro',
    },
  },
  delivery: {
    zh: {
      badge: '通知提醒',
      title: '登录后管理你的通知渠道与追踪提醒',
      subtitle: '免费账号可直接开启浏览器桌面通知，默认仅接收你手动追踪项目的关键节点提醒；飞书群机器人为 Pro 高级选项（Telegram 待开放）。',
      cta: '升级 Pro 解锁飞书群推送',
    },
    en: {
      badge: 'Notifications',
      title: 'Sign in to manage channels & tracked alerts',
      subtitle: 'Free accounts can enable Browser Desktop Alerts for manually tracked projects; Feishu webhooks are Pro options (Telegram coming soon).',
      cta: 'Upgrade for Feishu Alerts',
    },
  },
  locked_project: {
    zh: {
      badge: '新发现项目 · Pro 抢先看',
      title: '该项目处于 48 小时 Pro 抢先看窗口',
      subtitle: '免费账号可查看全部 48 小时前的公开项目与历史捕获；升级 Pro 立即解锁完整详情与官方入口。',
      cta: '升级 Pro 立即解锁',
    },
    en: {
      badge: 'New Project · Pro Early Access',
      title: 'Available in 48h Pro Early-Access Window',
      subtitle: 'Free accounts can view all public projects older than 48h and the Track Record. Upgrade to Pro for instant early access.',
      cta: 'Upgrade to Unlock Now',
    },
  },
} as const;

export function FreePlanGate({
  scene,
  sharePreview = null,
  onUpgradeToPro,
  onSignIn,
  compact = false,
}: FreePlanGateProps) {
  const { lang, pick } = useI18n();
  const copy = SCENE_COPY[scene][lang];
  const chainLabel = sharePreview?.chain ? formatShortChain(sharePreview.chain) : '';

  return (
    <div
      data-testid={`free-plan-gate-${scene}`}
      className={`flex flex-col items-center justify-center text-center ${compact ? 'px-4 py-6' : 'px-5 py-10'}`}
    >
      <div className="w-full max-w-[460px] rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] text-left">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 rounded border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2 py-0.5 text-2xs font-semibold text-[var(--brand)]">
            <Sparkles size={11} />
            <span>{copy.badge}</span>
          </div>
          <span className="h-7 w-7 rounded border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] inline-flex items-center justify-center">
            <Lock size={13} />
          </span>
        </div>

        <h3 className="ar-heading mt-3 text-title text-[var(--ink)]">{copy.title}</h3>
        <p className="mt-1 text-xs text-[var(--muted)] leading-relaxed">{copy.subtitle}</p>

        {sharePreview && (
          <div
            data-testid="share-preview-card"
            className="mt-3.5 rounded-[6px] border border-[var(--brand-border)] bg-[var(--surface-sub)] p-3 space-y-2"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Avatar src={sharePreview.avatar_url} name={sharePreview.display_name} size={34} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="ar-heading text-sm text-[var(--ink)] truncate max-w-[180px]">
                    {sharePreview.display_name}
                  </span>
                  {sharePreview.grade && (
                    <span className="rounded bg-[var(--grade-s-bg)] border border-[var(--grade-s-border)] px-1.5 py-0 text-2xs font-semibold mono-num text-[var(--grade-s-fg)]">
                      {formatGradeLabel(sharePreview.grade, lang)}
                    </span>
                  )}
                  {chainLabel && chainLabel !== '待公布' && (
                    <span className="rounded bg-[var(--surface)] border border-[var(--border)] px-1.5 py-0 text-2xs text-[var(--ink-2)]">
                      {chainLabel}
                    </span>
                  )}
                  {sharePreview.sector_label_zh && (
                    <span className="rounded bg-[var(--surface)] border border-[var(--border)] px-1.5 py-0 text-2xs text-[var(--muted)]">
                      {sharePreview.sector_label_zh}
                    </span>
                  )}
                </div>
                <div className="text-2xs mono-num text-[var(--muted)] mt-0.5">@{sharePreview.handle}</div>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap text-2xs mono-num text-[var(--ink-2)] pt-1 border-t border-[var(--border-soft)]">
              {(sharePreview.followers_first_seen != null || sharePreview.followers_now != null) && (
                <span className="inline-flex items-center gap-1">
                  <TrendingUp size={11} className="text-[var(--green)]" />
                  <span>
                    {sharePreview.followers_first_seen != null && sharePreview.followers_now != null
                      ? pick(
                          `发现时 ${formatFollowers(sharePreview.followers_first_seen)} 粉 → 现 ${formatFollowers(sharePreview.followers_now)} 粉`,
                          `${formatFollowers(sharePreview.followers_first_seen)} → ${formatFollowers(sharePreview.followers_now)} fol.`
                        )
                      : pick(
                          `当前 ${formatFollowers(sharePreview.followers_now ?? sharePreview.followers_first_seen)} 粉`,
                          `${formatFollowers(sharePreview.followers_now ?? sharePreview.followers_first_seen)} fol.`
                        )}
                  </span>
                </span>
              )}
              {sharePreview.smart_endorser_count > 0 && (
                <span className="inline-flex items-center gap-1">
                  <Users size={11} className="text-[var(--brand)]" />
                  <span>
                    {pick(`${sharePreview.smart_endorser_count} 位聪明钱关注`, `${sharePreview.smart_endorser_count} smart accounts`)}
                    {sharePreview.institutional_count > 0
                      ? pick(` · 含 ${sharePreview.institutional_count} 位机构/创始人`, ` · ${sharePreview.institutional_count} inst.`)
                      : ''}
                  </span>
                </span>
              )}
            </div>

            {sharePreview.one_liner_teaser_zh && (
              <p className="text-xs text-[var(--muted)] leading-relaxed m-0 line-clamp-2">
                {sharePreview.one_liner_teaser_zh}
              </p>
            )}
          </div>
        )}

        <div className="mt-3.5 grid grid-cols-1 gap-2 rounded-[6px] border border-[var(--border-soft)] bg-[var(--surface-sub)] p-3 text-xs text-[var(--ink-2)]">
          <div className="flex items-start gap-2">
            <Radar size={13} className="mt-0.5 shrink-0 text-[var(--brand)]" />
            <span>{pick('零延迟抢先查看 48 小时内新发现的优质项目与实时脉冲', 'Zero-delay access to newly discovered projects within 48h')}</span>
          </div>
          <div className="flex items-start gap-2">
            <Bell size={13} className="mt-0.5 shrink-0 text-[var(--green)]" />
            <span>{pick('浏览器桌面通知与飞书群实时进展与关键节点提醒（Telegram 待开放）', 'Real-time updates & milestone alerts via Browser & Feishu (Telegram coming soon)')}</span>
          </div>
          <div className="flex items-start gap-2">
            <CalendarClock size={13} className="mt-0.5 shrink-0 text-[var(--amber-ink)]" />
            <span>{pick('支持月付 / 季付 / 年付 · 无自动续费 · 最多 2 台设备同时在线', 'Monthly / Quarterly / Yearly · No auto-renew · Up to 2 devices')}</span>
          </div>
        </div>

        {(onUpgradeToPro || onSignIn) && (
          <div className="mt-4 flex flex-col gap-2">
            {onUpgradeToPro && (
              <button
                type="button"
                data-testid={`free-plan-gate-${scene}-upgrade`}
                onClick={onUpgradeToPro}
                className="h-9 w-full rounded-[6px] bg-[var(--brand)] px-4 text-xs font-semibold text-[var(--accent-btn-fg)] inline-flex items-center justify-center gap-1.5 hover:opacity-90 ar-ease"
              >
                <Sparkles size={13} />
                <span>{copy.cta}</span>
              </button>
            )}
            {onSignIn && (
              <button
                type="button"
                data-testid={`free-plan-gate-${scene}-signin`}
                onClick={onSignIn}
                className="h-8 w-full rounded-[6px] border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] px-4 text-xs font-medium text-[var(--ink)] inline-flex items-center justify-center gap-1.5 ar-ease"
              >
                <LogIn size={12} className="text-[var(--muted)]" />
                <span>{pick('已有账号？立即登录', 'Already have an account? Sign in')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
