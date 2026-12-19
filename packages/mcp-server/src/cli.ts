import path from 'node:path';
import { initIntelSchema, openSqliteDb } from '@reson/db';
import { createAlphaRadarMcpServer } from './server.js';

const intelDbPath = process.env.INTEL_DB_PATH || path.resolve(process.cwd(), 'data/intel.db');
const governanceDir = process.env.GOVERNANCE_DIR || path.resolve(process.cwd(), 'governance');

const intelDb = openSqliteDb(intelDbPath);
initIntelSchema(intelDb);

const server = createAlphaRadarMcpServer({ intelDb, governanceDir });
server.startStdio();
