/**
 * Standalone Bell-Agent Configuration (100% env-driven, zero hardcoded paths or secrets).
 */

export interface BellAgentConfig {
  accountId: string;
  serverBaseUrl: string;
  ingestUrl: string;
  heartbeatUrl: string;
  internalIngestToken: string;
  signingSecret: string;
  cdpHost: string;
  cdpPort: number;
  userDataDir: string;
  proxyUrl: string;
  heartbeatIntervalMs: number;
  dryRun: boolean;
}

export function loadBellAgentConfig(env: Record<string, string | undefined> = process.env): BellAgentConfig {
  const serverBaseUrl = String(env.BELL_SERVER_URL || env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').replace(/\/+$/, '');
  const internalIngestToken = String(env.INTERNAL_INGEST_TOKEN || '').trim();
  const signingSecret = String(env.BELL_SIGNING_SECRET || internalIngestToken).trim();
  const cdpPortRaw = Number(env.BELL_CDP_PORT || 9222);

  return {
    accountId: String(env.BELL_ACCOUNT_ID || 'bell_acct_01').trim(),
    serverBaseUrl,
    ingestUrl: `${serverBaseUrl}/api/v1/internal/bell-event`,
    heartbeatUrl: `${serverBaseUrl}/api/v1/internal/bell-heartbeat`,
    internalIngestToken,
    signingSecret,
    cdpHost: String(env.BELL_CDP_HOST || '127.0.0.1').trim(),
    cdpPort: Number.isFinite(cdpPortRaw) && cdpPortRaw > 0 ? Math.trunc(cdpPortRaw) : 9222,
    userDataDir: String(env.BELL_USER_DATA_DIR || './profiles/acct_01').trim(),
    proxyUrl: String(env.BELL_PROXY_URL || '').trim(),
    heartbeatIntervalMs: Math.max(10_000, Number(env.BELL_HEARTBEAT_INTERVAL_MS) || 60_000),
    dryRun: String(env.BELL_DRY_RUN || '0').trim() === '1',
  };
}
