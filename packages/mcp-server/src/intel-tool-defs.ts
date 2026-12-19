import type { DatabaseSync } from 'node:sqlite';
import { ChainRosterRepository, searchIntelFts } from '@reson/db';
import {
  IntelWriteGate,
  createEvidenceRef,
  errResult,
  normHandle,
  okResult,
  type ToolResult,
} from '@reson/tools';
import type { McpToolDefinition } from './web3-tool-defs.js';
import {
  mcpSkillsLint,
  mcpSkillsList,
  mcpSkillsPatch,
  mcpSkillsRollback,
  mcpSkillsView,
} from './skills-tools.js';

export interface IntelToolContext {
  intelDb: DatabaseSync;
  writeGate: IntelWriteGate;
  governanceDir: string;
}

export function buildIntelAndGovernanceToolDefinitions(ctx: IntelToolContext): McpToolDefinition[] {
  const rosterRepo = new ChainRosterRepository(ctx.intelDb);

  return [
    // ── intel.db Read & FTS5 Search Tools ──────────────────────────────────
    {
      name: 'intel_search_fts',
      description: 'Full-text search across intel.db `intel_fts` (project memory, projects, opportunities, tweets, tasks, warroom sitreps).',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'number', default: 20 },
          doc_type: { type: 'string', enum: ['project', 'memory', 'opportunity', 'tweet', 'task', 'sitrep'] },
          chain_slug: { type: 'string' },
        },
        required: ['query'],
      },
      handler: (args): ToolResult<unknown> => {
        const hits = searchIntelFts(ctx.intelDb, String(args.query || ''), {
          limit: args.limit ? Number(args.limit) : 20,
          docType: args.doc_type ? String(args.doc_type) : undefined,
          chainSlug: args.chain_slug ? String(args.chain_slug) : undefined,
        });
        return okResult({ hits, count: hits.length }, [
          createEvidenceRef({
            source_type: 'db_snapshot',
            source_url: 'intel://fts5',
            tool_name: 'intel_search_fts',
            excerpt: `query="${String(args.query || '').slice(0, 60)}" -> ${hits.length} hits`,
          }),
        ]);
      },
    },
    {
      name: 'intel_get_project',
      description: 'Read a project record, its versioned living project_memory, milestones, aliases, and entity_links from intel.db.',
      inputSchema: {
        type: 'object',
        properties: { handle: { type: 'string' } },
        required: ['handle'],
      },
      handler: (args): ToolResult<unknown> => {
        const handle = normHandle(args.handle);
        if (!handle) return errResult('INVALID_HANDLE', 'Valid handle required');
        const project = ctx.intelDb.prepare('SELECT * FROM projects WHERE handle = ?').get(handle) || null;
        const memory = ctx.writeGate.memoryRepo.getProjectMemory(handle);
        const milestones = ctx.intelDb.prepare('SELECT * FROM project_milestones WHERE project_handle = ? ORDER BY starts_at ASC').all(handle);
        const aliases = ctx.intelDb.prepare('SELECT * FROM project_aliases WHERE project_handle = ?').all(handle);
        const links = ctx.intelDb.prepare('SELECT * FROM entity_links WHERE source_handle = ? OR target_handle = ?').all(handle, handle);
        if (!project && !memory) return errResult('PROJECT_NOT_FOUND', `Project @${handle} not found in intel.db`);
        return okResult({ project, memory, milestones, aliases, links }, [
          createEvidenceRef({
            source_type: 'db_snapshot',
            source_url: `intel://projects/${handle}`,
            tool_name: 'intel_get_project',
            excerpt: `handle=${handle}, memoryVersion=${memory?.version ?? 0}, milestones=${milestones.length}`,
          }),
        ]);
      },
    },
    {
      name: 'intel_list_chain_rosters',
      description: 'Read dynamic chain war-room rosters and official_anchors from intel.db (zero hardcoded 3-chain cap).',
      inputSchema: {
        type: 'object',
        properties: {
          slug: { type: 'string' },
          status: { type: 'string', enum: ['active', 'paused', 'archived'] },
        },
      },
      handler: (args): ToolResult<unknown> => {
        if (args.slug) {
          const roster = rosterRepo.getRoster(String(args.slug));
          if (!roster) return errResult('CHAIN_ROSTER_NOT_FOUND', `Chain roster "${args.slug}" not found`);
          return okResult({ roster }, [
            createEvidenceRef({ source_type: 'db_snapshot', source_url: `intel://chain_rosters/${roster.slug}`, tool_name: 'intel_list_chain_rosters' }),
          ]);
        }
        const status = args.status ? (String(args.status) as 'active' | 'paused' | 'archived') : undefined;
        const rosters = rosterRepo.listRosters({ status });
        return okResult({ rosters, count: rosters.length }, [
          createEvidenceRef({ source_type: 'db_snapshot', source_url: 'intel://chain_rosters', tool_name: 'intel_list_chain_rosters', excerpt: `${rosters.length} chain rosters` }),
        ]);
      },
    },

    // ── Controlled intel.db Write-Gate Tools (Zod + evidence_ref + version mutex) ──
    {
      name: 'intel_write_project_memory',
      description: 'Write/merge versioned project_memory through IntelWriteGate (strict Zod + mandatory verified evidence_ref + PerEntityWriteMutex + optimistic lock version).',
      inputSchema: {
        type: 'object',
        properties: {
          project_handle: { type: 'string' },
          expected_version: { type: 'number' },
          merge_on_conflict: { type: 'boolean', default: false },
          summary_zh: { type: 'string' },
          summary_en: { type: 'string' },
          living_doc_patch: { type: 'object' },
          provenance_patch: { type: 'object' },
          updated_by_agent: { type: 'string' },
          change_note: { type: 'string' },
          chain_slug: { type: 'string' },
          evidence_ref: { type: 'array', items: { type: 'object' }, minItems: 1 },
        },
        required: ['project_handle', 'expected_version', 'summary_zh', 'summary_en', 'updated_by_agent', 'evidence_ref'],
      },
      handler: (args) => ctx.writeGate.writeProjectMemory(args),
    },
    {
      name: 'intel_upsert_project',
      description: 'Upsert bilingual project record through IntelWriteGate (strict Zod + Day-1 CN+EN + mandatory verified evidence_ref).',
      inputSchema: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          display_name: { type: 'string' },
          pool_tier: { type: 'string' },
          grade: { type: 'string' },
          opportunity_kind: { type: 'string' },
          chain_slug: { type: 'string' },
          one_liner_zh: { type: 'string' },
          one_liner_en: { type: 'string' },
          evidence_ref: { type: 'array', items: { type: 'object' }, minItems: 1 },
        },
        required: ['handle', 'one_liner_zh', 'one_liner_en', 'evidence_ref'],
      },
      handler: (args) => ctx.writeGate.upsertProject(args),
    },
    {
      name: 'intel_write_opportunity',
      description: 'Publish a bilingual opportunity card (new_project / old_protocol_play / fast_alert) through IntelWriteGate with mandatory verified evidence_ref.',
      inputSchema: {
        type: 'object',
        properties: {
          project_handle: { type: 'string' },
          kind: { type: 'string', enum: ['new_project', 'old_protocol_play', 'fast_alert'] },
          title_zh: { type: 'string' },
          title_en: { type: 'string' },
          summary_zh: { type: 'string' },
          summary_en: { type: 'string' },
          action_url: { type: 'string' },
          chain_slug: { type: 'string' },
          evidence_ref: { type: 'array', items: { type: 'object' }, minItems: 1 },
        },
        required: ['project_handle', 'kind', 'title_zh', 'title_en', 'summary_zh', 'summary_en', 'evidence_ref'],
      },
      handler: (args) => ctx.writeGate.writeOpportunity(args),
    },
    {
      name: 'intel_write_milestone',
      description: 'Upsert a project milestone enforcing starts_at without ends_at => ongoing (never ended) and mandatory verified evidence_ref.',
      inputSchema: {
        type: 'object',
        properties: {
          project_handle: { type: 'string' },
          stage_key: { type: 'string' },
          stage_name_zh: { type: 'string' },
          stage_name_en: { type: 'string' },
          starts_at: { type: 'string' },
          ends_at: { type: 'string' },
          time_label_zh: { type: 'string' },
          time_label_en: { type: 'string' },
          status: { type: 'string', enum: ['ongoing', 'upcoming', 'live', 'ended', 'tba'] },
          evidence_ref: { type: 'array', items: { type: 'object' }, minItems: 1 },
        },
        required: ['project_handle', 'stage_key', 'stage_name_zh', 'stage_name_en', 'time_label_zh', 'time_label_en', 'status', 'evidence_ref'],
      },
      handler: (args) => ctx.writeGate.writeMilestone(args),
    },
    {
      name: 'intel_write_entity_link',
      description: 'Record cross-project relationship link (same_founder, same_github, same_frontend_fp, same_deployer_funding, etc.) with evidence_ref.',
      inputSchema: {
        type: 'object',
        properties: {
          source_handle: { type: 'string' },
          target_handle: { type: 'string' },
          link_type: { type: 'string' },
          confidence: { type: 'number' },
          evidence_ref: { type: 'array', items: { type: 'object' }, minItems: 1 },
        },
        required: ['source_handle', 'target_handle', 'link_type', 'evidence_ref'],
      },
      handler: (args) => ctx.writeGate.writeEntityLink(args),
    },
    {
      name: 'intel_write_warroom_sitrep',
      description: 'Write a bilingual chain war-room sitrep with peer rankings, anomalies, blindspots, and mandatory verified evidence_ref.',
      inputSchema: {
        type: 'object',
        properties: {
          chain_slug: { type: 'string' },
          summary_zh: { type: 'string' },
          summary_en: { type: 'string' },
          rankings: { type: 'array' },
          anomalies: { type: 'array' },
          blindspots: { type: 'array' },
          evidence_ref: { type: 'array', items: { type: 'object' }, minItems: 1 },
        },
        required: ['chain_slug', 'summary_zh', 'summary_en', 'evidence_ref'],
      },
      handler: (args) => ctx.writeGate.writeWarroomSitrep(args),
    },

    // ── Shared Task Board & Issue Board Tools ──────────────────────────────
    {
      name: 'task_board_list',
      description: 'List agent tasks from shared intel.db `agent_tasks` board filtered by status or role.',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          assigned_role: { type: 'string', enum: ['chief', 'analyst', 'patrol'] },
          limit: { type: 'number', default: 30 },
        },
      },
      handler: (args): ToolResult<unknown> => {
        const clauses: string[] = [];
        const params: Array<string | number> = [];
        if (args.status) {
          clauses.push('status = ?');
          params.push(String(args.status));
        }
        if (args.assigned_role) {
          clauses.push('assigned_role = ?');
          params.push(String(args.assigned_role));
        }
        const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        params.push(Math.min(100, Math.max(1, Number(args.limit || 30))));
        const tasks = ctx.intelDb.prepare(`SELECT * FROM agent_tasks ${where} ORDER BY priority DESC, created_at ASC LIMIT ?`).all(...params);
        return okResult({ tasks, count: tasks.length }, [
          createEvidenceRef({ source_type: 'db_snapshot', source_url: 'intel://agent_tasks', tool_name: 'task_board_list' }),
        ]);
      },
    },
    {
      name: 'task_board_create',
      description: 'Create a bounded task ticket on `agent_tasks` (e.g., Patrol blindspot investigation or Chief dispatch).',
      inputSchema: {
        type: 'object',
        properties: {
          task_type: { type: 'string' },
          assigned_role: { type: 'string', enum: ['chief', 'analyst', 'patrol'] },
          target_handle: { type: 'string' },
          chain_slug: { type: 'string' },
          priority: { type: 'number', default: 50 },
          max_steps: { type: 'number', default: 8 },
          timeout_ms: { type: 'number', default: 60000 },
          payload: { type: 'object' },
          created_by: { type: 'string', default: 'chief' },
        },
        required: ['task_type', 'assigned_role'],
      },
      handler: (args) => ctx.writeGate.createTask(args),
    },
    {
      name: 'task_board_update',
      description: 'Update task status, step count, result, or error on `agent_tasks`.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: { type: 'string', enum: ['queued', 'running', 'completed', 'failed', 'cancelled'] },
          steps_used: { type: 'number' },
          result: { type: 'object' },
          error_text: { type: 'string' },
        },
        required: ['id', 'status'],
      },
      handler: (args) => ctx.writeGate.updateTask(args),
    },
    {
      name: 'issue_board_report',
      description: 'Report an operational failure, tool outage, or anomaly to `agent_issues` (never hallucinate when a tool fails).',
      inputSchema: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['info', 'warn', 'error', 'critical'], default: 'warn' },
          source_role: { type: 'string' },
          category: { type: 'string' },
          project_handle: { type: 'string' },
          chain_slug: { type: 'string' },
          title: { type: 'string' },
          detail: { type: 'object' },
        },
        required: ['source_role', 'category', 'title'],
      },
      handler: (args) => ctx.writeGate.reportIssue(args),
    },

    // ── Governance & Skills Tools (Read-Only SOUL.md enforced) ─────────────
    {
      name: 'skills_list',
      description: 'Progressive-disclosure index of all governance/skills/**/*.md files plus SOUL.md SHA256 integrity status.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => mcpSkillsList({ governanceDir: ctx.governanceDir, intelDb: ctx.intelDb }),
    },
    {
      name: 'skills_view',
      description: 'Read a specific skill markdown file and its rollback version history from governance/skills.',
      inputSchema: {
        type: 'object',
        properties: { skill_path: { type: 'string', description: 'Relative path inside governance/skills, e.g. chains/zero.md' } },
        required: ['skill_path'],
      },
      handler: (args) => mcpSkillsView({ governanceDir: ctx.governanceDir, intelDb: ctx.intelDb }, String(args.skill_path || '')),
    },
    {
      name: 'skills_lint',
      description: 'Run skills_lint across governance/skills to detect contradictory directives, char budget overflow, or SOUL override attempts.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => mcpSkillsLint({ governanceDir: ctx.governanceDir, intelDb: ctx.intelDb }),
    },
    {
      name: 'skills_patch',
      description: 'Apply a lint-checked, version-snapshotted patch to a skill file in governance/skills. Strictly rejects any attempt to modify read-only SOUL.md.',
      inputSchema: {
        type: 'object',
        properties: {
          skill_path: { type: 'string' },
          new_content: { type: 'string' },
          author: { type: 'string' },
          reason_zh: { type: 'string' },
          reason_en: { type: 'string' },
        },
        required: ['skill_path', 'new_content', 'author', 'reason_zh', 'reason_en'],
      },
      handler: (args) =>
        mcpSkillsPatch(
          { governanceDir: ctx.governanceDir, intelDb: ctx.intelDb },
          {
            skill_path: String(args.skill_path || ''),
            new_content: String(args.new_content || ''),
            author: String(args.author || 'chief'),
            reason_zh: String(args.reason_zh || ''),
            reason_en: String(args.reason_en || ''),
          }
        ),
    },
    {
      name: 'skills_rollback',
      description: '1-click rollback of a governance/skills/*.md file to a previously recorded snapshot version.',
      inputSchema: {
        type: 'object',
        properties: {
          skill_path: { type: 'string' },
          target_version_id: { type: 'string' },
          actor: { type: 'string', default: 'boss' },
          reason: { type: 'string' },
        },
        required: ['skill_path', 'target_version_id'],
      },
      handler: (args) =>
        mcpSkillsRollback(
          { governanceDir: ctx.governanceDir, intelDb: ctx.intelDb },
          {
            skill_path: String(args.skill_path || ''),
            target_version_id: String(args.target_version_id || ''),
            actor: String(args.actor || 'boss'),
            reason: args.reason ? String(args.reason) : undefined,
          }
        ),
    },
  ];
}
