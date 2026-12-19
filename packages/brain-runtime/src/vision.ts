/**
 * Native OpenAI-Compatible `image_url` Vision OCR (DeepSeek flash / HY4 flash on Magpie or VPS).
 * Strictly rejects ALL video inputs (.mp4, .webm, .mov, .m3u8, video.twimg.com, data:video/).
 * Automatically falls back across available gateway flash models on transient 429/5xx errors.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedBrainRuntimeConfig } from './config.js';
import { appendAiCallLog } from './ai-call-logger.js';
import type { MastraGatewayClient } from './gateway.js';
import { isVideoUrlOrPath } from './payload-trimmer.js';
import { redactError, redactSecrets } from './redaction.js';

export interface VisionOcrInput {
  prompt?: string;
  imagePath?: string;
  imageUrl?: string;
  imageBase64?: string;
  mimeType?: string;
  timeoutMs?: number;
  maxTokens?: number;
}

export interface VisionOcrResult {
  ok: boolean;
  provider: 'primary' | 'fallback';
  modelId: string;
  content: string;
  latencyMs: number;
  errorCode: string | null;
  error: string | null;
}

function inferImageMimeType(filePath: string, explicit?: string): string {
  if (explicit && explicit.startsWith('image/')) return explicit;
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function resolveImageUrlPayload(
  input: VisionOcrInput,
): { ok: true; url: string } | { ok: false; errorCode: string; error: string } {
  const rawUrl = String(input.imageUrl || '').trim();
  const rawPath = String(input.imagePath || '').trim();
  const rawB64 = String(input.imageBase64 || '').trim();

  if (isVideoUrlOrPath(rawUrl) || isVideoUrlOrPath(rawPath) || isVideoUrlOrPath(rawB64)) {
    return {
      ok: false,
      errorCode: 'VIDEO_REJECTED',
      error: 'Video media is strictly rejected; only static poster images (photos) are allowed.',
    };
  }

  if (rawUrl) {
    if (!/^https?:\/\/\S+$/i.test(rawUrl) && !rawUrl.startsWith('data:image/')) {
      return { ok: false, errorCode: 'INVALID_IMAGE_URL', error: 'imageUrl must be an http(s) URL or data:image URI' };
    }
    return { ok: true, url: rawUrl };
  }

  if (rawB64) {
    const uri = rawB64.startsWith('data:image/')
      ? rawB64
      : `data:${input.mimeType || 'image/png'};base64,${rawB64}`;
    return { ok: true, url: uri };
  }

  if (rawPath) {
    if (!fs.existsSync(rawPath)) {
      return { ok: false, errorCode: 'IMAGE_NOT_FOUND', error: `Image file not found: ${path.basename(rawPath)}` };
    }
    const buf = fs.readFileSync(rawPath);
    const mime = inferImageMimeType(rawPath, input.mimeType);
    return { ok: true, url: `data:${mime};base64,${buf.toString('base64')}` };
  }

  return { ok: false, errorCode: 'MISSING_IMAGE_INPUT', error: 'Provide imageUrl, imagePath, or imageBase64' };
}

const BLIND_VISION_REFUSAL_PATTERNS: readonly RegExp[] = [
  /(?:don'?t|do\s+not|cannot|can'?t|unable\s+to)\s+(?:see|view|read|access|process|inspect|receive)\s+(?:an?|any|the|your)\s+(?:image|poster|picture|photo|attachment|file)/i,
  /no\s+(?:image|poster|picture|photo)\s+(?:was\s+)?(?:attached|provided|found|received|included|uploaded)/i,
  /please\s+(?:upload|attach|provide|share|send)\s+(?:the\s+|an?\s+)?(?:image|poster|picture|photo)/i,
  /as\s+a\s+text[- ]only\s+(?:ai|model|language\s+model)/i,
  /未(?:检测到|收到|附带|看到|上传)(?:任何)?(?:图片|海报|图像)|无法(?:查看|识别|读取|访问)(?:图片|海报|图像)|请(?:上传|附带|提供)(?:该)?(?:图片|海报|图像)|纯文本模型/i,
];

export function isBlindVisionRefusal(content: string): boolean {
  const text = String(content || '').trim();
  if (!text) return true;
  return BLIND_VISION_REFUSAL_PATTERNS.some((re) => re.test(text));
}

async function callVisionEndpoint(params: {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  prompt: string;
  imageUrl: string;
  maxTokens: number;
  timeoutMs: number;
  fetchFn: typeof globalThis.fetch;
}): Promise<{ ok: boolean; modelId: string; content: string; latencyMs: number; error: string | null }> {
  const startedAt = Date.now();
  const endpoint = `${params.baseUrl}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`;

  try {
    const res = await params.fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: params.modelId,
        temperature: 0,
        max_tokens: params.maxTokens,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: params.prompt },
              { type: 'image_url', image_url: { url: params.imageUrl } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(params.timeoutMs),
    });

    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const errText = redactSecrets(await res.text().catch(() => '')).slice(0, 240);
      appendAiCallLog({ ts: new Date().toISOString(), caller: 'vision', model: params.modelId, status: res.status, ok: false, latency_ms: latencyMs, error: `HTTP ${res.status}: ${errText}`.slice(0, 200) });
      return { ok: false, modelId: params.modelId, content: '', latencyMs, error: `HTTP ${res.status}: ${errText}` };
    }

    const body = (await res.json()) as {
      model?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      choices?: Array<{ message?: { content?: string } }>;
    };
    appendAiCallLog({
      ts: new Date().toISOString(), caller: 'vision', model: body?.model || params.modelId, status: res.status, ok: true, latency_ms: latencyMs,
      ...(Number.isFinite(Number(body?.usage?.prompt_tokens)) ? { prompt_tokens: Number(body?.usage?.prompt_tokens) } : {}),
      ...(Number.isFinite(Number(body?.usage?.completion_tokens)) ? { completion_tokens: Number(body?.usage?.completion_tokens) } : {}),
      ...(Number.isFinite(Number(body?.usage?.total_tokens)) ? { total_tokens: Number(body?.usage?.total_tokens) } : {}),
    });
    const content = redactSecrets(String(body?.choices?.[0]?.message?.content || '').trim());
    if (!content) {
      return { ok: false, modelId: body?.model || params.modelId, content: '', latencyMs, error: 'Empty vision response' };
    }
    if (isBlindVisionRefusal(content)) {
      return {
        ok: false,
        modelId: body?.model || params.modelId,
        content: '',
        latencyMs,
        error: `BLIND_MODEL_NO_IMAGE_REFUSAL: ${content.slice(0, 120)}`,
      };
    }
    return {
      ok: true,
      modelId: body?.model || params.modelId,
      content,
      latencyMs,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      modelId: params.modelId,
      content: '',
      latencyMs: Date.now() - startedAt,
      error: redactError(err),
    };
  }
}

const PREFERRED_VISION_MODEL = 'trae-cn/deepseek-v4.1-flash-max';
const VISION_EXCLUDED_RE = /^workbuddy\/|hy4/i;
const ROTATING_WORKBUDDY_GROUPS = new Set(['group/group', 'group/never-stuck', 'group/deepseek']);

export function selectVisionCandidates(rawCandidates: string[]): string[] {
  const unique = [...new Set(rawCandidates.map((m) => String(m || '').trim()).filter(Boolean))];
  const filtered = unique.filter((m) => !VISION_EXCLUDED_RE.test(m));
  let pool = filtered.length > 0 ? filtered : unique;
  const preferredIdx = pool.findIndex((m) => m.toLowerCase() === PREFERRED_VISION_MODEL);
  if (preferredIdx >= 0) {
    const [pref] = pool.splice(preferredIdx, 1);
    // Exclude rotating groups that route 50% to WorkBuddy (HTTP 400 11133 on images) when trae-cn is available
    pool = [pref!, ...pool.filter((m) => !ROTATING_WORKBUDDY_GROUPS.has(m.toLowerCase()))];
  }
  return pool.slice(0, 5);
}

export async function runPosterVisionOcr(
  config: ResolvedBrainRuntimeConfig,
  gateway: MastraGatewayClient,
  input: VisionOcrInput,
): Promise<VisionOcrResult> {
  const resolvedImg = resolveImageUrlPayload(input);
  if (!resolvedImg.ok) {
    return {
      ok: false,
      provider: 'primary',
      modelId: config.visionModel,
      content: '',
      latencyMs: 0,
      errorCode: resolvedImg.errorCode,
      error: resolvedImg.error,
    };
  }

  const prompt =
    String(input.prompt || '').trim() ||
    'Extract all visible text from this poster image verbatim: project name, chain name/ID, dates/times, contract address, and mint/price rules.';
  const maxTokens = Math.min(config.maxOutputTokens, input.maxTokens ?? 1600);
  const timeoutMs = input.timeoutMs ?? 45_000;
  const candidates = selectVisionCandidates(await gateway.getCandidateModels(config.visionModel));

  const release = await gateway.llmSemaphore.acquire(5);
  try {
    let lastError: string | null = null;
    let lastLatency = 0;
    let lastModel = candidates[0] || config.visionModel;

    for (const modelId of candidates) {
      lastModel = modelId;
      const attempt = await callVisionEndpoint({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        modelId,
        prompt,
        imageUrl: resolvedImg.url,
        maxTokens,
        timeoutMs,
        fetchFn: config.fetchFn,
      });
      lastLatency = attempt.latencyMs;
      if (attempt.ok) {
        return {
          ok: true,
          provider: 'primary',
          modelId: attempt.modelId,
          content: attempt.content,
          latencyMs: attempt.latencyMs,
          errorCode: null,
          error: null,
        };
      }
      lastError = attempt.error;
    }

    if (config.fallbackBaseUrl) {
      const fb = await callVisionEndpoint({
        baseUrl: config.fallbackBaseUrl,
        apiKey: config.fallbackApiKey,
        modelId: config.visionModel,
        prompt,
        imageUrl: resolvedImg.url,
        maxTokens: Math.min(1024, maxTokens),
        timeoutMs,
        fetchFn: config.fetchFn,
      });
      return {
        ok: fb.ok,
        provider: 'fallback',
        modelId: fb.modelId,
        content: fb.content,
        latencyMs: fb.latencyMs,
        errorCode: fb.ok ? null : 'VISION_FALLBACK_FAILED',
        error: fb.error,
      };
    }

    return {
      ok: false,
      provider: 'primary',
      modelId: lastModel,
      content: '',
      latencyMs: lastLatency,
      errorCode: 'VISION_CALL_FAILED',
      error: lastError,
    };
  } finally {
    release();
  }
}
