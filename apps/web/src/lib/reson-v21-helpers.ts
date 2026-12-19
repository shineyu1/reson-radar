import { getLocalDayKey } from './calendar-ics';
import type {
  BackingQualitySummary,
  DiscoverDigestMode,
  DiscoverQuery,
  MilestoneItem,
  ProjectDetail,
  ProjectPoolLevel,
  ProjectSummary,
  RejectionCategory,
} from '../types/api';

type AnyRec = Record<string, unknown>;

function toNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function tierLabelFromScore(score: number, wateryCapped: boolean): string {
  if (wateryCapped) return '水号封顶';
  if (score >= 85) return '顶级共振';
  if (score >= 70) return '高成色';
  if (score >= 50) return '稳健关注';
  if (score >= 30) return '早期观察';
  return '弱关注';
}

export function buildBackingSummaryZh(parts: {
  vc_founder_count: number;
  sniper_hunter_count: number;
  builder_bd_count: number;
  watery_count: number;
  cross_circle_count: number;
}): string {
  const segs: string[] = [];
  if (parts.vc_founder_count > 0) segs.push(`${parts.vc_founder_count} VC/联创`);
  if (parts.sniper_hunter_count > 0) segs.push(`${parts.sniper_hunter_count} 狙击手`);
  if (parts.builder_bd_count > 0 && segs.length < 2) segs.push(`${parts.builder_bd_count} Builder/生态`);
  if (segs.length === 0 && parts.watery_count > 0) segs.push(`${parts.watery_count} 广撒网号`);
  return segs.join(' + ');
}

export function adaptBackingQualityFromRaw(raw: AnyRec): BackingQualitySummary | null {
  const endObj = raw.endorsements && typeof raw.endorsements === 'object' ? (raw.endorsements as AnyRec) : null;
  const direct = (endObj?.backing_quality ?? raw.backing_quality) as AnyRec | null | undefined;
  if (direct && typeof direct === 'object') {
    const vcFounder = Math.max(0, Math.round(toNum(direct.vc_founder_count)));
    const sniper = Math.max(0, Math.round(toNum(direct.sniper_hunter_count)));
    const builder = Math.max(0, Math.round(toNum(direct.builder_bd_count)));
    const watery = Math.max(0, Math.round(toNum(direct.watery_count)));
    const cross = Math.max(0, Math.round(toNum(direct.cross_circle_count)));
    const score = clamp(Math.round(toNum(direct.backing_score)), 0, 100);
    const wateryCapped = Boolean(direct.watery_capped) || (watery >= 3 && vcFounder === 0 && sniper === 0 && score <= 45);
    const summaryZh =
      typeof direct.summary_zh === 'string' && direct.summary_zh.trim()
        ? direct.summary_zh.trim()
        : buildBackingSummaryZh({ vc_founder_count: vcFounder, sniper_hunter_count: sniper, builder_bd_count: builder, watery_count: watery, cross_circle_count: cross });
    return {
      backing_score: score,
      tier_label_zh:
        typeof direct.tier_label_zh === 'string' && direct.tier_label_zh.trim()
          ? direct.tier_label_zh.trim()
          : tierLabelFromScore(score, wateryCapped),
      sniper_hunter_count: sniper,
      vc_founder_count: vcFounder,
      builder_bd_count: builder,
      watery_count: watery,
      cross_circle_count: cross,
      summary_zh: summaryZh,
      watery_capped: wateryCapped,
    };
  }

  // Graceful fallback from endorsements.by_type & endorsements.total_weight
  const byType = endObj?.by_type && typeof endObj.by_type === 'object' ? (endObj.by_type as AnyRec) : null;
  const totalWeight = toNum(endObj?.total_weight, 0);
  if (byType || totalWeight > 0) {
    const vcFounder =
      Math.max(0, Math.round(toNum(byType?.vc_fund) + toNum(byType?.vc_angel) + toNum(byType?.founder_builder) + toNum(byType?.vc)));
    const builder =
      Math.max(0, Math.round(toNum(byType?.chain_official) + toNum(byType?.eco_official) + toNum(byType?.launchpad_exchange) + toNum(byType?.builder_bd)));
    const sniper =
      Math.max(0, Math.round(toNum(byType?.sniper_hunter) + toNum(byType?.community_hunter) + toNum(byType?.roaming_hunter) + toNum(byType?.launchpad_scout)));
    const watery = Math.max(0, Math.round(toNum(byType?.watery) + toNum(byType?.sensor)));
    const circleList = Array.isArray(endObj?.circle_labels_zh) ? endObj.circle_labels_zh : [];
    const cross = Math.max(circleList.length, (vcFounder > 0 ? 1 : 0) + (sniper > 0 ? 1 : 0) + (builder > 0 ? 1 : 0));
    const rawScore = totalWeight > 0
      ? Math.round(Math.min(100, 22 + totalWeight * 11 + cross * 6))
      : Math.round(Math.min(100, 18 + vcFounder * 18 + sniper * 14 + builder * 10 + cross * 5));
    const wateryCapped = watery > 0 && vcFounder === 0 && sniper === 0;
    const score = wateryCapped ? Math.min(rawScore, 42) : clamp(rawScore, 0, 100);
    if (vcFounder + builder + sniper + watery === 0 && totalWeight <= 0) return null;
    return {
      backing_score: score,
      tier_label_zh: tierLabelFromScore(score, wateryCapped),
      sniper_hunter_count: sniper,
      vc_founder_count: vcFounder,
      builder_bd_count: builder,
      watery_count: watery,
      cross_circle_count: cross,
      summary_zh: buildBackingSummaryZh({ vc_founder_count: vcFounder, sniper_hunter_count: sniper, builder_bd_count: builder, watery_count: watery, cross_circle_count: cross }),
      watery_capped: wateryCapped,
    };
  }
  return null;
}

