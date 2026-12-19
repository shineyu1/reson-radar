/**
 * Per-turn Verified Evidence Collector & DB Write Batch Guard.
 * Bridges @reson/tools EvidenceRef <-> @reson/brain-contract EvidenceRefSchema,
 * tracks verified toolOk: true citations, prompt-injection detections, rejected videos,
 * and enforces <= 3 DB writes per turn.
 */

import type { EvidenceRef as ContractEvidenceRef } from '@reson/core';
import type { EvidenceRef as ToolEvidenceRef } from '@reson/tools';
import { MAX_DB_WRITES_PER_TURN } from './config.js';
import { redactSecrets } from './redaction.js';

type ContractSourceType = ContractEvidenceRef['sourceType'];

const TOOL_TO_CONTRACT_SOURCE: Record<string, ContractSourceType> = {
  x_tweet: 'tweet',
  x_profile: 'profile',
  website: 'website',
  doc_page: 'docs',
  github: 'github',
  contract_rpc: 'contract',
  security_api: 'contract',
  tg_channel: 'tg_channel',
  db_snapshot: 'tool_result',
  manual: 'tool_result',
};

function isValidHttpUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function mapToolRefToContractRef(ref: ToolEvidenceRef): ContractEvidenceRef {
  const sourceType = TOOL_TO_CONTRACT_SOURCE[ref.source_type] ?? 'tool_result';
  const capturedAt = Number.isFinite(Date.parse(ref.fetched_at))
    ? new Date(ref.fetched_at).toISOString()
    : new Date().toISOString();
  return {
    sourceType,
    ...(isValidHttpUrl(ref.source_url) ? { url: ref.source_url } : {}),
    refId: `${ref.tool_name}:${ref.hash || ref.source_url.slice(0, 80)}`,
    capturedAt,
    ...(ref.excerpt ? { excerpt: redactSecrets(ref.excerpt).slice(0, 380) } : {}),
    toolOk: true,
  };
}

export interface FetchedProfileMetadata {
  avatarUrl?: string;
  followers?: number | null;
  createdAt?: string;
  displayName?: string;
  website?: string;
}

function normalizeAvatarUrl(raw: string | undefined): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/_normal(\.[a-z0-9]+)(?:[?#]|$)/i, (full, ext: string) =>
    full.replace(`_normal${ext}`, `_200x200${ext}`),
  );
}

export class TurnEvidenceCollector {
  private readonly refs: ContractEvidenceRef[] = [];
  private readonly seenKeys = new Set<string>();
  private readonly fetchedProfiles = new Map<string, FetchedProfileMetadata>();
  private readonly latestTweetAtByHandle = new Map<string, string>();
  public promptInjectionDetected = false;
  public videosRejectedCount = 0;
  public dbWritesCount = 0;
  public wroteProjectMemory = false;
  public wroteProject = false;
  public wroteSitrep = false;
  public readonly createdTaskHandles = new Set<string>();
  public readonly createdTaskKeys = new Set<string>();
  public readonly writtenEntityLinks = new Set<string>();
  public readonly toolCalls: Array<{ tool: string; ok: boolean }> = [];

  constructor(private readonly maxDbWrites = MAX_DB_WRITES_PER_TURN) {}

  addContractRef(ref: ContractEvidenceRef): void {
    const key = `${ref.sourceType}|${ref.refId}|${ref.url || ''}`;
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);
    this.refs.push({
      ...ref,
      ...(ref.excerpt ? { excerpt: redactSecrets(ref.excerpt).slice(0, 380) } : {}),
      toolOk: true,
    });
  }

  addToolRefs(refs: ToolEvidenceRef[] | undefined): void {
    for (const r of refs || []) {
      if (r && r.ok === true) {
        this.addContractRef(mapToolRefToContractRef(r));
      }
    }
  }

  recordToolCall(tool: string, ok: boolean): void {
    this.toolCalls.push({ tool, ok });
  }

  recordFetchedProfile(handle: string, meta: FetchedProfileMetadata): void {
    const key = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!key) return;
    const prev = this.fetchedProfiles.get(key) ?? {};
    const avatarUrl = normalizeAvatarUrl(meta.avatarUrl) || prev.avatarUrl || '';
    const followers =
      typeof meta.followers === 'number' && Number.isFinite(meta.followers) && meta.followers >= 0
        ? Math.round(meta.followers)
        : prev.followers;
    const createdAt = String(meta.createdAt || '').trim() || prev.createdAt || '';
    const displayName = String(meta.displayName || '').trim() || prev.displayName || '';
    const website = String(meta.website || '').trim() || prev.website || '';
    this.fetchedProfiles.set(key, { avatarUrl, followers, createdAt, displayName, website });
  }

  getFetchedProfile(handle: string): FetchedProfileMetadata | undefined {
    const key = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
    return key ? this.fetchedProfiles.get(key) : undefined;
  }

  recordLatestTweetAt(handle: string, timestamps: ReadonlyArray<string | null | undefined>): void {
    const key = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!key) return;
    let bestMs = Date.parse(this.latestTweetAtByHandle.get(key) || '');
    for (const raw of timestamps) {
      const ms = Date.parse(String(raw || '').trim());
      if (Number.isFinite(ms) && (!Number.isFinite(bestMs) || ms > bestMs)) bestMs = ms;
    }
    if (Number.isFinite(bestMs)) this.latestTweetAtByHandle.set(key, new Date(bestMs).toISOString());
  }

  getLatestTweetAt(handle: string): string {
    const key = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
    return key ? this.latestTweetAtByHandle.get(key) || '' : '';
  }

  canWriteDb(): boolean {
    return this.dbWritesCount < this.maxDbWrites;
  }

  consumeDbWriteSlot(): { allowed: boolean; count: number; limit: number } {
    if (this.dbWritesCount >= this.maxDbWrites) {
      return { allowed: false, count: this.dbWritesCount, limit: this.maxDbWrites };
    }
    this.dbWritesCount += 1;
    return { allowed: true, count: this.dbWritesCount, limit: this.maxDbWrites };
  }

  getContractRefs(fallbackRef?: ContractEvidenceRef): ContractEvidenceRef[] {
    if (this.refs.length > 0) return [...this.refs];
    return fallbackRef ? [fallbackRef] : [];
  }
}
