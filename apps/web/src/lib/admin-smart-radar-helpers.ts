import type { AdminSmartAccountItem, AdminSmartAccountsListResponse } from './admin-smart-accounts-api';
import type { AdminSmartRadarSummary, RadarTier } from '../types/api';

export type SmartAccountQuickTab =
  | 'all'
  | 'active_radar'
  | 'vault_only'
  | 'sniper'
  | 'high_75'
  | 'probation';

export interface RadarTierMeta {
  tier: RadarTier;
  labelZh: string;
  pollZh: string;
  descZh: string;
  isActiveRadar: boolean;
}

export const RADAR_TIER_META: Record<RadarTier, RadarTierMeta> = {
  elite_hunter: {
    tier: 'elite_hunter',
    labelZh: '王牌猎手',
    pollZh: '90s~2m',
    descZh: '高频抓极早期信号',
    isActiveRadar: true,
  },
  vc_ecosystem: {
    tier: 'vc_ecosystem',
    labelZh: 'VC 官方',
    pollZh: '6m',
    descZh: '机构与公链官方背书',
    isActiveRadar: true,
  },
  founder_builder: {
    tier: 'founder_builder',
    labelZh: '联创 Builder',
    pollZh: '10m',
    descZh: '核心开发者与联创圈',
    isActiveRadar: true,
  },
  probation_kol: {
    tier: 'probation_kol',
    labelZh: '试训 KOL',
    pollZh: '45m',
    descZh: '低频试训观察表现',
    isActiveRadar: true,
  },
  vault_only: {
    tier: 'vault_only',
    labelZh: '静态底库',
    pollZh: '0 轮询',
    descZh: '专供项目成色匹配',
    isActiveRadar: false,
  },
};

export const ACTIVE_RADAR_TIERS: RadarTier[] = [
  'elite_hunter',
  'vc_ecosystem',
  'founder_builder',
  'probation_kol',
];

const VALID_RADAR_TIERS = new Set<RadarTier>([
  'elite_hunter',
  'vc_ecosystem',
  'founder_builder',
  'probation_kol',
  'vault_only',
]);

export function resolveAccountRadarTier(item: AdminSmartAccountItem): RadarTier {
  if (item.radar_tier && VALID_RADAR_TIERS.has(item.radar_tier as RadarTier)) {
    return item.radar_tier as RadarTier;
  }
  if (item.status === 'paused' || item.status === 'rejected' || item.hygiene_tier === 'watery') {
    return 'vault_only';
  }
  if (item.status === 'probation') return 'probation_kol';
  if (item.role_axis === 'vc_angel' || item.role_axis === 'eco_official') return 'vc_ecosystem';
  if (item.role_axis === 'founder_builder') return 'founder_builder';
  if (item.role_axis === 'alpha_kol' || item.role_axis === 'wire_sensor') {
    return item.scout_power_score >= 75 ? 'elite_hunter' : 'probation_kol';
  }
  return item.scout_power_score >= 60 ? 'elite_hunter' : 'vault_only';
}

export function resolveWatcherQualityScore(item: AdminSmartAccountItem): number {
  if (typeof item.watcher_quality_score === 'number' && Number.isFinite(item.watcher_quality_score)) {
    return Math.max(0, Math.min(100, Math.round(item.watcher_quality_score)));
  }
  return Math.max(0, Math.min(100, Math.round(item.scout_power_score || 0)));
}

export function isActiveRadarAccount(item: AdminSmartAccountItem): boolean {
  return resolveAccountRadarTier(item) !== 'vault_only';
}

export function resolveRadarSummary(
  data: AdminSmartAccountsListResponse | null,
): AdminSmartRadarSummary {
  if (data?.radar_summary) {
    const rs = data.radar_summary;
    return {
      active_radar_total: rs.active_radar_total ?? 0,
      vault_only_total: rs.vault_only_total ?? 0,
      by_tier: {
        elite_hunter: rs.by_tier?.elite_hunter ?? rs.elite_hunter ?? 0,
        vc_ecosystem: rs.by_tier?.vc_ecosystem ?? rs.vc_ecosystem ?? 0,
        founder_builder: rs.by_tier?.founder_builder ?? rs.founder_builder ?? 0,
        probation_kol: rs.by_tier?.probation_kol ?? rs.probation_kol ?? 0,
        vault_only: rs.by_tier?.vault_only ?? rs.vault_only_total ?? 0,
      },
    };
  }

  const byTier = {
    elite_hunter: 0,
    vc_ecosystem: 0,
    founder_builder: 0,
    probation_kol: 0,
    vault_only: 0,
  };
  for (const it of data?.items ?? []) {
    const t = resolveAccountRadarTier(it);
    byTier[t] += 1;
  }
  const activeRadarTotal =
    byTier.elite_hunter + byTier.vc_ecosystem + byTier.founder_builder + byTier.probation_kol;
  return {
    active_radar_total: activeRadarTotal,
    vault_only_total: byTier.vault_only,
    by_tier: byTier,
  };
}

export function inferTargetActiveRadarTier(item: AdminSmartAccountItem): RadarTier {
  if (item.role_axis === 'vc_angel' || item.role_axis === 'eco_official') return 'vc_ecosystem';
  if (item.role_axis === 'founder_builder') return 'founder_builder';
  if (item.status === 'probation' || item.role_axis === 'alpha_kol') return 'probation_kol';
  return 'elite_hunter';
}

export function filterSmartAccountsByQuickTab(
  items: AdminSmartAccountItem[],
  tab: SmartAccountQuickTab,
): AdminSmartAccountItem[] {
  if (tab === 'all') return items;
  return items.filter((it) => {
    const tier = resolveAccountRadarTier(it);
    const score = resolveWatcherQualityScore(it);
    if (tab === 'active_radar') return tier !== 'vault_only';
    if (tab === 'vault_only') return tier === 'vault_only';
    if (tab === 'sniper') return it.hygiene_tier === 'sniper';
    if (tab === 'high_75') return score >= 75;
    if (tab === 'probation') return it.status === 'probation' || tier === 'probation_kol';
    return true;
  });
}

export function formatHygieneBadgeZh(hygieneTier: string): {
  label: string;
  tone: 'sniper' | 'normal' | 'watery';
} {
  if (hygieneTier === 'sniper') return { label: '🎯 惜关狙击手', tone: 'sniper' };
  if (hygieneTier === 'watery') return { label: '💧 广撒网水号', tone: 'watery' };
  return { label: '正常关注', tone: 'normal' };
}
