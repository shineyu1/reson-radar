/**
 * Oracle Leaderboard & Admin-Verified Official Wins Service.
 * - Enforces transparent denominator (total_featured, confirmed_positive, incubating, avoided_risks).
 * - <200ms response via per-DB in-memory TTL cache (60s) invalidated immediately on admin mutations.
 * - Deterministic zero-cost multiplier guard (never produces Infinity or NaN).
 * - Never leaks private smart-account lists (only anonymized discoverer stats & verified wins).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import { cleanInspectorSignalSummary } from './copy-hygiene.js';
import {
  buildOrganicSurgeCaptureProofs,
  loadOracleSmartCountsByHandles,
  queryOrganicSurgeCandidates,
} from './oracle-auto-archiver.js';
import { evaluateProjectPaywall } from './paywall.js';
import { normalizeCanonicalChain } from './project-detail-helpers.js';

function computePositiveMedian(values: number[]): number | null {
  const valid = values.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  const raw = valid.length % 2 === 1 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2;
  return Math.round(raw);
}

export const ORACLE_CACHE_TTL_MS = 60_000;
const cacheByDb = new WeakMap<DatabaseSync, Map<string, { expiresAt: number; data: unknown }>>();

function getCache(db: DatabaseSync) {
  let m = cacheByDb.get(db);
  if (!m) { m = new Map(); cacheByDb.set(db, m); }
  return m;
}

export function invalidateOracleCache(appDb: DatabaseSync): void {
  cacheByDb.get(appDb)?.clear();
}

export const VALID_WIN_COST_TYPES = new Set(['zero_cost', 'platform_fee_only', 'capital_paid', 'qualitative']);

export function computeOfficialWinMetrics(input: Record<string, unknown>) {
  const costType = String(input.cost_type || 'capital_paid').trim().toLowerCase();
  if (!VALID_WIN_COST_TYPES.has(costType)) {
    throw new HttpError(400, 'INVALID_COST_TYPE', `Unsupported cost_type: ${costType}`);
  }

  const num = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  if (costType === 'zero_cost') {
    const peak = num(input.peak_value_usd ?? input.net_profit_usd);
    const net = num(input.net_profit_usd ?? peak);
    return {
      cost_type: 'zero_cost',
      cost_usd: 0,
      peak_value_usd: peak !== null ? Number(peak.toFixed(2)) : null,
      net_profit_usd: net !== null ? Number(net.toFixed(2)) : null,
      multiplier: null, // Strictly null to prevent div-by-zero
      multiplier_label: String(input.multiplier_label || (net !== null ? `免费参与 +$${Math.round(net)}` : '免费参与')),
      cost_summary_zh: String(input.cost_summary_zh || '无需本金参与'),
      cost_summary_en: String(input.cost_summary_en || 'Zero capital cost'),
    };
  }

  if (costType === 'qualitative') {
    return {
      cost_type: 'qualitative',
      cost_usd: null,
      peak_value_usd: null,
      net_profit_usd: null,
      multiplier: null,
      multiplier_label: String(input.multiplier_label || '空投已落袋'),
      cost_summary_zh: String(input.cost_summary_zh || '已验证正收益（未披露金额）'),
      cost_summary_en: String(input.cost_summary_en || 'Verified positive payout (undisclosed amount)'),
    };
  }

  const costUsd = num(input.cost_usd);
  const peakUsd = num(input.peak_value_usd);
  const netUsd = num(input.net_profit_usd) ?? (costUsd !== null && peakUsd !== null ? Math.max(0, peakUsd - costUsd) : null);
  const multiplier = costUsd !== null && costUsd > 0 && peakUsd !== null ? Number((peakUsd / costUsd).toFixed(1)) : null;

  return {
    cost_type: costType,
    cost_usd: costUsd !== null ? Number(costUsd.toFixed(2)) : null,
    peak_value_usd: peakUsd !== null ? Number(peakUsd.toFixed(2)) : null,
    net_profit_usd: netUsd !== null ? Number(netUsd.toFixed(2)) : null,
    multiplier,
    multiplier_label: String(
      input.multiplier_label ||
        (multiplier !== null
          ? `${multiplier.toFixed(1)}x${costType === 'platform_fee_only' ? ' (含平台费)' : ''}`
          : netUsd !== null
            ? `+$${Math.round(netUsd)}`
            : '已核实正收益')
    ),
    cost_summary_zh: String(input.cost_summary_zh || (costType === 'platform_fee_only' ? '含隐性平台服务费' : '需本金参与')),
    cost_summary_en: String(input.cost_summary_en || (costType === 'platform_fee_only' ? 'Includes platform service fee' : 'Capital participation')),
  };
}

export function getOracleSummary(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { lang: 'zh' | 'en'; nowMs?: number }
) {
  const nowMs = opts.nowMs ?? Date.now();
  const cacheKey = `oracle:${opts.lang}`;
  const cache = getCache(appDb);
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > nowMs) {
    return hit.data as Record<string, unknown>;
  }

  const isEn = opts.lang === 'en';
  const totalFeaturedRow = intelDb.prepare(`
    SELECT COUNT(*) AS cnt FROM projects
    WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')
  `).get() as { cnt?: number } | undefined;
  const avoidedRisksRow = intelDb.prepare(`
    SELECT COUNT(*) AS cnt FROM projects WHERE UPPER(grade) = 'REJECT'
  `).get() as { cnt?: number } | undefined;
  const denomRow = {
    total_featured: Number(totalFeaturedRow?.cnt || 0),
    avoided_risks: Number(avoidedRisksRow?.cnt || 0),
  };

  const wins = appDb.prepare(`
    SELECT * FROM official_wins
    WHERE status = 'published'
    ORDER BY published_at DESC
    LIMIT 60
  `).all() as Array<Record<string, unknown>>;

  const formattedWins = wins.map((w) => ({
    win_id: w.win_id, project_handle: w.project_handle, first_seen_at: w.first_seen_at,
    first_seen_followers: w.first_seen_followers, cost_type: w.cost_type, cost_usd: w.cost_usd,
    peak_value_usd: w.peak_value_usd, net_profit_usd: w.net_profit_usd, multiplier: w.multiplier,
    multiplier_label: w.multiplier_label, cost_summary: isEn ? (w.cost_summary_en || w.cost_summary_zh) : w.cost_summary_zh,
    proof_tweet_url: w.proof_tweet_url, case_summary: isEn ? (w.case_summary_en || w.case_summary_zh) : w.case_summary_zh,
    published_at: w.published_at,
  }));

  // Anonymized top discoverer leaderboard (never leaks private smart-account handle!)
  const discovererRows = intelDb.prepare(`
    SELECT handle, wilson_lower_95, early_hits, sample_count, avg_lead_hours
    FROM compounding_source_scores
    WHERE status = 'active' AND sample_count > 0
    ORDER BY CASE WHEN sample_count >= 5 THEN 0 ELSE 1 END, wilson_lower_95 DESC, early_hits DESC
    LIMIT 20
  `).all() as Array<Record<string, unknown>>;

  // Indexed exact-match join on PK (entity_handle, target_handle) -> projects(handle) (<1ms per scout)
  const discovererHitsStmt = intelDb.prepare(`
    SELECT p.handle, p.display_name, p.first_seen_at, p.created_at, p.grade, p.pool_tier,
           p.first_seen_followers, p.current_followers, e.target_followers_at_seen
    FROM endorsement_edges e JOIN projects p ON p.handle = e.target_handle
    WHERE e.entity_handle = ? AND p.pool_tier IN ('featured', 'tracked')
    ORDER BY p.signal_score DESC LIMIT 20
  `);

  const globalUsedSampleHandles = new Set<string>();
  const discoverers = discovererRows.map((r, idx) => {
    const scoutHandle = String(r.handle || '');
    const hitRows = scoutHandle
      ? (discovererHitsStmt.all(scoutHandle) as Array<{
          handle: string; display_name: string; first_seen_at: string; created_at: string; grade: string;
          pool_tier: string; first_seen_followers: number | null; current_followers: number | null; target_followers_at_seen: number | null;
        }>)
      : [];

    const followerSamples: number[] = [];
    const unlockedCandidates: Array<{ handle: string; display_name: string }> = [];
    for (const h of hitRows) {
      const f = Number(h.first_seen_followers ?? h.current_followers ?? h.target_followers_at_seen ?? 0);
      if (Number.isFinite(f) && f > 0) followerSamples.push(f);
      const paywall = evaluateProjectPaywall(
        { first_seen_at: h.first_seen_at, created_at: h.created_at, grade: h.grade, pool_tier: h.pool_tier, first_seen_followers: h.first_seen_followers, followers: h.current_followers },
        { isPro: false, nowMs },
      );
      if (!paywall.locked) unlockedCandidates.push({ handle: h.handle, display_name: h.display_name || h.handle });
    }

    const sampleHits: Array<{ handle: string; display_name: string }> = [];
    for (const c of unlockedCandidates) {
      if (sampleHits.length >= 3) break;
      const key = c.handle.toLowerCase();
      if (!globalUsedSampleHandles.has(key)) {
        globalUsedSampleHandles.add(key);
        sampleHits.push(c);
      }
    }
    if (sampleHits.length === 0 && unlockedCandidates.length > 0) {
      sampleHits.push(unlockedCandidates[0]!);
    }

    return {
      rank: idx + 1,
      alias_label: isEn ? `Alpha Scout #${idx + 1}` : `早期发现源 #${idx + 1}`,
      wilson_score_95: Number(Number(r.wilson_lower_95 || 0).toFixed(3)),
      early_hits: Number(r.early_hits || 0),
      sample_count: Number(r.sample_count || 0),
      avg_lead_hours: Number(Number(r.avg_lead_hours || 0).toFixed(1)),
      median_followers: computePositiveMedian(followerSamples),
      sample_hits: sampleHits,
    };
  });

  const riskRows = intelDb.prepare(`
    SELECT handle, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier,
           risk_note_zh, security_alert_json, one_liner_zh, first_seen_at, created_at,
           first_seen_followers, current_followers
    FROM projects
    WHERE UPPER(grade) = 'REJECT'
    ORDER BY CASE WHEN COALESCE(risk_note_zh, '') != '' THEN 0 ELSE 1 END, updated_at DESC, first_seen_at DESC
    LIMIT 24
  `).all() as Array<Record<string, unknown>>;
  const avoided_risk_cases = riskRows
    .filter((r) => !evaluateProjectPaywall(
      { first_seen_at: String(r.first_seen_at || ''), created_at: String(r.created_at || ''), grade: String(r.grade || ''), pool_tier: String(r.pool_tier || ''), first_seen_followers: Number(r.first_seen_followers ?? 0), followers: Number(r.current_followers ?? 0) },
      { isPro: false, nowMs },
    ).locked)
    .slice(0, 8)
    .map((r) => {
      let alertReason = '';
      try {
        const a = JSON.parse(String(r.security_alert_json || '{}')) as Record<string, unknown>;
        alertReason = String(a.summary_zh || a.reason_zh || a.headline_zh || '');
      } catch { alertReason = ''; }
      const chainInfo = normalizeCanonicalChain(String(r.chain_slug || ''), String(r.chain_label || ''));
      return {
        handle: String(r.handle || ''),
        display_name: String(r.display_name || r.handle || ''),
        avatar_url: String(r.avatar_url || ''),
        chain_slug: String(chainInfo?.slug || r.chain_slug || ''),
        chain: chainInfo?.name || String(r.chain_label || r.chain_slug || '多链'),
        risk_reason_zh: cleanInspectorSignalSummary(alertReason || String(r.risk_note_zh || '') || String(r.one_liner_zh || '')) || '已触发早期风控拦截',
        first_seen_at: String(r.first_seen_at || ''),
      };
    });

  const cutoff72hMs = nowMs - 72 * 3600_000;
  const earlyRows = (() => {
    try {
      return intelDb.prepare(`
        SELECT handle, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier, signal_score,
               sub_narrative, cashtag, funding_label_zh,
               first_seen_at, created_at, first_seen_followers, current_followers, one_liner_zh
        FROM projects
        WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
        ORDER BY signal_score DESC, CASE UPPER(grade) WHEN 'S' THEN 0 ELSE 1 END
        LIMIT 80
      `).all() as Array<Record<string, unknown>>;
    } catch {
      return intelDb.prepare(`
        SELECT handle, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier, signal_score,
               first_seen_at, created_at, first_seen_followers, current_followers, one_liner_zh
        FROM projects
        WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
        ORDER BY signal_score DESC, CASE UPPER(grade) WHEN 'S' THEN 0 ELSE 1 END
        LIMIT 80
      `).all() as Array<Record<string, unknown>>;
    }
  })();
  const surgeCandidates = queryOrganicSurgeCandidates(intelDb);
  const smartCntByTarget = loadOracleSmartCountsByHandles(intelDb, [...earlyRows, ...surgeCandidates]);
  const baseProofs = earlyRows
    .map((r): Record<string, unknown> => ({ ...r, smart_cnt: smartCntByTarget.get(String(r.handle || '').toLowerCase()) || 0 }))
    .sort((a, b) => Number(b.smart_cnt || 0) - Number(a.smart_cnt || 0) || Number(b.signal_score || 0) - Number(a.signal_score || 0))
    .filter((r) => {
      const seenMs = Date.parse(String(r.first_seen_at || ''));
      if (!Number.isFinite(seenMs) || seenMs > cutoff72hMs) return false;
      if (Number(r.smart_cnt || 0) <= 0) return false;
      return !evaluateProjectPaywall(
        { first_seen_at: String(r.first_seen_at || ''), created_at: String(r.created_at || ''), grade: String(r.grade || ''), pool_tier: String(r.pool_tier || ''), first_seen_followers: Number(r.first_seen_followers ?? 0), followers: Number(r.current_followers ?? 0) },
        { isPro: false, nowMs },
      ).locked;
    })
    .slice(0, 12)
    .map((r) => {
      const firstF = Number(r.first_seen_followers || 0);
      const curF = Number(r.current_followers || 0);
      const smartCnt = Number(r.smart_cnt || 0);
      const chainInfo = normalizeCanonicalChain(String(r.chain_slug || ''), String(r.chain_label || ''));
      return {
        handle: String(r.handle || ''), display_name: String(r.display_name || r.handle || ''),
        avatar_url: String(r.avatar_url || ''), chain_slug: String(chainInfo?.slug || r.chain_slug || ''),
        chain: chainInfo?.name || String(r.chain_label || r.chain_slug || '多链'),
        grade: String(r.grade || 'A').toUpperCase(),
        sub_narrative: String(r.sub_narrative || '').trim(),
        cashtag: String(r.cashtag || '').trim(),
        funding_label_zh: String(r.funding_label_zh || '').trim(),
        first_seen_at: String(r.first_seen_at || ''),
        first_seen_followers: firstF, current_followers: curF, smart_scout_count: smartCnt,
        growth_multiple: firstF > 0 && curF >= firstF * 2 ? Number((curF / firstF).toFixed(1)) : smartCnt,
        one_liner_zh: cleanInspectorSignalSummary(String(r.one_liner_zh || '')),
      };
    });
  const seenProofHandles = new Set(baseProofs.map((p) => p.handle.toLowerCase()));
  const surgeProofs = buildOrganicSurgeCaptureProofs(intelDb, smartCntByTarget, seenProofHandles, nowMs, 12, surgeCandidates);
  const early_capture_proofs = [...surgeProofs, ...baseProofs].slice(0, 18);

  const totalFeatured = Math.max(Number(denomRow?.total_featured || 0), formattedWins.length);
  const payload = {
    denominator: {
      total_featured: totalFeatured,
      confirmed_positive: formattedWins.length,
      incubating: Math.max(0, totalFeatured - formattedWins.length),
      avoided_risks: Number(denomRow?.avoided_risks || 0),
      denominator_note_zh: '累计收录的早期重点项目',
      denominator_note_en: 'Cumulative curated early-stage projects across all chains',
    },
    official_wins: formattedWins,
    avoided_risk_cases,
    early_capture_proofs,
    discoverers,
    cached_at: new Date(nowMs).toISOString(),
  };

  cache.set(cacheKey, { expiresAt: nowMs + ORACLE_CACHE_TTL_MS, data: payload });
  return payload;
}

export function publishOfficialWin(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  payload: Record<string, unknown>,
  opts: { actor?: string; nowIso?: string } = {}
) {
  const nowIso = opts.nowIso || new Date().toISOString();
  const handle = String(payload.project_handle || payload.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) throw new HttpError(400, 'PROJECT_HANDLE_REQUIRED', 'project_handle is required');

  const proj = intelDb.prepare(`SELECT first_seen_at, first_seen_followers, first_discoverer FROM projects WHERE handle = ?`).get(handle) as
    | { first_seen_at?: string; first_seen_followers?: number; first_discoverer?: string }
    | undefined;
  const metrics = computeOfficialWinMetrics(payload);
  const winId = String(payload.win_id || '').trim() || `win_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

  appDb.prepare(`
    INSERT INTO official_wins (
      win_id, project_handle, first_discoverer_handle, first_seen_at, first_seen_followers,
      cost_type, cost_usd, peak_value_usd, net_profit_usd, multiplier, multiplier_label,
      cost_summary_zh, cost_summary_en, cost_breakdown_json,
      proof_tweet_id, proof_tweet_url, proof_media_json,
      case_summary_zh, case_summary_en, status, published_by, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?)
  `).run(
    winId,
    handle,
    String(payload.first_discoverer_handle || proj?.first_discoverer || ''),
    String(payload.first_seen_at || proj?.first_seen_at || nowIso),
    payload.first_seen_followers !== undefined ? Number(payload.first_seen_followers) : (proj?.first_seen_followers ?? null),
    metrics.cost_type,
    metrics.cost_usd,
    metrics.peak_value_usd,
    metrics.net_profit_usd,
    metrics.multiplier,
    metrics.multiplier_label,
    metrics.cost_summary_zh,
    metrics.cost_summary_en,
    JSON.stringify(payload.cost_breakdown || {}),
    String(payload.proof_tweet_id || ''),
    String(payload.proof_tweet_url || ''),
    JSON.stringify(Array.isArray(payload.proof_media) ? payload.proof_media : []),
    String(payload.case_summary_zh || ''),
    String(payload.case_summary_en || payload.case_summary_zh || ''),
    opts.actor || 'owner',
    nowIso,
    nowIso
  );

  if (payload.lead_id) {
    appDb.prepare(`UPDATE win_candidate_leads SET review_status = 'approved', review_note = ?, updated_at = ? WHERE id = ?`)
      .run(`Published ${winId}`, nowIso, Number(payload.lead_id));
  }

  invalidateOracleCache(appDb);
  return appDb.prepare(`SELECT * FROM official_wins WHERE win_id = ?`).get(winId);
}

export function revokeOfficialWin(appDb: DatabaseSync, winId: string, nowIso = new Date().toISOString()) {
  const existing = appDb.prepare(`SELECT win_id FROM official_wins WHERE win_id = ?`).get(winId);
  if (!existing) throw new HttpError(404, 'WIN_NOT_FOUND', `Win not found: ${winId}`);
  appDb.prepare(`UPDATE official_wins SET status = 'hidden', updated_at = ? WHERE win_id = ?`).run(nowIso, winId);
  invalidateOracleCache(appDb);
  return appDb.prepare(`SELECT * FROM official_wins WHERE win_id = ?`).get(winId);
}
