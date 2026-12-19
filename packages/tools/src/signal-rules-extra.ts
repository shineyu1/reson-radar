import { normHandle } from './types.js';

const KAITO_ATTENTION_TRAP_RE =
  /\b(kaito\s*(?:capital|studio|launchpad|katalyst)?|mindshare|yaps?\b|leaderboard\s*campaign)\b|注意力驱动|嘴撸|排行榜刷屏/i;
const HIGH_FDV_UNLOCK_TRAP_RE =
  /\b(high\s*fdv|low\s*float|cliff\s*unlock|aggressive\s*(?:fdv|valuation)|overvalued|73%|below\s*ico|underwater|negative\s*ev|vc\s*dump)\b|高\s*fdv|低流通|激进估值|大额解锁|悬崖解锁|破发风险|无真实用户|无真实\s*tvl|反撸/i;

export function detectValuationTrapRisk(
  d: Record<string, unknown> = {},
  sig: { contextSnippets?: string[] } = {},
  extraText = ''
) {
  const blob = [d.one_liner, d.why_worth, d.how_to_play, d.risk_note, d.reason, ...(sig.contextSnippets || []), extraText]
    .filter(Boolean)
    .join(' ');
  const isKaitoAttention = KAITO_ATTENTION_TRAP_RE.test(blob);
  const hasHighFdvFlag = HIGH_FDV_UNLOCK_TRAP_RE.test(blob);
  const hasFundamentals =
    /\b(tvl|revenue|audit|audited|mainnet\s*tvl|curve|founder|real\s*users|protocol\s*revenue)\b|真实\s*tvl|真实收入|真实用户|已审计|头部创始/i.test(blob) &&
    !/无真实\s*tvl|无真实用户|无基本面|no\s*real\s*(?:users|tvl)/i.test(blob);
  return {
    isKaitoAttention,
    hasHighFdvFlag,
    hasFundamentals,
    isHighRiskValuationTrap: (isKaitoAttention && !hasFundamentals) || (hasHighFdvFlag && !hasFundamentals),
  };
}

const INSTITUTIONAL_WAKE_TYPES = new Set([
  'chain_official',
  'vc_fund',
  'founder_builder',
  'launchpad_exchange',
]);

export interface EndorserLite {
  handle?: string;
  entity_handle?: string;
  name?: string;
  entity_type?: string;
  tier?: string;
  cluster_tag?: string;
}

export function shouldWakeFromIncubating(params: {
  totalScore?: number;
  signalCount?: number;
  endorsers?: EndorserLite[];
  hasActionTweet?: boolean;
}) {
  const list = (params.endorsers || []).filter(Boolean);
  const score = Number(params.totalScore || 0);
  const sigCnt = Number(params.signalCount || 0);

  for (const e of list) {
    const et = String(e.entity_type || 'community_hunter').trim().toLowerCase();
    const tier = String(e.tier || 'B').trim().toUpperCase();
    if (tier === 'S' && INSTITUTIONAL_WAKE_TYPES.has(et)) {
      return {
        wake: true,
        wakeReason: 's_tier_institutional_endorsement',
        trigger: { handle: normHandle(e.handle || e.entity_handle || ''), entity_type: et, tier },
      };
    }
  }
  if (params.hasActionTweet) return { wake: true, wakeReason: 'action_tweet' };

  const sensorHandles = new Set<string>();
  const nonSensorHandles = new Set<string>();
  let nonSensorSACount = 0;
  let institutionalCount = 0;

  for (const e of list) {
    const eh = normHandle(e.handle || e.entity_handle || e.name || '');
    const et = String(e.entity_type || 'community_hunter').trim().toLowerCase();
    const tier = String(e.tier || 'B').trim().toUpperCase();
    const key = eh || `${et}_${tier}_${sensorHandles.size + nonSensorHandles.size}`;
    if (et === 'sensor') sensorHandles.add(key);
    else {
      nonSensorHandles.add(key);
      if (tier === 'S' || tier === 'A') nonSensorSACount++;
      if (INSTITUTIONAL_WAKE_TYPES.has(et)) institutionalCount++;
    }
  }

  if (sensorHandles.size === 1 && nonSensorHandles.size === 0 && institutionalCount === 0 && nonSensorSACount === 0 && score < 6) {
    return { wake: false, wakeReason: 'single_sensor_hold' };
  }
  if (sensorHandles.size >= 2) return { wake: true, wakeReason: 'multi_sensor_consensus' };
  if (score >= 6) return { wake: true, wakeReason: 'score_threshold' };
  if (nonSensorSACount >= 1) return { wake: true, wakeReason: 'core_sa_endorsement' };
  if (nonSensorHandles.size >= 2 || (nonSensorHandles.size >= 1 && sensorHandles.size >= 1) || (sigCnt >= 2 && sensorHandles.size !== 1)) {
    return { wake: true, wakeReason: 'multi_signal_consensus' };
  }
  return { wake: false, wakeReason: 'below_threshold' };
}

export function evaluateAntiFalseRejectGuardrail(params: {
  endorsers?: EndorserLite[];
  distinctClusters?: number | Set<string> | string[] | null;
  isPhishing?: boolean;
}) {
  if (params.isPhishing) {
    return { protected: false, reason: 'confirmed_phishing_no_bypass', riskNote: '' };
  }
  const list = (params.endorsers || []).filter(Boolean);
  const hasTopOfficial = list.some((e) => {
    const et = String(e.entity_type || '').trim().toLowerCase();
    const tier = String(e.tier || '').trim().toUpperCase();
    return tier === 'S' && (et === 'chain_official' || et === 'launchpad_exchange');
  });

  const handles = new Set<string>();
  const clusters = new Set<string>();
  for (const e of list) {
    const h = normHandle(e.handle || e.entity_handle || e.name || '');
    if (h) handles.add(h);
    if (e.entity_type) clusters.add(String(e.entity_type).toLowerCase());
    if (e.cluster_tag) clusters.add(String(e.cluster_tag).toLowerCase());
  }
  let clusterCount = clusters.size;
  if (typeof params.distinctClusters === 'number') clusterCount = Math.max(clusterCount, params.distinctClusters);
  else if (params.distinctClusters instanceof Set) clusterCount = Math.max(clusterCount, params.distinctClusters.size);
  else if (Array.isArray(params.distinctClusters)) clusterCount = Math.max(clusterCount, params.distinctClusters.length);

  const totalEntities = handles.size || list.length;
  if (hasTopOfficial || totalEntities >= 5) {
    return {
      protected: true,
      reason: hasTopOfficial ? 's_tier_official_endorsement' : 'multi_cluster_active_endorsers',
      recommendedPool: 'observation' as const,
      recommendedGrade: 'B' as const,
      riskNote: `高权背书免误杀保护(${hasTopOfficial ? 'S级官方直接背书' : `${totalEntities}实体/${clusterCount}圈层`})，降入观察区复核`,
    };
  }
  return { protected: false, reason: 'no_guardrail_trigger', riskNote: '' };
}