export function resolveBackingQuality(
  item?: ProjectSummary | null,
  detail?: ProjectDetail | null,
): BackingQualitySummary | null {
  const existing = detail?.backing_quality || item?.backing_quality;
  if (existing) return existing;

  const sb = detail?.smart_backing;
  const rc = sb?.role_counts;
  const gc = sb?.grouped_counts;
  const sc = detail?.smart_circle || item?.smart_circle;
  const dewatered = detail?.endorsements_dewatered;

  const vcFounder = rc
    ? (rc.vc_fund || 0) + (rc.founder_builder || 0)
    : gc
      ? gc.vc_count || 0
      : sc?.institutional_count ?? sc?.top_tier_count ?? 0;
  const builder = rc
    ? (rc.chain_official || 0) + (rc.launchpad_exchange || 0)
    : gc
      ? gc.builder_official_count || 0
      : 0;
  const sniper = rc
    ? rc.community_hunter || 0
    : gc
      ? gc.hunter_count || 0
      : Math.max(0, (sc?.total_count || 0) - vcFounder - builder);
  const watery = dewatered?.watery_filtered_count ?? (rc?.sensor || 0);
  const totalCount = sb?.total_count || sc?.total_count || vcFounder + builder + sniper + watery;
  if (totalCount <= 0) return null;

  const circles = sc?.circle_labels_zh?.length || 0;
  const inferredCross = (vcFounder > 0 ? 1 : 0) + (sniper > 0 ? 1 : 0) + (builder > 0 ? 1 : 0);
  const cross = Math.max(circles, inferredCross);
  const wateryCapped = watery > 0 && vcFounder === 0 && sniper === 0;
  const rawScore = Math.round(18 + vcFounder * 17 + sniper * 12 + builder * 10 + cross * 6 - watery * 4);
  const score = wateryCapped ? clamp(rawScore, 15, 42) : clamp(rawScore, 15, 98);

  return {
    backing_score: score,
    tier_label_zh: tierLabelFromScore(score, wateryCapped),
    sniper_hunter_count: sniper,
    vc_founder_count: vcFounder,
    builder_bd_count: builder,
    watery_count: watery,
    cross_circle_count: cross,
    summary_zh: buildBackingSummaryZh({ vc_founder_count: vcFounder, sniper_hunter_count: sniper, builder_bd_count: builder, watery_count: watery, cross_circle_count: cross }),
    watery_capped: wateryCapped,
  };
}

