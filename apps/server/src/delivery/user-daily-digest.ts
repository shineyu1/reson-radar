/**
 * Wave 13 M6 + Wave 20 — Per-User Daily 5-Minute Feishu Action Checklist & Digest Dispatcher (`<360` lines).
 * Compiles top-5 prioritized actions across tracked projects (critical -> urgent_24h -> new_stage -> preview),
 * computes quiet/silent project counts + time/cost estimates, builds indigo Feishu Interactive Cards,
 * and preserves zero-spam silence & daily dedup in `dispatchDueUserDailyDigests`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { UserPlayProfileRepository, UserProjectStateRepository, type UserPlayStyle } from '@reson/db';
import { parseRawTimestampMs, resolveMilestoneStatus, type CalendarMilestoneLike } from '../domain/calendar-utils.js';
import { cleanCalendarStageCopy } from '../domain/calendar-enricher.js';
import { cleanInspectorSignalSummary, isPlaceholderNoiseText } from '../domain/copy-hygiene.js';
import { formatPlayingNowTop3DigestLines, loadUntrackedPlayingNowTop3, type PlayingNowTop3Item } from '../domain/project-playing-now.js';
import type { DeliveryChannelRow } from './channels-repo.js';
import { buildFeishuInteractiveCard, type FeishuCardPayload } from './feishu-webhook.js';
import { enqueueDeliveryEvent } from './outbox.js';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const SAME_DATE_RESCHEDULE_RE = /(\d{4}-\d{2}-\d{2})\s*(?:→|->|—|-)+\s*\1/;

export function truncateClean(raw: string, maxLen: number): string {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxLen) return s;
  const slice = s.slice(0, maxLen);
  let cut = -1;
  for (let i = slice.length - 1; i >= Math.floor(maxLen * 0.55); i -= 1) {
    if ('。！？；，、.;!?\n '.includes(slice[i]!)) { cut = i; break; }
  }
  const base = (cut > 0 ? slice.slice(0, cut) : slice.replace(/[A-Za-z0-9_-]+$/, ''))
    .replace(/[，,、：:；;\-—(\[（【\s]+$/g, '')
    .trim();
  const out = base || slice.trim();
  return out.length < s.length ? `${out}…` : out;
}

export type DailyActionUrgency = 'critical' | 'urgent_24h' | 'new_stage' | 'preview';

export interface DailyActionPlanItem {
  handle: string;
  display_name: string;
  grade: string;
  chain_label: string;
  urgency: DailyActionUrgency;
  action_zh: string;
  action_en: string;
  cost_hint_zh: string;
  cost_hint_en: string;
  est_minutes: number;
}

export interface DailyActionPlan {
  date: string;
  play_style: UserPlayStyle;
  total_tracked: number;
  silent_count: number;
  estimated_minutes: number;
  estimated_cost_label_zh: string;
  estimated_cost_label_en: string;
  must_do_items: DailyActionPlanItem[];
  playing_now_top3: PlayingNowTop3Item[];
}

export interface UserDailyDigestSummary {
  checked: number;
  dispatched: number;
  skipped_empty: number;
  skipped_window: number;
}

function getLocalDateAndMinutes(nowMs: number, tz: string): { dateStr: string; minutesOfDay: number } {
  const safeTz = tz || 'Asia/Shanghai';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(nowMs));
    const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
    return { dateStr: `${get('year')}-${get('month')}-${get('day')}`, minutesOfDay: (Number(get('hour')) % 24) * 60 + Number(get('minute')) };
  } catch {
    const d = new Date(nowMs + 8 * HOUR_MS);
    return { dateStr: d.toISOString().slice(0, 10), minutesOfDay: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
}

function parseHhMmToMinutes(hhmm: string): number | null {
  const m = String(hhmm || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]), mm = Number(m[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 ? hh * 60 + mm : null;
}

function inferQuickCostHint(costBreakdownJson: string): { tier: string; zh: string; en: string } {
  try {
    const obj = JSON.parse(String(costBreakdownJson || '{}')) as Record<string, unknown>;
    const tier = String(obj.tier || obj.cost_tier || '').trim().toLowerCase();
    if (tier === 'free' || tier === 'zero' || tier === 'zero_cost') return { tier: 'free', zh: '零撸/免费', en: 'Free' };
    if (tier === 'gas_only' || tier === 'gas') return { tier: 'gas_only', zh: '仅 Gas', en: 'Gas only' };
    if (tier === 'fixed_price' || tier === 'flexible_capital' || tier === 'high_capital' || tier === 'capital') {
      return { tier: 'capital', zh: '需资金参与', en: 'Capital required' };
    }
  } catch { /* ignore */ }
  return { tier: 'unknown', zh: '轻交互/待确认', en: 'Light action' };
}

