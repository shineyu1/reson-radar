/**
 * Reson V3 Wave 2B — Declarative Top Nav, Stage, Sort & More-Filter Option Tables.
 */

import type {
  V3DiscoverSort,
  V3DiscoverTopNavId,
  V3FirstObservedDays,
  V3LaunchTimingStatus,
  V3RiskFilter,
  V3SignalSourceFilter,
} from '../types/api';

export const V3_TOP_NAV_TABS: ReadonlyArray<{
  id: V3DiscoverTopNavId;
  kind: 'scope' | 'category';
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'all', kind: 'scope', labelZh: '全部', labelEn: 'All' },
  { id: 'meme_launchpad', kind: 'category', labelZh: '发射台', labelEn: 'Launchpads' },
  { id: 'gamefi', kind: 'category', labelZh: 'GameFi', labelEn: 'GameFi' },
  { id: 'btc_eco', kind: 'category', labelZh: 'BTC 生态', labelEn: 'BTC Eco' },
  { id: 'nft', kind: 'category', labelZh: 'NFT', labelEn: 'NFT' },
] as const;

export const V3_STAGE_OPTIONS: ReadonlyArray<{
  id: V3LaunchTimingStatus;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'confirmed_pre_launch', labelZh: '即将开放', labelEn: 'Upcoming' },
  { id: 'live_open', labelZh: '主网已开放', labelEn: 'Live Open' },
  { id: 'post_tge', labelZh: '已发币（归档）', labelEn: 'Post-TGE (Archive)' },
  { id: 'launch_time_unknown', labelZh: '开盘未知', labelEn: 'Timing Unknown' },
] as const;

export const V3_SORT_OPTIONS: ReadonlyArray<{
  id: V3DiscoverSort;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'recommend', labelZh: '机会优先', labelEn: 'Priority' },
  { id: 'first_observed', labelZh: '首次发现', labelEn: 'First Observed' },
  { id: 'recent_update', labelZh: '最近更新', labelEn: 'Recent Update' },
  { id: 'hunters_24h', labelZh: '近 24h 热议', labelEn: '24h Trending' },
] as const;

export const V3_SIGNAL_SOURCE_OPTIONS: ReadonlyArray<{
  id: V3SignalSourceFilter;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'trusted_hunter', labelZh: '可信猎手', labelEn: 'Trusted Hunter' },
  { id: 'cross_circle', labelZh: '跨圈独立发现', labelEn: 'Cross-Circle' },
  { id: 'original_post', labelZh: '原创分析', labelEn: 'Original Post' },
  { id: 'official_site', labelZh: '官网佐证', labelEn: 'Official Site' },
  { id: 'catchup_scout', labelZh: '补漏线索', labelEn: 'Catchup Scout' },
] as const;

export const V3_RISK_OPTIONS: ReadonlyArray<{
  id: V3RiskFilter;
  labelZh: string;
  labelEn: string;
}> = [
  { id: 'clean', labelZh: '无异常标记', labelEn: 'Clean' },
  { id: 'twitter_change', labelZh: '推特变更', labelEn: 'X Changed' },
  { id: 'engagement_anomaly', labelZh: '互动异常', labelEn: 'Engagement Flag' },
  { id: 'promo_or_same_source', labelZh: '推广/同源传播', labelEn: 'Promo / Same Source' },
] as const;

export const V3_OBSERVED_DAYS_OPTIONS: ReadonlyArray<{
  days: V3FirstObservedDays;
  labelZh: string;
  labelEn: string;
}> = [
  { days: 1, labelZh: '24 小时内', labelEn: '24h' },
  { days: 3, labelZh: '近 3 天', labelEn: '3d' },
  { days: 7, labelZh: '近 7 天', labelEn: '7d' },
  { days: 14, labelZh: '近 14 天', labelEn: '14d' },
  { days: 30, labelZh: '近 30 天', labelEn: '30d' },
] as const;
