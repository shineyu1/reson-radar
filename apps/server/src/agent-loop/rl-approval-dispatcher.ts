/**
 * Wave 9 Phase 2 — Owner Approval Proposal Generator & TG Dispatcher (`<240` lines).
 * Scans for high-conviction L2 upgrades (`upgrade_chain_heat`, `promote_hunter_s`, `promote_win`),
 * creates deduped `pending_approval` rows in `owner_feedback`, and sends concise Chinese
 * Telegram approval cards with 1-click `[✅ 批准执行]` / `[❌ 拒绝]` buttons strictly to Owner.
 */

import type { DatabaseSync } from 'node:sqlite';
import { buildDeterministicProposalDraft, type RlProposalKind } from '@reson/brain-runtime';
import { AgentPolicyRepository, OwnerFeedbackRepository } from '@reson/db';
import { buildFeishuInteractiveCard, isFeishuEnabledEnv, sendFeishuWebhook } from '../delivery/feishu-webhook.js';
import { resolveOwnerFeishuTarget } from '../delivery/owner-feishu-target.js';
import { escapeTelegramHtml, sendTelegramMessage } from '../delivery/telegram-bot.js';

export interface RlProposalProposerOptions {
  appDb: DatabaseSync;
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  env?: Record<string, string | undefined>;
  nowFn?: () => number;
  dryRun?: boolean;
  maxProposals?: number;
}

export interface RlProposalRunSummary {
  createdCount: number;
  feishuSentCount: number;
  tgSentCount: number;
  skippedDedupCount: number;
  proposalIds: string[];
  createdKinds: RlProposalKind[];
}

interface ProposalCandidate {
  kind: RlProposalKind;
  dedupKey: string;
  targetKey: string;
  displayName: string;
  projectHandle: string;
  metrics: Record<string, string | number>;
  extraAction: Record<string, unknown>;
}

function findOwnerPersonalTelegramChatId(appDb: DatabaseSync): string {
  try {
    const rows = appDb
      .prepare(`SELECT c.config_json FROM user_delivery_channels c INNER JOIN users u ON u.id = c.user_id WHERE u.role = 'owner' AND c.channel_type = 'telegram_official' AND c.enabled = 1 ORDER BY c.updated_at DESC LIMIT 5`)
      .all() as Array<{ config_json?: string }>;
    for (const r of rows) {
      const cfg = JSON.parse(String(r.config_json || '{}')) as Record<string, unknown>;
      const chatId = String(cfg.chat_id ?? cfg.telegram_chat_id ?? '').trim();
      if (chatId) return chatId;
    }
  } catch { /* ignore */ }
  return '';
}

function isProposalDeduped(intelDb: DatabaseSync, policyRepo: AgentPolicyRepository, dedupKey: string): boolean {
  if (policyRepo.getPolicyRecord(`rl_prop:${dedupKey}`)) return true;
  const row = intelDb
    .prepare(`SELECT id FROM owner_feedback WHERE target_type = 'proposal' AND (target_id = ? OR applied_action_json LIKE ?) AND status IN ('pending_approval', 'applied', 'rejected') LIMIT 1`)
    .get(dedupKey, `%"dedup_key":"${dedupKey}"%`) as { id?: string } | undefined;
  return Boolean(row?.id);
}

