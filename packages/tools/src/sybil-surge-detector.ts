/**
 * Anti-Sybil Follower Surge Detector (`< 190L`).
 * Pure deterministic engine distinguishing organic viral breakouts (e.g. smart-backed surges)
 * from script / task-farm / invite-code-spam follower inflation.
 */

export type SybilSurgeStatus = 'organic' | 'watch' | 'suspected_farm';

export interface FollowerBioSampleItem {
  handle?: string;
  bio?: string;
  followers?: number;
  following?: number;
  hasAvatar?: boolean;
}

export interface SybilSurgeInput {
  followersFirstSeen?: number | null;
  followersNow?: number | null;
  followers24hDelta?: number | null;
  followers24hPct?: number | null;
  smartEndorserCount?: number | null;
  botRatio?: number | null;
  followerBiosSample?: FollowerBioSampleItem[];
}

export interface SybilSurgeResult {
  sybilStatus: SybilSurgeStatus;
  sybilConfidence: number;
  sybilReasonZh: string;
  sybilReasonEn: string;
  surgingPenaltyMultiplier: number;
}

const AGRAM_CODE_RE = /\bAGRAM-[A-Z0-9]{3,16}\b/i;
const VERIFY_PHRASE_RE =
  /\b(?:verifying\s+my(?:\s+(?:account|wallet|profile|identity|x|twitter))?|verify(?:ing)?\s+(?:code|key|handle)|invite\s*code\s*[:#]?\s*[A-Z0-9-]{4,12}|claim(?:ing)?\s+my\s+airdrop)\b/i;
const SHORT_ALNUM_CODE_RE = /\b[A-Z0-9]{4,6}\b/g;
const GIVEAWAY_BOT_RE =
  /\b(?:giveaway|airdrop\s*hunter|retweet\s*bot|follow\s*back|f4f|rt\s*(?:&|and)\s*follow|dm\s+for\s+promo|crypto\s*giveaway)\b|互关|互粉|抽奖号|撸毛号|任务号/i;

function isVerificationCodeSpamBio(bio: string, followers: number): boolean {
  const clean = String(bio || '').trim();
  if (!clean) return false;
  if (AGRAM_CODE_RE.test(clean) || VERIFY_PHRASE_RE.test(clean)) return true;
  if (followers <= 60 && clean.length <= 48) {
    const stripped = clean.replace(/https?:\/\/\S+/gi, '').trim();
    for (const m of stripped.matchAll(SHORT_ALNUM_CODE_RE)) {
      const tok = m[0];
      if (/[A-Z]/.test(tok) && /\d/.test(tok)) return true;
    }
    if (/^[A-Z0-9]{4,6}$/.test(stripped)) return true;
  }
  return false;
}

export function evaluateSybilFollowerSurge(input: SybilSurgeInput = {}): SybilSurgeResult {
  const followersFirstSeen = Math.max(0, Number(input.followersFirstSeen || 0) || 0);
  const followersNow = Math.max(0, Number(input.followersNow || 0) || 0);
  const followers24hDelta = Number.isFinite(Number(input.followers24hDelta)) ? Number(input.followers24hDelta) : 0;
  const followers24hPct = Number.isFinite(Number(input.followers24hPct)) ? Number(input.followers24hPct) : 0;
  const smartCount =
    input.smartEndorserCount !== undefined && input.smartEndorserCount !== null && Number.isFinite(Number(input.smartEndorserCount))
      ? Math.max(0, Math.floor(Number(input.smartEndorserCount)))
      : null;
  const inputBotRatio =
    input.botRatio !== undefined && input.botRatio !== null && Number.isFinite(Number(input.botRatio))
      ? Math.max(0, Math.min(1, Number(input.botRatio)))
      : 0;

  const sample = Array.isArray(input.followerBiosSample) ? input.followerBiosSample : [];
  const sampleSize = sample.length;
  let codeSpamHits = 0;
  let giveawayHits = 0;
  let burnerHits = 0;

  for (const item of sample) {
    const f = Math.max(0, Number(item?.followers || 0) || 0);
    const flw = Math.max(0, Number(item?.following || 0) || 0);
    const bio = String(item?.bio || '');
    if (isVerificationCodeSpamBio(bio, f)) codeSpamHits++;
    if (GIVEAWAY_BOT_RE.test(bio)) giveawayHits++;
    if (f <= 2 || item?.hasAvatar === false || (f <= 10 && flw >= 200)) burnerHits++;
  }

  const codeSpamRatio = sampleSize > 0 ? codeSpamHits / sampleSize : 0;
  const giveawayRatio = sampleSize > 0 ? giveawayHits / sampleSize : 0;
  const burnerRatio = sampleSize > 0 ? burnerHits / sampleSize : 0;
  const effectiveBotRatio = Math.max(inputBotRatio, burnerRatio);

  const growthMultiple = followersFirstSeen > 0 ? followersNow / followersFirstSeen : 0;
  const hasExtremeSurge =
    followersNow >= 2500 && (followers24hPct >= 300 || growthMultiple >= 12);
  const hasModerateSurge =
    followersNow >= 1000 && (followers24hPct >= 150 || growthMultiple >= 6 || followers24hDelta >= 1500);
  const sparseSmart = smartCount !== null && smartCount <= 2;
  const strongSmart = smartCount !== null && smartCount >= 5;

  let score = 0;
  const reasonsZh: string[] = [];
  const reasonsEn: string[] = [];

  if (sampleSize >= 4 && codeSpamRatio >= 0.25) {
    score += 48;
    const pct = Math.round(codeSpamRatio * 100);
    reasonsZh.push(`新粉简介含高比例任务验证/邀请码特征（${pct}%）`);
    reasonsEn.push(`high bio verification/invite-code spam (${pct}%)`);
  } else if (sampleSize >= 4 && codeSpamRatio >= 0.12) {
    score += 26;
    const pct = Math.round(codeSpamRatio * 100);
    reasonsZh.push(`抽样粉丝出现任务验证码特征（${pct}%）`);
    reasonsEn.push(`verification-code bio cluster (${pct}%)`);
  }

  if (sampleSize >= 4 && giveawayRatio >= 0.25) {
    score += 24;
    const pct = Math.round(giveawayRatio * 100);
    reasonsZh.push(`抽样粉丝含较多抽奖/互关机器人（${pct}%）`);
    reasonsEn.push(`giveaway/RT-bot follower cluster (${pct}%)`);
  }

  if ((sampleSize >= 4 && burnerRatio >= 0.45) || inputBotRatio >= 0.45) {
    score += 38;
    const pct = Math.round(effectiveBotRatio * 100);
    reasonsZh.push(`零粉/无头像异常小号占比偏高（${pct}%）`);
    reasonsEn.push(`elevated zero-follower/no-avatar burner ratio (${pct}%)`);
  } else if ((sampleSize >= 4 && burnerRatio >= 0.32) || inputBotRatio >= 0.32) {
    score += 18;
    const pct = Math.round(effectiveBotRatio * 100);
    reasonsZh.push(`异常粉丝占比接近警戒线（${pct}%）`);
    reasonsEn.push(`borderline burner follower ratio (${pct}%)`);
  }

  if (hasExtremeSurge && (sparseSmart || effectiveBotRatio >= 0.45)) {
    score += 42;
    if (smartCount === 0 && followersNow >= 5000) score += 20;
    const surgeDescZh = growthMultiple >= 12 ? `${growthMultiple.toFixed(1)}x 暴涨` : `+${Math.round(followers24hPct)}% 激增`;
    const surgeDescEn = growthMultiple >= 12 ? `${growthMultiple.toFixed(1)}x surge` : `+${Math.round(followers24hPct)}% 24h jump`;
    reasonsZh.push(`粉丝${surgeDescZh}但聪明钱背书稀疏（${smartCount ?? 0} 位）`);
    reasonsEn.push(`extreme follower ${surgeDescEn} with sparse smart backing (${smartCount ?? 0})`);
  } else if (hasExtremeSurge && !strongSmart && effectiveBotRatio >= 0.30) {
    score += 22;
    reasonsZh.push('粉丝增速异常偏快且缺乏强聪明钱共振');
    reasonsEn.push('rapid follower surge lacking strong smart-money resonance');
  } else if (hasModerateSurge && sparseSmart && effectiveBotRatio >= 0.30) {
    score += 20;
    reasonsZh.push('粉丝快速增长且聪明钱覆盖偏低');
    reasonsEn.push('fast follower growth with low smart-account coverage');
  }

  if (strongSmart && effectiveBotRatio < 0.30 && codeSpamRatio < 0.10) {
    score = Math.max(0, score - 18);
  }

  const sybilConfidence = Math.max(0, Math.min(98, Math.round(score)));
  const sybilStatus: SybilSurgeStatus =
    sybilConfidence >= 60 ? 'suspected_farm' : sybilConfidence >= 32 ? 'watch' : 'organic';
  const surgingPenaltyMultiplier =
    sybilStatus === 'suspected_farm' ? 0.38 : sybilStatus === 'watch' ? 0.8 : 1.0;

  const sybilReasonZh =
    reasonsZh.length > 0
      ? reasonsZh.join('；')
      : sybilStatus === 'organic'
        ? '粉丝增长与聪明钱结构自然，未见刷量任务号特征'
        : '存在轻度粉丝异常特征，建议持续观察';
  const sybilReasonEn =
    reasonsEn.length > 0
      ? reasonsEn.join('; ')
      : sybilStatus === 'organic'
        ? 'Organic follower profile with no task-farm signature'
        : 'Mild follower anomaly signals; monitor';

  return { sybilStatus, sybilConfidence, sybilReasonZh, sybilReasonEn, surgingPenaltyMultiplier };
}
