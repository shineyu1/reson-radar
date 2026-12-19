/**
 * Wave 9 Admin RL Evolution Loop Routes (`/api/v1/admin/rl-*`, `<210` lines).
 * Strictly `access: 'admin'` (Owner session or ADMIN_API_TOKEN only).
 */

import {
  AgentPolicyRepository,
  DISCOVERY_ROUTE_LABELS_ZH,
  DynamicRuleRepository,
  OwnerFeedbackRepository,
  RlLoopRepository,
  normalizeDiscoveryRouteKey,
  type DynamicRuleKind,
} from '@reson/db';
import { executeApprovedL2Proposal } from '../agent-loop/feedback-helpers.js';
import { runPod2SelfQaAudit } from '../agent-loop/pod2-qa.js';
import { runRlApprovalProposerOnce } from '../agent-loop/rl-approval-dispatcher.js';
import { runRewardBacktestOnce } from '../agent-loop/rl-reward-backtester.js';
import { STAKEOUT_ROUTE_LABELS_ZH } from '../agent-loop/stakeout-hypothesis-seeder.js';
import { runPod1SelfQaAudit } from '../agent-loop/smart-money-lifecycle.js';
import { runPod4SelfQaAudit } from '../delivery/pod4-push-guard.js';
import { runPod3SelfQaAudit } from '../scheduler/pod3-hygiene.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

interface SourceLeaderboardRow {
  handle: string;
  tier: string;
  entity_type: string;
  status: string;
  pinned_immune: number;
  early_hits: number;
  sample_count: number;
  wilson_lower_95: number;
  noise_ratio: number;
}

