/**
 * OpenAI-Compatible Provider, Priority Semaphore, Model Discovery & Multi-Model Fallback.
 * Defaults to FREE local Magpie gateway (`http://127.0.0.1:3425/v1`, `magpie`),
 * dynamically discovers `/v1/models` (DeepSeek flash / HY4 flash), and cleanly falls back
 * across alternate models on transient 429/5xx upstream provider errors.
 */

import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { appendAiCallLog, extractTokenUsageSafely } from './ai-call-logger.js';
import type { ResolvedBrainRuntimeConfig } from './config.js';
import { redactError, redactSecrets } from './redaction.js';

export class PrioritySemaphore {
  private active = 0;
  private queue: Array<{ priority: number; resolve: () => void; reject: (err: unknown) => void }> = [];

  constructor(private readonly maxConcurrent: number) {}

  async acquire(priority = 0, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error('ABORTED');
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return () => this.release();
    }
    await new Promise<void>((resolve, reject) => {
      const entry = { priority, resolve, reject };
      this.queue.push(entry);
      this.queue.sort((a, b) => b.priority - a.priority);
      const onAbort = () => {
        this.queue = this.queue.filter((x) => x !== entry);
        reject(signal?.reason ?? new Error('ABORTED'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return () => this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) {
      this.active += 1;
      next.resolve();
    }
  }

  stats(): { active: number; queued: number; maxConcurrent: number } {
    return { active: this.active, queued: this.queue.length, maxConcurrent: this.maxConcurrent };
  }
}

export interface GatewayModelResolution {
  baseUrl: string;
  modelId: string;
  candidateModels: string[];
  allModels: string[];
  supportsVision: boolean;
  gatewayHealthy: boolean;
  latencyMs: number;
  error: string | null;
}

const TRANSIENT_FALLBACK_ERR_RE =
  /429|rate\s*limit|too\s+many\s+requests|500|502|503|504|overloaded|upstream|timeout|timed?\s*out|econnreset|model.*not.*found|no\s+available\s+channel|maximum\s+output\s+length|AGENT_STREAM_ERROR|finishReason.*length|produced\s+no\s+text|invalid\s+json|untranslated_english|converting\s+tool\s+call\s+input/i;

export class MastraGatewayClient {
  readonly llmSemaphore: PrioritySemaphore;
  readonly toolSemaphore: PrioritySemaphore;
  private cachedResolution: GatewayModelResolution | null = null;

  constructor(private readonly config: ResolvedBrainRuntimeConfig) {
    this.llmSemaphore = new PrioritySemaphore(config.maxLlmConcurrent);
    this.toolSemaphore = new PrioritySemaphore(config.maxExternalToolConcurrent);
  }

  private buildHeaders(apiKey = this.config.apiKey): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    return headers;
  }

  private rankModels(preferred: string, available: string[]): string[] {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const add = (id: string) => {
      const clean = id.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      ordered.push(clean);
    };

    const matchInAvailable = (target: string): string | null => {
      if (available.length === 0) return target;
      return (
        available.find((m) => m === target) ||
        available.find((m) => m.toLowerCase() === target.toLowerCase()) ||
        null
      );
    };

    const prefMatch = matchInAvailable(preferred);
    if (prefMatch) add(prefMatch);

    for (const fb of this.config.modelFallbacks) {
      const m = matchInAvailable(fb);
      if (m) add(m);
    }

    // Auto-discover DeepSeek flash or HY4 flash models from /v1/models
    for (const m of available) {
      if (/deepseek.*flash/i.test(m)) add(m);
    }
    for (const m of available) {
      if (/deepseek/i.test(m)) add(m);
    }
    if (ordered.length === 0) {
      for (const m of available) {
        if (/hy4.*flash|hy4flash/i.test(m)) add(m);
      }
    }
    if (ordered.length === 0 && available.length > 0) {
      add(available[0]!);
    }
    if (ordered.length === 0) {
      add(preferred);
    }
    return ordered;
  }

  async resolveModel(opts: {
    forceRefresh?: boolean;
    preferredModel?: string;
    timeoutMs?: number;
  } = {}): Promise<GatewayModelResolution> {
    const preferred = (opts.preferredModel || this.config.primaryModel).trim();
    if (this.cachedResolution && this.cachedResolution.gatewayHealthy && !opts.forceRefresh) {
      const candidates = this.rankModels(preferred, this.cachedResolution.allModels);
      return {
        ...this.cachedResolution,
        modelId: candidates[0] || preferred,
        candidateModels: candidates,
      };
    }

    const startedAt = Date.now();
    const modelsUrl = `${this.config.baseUrl}/models`;
    try {
      const res = await this.config.fetchFn(modelsUrl, {
        method: 'GET',
        headers: this.buildHeaders(),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 6_000),
      });
      const latencyMs = Date.now() - startedAt;

      if (!res.ok) {
        const bodyErr = redactSecrets(await res.text().catch(() => '')).slice(0, 200);
        return {
          baseUrl: this.config.baseUrl,
          modelId: preferred,
          candidateModels: this.rankModels(preferred, []),
          allModels: [],
          supportsVision: false,
          gatewayHealthy: false,
          latencyMs,
          error: `Gateway /models HTTP ${res.status}: ${bodyErr}`,
        };
      }

      const payload = (await res.json()) as {
        data?: Array<{ id?: string; input_modalities?: string[] }>;
        models?: Array<string | { id?: string; input_modalities?: string[] }>;
      };
      const rawList = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : [];
      const entries = rawList
        .map((m) =>
          typeof m === 'string'
            ? { id: m.trim(), input_modalities: [] as string[] }
            : {
                id: String(m?.id || '').trim(),
                input_modalities: Array.isArray(m?.input_modalities) ? m.input_modalities : [],
              },
        )
        .filter((e) => e.id.length > 0);

      const allModels = entries.map((e) => e.id);
      const candidateModels = this.rankModels(preferred, allModels);
      const chosenId = candidateModels[0] || preferred;
      const chosenMeta = entries.find((e) => e.id === chosenId);
      const supportsVision =
        Boolean(chosenMeta?.input_modalities?.includes('image')) ||
        /group\/group|flash|vision|vl|deepseek|hy4/i.test(chosenId);

      const resolution: GatewayModelResolution = {
        baseUrl: this.config.baseUrl,
        modelId: chosenId,
        candidateModels,
        allModels,
        supportsVision,
        gatewayHealthy: allModels.length > 0,
        latencyMs,
        error: allModels.length > 0 ? null : 'Gateway returned empty model list',
      };
      if (resolution.gatewayHealthy) {
        this.cachedResolution = resolution;
      }
      return resolution;
    } catch (err) {
      return {
        baseUrl: this.config.baseUrl,
        modelId: preferred,
        candidateModels: this.rankModels(preferred, []),
        allModels: [],
        supportsVision: false,
        gatewayHealthy: false,
        latencyMs: Date.now() - startedAt,
        error: redactError(err),
      };
    }
  }

  async getCandidateModels(preferredModel?: string): Promise<string[]> {
    const preferred = (preferredModel || this.config.primaryModel).trim();
    if (!this.cachedResolution) {
      await this.resolveModel({ preferredModel: preferred, timeoutMs: 3_500 }).catch(() => null);
    }
    return this.rankModels(preferred, this.cachedResolution?.allModels ?? []);
  }

  createChatModel(opts: { modelId?: string; priority?: number; caller?: string } = {}) {
    const modelId = (opts.modelId || this.cachedResolution?.modelId || this.config.primaryModel).trim();
    const priority = opts.priority ?? 0;
    const caller = opts.caller || 'llm';

    const limitedFetch: typeof fetch = async (input, init) => {
      const hardTimeout = AbortSignal.timeout(caller.startsWith('fast-lane') ? 12_000 : 50_000);
      const effectiveSignal = init?.signal ? AbortSignal.any([init.signal, hardTimeout]) : hardTimeout;
      const release = await this.llmSemaphore.acquire(priority, effectiveSignal);
      const startedAt = Date.now();
      try {
        const res = await this.config.fetchFn(input, { ...(init || {}), signal: effectiveSignal });
        const latency_ms = Date.now() - startedAt;
        const usage = res.ok ? await extractTokenUsageSafely(res) : {};
        appendAiCallLog({
          ts: new Date().toISOString(), caller, model: modelId, status: res.status,
          ok: res.ok, latency_ms, ...usage,
        });
        return res;
      } catch (err) {
        const msg = redactError(err);
        appendAiCallLog({
          ts: new Date().toISOString(), caller, model: modelId, status: 0,
          ok: false, latency_ms: Date.now() - startedAt, error: msg.slice(0, 200),
        });
        throw new Error(msg);
      } finally {
        release();
      }
    };

    const provider = createOpenAICompatible({
      name: 'alpharadar-gateway',
      baseURL: this.config.baseUrl,
      apiKey: this.config.apiKey || 'magpie',
      supportsStructuredOutputs: true,
      fetch: limitedFetch,
    });

    return {
      modelId,
      model: provider.chatModel(modelId),
    };
  }

  /**
   * Executes a Mastra agent call with automatic fallback across DeepSeek/HY4 flash models
   * when an upstream provider returns a transient 429/5xx/channel error.
   */
  async runWithModelFallback<T>(
    opts: { preferredModel?: string; priority?: number; maxAttempts?: number; caller?: string },
    runner: (ctx: { model: ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>; modelId: string }) => Promise<T>,
  ): Promise<{ value: T; modelId: string; attempts: number }> {
    const candidates = await this.getCandidateModels(opts.preferredModel);
    const limit = Math.max(1, Math.min(opts.maxAttempts ?? 3, candidates.length));
    let lastErr: unknown = null;

    for (let i = 0; i < limit; i += 1) {
      const modelId = candidates[i]!;
      const { model } = this.createChatModel({ modelId, priority: opts.priority, caller: opts.caller });
      try {
        const value = await runner({ model, modelId });
        return { value, modelId, attempts: i + 1 };
      } catch (err) {
        lastErr = err;
        const msg = redactError(err);
        const shouldRetry = i + 1 < limit && TRANSIENT_FALLBACK_ERR_RE.test(msg);
        if (!shouldRetry) break;
      }
    }

    throw new Error(redactError(lastErr || 'Model execution failed'));
  }
}
