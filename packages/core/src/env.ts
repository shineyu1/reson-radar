/**
 * Fail-Fast & Fail-Closed Zod Environment Guard.
 * Derived from hardened commit `6c76e59:listing-v3/src/api/v1/prod-env-guard.mjs`.
 */

import path from 'node:path';
import { z } from 'zod';
import { FORBIDDEN_FAKE_BOT_USERNAMES } from './constants.js';

export const REQUIRED_PRODUCTION_ENV_KEYS = Object.freeze([
  'ADMIN_API_TOKEN',
  'INTERNAL_INGEST_TOKEN',
  'AUTH_SESSION_SALT',
  'PUBLIC_APP_URL',
  'OFFICIAL_TG_BOT_USERNAME',
  'OFFICIAL_TG_WEBHOOK_SECRET',
  'BEPUSDT_API_TOKEN',
  'FEISHU_BOSS_WEBHOOK_URL',
] as const);

export const PLACEHOLDER_SECRET_RE = /^(change_me|your_|placeholder|example|dummy|todo|replace_me)/i;
const LOCALHOST_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i;

export function isMissingOrPlaceholderSecret(rawValue: unknown): boolean {
  const trimmed = String(rawValue ?? '').trim();
  return trimmed.length === 0 || PLACEHOLDER_SECRET_RE.test(trimmed);
}

function parseBoolFlag(raw: unknown, fallback: boolean): boolean {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return fallback;
}