/* --------------------- Module 2: Pool Level, Today & Calendar --------------------- */

export function resolvePoolLevel(item: ProjectSummary, nowMs = Date.now()): ProjectPoolLevel {
  if (item.pool_level === 1 || item.pool_level === 2 || item.pool_level === 3 || item.pool_level === 4) {
    return item.pool_level;
  }
  if (item.pool_tier === 'archived' || item.pool_tier === 'dropped') return 4;
  if (item.pool_tier === 'observation' || item.pool_tier === 'parked') return 1;
  const ms = item.next_milestone;
  if (ms && ms.status !== 'ended') {
    const sMs = ms.starts_at ? Date.parse(ms.starts_at) : NaN;
    const eMs = ms.ends_at ? Date.parse(ms.ends_at) : NaN;
    const isOngoing = ms.status === 'ongoing' || ms.status === 'live' || (Number.isFinite(sMs) && sMs <= nowMs && (!Number.isFinite(eMs) || eMs > nowMs));
    const target = Number.isFinite(sMs) && sMs > nowMs ? sMs : Number.isFinite(eMs) && eMs > nowMs ? eMs : NaN;
    const isUrgent48h = Number.isFinite(target) && target - nowMs <= 48 * 3_600_000;
    if (isOngoing || isUrgent48h) return 3;
  }
  if (item.activity_status?.status === 'open') return 3;
  return 2;
}

export function resolveWarWindowBadge(
  item: ProjectSummary,
  nowMs = Date.now(),
): { kind: 'ongoing' | 'urgent_48h'; label: string } | null {
  if (item.locked) return null;
  const ms = item.next_milestone;
  if (ms && ms.status !== 'ended') {
    const sMs = ms.starts_at ? Date.parse(ms.starts_at) : NaN;
    const eMs = ms.ends_at ? Date.parse(ms.ends_at) : NaN;
    if (Number.isFinite(eMs) && eMs <= nowMs) return null;
    const target = Number.isFinite(sMs) && sMs > nowMs ? sMs : Number.isFinite(eMs) && eMs > nowMs ? eMs : NaN;
    if (Number.isFinite(target) && target - nowMs <= 48 * 3_600_000) {
      return { kind: 'urgent_48h', label: '48h急件' };
    }
    if (ms.status === 'ongoing' || ms.status === 'live' || (Number.isFinite(sMs) && sMs <= nowMs)) {
      return { kind: 'ongoing', label: '进行中' };
    }
  }
  if (item.pool_level === 3 || item.activity_status?.status === 'open') {
    return { kind: 'ongoing', label: '进行中' };
  }
  return null;
}

export function buildDiscoverTimeframePatch(
  next: 'all' | '24h' | '3d' | '7d',
): Partial<DiscoverQuery> {
  if (next === '24h') {
    return { timeframe: '24h', digest: 'today_new' };
  }
  return { timeframe: next, digest: null };
}

export function buildDiscoverDigestTogglePatch(
  mode: DiscoverDigestMode,
  currentDigest: DiscoverDigestMode | null | undefined,
): Partial<DiscoverQuery> {
  const turningOff = currentDigest === mode;
  if (mode === 'today_new') {
    return turningOff ? { digest: null, timeframe: 'all' } : { digest: 'today_new', timeframe: '24h' };
  }
  return turningOff ? { digest: null } : { digest: mode, timeframe: 'all' };
}

