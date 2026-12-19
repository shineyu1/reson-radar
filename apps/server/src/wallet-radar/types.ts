/**
 * Track B: Meme Dual-Track Resonance Engine (Twitter × Public Wallet Binding) — Core Types.
 * NOTE: `WalletResonanceState` and field name `wallet_signal_state` are shared contracts with Track C extension.
 */

export type WalletResonanceState =
  | 'watching_only'
  | 'social_plus_buy'
  | 'shill_and_dump'
  | 'none';

export type WalletSourceType =
  | 'bio_public'
  | 'ens_sns'
  | 'onchain_verified'
  | 'manual_owner';

export type WalletTradeAction = 'buy' | 'sell' | 'add_lp' | 'remove_lp';

export type WalletRecordStatus = 'active' | 'archived';

export interface SmartAccountWallet {
  id: string;
  account_handle: string;
  chain: string;
  wallet_address: string;
  label: string;
  source_type: WalletSourceType;
  confidence: number;
  evidence_url: string;
  status: WalletRecordStatus;
  created_at: string;
  updated_at: string;
}

export interface UpsertWalletInput {
  account_handle: string;
  chain: string;
  wallet_address: string;
  label?: string;
  source_type?: WalletSourceType;
  confidence?: number;
  evidence_url?: string;
}

export interface WalletTradeSignal {
  id: string;
  account_handle: string;
  wallet_address: string;
  chain: string;
  token_ca: string;
  token_symbol: string;
  project_handle: string;
  action: WalletTradeAction;
  amount_usd: number;
  tx_hash: string;
  social_context: string;
  social_url: string;
  occurred_at: string;
  status: WalletRecordStatus;
  created_at: string;
}

export interface IngestTradeSignalInput {
  account_handle: string;
  wallet_address: string;
  chain: string;
  token_ca?: string;
  token_symbol?: string;
  project_handle?: string;
  action: WalletTradeAction;
  amount_usd?: number;
  tx_hash?: string;
  social_context?: string;
  social_url?: string;
  occurred_at?: string;
}

export interface DualTrackWalletRef {
  chain: string;
  wallet_address: string;
  label: string;
  source_type: WalletSourceType;
  buy_usd: number;
  sell_usd: number;
}

export interface DualTrackResonanceItem {
  id: string;
  project_handle: string;
  token_ca: string;
  token_symbol: string;
  chain: string;
  wallet_signal_state: WalletResonanceState;
  social_signal_count: number;
  buy_usd: number;
  sell_usd: number;
  net_flow_usd: number;
  involved_wallet_count: number;
  involved_wallets: DualTrackWalletRef[];
  involved_handles?: string[];
  public_labels: string[];
  rename_risk: boolean;
  rename_evidence: string;
  latest_social_context: string;
  latest_social_url: string;
  occurred_at: string;
  paywall_locked?: boolean;
}

export interface WalletResonanceFilter {
  state?: WalletResonanceState | 'all';
  chain?: string;
  q?: string;
  onlyRisk?: boolean;
  limit?: number;
  windowHours?: number;
}

export interface WalletResonanceCounts {
  total: number;
  social_plus_buy: number;
  shill_and_dump: number;
  watching_only: number;
  rename_risk: number;
}

export interface WalletResonanceResponse {
  items: DualTrackResonanceItem[];
  counts: WalletResonanceCounts;
  total_matched: number;
  is_pro: boolean;
  free_limit_applied: boolean;
  server_time: string;
}

export interface ProjectWalletResonanceSummary {
  project_handle: string;
  wallet_signal_state: WalletResonanceState;
  social_signal_count: number;
  buy_usd: number;
  sell_usd: number;
  net_flow_usd: number;
  involved_wallet_count: number;
  involved_wallets: DualTrackWalletRef[];
  involved_handles?: string[];
  public_labels: string[];
  rename_risk: boolean;
  rename_evidence: string;
  latest_social_context: string;
  latest_social_url: string;
  occurred_at: string;
  is_pro: boolean;
}

export interface WalletDiscoveryResult {
  scanned_accounts: number;
  candidates_found: number;
  upserted: number;
  archived_false_positives: number;
}

export interface WalletOnchainSyncOptions {
  limitWallets?: number;
  lookbackHours?: number;
  timeoutMs?: number;
  throttleMs?: number;
}

export interface WalletOnchainSyncResult {
  synced_at: string;
  scanned_wallets: number;
  fetched_trades: number;
  inserted: number;
  skipped: number;
  failed_wallets: number;
  duration_ms: number;
  skipped_reason?: string;
}
