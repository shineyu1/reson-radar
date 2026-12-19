/**
 * Discover Query Serialization & Cache Key Builder (V3 Wave 2B + backward compatible).
 */

import type { DiscoverQuery, LangCode } from '../types/api';

export function buildDiscoverCacheKey(query: DiscoverQuery = {}, lang: LangCode = 'zh'): string {
  const params = new URLSearchParams();
  if (query.v3Tab) {
    params.set('tab', query.v3Tab);
  } else {
    const tabMap = { featured: 'selected', surging: 'hot', latest: 'latest', icm: 'icm' } as const;
    params.set('tab', tabMap[query.subtab || 'featured']);
  }
  params.set('lang', lang);
  if (query.pool && query.pool !== 'selected') params.set('pool', query.pool);
  const effectiveDigest = query.digest || (query.timeframe === '24h' ? 'today_new' : null);
  if (effectiveDigest) params.set('digest', effectiveDigest);
  if (query.timeframe && query.timeframe !== 'all' && effectiveDigest !== 'today_new') {
    params.set('timeframe', query.timeframe);
  }
  if (query.kind && query.kind !== 'all') params.set('opportunity_type', query.kind);
  if (query.v3Category) params.set('category', query.v3Category);
  if (query.v3Chains && query.v3Chains.length > 0) {
    params.set('chains', query.v3Chains.join(','));
  } else if (query.chain && query.chain !== 'all') {
    params.set('ecosystem', query.chain);
  }
  if (query.sector && query.sector !== 'all') params.set('sector', query.sector);
  const effectiveQuickView = query.quickView || (query.sector === 'gamefi' ? 'gamefi' : undefined);
  if (effectiveQuickView && !query.v3Category) params.set('quick_view', effectiveQuickView);
  if (query.v3Stages && query.v3Stages.length > 0) params.set('stage', query.v3Stages.join(','));
  if (query.v3Mechanism) params.set('mechanism', '1');
  if (query.v3EarlyMeme) params.set('early_meme', '1');
  if (query.v3HasFunding) params.set('has_funding', '1');
  if (query.v3SignalSources && query.v3SignalSources.length > 0) params.set('signal_source', query.v3SignalSources.join(','));
  if (query.v3Ratings && query.v3Ratings.length > 0) params.set('rating', query.v3Ratings.join(','));
  if (query.v3Risks && query.v3Risks.length > 0) params.set('risk', query.v3Risks.join(','));
  if (query.v3FirstObservedDays) params.set('first_observed_days', String(query.v3FirstObservedDays));
  if (query.v3Access) params.set('access', query.v3Access);
  if (query.v3IncludeUnknown) params.set('include_unknown', '1');
  if (query.excludeSybil) params.set('exclude_sybil', '1');
  if (query.urgent48h) params.set('urgent_48h', '1');
  if (query.early1k) params.set('early_1k', '1');
  if (query.minSmart && query.minSmart > 0) params.set('min_smart', String(query.minSmart));
  if (query.endorsement && query.endorsement !== 'all') params.set('endorsement', query.endorsement);
  if (query.cost && query.cost !== 'all') params.set('cost_tier', query.cost);
  if (query.v3Sort) {
    params.set('sort', query.v3Sort);
  } else if (query.sort) {
    const sortMap: Record<string, string> = {
      score: 'score',
      resonance: 'hot',
      growth: 'growth',
      window: 'latest',
      latest: 'latest',
      newest: 'newest',
      playing_now: 'playing_now',
    };
    params.set('sort', sortMap[query.sort] || 'score');
  }
  if (query.showSkipped) params.set('skipped', '1');
  if (query.inboxMode) params.set('inbox_mode', query.inboxMode);
  else if (query.unreadOnly) params.set('unread_only', '1');
  if (query.preLaunchOnly === true) params.set('pre_launch_only', '1');
  else if (query.preLaunchOnly === false) params.set('pre_launch_only', '0');
  if (query.q) params.set('q', query.q);
  if (typeof query.offset === 'number' && query.offset > 0) params.set('offset', String(query.offset));
  if (typeof query.limit === 'number' && query.limit > 0) params.set('limit', String(query.limit));
  return `discover:${params.toString()}`;
}
