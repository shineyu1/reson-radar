/**
 * Lightweight Append-Only AI Call JSONL Audit Logger (`ai-call-logger.ts`, <75 lines).
 * Writes 1 compact JSON line per LLM HTTP request to `data/logs/ai-calls.jsonl`
 * (or `AI_CALL_LOG_PATH`) with caller module, model, latency, HTTP status, token usage, and error.
 * Auto-disabled in `NODE_ENV=test` unless `AI_CALL_LOG_PATH` is explicitly configured.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface AiCallLogEntry {
  ts: string;
  caller: string;
  model: string;
  status: number;
  ok: boolean;
  latency_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  error?: string;
}

let ensuredDir = '';

function resolveLogPath(): string | null {
  const custom = String(process.env.AI_CALL_LOG_PATH || '').trim();
  if (custom) return custom;
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test') return null;
  if (String(process.env.AI_CALL_LOG_ENABLED || '1').trim() === '0') return null;
  return path.resolve(process.cwd(), 'data', 'logs', 'ai-calls.jsonl');
}

export function appendAiCallLog(entry: AiCallLogEntry): void {
  const filePath = resolveLogPath();
  if (!filePath) return;
  try {
    const dir = path.dirname(filePath);
    if (dir !== ensuredDir) {
      fs.mkdirSync(dir, { recursive: true });
      ensuredDir = dir;
    }
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    /* never interrupt LLM execution for log I/O */
  }
}

export async function extractTokenUsageSafely(res: Response): Promise<{
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}> {
  try {
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('json')) return {};
    const body = (await res.clone().json()) as {
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
    };
    const u = body?.usage;
    if (!u || typeof u !== 'object') return {};
    const pt = Number(u.prompt_tokens);
    const ctNum = Number(u.completion_tokens);
    const tt = Number(u.total_tokens);
    return {
      ...(Number.isFinite(pt) ? { prompt_tokens: pt } : {}),
      ...(Number.isFinite(ctNum) ? { completion_tokens: ctNum } : {}),
      ...(Number.isFinite(tt) ? { total_tokens: tt } : {}),
    };
  } catch {
    return {};
  }
}
