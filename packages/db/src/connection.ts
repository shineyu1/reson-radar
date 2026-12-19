/**
 * Node v22 native `node:sqlite` dual-database connection manager.
 * Enforces WAL mode, busy_timeout=5000, foreign_keys=ON, and periodic WAL checkpointing.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initAppSchema } from './app-schema.js';
import { initIntelSchema } from './intel-schema.js';
import { applyWave20AppMigrations, applyWave20IntelMigrations } from './wave20-migrations.js';
import { applyWave21AppMigrations, applyWave21IntelMigrations } from './wave21-migrations.js';
import { applyWave22AppMigrations, applyWave22IntelMigrations } from './wave22-migrations.js';
import { applyWave23IntelMigrations } from './wave23-migrations.js';
import { applyV3AppMigrations, applyV3IntelMigrations } from './v3-migrations.js';
import { applyLaunchpadRadarMigrations } from './launchpad-radar-migrations.js';

export interface OpenSqliteOptions {
  readOnly?: boolean;
  busyTimeoutMs?: number;
}

export interface WalCheckpointResult {
  busy: number;
  log: number;
  checkpointed: number;
}

export function openSqliteDb(dbPath: string, opts: OpenSqliteOptions = {}): DatabaseSync {
  const isMemory = dbPath === ':memory:';
  const readOnly = Boolean(opts.readOnly);
  const busyTimeoutMs = opts.busyTimeoutMs ?? 5000;

  if (!isMemory && !readOnly) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = readOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout = ${Math.max(1000, Math.floor(busyTimeoutMs))};`);
  db.exec('PRAGMA foreign_keys = ON;');

  if (!readOnly && !isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA wal_autocheckpoint = 500;');
    db.exec('PRAGMA cache_size = -32000;');
    db.exec('PRAGMA temp_store = MEMORY;');
  }

  return db;
}

export function runWalCheckpoint(
  db: DatabaseSync,
  mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE',
): WalCheckpointResult {
  const row = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
    | { busy?: number; log?: number; checkpointed?: number }
    | undefined;
  return {
    busy: Number(row?.busy ?? 0),
    log: Number(row?.log ?? 0),
    checkpointed: Number(row?.checkpointed ?? 0),
  };
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore secondary rollback error
    }
    throw err;
  }
}

export interface DualDbHandle {
  appDb: DatabaseSync;
  intelDb: DatabaseSync;
  appDbPath: string;
  intelDbPath: string;
  checkpointAll(): { app: WalCheckpointResult; intel: WalCheckpointResult };
  close(): void;
}

export function openDualDatabases(paths: {
  appDbPath: string;
  intelDbPath: string;
  busyTimeoutMs?: number;
}): DualDbHandle {
  const appDb = openSqliteDb(paths.appDbPath, { busyTimeoutMs: paths.busyTimeoutMs });
  const intelDb = openSqliteDb(paths.intelDbPath, { busyTimeoutMs: paths.busyTimeoutMs });

  initAppSchema(appDb);
  applyWave20AppMigrations(appDb);
  applyWave21AppMigrations(appDb);
  applyWave22AppMigrations(appDb);
  applyV3AppMigrations(appDb);
  initIntelSchema(intelDb);
  applyWave20IntelMigrations(intelDb);
  applyWave21IntelMigrations(intelDb);
  applyWave22IntelMigrations(intelDb);
  applyWave23IntelMigrations(intelDb);
  applyV3IntelMigrations(intelDb);
  applyLaunchpadRadarMigrations(intelDb);

  return {
    appDb,
    intelDb,
    appDbPath: paths.appDbPath,
    intelDbPath: paths.intelDbPath,
    checkpointAll() {
      return {
        app: runWalCheckpoint(appDb, 'PASSIVE'),
        intel: runWalCheckpoint(intelDb, 'PASSIVE'),
      };
    },
    close() {
      try {
        appDb.close();
      } finally {
        intelDb.close();
      }
    },
  };
}
