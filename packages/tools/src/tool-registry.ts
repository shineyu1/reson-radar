/**
 * Single Permission-Scoped Tool Registry shared by Mastra agents and the MCP server.
 * Fail-closed hierarchy: public_readonly (0) < analyst_write (1) < owner_admin (2).
 */

export type ToolPermissionScope = 'public_readonly' | 'analyst_write' | 'owner_admin';

export const TOOL_SCOPE_RANK: Readonly<Record<ToolPermissionScope, number>> = Object.freeze({
  public_readonly: 0,
  analyst_write: 1,
  owner_admin: 2,
});

export interface RegisteredToolMeta {
  name: string;
  scope: ToolPermissionScope;
  description?: string;
  category?: string;
  readOnly?: boolean;
  tags?: string[];
}

export class ToolScopeDeniedError extends Error {
  readonly code: 'TOOL_SCOPE_DENIED' | 'TOOL_NOT_REGISTERED';
  readonly toolName: string;
  readonly callerScope: ToolPermissionScope;
  readonly requiredScope?: ToolPermissionScope;

  constructor(params: {
    code: 'TOOL_SCOPE_DENIED' | 'TOOL_NOT_REGISTERED';
    toolName: string;
    callerScope: ToolPermissionScope;
    requiredScope?: ToolPermissionScope;
    message?: string;
  }) {
    const defaultMsg =
      params.code === 'TOOL_NOT_REGISTERED'
        ? `TOOL_NOT_REGISTERED: tool "${params.toolName}" is not registered`
        : `TOOL_SCOPE_DENIED: caller "${params.callerScope}" cannot invoke "${params.toolName}" (requires "${params.requiredScope}")`;
    super(params.message || defaultMsg);
    this.name = 'ToolScopeDeniedError';
    this.code = params.code;
    this.toolName = params.toolName;
    this.callerScope = params.callerScope;
    this.requiredScope = params.requiredScope;
  }
}

export function isValidToolPermissionScope(val: unknown): val is ToolPermissionScope {
  return val === 'public_readonly' || val === 'analyst_write' || val === 'owner_admin';
}

export function isScopeSufficient(
  requiredScope: ToolPermissionScope,
  callerScope: ToolPermissionScope
): boolean {
  if (!isValidToolPermissionScope(requiredScope) || !isValidToolPermissionScope(callerScope)) {
    return false;
  }
  return TOOL_SCOPE_RANK[callerScope] >= TOOL_SCOPE_RANK[requiredScope];
}

export const DEFAULT_ALPHARADAR_TOOL_SCOPES: Readonly<Record<string, ToolPermissionScope>> = Object.freeze(
  Object.fromEntries([
    ...[
      'x_fetch_profile', 'x_fetch_tweets', 'x_fetch_following', 'x_fetch_followers',
      'web_watch_check', 'doc_watch_check', 'github_watch_check', 'contract_watch_check',
      'contract_risk_audit', 'deleted_artifacts_check', 'profile_anomaly_check',
      'public_tg_probe', 'security_analyze_text', 'discover_project_team',
      'intel_search_fts', 'intel_get_project', 'intel_list_chain_rosters',
      'task_board_list', 'skills_list', 'skills_view', 'skills_lint',
    ].map((n) => [n, 'public_readonly' as const]),
    ...[
      'intel_write_project_memory', 'intel_upsert_project', 'intel_write_opportunity',
      'intel_write_milestone', 'intel_write_entity_link', 'intel_write_warroom_sitrep',
      'task_board_create', 'task_board_update', 'issue_board_report',
    ].map((n) => [n, 'analyst_write' as const]),
    ...['skills_patch', 'skills_rollback'].map((n) => [n, 'owner_admin' as const]),
  ]) as Record<string, ToolPermissionScope>
);

function cloneMeta(meta: RegisteredToolMeta): RegisteredToolMeta {
  return { ...meta, tags: meta.tags ? [...meta.tags] : undefined };
}

export class ScopedToolRegistry {
  private readonly entries = new Map<string, RegisteredToolMeta>();

  constructor(initial: RegisteredToolMeta[] = []) {
    if (initial.length > 0) this.registerMany(initial);
  }

  register(meta: RegisteredToolMeta): this {
    const name = String(meta?.name || '').trim();
    if (!name) throw new Error('INVALID_TOOL_META: tool name must be non-empty');
    if (!isValidToolPermissionScope(meta.scope)) {
      throw new Error(`INVALID_TOOL_SCOPE: unsupported scope "${String(meta.scope)}" for "${name}"`);
    }
    this.entries.set(name, {
      name,
      scope: meta.scope,
      description: meta.description ? String(meta.description) : undefined,
      category: meta.category ? String(meta.category) : undefined,
      readOnly: meta.readOnly ?? meta.scope === 'public_readonly',
      tags: Array.isArray(meta.tags) ? meta.tags.map(String) : undefined,
    });
    return this;
  }

  registerMany(items: RegisteredToolMeta[]): this {
    for (const item of items) this.register(item);
    return this;
  }

  has(toolName: string): boolean {
    return this.entries.has(String(toolName || '').trim());
  }

  getMetadata(toolName: string): RegisteredToolMeta | undefined {
    const found = this.entries.get(String(toolName || '').trim());
    return found ? cloneMeta(found) : undefined;
  }

  listAll(): RegisteredToolMeta[] {
    return Array.from(this.entries.values(), cloneMeta);
  }

  listByScope(callerScope: ToolPermissionScope): RegisteredToolMeta[] {
    if (!isValidToolPermissionScope(callerScope)) return [];
    const rank = TOOL_SCOPE_RANK[callerScope];
    return Array.from(this.entries.values())
      .filter((m) => TOOL_SCOPE_RANK[m.scope] <= rank)
      .map(cloneMeta);
  }

  isScopeAllowed(toolName: string, callerScope: ToolPermissionScope): boolean {
    const meta = this.entries.get(String(toolName || '').trim());
    return Boolean(meta && isScopeSufficient(meta.scope, callerScope));
  }

  assertScopeAllowed(toolName: string, callerScope: ToolPermissionScope): RegisteredToolMeta {
    const clean = String(toolName || '').trim();
    const meta = this.entries.get(clean);
    if (!meta) {
      throw new ToolScopeDeniedError({ code: 'TOOL_NOT_REGISTERED', toolName: clean, callerScope });
    }
    if (!isScopeSufficient(meta.scope, callerScope)) {
      throw new ToolScopeDeniedError({
        code: 'TOOL_SCOPE_DENIED',
        toolName: clean,
        callerScope,
        requiredScope: meta.scope,
      });
    }
    return cloneMeta(meta);
  }
}

export function createDefaultScopedToolRegistry(): ScopedToolRegistry {
  const reg = new ScopedToolRegistry();
  for (const [name, scope] of Object.entries(DEFAULT_ALPHARADAR_TOOL_SCOPES)) {
    reg.register({ name, scope, readOnly: scope === 'public_readonly' });
  }
  return reg;
}
