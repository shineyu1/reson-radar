/**
 * Reson V3 — Structured Participation 3-Piece Profile & Opportunity Focus SSOT (`<= 200` lines).
 * Strictly factual & anti-hallucination:
 * - Derives `access_status`, `effort_level`, `hard_limits_zh`, and `opportunity_focus_tag`
 *   ONLY from verified source copy, active campaign, and veto badges.
 * - Whenever source text does not explicitly disclose access, effort, or limits,
 *   explicitly returns `'unknown'` / `'未公布'` (NEVER fabricates "无限制" or "公开可参与").
 */

import type { DatabaseSync } from 'node:sqlite';
import { classifyProjectSector, type LaunchTimingStatus } from '@reson/core';
import type { ProjectCampaignRow } from './project-campaigns.js';
import type { ProjectRow } from './project-types.js';
import { safeJsonParse } from './tracking-export.js';

export type ParticipationAccessStatus = 'public_open' | 'gated' | 'restricted' | 'unknown';
export type ParticipationEffortLevel = 'instant' | 'short_term' | 'long_grind' | 'unknown';
export type OpportunityFocusTag = 'new_launchpad_open' | 'early_watch' | 'post_tge_archive' | 'routine';

export interface V3ParticipationProfileDto {
  access_status: ParticipationAccessStatus;
  access_label_zh: string;
  effort_level: ParticipationEffortLevel;
  effort_label_zh: string;
  hard_limits_zh: string;
  opportunity_focus_tag: OpportunityFocusTag;
  opportunity_focus_label_zh: string;
}

const RESTRICTED_RE =
  /仅限\s*KOL|KOL\s*定向|定向内测|机构\s*KYB|仅限机构|内部测试|仅受邀|邀请码专属|\b(?:kol[\s-]*only|invite[\s-]*only|private\s+beta|institutional\s+only|kyb\s+only)\b/i;

const GATED_RE =
  /白名单|抽白|白单|等待名单|候补名单|邮箱候补|邮箱等待|需持(?:有|仓)|NFT\s*持有者|持币门槛|质押门槛|贴纸(?:创作)?挑战|视频(?:创作)?挑战|创作者?挑战|征文挑战|\b(?:whitelist|waitlist|holder[\s-]*only|gated|raffle|sticker\s+challenge|video\s+challenge|creator\s+challenge)\b/i;

const HISTORICAL_ELIGIBILITY_RE =
  /期间[^。，\n]{0,24}(?:交易过|交互过|持有过|参与过)|历史(?:交易|交互|快照)(?:资格|用户|钱包)|已快照|快照资格|老用户专属|仅限[^。，\n]{0,16}(?:持有者|交易者|老用户|合格钱包)|\b(?:snapshot\s+eligib|past\s+traders?|retroactive\s+claim|eligible\s+wallets?)\b/i;

const PUBLIC_OPEN_RE =
  /公开(?:可参与|开放|发币|交易|铸造|公测)|零门槛|无需(?:白单|白名单|邀请码|许可)|所有人可(?:参与|交易|发币)|自由(?:发币|创建|交易)|直接(?:交易|发币|交互|参与)|站内直接交易|现货(?:已)?上线|主网已(?:正式)?上线|\b(?:public\s+(?:launch|open|access|mint|trading|beta)|open\s+to\s+all|permissionless|no\s+whitelist|mainnet\s+(?:is\s+)?(?:now\s+)?live)\b/i;

const LONG_GRIND_RE =
  /长期(?:积分|打卡|任务|交互)|积分赛|积分挖矿|每日(?:签到|打卡|任务)|刷分|周榜|赛季(?:积分|任务)|\b(?:points?\s+(?:farming|sprint|program|season)|daily\s+check-?in|long-?term\s+grind|leaderboard\s+season)\b/i;

const SHORT_TERM_RE =
  /限时\s*\d+\s*天|测试网(?:窗口|阶段|迁移)|迁移测试窗口|\d+\s*天内|短期(?:窗口|冲刺|挑战)|\b(?:migration\s+window|testnet\s+window|\d+-?day\s+window)\b/i;

const INSTANT_EFFORT_RE =
  /一键(?:发币|创建|铸造|交易)|秒级|几分钟|直接(?:交易|买卖|发币|铸造|领取|抢购)|站内直接交易|现货(?:交易|上线)|FCFS|先到先得|开盘交易|\b(?:instant|one-?click|fcfs|spot\s+trading|direct\s+trade|mint\s+now)\b/i;

