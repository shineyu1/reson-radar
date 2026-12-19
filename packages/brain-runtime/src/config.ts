/**
 * Runtime configuration resolver for MastraBrainAdapter.
 * Defaults to the FREE local Magpie gateway (`http://127.0.0.1:3425/v1`, `AI_API_KEY=magpie`,
 * `trae-cn/deepseek-v4.1-flash-max` with automatic fallback across DeepSeek/HY4 flash models),
 * and remains 1-line switchable via `AI_BASE_URL` / `AI_API_KEY` in `.env` for VPS deployment.
 */

import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS } from '@reson/core';

export const DEFAULT_AI_BASE_URL = 'http://127.0.0.1:3425/v1';
export const DEFAULT_AI_API_KEY = 'magpie';
export const DEFAULT_AI_MODEL = 'group/group';
export const DEFAULT_AI_MODEL_FALLBACKS: readonly string[] = Object.freeze([
  'trae-cn/deepseek-v4.1-flash-max',
  'workbuddy/deepseek-v4.1-flash',
  'group/deepseek',
  'group/never-stuck',
]);
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
export const MAX_TOOL_PAYLOAD_BYTES = 6000;
export const MAX_DB_WRITES_PER_TURN = 3;

export const ROLE_LIMITS = Object.freeze({
  FAST_LANE: { maxSteps: 2, timeoutMs: 24_000, priority: 10 },
  ANALYST: {
    maxSteps: Math.min(8, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
    timeoutMs: AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
    priority: 5,
  },
  PATROL: {
    maxSteps: 3,
    timeoutMs: 95_000,
    priority: 1,
  },
  CHIEF: {
    maxSteps: Math.min(8, AGENT_STEP_BUDGETS.chief_review.maxSteps),
    timeoutMs: AGENT_STEP_BUDGETS.chief_review.timeoutMs,
    priority: 8,
  },
});

export type RuntimeRole = keyof typeof ROLE_LIMITS;

export interface SkillPatchGovernanceArtifact {
  targetSkillPath: string;
  proposedRuleLine: string;
  beforeContent: string;
  afterContent: string;
  diff: string;
  lint: {
    ok: boolean;
    errors: Array<{ code: string; file: string; message: string }>;
    warnings: Array<{ code: string; file: string; message: string }>;
  };
  soulIntegrity: {
    ok: boolean;
    checked: string[];
    manifestPath: string;
  };
  applied: boolean;
  versionId: string | null;
  previousVersionId: string | null;
  feishuBossDiff: {
    channel: 'feishu_boss_private';
    title: string;
    rationaleZh: string;
    rationaleEn: string;
    diffText: string;
    rollbackUrl: string;
    rollbackVersionId: string | null;
    rollbackCommand: string;
  };
  createdAt: string;
}

export interface MastraBrainAdapterOptions {
  intelDb?: DatabaseSync | null;
  governanceDir?: string;
  env?: Record<string, string | undefined>;
  baseUrl?: string;
  fallbackBaseUrl?: string;
  fallbackApiKey?: string;
  apiKey?: string;
  primaryModel?: string;
  fastModel?: string;
  visionModel?: string;
  modelFallbacks?: string[];
  maxOutputTokens?: number;
  maxLlmConcurrent?: number;
  maxExternalToolConcurrent?: number;
  githubToken?: string;
  fxBase?: string;
  twitterApiIoKey?: string;
  proxyPoolUrls?: string | string[];
  rpcUrls?: Record<string, string>;
  publicAppUrl?: string;
  autoApplySkillPatches?: boolean;
  onBossSkillPatchDiff?: (artifact: SkillPatchGovernanceArtifact) => Promise<void> | void;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
}

export interface ResolvedBrainRuntimeConfig {
  baseUrl: string;
  fallbackBaseUrl: string;
  fallbackApiKey: string;
  apiKey: string;
  primaryModel: string;
  fastModel: string;
  visionModel: string;
  modelFallbacks: string[];
  maxOutputTokens: number;
  maxLlmConcurrent: number;
  maxExternalToolConcurrent: number;
  governanceDir: string;
  skillsDir: string;
  githubToken: string;
  fxBase: string;
  twitterApiIoKey: string;
  proxyPoolUrls: string | string[];
  rpcUrls: Record<string, string>;
  publicAppUrl: string;
  autoApplySkillPatches: boolean;
  fetchFn: typeof globalThis.fetch;
  nowFn: () => number;
}

export function normalizeOpenAiBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_AI_BASE_URL;
  const withoutChat = trimmed.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  if (/\/v\d+$/i.test(withoutChat)) return withoutChat;
  return `${withoutChat}/v1`;
}

function parsePositiveInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function parseRpcUrlsEnv(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === '{}' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
        out[k.toLowerCase()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function parseModelList(raw: string | string[] | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [...DEFAULT_AI_MODEL_FALLBACKS];
}

export function resolveBrainRuntimeConfig(
  options: MastraBrainAdapterOptions = {},
): ResolvedBrainRuntimeConfig {
  const env = options.env ?? process.env;

  const rawBaseUrl = options.baseUrl ?? env.AI_BASE_URL ?? env.AI_GATEWAY_URL ?? DEFAULT_AI_BASE_URL;
  const baseUrl = normalizeOpenAiBaseUrl(rawBaseUrl || DEFAULT_AI_BASE_URL);
  const fallbackBaseUrl = options.fallbackBaseUrl
    ? normalizeOpenAiBaseUrl(options.fallbackBaseUrl)
    : env.AI_FALLBACK_BASE_URL
      ? normalizeOpenAiBaseUrl(env.AI_FALLBACK_BASE_URL)
      : '';

  const apiKey =
    String(
      options.apiKey ??
        env.AI_API_KEY ??
        env.DEEPSEEK_API_KEY ??
        env.AI_GATEWAY_API_KEY ??
        DEFAULT_AI_API_KEY,
    ).trim() || DEFAULT_AI_API_KEY;
  const fallbackApiKey = String(
    options.fallbackApiKey ?? env.AI_FALLBACK_API_KEY ?? env.AI_GATEWAY_API_KEY ?? DEFAULT_AI_API_KEY,
  ).trim();

  const primaryModel =
    String(options.primaryModel ?? env.AI_MODEL_PRIMARY ?? DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL;
  const fastModel =
    String(options.fastModel ?? env.AI_MODEL_FAST ?? primaryModel).trim() || primaryModel;
  const visionModel =
    String(options.visionModel ?? env.AI_MODEL_VISION ?? primaryModel).trim() || primaryModel;
  const modelFallbacks = parseModelList(options.modelFallbacks ?? env.AI_MODEL_FALLBACKS);

  const maxOutputTokens = parsePositiveInt(
    options.maxOutputTokens ?? env.AI_MAX_OUTPUT_TOKENS,
    DEFAULT_MAX_OUTPUT_TOKENS,
    256,
    16384,
  );

  const governanceDir = path.resolve(options.governanceDir || env.GOVERNANCE_DIR || './governance');
  const skillsDir = path.join(governanceDir, 'skills');

  return {
    baseUrl,
    fallbackBaseUrl,
    fallbackApiKey,
    apiKey,
    primaryModel,
    fastModel,
    visionModel,
    modelFallbacks,
    maxOutputTokens,
    maxLlmConcurrent: parsePositiveInt(options.maxLlmConcurrent ?? env.AI_MAX_LLM_CONCURRENT, 5, 1, 8),
    maxExternalToolConcurrent: parsePositiveInt(options.maxExternalToolConcurrent ?? env.AI_MAX_TOOL_CONCURRENT, 5, 1, 8),
    governanceDir,
    skillsDir,
    githubToken: String(options.githubToken ?? env.GITHUB_TOKEN ?? '').trim(),
    fxBase: String(options.fxBase ?? env.FX_API_BASE ?? 'https://api.fxtwitter.com').replace(/\/+$/, ''),
    twitterApiIoKey: String(options.twitterApiIoKey ?? env.TWITTERAPI_IO_KEY ?? '').trim(),
    proxyPoolUrls: options.proxyPoolUrls ?? env.PROXY_POOL_URLS ?? '',
    rpcUrls: options.rpcUrls ?? parseRpcUrlsEnv(env.RPC_URLS_JSON),
    publicAppUrl: String(options.publicAppUrl ?? env.PUBLIC_APP_URL ?? 'http://127.0.0.1:3480').replace(/\/+$/, ''),
    autoApplySkillPatches: Boolean(options.autoApplySkillPatches),
    fetchFn: options.fetchFn ?? globalThis.fetch,
    nowFn: options.nowFn ?? (() => Date.now()),
  };
}
