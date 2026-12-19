/**
 * Track B: Meme Dual-Track Resonance Engine Public Entrypoint.
 */

export { walletRadarRoutes } from './routes.js';
export { ensureWalletRadarTables } from './schema.js';
export { WalletRadarService, type WalletRadarServiceOptions } from './service.js';
export {
  classifyWalletResonance,
  lookupRenameRisk,
  maskWalletAddress,
  sanitizeProjectSummaryForViewer,
  sanitizeResonanceItemForViewer,
} from './classifier.js';
export {
  extractPublicWalletsFromText,
  fetchDexScreenerTokenBasics,
  isStableOrWrappedToken,
  scanSmartAccountsForPublicWallets,
} from './resolver.js';
export { fetchEvmWalletTrades } from './onchain-evm.js';
export { fetchSolanaWalletTrades } from './onchain-solana.js';
export { runWalletOnchainSync } from './onchain-sync.js';
export type {
  DualTrackResonanceItem,
  DualTrackWalletRef,
  IngestTradeSignalInput,
  ProjectWalletResonanceSummary,
  SmartAccountWallet,
  UpsertWalletInput,
  WalletDiscoveryResult,
  WalletOnchainSyncOptions,
  WalletOnchainSyncResult,
  WalletRecordStatus,
  WalletResonanceCounts,
  WalletResonanceFilter,
  WalletResonanceResponse,
  WalletResonanceState,
  WalletSourceType,
  WalletTradeAction,
  WalletTradeSignal,
} from './types.js';