function gradeRank(grade: string): number {
  const g = String(grade || '').toUpperCase();
  return g === 'S' ? 0 : g === 'A' ? 1 : g === 'B' ? 2 : 3;
}

const URGENCY_RANK: Readonly<Record<DailyActionUrgency, number>> = Object.freeze({
  critical: 0, urgent_24h: 1, new_stage: 2, preview: 3,
});

export function compileUserDailyActionPlan(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  userId: string,
  opts: { nowMs?: number; lang?: 'zh' | 'en'; timezone?: string } = {},
): DailyActionPlan {
  const nowMs = opts.nowMs ?? Date.now();
  const date = getLocalDateAndMinutes(nowMs, opts.timezone || 'Asia/Shanghai').dateStr;
  let playStyle: UserPlayStyle = 'all';
  try {
    playStyle = new UserPlayProfileRepository(appDb).getPlayProfile(userId).style;
  } catch { playStyle = 'all'; }

  const tracked = Array.from(
    new Set(
      new UserProjectStateRepository(appDb)
        .listByUser(userId)
        .filter((s) => (s.workState === 'tracking' || s.workState === 'participated' || s.workState === 'claimable') && !s.mutedAt)
        .map((s) => s.projectHandle.toLowerCase()),
    ),
  );
  // V3 Section 5 Hard Gate: never include untracked projects in outbound push digests
  const playing_now_top3: PlayingNowTop3Item[] = [];
  if (tracked.length === 0) {
    return {
      date, play_style: playStyle, total_tracked: 0, silent_count: 0, estimated_minutes: 0,
      estimated_cost_label_zh: '暂未追踪项目', estimated_cost_label_en: 'No tracked projects',
      must_do_items: [], playing_now_top3,
    };
  }

  const placeholders = tracked.map(() => '?').join(',');
  type ProjMeta = {
    h: string; handle: string; display_name: string; grade: string; chain_label: string;
    chain_slug: string; security_alert_json: string; cost_breakdown_json: string;
  };
  const projMap = new Map<string, ProjMeta>();
  for (const r of intelDb.prepare(
    `SELECT LOWER(handle) AS h, handle, COALESCE(display_name, handle) AS display_name,
            COALESCE(grade, 'B') AS grade, COALESCE(chain_label, chain_slug, '') AS chain_label,
            COALESCE(chain_slug, '') AS chain_slug, COALESCE(security_alert_json, '{}') AS security_alert_json,
            COALESCE(cost_breakdown_json, '{}') AS cost_breakdown_json
     FROM projects WHERE LOWER(handle) IN (${placeholders})`,
  ).all(...tracked) as ProjMeta[]) {
    projMap.set(r.h, r);
  }

  const candidates: Array<DailyActionPlanItem & { _costTier: string }> = [];
  const seenKey = new Set<string>();
  const pushCandidate = (
    h: string, urgency: DailyActionUrgency, actionZh: string, actionEn: string, estMinutes: number,
  ) => {
    const k = `${h}:${urgency}`;
    if (seenKey.has(k)) return;
    seenKey.add(k);
    const p = projMap.get(h);
    const cost = inferQuickCostHint(p?.cost_breakdown_json || '');
    candidates.push({
      handle: p?.handle || h,
      display_name: p?.display_name || h,
      grade: String(p?.grade || 'B').toUpperCase(),
      chain_label: p?.chain_label || p?.chain_slug || '多链',
      urgency,
      action_zh: truncateClean(actionZh, 90),
      action_en: truncateClean(actionEn, 110),
      cost_hint_zh: cost.zh,
      cost_hint_en: cost.en,
      est_minutes: estMinutes,
      _costTier: cost.tier,
    });
  };

  // 1. Active security alerts (critical, 2m)
  for (const h of tracked) {
    const p = projMap.get(h);
    if (!p?.security_alert_json) continue;
    try {
      const a = JSON.parse(p.security_alert_json) as Record<string, unknown>;
      if (a.active === true) {
        const msgZh = cleanInspectorSignalSummary(String(a.summary_zh || a.reason_zh || a.headline_zh || '')) || '触发安全预警，请立即核验官推与合约授权';
        const msgEn = cleanInspectorSignalSummary(String(a.summary_en || a.reason_en || '')) || 'Security alert active — verify official channels & approvals';
        pushCandidate(h, 'critical', `安全预警：${msgZh}`, `Security Alert: ${msgEn}`, 2);
      }
    } catch { /* ignore */ }
  }

  // 2 & 4. Milestones: 24h DDL (urgent_24h, 5m) & 24h-48h tomorrow preview (preview, 2m)
  try {
    const msRows = intelDb.prepare(
      `SELECT LOWER(project_handle) AS h, stage_name_zh, stage_name_en, starts_at, ends_at, status
       FROM project_milestones
       WHERE LOWER(project_handle) IN (${placeholders}) AND status != 'ended'
       ORDER BY COALESCE(starts_at, ends_at) ASC`,
    ).all(...tracked) as unknown as Array<CalendarMilestoneLike & { h: string; stage_name_zh?: string; stage_name_en?: string }>;
    for (const m of msRows) {
      if (resolveMilestoneStatus(m, nowMs) === 'ended') continue;
      const targetMs = parseRawTimestampMs(m.starts_at || m.ends_at, nowMs);
      if (targetMs === null || targetMs <= nowMs) continue;
      const stageZh = cleanCalendarStageCopy(String(m.stage_name_zh || m.stage_name_en || ''), nowMs) || '关键窗口节点';
      const stageEn = cleanCalendarStageCopy(String(m.stage_name_en || m.stage_name_zh || ''), nowMs) || 'Key milestone window';
      if (targetMs <= nowMs + DAY_MS) {
        pushCandidate(m.h, 'urgent_24h', `24h 临门截止：${stageZh}`, `Due <24h: ${stageEn}`, 5);
      } else if (targetMs <= nowMs + 2 * DAY_MS) {
        pushCandidate(m.h, 'preview', `明日窗口预告：${stageZh}`, `Tomorrow: ${stageEn}`, 2);
      }
    }
  } catch { /* ignore */ }

  // 3. Last 24h transitions or signals (new_stage, 3m)
  const since24hIso = new Date(nowMs - DAY_MS).toISOString();
  const INTERNAL_AUDIT_TRANSITIONS = new Set(['pool_promotion', 'pool_demotion', 'zombie_sunk']);
  const INTERNAL_AUDIT_REASON_RE = /晋升精选|移出精选|自动归档|转入潜伏/;
  try {
    const trRows = intelDb.prepare(
      `SELECT LOWER(project_handle) AS h, COALESCE(transition_type, '') AS transition_type, reason_zh, reason_en
       FROM project_state_transitions
       WHERE LOWER(project_handle) IN (${placeholders}) AND created_at >= ?
       ORDER BY created_at DESC LIMIT 12`,
    ).all(...tracked, since24hIso) as Array<{ h: string; transition_type?: string; reason_zh?: string; reason_en?: string }>;
    for (const t of trRows) {
      if (INTERNAL_AUDIT_TRANSITIONS.has(String(t.transition_type || '').trim().toLowerCase())) continue;
      if (INTERNAL_AUDIT_REASON_RE.test(String(t.reason_zh || ''))) continue;
      if (SAME_DATE_RESCHEDULE_RE.test(String(t.reason_zh || '')) || SAME_DATE_RESCHEDULE_RE.test(String(t.reason_en || ''))) {
        continue;
      }
      const rz = cleanInspectorSignalSummary(t.reason_zh);
      const re = cleanInspectorSignalSummary(t.reason_en) || rz;
      if (rz) pushCandidate(t.h, 'new_stage', `新阶段变动：${rz}`, `Stage update: ${re}`, 3);
    }
  } catch { /* ignore */ }

  try {
    const sigRows = intelDb.prepare(
      `SELECT LOWER(project_handle) AS h, title_zh, title_en, summary_zh, summary_en
       FROM signal_pool
       WHERE LOWER(project_handle) IN (${placeholders})
         AND certainty != 'noise' AND pool_status != 'dismissed' AND event_occurred_at >= ?
       ORDER BY event_occurred_at DESC LIMIT 12`,
    ).all(...tracked, since24hIso) as Array<{ h: string; title_zh?: string; title_en?: string; summary_zh?: string; summary_en?: string }>;
    for (const s of sigRows) {
      if (isPlaceholderNoiseText(s.title_zh) && isPlaceholderNoiseText(s.summary_zh)) continue;
      const tz = cleanInspectorSignalSummary(s.title_zh) || cleanInspectorSignalSummary(s.summary_zh);
      const te = cleanInspectorSignalSummary(s.title_en) || cleanInspectorSignalSummary(s.summary_en) || tz;
      if (tz) pushCandidate(s.h, 'new_stage', `最新动态：${tz}`, `New update: ${te}`, 3);
    }
  } catch { /* ignore */ }

  candidates.sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] || gradeRank(a.grade) - gradeRank(b.grade));
  const seenProjectHandles = new Set<string>();
  const dedupedByProject = candidates.filter((c) => {
    const key = c.handle.toLowerCase();
    if (seenProjectHandles.has(key)) return false;
    seenProjectHandles.add(key);
    return true;
  });
  const picked = dedupedByProject.slice(0, 5);
  const must_do_items: DailyActionPlanItem[] = picked.map(({ _costTier: _omit, ...rest }) => rest);
  const distinctHandles = new Set(must_do_items.map((i) => i.handle.toLowerCase())).size;
  const silent_count = Math.max(0, tracked.length - distinctHandles);
  const estimated_minutes = must_do_items.reduce((sum, i) => sum + i.est_minutes, 0);

  const hasCap = picked.some((i) => i._costTier === 'capital');
  const hasGas = picked.some((i) => i._costTier === 'gas_only');
  const allFree = picked.length > 0 && picked.every((i) => i._costTier === 'free');
  const estimated_cost_label_zh = picked.length === 0
    ? '今日无需操作（全部追踪项目静默）'
    : hasCap ? '含需资金项目（请先核验风险）' : allFree ? '零本金为主' : hasGas ? '仅少量 Gas 为主' : '轻交互为主';
  const estimated_cost_label_en = picked.length === 0
    ? 'No action needed today (all quiet)'
    : hasCap ? 'Includes capital items (verify risk)' : allFree ? 'Mostly zero-cost' : hasGas ? 'Mostly gas-only' : 'Light interactions';

  return {
    date, play_style: playStyle, total_tracked: tracked.length, silent_count,
    estimated_minutes, estimated_cost_label_zh, estimated_cost_label_en, must_do_items, playing_now_top3,
  };
}