export function matchCalendarItemOnDay(m: MilestoneItem, selectedDayKey: string): boolean {
  if (!selectedDayKey) return true;
  const startKey = getLocalDayKey(m.starts_at);
  const endKey = getLocalDayKey(m.ends_at);
  const effKey = getLocalDayKey(m.effective_at);
  if (startKey === selectedDayKey || endKey === selectedDayKey || effKey === selectedDayKey) {
    return true;
  }
  if (startKey && endKey && startKey <= selectedDayKey && selectedDayKey <= endKey) {
    return true;
  }
  if ((m.status === 'ongoing' || m.status === 'live') && startKey && !endKey && startKey <= selectedDayKey) {
    const todayKey = getLocalDayKey(new Date().toISOString());
    if (selectedDayKey === todayKey) return true;
  }
  return false;
}

/* --------------------- Module 3: Interception Classification --------------------- */

export const STALE_TGE_FALLBACK_RE = /主代币已完成\s*TGE\s*\/?\s*上线现货流通.*Pre-TGE\s*红线归档/i;

export const REJECTION_CATEGORY_LABELS: Record<RejectionCategory, string> = {
  post_tge_old: '老盘 · 已发币',
  no_retail_reward: '无散户回报',
  non_crypto_noise: '非加密 · 噪音',
  inactive_stale: '停更 · 低活',
  risk_sybil_shell: '改名 · 风险',
};

const VALID_REJECTION_CATEGORIES = new Set<RejectionCategory>([
  'non_crypto_noise',
  'no_retail_reward',
  'inactive_stale',
  'post_tge_old',
  'risk_sybil_shell',
]);

export function classifyInterception(item: ProjectSummary): {
  category: RejectionCategory;
  categoryLabelZh: string;
  reasonText: string;
  subtitleText: string;
} {
  const rawGate = (item.gate_reason || '').trim();
  const rawIntercept = (item.intercept_reason || '').trim();
  const rawReject = (item.reject_reason || '').trim();
  const rawPoolReason = (item.pool_reason || '').trim();
  const safePoolReason = STALE_TGE_FALLBACK_RE.test(rawPoolReason) ? '' : rawPoolReason;
  const rawMem = (item.memory_summary_zh || '').trim();
  const rawOne = (item.one_liner_zh || '').trim();

  const reasonText =
    rawGate ||
    rawIntercept ||
    rawReject ||
    safePoolReason ||
    rawMem ||
    rawOne ||
    '未记录具体拦截说明，点击右侧查看完整档案';

  let category: RejectionCategory;
  if (item.rejection_category && VALID_REJECTION_CATEGORIES.has(item.rejection_category)) {
    category = item.rejection_category;
  } else {
    const hay = `${rawGate} ${rawIntercept} ${rawReject} ${safePoolReason} ${rawMem} ${rawOne}`;
    if (/买壳|改名|刷粉|风险|诈骗|钓鱼|scam|sybil|高危|女巫/i.test(hay)) {
      category = 'risk_sybil_shell';
    } else if (/停更|不活跃|沉默|低活|过期|长期未更|dormant|inactive|stale/i.test(hay)) {
      category = 'inactive_stale';
    } else if (/非加密|圈外|个人号|媒体|新闻|kol|噪音|水贴|广告|纯宣传|meme娱乐|non_crypto/i.test(hay)) {
      category = 'non_crypto_noise';
    } else if (/无散户回报|无回报|无激励|无空投|纯工具|企业服务|to\s*b|no_retail/i.test(hay)) {
      category = 'no_retail_reward';
    } else if (/老币|老盘|已发币|old_protocol|主代币|tge|上线现货|post_tge|成熟协议/i.test(hay)) {
      category = 'post_tge_old';
    } else if (STALE_TGE_FALLBACK_RE.test(rawPoolReason)) {
      category = 'no_retail_reward';
    } else {
      category = 'no_retail_reward';
    }
  }

  const categoryLabelZh =
    (item.rejection_category_label_zh || '').trim() || REJECTION_CATEGORY_LABELS[category];

  const subtitleText =
    category === 'post_tge_old'
      ? reasonText
      : STALE_TGE_FALLBACK_RE.test(reasonText)
        ? `${categoryLabelZh} · 已按前置风控规则拦截归档`
        : reasonText;

  return { category, categoryLabelZh, reasonText, subtitleText };
}
