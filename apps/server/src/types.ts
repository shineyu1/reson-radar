/**
 * Core Server Types, Deny-by-Default RBAC Access Levels & Dependency Injection Contract.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import type { AuthContext } from './middleware/auth-context.js';
import type { EnvMap } from './middleware/client-ip.js';
import type { BepusdtClient } from './billing/bepusdt-client.js';
import type { BossFeishuNotifier } from './delivery/boss-feishu-notifier.js';
import type { BuiltinScheduler } from './scheduler/index.js';
import type { FastLaneDecision, IncomingFastEvent } from './domain/fast-lane.js';
import type { ResonRole } from './role-config.js';

export type RouteAccessLevel = 'public' | 'authenticated' | 'admin' | 'internal';

export interface ServerAppDeps {
  role?: ResonRole;
  appDb: DatabaseSync;
  intelDb: DatabaseSync;
  brain: BrainAdapter;
  env: EnvMap;
  governanceDir: string;
  bepusdtClient: BepusdtClient;
  bossNotifier: BossFeishuNotifier;
  scheduler: BuiltinScheduler;
  fastLane: {
    processEvent(input: IncomingFastEvent, nowMs?: number): Promise<FastLaneDecision>;
  };
  nowFn: () => number;
  fetchFn: typeof globalThis.fetch;
  bellHeartbeats: Map<string, Record<string, unknown>>;
}

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  pathname: string;
  params: Record<string, string>;
  auth: AuthContext;
  adminActor: string | null;
  clientIp: string;
  deps: ServerAppDeps;
}

export interface RouteResult {
  status?: number;
  data?: unknown;
  raw?: {
    contentType: string;
    body: string | Buffer;
    headers?: Record<string, string | string[]>;
  };
  extraHeaders?: Record<string, string | string[]>;
}

export interface RouteDef {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  pattern: string;
  access: RouteAccessLevel;
  handler: (ctx: RouteContext) => Promise<RouteResult> | RouteResult;
}
