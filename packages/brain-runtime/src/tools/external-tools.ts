/**
 * Unified External Web3, Security, Vision & Team Discovery Mastra Tools Facade.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { XFetcher } from '@reson/tools';
import type { ResolvedBrainRuntimeConfig } from '../config.js';
import type { TurnEvidenceCollector } from '../evidence.js';
import type { MastraGatewayClient } from '../gateway.js';
import { createExternalFetchMastraTools } from './external-fetch-tools.js';
import { createExternalSecurityMastraTools } from './external-security-tools.js';
import { createTeamDiscoveryMastraTool } from './team-tools.js';

export interface ExternalToolsDeps {
  config: ResolvedBrainRuntimeConfig;
  gateway: MastraGatewayClient;
  intelDb?: DatabaseSync | null;
  collector: TurnEvidenceCollector;
  xFetcher: XFetcher;
  dryRun?: boolean;
}

export function createExternalMastraTools(deps: ExternalToolsDeps) {
  return {
    ...createExternalFetchMastraTools(deps),
    ...createExternalSecurityMastraTools(deps),
    discover_project_team: createTeamDiscoveryMastraTool(deps),
  };
}
