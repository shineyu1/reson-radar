/**
 * Case State Machine & Armed Fast-Lane Watchlist Storage (`appDb`).
 * - `launchpad_cases`: Living case lifecycle (`rumour` -> `investigating` -> `confirmed` -> `live_1_3`..`closed_3_3`).
 * - `launchpad_armed_targets`: Contracts / slugs armed for 1-second Fast-Lane tracking (quota 1/3 -> 3/3).
 * - Strict Researcher vs Public User audience isolation (`researcher_only` vs `public_lab`).
 * - Zero SQL DELETE.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getPlatformCoreContractAddresses, type LaunchpadPlatformId } from './manifests.js';

export type CaseStage = 'rumour' | 'investigating' | 'confirmed' | 'live_1_3' | 'live_2_3' | 'closed_3_3';
export type CaseAudience = 'researcher_only' | 'public_lab';

export interface CaseEvidenceItem {
  source: 'github' | 'website' | 'js_bundle' | 'llms_txt' | 'crt_sh' | 'twitter' | 'contract' | 'fast_lane';
  title: string;
  detail: string;
  url: string;
  captured_at: string;
}

export interface LaunchpadCaseRecord {
  id: string;
  case_key: string;
  platform: LaunchpadPlatformId;
  stage: CaseStage;
  audience: CaseAudience;
  confidence: number;
  headline_zh: string;
  summary_zh: string;
  confirmed_facts: string[];
  hypotheses: string[];
  action_url: string;
  evidence: CaseEvidenceItem[];
  armed_contracts: string[];
  created_at: string;
  updated_at: string;
}

export interface ArmedFastTarget {
  target_key: string;
  case_id: string;
  platform: LaunchpadPlatformId;
  target_type: 'contract' | 'miniapp_slug';
  address_or_slug: string;
  label_zh: string;
  action_url: string;
  hits_count: number;
  quota_max: number;
  status: 'armed' | 'done';
  created_at: string;
  updated_at: string;
}

const initDbs = new WeakSet<DatabaseSync>();

export function applyLaunchpadSqlitePragmas(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
}

export function ensureLaunchpadAgentV2Tables(appDb: DatabaseSync): void {
  if (initDbs.has(appDb)) return;
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS launchpad_snapshots (
      snap_key TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      source_type TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS launchpad_intel_reports (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      change_source TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'high',
      headline_zh TEXT NOT NULL,
      summary_zh TEXT NOT NULL,
      mechanism_bullets_json TEXT NOT NULL DEFAULT '[]',
      action_url TEXT NOT NULL DEFAULT '',
      ai_status TEXT NOT NULL DEFAULT 'ai_analyzed',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS launchpad_cases (
      id TEXT PRIMARY KEY,
      case_key TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'rumour',
      audience TEXT NOT NULL DEFAULT 'researcher_only',
      confidence INTEGER NOT NULL DEFAULT 40,
      headline_zh TEXT NOT NULL,
      summary_zh TEXT NOT NULL,
      confirmed_facts_json TEXT NOT NULL DEFAULT '[]',
      hypotheses_json TEXT NOT NULL DEFAULT '[]',
      action_url TEXT NOT NULL DEFAULT '',
      evidence_json TEXT NOT NULL DEFAULT '[]',
      armed_contracts_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lp_cases_updated ON launchpad_cases(updated_at DESC);
    CREATE TABLE IF NOT EXISTS launchpad_armed_targets (
      target_key TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT 'contract',
      address_or_slug TEXT NOT NULL,
      label_zh TEXT NOT NULL,
      action_url TEXT NOT NULL DEFAULT '',
      hits_count INTEGER NOT NULL DEFAULT 0,
      quota_max INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'armed',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lp_armed_status ON launchpad_armed_targets(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS launchpad_fast_hits (
      hit_key TEXT PRIMARY KEY,
      target_key TEXT NOT NULL,
      case_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      rank_no INTEGER NOT NULL,
      tx_hash TEXT NOT NULL DEFAULT '',
      token_or_detail TEXT NOT NULL DEFAULT '',
      action_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS launchpad_alert_deliveries (
      alert_key TEXT PRIMARY KEY,
      channel TEXT NOT NULL DEFAULT 'feishu',
      kind TEXT NOT NULL,
      platform TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
  initDbs.add(appDb);
}

export function shaShort(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}

export function checkAndUpdateSnapshot(
  appDb: DatabaseSync,
  opts: { snapKey: string; platform: LaunchpadPlatformId; sourceType: string; fingerprint: string; summary: Record<string, unknown>; nowIso: string }
): { isFirstBaseline: boolean; changed: boolean; prevSummary: Record<string, unknown> | null } {
  ensureLaunchpadAgentV2Tables(appDb);
  const prev = appDb
    .prepare(`SELECT fingerprint, summary_json FROM launchpad_snapshots WHERE snap_key = ? LIMIT 1`)
    .get(opts.snapKey) as { fingerprint?: string; summary_json?: string } | undefined;

  appDb.prepare(`
    INSERT INTO launchpad_snapshots (snap_key, platform, source_type, fingerprint, summary_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(snap_key) DO UPDATE SET fingerprint = excluded.fingerprint, summary_json = excluded.summary_json, updated_at = excluded.updated_at
  `).run(opts.snapKey, opts.platform, opts.sourceType, opts.fingerprint, JSON.stringify(opts.summary), opts.nowIso);

  if (!prev) return { isFirstBaseline: true, changed: false, prevSummary: null };
  let prevSummary: Record<string, unknown> | null = null;
  try { prevSummary = JSON.parse(String(prev.summary_json || '{}')) as Record<string, unknown>; } catch { prevSummary = null; }
  return { isFirstBaseline: false, changed: prev.fingerprint !== opts.fingerprint, prevSummary };
}

export function upsertLaunchpadCase(
  appDb: DatabaseSync,
  input: {
    caseKey: string;
    platform: LaunchpadPlatformId;
    stage: CaseStage;
    audience: CaseAudience;
    confidence: number;
    headlineZh: string;
    summaryZh: string;
    confirmedFacts: string[];
    hypotheses: string[];
    actionUrl: string;
    evidenceItem: CaseEvidenceItem;
    armedContracts?: string[];
    nowIso: string;
  }
): { caseRecord: LaunchpadCaseRecord; isNew: boolean } {
  ensureLaunchpadAgentV2Tables(appDb);
  const existing = appDb
    .prepare(`SELECT * FROM launchpad_cases WHERE case_key = ? LIMIT 1`)
    .get(input.caseKey) as Record<string, unknown> | undefined;

  const parseArr = <T>(raw: unknown): T[] => {
    try {
      const p = JSON.parse(String(raw || '[]'));
      return Array.isArray(p) ? (p as T[]) : [];
    } catch { return []; }
  };

  const prevEv = existing ? parseArr<CaseEvidenceItem>(existing.evidence_json) : [];
  const evDedupKey = `${input.evidenceItem.source}:${input.evidenceItem.title}`;
  const hasEv = prevEv.some((e) => `${e.source}:${e.title}` === evDedupKey);
  const nextEv = hasEv ? prevEv : [input.evidenceItem, ...prevEv].slice(0, 16);

  const prevArmed = existing ? parseArr<string>(existing.armed_contracts_json) : [];
  const nextArmed = [...new Set([...prevArmed, ...(input.armedContracts || []).map((a) => a.toLowerCase())])];
  const id = existing ? String(existing.id) : `case_${input.platform}_${crypto.randomBytes(5).toString('hex')}`;
  const createdAt = existing ? String(existing.created_at) : input.nowIso;

  appDb.prepare(`
    INSERT INTO launchpad_cases
    (id, case_key, platform, stage, audience, confidence, headline_zh, summary_zh, confirmed_facts_json, hypotheses_json, action_url, evidence_json, armed_contracts_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(case_key) DO UPDATE SET
      stage = excluded.stage,
      audience = CASE WHEN launchpad_cases.audience = 'public_lab' THEN 'public_lab' ELSE excluded.audience END,
      confidence = MAX(launchpad_cases.confidence, excluded.confidence),
      headline_zh = excluded.headline_zh,
      summary_zh = excluded.summary_zh,
      confirmed_facts_json = excluded.confirmed_facts_json,
      hypotheses_json = excluded.hypotheses_json,
      action_url = excluded.action_url,
      evidence_json = excluded.evidence_json,
      armed_contracts_json = excluded.armed_contracts_json,
      updated_at = excluded.updated_at
  `).run(
    id, input.caseKey, input.platform, input.stage, input.audience, input.confidence,
    input.headlineZh, input.summaryZh, JSON.stringify(input.confirmedFacts),
    JSON.stringify(input.hypotheses), input.actionUrl, JSON.stringify(nextEv),
    JSON.stringify(nextArmed), createdAt, input.nowIso
  );

  return {
    isNew: !existing,
    caseRecord: {
      id,
      case_key: input.caseKey,
      platform: input.platform,
      stage: input.stage,
      audience: existing && String(existing.audience) === 'public_lab' ? 'public_lab' : input.audience,
      confidence: Math.max(existing ? Number(existing.confidence || 0) : 0, input.confidence),
      headline_zh: input.headlineZh,
      summary_zh: input.summaryZh,
      confirmed_facts: input.confirmedFacts,
      hypotheses: input.hypotheses,
      action_url: input.actionUrl,
      evidence: nextEv,
      armed_contracts: nextArmed,
      created_at: createdAt,
      updated_at: input.nowIso,
    },
  };
}

function toArmedTarget(r: Record<string, unknown>): ArmedFastTarget {
  return {
    target_key: String(r.target_key), case_id: String(r.case_id),
    platform: String(r.platform) as LaunchpadPlatformId,
    target_type: String(r.target_type) === 'miniapp_slug' ? 'miniapp_slug' : 'contract',
    address_or_slug: String(r.address_or_slug), label_zh: String(r.label_zh),
    action_url: String(r.action_url), hits_count: Number(r.hits_count || 0),
    quota_max: Number(r.quota_max || 3), status: String(r.status) === 'done' ? 'done' : 'armed',
    created_at: String(r.created_at), updated_at: String(r.updated_at),
  };
}

export function armTargetForFastLane(
  appDb: DatabaseSync,
  opts: { caseId: string; platform: LaunchpadPlatformId; targetType: 'contract' | 'miniapp_slug'; addressOrSlug: string; labelZh: string; actionUrl: string; quotaMax?: number; nowIso: string }
): ArmedFastTarget | null {
  ensureLaunchpadAgentV2Tables(appDb);
  const norm = opts.addressOrSlug.trim().toLowerCase();
  if (opts.targetType === 'contract' && getPlatformCoreContractAddresses().has(norm)) {
    return null;
  }
  const targetKey = `${opts.platform}:${opts.targetType}:${norm}`;
  const quotaMax = Math.max(1, opts.quotaMax ?? 3);
  appDb.prepare(`
    INSERT INTO launchpad_armed_targets
    (target_key, case_id, platform, target_type, address_or_slug, label_zh, action_url, hits_count, quota_max, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'armed', ?, ?)
    ON CONFLICT(target_key) DO UPDATE SET
      label_zh = excluded.label_zh,
      action_url = excluded.action_url,
      updated_at = excluded.updated_at
  `).run(targetKey, opts.caseId, opts.platform, opts.targetType, norm, opts.labelZh, opts.actionUrl, quotaMax, opts.nowIso, opts.nowIso);

  const row = appDb.prepare(`SELECT * FROM launchpad_armed_targets WHERE target_key = ?`).get(targetKey) as Record<string, unknown>;
  return toArmedTarget(row);
}

export function disarmTargetForFastLane(
  appDb: DatabaseSync,
  platform: LaunchpadPlatformId,
  addressOrSlug: string,
  nowIso: string
): boolean {
  ensureLaunchpadAgentV2Tables(appDb);
  const targetKey = `${platform}:contract:${addressOrSlug.trim().toLowerCase()}`;
  const res = appDb
    .prepare(`UPDATE launchpad_armed_targets SET status = 'done', updated_at = ? WHERE target_key = ? AND status = 'armed'`)
    .run(nowIso, targetKey);
  return Number(res.changes || 0) > 0;
}

export function listArmedContracts(appDb: DatabaseSync): ArmedFastTarget[] {
  ensureLaunchpadAgentV2Tables(appDb);
  const coreContracts = getPlatformCoreContractAddresses();
  const rows = appDb
    .prepare(`SELECT * FROM launchpad_armed_targets WHERE status = 'armed' AND target_type = 'contract' ORDER BY updated_at DESC LIMIT 40`)
    .all() as Array<Record<string, unknown>>;
  return rows
    .filter((r) => !coreContracts.has(String(r.address_or_slug || '').toLowerCase()))
    .map(toArmedTarget);
}

export function recordFastLaneHit(
  appDb: DatabaseSync,
  opts: { targetKey: string; caseId: string; platform: LaunchpadPlatformId; hitKey: string; txHash: string; detail: string; actionUrl: string; nowIso: string }
): { recorded: boolean; rankNo: number; done: boolean } {
  ensureLaunchpadAgentV2Tables(appDb);
  const dup = appDb.prepare(`SELECT 1 AS ok FROM launchpad_fast_hits WHERE hit_key = ? LIMIT 1`).get(opts.hitKey) as { ok?: number } | undefined;
  if (dup?.ok) return { recorded: false, rankNo: 0, done: false };

  const target = appDb.prepare(`SELECT hits_count, quota_max, status FROM launchpad_armed_targets WHERE target_key = ? LIMIT 1`).get(opts.targetKey) as
    | { hits_count?: number; quota_max?: number; status?: string }
    | undefined;
  if (!target || target.status === 'done') return { recorded: false, rankNo: 0, done: true };

  const nextRank = Number(target.hits_count || 0) + 1;
  const quotaMax = Math.max(1, Number(target.quota_max || 3));
  const done = nextRank >= quotaMax;

  appDb.prepare(`
    INSERT INTO launchpad_fast_hits (hit_key, target_key, case_id, platform, rank_no, tx_hash, token_or_detail, action_url, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(opts.hitKey, opts.targetKey, opts.caseId, opts.platform, nextRank, opts.txHash, opts.detail, opts.actionUrl, opts.nowIso);

  appDb.prepare(`
    UPDATE launchpad_armed_targets SET hits_count = ?, status = ?, updated_at = ? WHERE target_key = ?
  `).run(nextRank, done ? 'done' : 'armed', opts.nowIso, opts.targetKey);

  return { recorded: true, rankNo: nextRank, done };
}

export function rearmRecentPlatformTargets(
  db: DatabaseSync,
  platform: LaunchpadPlatformId,
  withinMs = 72 * 3600 * 1000,
  nowMs = Date.now()
): string[] {
  ensureLaunchpadAgentV2Tables(db);
  const cutoffMs = nowMs - Math.max(0, withinMs);
  const nowIso = new Date(nowMs).toISOString();
  const coreContracts = getPlatformCoreContractAddresses();
  const rows = db.prepare(
    `SELECT target_key, address_or_slug, created_at, updated_at FROM launchpad_armed_targets
     WHERE platform = ? AND target_type = 'contract' AND (hits_count > 0 OR status != 'armed')`
  ).all(platform) as Array<{ target_key: string; address_or_slug: string; created_at: string; updated_at: string }>;
  const recent = rows.filter(
    (r) => !coreContracts.has(r.address_or_slug.toLowerCase()) && Math.max(Date.parse(r.created_at) || 0, Date.parse(r.updated_at) || 0) >= cutoffMs
  );
  if (recent.length === 0) return [];
  const upd = db.prepare(`UPDATE launchpad_armed_targets SET hits_count = 0, status = 'armed', updated_at = ? WHERE target_key = ?`);
  for (const r of recent) upd.run(nowIso, r.target_key);
  return recent.map((r) => r.address_or_slug);
}

export function hasAlertDelivered(appDb: DatabaseSync, alertKey: string, channel?: string): boolean {
  ensureLaunchpadAgentV2Tables(appDb);
  const sql = channel
    ? `SELECT 1 AS ok FROM launchpad_alert_deliveries WHERE alert_key = ? AND channel = ? AND status = 'sent' LIMIT 1`
    : `SELECT 1 AS ok FROM launchpad_alert_deliveries WHERE alert_key = ? AND status = 'sent' LIMIT 1`;
  const row = (channel ? appDb.prepare(sql).get(alertKey, channel) : appDb.prepare(sql).get(alertKey)) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export function recordAlertDelivery(
  appDb: DatabaseSync,
  opts: {
    alertKey: string; channel?: string; kind: string; platform: string;
    title: string; status: 'sent' | 'failed' | 'suppressed'; detail?: string; nowIso: string;
  }
): void {
  ensureLaunchpadAgentV2Tables(appDb);
  appDb.prepare(`
    INSERT INTO launchpad_alert_deliveries (alert_key, channel, kind, platform, title, status, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(alert_key) DO UPDATE SET
      channel = excluded.channel, status = excluded.status, detail = excluded.detail, created_at = excluded.created_at
  `).run(opts.alertKey, opts.channel ?? 'telegram', opts.kind, opts.platform, opts.title, opts.status, opts.detail ?? '', opts.nowIso);
}
