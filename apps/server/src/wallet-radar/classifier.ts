/**
 * Track B: Dual-Track Resonance Three-State Classifier, Rename-Risk Lookup & Privacy Sanitizer.
 * - Pure deterministic 0-Token classification:
 *   1. `shill_and_dump` (highest priority alert): social signal + net sell / remove_lp
 *   2. `social_plus_buy`: social signal + net buy / add_lp
 *   3. `watching_only`: social signal without on-chain buy/sell in window
 *   4. `none`: no social signal
 * - Strictly masks private handles & full wallet addresses for Guest/Free.
 */

import type { DatabaseSync } from 'node:sqlite';
import type {
  DualTrackResonanceItem,
  ProjectWalletResonanceSummary,
  WalletResonanceState,
} from './types.js';

export interface ResonanceClassificationInput {
  hasSocialSignal: boolean;
  buyUsd: number;
  sellUsd: number;
  hasBuyAction: boolean;
  hasSellAction: boolean;
  hasRemoveLp?: boolean;
}

export function classifyWalletResonance(input: ResonanceClassificationInput): WalletResonanceState {
  if (!input.hasSocialSignal) return 'none';

  const buyUsd = Math.max(0, Number(input.buyUsd || 0));
  const sellUsd = Math.max(0, Number(input.sellUsd || 0));

  // Highest priority: social hype + wallet dumping or pulling LP
  if (
    input.hasRemoveLp ||
    (input.hasSellAction && (sellUsd > buyUsd * 1.1 || (sellUsd > 0 && buyUsd === 0)))
  ) {
    return 'shill_and_dump';
  }

  // Confirmed skin-in-the-game: social attention + net on-chain buy
  if (input.hasBuyAction && buyUsd >= sellUsd) {
    return 'social_plus_buy';
  }

  return 'watching_only';
}

export function maskWalletAddress(address: string): string {
  const clean = String(address || '').trim();
  if (clean.length <= 12) return clean ? `${clean.slice(0, 4)}…` : '';
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

function hasTable(db: DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
      .get(tableName) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

export function lookupRenameRisk(
  intelDb: DatabaseSync,
  projectHandle: string
): { rename_risk: boolean; rename_evidence: string } {
  const handle = String(projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return { rename_risk: false, rename_evidence: '' };

  const parts: string[] = [];

  if (hasTable(intelDb, 'projects')) {
    try {
      const row = intelDb
        .prepare(`SELECT rename_history_json FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
        .get(handle) as { rename_history_json?: string } | undefined;
      if (row?.rename_history_json) {
        const parsed = JSON.parse(row.rename_history_json) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          parts.push(`项目库记录 ${parsed.length} 次历史改名`);
        }
      }
    } catch {
      /* ignore malformed json or missing column */
    }
  }

  if (hasTable(intelDb, 'project_aliases')) {
    try {
      const rows = intelDb
        .prepare(`
          SELECT alias_value FROM project_aliases
          WHERE LOWER(project_handle) = ?
            AND alias_type IN ('old_handle', 'handle_rename')
          LIMIT 5
        `)
        .all(handle) as Array<{ alias_value: string }>;
      if (rows.length > 0) {
        parts.push(`曾用名: ${rows.map((r) => `@${r.alias_value}`).join(', ')}`);
      }
    } catch {
      /* ignore */
    }
  }

  if (hasTable(intelDb, 'profile_changes')) {
    try {
      const rows = intelDb
        .prepare(`
          SELECT field_name, old_val, new_val
          FROM profile_changes
          WHERE LOWER(project_handle) = ?
            AND (LOWER(field_name) IN ('handle', 'screen_name', 'display_name', 'name') OR is_strong = 1)
          ORDER BY detected_at DESC
          LIMIT 3
        `)
        .all(handle) as Array<{ field_name: string; old_val: string; new_val: string }>;
      for (const ch of rows) {
        parts.push(`${ch.field_name}(${String(ch.old_val || '').slice(0, 24)} → ${String(ch.new_val || '').slice(0, 24)})`);
      }
    } catch {
      /* ignore */
    }
  }

  return {
    rename_risk: parts.length > 0,
    rename_evidence: parts.join(' · ').slice(0, 240),
  };
}

export function classifyPublicTierLabel(entityType: string, role: string, tier: string): string {
  const et = String(entityType || '').toLowerCase();
  const r = String(role || '').toLowerCase();
  if (et.includes('vc') || et.includes('fund') || r.includes('vc')) return 'VC / 机构钱包';
  if (et.includes('founder') || et.includes('builder')) return '核心建设者钱包';
  if (String(tier || '').toUpperCase() === 'S') return 'S 级高胜率聪明钱';
  return '公开绑定聪明钱';
}

export function sanitizeResonanceItemForViewer(
  item: DualTrackResonanceItem,
  isProOrOwner: boolean
): DualTrackResonanceItem {
  if (isProOrOwner) {
    return { ...item, paywall_locked: false };
  }

  // Strictly strip private smart account handles & mask full wallet addresses for Guest/Free
  const { involved_handles: _stripped, ...rest } = item;
  return {
    ...rest,
    involved_wallets: item.involved_wallets.map((w) => ({
      ...w,
      wallet_address: maskWalletAddress(w.wallet_address),
      label: '公开绑定钱包',
    })),
    paywall_locked: false,
  };
}

export function sanitizeProjectSummaryForViewer(
  summary: ProjectWalletResonanceSummary,
  isProOrOwner: boolean
): ProjectWalletResonanceSummary {
  if (isProOrOwner) return { ...summary, is_pro: true };
  const { involved_handles: _stripped, ...rest } = summary;
  return {
    ...rest,
    involved_wallets: summary.involved_wallets.map((w) => ({
      ...w,
      wallet_address: maskWalletAddress(w.wallet_address),
      label: '公开绑定钱包',
    })),
    is_pro: false,
  };
}