function collectProposalCandidates(appDb: DatabaseSync, intelDb: DatabaseSync): ProposalCandidate[] {
  const out: ProposalCandidate[] = [];

  // 1. upgrade_chain_heat: active cold chain with >=5 projects and >=2 S/A/B
  const coldChains = intelDb
    .prepare(
      `SELECT cr.slug, cr.display_name, cr.display_name_zh, COUNT(p.handle) AS total_cnt,
              SUM(CASE WHEN UPPER(p.grade) IN ('S','A') THEN 1 ELSE 0 END) AS sa_cnt,
              SUM(CASE WHEN UPPER(p.grade) = 'B' THEN 1 ELSE 0 END) AS b_cnt
       FROM chain_rosters cr INNER JOIN projects p ON LOWER(p.chain_slug) = LOWER(cr.slug)
       WHERE cr.status = 'active' AND cr.heat_tier = 'cold' AND p.pool_tier NOT IN ('dropped','parked')
       GROUP BY cr.slug
       HAVING COUNT(p.handle) >= 5
         AND SUM(CASE WHEN UPPER(p.grade) IN ('S','A') THEN 1 ELSE 0 END) >= 1
         AND SUM(CASE WHEN UPPER(p.grade) IN ('S','A','B') THEN 1 ELSE 0 END) >= 2
       ORDER BY sa_cnt DESC, total_cnt DESC LIMIT 5`,
    )
    .all() as Array<{ slug: string; display_name: string; display_name_zh: string; total_cnt: number; sa_cnt: number; b_cnt: number }>;

  for (const c of coldChains) {
    const slug = c.slug.toLowerCase();
    out.push({
      kind: 'upgrade_chain_heat', dedupKey: `upgrade_chain_heat:${slug}`, targetKey: slug,
      displayName: c.display_name_zh || c.display_name || c.slug, projectHandle: '',
      metrics: { discovered_count: Number(c.total_cnt), sa_count: Number(c.sa_cnt), b_count: Number(c.b_cnt) },
      extraAction: { chainSlug: slug, target_heat_tier: 'hot', patrol_interval_hours: 6 },
    });
  }

  // 2. promote_hunter_s: active tier A smart account with early_hits >= 3 and noise_ratio <= 0.25
  const hunters = intelDb
    .prepare(
      `SELECT sa.handle, sa.display_name, css.early_hits, css.sample_count, css.noise_ratio
       FROM smart_accounts sa INNER JOIN compounding_source_scores css ON LOWER(css.handle) = LOWER(sa.handle)
       WHERE sa.status = 'active' AND UPPER(sa.tier) = 'A' AND css.early_hits >= 3 AND css.noise_ratio <= 0.25
       ORDER BY css.early_hits DESC, css.noise_ratio ASC LIMIT 5`,
    )
    .all() as Array<{ handle: string; display_name: string; early_hits: number; sample_count: number; noise_ratio: number }>;

  for (const h of hunters) {
    const clean = h.handle.toLowerCase();
    out.push({
      kind: 'promote_hunter_s', dedupKey: `promote_hunter_s:${clean}`, targetKey: clean,
      displayName: h.display_name || clean, projectHandle: clean,
      metrics: { early_hits: Number(h.early_hits), sample_count: Number(h.sample_count), noise_ratio: Number(h.noise_ratio) },
      extraAction: { handle: clean, target_tier: 'S', target_weight: 85 },
    });
  }

  // 3. promote_win: pending win_candidate_leads OR high-signal S project >= max(first*2, 5000) not in official_wins
  const publishedWins = new Set<string>();
  const pendingLeads: Array<{ project_handle: string; detected_multiplier: number | null }> = [];
  try {
    for (const w of appDb.prepare(`SELECT LOWER(project_handle) AS h FROM official_wins WHERE status = 'published'`).all() as Array<{ h: string }>) {
      publishedWins.add(w.h);
    }
    pendingLeads.push(
      ...(appDb.prepare(`SELECT LOWER(project_handle) AS project_handle, detected_multiplier FROM win_candidate_leads WHERE review_status = 'pending' ORDER BY lead_confidence DESC LIMIT 5`).all() as Array<{ project_handle: string; detected_multiplier: number | null }>),
    );
  } catch { /* ignore minimal appDb */ }

  const winHandlesSeen = new Set<string>();
  const projStmt = intelDb.prepare(`SELECT handle, display_name, chain_label, chain_slug, first_seen_at, first_seen_followers, current_followers FROM projects WHERE LOWER(handle) = ? LIMIT 1`);
  const addWinCandidate = (handle: string, mult?: number | null) => {
    const clean = handle.toLowerCase();
    if (!clean || publishedWins.has(clean) || winHandlesSeen.has(clean)) return;
    const p = projStmt.get(clean) as { handle: string; display_name: string; chain_label: string; chain_slug: string; first_seen_at: string; first_seen_followers: number | null; current_followers: number | null } | undefined;
    if (!p) return;
    winHandlesSeen.add(clean);
    const initF = Number(p.first_seen_followers || 0);
    const currF = Number(p.current_followers || initF);
    out.push({
      kind: 'promote_win', dedupKey: `promote_win:${clean}`, targetKey: clean,
      displayName: p.display_name || clean, projectHandle: clean,
      metrics: {
        first_seen_at: p.first_seen_at || '', first_seen_followers: initF, current_followers: currF,
        ...(mult ? { multiplier: mult } : {}), chain_label: p.chain_label || p.chain_slug || '',
      },
      extraAction: { handle: clean },
    });
  };

  for (const l of pendingLeads) addWinCandidate(l.project_handle, l.detected_multiplier);
  const sValidated = intelDb
    .prepare(
      `SELECT p.handle FROM projects p
       WHERE UPPER(p.grade) = 'S' AND p.pool_tier IN ('featured','tracked')
         AND (LOWER(COALESCE(p.funding_verification_status, '')) = 'verified'
              OR EXISTS (SELECT 1 FROM project_hypotheses h WHERE LOWER(h.project_handle) = LOWER(p.handle) AND h.status = 'validated'))
       ORDER BY p.signal_score DESC LIMIT 5`,
    )
    .all() as Array<{ handle: string }>;
  for (const s of sValidated) addWinCandidate(s.handle);

  return out;
}

