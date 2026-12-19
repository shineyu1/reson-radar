/**
 * Partner / Spin-Off Extractor (`spinoff-partner-extractor.ts`).
 * Reson V2.1: `spinoff_partner_extract` task generation & project stub seeding are
 * PERMANENTLY DISABLED to prevent priority-90 queue pollution from mature/post-TGE mentions.
 * Read-only literal verification helpers remain exported for backwards compatibility.
 */

import type { DatabaseSync } from 'node:sqlite';
import { HARD_INFRA_HANDLES, extractHandleString, extractVerifiedPartnerHandles } from '@reson/core';

export const SPINOFF_EXTRACTION_PERMANENTLY_DISABLED = true;

export interface SpinoffPartnerExtractParams {
  intelDb: DatabaseSync | null | undefined; parentHandle: string; candidateHandles?: ReadonlyArray<string>;
  rawEvidenceCorpus: string; chainSlug?: string; fallbackToCorpus?: boolean; maxHandles?: number; nowIso?: string;
}
export interface SpinoffPartnerExtractResult {
  verifiedHandles: string[]; rejectedHandles: string[]; seededHandles: string[];
  linkedHandles: string[]; enqueuedTaskIds: string[]; skippedExistingHandles: string[];
}

export function verifyExtractedPartnerHandles(
  candidates: unknown, rawEvidenceCorpus: string, selfHandle: string, maxCount = 3,
): { verified: string[]; rejected: string[] } {
  const cap = Math.max(1, Math.min(5, Math.floor(maxCount)));
  const literalSet = new Set(extractVerifiedPartnerHandles(rawEvidenceCorpus, selfHandle, HARD_INFRA_HANDLES));
  const verified: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(candidates) ? candidates : []) {
    const clean = extractHandleString(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    if (literalSet.has(clean)) { if (verified.length < cap) verified.push(clean); }
    else rejected.push(clean);
  }
  return { verified, rejected };
}

export function collectRawEvidenceCorpusForHandle(
  intelDb: DatabaseSync | null | undefined, handle: string, extraChunks: ReadonlyArray<string | undefined | null> = [],
): string {
  const parts = extraChunks.map((s) => String(s || '').trim()).filter(Boolean);
  const clean = extractHandleString(handle);
  if (!intelDb || !clean) return parts.join('\n');
  try {
    for (const r of intelDb.prepare(`SELECT payload_json FROM raw_events WHERE LOWER(project_handle) = ? ORDER BY received_at DESC LIMIT 10`).all(clean) as Array<{ payload_json?: string }>) {
      if (r.payload_json) parts.push(String(r.payload_json));
    }
  } catch { /* minimal fixture */ }
  try {
    for (const r of intelDb.prepare(`SELECT raw_text, summary_zh FROM signal_pool WHERE LOWER(project_handle) = ? ORDER BY event_occurred_at DESC LIMIT 10`).all(clean) as Array<{ raw_text?: string; summary_zh?: string }>) {
      if (r.raw_text || r.summary_zh) parts.push(String(r.raw_text || r.summary_zh));
    }
  } catch { /* minimal fixture */ }
  try {
    for (const r of intelDb.prepare(`SELECT text_excerpt FROM tracked_tweet_artifacts WHERE LOWER(project_handle) = ? ORDER BY captured_at DESC LIMIT 10`).all(clean) as Array<{ text_excerpt?: string }>) {
      if (r.text_excerpt) parts.push(String(r.text_excerpt));
    }
  } catch { /* minimal fixture */ }
  return parts.join('\n');
}

export function extractAndEnqueueSpinoffPartners(params: SpinoffPartnerExtractParams): SpinoffPartnerExtractResult {
  // Reson V2.1 hard kill-switch: never seed spinoff stubs or insert `spinoff_partner_extract` tasks.
  const rejectedHandles: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(params.candidateHandles) ? params.candidateHandles : []) {
    const clean = extractHandleString(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    rejectedHandles.push(clean);
  }
  return {
    verifiedHandles: [],
    rejectedHandles,
    seededHandles: [],
    linkedHandles: [],
    enqueuedTaskIds: [],
    skippedExistingHandles: [],
  };
}