function parseNumber(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export class EnvValidationError extends Error {
  readonly code = 'ENV_VALIDATION_FAILED';
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`AlphaRadar Fail-Fast environment validation failed:\n- ${issues.join('\n- ')}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  RESON_ROLE: z.enum(['all', 'web', 'worker']).default('all'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3480),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  WORKER_INTERNAL_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  RESON_WORKER_INTERNAL_URL: z.string().trim().default('http://127.0.0.1:3002'),
  WORKER_INTERNAL_TOKEN: z.string().trim().default(''),
  PUBLIC_APP_URL: z.string().trim().default(''),
  TRUST_PROXY: z.unknown().transform((v) => parseBoolFlag(v, false)),

  ADMIN_API_TOKEN: z.string().trim().default(''),
  INTERNAL_INGEST_TOKEN: z.string().trim().default(''),
  AUTH_SESSION_SALT: z.string().trim().default(''),

  DATA_DIR: z.string().trim().default('./data'),
  APP_DB_PATH: z.string().trim().default(''),
  INTEL_DB_PATH: z.string().trim().default(''),
  GOVERNANCE_DIR: z.string().trim().default('./governance'),

  BRAIN_ENGINE: z.enum(['stub', 'mastra']).default('stub'),
  AI_BASE_URL: z.string().trim().default('http://127.0.0.1:3425/v1'),
  AI_API_KEY: z.string().trim().default('magpie'),
  DEEPSEEK_API_KEY: z.string().trim().default(''),
  AI_GATEWAY_URL: z.string().trim().default(''),
  AI_GATEWAY_API_KEY: z.string().trim().default(''),
  AI_MODEL_PRIMARY: z.string().trim().default('group/group'),
  AI_MODEL_FAST: z.string().trim().default('group/group'),
  AI_MODEL_VISION: z.string().trim().default('group/group'),
  AI_MODEL_FALLBACKS: z
    .string()
    .trim()
    .default('trae-cn/deepseek-v4.1-flash-max,workbuddy/deepseek-v4.1-flash,group/hy4-flash-free,group/never-stuck'),
  AI_MAX_OUTPUT_TOKENS: z.unknown().transform((v) => Math.max(256, Math.min(32768, Math.floor(parseNumber(v, 4096))))),

  FX_API_BASE: z.string().trim().default('https://api.fxtwitter.com'),
  PROXY_POOL_URLS: z.string().trim().default(''),
  TWITTERAPI_IO_KEY: z.string().trim().default(''),
  GITHUB_TOKEN: z.string().trim().default(''),
  GOPLUS_API_KEY: z.string().trim().default(''),
  RPC_URLS_JSON: z.string().trim().default('{}'),

  OFFICIAL_TG_BOT_TOKEN: z.string().trim().default(''),
  OFFICIAL_TG_BOT_USERNAME: z.string().trim().default(''),
  OFFICIAL_TG_WEBHOOK_SECRET: z.string().trim().default(''),
  OFFICIAL_TG_BOT_POLLING: z.unknown().transform((v) => parseBoolFlag(v, true)),
  FEISHU_ENABLED: z.unknown().transform((v) => parseBoolFlag(v, false)),
  DELIVERY_DRY_RUN: z.unknown().transform((v) => parseBoolFlag(v, true)),
  OUTBOX_LOOP_ENABLED: z.unknown().transform((v) => parseBoolFlag(v, true)),
  DELIVERY_CREDENTIAL_KEY: z.string().trim().default(''),
  ZERO_CHAIN_DEPLOY_ALERT_ENABLED: z.unknown().transform((v) => parseBoolFlag(v, true)),
  TG_GROUP_BROADCAST_ENABLED: z.unknown().transform((v) => parseBoolFlag(v, true)),

  FEISHU_BOSS_WEBHOOK_URL: z.string().trim().default(''),
  FEISHU_BOSS_SIGNING_SECRET: z.string().trim().default(''),
  FEISHU_BOSS_DRY_RUN: z.unknown().transform((v) => parseBoolFlag(v, true)),

  EMAIL_OTP_MODE: z.enum(['smtp', 'dev_console']).default('dev_console'),
  RETURN_PLAINTEXT_OTP: z.unknown().transform((v) => parseBoolFlag(v, false)),
  SMTP_HOST: z.string().trim().default(''),
  SMTP_PORT: z.unknown().transform((v) => parseNumber(v, 587)),
  SMTP_SECURE: z.unknown().transform((v) => parseBoolFlag(v, false)),
  SMTP_USER: z.string().trim().default(''),
  SMTP_PASS: z.string().trim().default(''),
  SMTP_FROM: z.string().trim().default('AlphaRadar <noreply@example.com>'),

  BEPUSDT_BASE_URL: z.string().trim().default('http://127.0.0.1:8000'),
  BEPUSDT_API_TOKEN: z.string().trim().default(''),
  BEPUSDT_MOCK_MODE: z.unknown().transform((v) => parseBoolFlag(v, false)),
  PRO_PERSONAL_PRICE_USD: z.unknown().transform((v) => parseNumber(v, 29)),
  PRO_CURATOR_PRICE_USD: z.unknown().transform((v) => parseNumber(v, 99)),

  LEGACY_RADAR_DB_PATH: z.string().trim().default(''),
  LEGACY_3CHAIN_PACK_PATH: z.string().trim().default(''),
});

export interface AppEnv extends z.infer<typeof RawEnvSchema> {
  resolvedAppDbPath: string;
  resolvedIntelDbPath: string;
  resolvedAiBaseUrl: string;
  resolvedAiApiKey: string;
  aiModelFallbacks: string[];
  proxyPoolList: string[];
  rpcUrls: Record<string, string>;
}

const SECRET_TOKEN_REDACT_RE = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,})\b/g;

export function redactSecrets(text: string): string {
  return String(text ?? '').replace(SECRET_TOKEN_REDACT_RE, '[REDACTED_SECRET]');
}

export function normalizeBotUsername(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '');
}

export function validateProductionEnv(rawEnv: Record<string, string | undefined> = process.env): {
  ok: true;
  enforced: boolean;
} {
  const nodeEnv = String(rawEnv.NODE_ENV ?? 'development').trim().toLowerCase();
  if (nodeEnv !== 'production') {
    return { ok: true, enforced: false };
  }

  const issues: string[] = [];

  for (const key of REQUIRED_PRODUCTION_ENV_KEYS) {
    if (isMissingOrPlaceholderSecret(rawEnv[key])) {
      issues.push(`Missing or placeholder required production variable: ${key}`);
    }
  }

  const botUsername = normalizeBotUsername(rawEnv.OFFICIAL_TG_BOT_USERNAME ?? '');
  if (botUsername && FORBIDDEN_FAKE_BOT_USERNAMES.has(botUsername.toLowerCase())) {
    issues.push(`OFFICIAL_TG_BOT_USERNAME "${botUsername}" is a forbidden fake/hijacked placeholder`);
  }

  const publicUrl = String(rawEnv.PUBLIC_APP_URL ?? '').trim();
  if (publicUrl) {
    if (!/^https?:\/\/\S+$/i.test(publicUrl)) {
      issues.push(`PUBLIC_APP_URL must be a valid http(s) URL (got "${publicUrl}")`);
    } else if (LOCALHOST_URL_RE.test(publicUrl)) {
      issues.push(`PUBLIC_APP_URL cannot point to localhost/127.0.0.1 in production`);
    }
  }

  if (parseBoolFlag(rawEnv.BEPUSDT_MOCK_MODE, false)) {
    issues.push('BEPUSDT_MOCK_MODE=1 is strictly forbidden in NODE_ENV=production');
  }

  const emailMode = String(rawEnv.EMAIL_OTP_MODE ?? '').trim().toLowerCase();
  if (emailMode === 'dev_console' || parseBoolFlag(rawEnv.RETURN_PLAINTEXT_OTP, false)) {
    issues.push('Plaintext OTP / EMAIL_OTP_MODE=dev_console is strictly forbidden in NODE_ENV=production');
  }

  const feishuBoss = String(rawEnv.FEISHU_BOSS_WEBHOOK_URL ?? '').trim();
  if (feishuBoss && !isMissingOrPlaceholderSecret(feishuBoss) && !/^https:\/\/\S+$/i.test(feishuBoss)) {
    issues.push('FEISHU_BOSS_WEBHOOK_URL must be an https:// webhook URL in production');
  }

  const brainEngine = String(rawEnv.BRAIN_ENGINE ?? 'stub').trim().toLowerCase();
  if (brainEngine === 'mastra') {
    const aiKey = rawEnv.AI_API_KEY || rawEnv.DEEPSEEK_API_KEY || rawEnv.AI_GATEWAY_API_KEY;
    if (isMissingOrPlaceholderSecret(aiKey)) {
      issues.push('BRAIN_ENGINE=mastra in production requires a non-placeholder AI_API_KEY or DEEPSEEK_API_KEY');
    }
  }

  if (issues.length > 0) {
    throw new EnvValidationError(issues);
  }

  return { ok: true, enforced: true };
}

export function parseEnv(rawEnv: Record<string, string | undefined> = process.env): AppEnv {
  validateProductionEnv(rawEnv);

  const normalizedInput: Record<string, unknown> = { ...rawEnv };
  if (!normalizedInput.NODE_ENV) normalizedInput.NODE_ENV = 'development';
  if (!normalizedInput.BRAIN_ENGINE) normalizedInput.BRAIN_ENGINE = 'stub';
  if (!normalizedInput.EMAIL_OTP_MODE) {
    normalizedInput.EMAIL_OTP_MODE =
      String(normalizedInput.NODE_ENV).toLowerCase() === 'production' ? 'smtp' : 'dev_console';
  }

  const parsed = RawEnvSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`);
    throw new EnvValidationError(issues);
  }

  const data = parsed.data;
  const normalizedBot = normalizeBotUsername(data.OFFICIAL_TG_BOT_USERNAME);
  if (normalizedBot && FORBIDDEN_FAKE_BOT_USERNAMES.has(normalizedBot.toLowerCase())) {
    throw new EnvValidationError([
      `OFFICIAL_TG_BOT_USERNAME "${normalizedBot}" is forbidden (never hardcode fake bot usernames)`,
    ]);
  }

  const dataDir = path.resolve(data.DATA_DIR);
  const resolvedAppDbPath =
    data.APP_DB_PATH === ':memory:'
      ? ':memory:'
      : data.APP_DB_PATH
        ? path.resolve(data.APP_DB_PATH)
        : path.join(dataDir, 'app.db');
  const resolvedIntelDbPath =
    data.INTEL_DB_PATH === ':memory:'
      ? ':memory:'
      : data.INTEL_DB_PATH
        ? path.resolve(data.INTEL_DB_PATH)
        : path.join(dataDir, 'intel.db');

  const proxyPoolList = data.PROXY_POOL_URLS
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\/|^socks5h?:\/\//i.test(s));

  let rpcUrls: Record<string, string> = {};
  if (data.RPC_URLS_JSON && data.RPC_URLS_JSON !== '{}') {
    try {
      const obj = JSON.parse(data.RPC_URLS_JSON);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        rpcUrls = Object.fromEntries(
          Object.entries(obj)
            .filter(([, v]) => typeof v === 'string' && /^https?:\/\//i.test(v))
            .map(([k, v]) => [k.toLowerCase(), String(v)]),
        );
      }
    } catch {
      throw new EnvValidationError(['RPC_URLS_JSON must be valid JSON object mapping chain slugs to URLs']);
    }
  }

  const normalizedAiBaseUrl = (data.AI_BASE_URL || data.AI_GATEWAY_URL || 'http://127.0.0.1:3425/v1')
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');
  const resolvedAiApiKey =
    (rawEnv.AI_API_KEY?.trim() ||
      rawEnv.DEEPSEEK_API_KEY?.trim() ||
      rawEnv.AI_GATEWAY_API_KEY?.trim() ||
      data.AI_API_KEY ||
      'magpie');
  const aiModelFallbacks = data.AI_MODEL_FALLBACKS
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return {
    ...data,
    AI_BASE_URL: normalizedAiBaseUrl,
    OFFICIAL_TG_BOT_USERNAME: normalizedBot,
    FX_API_BASE: data.FX_API_BASE.replace(/\/+$/, ''),
    BEPUSDT_BASE_URL: data.BEPUSDT_BASE_URL.replace(/\/+$/, ''),
    PUBLIC_APP_URL: data.PUBLIC_APP_URL.replace(/\/+$/, ''),
    resolvedAppDbPath,
    resolvedIntelDbPath,
    resolvedAiBaseUrl: normalizedAiBaseUrl,
    resolvedAiApiKey,
    aiModelFallbacks,
    proxyPoolList,
    rpcUrls,
  };
}
