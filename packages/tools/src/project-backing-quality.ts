/**
 * Reson V2.1 — Project Backing Quality Synthesis (`project-backing-quality.ts`).
 * Extracted from `watcher-quality.ts` and re-exported so every module stays <= 400 lines.
 */

export interface BackingQualityEndorserInput {
  handle: string;
  entityType?: string;
  roleAxis?: string;
  socialCircle?: string;
  hygieneTier?: string;
  web3Purity?: number | null;
  watcherQualityScore?: number | null;
  followingCount?: number | null;
}

export interface ProjectBackingQualityDto {
  backing_score: number;
  tier_label_zh: string;
  sniper_hunter_count: number;
  vc_founder_count: number;
  builder_bd_count: number;
  watery_count: number;
  cross_circle_count: number;
  summary_zh: string;
}

const CIRCLE_DECAY = [1.0, 0.5, 0.25, 0.1] as const;

export function computeProjectBackingQuality(
  endorsers: ReadonlyArray<BackingQualityEndorserInput>,
): ProjectBackingQualityDto {
  const clean = endorsers.filter((e) => Number(e.web3Purity ?? 1) !== 0);
  if (clean.length === 0) {
    return {
      backing_score: 0,
      tier_label_zh: '暂无有效背书',
      sniper_hunter_count: 0,
      vc_founder_count: 0,
      builder_bd_count: 0,
      watery_count: 0,
      cross_circle_count: 0,
      summary_zh: '暂无纯正 Web3 关注人背书',
    };
  }

  let sniperHunterCount = 0;
  let vcFounderCount = 0;
  let builderBdCount = 0;
  let wateryCount = 0;
  const circles = new Set<string>();
  const nonWateryByCircle = new Map<string, BackingQualityEndorserInput[]>();

  for (const e of clean) {
    const hyg = String(e.hygieneTier || 'normal').toLowerCase();
    const role = String(e.roleAxis || '').toLowerCase();
    const et = String(e.entityType || 'community_hunter').toLowerCase();
    const following = Number(e.followingCount || 0);
    const isWatery = hyg === 'watery' || following > 7500;
    if (isWatery) {
      wateryCount += 1;
      continue;
    }

    const isVcOrOfficial =
      role === 'vc_angel' || role === 'eco_official' || et === 'vc_fund' || et === 'chain_official';
    const isBuilderOrBd =
      role === 'founder_builder' || role === 'launchpad_scout' || et === 'founder_builder' || et === 'launchpad_exchange';
    const isSniper = hyg === 'sniper' || (following > 0 && following < 600);

    if (isVcOrOfficial) vcFounderCount += 1;
    else if (isBuilderOrBd) builderBdCount += 1;
    else if (isSniper) sniperHunterCount += 1;

    const circle = String(e.socialCircle || et || 'en_ct_alpha').trim().toLowerCase() || 'en_ct_alpha';
    circles.add(circle);
    const list = nonWateryByCircle.get(circle) ?? [];
    list.push(e);
    nonWateryByCircle.set(circle, list);
  }

  let rawPoints = 0;
  for (const list of nonWateryByCircle.values()) {
    list.sort((a, b) => Number(b.watcherQualityScore || 50) - Number(a.watcherQualityScore || 50));
    for (let i = 0; i < list.length; i += 1) {
      const e = list[i]!;
      const decay = CIRCLE_DECAY[Math.min(i, CIRCLE_DECAY.length - 1)]!;
      const q = Math.max(15, Math.min(100, Number(e.watcherQualityScore || 50)));
      const role = String(e.roleAxis || '').toLowerCase();
      const et = String(e.entityType || '').toLowerCase();
      const isVcOrOfficial = role === 'vc_angel' || role === 'eco_official' || et === 'vc_fund' || et === 'chain_official';
      const roleMult = isVcOrOfficial ? 1.25 : 1.0;
      rawPoints += (q / 3.4) * roleMult * decay;
    }
  }

  const wateryPts = Math.min(3, wateryCount * 1.0);
  const crossCircleBonus = circles.size >= 3 ? 16 : circles.size === 2 ? 10 : 0;
  const crossRoleBonus =
    vcFounderCount > 0 && (sniperHunterCount > 0 || builderBdCount > 0) ? 10 : 0;

  const backingScore = Math.max(0, Math.min(100, Math.round(rawPoints + wateryPts + crossCircleBonus + crossRoleBonus)));
  const tierLabelZh =
    backingScore >= 75
      ? '高成色早期共识'
      : backingScore >= 55
        ? '扎实早期背书'
        : backingScore >= 30
          ? '初步观察共识'
          : '浅层关注';

  const parts: string[] = [];
  if (vcFounderCount > 0) parts.push(`${vcFounderCount} 位VC/联创`);
  if (sniperHunterCount > 0) parts.push(`${sniperHunterCount} 位惜关猎手`);
  if (builderBdCount > 0) parts.push(`${builderBdCount} 位Builder/BD`);
  if (parts.length === 0 && clean.length > wateryCount) {
    parts.push(`${clean.length - wateryCount} 位Web3关注人`);
  }
  const suffix = circles.size >= 2 ? '跨圈关注' : '关注';
  const summaryZh = parts.length > 0 ? `${parts.join(' + ')}${suffix}` : `${wateryCount} 位广撒网号关注`;

  return {
    backing_score: backingScore,
    tier_label_zh: tierLabelZh,
    sniper_hunter_count: sniperHunterCount,
    vc_founder_count: vcFounderCount,
    builder_bd_count: builderBdCount,
    watery_count: wateryCount,
    cross_circle_count: circles.size,
    summary_zh: summaryZh,
  };
}
