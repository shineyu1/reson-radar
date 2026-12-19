/**
 * Reson V2.1 Wave 3 — Emerging-Chain Opportunity Radar & Launchpad Linkage Runner (`<= 170L`).
 * On `cold -> warm/hot` promotion or `ignition_score >= 60`, updates `chain_rosters`,
 * `chain_onchain_snapshots`, writes deduped `signal_pool (source_type='chain_opportunity')`,
 * boosts observation launchpads on that chain, and optionally triggers official portal scan.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import { ChainRosterRepository, SignalPoolRepository } from '@reson/db';
import { ensureChainOnchainSnapshotsTable } from '../domain/chain-deep-presenter.js';
import { evaluateBackgroundAnalystGate } from '../scheduler/analyst-task-gate.js';
import { isWave2RadarEnvEnabled } from './free-launchpad-discovery-shared.js';
import { CHAIN_PORTAL_SOURCES, runChainPortalLaunchpadRadarOnce } from './chain-portal-launchpad-radar.js';
import {
  isChainLaunchpadRow,
  listChainOpportunities,
  normalizeOpportunityChainSlug,
  type ChainOnchainPulseOverride,
  type ChainOpportunityItem,
} from './chain-opportunity-scoring.js';

export * from './chain-opportunity-scoring.js';

export const CHAIN_OPPORTUNITY_RADAR_INTERVAL_MS = 60 * 60 * 1000;

export interface ChainOpportunityRadarOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  pulseOverrides?: Record<string, ChainOnchainPulseOverride>;
  triggerPortalScan?: boolean;
}

export interface ChainOpportunityRadarSummary {
  skipped: boolean;
  skipReason: string;
  chainsEvaluated: number;
  promotedChains: string[];
  signalsWritten: number;
  launchpadsBoosted: number;
  portalsTriggered: string[];
  opportunities: ChainOpportunityItem[];
}

export function isChainOpportunityRadarEnabled(
  env: Record<string, string | undefined>,
  sensorsEnabled: boolean,
): boolean {
  return isWave2RadarEnvEnabled(env, 'CHAIN_OPPORTUNITY_RADAR_ENABLED', sensorsEnabled);
}

export async function runChainOpportunityRadarOnce(
  opts: ChainOpportunityRadarOptions,
): Promise<ChainOpportunityRadarSummary> {
  const env = opts.env ?? process.env;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const summary: ChainOpportunityRadarSummary = {
    skipped: false, skipReason: '', chainsEvaluated: 0, promotedChains: [],
    signalsWritten: 0, launchpadsBoosted: 0, portalsTriggered: [], opportunities: [],
  };
  if (String(env.CHAIN_OPPORTUNITY_RADAR_ENABLED ?? '').trim() === '0') {
    summary.skipped = true;
    summary.skipReason = 'disabled_by_env';
    return summary;
  }

  ensureChainOnchainSnapshotsTable(opts.intelDb);
  const rosterRepo = new ChainRosterRepository(opts.intelDb);
  const signalRepo = new SignalPoolRepository(opts.intelDb);
  const opportunities = listChainOpportunities(opts.intelDb, { nowMs, pulseOverrides: opts.pulseOverrides });
  summary.chainsEvaluated = opportunities.length;
  summary.opportunities = opportunities;

  const upsertSnap = opts.intelDb.prepare(`
    INSERT INTO chain_onchain_snapshots (
      chain_slug, stage_kind, stage_label_zh, tvl_usd, tvl_label, tvl_change_7d_pct,
      ignition_score, ignition_tier, ignition_label_zh, ignition_reason_zh, popular_trend_zh, updated_at
    ) VALUES (?, 'mainnet_live', '生态升温监控', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chain_slug) DO UPDATE SET
      tvl_usd = COALESCE(excluded.tvl_usd, chain_onchain_snapshots.tvl_usd),
      tvl_change_7d_pct = COALESCE(excluded.tvl_change_7d_pct, chain_onchain_snapshots.tvl_change_7d_pct),
      ignition_score = excluded.ignition_score,
      ignition_tier = excluded.ignition_tier,
      ignition_label_zh = excluded.ignition_label_zh,
      ignition_reason_zh = excluded.ignition_reason_zh,
      popular_trend_zh = excluded.popular_trend_zh,
      updated_at = excluded.updated_at
  `);

  for (const item of opportunities) {
    await new Promise<void>((r) => setImmediate(r));
    const prevRoster = rosterRepo.getRoster(item.slug);
    const prevTier = prevRoster?.heatTier ?? 'cold';
    const shouldLink = (prevTier === 'cold' && (item.heat_tier === 'warm' || item.heat_tier === 'hot')) || item.ignition_score >= 60;
    if (!shouldLink) continue;

    rosterRepo.upsertRoster({
      slug: item.slug,
      displayName: item.display_name,
      displayNameZh: item.display_name_zh,
      heatTier: item.heat_tier,
      patrolIntervalHours: item.heat_tier === 'hot' ? 4 : 8,
      status: 'active',
      nowIso,
    });
    rosterRepo.markPatrolled(item.slug, nowIso);
    summary.promotedChains.push(item.slug);

    const padNames = item.recent_launchpads_7d.slice(0, 4).map((p) => p.display_name || p.handle).join('、');
    const trendZh = padNames ? `近期生态发射台聚焦：${padNames}` : '持续监测同链早期发射台与头部协议';
    upsertSnap.run(
      item.slug,
      item.tvl_usd,
      item.tvl_usd ? `$${(item.tvl_usd / 1e6).toFixed(1)}M` : '',
      item.tvl_change_7d_pct,
      item.ignition_score,
      item.ignition_tier,
      item.heat_tier === 'hot' ? '🔥 新链起风' : '⚡ 新链升温',
      item.ignition_reason_zh,
      trendZh,
      nowIso,
    );

    const dedupKey = `chain_opportunity:${item.slug}:${nowIso.slice(0, 10)}`;
    const hadSignal = Boolean(
      opts.intelDb.prepare(`SELECT 1 FROM signal_pool WHERE dedup_key = ? LIMIT 1`).get(dedupKey),
    );
    signalRepo.upsert({
      dedupKey,
      projectHandle: item.slug,
      sourceType: 'chain_opportunity',
      certainty: item.heat_tier === 'hot' ? 'confirmed_actionable' : 'uncertain_teaser',
      poolStatus: 'held_in_pool',
      titleZh: `${item.display_name_zh} 生态升温信号灯亮起（${item.ignition_score} 分）`,
      titleEn: `${item.display_name} chain opportunity signal (${item.ignition_score}/100)`,
      summaryZh: `${item.ignition_reason_zh}${padNames ? `；重点发射台：${padNames}` : ''}`,
      summaryEn: `Chain heat upgraded to ${item.heat_tier} (score ${item.ignition_score}).`,
      rawText: JSON.stringify({ slug: item.slug, score: item.ignition_score, heat_tier: item.heat_tier, recent_launchpads_7d: item.recent_launchpads_7d }),
      eventOccurredAt: nowIso,
      nowIso,
    });
    if (!hadSignal) summary.signalsWritten += 1;

    try {
      const obsRows = opts.intelDb
        .prepare(`SELECT handle, display_name, sector_narrative, website_url, one_liner_zh, one_liner_en FROM projects WHERE LOWER(chain_slug) = ? AND pool_tier = 'observation' AND UPPER(COALESCE(grade, '')) != 'REJECT'`)
        .all(item.slug) as Array<Record<string, unknown>>;
      let obsIdx = 0;
      for (const r of obsRows) {
        obsIdx += 1;
        if (obsIdx % 25 === 0) await new Promise<void>((res) => setImmediate(res));
        if (!isChainLaunchpadRow(r)) continue;
        const h = String(r.handle || '');
        const boostPayload = {
          chain_slug: item.slug,
          ignition_score: item.ignition_score,
          display_name: String(r.display_name || ''),
          website_url: String(r.website_url || ''),
        };
        const gate = evaluateBackgroundAnalystGate(opts.intelDb, {
          targetHandle: h,
          taskType: 'chain_opportunity_launchpad_boost',
          payload: boostPayload,
          nowMs,
        });
        if (!gate.allow) continue;
        const existingTask = opts.intelDb
          .prepare(`SELECT id, priority FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued','running') LIMIT 1`)
          .get(h) as { id?: string; priority?: number } | undefined;
        if (existingTask?.id) {
          if (Number(existingTask.priority || 0) < 92) {
            opts.intelDb.prepare(`UPDATE agent_tasks SET priority = 92 WHERE id = ? AND status = 'queued'`).run(existingTask.id);
            summary.launchpadsBoosted += 1;
          }
        } else {
          const taskId = `task_co_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
          opts.intelDb.prepare(`
            INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
            VALUES (?, 'chain_opportunity_launchpad_boost', 'analyst', ?, ?, 92, 'queued', ?, ?, ?, 'chain_opportunity_radar', ?)
          `).run(taskId, h, item.slug, Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps), AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(boostPayload), nowIso);
          summary.launchpadsBoosted += 1;
        }
      }
    } catch { /* minimal schema */ }

    if (opts.triggerPortalScan && opts.fetchFn) {
      const matchingPortals = CHAIN_PORTAL_SOURCES.filter((s) => normalizeOpportunityChainSlug(s.chainSlug) === item.slug);
      if (matchingPortals.length > 0) {
        await runChainPortalLaunchpadRadarOnce({
          intelDb: opts.intelDb, env, fetchFn: opts.fetchFn, nowFn: opts.nowFn, sources: matchingPortals,
        });
        summary.portalsTriggered.push(item.slug);
      }
    }
  }

  return summary;
}
