/**
 * Track A: Launchpad & Early-Clue Radar — Core Types & DTOs.
 * Pure 0-Token aggregation, strict privacy/paywall separation, Reson branding.
 */

export type RadarSourceCategory =
  | 'launchpad_bsc'
  | 'launchpad_sol'
  | 'launchpad_evm'
  | 'dex_new_pool'
  | 'geek_early_clue'
  | 'cex_announcement';

export type RadarSourceHealth = 'running' | 'syncing' | 'degraded' | 'idle';

export type RadarSeverity = 'critical' | 'high' | 'normal';

export type RadarEventStatus = 'active' | 'archived';

export interface RadarSourceRecord {
  id: string;
  name: string;
  category: RadarSourceCategory;
  chain: string;
  endpoint_url: string;
  enabled: boolean;
  health: RadarSourceHealth;
  last_sync_at: string;
  last_error: string;
  items_last_sync: number;
  total_events: number;
  updated_at: string;
}

export interface RadarSourceCategorySummary {
  category: RadarSourceCategory;
  label_zh: string;
  label_en: string;
  total: number;
  running: number;
  syncing: number;
  degraded: number;
  idle: number;
  health: RadarSourceHealth;
}

export interface RadarSourcesSnapshot {
  sources: RadarSourceRecord[];
  categories: RadarSourceCategorySummary[];
  summary: {
    total: number;
    running: number;
    syncing: number;
    degraded: number;
    idle: number;
    last_sync_at: string;
  };
}

export interface RadarEventItem {
  id: string;
  source_id: string;
  source_name?: string;
  category: RadarSourceCategory;
  chain: string;
  symbol: string;
  title: string;
  summary: string;
  token_ca: string;
  project_handle: string;
  matched_project_handle?: string;
  url: string;
  severity: RadarSeverity;
  dedupe_key: string;
  smart_resonance_count: number;
  endorsement_labels?: string[];
  smart_endorser_handles?: string[];
  rename_risk: boolean;
  rename_evidence: string;
  status: RadarEventStatus;
  occurred_at: string;
  created_at: string;
  paywall_locked?: boolean;
}

export interface RadarEventDraft {
  source_id: string;
  category: RadarSourceCategory;
  chain: string;
  symbol: string;
  title: string;
  summary: string;
  token_ca?: string;
  project_handle?: string;
  url?: string;
  severity: RadarSeverity;
  dedupe_key: string;
  occurred_at?: string;
}

export interface RadarAdapterContext {
  source: RadarSourceRecord;
  fetchFn: typeof globalThis.fetch;
  nowMs: number;
  timeoutMs?: number;
}

export interface RadarAdapterResult {
  ok: boolean;
  events: RadarEventDraft[];
  error?: string;
}

export type RadarSourceAdapter = (ctx: RadarAdapterContext) => Promise<RadarAdapterResult>;

export interface RadarEventListFilter {
  category?: RadarSourceCategory | 'all';
  chain?: string;
  severity?: RadarSeverity | 'all';
  q?: string;
  onlyResonant?: boolean;
  limit?: number;
}

export interface RadarEventsResponse {
  items: RadarEventItem[];
  total_active: number;
  is_pro: boolean;
  free_limit_applied: boolean;
  counts_by_category: Record<RadarSourceCategory, number>;
  server_time: string;
}

export interface RadarSyncSourceOutcome {
  source_id: string;
  health: RadarSourceHealth;
  fetched: number;
  inserted: number;
  deduped: number;
  error?: string;
}

export interface RadarSyncResult {
  synced_at: string;
  sources_attempted: number;
  total_fetched: number;
  total_inserted: number;
  total_deduped: number;
  outcomes: RadarSyncSourceOutcome[];
  skipped_reason?: string;
}

export const RADAR_CATEGORIES: ReadonlyArray<{
  id: RadarSourceCategory;
  label_zh: string;
  label_en: string;
}> = [
  { id: 'launchpad_bsc', label_zh: 'BSC 发射台', label_en: 'BSC Launchpad' },
  { id: 'launchpad_sol', label_zh: 'SOL 发射台', label_en: 'SOL Launchpad' },
  { id: 'launchpad_evm', label_zh: 'EVM / RWA 发射', label_en: 'EVM / RWA Launch' },
  { id: 'dex_new_pool', label_zh: 'DEX 新池异动', label_en: 'DEX New Pools' },
  { id: 'geek_early_clue', label_zh: '极客先发线索', label_en: 'Early Tech Clues' },
  { id: 'cex_announcement', label_zh: 'CEX 公告 / Alpha', label_en: 'CEX & Alpha' },
];
