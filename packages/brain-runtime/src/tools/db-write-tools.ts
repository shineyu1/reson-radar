/**
 * Mastra IntelWriteGate Write Tools (`upsert_project`, `write_project_memory`, `write_milestone`,
 * `write_entity_link`, `create_agent_task`, `report_agent_issue`).
 * Enforces Zod + verified evidence_ref + PerEntityWriteMutex + optimistic lock + <= 3 writes/turn.
 */

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  AGENT_ROLES,
  MILESTONE_STATUSES,
  OPPORTUNITY_KINDS,
  POOL_TIERS,
  PROJECT_GRADES,
} from '@reson/core';
import { sanitizeBrainText, trimToolPayload } from '../payload-trimmer.js';
import { executeCanonicalHandleRedirect } from '../agents/canonical-handle-redirect.js';
import type { DbToolsDeps } from './db-tools.js';

export function createDbWriteMastraTools(deps: DbToolsDeps) {
  const { intelDb, writeGate, collector, nowFn, dryRun } = deps;

  const upsertProjectTool = createTool({
    id: 'upsert_project',
    description: 'Write validated bilingual project profile into intel.db via IntelWriteGate (counts toward <=3 writes/turn limit).',
    inputSchema: z.object({
      handle: z.string().min(1),
      display_name: z.string().optional(),
      pool_tier: z.enum(POOL_TIERS).default('observation'),
      grade: z.enum(PROJECT_GRADES).default('PENDING'),
      opportunity_kind: z.enum(OPPORTUNITY_KINDS).default('new_project'),
      chain_slug: z.string().default(''),
      sector_narrative: z.string().default(''),
      one_liner_zh: z.string().min(1),
      one_liner_en: z.string().min(1),
      why_worth_zh: z.string().default(''),
      why_worth_en: z.string().default(''),
      how_to_play_zh: z.string().default(''),
      how_to_play_en: z.string().default(''),
      risk_note_zh: z.string().default(''),
      risk_note_en: z.string().default(''),
      website_url: z.string().default(''),
      avatar_url: z.string().optional(),
      current_followers: z.number().int().min(0).nullable().optional(),
      account_created_at: z.string().optional(),
      signal_score: z.number().min(0).max(100).nullable().optional(),
      confidence: z.number().int().min(0).max(100).default(70),
    }),
    execute: async (input) => {
      if (dryRun || !writeGate) return { ok: true, dryRun: true, handle: input.handle };
      const slot = collector.consumeDbWriteSlot();
      if (!slot.allowed) {
        return { ok: false, error_code: 'WRITE_BATCH_LIMIT', error: `Max ${slot.limit} DB writes per turn reached` };
      }
      const nowIso = new Date(nowFn()).toISOString();
      const cached = collector.getFetchedProfile(input.handle);
      const rawAvatar = String(input.avatar_url || cached?.avatarUrl || '').trim();
      const mergedAvatar = rawAvatar.replace(/_normal(\.[a-z0-9]+)(?:[?#]|$)/i, (m, ext: string) =>
        m.replace(`_normal${ext}`, `_200x200${ext}`),
      );
      const mergedFollowers =
        typeof input.current_followers === 'number' && input.current_followers > 0
          ? input.current_followers
          : typeof cached?.followers === 'number' && cached.followers > 0
            ? cached.followers
            : input.current_followers ?? cached?.followers ?? null;
      const mergedCreatedAt = String(input.account_created_at || cached?.createdAt || '').trim();
      const mergedDisplayName = String(input.display_name || cached?.displayName || '').trim() || undefined;
      const mergedWebsite = String(input.website_url || cached?.website || '').trim();
      const refs = collector.getContractRefs({
        sourceType: 'tool_result',
        refId: `upsert_project:${input.handle}`,
        capturedAt: nowIso,
        toolOk: true,
      });
      const res = await writeGate.upsertProject({
        ...input,
        ...(mergedDisplayName ? { display_name: mergedDisplayName } : {}),
        website_url: mergedWebsite,
        avatar_url: mergedAvatar,
        current_followers: mergedFollowers,
        account_created_at: mergedCreatedAt,
        ...(input.signal_score !== undefined ? { signal_score: input.signal_score } : {}),
        one_liner_zh: sanitizeBrainText(input.one_liner_zh, 'zh', nowIso),
        one_liner_en: sanitizeBrainText(input.one_liner_en, 'en', nowIso),
        why_worth_zh: input.why_worth_zh ? sanitizeBrainText(input.why_worth_zh, 'zh', nowIso) : '',
        why_worth_en: input.why_worth_en ? sanitizeBrainText(input.why_worth_en, 'en', nowIso) : '',
        how_to_play_zh: input.how_to_play_zh ? sanitizeBrainText(input.how_to_play_zh, 'zh', nowIso) : '',
        how_to_play_en: input.how_to_play_en ? sanitizeBrainText(input.how_to_play_en, 'en', nowIso) : '',
        risk_note_zh: input.risk_note_zh ? sanitizeBrainText(input.risk_note_zh, 'zh', nowIso) : '',
        risk_note_en: input.risk_note_en ? sanitizeBrainText(input.risk_note_en, 'en', nowIso) : '',
        evidence_ref: refs,
        now_iso: nowIso,
      });
      collector.recordToolCall('upsert_project', res.ok);
      if (res.ok && String(input.grade || '').trim().toUpperCase() !== 'PENDING') {
        collector.wroteProject = true;
      }
      return res;
    },
  });

  const writeProjectMemoryTool = createTool({
    id: 'write_project_memory',
    description: 'Write versioned bilingual project_memory via IntelWriteGate (PerEntityWriteMutex + optimistic lock).',
    inputSchema: z.object({
      project_handle: z.string().min(1),
      expected_version: z.number().int().min(0).default(0),
      merge_on_conflict: z.boolean().default(true),
      summary_zh: z.string().min(1),
      summary_en: z.string().min(1),
      chain_slug: z.string().optional(),
      living_doc_patch: z.record(z.unknown()).default({}),
      updated_by_agent: z.string().default('analyst'),
    }),
    execute: async (input) => {
      if (dryRun || !writeGate) return { ok: true, dryRun: true, project_handle: input.project_handle };
      const slot = collector.consumeDbWriteSlot();
      if (!slot.allowed) {
        return { ok: false, error_code: 'WRITE_BATCH_LIMIT', error: `Max ${slot.limit} DB writes per turn reached` };
      }
      const nowIso = new Date(nowFn()).toISOString();
      const refs = collector.getContractRefs({
        sourceType: 'tool_result',
        refId: `memory:${input.project_handle}`,
        capturedAt: nowIso,
        toolOk: true,
      });
      const res = await writeGate.writeProjectMemory({
        ...input,
        summary_zh: sanitizeBrainText(input.summary_zh, 'zh', nowIso),
        summary_en: sanitizeBrainText(input.summary_en, 'en', nowIso),
        evidence_ref: refs,
        now_iso: nowIso,
      });
      collector.recordToolCall('write_project_memory', res.ok);
      if (res.ok) collector.wroteProjectMemory = true;
      return trimToolPayload(res);
    },
  });

  const writeMilestoneTool = createTool({
    id: 'write_milestone',
    description: 'Write project milestone via IntelWriteGate (open-ended starts_at without ends_at MUST be ongoing, never ended).',
    inputSchema: z.object({
      project_handle: z.string().min(1),
      stage_key: z.string().min(1).max(64),
      stage_name_zh: z.string().min(1),
      stage_name_en: z.string().min(1),
      starts_at: z.string().nullable().optional(),
      ends_at: z.string().nullable().optional(),
      time_label_zh: z.string().min(1),
      time_label_en: z.string().min(1),
      status: z.enum(MILESTONE_STATUSES),
      milestone_kind: z.enum(['dated', 'condition']).optional(),
      progress_text_zh: z.string().optional(),
      progress_text_en: z.string().optional(),
      change_note_zh: z.string().optional(),
      change_note_en: z.string().optional(),
      stage_order: z.number().int().min(0).max(99).optional(),
      entry_url: z.string().default(''),
      source: z.string().default('official_tweet'),
      source_url: z.string().optional(),
    }),
    execute: async (input) => {
      if (dryRun || !writeGate) return { ok: true, dryRun: true };
      const slot = collector.consumeDbWriteSlot();
      if (!slot.allowed) {
        return { ok: false, error_code: 'WRITE_BATCH_LIMIT', error: `Max ${slot.limit} DB writes per turn reached` };
      }
      const nowIso = new Date(nowFn()).toISOString();
      const safeStatus = input.starts_at && !input.ends_at && input.status === 'ended' ? 'ongoing' : input.status;
      const refs = collector.getContractRefs({
        sourceType: 'tool_result',
        refId: `milestone:${input.project_handle}:${input.stage_key}`,
        capturedAt: nowIso,
        toolOk: true,
      });
      const res = await writeGate.writeMilestone({
        ...input,
        stage_name_zh: sanitizeBrainText(input.stage_name_zh, 'zh', nowIso),
        stage_name_en: sanitizeBrainText(input.stage_name_en, 'en', nowIso),
        time_label_zh: sanitizeBrainText(input.time_label_zh, 'zh', nowIso),
        time_label_en: sanitizeBrainText(input.time_label_en, 'en', nowIso),
        ...(input.milestone_kind ? { milestone_kind: input.milestone_kind } : {}),
        ...(input.progress_text_zh ? { progress_text_zh: sanitizeBrainText(input.progress_text_zh, 'zh', nowIso) } : {}),
        ...(input.progress_text_en ? { progress_text_en: sanitizeBrainText(input.progress_text_en, 'en', nowIso) } : {}),
        ...(input.change_note_zh ? { change_note_zh: sanitizeBrainText(input.change_note_zh, 'zh', nowIso) } : {}),
        ...(input.change_note_en ? { change_note_en: sanitizeBrainText(input.change_note_en, 'en', nowIso) } : {}),
        ...(input.stage_order !== undefined ? { stage_order: input.stage_order } : {}),
        ...(input.source_url ? { source_url: input.source_url } : {}),
        status: safeStatus,
        evidence_ref: refs,
        now_iso: nowIso,
      });
      collector.recordToolCall('write_milestone', res.ok);
      return res;
    },
  });

  const writeEntityLinkTool = createTool({
    id: 'write_entity_link',
    description: 'Record a cross-project entity_link via IntelWriteGate with verified evidence_ref.',
    inputSchema: z.object({
      source_handle: z.string().min(1),
      target_handle: z.string().min(1),
      link_type: z.enum(['same_founder', 'same_github', 'same_frontend_fp', 'same_deployer_funding', 'ecosystem_sibling', 'shill_ring']),
      confidence: z.number().int().min(0).max(100).default(75),
    }),
    execute: async (input) => {
      if (dryRun || !writeGate) return { ok: true, dryRun: true };
      const slot = collector.consumeDbWriteSlot();
      if (!slot.allowed) return { ok: false, error_code: 'WRITE_BATCH_LIMIT' };
      const nowIso = new Date(nowFn()).toISOString();
      const refs = collector.getContractRefs({
        sourceType: 'tool_result',
        refId: `link:${input.source_handle}:${input.target_handle}`,
        capturedAt: nowIso,
        toolOk: true,
      });
      const res = await writeGate.writeEntityLink({ ...input, discovered_by_agent: 'patrol', evidence_ref: refs });
      collector.recordToolCall('write_entity_link', res.ok);
      if (res.ok) collector.writtenEntityLinks.add(`${input.source_handle.toLowerCase()}->${input.target_handle.toLowerCase()}`);
      return res;
    },
  });

  const createAgentTaskTool = createTool({
    id: 'create_agent_task',
    description: 'Create a structured agent_tasks ticket (analyst tasks require a valid non-empty target_handle; deduplicated against queued/running tasks).',
    inputSchema: z.object({
      task_type: z.string().default('backfill_research'),
      assigned_role: z.enum(AGENT_ROLES).default('analyst'),
      target_handle: z.string().default(''),
      chain_slug: z.string().default(''),
      priority: z.number().int().min(1).max(100).default(75),
      payload: z.record(z.unknown()).default({}),
      created_by: z.string().default('patrol'),
    }),
    execute: async (input) => {
      const cleanHandle = input.target_handle.trim().replace(/^@+/, '').toLowerCase();
      const cleanChain = input.chain_slug.trim().toLowerCase();
      const cleanType = input.task_type.trim().toLowerCase();

      if (input.assigned_role === 'analyst' && !cleanHandle) {
        return {
          ok: false,
          error_code: 'TARGET_HANDLE_REQUIRED',
          error: 'Analyst tasks require a valid non-empty target_handle',
        };
      }
      if (dryRun || !writeGate) return { ok: true, dryRun: true };

      const taskKey = `${input.assigned_role}:${cleanType}:${cleanHandle}:${cleanChain}`;
      if (
        collector.createdTaskKeys.has(taskKey) ||
        (input.assigned_role === 'analyst' && cleanHandle && collector.createdTaskHandles.has(cleanHandle))
      ) {
        return { ok: true, deduplicated: true, target_handle: cleanHandle };
      }

      if (intelDb) {
        const existing =
          input.assigned_role === 'analyst' && cleanHandle
            ? (intelDb
                .prepare(
                  `SELECT id FROM agent_tasks
                   WHERE status IN ('queued', 'running') AND assigned_role = 'analyst' AND LOWER(target_handle) = ?
                   LIMIT 1`,
                )
                .get(cleanHandle) as { id?: string } | undefined)
            : (intelDb
                .prepare(
                  `SELECT id FROM agent_tasks
                   WHERE status IN ('queued', 'running')
                     AND LOWER(task_type) = ? AND LOWER(target_handle) = ? AND LOWER(chain_slug) = ?
                   LIMIT 1`,
                )
                .get(cleanType, cleanHandle, cleanChain) as { id?: string } | undefined);
        if (existing?.id) {
          collector.createdTaskKeys.add(taskKey);
          if (cleanHandle) collector.createdTaskHandles.add(cleanHandle);
          return { ok: true, deduplicated: true, existing_id: existing.id };
        }
      }

      const slot = collector.consumeDbWriteSlot();
      if (!slot.allowed) return { ok: false, error_code: 'WRITE_BATCH_LIMIT' };
      const res = writeGate.createTask({ ...input, target_handle: cleanHandle, chain_slug: cleanChain });
      collector.recordToolCall('create_agent_task', res.ok);
      if (res.ok) {
        collector.createdTaskKeys.add(taskKey);
        if (cleanHandle) collector.createdTaskHandles.add(cleanHandle);
      }
      return res;
    },
  });

  const ALLOWED_ISSUE_CATEGORIES = new Set([
    'gateway_timeout',
    'translation_fallback',
    'sensor_error',
    'fast_lane_security_breaker',
    'feedback_issue',
  ]);
  const ROUTINE_SINGLE_PROJECT_NOTE_RE =
    /\b(fx_not_found|not_found|404|github data unavailable|tweet timeline unavailable|profile provider returned|personal portfolio|personal account|bio-diff cascade misclassified|missing tweets)\b/i;

  const reportAgentIssueTool = createTool({
    id: 'report_agent_issue',
    description:
      'Report a genuine systemic issue or actionable feedback to the Owner Feedback Center (问题反馈中心). ALWAYS write title in concise Chinese (中文). NEVER report routine single-project missing tweets/404/FX_NOT_FOUND/personal-account triage notes.',
    inputSchema: z.object({
      severity: z.enum(['info', 'warn', 'error', 'critical']).default('warn'),
      source_role: z.string().default('chief'),
      category: z
        .string()
        .default('feedback_issue')
        .describe('Use one of: gateway_timeout | translation_fallback | sensor_error | fast_lane_security_breaker | feedback_issue'),
      project_handle: z.string().default(''),
      chain_slug: z.string().default(''),
      title: z.string().min(1).describe('Concise Chinese (中文) issue title for the owner.'),
      detail: z.record(z.unknown()).default({}),
    }),
    execute: async (input) => {
      if (dryRun || !writeGate) return { ok: true, dryRun: true };
      // Suppress noisy routine single-project missing-data notes so they don't spam the owner Feedback Center
      if (input.severity !== 'critical' && input.severity !== 'error' && ROUTINE_SINGLE_PROJECT_NOTE_RE.test(input.title)) {
        return { ok: true, suppressed: 'routine_single_project_note' };
      }
      const normCategory = ALLOWED_ISSUE_CATEGORIES.has(input.category) ? input.category : 'feedback_issue';
      const res = writeGate.reportIssue({ ...input, category: normCategory });
      collector.recordToolCall('report_agent_issue', res.ok);
      return res;
    },
  });

  const redirectCanonicalHandleTool = createTool({
    id: 'redirect_canonical_handle',
    description:
      'Drop a misattributed/guessed wrong handle and automatically redirect verification to the verified canonical official X handle (creating an observation stub + priority-88 analyst task if not yet curated).',
    inputSchema: z.object({
      wrong_handle: z.string().min(1),
      canonical_handle: z.string().min(1),
      website_url: z.string().optional(),
      chain_slug: z.string().optional(),
      reason_zh: z.string().optional(),
      reason_en: z.string().optional(),
    }),
    execute: async (input) => {
      if (dryRun || !intelDb) return { ok: true, dryRun: true, wrong_handle: input.wrong_handle, canonical_handle: input.canonical_handle };
      const nowIso = new Date(nowFn()).toISOString();
      const res = executeCanonicalHandleRedirect({
        intelDb,
        wrongHandle: input.wrong_handle,
        canonicalHandle: input.canonical_handle,
        websiteUrl: input.website_url,
        chainSlug: input.chain_slug,
        reasonZh: input.reason_zh,
        reasonEn: input.reason_en,
        nowIso,
      });
      collector.recordToolCall('redirect_canonical_handle', res.ok);
      return res;
    },
  });

  return {
    upsert_project: upsertProjectTool,
    write_project_memory: writeProjectMemoryTool,
    write_milestone: writeMilestoneTool,
    write_entity_link: writeEntityLinkTool,
    create_agent_task: createAgentTaskTool,
    report_agent_issue: reportAgentIssueTool,
    redirect_canonical_handle: redirectCanonicalHandleTool,
  };
}
