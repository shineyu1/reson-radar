/**
 * Track A: Reson Smart-Money Graph Enrichment & Privacy/Paywall Sanitizer.
 * - Read-only queries against intel.db (`projects`, `endorsement_edges`, `smart_accounts`,
 *   `profile_changes`, `project_aliases`) with graceful fallback if any table is missing.
 * - Strictly enforces Guest/Free privacy: ZERO L3/private smart account handles leaked.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { RadarEventItem } from './types.js';

const PRO_WINDOW_MS = 48 * 60 * 60 * 1000;

export interface RadarEnrichmentResult {
  matched_project_handle: string;
  smart_resonance_count: number;
  endorsement_labels: string[];
  smart_endorser_handles: string[];
  rename_risk: boolean;
  rename_evidence: string;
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

function normalizeHandle(raw: string | undefined): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

function resolveProjectHandle(
  intelDb: DatabaseSync,
  input: { projectHandle?: string; tokenCa?: string; symbol?: string }
): { handle: string; renameHistoryJson: string } | null {
  const handle = normalizeHandle(input.projectHandle);
  const ca = String(input.tokenCa || '').trim().toLowerCase();
  const sym = String(input.symbol || '').trim().toLowerCase();

  if (hasTable(intelDb, 'projects')) {
    if (handle) {
      const row = intelDb
        .prepare(`SELECT handle, rename_history_json FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
        .get(handle) as { handle?: string; rename_history_json?: string } | undefined;
      if (row?.handle) return { handle: row.handle, renameHistoryJson: String(row.rename_history_json || '[]') };
    }
    if (ca && ca.length >= 16) {
      const row = intelDb
        .prepare(`SELECT handle, rename_history_json FROM projects WHERE LOWER(contract_address) = ? LIMIT 1`)
        .get(ca) as { handle?: string; rename_history_json?: string } | undefined;
      if (row?.handle) return { handle: row.handle, renameHistoryJson: String(row.rename_history_json || '[]') };
    }
    if (sym && sym.length >= 2 && sym !== 'binance' && sym !== 'cert') {
      const row = intelDb
        .prepare(`SELECT handle, rename_history_json FROM projects WHERE LOWER(display_name) = ? OR LOWER(handle) = ? LIMIT 1`)
        .get(sym, sym) as { handle?: string; rename_history_json?: string } | undefined;
      if (row?.handle) return { handle: row.handle, renameHistoryJson: String(row.rename_history_json || '[]') };
    }
  }

  if (hasTable(intelDb, 'project_aliases')) {
    const lookupPairs: Array<[string, string]> = [];
    if (ca && ca.length >= 16) lookupPairs.push(['contract', ca]);
    if (handle) {
      lookupPairs.push(['old_handle', handle]);
      lookupPairs.push(['handle_rename', handle]);
    }
    if (sym && sym.length >= 2) lookupPairs.push(['cashtag', sym]);

    for (const [aliasType, aliasVal] of lookupPairs) {
      const row = intelDb
        .prepare(`SELECT project_handle FROM project_aliases WHERE alias_type = ? AND LOWER(alias_value) = ? LIMIT 1`)
        .get(aliasType, aliasVal) as { project_handle?: string } | undefined;
      if (row?.project_handle) {
        return { handle: row.project_handle, renameHistoryJson: '[]' };
      }
    }
  }

  return handle ? { handle, renameHistoryJson: '[]' } : null;
}

function classifyPublicEndorserLabel(entityType: string, role: string, tier: string): string {
  const et = entityType.toLowerCase();
  const r = role.toLowerCase();
  if (et.includes('vc') || et.includes('fund') || et.includes('investor') || r.includes('vc')) return 'VC / 机构关注';
  if (et.includes('founder') || et.includes('builder') || et.includes('official')) return '核心建设者 / 官方';
  if (tier.toUpperCase() === 'S') return 'S 级高胜率聪明钱';
  return '聪明钱共振';
}

export function enrichRadarEvent(
  intelDb: DatabaseSync,
  input: { projectHandle?: string; tokenCa?: string; symbol?: string }
): RadarEnrichmentResult {
  const resolved = resolveProjectHandle(intelDb, input);
  if (!resolved) {
    return {
      matched_project_handle: '',
      smart_resonance_count: 0,
      endorsement_labels: [],
      smart_endorser_handles: [],
      rename_risk: false,
      rename_evidence: '',
    };
  }

  const targetHandle = resolved.handle;
  let smartResonanceCount = 0;
  const labelSet = new Set<string>();
  const endorserHandles: string[] = [];

  if (hasTable(intelDb, 'endorsement_edges')) {
    const hasSmart = hasTable(intelDb, 'smart_accounts');
    if (hasSmart) {
      const rows = intelDb
        .prepare(`
          SELECT DISTINCT e.entity_handle AS handle,
                 COALESCE(s.entity_type, '') AS entity_type,
                 COALESCE(s.role, '') AS role,
                 COALESCE(s.tier, 'A') AS tier
          FROM endorsement_edges e
          LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
          WHERE LOWER(e.target_handle) = LOWER(?)
            AND (s.status IS NULL OR s.status IN ('active', 'probation'))
          LIMIT 50
        `)
        .all(targetHandle) as Array<{ handle: string; entity_type: string; role: string; tier: string }>;

      smartResonanceCount = rows.length;
      for (const r of rows) {
        if (r.handle) endorserHandles.push(r.handle);
        labelSet.add(classifyPublicEndorserLabel(r.entity_type, r.role, r.tier));
      }
    } else {
      const rows = intelDb
        .prepare(`SELECT DISTINCT entity_handle AS handle FROM endorsement_edges WHERE LOWER(target_handle) = LOWER(?) LIMIT 50`)
        .all(targetHandle) as Array<{ handle: string }>;
      smartResonanceCount = rows.length;
      for (const r of rows) {
        if (r.handle) endorserHandles.push(r.handle);
      }
      if (smartResonanceCount > 0) labelSet.add('聪明钱共振');
    }
  }

  const evidenceParts: string[] = [];

  // 1) Check projects.rename_history_json
  try {
    const parsed = JSON.parse(resolved.renameHistoryJson || '[]') as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      evidenceParts.push(`项目库记录 ${parsed.length} 次历史改名`);
    }
  } catch {
    /* ignore malformed json */
  }

  // 2) Check project_aliases for old_handle / handle_rename
  if (hasTable(intelDb, 'project_aliases')) {
    const aliasRows = intelDb
      .prepare(`
        SELECT alias_value FROM project_aliases
        WHERE LOWER(project_handle) = LOWER(?)
          AND alias_type IN ('old_handle', 'handle_rename')
        LIMIT 5
      `)
      .all(targetHandle) as Array<{ alias_value: string }>;
    if (aliasRows.length > 0) {
      evidenceParts.push(`曾用名: ${aliasRows.map((a) => `@${a.alias_value}`).join(', ')}`);
    }
  }

  // 3) Check profile_changes for handle / name / strong bio swap
  if (hasTable(intelDb, 'profile_changes')) {
    const changeRows = intelDb
      .prepare(`
        SELECT field_name, old_val, new_val, is_strong
        FROM profile_changes
        WHERE LOWER(project_handle) = LOWER(?)
          AND (LOWER(field_name) IN ('handle', 'screen_name', 'display_name', 'name') OR is_strong = 1)
        ORDER BY detected_at DESC
        LIMIT 3
      `)
      .all(targetHandle) as Array<{ field_name: string; old_val: string; new_val: string; is_strong: number }>;
    for (const ch of changeRows) {
      const oldShort = String(ch.old_val || '').slice(0, 28);
      const newShort = String(ch.new_val || '').slice(0, 28);
      evidenceParts.push(`${ch.field_name} 变更(${oldShort} → ${newShort})`);
    }
  }

  return {
    matched_project_handle: targetHandle,
    smart_resonance_count: smartResonanceCount,
    endorsement_labels: Array.from(labelSet).slice(0, 4),
    smart_endorser_handles: endorserHandles.slice(0, 12),
    rename_risk: evidenceParts.length > 0,
    rename_evidence: evidenceParts.join(' · ').slice(0, 240),
  };
}

export function sanitizeRadarEventForViewer(
  item: RadarEventItem,
  isProOrOwner: boolean,
  nowMs: number
): RadarEventItem {
  if (isProOrOwner) {
    return { ...item, paywall_locked: false };
  }

  // Never expose private/L3 smart account handles to Guest/Free
  const { smart_endorser_handles: _stripped, ...baseItem } = item;

  const occurredMs = Date.parse(item.occurred_at || item.created_at);
  const within48h = Number.isFinite(occurredMs) && nowMs - occurredMs < PRO_WINDOW_MS;
  const isHighPriority = item.severity === 'critical' || item.smart_resonance_count >= 2;

  if (within48h && isHighPriority) {
    return {
      ...baseItem,
      symbol: 'PRO',
      title: `[48h Pro 优先窗口] ${item.chain.toUpperCase()} 高优共振信号`,
      summary: '48 小时 Pro 优先窗口已保护完整 CA、关联项目与原始链接，满 48 小时后自动开放 Free 核验。',
      token_ca: '',
      project_handle: '',
      matched_project_handle: '',
      url: '',
      paywall_locked: true,
    };
  }

  return {
    ...baseItem,
    paywall_locked: false,
  };
}
