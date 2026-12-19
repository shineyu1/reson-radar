/**
 * Autonomous Canonical Handle Redirect (`canonical-handle-redirect.ts`, <105 lines).
 * Used both as a Mastra Analyst tool (`redirect_canonical_handle`) AND as a deterministic
 * fallback in `persistAnalystDecision` whenever a dossier cites a different official X handle:
 *  1. Drops the misattributed handle (`pool_tier='dropped'`, `grade='REJECT'`, clears `canonical_root_domain`)
 *  2. If the canonical handle is not yet `featured`/`tracked`, creates an `observation` stub
 *     inheriting verified `website_url` & `chain_slug`, and queues a priority-88 analyst task!
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString } from '@reson/core';
import { extractRootDomainFromUrl, sanitizeProjectWebsiteUrl } from '@reson/tools';

export interface CanonicalHandleRedirectParams {
  intelDb: DatabaseSync | null | undefined;
  wrongHandle: string;
  canonicalHandle: string;
  reasonZh?: string;
  reasonEn?: string;
  websiteUrl?: string;
  chainSlug?: string;
  nowIso?: string;
}

export interface CanonicalHandleRedirectResult {
  ok: boolean;
  redirected: boolean;
  wrongHandle: string;
  canonicalHandle: string;
  taskId: string | null;
  skippedReason?: string;
}

export function executeCanonicalHandleRedirect(
  params: CanonicalHandleRedirectParams,
): CanonicalHandleRedirectResult {
  const wrong = extractHandleString(params.wrongHandle) || '';
  const canonical = extractHandleString(params.canonicalHandle) || '';
  const nowIso = params.nowIso || new Date().toISOString();

  if (!params.intelDb || !wrong || !canonical || wrong === canonical || HARD_INFRA_HANDLES.has(canonical)) {
    return {
      ok: false,
      redirected: false,
      wrongHandle: wrong,
      canonicalHandle: canonical,
      taskId: null,
      skippedReason: 'invalid_or_same_handle',
    };
  }

  const wrongRow = params.intelDb
    .prepare(
      `SELECT website_url, canonical_root_domain, chain_slug, chain_label
       FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`,
    )
    .get(wrong) as {
      website_url?: string;
      canonical_root_domain?: string;
      chain_slug?: string;
      chain_label?: string;
    } | undefined;

  const inheritedWebsite = sanitizeProjectWebsiteUrl(params.websiteUrl || wrongRow?.website_url || '');
  const inheritedRoot = inheritedWebsite ? extractRootDomainFromUrl(inheritedWebsite) : (wrongRow?.canonical_root_domain || '');
  const inheritedChain = String(params.chainSlug || wrongRow?.chain_slug || '').trim().toLowerCase();
  const inheritedChainLabel = String(wrongRow?.chain_label || '').trim();

  const dropReasonZh = params.reasonZh || `账号错配已淘汰，自动重定向核验官方主号 @${canonical}`;
  const dropReasonEn = params.reasonEn || `Misattributed handle dropped; automatically redirected to canonical @${canonical}.`;

  // 1. Drop wrong handle and release its canonical_root_domain so the real handle can claim it cleanly
  params.intelDb
    .prepare(
      `UPDATE projects
       SET pool_tier = 'dropped', grade = 'REJECT', canonical_root_domain = '',
           pool_reason_zh = ?, pool_reason_en = ?, updated_at = ?
       WHERE LOWER(handle) = LOWER(?)`,
    )
    .run(dropReasonZh, dropReasonEn, nowIso, wrong);

  // 2. If canonical handle is already curated (`featured`/`tracked`), no stub or duplicate task needed
  const canonRow = params.intelDb
    .prepare(`SELECT handle, pool_tier FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
    .get(canonical) as { handle?: string; pool_tier?: string } | undefined;
  const canonTier = String(canonRow?.pool_tier || '').trim().toLowerCase();
  if (canonTier === 'featured' || canonTier === 'tracked') {
    return {
      ok: true,
      redirected: true,
      wrongHandle: wrong,
      canonicalHandle: canonical,
      taskId: null,
      skippedReason: 'canonical_already_curated',
    };
  }

  // 3. Upsert observation stub for canonical handle inheriting verified website & chain
  params.intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label,
        website_url, canonical_root_domain, one_liner_zh, one_liner_en,
        first_discoverer, first_seen_at, version, created_at, updated_at
      ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, 'canonical_redirect', ?, 1, ?, ?)`,
    )
    .run(
      canonical,
      canonical,
      inheritedChain,
      inheritedChainLabel,
      inheritedWebsite,
      inheritedRoot,
      `@${canonical} 由错配账号 @${wrong} 自动重定向发现，待深度核验官方档案。`,
      `@${canonical} auto-redirected from misattributed handle @${wrong}; pending official dossier verification.`,
      nowIso,
      nowIso,
      nowIso,
    );

  // 4. Enqueue deduplicated priority-88 analyst task
  const dup = params.intelDb
    .prepare(
      `SELECT id FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
       LIMIT 1`,
    )
    .get(canonical) as { id?: string } | undefined;
  if (dup?.id) {
    return { ok: true, redirected: true, wrongHandle: wrong, canonicalHandle: canonical, taskId: dup.id };
  }

  const taskId = `task_redir_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  params.intelDb
    .prepare(
      `INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, 'canonical_handle_redirect', 'analyst', ?, ?, 88, 'queued', ?, ?, ?, 'analyst_redirect', ?)`,
    )
    .run(
      taskId,
      canonical,
      inheritedChain,
      AGENT_STEP_BUDGETS.analyst_deep.maxSteps,
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({ redirected_from: wrong, website_url: inheritedWebsite, chain_slug: inheritedChain }),
      nowIso,
    );

  return { ok: true, redirected: true, wrongHandle: wrong, canonicalHandle: canonical, taskId };
}
