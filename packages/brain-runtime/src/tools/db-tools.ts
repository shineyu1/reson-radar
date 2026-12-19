/**
 * Unified Mastra Intel-DB Tools Facade (combines read + IntelWriteGate write tools).
 */

import type { DatabaseSync } from 'node:sqlite';
import type { IntelWriteGate } from '@reson/tools';
import type { TurnEvidenceCollector } from '../evidence.js';
import { createDbReadMastraTools } from './db-read-tools.js';
import { createDbWriteMastraTools } from './db-write-tools.js';

export interface DbToolsDeps {
  intelDb?: DatabaseSync | null;
  writeGate?: IntelWriteGate | null;
  collector: TurnEvidenceCollector;
  nowFn: () => number;
  dryRun?: boolean;
}

export function createDbMastraTools(deps: DbToolsDeps) {
  return {
    ...createDbReadMastraTools(deps),
    ...createDbWriteMastraTools(deps),
  };
}
