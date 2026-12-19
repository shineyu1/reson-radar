/**
 * Verifiable, Traceable Initial Public Evidence Seed for First-Batch Launchpads (`<= 120L`).
 * Strict rules (R6 Audit):
 *   - NEVER use HTTP 200 status alone or a hardcoded wall-clock observation timestamp as proof.
 *   - Distinguish CURRENT publicly usable status (backed by real public product functionality
 *     paired with an independent, dated same-chain DefiLlama operational record whose timestamp
 *     comes directly from the external daily bucket) from HISTORICAL first-open time (which stays
 *     explicitly `unknown` when no verifiable historical launch date exists).
 *   - ZERO excluded third-party sources or derived data.
 *   - ZERO automatic core-nomination confirmations (manual confirmation stays separate).
 *   - Multi-chain venues ONLY get evidence for the specific verified chain (Flap BSC only; X Layer/Base stay unknown).
 *   - First public token & public_create stay `unknown` where independent proof is insufficient.
 */

import type { TraceableEvidenceKind } from './launchpad-readiness.js';

export interface InitialLaunchpadEvidenceSeed {
  canonical_id: string;
  handle: string;
  chain: string;
  evidence_kind: TraceableEvidenceKind;
  evidence_scope: 'current_operating_status' | 'historical_first_open';
  first_open_time_known: boolean;
  source_url: string;
  product_entry_url: string;
  occurred_at: string;
  source_channel: string;
  summary_zh: string;
  verification_note_zh: string;
  is_historical_backfill: boolean;
  dedup_key: string;
}

export const INITIAL_LAUNCHPAD_EVIDENCE_SEEDS: ReadonlyArray<InitialLaunchpadEvidenceSeed> = [
  // 1. Flap.sh — BNB Chain ONLY (X Layer / Base / Monad stay unknown; historical first-open time stays unknown)
  {
    canonical_id: 'flap_sh',
    handle: 'flapdotsh',
    chain: 'bsc',
    evidence_kind: 'public_open_confirmed',
    evidence_scope: 'current_operating_status',
    first_open_time_known: false,
    source_url: 'https://defillama.com/protocol/flap-sh',
    product_entry_url: 'https://flap.sh/bnb/launch',
    occurred_at: '2026-12-14T00:00:00.000Z',
    source_channel: 'defillama',
    summary_zh: '当前可公开使用（历史首开时间未知）：官网公开代币发射功能 flap.sh/bnb/launch + DefiLlama #4983 BSC 单链 2026-12-14 费用 $635,852 实证',
    verification_note_zh: '时间戳取自 DefiLlama totalDataChartBreakdown UTC 日桶（1797206400），仅证当前 BSC 可用，不代表首开时间',
    is_historical_backfill: false,
    dedup_key: 'seed_v5:flap_sh:bsc:public_open_confirmed:defillama_4983_current',
  },
  {
    canonical_id: 'flap_sh',
    handle: 'flapdotsh',
    chain: 'bsc',
    evidence_kind: 'mature_operating_confirmed',
    evidence_scope: 'current_operating_status',
    first_open_time_known: false,
    source_url: 'https://defillama.com/protocol/flap-sh',
    product_entry_url: 'https://flap.sh/bnb/launch',
    occurred_at: '2026-12-14T00:00:00.000Z',
    source_channel: 'defillama',
    summary_zh: 'DefiLlama 独立主网费用实绩（protocol #4983）：BSC 单链 2026-12-14 日费用 $635,852、12-13 日费用 $601,321',
    verification_note_zh: '仅计 BSC 单链运营实绩，不外推 X Layer/Base/Monad',
    is_historical_backfill: false,
    dedup_key: 'seed_v5:flap_sh:bsc:mature_operating_confirmed:defillama_4983',
  },

  // 2. Four.meme — BNB Chain ONLY (historical first-open time stays unknown)
  {
    canonical_id: 'four_meme',
    handle: 'four_meme_',
    chain: 'bsc',
    evidence_kind: 'public_open_confirmed',
    evidence_scope: 'current_operating_status',
    first_open_time_known: false,
    source_url: 'https://defillama.com/protocol/four.meme',
    product_entry_url: 'https://four.meme/create-token',
    occurred_at: '2026-12-14T00:00:00.000Z',
    source_channel: 'defillama',
    summary_zh: '当前可公开使用（历史首开时间未知）：官网公开创建代币功能 four.meme/create-token + DefiLlama #5174 BSC 2026-12-14 费用 $4,533 实证',
    verification_note_zh: '时间戳取自 DefiLlama totalDataChart UTC 日桶（1797206400），仅证当前 BSC 可用，不代表首开时间',
    is_historical_backfill: false,
    dedup_key: 'seed_v5:four_meme:bsc:public_open_confirmed:defillama_5174_current',
  },
  {
    canonical_id: 'four_meme',
    handle: 'four_meme_',
    chain: 'bsc',
    evidence_kind: 'mature_operating_confirmed',
    evidence_scope: 'current_operating_status',
    first_open_time_known: false,
    source_url: 'https://defillama.com/protocol/four.meme',
    product_entry_url: 'https://four.meme/create-token',
    occurred_at: '2026-12-14T00:00:00.000Z',
    source_channel: 'defillama',
    summary_zh: 'DefiLlama 独立主网费用实绩（protocol #5174）：BSC 2026-12-14 日费用 $4,533，近 7 日 $58,034，近 30 日 $182,642',
    verification_note_zh: '独立证明 BSC 近期主网持续运营',
    is_historical_backfill: false,
    dedup_key: 'seed_v5:four_meme:bsc:mature_operating_confirmed:defillama_5174',
  },

  // 3. Pump.fun — Solana ONLY (historical first-open time stays unknown)
  {
    canonical_id: 'pump_fun',
    handle: 'pumpdotfun',
    chain: 'solana',
    evidence_kind: 'public_open_confirmed',
    evidence_scope: 'current_operating_status',
    first_open_time_known: false,
    source_url: 'https://defillama.com/protocol/pump.fun',
    product_entry_url: 'https://pump.fun/create',
    occurred_at: '2026-12-13T00:00:00.000Z',
    source_channel: 'defillama',
    summary_zh: '当前可公开使用（历史首开时间未知）：官网公开创建代币功能 pump.fun/create + DefiLlama #4449 Solana 2026-12-13 费用 $1,001,839 实证',
    verification_note_zh: '时间戳取自 DefiLlama totalDataChart UTC 日桶（1797120000），仅证当前 Solana 可用，不代表首开时间',
    is_historical_backfill: false,
    dedup_key: 'seed_v5:pump_fun:solana:public_open_confirmed:defillama_4449_current',
  },
  {
    canonical_id: 'pump_fun',
    handle: 'pumpdotfun',
    chain: 'solana',
    evidence_kind: 'mature_operating_confirmed',
    evidence_scope: 'current_operating_status',
    first_open_time_known: false,
    source_url: 'https://defillama.com/protocol/pump.fun',
    product_entry_url: 'https://pump.fun/create',
    occurred_at: '2026-12-13T00:00:00.000Z',
    source_channel: 'defillama',
    summary_zh: 'DefiLlama 独立主网费用实绩（protocol #4449）：Solana 2026-12-13 日费用 $1,001,839，近 7 日 $7,592,871，近 30 日 $34,357,180',
    verification_note_zh: '独立证明 Solana 近期主网高活跃运营',
    is_historical_backfill: false,
    dedup_key: 'seed_v5:pump_fun:solana:mature_operating_confirmed:defillama_4449',
  },
];
