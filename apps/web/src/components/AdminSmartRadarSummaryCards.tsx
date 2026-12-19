import { Database, Radio, ShieldCheck, Target } from 'lucide-react';
import {
  ACTIVE_RADAR_TIERS,
  RADAR_TIER_META,
  type SmartAccountQuickTab,
} from '../lib/admin-smart-radar-helpers';
import type { AdminSmartAccountsKpis } from '../lib/admin-smart-accounts-api';
import type { AdminSmartRadarSummary } from '../types/api';

interface AdminSmartRadarSummaryCardsProps {
  summary: AdminSmartRadarSummary;
  kpis: AdminSmartAccountsKpis;
  quickTab: SmartAccountQuickTab;
  onChangeQuickTab: (tab: SmartAccountQuickTab) => void;
}

const QUICK_TABS: Array<{ id: SmartAccountQuickTab; label: string }> = [
  { id: 'all', label: '全部信源' },
  { id: 'active_radar', label: '主动雷达席' },
  { id: 'vault_only', label: '静态成分底库' },
  { id: 'sniper', label: '惜关狙击手' },
  { id: 'high_75', label: '高分 75+' },
  { id: 'probation', label: '试训中' },
];

export function AdminSmartRadarSummaryCards({
  summary,
  kpis,
  quickTab,
  onChangeQuickTab,
}: AdminSmartRadarSummaryCardsProps) {
  return (
    <div className="space-y-3" data-testid="admin-smart-radar-overview">
      {/* Dual View Overview: Active Radar vs Static Vault */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Left: Active Radar Seats */}
        <div
          data-testid="radar-active-card"
          className="lg:col-span-8 rounded-xl border border-[var(--brand-border)] bg-[var(--surface)] p-3.5 space-y-3"
        >
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                <Radio size={14} className="text-[var(--brand)] shrink-0" />
                <span>精锐主动雷达席（高频轮询抓信号）</span>
              </div>
              <p className="m-0 text-[11px] text-[var(--muted)]">
                按角色分频自动巡检，第一时间捕获新项目关注与异动
              </p>
            </div>
            <div className="flex items-baseline gap-1.5 mono-num">
              <span className="text-2xl font-bold text-[var(--brand)]">{summary.active_radar_total}</span>
              <span className="text-[11px] text-[var(--muted)]">席活跃</span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {ACTIVE_RADAR_TIERS.map((tier) => {
              const meta = RADAR_TIER_META[tier];
              const count = summary.by_tier[tier] ?? 0;
              return (
                <div
                  key={tier}
                  data-testid={`radar-tier-card-${tier}`}
                  className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/70 px-2.5 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11.5px] font-semibold text-[var(--ink)] truncate">{meta.labelZh}</span>
                    <span className="rounded bg-[var(--brand-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--brand)] mono-num whitespace-nowrap">
                      {meta.pollZh}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-1">
                    <span className="text-base font-bold text-[var(--ink)] mono-num">{count}</span>
                    <span className="text-[10px] text-[var(--muted)] truncate">{meta.descZh}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Static Vault */}
        <div
          data-testid="radar-vault-card"
          className="lg:col-span-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 flex flex-col justify-between gap-3"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
                <Database size={14} className="text-[var(--muted)] shrink-0" />
                <span>静态关注人成分底库</span>
              </div>
              <p className="m-0 text-[11px] text-[var(--muted)]">
                0 轮询 · 专供项目成色匹配与背书去水
              </p>
            </div>
            <div className="text-right mono-num">
              <div className="text-2xl font-bold text-[var(--ink)]">{summary.vault_only_total}</div>
              <div className="text-[10.5px] text-[var(--muted)]">底库席位</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-soft)]">
            <div className="rounded-lg bg-[var(--surface-sub)]/70 px-2.5 py-1.5">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--muted)]">
                <Target size={11} className="text-[var(--green)]" />
                <span>75+ 高分精锐</span>
              </div>
              <div className="mt-0.5 text-sm font-bold text-[var(--green)] mono-num">{kpis.elite_75_count}</div>
            </div>
            <div className="rounded-lg bg-[var(--surface-sub)]/70 px-2.5 py-1.5">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--muted)]">
                <ShieldCheck size={11} className="text-[var(--amber-ink)]" />
                <span>自动试训 / 待扫</span>
              </div>
              <div className="mt-0.5 text-sm font-bold text-[var(--amber-ink)] mono-num">
                {kpis.probation_auto_count} / {kpis.never_scanned_count}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Filter Tabs */}
      <div
        data-testid="smart-accounts-quick-tabs"
        className="flex items-center gap-1.5 flex-wrap"
      >
        {QUICK_TABS.map((tab) => {
          const active = quickTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`smart-quick-tab-${tab.id}`}
              aria-pressed={active}
              onClick={() => onChangeQuickTab(tab.id)}
              className={`h-7 px-3 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
                active
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] shadow-sm'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
