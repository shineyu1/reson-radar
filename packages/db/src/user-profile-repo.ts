/**
 * Wave 20 User Play Profile Repository (`user-profile-repo.ts`, <95 lines).
 * Stores per-user play style preferences (`play_profile_json` on `app.db.users`)
 * with strict `WHERE id = ?` tenant isolation.
 */

import type { DatabaseSync } from 'node:sqlite';

export const USER_PLAY_STYLES = ['all', 'zero_cost', 'boutique_single', 'multi_wallet_studio'] as const;
export type UserPlayStyle = (typeof USER_PLAY_STYLES)[number];

export interface UserPlayProfile {
  style: UserPlayStyle;
  preferred_chains: string[];
  max_entry_usd: number | null;
  updated_at: string;
}

export interface UserPlayProfilePatch {
  style?: UserPlayStyle;
  preferred_chains?: ReadonlyArray<string>;
  max_entry_usd?: number | null;
}

const VALID_STYLES = new Set<string>(USER_PLAY_STYLES);

function assertUserId(userId: string): string {
  const clean = String(userId ?? '').trim();
  if (!clean) {
    const err = new Error('Tenant isolation error: userId is required for play profile queries');
    (err as Error & { code: string }).code = 'TENANT_USER_ID_REQUIRED';
    throw err;
  }
  return clean;
}

function sanitizeChains(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const slug = String(item ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= 10) break;
  }
  return out;
}

function clampMaxEntryUsd(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(100_000, Math.max(0, Math.round(n))) : null;
}

function normalizeProfile(raw: Record<string, unknown> | null): UserPlayProfile {
  const styleRaw = typeof raw?.style === 'string' ? raw.style.trim() : '';
  return {
    style: VALID_STYLES.has(styleRaw) ? (styleRaw as UserPlayStyle) : 'all',
    preferred_chains: sanitizeChains(raw?.preferred_chains),
    max_entry_usd: clampMaxEntryUsd(raw?.max_entry_usd),
    updated_at: typeof raw?.updated_at === 'string' ? raw.updated_at : '',
  };
}

export class UserPlayProfileRepository {
  constructor(private readonly db: DatabaseSync) {}

  getPlayProfile(userId: string): UserPlayProfile {
    const uid = assertUserId(userId);
    const row = this.db.prepare('SELECT play_profile_json FROM users WHERE id = ? LIMIT 1').get(uid) as { play_profile_json?: string } | undefined;
    if (!row?.play_profile_json) return normalizeProfile(null);
    try {
      const parsed = JSON.parse(String(row.play_profile_json)) as Record<string, unknown>;
      return normalizeProfile(parsed && typeof parsed === 'object' ? parsed : null);
    } catch { return normalizeProfile(null); }
  }

  savePlayProfile(userId: string, patch: UserPlayProfilePatch, nowIso = new Date().toISOString()): UserPlayProfile {
    const uid = assertUserId(userId);
    const current = this.getPlayProfile(uid);
    if (patch.style !== undefined && !VALID_STYLES.has(String(patch.style))) {
      const err = new Error(`Invalid play profile style: ${String(patch.style)}`);
      (err as Error & { code: string }).code = 'INVALID_PLAY_STYLE';
      throw err;
    }
    const next: UserPlayProfile = {
      style: patch.style !== undefined ? (patch.style as UserPlayStyle) : current.style,
      preferred_chains: patch.preferred_chains !== undefined ? sanitizeChains(patch.preferred_chains) : current.preferred_chains,
      max_entry_usd: patch.max_entry_usd !== undefined ? clampMaxEntryUsd(patch.max_entry_usd) : current.max_entry_usd,
      updated_at: nowIso,
    };
    this.db.prepare('UPDATE users SET play_profile_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), nowIso, uid);
    return next;
  }
}
