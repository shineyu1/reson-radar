import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  ExternalLink,
  FlaskConical,
  Globe,
  MessageCircle,
  Radio,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { apiRequest } from '../lib/api-client';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse, NavTab } from '../types/api';
import {
  LabFlapMiniAppGrid,
  LabIntelBriefsList,
  type LabOverviewResponse,
  type LaunchpadPlatformId,
} from '../components/LabIntelBriefs';

interface RoadmapViewProps {
  authMe: AuthMeResponse;
  onOpenAuth: () => void;
  onOpenAdmin?: () => void;
  onSelectTab: (tab: NavTab) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type LabTab = 'briefs' | 'flap';
type PlatformFilter = 'all' | LaunchpadPlatformId;

const UPCOMING_PILLARS = [
  {
    title: '发射台新玩法异动监控',
    desc: '自动紧盯主流发射台的合约升级、新机制上线与参数变更，第一时间提炼人话规则简报。',
  },
  {
    title: '龙一 ~ 龙三早期资金脉络',
    desc: '识别新模式跑出的首批头部标的与链上资金流向，过滤纯刷量噪音，聚焦真实早期机会。',
  },
  {
    title: '多端实时联动提醒',
    desc: '成熟后接入 Web 通知中心、飞书与专属 Telegram 机器人，关键新玩法出现即刻触达。',
  },
];

export default function RoadmapView({ authMe, onOpenAdmin, onToast }: RoadmapViewProps) {
  const { pick } = useI18n();
  const isOwner = Boolean(authMe.authenticated && (authMe.user?.role === 'owner' || authMe.plan_tier === 'owner'));
  const [data, setData] = useState<LabOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [tab, setTab] = useState<LabTab>('briefs');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all');

  const labEnabled = data?.lab_enabled === true;
  const communityTgUrl = String(import.meta.env.VITE_COMMUNITY_TG_URL || '').trim();

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiRequest<LabOverviewResponse>('/api/v1/lab/overview');
      setData(res);
    } catch (err) {
      if (!silent) onToast(err instanceof Error ? err.message : pick('加载实验室数据失败', 'Failed to load Lab'), 'error');
    } finally {
      setLoading(false);
    }
  }, [onToast, pick]);

  useEffect(() => { void load(false); }, [load]);

  // Zero background polling when lab_enabled === false
  useEffect(() => {
    if (!labEnabled) return;
    const timer = window.setInterval(() => { void load(true); }, 30_000);
    return () => window.clearInterval(timer);
  }, [labEnabled, load]);

  const handleManualScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const res = await apiRequest<{ scan: { checked: number; new_reports: number }; overview: LabOverviewResponse }>('/api/v1/lab/scan', { method: 'POST' });
      setData(res.overview);
      onToast(
        res.scan.new_reports > 0
          ? pick(`巡检完成！发现 ${res.scan.new_reports} 条新异动并已推给研究员`, `${res.scan.new_reports} new changes found`)
          : pick(`已完成 ${res.scan.checked} 项合约/官网/推特巡检，暂无新异动`, `Checked ${res.scan.checked} targets, no new diffs`),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('巡检失败', 'Scan failed'), 'error');
    } finally {
      setScanning(false);
    }
  };

  if (loading && !data) {
    return (
      <div data-testid="roadmap-view" className="flex-1 flex items-center justify-center bg-[var(--bg)]/40 p-6">
        <div className="inline-flex items-center gap-2 text-xs text-[var(--muted)]">
          <RefreshCw size={14} className="animate-spin" />
          <span>{pick('正在加载实验室状态…', 'Loading Lab status…')}</span>
        </div>
      </div>
    );
  }

  if (!labEnabled) {
    return (
      <div data-testid="roadmap-view" className="flex-1 overflow-y-auto bg-[var(--bg)]/40 p-4 sm:p-8 flex flex-col justify-center">
        <div className="max-w-3xl w-full mx-auto space-y-4">
          <section
            data-testid="lab-coming-soon-card"
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 space-y-6 shadow-[var(--shadow-sm)]"
            style={{
              backgroundImage: 'radial-gradient(65% 95% at 100% 0%, var(--brand-soft) 0%, transparent 72%)',
            }}
          >
            <div className="space-y-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="h-9 w-9 rounded-xl bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
                  <FlaskConical size={18} strokeWidth={1.8} />
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--amber-ink)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--amber)]" />
                  打磨升级中 · 待上线
                </span>
              </div>

              <h1 className="ar-heading text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink)] m-0">
                Reson 实验室 · 新玩法与链上异动引擎打磨中
              </h1>
              <p className="text-[13.5px] text-[var(--ink-2)] m-0 leading-relaxed max-w-2xl">
                我们正在对多平台发射台监控与链上新机制研判引擎进行收敛升级，力求开放即高信噪比、少噪音干扰。升级完成后将第一时间在此面向会员开放。
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              {UPCOMING_PILLARS.map((item) => (
                <div
                  key={item.title}
                  className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/75 p-4 space-y-1.5"
                >
                  <div className="text-[13px] font-semibold text-[var(--ink)]">{item.title}</div>
                  <p className="text-[12px] text-[var(--muted)] m-0 leading-relaxed">{item.desc}</p>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-3 flex-wrap text-xs text-[var(--muted)]">
              <span>当前处于静默打磨态，不产生额外后台轮询消耗</span>
              {communityTgUrl && (
                <a
                  href={communityTgUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-[var(--brand)] hover:underline"
                >
                  <MessageCircle size={13} />
                  <span>加入社群关注上线动态</span>
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
          </section>

          {isOwner && (
            <div
              data-testid="lab-owner-silent-bar"
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-xs"
            >
              <span className="text-[var(--muted)]">
                当前处于待上线静默态 · 可随时在站长后台一键开启实验室模块
              </span>
              {onOpenAdmin && (
                <button
                  type="button"
                  data-testid="lab-goto-admin-btn"
                  onClick={onOpenAdmin}
                  className="h-8 px-3 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] hover:bg-[var(--brand)] hover:text-white font-semibold inline-flex items-center gap-1.5 ar-ease"
                >
                  <Settings2 size={13} />
                  <span>前往站长后台开启 / 预览</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const platforms = data?.platforms || [];
  const reports = data?.reports || [];
  const apps = data?.flap_snapshot?.apps || [];
  const visibleReports = platformFilter === 'all' ? reports : reports.filter((r) => r.platform === platformFilter);

  return (
    <div data-testid="roadmap-view" className="flex-1 overflow-y-auto bg-[var(--bg)]/40 p-3.5 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"
          style={{
            backgroundImage: 'radial-gradient(60% 100% at 100% 0%, rgba(124, 92, 255, 0.12) 0%, transparent 72%)',
          }}
        >
          <div className="flex items-start sm:items-center justify-between gap-4 flex-wrap">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="h-8 w-8 rounded-xl bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center">
                  <FlaskConical size={16} />
                </span>
                <h1 className="ar-heading text-lg font-bold text-[var(--ink)] m-0">
                  {pick('Reson 实验室 · 多平台新玩法监控 Agent', 'Reson Lab · Launchpad New-Mode Agent')}
                </h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--green-border)] bg-[var(--green-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--green)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)] animate-pulse" />
                  {pick('已上线 · 24h 巡检', 'Live · 24/7')}
                </span>
              </div>
              <p className="text-[13px] text-[var(--ink-2)] m-0 leading-relaxed">
                {pick(
                  '同时盯紧 Flap、Four.meme (Openfour)、Gang 及 BSC 发射台的【合约升级 + 官网配置 + 官方推特】。一旦异动，AI 研究员秒级出人话机制简报并推送飞书/TG。',
                  'Monitors contracts, websites/configs, and official X across Flap, Four.meme, and Gang. AI Researcher breaks down every new mode instantly.'
                )}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              {communityTgUrl && (
                <a
                  href={communityTgUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-9 px-3.5 rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400 text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 ar-ease"
                >
                  <MessageCircle size={13.5} />
                  <span>{pick('TG 实时监控群', 'TG Alerts')}</span>
                  <ExternalLink size={11} />
                </a>
              )}
              {isOwner && (
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => void handleManualScan()}
                  className="h-9 px-3.5 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-60 ar-ease"
                >
                  <Bot size={13.5} className={scanning ? 'animate-spin' : ''} />
                  <span>{scanning ? pick('巡检中…', 'Scanning…') : pick('立即巡检', 'Run Agent')}</span>
                </button>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void load(false)}
                className="h-9 px-3 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease"
              >
                <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
                <span>{pick('刷新', 'Refresh')}</span>
              </button>
            </div>
          </div>

          {platforms.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
              {platforms.map((p) => {
                const active = tab === 'briefs' && platformFilter === p.id;
                return (
                  <div
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (p.id === 'flap' && tab === 'flap') return;
                      setTab('briefs');
                      setPlatformFilter((prev) => (prev === p.id ? 'all' : p.id));
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { setTab('briefs'); setPlatformFilter(p.id); } }}
                    className={`cursor-pointer rounded-xl border p-3 space-y-1.5 ar-ease ${
                      active
                        ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]/50'
                        : 'border-[var(--border-soft)] bg-[var(--bg)]/55 hover:border-[var(--brand-border)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--ink)] truncate">{p.name}</span>
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--green)] shrink-0">
                        <Radio size={10} />
                        <span>监控中</span>
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--muted)] m-0 line-clamp-1">{p.subtitle_zh}</p>
                    <div className="flex items-center justify-between pt-1 text-[10.5px] text-[var(--muted)]">
                      <span className="inline-flex items-center gap-1">
                        <ShieldCheck size={10.5} className="text-[var(--brand)]" />
                        <span>合约 · 官网 · 推特</span>
                      </span>
                      <a
                        href={p.official_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
                      >
                        <Globe size={10} />
                        <span>官网</span>
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="pt-3 border-t border-[var(--border-soft)] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => { setTab('briefs'); setPlatformFilter('all'); }}
                className={`h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ar-ease ${
                  tab === 'briefs'
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)]'
                }`}
              >
                <Bot size={13.5} />
                <span>{pick(`AI 研究员简报 (${reports.length})`, `Agent Briefs (${reports.length})`)}</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('flap')}
                className={`h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ar-ease ${
                  tab === 'flap'
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)]'
                }`}
              >
                <Sparkles size={13.5} />
                <span>{pick(`Flap 小程序墙 (${apps.length})`, `Flap Mini-Apps (${apps.length})`)}</span>
              </button>
            </div>

            {tab === 'briefs' && platformFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setPlatformFilter('all')}
                className="text-xs text-[var(--brand)] hover:underline"
              >
                {pick('查看全部平台简报', 'Show all platforms')}
              </button>
            )}
          </div>
        </div>

        {tab === 'briefs' ? (
          <LabIntelBriefsList reports={visibleReports} />
        ) : (
          <LabFlapMiniAppGrid apps={apps} />
        )}
      </div>
    </div>
  );
}