export async function runRlApprovalProposerOnce(opts: RlProposalProposerOptions): Promise<RlProposalRunSummary> {
  const env = opts.env ?? process.env;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const maxProposals = Math.max(1, Math.min(10, opts.maxProposals ?? 3));
  const feedbackRepo = new OwnerFeedbackRepository(opts.intelDb);
  const policyRepo = new AgentPolicyRepository(opts.intelDb);
  const summary: RlProposalRunSummary = {
    createdCount: 0, feishuSentCount: 0, tgSentCount: 0, skippedDedupCount: 0, proposalIds: [], createdKinds: [],
  };

  const candidates = collectProposalCandidates(opts.appDb, opts.intelDb);
  const feishuTarget = isFeishuEnabledEnv(env) ? resolveOwnerFeishuTarget(opts.appDb, env) : null;
  const publicAppUrl = String(env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');
  const botToken = String(env.OFFICIAL_TG_BOT_TOKEN || '').trim();
  const ownerChatId = findOwnerPersonalTelegramChatId(opts.appDb);

  for (const cand of candidates) {
    if (summary.createdCount >= maxProposals) break;
    if (isProposalDeduped(opts.intelDb, policyRepo, cand.dedupKey)) {
      summary.skippedDedupCount += 1;
      continue;
    }

    const draft = buildDeterministicProposalDraft({
      kind: cand.kind, targetKey: cand.targetKey, displayName: cand.displayName, metrics: cand.metrics,
    });
    const fb = feedbackRepo.create({
      targetType: 'proposal', targetId: cand.dedupKey, projectHandle: cand.projectHandle,
      feedbackKind: 'approve', noteText: draft.titleZh, status: 'pending_approval', nowIso,
      appliedAction: {
        type: cand.kind, dedup_key: cand.dedupKey, target_key: cand.targetKey,
        title_zh: draft.titleZh, summary_zh: draft.summaryZh, action_label_zh: draft.actionLabelZh,
        ...(draft.tweetDraftZh ? { tweet_draft_zh: draft.tweetDraftZh } : {}),
        metrics: cand.metrics, ...cand.extraAction,
      },
    });
    policyRepo.setPolicy(`rl_prop:${cand.dedupKey}`, { feedback_id: fb.id, kind: cand.kind, created_at: nowIso }, 'rl_proposer', nowIso);

    summary.createdCount += 1;
    summary.proposalIds.push(fb.id);
    summary.createdKinds.push(cand.kind);

    if (feishuTarget) {
      const card = buildFeishuInteractiveCard({
        title: `📋 [L2 进化提案] ${draft.titleZh}`,
        headerTemplate: 'indigo',
        summary: draft.summaryZh,
        markdownBlocks: draft.tweetDraftZh ? [`**推荐推文草稿**\n${draft.tweetDraftZh}`] : undefined,
        fields: [
          { label: '提案动作', value: draft.actionLabelZh || cand.kind },
          { label: '目标对象', value: cand.displayName || cand.targetKey },
          { label: '提案编号', value: fb.id },
        ],
        actionUrl: `${publicAppUrl}/?tab=admin`,
        actionText: '前往站长后台审批',
        footerNote: 'Reson 飞书主通道 · L2 进化提案审批',
      });
      const fRes = await sendFeishuWebhook({
        webhookUrl: feishuTarget.webhookUrl, secret: feishuTarget.secret, card,
        fetchFn: opts.fetchFn, dryRun: opts.dryRun, nowMs, env,
      });
      if (fRes.ok && (fRes.sent || fRes.dryRun)) summary.feishuSentCount += 1;
    }

    if (botToken && ownerChatId) {
      const textParts = [`<b>📋 ${escapeTelegramHtml(draft.titleZh)}</b>`, escapeTelegramHtml(draft.summaryZh)];
      if (draft.tweetDraftZh) textParts.push(`\n<i>推荐推文草稿：</i>\n${escapeTelegramHtml(draft.tweetDraftZh)}`);
      const tgRes = await sendTelegramMessage({
        botToken, chatId: ownerChatId, text: textParts.join('\n'),
        replyMarkup: {
          inline_keyboard: [[
            { text: '✅ 批准执行', callback_data: `cb:fb:approve:${fb.id}` },
            { text: '❌ 拒绝', callback_data: `cb:fb:reject:${fb.id}` },
          ]],
        },
        fetchFn: opts.fetchFn, dryRun: opts.dryRun, env,
      });
      if (tgRes.ok && (tgRes.sent || tgRes.dryRun)) summary.tgSentCount += 1;
    }
  }
  return summary;
}
