/**
 * Wave 9 RL Feedback Loop Repository (`rl-loop-repo.ts`, <270 lines).
 * Manages `project_hypotheses`, `route_reward_snapshots`, canonical route attribution
 * (`normalizeDiscoveryRouteKey`), and live 7d/30d per-route SNR ROI computation.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type HypothesisStatus = 'proposed' | 'active' | 'validated' | 'rejected' | 'abandoned';
export type DiscoveryRouteKey =
  | 'smart_follow_delta' | 'scout_tweet' | 'founder_bio' | 'defillama' | 'rootdata_raises'
  | 'farcaster' | 'github' | 'tg_public' | 'chain_patrol' | 'other';

export const DISCOVERY_ROUTE_LABELS_ZH: Readonly<Record<DiscoveryRouteKey, string>> = Object.freeze({
  smart_follow_delta: '大V关注雷达', scout_tweet: '猎手推文扫描', founder_bio: '创始人简介追踪',
  defillama: 'DeFiLlama 新协议', rootdata_raises: 'RootData 融资动态', farcaster: 'Farcaster 开发者频道',
  github: 'GitHub 早期开源', tg_public: 'Telegram 公开频道', chain_patrol: '生态链巡逻', other: '其他信源',
});

export interface ProjectHypothesisRecord {
  id: string; project_handle: string; source_route: string; hypothesis_text_zh: string;
  validation_criteria_zh: string; status: HypothesisStatus; baseline_followers: number;
  latest_followers: number; expected_days: number; expires_at: string; reward_score: number;
  outcome_note_zh: string; created_at: string; updated_at: string;
}
export interface UpsertHypothesisInput {
  id?: string; projectHandle: string; sourceRoute: string; hypothesisTextZh?: string;
  validationCriteriaZh?: string; status?: HypothesisStatus; baselineFollowers?: number;
  latestFollowers?: number; expectedDays?: number; expiresAt?: string; rewardScore?: number;
  outcomeNoteZh?: string; nowIso?: string;
}
export interface TransitionHypothesisPatch {
  latestFollowers?: number; rewardScore?: number; outcomeNoteZh?: string; nowIso?: string;
}
export interface HypothesisStats {
  total: number; proposed: number; active: number; validated: number; rejected: number; abandoned: number;
}
export interface RouteRewardRow {
  id: string; window_days: number; snapshot_date: string; route_key: DiscoveryRouteKey;
  candidates_discovered: number; analyst_tasks_consumed: number; promoted_sa_count: number;
  promoted_b_count: number; rejected_noise_count: number; owner_good_count: number;
  owner_noise_count: number; verified_wins_count: number; follower_2x_hits: number;
  snr_roi_score: number; created_at: string;
}
export interface SaveRouteRewardSnapshotInput {
  id?: string; window_days: number; snapshot_date: string; route_key: DiscoveryRouteKey | string;
  candidates_discovered?: number; analyst_tasks_consumed?: number; promoted_sa_count?: number;
  promoted_b_count?: number; rejected_noise_count?: number; owner_good_count?: number;
  owner_noise_count?: number; verified_wins_count?: number; follower_2x_hits?: number;
  snr_roi_score?: number; created_at?: string;
}
export interface RouteRoiSummary {
  route_key: DiscoveryRouteKey; label_zh: string; window_days: 7 | 30;
  candidates_discovered: number; analyst_tasks_consumed: number; promoted_sa_count: number;
  promoted_b_count: number; rejected_noise_count: number; owner_good_count: number;
  owner_noise_count: number; verified_wins_count: number; follower_2x_hits: number; snr_roi_score: number;
}

const CANONICAL_ROUTES = new Set<string>(Object.keys(DISCOVERY_ROUTE_LABELS_ZH));
const cleanHandle = (raw?: string | null): string => String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();

export function normalizeDiscoveryRouteKey(firstDiscoverer?: string | null, taskType?: string | null): DiscoveryRouteKey {
  const disc = cleanHandle(firstDiscoverer);
  const task = String(taskType ?? '').trim().toLowerCase();
  if (CANONICAL_ROUTES.has(task)) return task as DiscoveryRouteKey;
  if (CANONICAL_ROUTES.has(disc)) return disc as DiscoveryRouteKey;
  for (const s of [task, disc]) {
    if (!s) continue;
    if (/rootdata|defillama_raises?|raise_discovery/.test(s)) return 'rootdata_raises';
    if (/defillama|llama/.test(s)) return 'defillama';
    if (/farcaster|warpcast|^fc:/.test(s)) return 'farcaster';
    if (/github|^gh:/.test(s)) return 'github';
    if (/founder_bio|founder_cascade|bio_watch/.test(s)) return 'founder_bio';
    if (/follow_delta|smart_follow|live_delta/.test(s)) return 'smart_follow_delta';
    if (/scout_tweet|scout_launchpad/.test(s)) return 'scout_tweet';
    if (/^tg:|tg_public|telegram|^tg_/.test(s)) return 'tg_public';
    if (/patrol|warroom/.test(s)) return 'chain_patrol';
  }
  return 'other';
}

function mapHypothesisRow(r: Record<string, unknown>): ProjectHypothesisRecord {
  return {
    id: String(r.id), project_handle: String(r.project_handle), source_route: String(r.source_route || 'unknown'),
    hypothesis_text_zh: String(r.hypothesis_text_zh || ''), validation_criteria_zh: String(r.validation_criteria_zh || ''),
    status: String(r.status || 'proposed') as HypothesisStatus, baseline_followers: Number(r.baseline_followers || 0),
    latest_followers: Number(r.latest_followers || 0), expected_days: Number(r.expected_days || 14),
    expires_at: String(r.expires_at || ''), reward_score: Number(r.reward_score || 0),
    outcome_note_zh: String(r.outcome_note_zh || ''), created_at: String(r.created_at || ''), updated_at: String(r.updated_at || ''),
  };
}

function mapSnapshotRow(r: Record<string, unknown>): RouteRewardRow {
  return {
    id: String(r.id), window_days: Number(r.window_days || 7), snapshot_date: String(r.snapshot_date || ''),
    route_key: normalizeDiscoveryRouteKey(String(r.route_key || 'other')),
    candidates_discovered: Number(r.candidates_discovered || 0), analyst_tasks_consumed: Number(r.analyst_tasks_consumed || 0),
    promoted_sa_count: Number(r.promoted_sa_count || 0), promoted_b_count: Number(r.promoted_b_count || 0),
    rejected_noise_count: Number(r.rejected_noise_count || 0), owner_good_count: Number(r.owner_good_count || 0),
    owner_noise_count: Number(r.owner_noise_count || 0), verified_wins_count: Number(r.verified_wins_count || 0),
    follower_2x_hits: Number(r.follower_2x_hits || 0), snr_roi_score: Number(r.snr_roi_score || 0), created_at: String(r.created_at || ''),
  };
}

function computeSnrRoiScore(m: Omit<RouteRoiSummary, 'route_key' | 'label_zh' | 'window_days' | 'snr_roi_score'>): number {
  const act = m.candidates_discovered + m.analyst_tasks_consumed + m.owner_good_count + m.owner_noise_count + m.verified_wins_count + m.follower_2x_hits;
  if (act <= 0) return 0;
  const denom = Math.max(1, m.candidates_discovered + m.owner_good_count + m.owner_noise_count);
  const pos = m.promoted_sa_count * 3 + m.promoted_b_count + m.follower_2x_hits * 2.5 + m.owner_good_count * 3 + m.verified_wins_count * 5;
  const neg = m.rejected_noise_count * 1.2 + m.owner_noise_count * 2.5;
  const prec = pos / (pos + neg + 1.5);
  const bonus = Math.min(25, m.promoted_sa_count * 5 + m.verified_wins_count * 10 + m.follower_2x_hits * 6 + m.owner_good_count * 4);
  const drag = Math.min(35, ((m.rejected_noise_count + m.owner_noise_count) / denom) * 30);
  return Number(Math.max(0, Math.min(100, prec * 75 + bonus - drag)).toFixed(1));
}

export class RlLoopRepository {
  constructor(private readonly db: DatabaseSync) {}

  upsertHypothesis(input: UpsertHypothesisInput): { record: ProjectHypothesisRecord; inserted: boolean } {
    const handle = cleanHandle(input.projectHandle);
    if (!handle) throw new Error('projectHandle is required for project_hypotheses');
    const sourceRoute = String(input.sourceRoute || 'unknown').trim().toLowerCase() || 'unknown';
    const nowIso = input.nowIso || new Date().toISOString();
    const expectedDays = Math.max(1, Math.min(365, Math.round(Number(input.expectedDays ?? 14))));
    const expiresAt = input.expiresAt || new Date((Date.parse(nowIso) || Date.now()) + expectedDays * 86_400_000).toISOString();
    const baseF = Math.max(0, Math.round(Number(input.baselineFollowers ?? 0)));
    const latestF = Math.max(0, Math.round(Number(input.latestFollowers ?? baseF)));
    const existed = this.db.prepare('SELECT id FROM project_hypotheses WHERE project_handle = ? AND source_route = ? LIMIT 1').get(handle, sourceRoute);
    const id = input.id?.trim() || `hyp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

    this.db.prepare(
      `INSERT INTO project_hypotheses (
        id, project_handle, source_route, hypothesis_text_zh, validation_criteria_zh,
        status, baseline_followers, latest_followers, expected_days, expires_at,
        reward_score, outcome_note_zh, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_handle, source_route) DO UPDATE SET
        hypothesis_text_zh = CASE WHEN excluded.hypothesis_text_zh != '' THEN excluded.hypothesis_text_zh ELSE project_hypotheses.hypothesis_text_zh END,
        validation_criteria_zh = CASE WHEN excluded.validation_criteria_zh != '' THEN excluded.validation_criteria_zh ELSE project_hypotheses.validation_criteria_zh END,
        baseline_followers = CASE WHEN project_hypotheses.baseline_followers > 0 THEN project_hypotheses.baseline_followers ELSE excluded.baseline_followers END,
        latest_followers = MAX(project_hypotheses.latest_followers, excluded.latest_followers),
        expected_days = excluded.expected_days, expires_at = excluded.expires_at,
        outcome_note_zh = CASE WHEN excluded.outcome_note_zh != '' THEN excluded.outcome_note_zh ELSE project_hypotheses.outcome_note_zh END,
        updated_at = excluded.updated_at`,
    ).run(
      id, handle, sourceRoute, String(input.hypothesisTextZh || '').trim(), String(input.validationCriteriaZh || '').trim(),
      input.status || 'proposed', baseF, latestF, expectedDays, expiresAt, Number(input.rewardScore ?? 0),
      String(input.outcomeNoteZh || '').trim(), nowIso, nowIso,
    );
    const row = this.db.prepare('SELECT * FROM project_hypotheses WHERE project_handle = ? AND source_route = ? LIMIT 1').get(handle, sourceRoute) as Record<string, unknown>;
    return { record: mapHypothesisRow(row), inserted: !existed };
  }

  listHypotheses(opts: { status?: string; limit?: number } = {}): ProjectHypothesisRecord[] {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const rows = opts.status
      ? (this.db.prepare('SELECT * FROM project_hypotheses WHERE status = ? ORDER BY updated_at DESC, created_at DESC LIMIT ?').all(opts.status, limit) as Record<string, unknown>[])
      : (this.db.prepare('SELECT * FROM project_hypotheses ORDER BY updated_at DESC, created_at DESC LIMIT ?').all(limit) as Record<string, unknown>[]);
    return rows.map(mapHypothesisRow);
  }

  transitionHypothesis(id: string, status: HypothesisStatus, patch: TransitionHypothesisPatch = {}): ProjectHypothesisRecord | null {
    const cur = this.db.prepare('SELECT * FROM project_hypotheses WHERE id = ? LIMIT 1').get(id) as Record<string, unknown> | undefined;
    if (!cur) return null;
    const nowIso = patch.nowIso || new Date().toISOString();
    const latestF = patch.latestFollowers !== undefined ? Math.max(0, Math.round(patch.latestFollowers)) : Number(cur.latest_followers || 0);
    const reward = patch.rewardScore !== undefined ? Number(patch.rewardScore) : Number(cur.reward_score || 0);
    const note = patch.outcomeNoteZh !== undefined ? String(patch.outcomeNoteZh).trim() : String(cur.outcome_note_zh || '');
    this.db.prepare('UPDATE project_hypotheses SET status = ?, latest_followers = ?, reward_score = ?, outcome_note_zh = ?, updated_at = ? WHERE id = ?').run(status, latestF, reward, note, nowIso, id);
    return mapHypothesisRow(this.db.prepare('SELECT * FROM project_hypotheses WHERE id = ? LIMIT 1').get(id) as Record<string, unknown>);
  }

  getHypothesisStats(): HypothesisStats {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS cnt FROM project_hypotheses GROUP BY status').all() as Array<{ status: string; cnt: number }>;
    const stats: HypothesisStats = { total: 0, proposed: 0, active: 0, validated: 0, rejected: 0, abandoned: 0 };
    for (const r of rows) {
      const c = Number(r.cnt || 0);
      stats.total += c;
      if (r.status in stats) (stats as unknown as Record<string, number>)[r.status] = c;
    }
    return stats;
  }

  saveRouteRewardSnapshot(row: SaveRouteRewardSnapshotInput): RouteRewardRow {
    const routeKey = normalizeDiscoveryRouteKey(row.route_key);
    const windowDays = Math.max(1, Math.round(Number(row.window_days || 7)));
    const snapshotDate = String(row.snapshot_date || '').trim() || new Date().toISOString().slice(0, 10);
    const createdAt = row.created_at || new Date().toISOString();
    const id = row.id?.trim() || `rrs_${windowDays}d_${snapshotDate}_${routeKey}`;
    const c = {
      candidates_discovered: Math.max(0, Math.round(Number(row.candidates_discovered ?? 0))),
      analyst_tasks_consumed: Math.max(0, Math.round(Number(row.analyst_tasks_consumed ?? 0))),
      promoted_sa_count: Math.max(0, Math.round(Number(row.promoted_sa_count ?? 0))),
      promoted_b_count: Math.max(0, Math.round(Number(row.promoted_b_count ?? 0))),
      rejected_noise_count: Math.max(0, Math.round(Number(row.rejected_noise_count ?? 0))),
      owner_good_count: Math.max(0, Math.round(Number(row.owner_good_count ?? 0))),
      owner_noise_count: Math.max(0, Math.round(Number(row.owner_noise_count ?? 0))),
      verified_wins_count: Math.max(0, Math.round(Number(row.verified_wins_count ?? 0))),
      follower_2x_hits: Math.max(0, Math.round(Number(row.follower_2x_hits ?? 0))),
    };
    const score = row.snr_roi_score !== undefined ? Number(Math.max(0, Math.min(100, Number(row.snr_roi_score))).toFixed(1)) : computeSnrRoiScore(c);
    this.db.prepare(
      `INSERT INTO route_reward_snapshots (
        id, window_days, snapshot_date, route_key, candidates_discovered, analyst_tasks_consumed,
        promoted_sa_count, promoted_b_count, rejected_noise_count, owner_good_count, owner_noise_count,
        verified_wins_count, follower_2x_hits, snr_roi_score, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(window_days, snapshot_date, route_key) DO UPDATE SET
        candidates_discovered = excluded.candidates_discovered, analyst_tasks_consumed = excluded.analyst_tasks_consumed,
        promoted_sa_count = excluded.promoted_sa_count, promoted_b_count = excluded.promoted_b_count,
        rejected_noise_count = excluded.rejected_noise_count, owner_good_count = excluded.owner_good_count,
        owner_noise_count = excluded.owner_noise_count, verified_wins_count = excluded.verified_wins_count,
        follower_2x_hits = excluded.follower_2x_hits, snr_roi_score = excluded.snr_roi_score`,
    ).run(id, windowDays, snapshotDate, routeKey, c.candidates_discovered, c.analyst_tasks_consumed, c.promoted_sa_count, c.promoted_b_count, c.rejected_noise_count, c.owner_good_count, c.owner_noise_count, c.verified_wins_count, c.follower_2x_hits, score, createdAt);
    return mapSnapshotRow(this.db.prepare('SELECT * FROM route_reward_snapshots WHERE window_days = ? AND snapshot_date = ? AND route_key = ? LIMIT 1').get(windowDays, snapshotDate, routeKey) as Record<string, unknown>);
  }

  computeLiveRouteRoi(windowDays: 7 | 30, nowMs = Date.now(), appDb: DatabaseSync | null = null): RouteRoiSummary[] {
    const sinceIso = new Date(nowMs - windowDays * 86_400_000).toISOString();
    const buckets = new Map<DiscoveryRouteKey, RouteRoiSummary>();
    const getB = (k: DiscoveryRouteKey): RouteRoiSummary => {
      let b = buckets.get(k);
      if (!b) {
        b = {
          route_key: k, label_zh: DISCOVERY_ROUTE_LABELS_ZH[k], window_days: windowDays,
          candidates_discovered: 0, analyst_tasks_consumed: 0, promoted_sa_count: 0, promoted_b_count: 0,
          rejected_noise_count: 0, owner_good_count: 0, owner_noise_count: 0, verified_wins_count: 0,
          follower_2x_hits: 0, snr_roi_score: 0,
        };
        buckets.set(k, b);
      }
      return b;
    };

    const smartHandles = new Set((this.db.prepare('SELECT LOWER(handle) AS h FROM smart_accounts').all() as Array<{ h: string }>).map((r) => r.h));
    const taskRows = this.db.prepare(`SELECT LOWER(target_handle) AS h, task_type, assigned_role FROM agent_tasks WHERE created_at >= ? ORDER BY created_at ASC`).all(sinceIso) as Array<{ h: string; task_type: string; assigned_role: string }>;
    const handleTask = new Map<string, string>();
    for (const t of taskRows) if (t.h && !handleTask.has(t.h)) handleTask.set(t.h, t.task_type);
    const resolveRoute = (disc: string, task = ''): DiscoveryRouteKey => {
      const r = normalizeDiscoveryRouteKey(disc, task);
      return r !== 'other' ? r : (cleanHandle(disc) && smartHandles.has(cleanHandle(disc)) ? 'smart_follow_delta' : 'other');
    };

    const projectRoute = new Map<string, DiscoveryRouteKey>();
    const hit2x = new Set<string>();
    const projRows = this.db.prepare(`SELECT LOWER(handle) AS h, first_discoverer, grade, pool_tier FROM projects WHERE first_seen_at >= ? OR created_at >= ?`).all(sinceIso, sinceIso) as Array<{ h: string; first_discoverer: string; grade: string; pool_tier: string }>;
    for (const p of projRows) {
      const route = resolveRoute(p.first_discoverer, handleTask.get(p.h) || '');
      projectRoute.set(p.h, route);
      const b = getB(route);
      b.candidates_discovered += 1;
      if (p.grade === 'S' || p.grade === 'A') b.promoted_sa_count += 1;
      else if (p.grade === 'B') b.promoted_b_count += 1;
      else if (p.grade === 'REJECT' || p.pool_tier === 'dropped' || p.pool_tier === 'archived') b.rejected_noise_count += 1;
    }
    for (const t of taskRows) {
      if (t.assigned_role === 'analyst') getB(projectRoute.get(t.h) || normalizeDiscoveryRouteKey('', t.task_type)).analyst_tasks_consumed += 1;
    }
    const hypRows = this.db.prepare(`SELECT LOWER(project_handle) AS h, source_route, status FROM project_hypotheses WHERE updated_at >= ?`).all(sinceIso) as Array<{ h: string; source_route: string; status: string }>;
    for (const hyp of hypRows) {
      const route = normalizeDiscoveryRouteKey(hyp.source_route) !== 'other' ? normalizeDiscoveryRouteKey(hyp.source_route) : (projectRoute.get(hyp.h) || 'other');
      if (!projectRoute.has(hyp.h)) projectRoute.set(hyp.h, route);
      if (!hit2x.has(hyp.h) && hyp.status === 'validated') { hit2x.add(hyp.h); getB(route).follower_2x_hits += 1; }
    }
    const fbRows = this.db.prepare(`SELECT LOWER(project_handle) AS h, feedback_kind, attribution_json FROM owner_feedback WHERE created_at >= ? AND status != 'rolled_back' AND feedback_kind IN ('good', 'noise')`).all(sinceIso) as Array<{ h: string; feedback_kind: string; attribution_json: string }>;
    for (const fb of fbRows) {
      let attrRoute = '';
      try { attrRoute = String((JSON.parse(fb.attribution_json || '{}') as Record<string, unknown>).source_route || ''); } catch { /* ignore */ }
      const b = getB(attrRoute ? normalizeDiscoveryRouteKey(attrRoute) : (projectRoute.get(fb.h) || 'other'));
      if (fb.feedback_kind === 'good') b.owner_good_count += 1;
      else if (fb.feedback_kind === 'noise') b.owner_noise_count += 1;
    }
    if (appDb) {
      try {
        const wins = appDb.prepare(`SELECT LOWER(project_handle) AS h, first_discoverer_handle FROM official_wins WHERE status = 'published' AND (published_at >= ? OR first_seen_at >= ?)`).all(sinceIso, sinceIso) as Array<{ h: string; first_discoverer_handle: string }>;
        for (const w of wins) getB(projectRoute.get(w.h) || resolveRoute(w.first_discoverer_handle, handleTask.get(w.h) || '')).verified_wins_count += 1;
      } catch { /* ignore minimal appDb without official_wins */ }
    }
    return Array.from(buckets.values())
      .map((b) => ({ ...b, snr_roi_score: computeSnrRoiScore(b) }))
      .sort((a, b) => b.snr_roi_score - a.snr_roi_score || b.candidates_discovered - a.candidates_discovered || a.route_key.localeCompare(b.route_key));
  }
}
