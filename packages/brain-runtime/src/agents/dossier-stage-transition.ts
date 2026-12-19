/**
 * Reson V3 Wave P1 — Deterministic Stage / Token / Timing Auto-Transition Detector (`<= 125` lines).
 * Shared by `dossier-refresh.ts` and `fast-lane.ts` to automatically advance:
 * 1. Explicit Post-TGE / Major CEX Spot Listing -> `stage='post_tge'`, `token_status='post_tge'`, `launch_timing_status='post_tge'`
 *    (strictly exits `live_open`, eliminating contradictory `live_open | post_tge` states).
 * 2. Explicit Reveal / Mint Sold Out / Campaign Ended -> retires open window, never leaves stale `live_open`.
 * 3. Explicit New Live / Open (`-LIVE-` / `Now live` / `mainnet is live`) -> `stage='live'`, `launch_timing_status='live_open'`
 *    (ONLY when not already `post_tge`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { IntelWriteGate } from '@reson/tools';

export interface StageTransitionDetectionInput {
  texts: ReadonlyArray<string>;
  currentStage?: string | null;
  currentTokenStatus?: string | null;
  currentTimingStatus?: string | null;
}

export interface StageTransitionPatch {
  matched: boolean;
  kind: 'post_tge' | 'ended_or_revealed' | 'live_open' | 'none';
  stage?: string;
  token_status?: 'pre_tge' | 'post_tge';
  launch_timing_status?: 'confirmed_pre_launch' | 'launch_time_unknown' | 'live_open' | 'post_tge';
  reasonZh: string;
}

const POST_TGE_SPOT_LISTING_RE =
  /\b(?:binance\s+(?:will\s+list|lists?|spot\s+trading|alpha\s+listing)|listed\s+on\s+(?:binance|okx|bybit|coinbase|upbit|kraken)|spot\s+trading\s+(?:is\s+)?(?:now\s+)?live|tge\s+(?:is\s+)?(?:now\s+)?(?:live|complete|completed)|token\s+(?:is\s+)?(?:now\s+)?(?:live|trading)\s+on\s+(?:binance|okx|bybit|coinbase|uniswap|raydium)|trading\s+starts?\s+on\s+(?:binance|okx|bybit))\b|上线\s*(?:币安|binance|okx|bybit|coinbase)\s*现货|现货交易已开放|已完成\s*tge|已正式发币/i;

const REVEALED_OR_ENDED_RE =
  /\b(?:mint\s+(?:has\s+)?ended|minted\s+out|sold\s+out|officially\s+sold\s+out|reveal\s+is\s+(?:now\s+)?live|collection\s+(?:is\s+)?revealed|art\s+revealed|campaign\s+(?:has\s+)?ended|season\s+\d+\s+(?:has\s+)?ended|window\s+(?:is\s+)?closed)\b|已售罄|铸造已结束|已开图|活动已结束|本轮已截止/i;

const LIVE_OPEN_RE =
  /(?:-\s*live\s*-|\b(?:is\s+)?now\s+(?:officially\s+)?live\b|\blive\s+now\b|\bmainnet\s+(?:is\s+)?live\b|\bpublic\s+(?:mint|beta|testnet|sale)\s+(?:is\s+)?(?:now\s+)?live\b|\bwe\s+are\s+live\b|现已上线|正式开放|已上线主网|公测已开启)/i;

const POST_TGE_TOKENS = new Set(['post_tge', 'launched']);
const POST_TGE_STAGES = new Set(['post_tge', 'tge_live']);

export function detectDeterministicStageTransition(
  input: StageTransitionDetectionInput,
): StageTransitionPatch {
  const combined = input.texts.map((t) => String(t || '').trim()).filter(Boolean).join('\n');
  const curToken = String(input.currentTokenStatus || '').trim().toLowerCase();
  const curStage = String(input.currentStage || '').trim().toLowerCase();
  const curTiming = String(input.currentTimingStatus || '').trim().toLowerCase();

  // Already post-TGE -> enforce strict exit from live_open
  if (POST_TGE_TOKENS.has(curToken) || POST_TGE_STAGES.has(curStage)) {
    if (curTiming !== 'post_tge' || curStage === 'live' || curStage === 'live_open') {
      return {
        matched: true,
        kind: 'post_tge',
        stage: 'post_tge',
        token_status: 'post_tge',
        launch_timing_status: 'post_tge',
        reasonZh: '已发币 (post_tge)，自动退出 live_open 态',
      };
    }
    return { matched: false, kind: 'none', reasonZh: '' };
  }

  if (!combined) return { matched: false, kind: 'none', reasonZh: '' };

  // 1. Explicit Post-TGE / Major CEX Spot Listing (highest priority)
  if (POST_TGE_SPOT_LISTING_RE.test(combined)) {
    return {
      matched: true,
      kind: 'post_tge',
      stage: 'post_tge',
      token_status: 'post_tge',
      launch_timing_status: 'post_tge',
      reasonZh: '检测到明确 TGE / 主流交易所现货上线信号，自动流转为 post_tge',
    };
  }

  // 2. Explicit Reveal / Mint Sold Out / Campaign Ended
  if (REVEALED_OR_ENDED_RE.test(combined)) {
    return {
      matched: true,
      kind: 'ended_or_revealed',
      stage: 'ended',
      launch_timing_status: 'launch_time_unknown',
      reasonZh: '检测到活动已结束/售罄/已开图信号，自动退出进行中状态',
    };
  }

  // 3. Explicit New Live / Open
  if (LIVE_OPEN_RE.test(combined)) {
    return {
      matched: true,
      kind: 'live_open',
      stage: 'live',
      launch_timing_status: 'live_open',
      reasonZh: '检测到官方已上线/开放信号，自动流转为 live_open',
    };
  }

  return { matched: false, kind: 'none', reasonZh: '' };
}

export interface PersistDossierProjectViaGateInput {
  intelDb: DatabaseSync;
  project: Record<string, unknown>;
  resolvedSector: string;
  discoveredAppUrl: string;
  oneLinerZh: string;
  howToPlayZh: string;
  whyWorthZh: string;
  riskNoteZh: string;
  windowTextZh: string;
  campaignPhaseZh: string;
  campaignSummaryZh: string;
  costBreakdownJson: string;
  vetoBadgesJson: string;
  stagePatch: StageTransitionPatch;
  sourceUrl: string;
  nowIso: string;
}

/** Routes Living Dossier project updates through `IntelWriteGate` (never raw `UPDATE projects`). */
export async function persistDossierProjectViaWriteGate(
  input: PersistDossierProjectViaGateInput,
): Promise<void> {
  const { intelDb, project, stagePatch, nowIso } = input;
  const gate = new IntelWriteGate(intelDb);
  const handle = String(project.handle || '').trim();
  const validGrades = new Set(['S', 'A', 'B', 'C', 'REJECT', 'PENDING']);
  const validTiers = new Set(['observation', 'featured', 'tracked', 'archived', 'parked', 'wild', 'dropped']);
  const validKinds = new Set(['new_project', 'old_protocol_play', 'campaign_update']);
  const validHealth = new Set(['healthy', 'degraded', 'confirmed_gone']);

  const grade = validGrades.has(String(project.grade || '').toUpperCase()) ? String(project.grade).toUpperCase() : 'PENDING';
  const poolTier = validTiers.has(String(project.pool_tier || '').toLowerCase()) ? String(project.pool_tier).toLowerCase() : 'observation';
  const oppKind = validKinds.has(String(project.opportunity_kind || '').toLowerCase()) ? String(project.opportunity_kind).toLowerCase() : 'new_project';
  const health = validHealth.has(String(project.health_status || '').toLowerCase()) ? String(project.health_status).toLowerCase() : 'healthy';
  const curToken = String(project.token_status || '').toLowerCase();
  const effToken = stagePatch.token_status || (curToken === 'pre_tge' || curToken === 'post_tge' || curToken === 'launched' ? curToken : undefined);
  const oneLinerZh = input.oneLinerZh || String(project.one_liner_zh || '').trim() || `${handle} 档案已更新`;

  await gate.upsertProject({
    handle,
    display_name: String(project.display_name || handle),
    avatar_url: String(project.avatar_url || ''),
    pool_tier: poolTier,
    grade,
    opportunity_kind: oppKind,
    chain_slug: String(project.chain_slug || ''),
    chain_label: String(project.chain_label || ''),
    sector_narrative: input.resolvedSector || String(project.sector_narrative || ''),
    one_liner_zh: oneLinerZh,
    why_worth_zh: input.whyWorthZh,
    how_to_play_zh: input.howToPlayZh,
    risk_note_zh: input.riskNoteZh,
    website_url: input.discoveredAppUrl || String(project.website_url || ''),
    canonical_root_domain: String(project.canonical_root_domain || ''),
    docs_url: String(project.docs_url || ''),
    github_url: String(project.github_url || ''),
    health_status: health,
    confidence: Number(project.confidence ?? 60) || 60,
    current_followers: project.current_followers != null ? Number(project.current_followers) : null,
    first_seen_followers: project.first_seen_followers != null ? Number(project.first_seen_followers) : null,
    signal_score: project.signal_score != null ? Number(project.signal_score) : null,
    campaign_phase_zh: input.campaignPhaseZh,
    campaign_summary_zh: input.campaignSummaryZh,
    ...(effToken ? { token_status: effToken } : {}),
    ...(stagePatch.stage ? { stage: stagePatch.stage } : {}),
    ...(stagePatch.launch_timing_status ? { launch_timing_status: stagePatch.launch_timing_status } : {}),
    ...(input.windowTextZh ? { window_text_zh: input.windowTextZh } : {}),
    cost_breakdown_json: input.costBreakdownJson,
    veto_badges_json: input.vetoBadgesJson,
    last_researched_at: nowIso,
    evidence_ref: [{
      source_type: 'dossier_refresh',
      source_url: input.sourceUrl || `https://x.com/${handle}`,
      tool_name: 'living_dossier_refresh',
      fetched_at: nowIso,
      ok: true,
      excerpt: (stagePatch.reasonZh || oneLinerZh).slice(0, 200),
    }],
    now_iso: nowIso,
  });
}