export function buildDailyActionChecklistFeishuCard(
  plan: DailyActionPlan,
  opts: { publicAppUrl?: string; lang?: 'zh' | 'en' } = {},
): FeishuCardPayload {
  const isEn = opts.lang === 'en';
  const baseUrl = String(opts.publicAppUrl || process.env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');
  const urgencyBadge = (u: DailyActionUrgency) =>
    u === 'critical' ? '🚨' : u === 'urgent_24h' ? '⏰' : u === 'new_stage' ? '⚡' : '📅';
  const lines = plan.must_do_items.length > 0
    ? plan.must_do_items.map((it, idx) =>
        `${idx + 1}. ${urgencyBadge(it.urgency)} **${it.display_name}** (@${it.handle} · ${it.grade}) — ${isEn ? it.action_en : it.action_zh}（~${it.est_minutes}m · ${isEn ? it.cost_hint_en : it.cost_hint_zh}）`,
      )
    : [isEn
        ? `All ${plan.total_tracked} tracked project(s) are quiet today — zero urgent actions required.`
        : `你追踪的 ${plan.total_tracked} 个项目今日全部风平浪静，无需额外操作。`];
  const hotLines = formatPlayingNowTop3DigestLines(plan.playing_now_top3 ?? [], isEn);
  if (hotLines.length > 0) lines.push('', ...hotLines);

  return buildFeishuInteractiveCard({
    title: isEn
      ? `📋 Reson 5-Min Action Checklist (${plan.date})`
      : `📋 Reson 今日 5 分钟必做清单 (${plan.date})`,
    headerTemplate: 'indigo',
    summary: lines.join('\n'),
    fields: [
      { label: isEn ? 'Must-Do Today' : '今日必做', value: isEn ? `${plan.must_do_items.length} item(s)` : `${plan.must_do_items.length} 项` },
      { label: isEn ? 'Est. Time' : '预计耗时', value: isEn ? `${plan.estimated_minutes} min` : `${plan.estimated_minutes} 分钟` },
      { label: isEn ? 'Quiet Projects' : '静默省心', value: isEn ? `${plan.silent_count} quiet` : `${plan.silent_count} 个项目无事` },
    ],
    actionUrl: `${baseUrl}/?tab=tracking`,
    actionText: isEn ? 'Open Tracking Board' : '前往追踪面板',
    footerNote: isEn ? 'Reson Feishu Primary · Daily 5-Min Action Checklist' : 'Reson 飞书主通道 · 每日 5 分钟必做清单',
  });
}

export function dispatchDueUserDailyDigests(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { nowMs?: number } = {},
): UserDailyDigestSummary {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const summary: UserDailyDigestSummary = { checked: 0, dispatched: 0, skipped_empty: 0, skipped_window: 0 };

  let channels: DeliveryChannelRow[] = [];
  try {
    channels = appDb
      .prepare(`SELECT * FROM user_delivery_channels WHERE enabled = 1 AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official') AND COALESCE(daily_digest_time, '') != ''`)
      .all() as unknown as DeliveryChannelRow[];
  } catch {
    return summary;
  }

  const markSentStmt = appDb.prepare(
    `UPDATE user_delivery_channels SET last_digest_sent_date = ?, updated_at = ? WHERE id = ?`,
  );

  for (const ch of channels) {
    summary.checked += 1;
    const targetMin = parseHhMmToMinutes(String(ch.daily_digest_time || ''));
    if (targetMin === null) { summary.skipped_window += 1; continue; }

    const { dateStr, minutesOfDay } = getLocalDateAndMinutes(nowMs, ch.timezone || 'Asia/Shanghai');
    if (String(ch.last_digest_sent_date || '') === dateStr) { summary.skipped_window += 1; continue; }
    if (minutesOfDay < targetMin || minutesOfDay >= targetMin + 15) { summary.skipped_window += 1; continue; }

    const plan = compileUserDailyActionPlan(appDb, intelDb, ch.user_id, { nowMs, lang: ch.lang, timezone: ch.timezone || 'Asia/Shanghai' });
    // V3 Constitution Section 5 Hard Gate: Daily digest MUST ONLY summarize user's manually tracked projects (NEVER untracked S/A featured projects)
    if (plan.must_do_items.length === 0) {
      summary.skipped_empty += 1;
      continue;
    }
    const linesZh = plan.must_do_items.map((it, idx) => `${idx + 1}. ${it.display_name}: ${it.action_zh}（~${it.est_minutes}m）`);
    if (plan.silent_count > 0) linesZh.push(`😌 其余 ${plan.silent_count} 个追踪项目今日静默无事`);
    const res = enqueueDeliveryEvent(appDb, {
      dedupKey: `user_daily_digest:${ch.id}:${dateStr}`, eventType: 'user_daily_digest',
      projectHandle: `__digest_${ch.user_id}`,
      titleZh: `📋 Reson 追踪日报 (${dateStr})`, titleEn: '',
      summaryZh: linesZh.join('\n'), summaryEn: '',
      targetUserIds: [ch.user_id], priority: 40, nowMs,
    });
    if (res.enqueued > 0) {
      markSentStmt.run(dateStr, nowIso, ch.id);
      summary.dispatched += 1;
    }
  }

  return summary;
}
