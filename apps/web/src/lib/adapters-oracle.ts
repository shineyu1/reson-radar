import { sanitizeUserCopy } from './copy-guard';
import { adaptProjectSummary } from './api-adapters';
import type {
  OracleAvoidedRiskCase,
  OracleEarlyCaptureProof,
  OracleResponse,
  OracleWinItem,
} from '../types/api';

type AnyRec = Record<string, unknown>;
const asStr = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const asNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const asArr = <T = AnyRec>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export function adaptOracleResponse(raw: AnyRec): OracleResponse {
  const d = raw.denominator && typeof raw.denominator === 'object' ? (raw.denominator as AnyRec) : {};
  const wins: OracleWinItem[] = asArr<AnyRec>(raw.official_wins || raw.wins).map((w, i) => ({
    id: asStr(w.win_id || w.id, `win-${i}`),
    handle: asStr(w.project_handle || w.handle),
    display_name: sanitizeUserCopy(asStr(w.display_name || w.project_name || w.project_handle || w.handle)),
    chain: asStr(w.chain || w.ecosystem) || null,
    first_seen_at: asStr(w.first_seen_at || w.discovered_at || w.published_at || w.verified_at),
    first_seen_followers: asNum(w.first_seen_followers),
    real_cost_zh: sanitizeUserCopy(asStr(w.cost_summary_zh || w.cost_summary || w.real_cost_zh || w.real_cost, '仅 Gas')),
    real_cost_en: sanitizeUserCopy(asStr(w.cost_summary_en || w.cost_summary || w.real_cost_en)) || null,
    peak_multiple: asStr(w.multiplier_label || w.peak_multiple || (w.multiplier ? `${w.multiplier}x` : '—')),
    verified_at: asStr(w.published_at || w.verified_at || w.created_at),
    notes_zh: sanitizeUserCopy(asStr(w.case_summary_zh || w.case_summary || w.notes_zh)) || null,
    notes_en: sanitizeUserCopy(asStr(w.case_summary_en || w.case_summary || w.notes_en)) || null,
    evidence_url: asStr(w.proof_tweet_url || w.evidence_url) || null,
  }));

  const avoided_risk_cases: OracleAvoidedRiskCase[] = asArr<AnyRec>(raw.avoided_risk_cases).map((c) => ({
    handle: asStr(c.handle || c.project_handle),
    display_name: sanitizeUserCopy(asStr(c.display_name || c.handle)),
    avatar_url: asStr(c.avatar_url) || null,
    chain_slug: asStr(c.chain_slug) || null,
    chain: asStr(c.chain || c.ecosystem) || null,
    risk_reason_zh: sanitizeUserCopy(asStr(c.risk_reason_zh || c.risk_reason || '命中高危风控规则已拦截')),
    risk_reason_en: sanitizeUserCopy(asStr(c.risk_reason_en)) || null,
    first_seen_at: asStr(c.first_seen_at || c.created_at) || null,
  }));

  const early_capture_proofs: OracleEarlyCaptureProof[] = asArr<AnyRec>(raw.early_capture_proofs).map((c) => {
    const firstFol = asNum(c.first_seen_followers) ?? 0;
    const curFol = asNum(c.current_followers) ?? 0;
    const smartCnt = asNum(c.smart_scout_count) ?? asNum(c.growth_multiple) ?? 0;
    return {
      handle: asStr(c.handle || c.project_handle),
      display_name: sanitizeUserCopy(asStr(c.display_name || c.handle)),
      avatar_url: asStr(c.avatar_url) || null,
      chain_slug: asStr(c.chain_slug) || null,
      chain: asStr(c.chain || c.ecosystem) || null,
      grade: asStr(c.grade, 'A').toUpperCase(),
      sub_narrative: sanitizeUserCopy(asStr(c.sub_narrative)) || null,
      cashtag: asStr(c.cashtag) || null,
      funding_label_zh: sanitizeUserCopy(asStr(c.funding_label_zh)) || null,
      first_seen_at: asStr(c.first_seen_at || c.created_at),
      first_seen_followers: firstFol,
      current_followers: curFol,
      smart_scout_count: smartCnt,
      growth_multiple: smartCnt,
      one_liner_zh: sanitizeUserCopy(asStr(c.one_liner_zh || c.one_liner)),
      one_liner_en: sanitizeUserCopy(asStr(c.one_liner_en)) || null,
    };
  });

  return {
    denominator: {
      total_featured: asNum(d.total_featured) ?? 0,
      verified_wins: asNum(d.verified_wins ?? d.confirmed_positive) ?? wins.length,
      incubating: asNum(d.incubating) ?? 0,
      risks_avoided: asNum(d.risks_avoided ?? d.avoided_risks) ?? avoided_risk_cases.length,
      window_label_zh: asStr(d.window_label_zh) || undefined,
      window_label_en: asStr(d.window_label_en) || undefined,
      denominator_note_zh: sanitizeUserCopy(asStr(d.denominator_note_zh)) || undefined,
      denominator_note_en: sanitizeUserCopy(asStr(d.denominator_note_en)) || undefined,
    },
    wins,
    avoided_risk_cases,
    early_capture_proofs,
    stealth_cases: asArr<AnyRec>(raw.stealth_cases).map((p, i) => adaptProjectSummary(p, i)),
    leaderboard: asArr<AnyRec>(raw.discoverers || raw.leaderboard).map((r, i) => {
      const wilson = asNum(r.wilson_score_95);
      const samples = asNum(r.sample_count) ?? 0;
      const hits = asNum(r.early_hits) ?? 0;
      const hitRate = asNum(r.hit_rate_pct ?? r.precision_pct) ?? (samples > 0 ? (hits / samples) * 100 : (wilson ?? 0) * 100);
      return {
        rank: asNum(r.rank) ?? i + 1,
        label_zh: sanitizeUserCopy(asStr(r.label_zh || r.alias_label || r.label || r.circle_name, `早期信号源 #${i + 1}`)),
        label_en: sanitizeUserCopy(asStr(r.label_en || r.alias_label)) || null,
        lead_score: asNum(r.lead_score ?? r.score) ?? Math.round((wilson ?? 0) * 100),
        hit_rate_pct: Number(hitRate.toFixed(1)),
        early_hits: hits,
        sample_count: samples,
        median_followers: asNum(r.median_followers) ?? 0,
        sample_hits: asArr<AnyRec>(r.sample_hits).map((h) => ({
          handle: asStr(h.handle),
          display_name: sanitizeUserCopy(asStr(h.display_name || h.handle)),
          multiple: asStr(h.multiple) || undefined,
        })),
      };
    }),
  };
}