export function deriveV3ParticipationProfile(input: {
  row: ProjectRow;
  activeCampaign?: ProjectCampaignRow | null;
  timingStatus: LaunchTimingStatus;
  isLaunchpad: boolean;
  nowMs?: number;
}): V3ParticipationProfileDto {
  const { row, activeCampaign, timingStatus, isLaunchpad } = input;
  const nowMs = input.nowMs ?? Date.now();
  const veto = safeJsonParse<Record<string, unknown>>(row.veto_badges_json, {});
  const blob = [
    row.one_liner_zh,
    row.one_liner_en,
    row.how_to_play_zh,
    row.how_to_play_en,
    row.entry_play_tag_zh,
    row.window_text_zh,
    row.risk_note_zh,
    row.campaign_phase_zh,
    row.campaign_summary_zh,
    activeCampaign?.title_zh,
    activeCampaign?.eligibility_zh,
    activeCampaign?.quota_text_zh,
  ]
    .filter(Boolean)
    .join(' ');

  // 1. Access status (public vs gated vs restricted vs unknown)
  let accessStatus: ParticipationAccessStatus = 'unknown';
  if (RESTRICTED_RE.test(blob) || veto.invite_only === 'yes' || veto.kol_only === 'yes') {
    accessStatus = 'restricted';
  } else if (
    GATED_RE.test(blob) ||
    HISTORICAL_ELIGIBILITY_RE.test(blob) ||
    veto.whitelist === 'yes' ||
    veto.nft_required === 'yes' ||
    String(activeCampaign?.campaign_kind || '').toLowerCase() === 'whitelist'
  ) {
    accessStatus = 'gated';
  } else if (
    PUBLIC_OPEN_RE.test(blob) ||
    ((timingStatus === 'live_open' || timingStatus === 'post_tge') &&
      Boolean(row.website_url && /^https?:\/\//i.test(row.website_url)))
  ) {
    accessStatus = 'public_open';
  }

  const accessLabelMap: Record<ParticipationAccessStatus, string> = {
    public_open: '公开可参与',
    gated: '需白单/持仓/候补',
    restricted: '仅限 KOL/定向内测',
    unknown: '未公布',
  };

  // 2. Effort level (instant vs short_term vs long_grind vs unknown)
  let effortLevel: ParticipationEffortLevel = 'unknown';
  if (LONG_GRIND_RE.test(blob) || String(activeCampaign?.campaign_kind || '').toLowerCase() === 'points_sprint') {
    effortLevel = 'long_grind';
  } else if (SHORT_TERM_RE.test(blob) || String(activeCampaign?.campaign_kind || '').toLowerCase() === 'testnet_sprint') {
    effortLevel = 'short_term';
  } else if (
    INSTANT_EFFORT_RE.test(blob) ||
    timingStatus === 'post_tge' ||
    (isLaunchpad && timingStatus === 'live_open')
  ) {
    effortLevel = 'instant';
  }

  const effortLabelMap: Record<ParticipationEffortLevel, string> = {
    instant: '一次性/几分钟',
    short_term: '短期几天',
    long_grind: '长期打卡',
    unknown: '未公布',
  };

  // 3. Explicit hard limits ONLY — NEVER fabricate "无限制" when absent
  const limits: string[] = [];
  if (/\bkyc\b|实名认证|身份认证/i.test(blob) || veto.kyc === 'yes') limits.push('需 KYC');
  if (/地区限制|美区限制|限制地区|\b(?:geo-?blocked|us\s+excluded|restricted\s+jurisdictions?|region\s+restricted)\b/i.test(blob)) {
    limits.push('地区限制');
  }
  if (/锁仓|锁定\s*\d+|必须质押|\b(?:lock-?up|vesting\s+lock|staking\s+required)\b/i.test(blob)) {
    limits.push('需锁仓/质押');
  }
  if (/特定钱包|仅支持\s*[A-Za-z0-9]+\s*钱包|\b(?:specific\s+wallet)\b/i.test(blob)) {
    limits.push('需特定钱包');
  }
  const quotaText = String(activeCampaign?.quota_text_zh || '').trim();
  const hasExplicitQuota =
    (quotaText && !/名额未知|未知|unknown|tbd/i.test(quotaText)) ||
    /限\s*\d+\s*(?:名|人|枚|个|份)|每钱包上限|\b(?:cap(?:ped)?\s+at|max\s+\d+\s+per\s+wallet|limited\s+slots?)\b/i.test(blob);
  if (hasExplicitQuota) limits.push(quotaText && !/名额未知|未知/i.test(quotaText) ? `名额：${quotaText.slice(0, 24)}` : '名额上限');
  if (/需入金|最低入金|保证金|\b(?:min(?:imum)?\s+deposit|capital\s+required)\b/i.test(blob)) {
    limits.push('需资金门槛');
  }
  if (HISTORICAL_ELIGIBILITY_RE.test(blob)) {
    limits.push('历史快照/资格要求');
  }
  const hardLimitsZh = limits.length > 0 ? limits.join(' · ') : '未公布';

  // 4. Opportunity focus tag (strictly Pre-TGE focused; post_tge auto-archives unless active campaign exists)
  const hasNewOpportunity = Boolean(activeCampaign && Number(activeCampaign.featured_eligible || 0) === 1);
  let opportunityFocusTag: OpportunityFocusTag = 'early_watch';
  if (timingStatus === 'post_tge' && !hasNewOpportunity) {
    opportunityFocusTag = 'post_tge_archive';
  } else if (effortLevel === 'long_grind' || accessStatus === 'restricted') {
    opportunityFocusTag = 'routine';
  } else if (isLaunchpad && (timingStatus === 'live_open' || timingStatus === 'confirmed_pre_launch')) {
    opportunityFocusTag = 'new_launchpad_open';
  } else if (accessStatus === 'gated') {
    opportunityFocusTag = 'routine';
  }

  const focusLabelMap: Record<OpportunityFocusTag, string> = {
    new_launchpad_open: '新发射台/新玩法',
    early_watch: '早期预热',
    post_tge_archive: '已发币归档',
    routine: '常规/待筛',
  };

  return {
    access_status: accessStatus,
    access_label_zh: accessLabelMap[accessStatus],
    effort_level: effortLevel,
    effort_label_zh: effortLabelMap[effortLevel],
    hard_limits_zh: hardLimitsZh,
    opportunity_focus_tag: opportunityFocusTag,
    opportunity_focus_label_zh: focusLabelMap[opportunityFocusTag],
  };
}

/**
 * Formats the 4-line Feishu decision card body for tracked project alerts:
 * ① 项目+链+状态  ② 发生什么变化  ③ 参与门槛+耗时+限制（未公布直标未公布） ④ 直达入口
 */
export function buildFourLineTrackedAlertSummaryZh(input: {
  displayName: string;
  handle: string;
  chainLabel?: string | null;
  statusLabelZh: string;
  changeSummaryZh: string;
  profile?: V3ParticipationProfileDto | null;
  entryUrl?: string | null;
}): string {
  const chain = String(input.chainLabel || '').trim();
  const line1 = `① ${input.displayName || `@${input.handle}`}${chain ? ` (${chain})` : ''} · ${input.statusLabelZh}`;
  const line2 = `② 变化：${String(input.changeSummaryZh || '检测到关键进展更新').trim()}`;
  const p = input.profile;
  const line3 = p
    ? `③ 参与：${p.access_label_zh} ｜ 耗时：${p.effort_label_zh} ｜ 限制：${p.hard_limits_zh}`
    : '③ 参与：未公布 ｜ 耗时：未公布 ｜ 限制：未公布';
  const url = String(input.entryUrl || '').trim();
  const line4 = url ? `④ 入口：${url}` : '④ 入口：详见下方按钮';
  return [line1, line2, line3, line4].join('\n');
}

export function resolveTrackedAlertFourLineSummary(
  intelDb: DatabaseSync | null | undefined,
  opts: { handle: string; alertKind: string; changeSummaryZh: string; entryUrl?: string | null; nowMs: number },
): string {
  if (!intelDb) return opts.changeSummaryZh;
  try {
    const p = intelDb.prepare(`SELECT * FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`).get(opts.handle) as unknown as ProjectRow | undefined;
    if (!p) return opts.changeSummaryZh;
    const profile = deriveV3ParticipationProfile({
      row: p,
      timingStatus: opts.alertKind === 'live_confirmed' ? 'live_open' : 'confirmed_pre_launch',
      isLaunchpad: classifyProjectSector(p) === 'meme_launchpad' || Number(p.is_independent_launchpad || 0) === 1,
      nowMs: opts.nowMs,
    });
    return buildFourLineTrackedAlertSummaryZh({
      displayName: p.display_name || p.handle,
      handle: p.handle,
      chainLabel: p.chain_label || p.chain_slug,
      statusLabelZh: opts.alertKind === 'live_confirmed' ? '已确认开放' : opts.alertKind === 't_minus_1h' ? '1小时后开放' : '关键节点提醒',
      changeSummaryZh: opts.changeSummaryZh,
      profile,
      entryUrl: opts.entryUrl || p.website_url || `https://x.com/${p.handle}`,
    });
  } catch {
    return opts.changeSummaryZh;
  }
}
