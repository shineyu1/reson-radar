/**
 * Reson V3 — First-Class NFT, Mechanism & Early Meme Category Detectors (`<= 140` lines).
 * Pure zero-dependency SSOT so `personal-plans.ts` stays strictly `<= 400` lines.
 */

import { isNonProtocolEntityKind, isPersonalOrNonPlayableAccount } from './entity-purity-guard.js';

export interface V3CategoryInput {
  handle?: string | null;
  display_name?: string | null;
  website_url?: string | null;
  sector_narrative?: string | null;
  mechanism_type?: string | null;
  sub_narrative?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  why_worth_zh?: string | null;
  why_worth_en?: string | null;
  how_to_play_zh?: string | null;
  how_to_play_en?: string | null;
  bio?: string | null;
  entity_kind?: string | null;
  is_independent_launchpad?: number | boolean | null;
}

export const EXPLICIT_NFT_SECTORS = new Set([
  'nft', 'nfts', 'pfp', 'ordinals', 'inscriptions', 'collectibles', 'nft_marketplace', 'nft_launchpad',
]);

const NFT_POSITIVE_RE =
  /\b(?:nft|nfts|erc-?721|erc-?1155|pfp|free\s*mint\s*nft|nft\s*(?:mint|collection|drop|marketplace|launchpad|pass|whitelist)|ordinals?\s*(?:nft|collection|mint)|digital\s*collectibles?|art\s*collection|generative\s*art)\b|NFT\s*(?:合集|铸造|发售|白单|通行证|头像|藏品|市场|发射台|发射平台)|免费铸造\s*NFT|数字藏品|头像\s*NFT|链上藏品/i;

const NFT_EXCLUDE_RE =
  /\b(?:perp(?:etual)?\s*dex|order\s*book|stablecoin|lending\s*protocol|borrowing\s*protocol|yield\s*aggregator|prediction\s*market)\b|永续合约|稳定币协议|借贷协议|预测市场/i;

const MECHANISM_POSITIVE_RE =
  /\b(?:ponzi|flywheel|ve\(?3,\s*3\)?|rebasing|rebase|ohm\s*fork|bonding\s*curve|game\s*theory|tax\s*token|reflection|burn[\s-]*to[\s-]*earn|staking\s*flywheel|protocol[\s-]*owned\s*liquidity|mechanism\s*play|tokenomics\s*game)\b|机制盘|飞轮|博弈盘|旁氏|分红盘|复利盘|税率机制|销毁通缩|ve\(3,\s*3\)|三盘联动|联合曲线机制/i;

const EARLY_MEME_POSITIVE_RE =
  /\b(?:memecoin|meme\s*coin|meme\s*token|early\s*meme|community\s*meme|fair\s*mint\s*meme|culture\s*coin|dog\s*coin|cat\s*coin|frog\s*coin)\b|早期\s*Meme|迷因币|模因币|梗币|社区土狗|文化币|纯\s*Meme/i;

export function isNftSectorCore(
  input: V3CategoryInput,
  isMemeLaunchpadFn: (inp: V3CategoryInput) => boolean,
): boolean {
  if (isNonProtocolEntityKind(input.entity_kind) || isPersonalOrNonPlayableAccount(input)) return false;
  const rawSector = String(input.sector_narrative || '').trim().toLowerCase();
  if (EXPLICIT_NFT_SECTORS.has(rawSector)) return true;
  if (isMemeLaunchpadFn(input)) return false;

  const text = [
    input.sector_narrative,
    input.sub_narrative,
    input.mechanism_type,
    input.one_liner_zh,
    input.one_liner_en,
    input.how_to_play_zh,
    input.how_to_play_en,
  ]
    .filter(Boolean)
    .join(' ');
  if (!text.trim()) return false;
  if (NFT_EXCLUDE_RE.test(text) && !/\bnft\b|藏品|头像/i.test(rawSector)) return false;
  return NFT_POSITIVE_RE.test(text);
}

export function isMechanismProject(input: V3CategoryInput): boolean {
  if (isNonProtocolEntityKind(input.entity_kind)) return false;
  const mech = String(input.mechanism_type || '').trim().toLowerCase();
  if (['flywheel', 've33', 'ponzi_game', 'rebasing', 'tax_dividend', 'mechanism_play'].includes(mech)) {
    return true;
  }
  const text = [
    input.mechanism_type,
    input.sector_narrative,
    input.sub_narrative,
    input.one_liner_zh,
    input.one_liner_en,
    input.how_to_play_zh,
    input.why_worth_zh,
  ]
    .filter(Boolean)
    .join(' ');
  return Boolean(text.trim() && MECHANISM_POSITIVE_RE.test(text));
}

export function isEarlyMemeProject(
  input: V3CategoryInput,
  isMemeLaunchpadFn?: (inp: V3CategoryInput) => boolean,
): boolean {
  if (isNonProtocolEntityKind(input.entity_kind)) return false;
  if (isMemeLaunchpadFn && isMemeLaunchpadFn(input)) return false;
  if (Number(input.is_independent_launchpad) === 1 || input.is_independent_launchpad === true) return false;
  const rawSector = String(input.sector_narrative || '').trim().toLowerCase();
  if (rawSector === 'early_meme' || rawSector === 'meme' || rawSector === 'memecoin') return true;
  const text = [
    input.sector_narrative,
    input.sub_narrative,
    input.mechanism_type,
    input.one_liner_zh,
    input.one_liner_en,
  ]
    .filter(Boolean)
    .join(' ');
  return Boolean(text.trim() && EARLY_MEME_POSITIVE_RE.test(text));
}