export const rlLoopRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/admin/rl-dashboard',
    access: 'admin',
    handler: (ctx) => {
      const nowMs = ctx.deps.nowFn();
      const windowParam = Number(ctx.url.searchParams.get('window') || 7);
      const windowDays: 7 | 30 = windowParam === 30 ? 30 : 7;

      const rlRepo = new RlLoopRepository(ctx.deps.intelDb);
      const feedbackRepo = new OwnerFeedbackRepository(ctx.deps.intelDb);

      const routeRoi = rlRepo.computeLiveRouteRoi(windowDays, nowMs, ctx.deps.appDb);
      const hypothesisStats = rlRepo.getHypothesisStats();
      const recentHypotheses = rlRepo.listHypotheses({ limit: 30 }).map((h) => {
        const routeKey = normalizeDiscoveryRouteKey(h.source_route);
        return {
          id: h.id,
          project_handle: h.project_handle,
          source_route: h.source_route,
          route_label_zh: STAKEOUT_ROUTE_LABELS_ZH[h.source_route] || DISCOVERY_ROUTE_LABELS_ZH[routeKey] || '其他信源',
          hypothesis_text_zh: h.hypothesis_text_zh,
          validation_criteria_zh: h.validation_criteria_zh,
          status: h.status,
          baseline_followers: h.baseline_followers,
          latest_followers: h.latest_followers,
          expires_at: h.expires_at,
          reward_score: h.reward_score,
          outcome_note_zh: h.outcome_note_zh,
          updated_at: h.updated_at,
        };
      });

      const pendingProposals = feedbackRepo
        .listRecent(30, { status: 'pending_approval', targetType: 'proposal' })
        .map((fb) => {
          const act = fb.applied_action as Record<string, unknown>;
          const kind = String(act.type || 'update_policy');
          const targetHandle = String(fb.project_handle || act.handle || act.chainSlug || act.target_key || fb.target_id || '');
          return {
            id: fb.id,
            kind,
            target_handle: targetHandle,
            title_zh: String(act.title_zh || fb.note_text || `审批提案 ${fb.id}`),
            summary_zh: String(act.summary_zh || act.reasonZh || fb.note_text || ''),
            action_label_zh: String(act.action_label_zh || '批准执行'),
            tweet_draft_zh: typeof act.tweet_draft_zh === 'string' && act.tweet_draft_zh ? act.tweet_draft_zh : undefined,
            metrics: (act.metrics && typeof act.metrics === 'object' ? act.metrics : {}) as Record<string, string | number>,
            created_at: fb.created_at,
          };
        });

      const topSources = (ctx.deps.intelDb
        .prepare(
          `SELECT css.handle, COALESCE(sa.tier, 'A') AS tier, COALESCE(sa.entity_type, 'community_hunter') AS entity_type,
                  COALESCE(sa.status, css.status) AS status, css.pinned_immune,
                  css.early_hits, css.sample_count, css.wilson_lower_95, css.noise_ratio
           FROM compounding_source_scores css
           LEFT JOIN smart_accounts sa ON LOWER(sa.handle) = LOWER(css.handle)
           ORDER BY css.early_hits DESC, css.wilson_lower_95 DESC, css.sample_count DESC
           LIMIT 5`,
        )
        .all() as unknown as SourceLeaderboardRow[]).map((s) => ({
        handle: s.handle,
        tier: s.tier,
        entity_type: s.entity_type,
        status: s.status,
        pinned_immune: Number(s.pinned_immune) === 1,
        early_hits: Number(s.early_hits || 0),
        sample_count: Number(s.sample_count || 0),
        wilson_lower_95: Number(s.wilson_lower_95 || 0),
        noise_ratio: Number(s.noise_ratio || 0),
      }));

      const noisySources = (ctx.deps.intelDb
        .prepare(
          `SELECT css.handle, COALESCE(sa.tier, 'A') AS tier, COALESCE(sa.entity_type, 'community_hunter') AS entity_type,
                  COALESCE(sa.status, css.status) AS status, css.pinned_immune,
                  css.early_hits, css.sample_count, css.wilson_lower_95, css.noise_ratio
           FROM compounding_source_scores css
           LEFT JOIN smart_accounts sa ON LOWER(sa.handle) = LOWER(css.handle)
           WHERE css.noise_ratio > 0
             AND css.sample_count >= 12
             AND COALESCE(sa.status, css.status) IN ('active', 'probation')
             AND COALESCE(sa.entity_type, 'community_hunter') NOT IN ('vc_fund', 'chain_official', 'launchpad_exchange')
             AND COALESCE(css.pinned_immune, 0) = 0
           ORDER BY css.noise_ratio DESC, css.sample_count DESC
           LIMIT 5`,
        )
        .all() as unknown as SourceLeaderboardRow[]).map((s) => ({
        handle: s.handle,
        tier: s.tier,
        entity_type: s.entity_type,
        status: s.status,
        pinned_immune: Number(s.pinned_immune) === 1,
        early_hits: Number(s.early_hits || 0),
        sample_count: Number(s.sample_count || 0),
        wilson_lower_95: Number(s.wilson_lower_95 || 0),
        noise_ratio: Number(s.noise_ratio || 0),
      }));

      return {
        data: {
          window_days: windowDays,
          generated_at: new Date(nowMs).toISOString(),
          route_roi: routeRoi,
          hypothesis_stats: hypothesisStats,
          recent_hypotheses: recentHypotheses,
          pending_proposals: pendingProposals,
          source_leaderboard: {
            top_sources: topSources,
            noisy_sources: noisySources,
          },
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/rl-proposals/:id/decide',
    access: 'admin',
    handler: async (ctx) => {
      const id = String(ctx.params.id || '').trim();
      const body = await readJsonBody<{ decision?: unknown }>(ctx.req);
      const decision = String(body.decision || '').trim().toLowerCase();
      if (decision !== 'approve' && decision !== 'reject') {
        throw new HttpError(400, 'INVALID_DECISION', 'decision must be "approve" or "reject"');
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const feedbackRepo = new OwnerFeedbackRepository(ctx.deps.intelDb);
      const policyRepo = new AgentPolicyRepository(ctx.deps.intelDb);
      const fb = feedbackRepo.getById(id);
      if (!fb) throw new HttpError(404, 'PROPOSAL_NOT_FOUND', `Proposal not found: ${id}`);
      if (fb.status !== 'pending_approval') {
        throw new HttpError(409, 'PROPOSAL_ALREADY_DECIDED', `Proposal ${id} is already ${fb.status}`);
      }

      if (decision === 'approve') {
        const summaryZh = executeApprovedL2Proposal(
          { appDb: ctx.deps.appDb, intelDb: ctx.deps.intelDb, policyRepo, feedbackRepo },
          fb,
          nowIso,
        );
        return { data: { id: fb.id, decision: 'approve', summary_zh: summaryZh } };
      }

      feedbackRepo.updateStatus(fb.id, 'rejected', { nowIso });
      return { data: { id: fb.id, decision: 'reject', summary_zh: `已拒绝提案 ${fb.id}，未执行变更。` } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/rl-backtest/run',
    access: 'admin',
    handler: async (ctx) => {
      const backtest = runRewardBacktestOnce({
        appDb: ctx.deps.appDb,
        intelDb: ctx.deps.intelDb,
        nowFn: ctx.deps.nowFn,
      });
      const proposals = await runRlApprovalProposerOnce({
        appDb: ctx.deps.appDb,
        intelDb: ctx.deps.intelDb,
        fetchFn: ctx.deps.fetchFn,
        env: ctx.deps.env,
        nowFn: ctx.deps.nowFn,
        dryRun: false,
      });
      return { data: { backtest, proposals } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/pod1-qa',
    access: 'admin',
    handler: (ctx) => ({
      data: runPod1SelfQaAudit(ctx.deps.intelDb, ctx.deps.nowFn()),
    }),
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/pod2-qa',
    access: 'admin',
    handler: (ctx) => ({
      data: runPod2SelfQaAudit(ctx.deps.intelDb, ctx.deps.nowFn()),
    }),
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/pod3-qa',
    access: 'admin',
    handler: (ctx) => ({
      data: runPod3SelfQaAudit(ctx.deps.intelDb, ctx.deps.nowFn()),
    }),
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/pod4-qa',
    access: 'admin',
    handler: (ctx) => ({
      data: runPod4SelfQaAudit(ctx.deps.appDb, ctx.deps.intelDb, ctx.deps.nowFn()),
    }),
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/dynamic-rules',
    access: 'admin',
    handler: (ctx) => ({
      data: { items: new DynamicRuleRepository(ctx.deps.intelDb).listAllRules(100) },
    }),
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/dynamic-rules',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ rule_kind?: string; pattern?: string; description?: string; enabled?: boolean }>(ctx.req);
      const validKinds = new Set<DynamicRuleKind>(['noise_pattern', 'teaser_pattern', 'actionable_pattern', 'handle_mute']);
      const rawKind = String(body.rule_kind || 'noise_pattern').trim().toLowerCase() as DynamicRuleKind;
      if (!validKinds.has(rawKind)) {
        throw new HttpError(400, 'INVALID_RULE_KIND', `Unsupported rule_kind: ${rawKind}`);
      }
      const pattern = String(body.pattern || '').trim();
      if (!pattern) throw new HttpError(400, 'INVALID_PATTERN', 'pattern is required');
      const rule = new DynamicRuleRepository(ctx.deps.intelDb).createRule({
        ruleKind: rawKind,
        pattern,
        description: String(body.description || '').trim(),
        enabled: body.enabled !== false,
        createdBy: ctx.adminActor || 'owner',
        nowIso: new Date(ctx.deps.nowFn()).toISOString(),
      });
      return { status: 201, data: { rule } };
    },
  },
];
