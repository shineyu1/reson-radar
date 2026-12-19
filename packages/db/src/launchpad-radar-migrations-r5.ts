/**
 * Idempotent R5 Migration (`system_kv: v21_launchpad_events_cleanup_r5`) for Launchpad Radar (`intel.db`).
 * 1) Deletes pure numeric / serial ID probe noise events (e.g. Four.meme `181`, `182`) and dismisses linked signals.
 * 2) Deletes routine weekly community campaign noise (e.g. `meme monday`, `each week`) and dismisses linked signals.
 * 3) Rewrites residual dead-template / dirty `my v4` rows faithfully from `raw_text` and syncs linked `signal_pool`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { getLaunchpadById } from '@reson/core';

export const LME_EVENTS_CLEANUP_R5_KV_KEY = 'v21_launchpad_events_cleanup_r5';

const PURE_NUMERIC_OR_SERIAL_RE =
  /^(?:#?\d+(?:[._-]\d+)*|(?:id|item|row|idx|index|seq|num|tpl|template)[_-]?\d+|(?:0x)?[a-f0-9]{6,})$/i;
const ROUTINE_NOISE_RE =
  /\b(meme\s+monday|weekly\s+(?:contest|challenge|meme|showcase|spotlight|winners?)|each\s+week|every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)|community\s+call|town\s*hall|office\s+hours)\b|每周活动|社区例会/i;
const DEAD_TEMPLATE_RE = /已正式上线新模式|主打核心协议大版本升级/;
const DIRTY_MODE_NAME_RE = /^(?:my|his|her|our|their|each|every)\s+v\d/i;
const MIGRATION_RE =
  /\b(sunset(?:ting)?|clocks?\s+out|deprecat(?:ed|ing|ion)?|retir(?:e|ing|ed)|wind(?:ing)?\s+down|migrat(?:e|ion|ing)|move\s+(?:new\s+)?launches?\s+to)\b|停用|停工|下线|弃用|强制迁移|迁移至/i;

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

export interface LaunchpadR5CleanupResult {
  alreadyRan: boolean;
  deletedNumericEvents: number;
  deletedRoutineNoiseEvents: number;
  rewrittenDeadTemplateEvents: number;
  dismissedSignals: number;
  updatedSignals: number;
}

function extractDateTag(text: string): { slash: string; zh: string } | null {
  const m = text.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\b/i,
  );
  if (!m) return null;
  const mon = MONTH_MAP[m[1]!.toLowerCase()];
  const day = Number(m[2]);
  if (!mon || !Number.isFinite(day) || day < 1 || day > 31) return null;
  return { slash: `${mon}/${day}`, zh: `${mon} 月 ${day} 日` };
}

function rewriteFromRawText(
  launchpadId: string,
  prevModeName: string,
  rawText: string,
): { modeName: string; summaryZh: string; isMigration: boolean } {
  const lpName = getLaunchpadById(launchpadId)?.name || launchpadId;
  const compact = rawText.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();

  if (MIGRATION_RE.test(compact)) {
    const uniqueVers = [...new Set([...compact.matchAll(/\bv([1-9](?:\.\d)?)\b/gi)].map((m) => `V${m[1]}`))];
    const dateTag = extractDateTag(compact);
    const hasFactory = /\bfactory\b|工厂/i.test(compact);
    const hasExistingSafe = /\b(existing|current|already)\b.*\b(token|trade|trading|unaffected|fine|safe)\b/i.test(compact);

    let modeName = '规则/版本迁移公告';
    let summaryZh = `${lpName} 发布规则/版本迁移公告：${compact.slice(0, 88)}。`;

    if (uniqueVers.length >= 2) {
      const fromV = uniqueVers[0]!;
      const toV = uniqueVers[uniqueVers.length - 1]!;
      modeName = hasFactory && dateTag
        ? `${fromV} 工厂 ${dateTag.slash} 停工，迁移至 ${toV}`
        : hasFactory
          ? `${fromV} 工厂停用，迁移至 ${toV}`
          : dateTag
            ? `${fromV} ${dateTag.slash} 停用，迁移至 ${toV}`
            : `${fromV} 停用并迁移至 ${toV}`;
      const when = dateTag ? `${dateTag.zh}起` : '即将';
      const target = hasFactory ? `${fromV.toLowerCase()} 发币工厂` : `${fromV.toLowerCase()} 版本`;
      const extra = hasExistingSafe ? '，现有代币交易不受影响' : '';
      summaryZh = `${lpName} 公告${when}停用 ${target}，新发币需迁至 ${toV.toLowerCase()}${extra}。`;
    } else if (uniqueVers.length === 1) {
      modeName = `${uniqueVers[0]}${hasFactory ? ' 工厂' : ''}停用/迁移公告`;
    }
    return { modeName, summaryZh, isMigration: true };
  }

  const cleanedName = prevModeName.replace(/^(?:my|his|her|our|their|each|every)\s+/i, '').trim() || `${lpName} 机制动态`;
  const excerpt = compact.length > 88 ? `${compact.slice(0, 88)}…` : compact;
  return {
    modeName: cleanedName,
    summaryZh: `${lpName} 动态「${cleanedName}」：${excerpt}（待 AI 深度解析）`,
    isMigration: false,
  };
}

export function runLaunchpadEventsCleanupR5(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): LaunchpadR5CleanupResult {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const marker = intelDb
    .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
    .get(LME_EVENTS_CLEANUP_R5_KV_KEY) as { value?: string } | undefined;
  if (marker?.value) {
    return {
      alreadyRan: true,
      deletedNumericEvents: 0,
      deletedRoutineNoiseEvents: 0,
      rewrittenDeadTemplateEvents: 0,
      dismissedSignals: 0,
      updatedSignals: 0,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const rows = intelDb
    .prepare(`
      SELECT id, launchpad_id, event_stage, mode_name, summary_zh, raw_text, signal_pool_id
      FROM launchpad_mode_events
    `)
    .all() as Array<{
      id: string;
      launchpad_id: string;
      event_stage: string;
      mode_name: string;
      summary_zh: string;
      raw_text: string;
      signal_pool_id: string;
    }>;

  const delEventStmt = intelDb.prepare(`DELETE FROM launchpad_mode_events WHERE id = ?`);
  const updateEventStmt = intelDb.prepare(
    `UPDATE launchpad_mode_events SET mode_name = ?, summary_zh = ? WHERE id = ?`,
  );

  let deletedNumericEvents = 0;
  let deletedRoutineNoiseEvents = 0;
  let rewrittenDeadTemplateEvents = 0;
  const signalIdsToDismiss: string[] = [];
  const signalUpdates: Array<{ id: string; titleZh: string; summaryZh: string }> = [];

  for (const row of rows) {
    const modeName = String(row.mode_name || '').trim();
    const rawText = String(row.raw_text || '').trim();
    const summaryZh = String(row.summary_zh || '').trim();
    const sigId = String(row.signal_pool_id || '').trim();

    if (PURE_NUMERIC_OR_SERIAL_RE.test(modeName)) {
      delEventStmt.run(row.id);
      deletedNumericEvents += 1;
      if (sigId) signalIdsToDismiss.push(sigId);
      continue;
    }

    const combined = `${modeName} ${rawText} ${summaryZh}`;
    if (ROUTINE_NOISE_RE.test(combined)) {
      delEventStmt.run(row.id);
      deletedRoutineNoiseEvents += 1;
      if (sigId) signalIdsToDismiss.push(sigId);
      continue;
    }

    if (DEAD_TEMPLATE_RE.test(summaryZh) || DIRTY_MODE_NAME_RE.test(modeName)) {
      if (!rawText) {
        delEventStmt.run(row.id);
        deletedRoutineNoiseEvents += 1;
        if (sigId) signalIdsToDismiss.push(sigId);
        continue;
      }
      const next = rewriteFromRawText(row.launchpad_id, modeName, rawText);
      updateEventStmt.run(next.modeName, next.summaryZh, row.id);
      rewrittenDeadTemplateEvents += 1;
      if (sigId) {
        const lpName = getLaunchpadById(row.launchpad_id)?.name || row.launchpad_id;
        const prefix = next.isMigration
          ? '发射台动态·规则迁移'
          : row.event_stage === 'teaser'
            ? '发射台新模式·预告'
            : '发射台新模式·上线';
        signalUpdates.push({
          id: sigId,
          titleZh: `[${prefix}] ${lpName}：${next.modeName}`,
          summaryZh: next.summaryZh,
        });
      }
    }
  }

  let dismissedSignals = 0;
  if (signalIdsToDismiss.length > 0) {
    try {
      const dismissStmt = intelDb.prepare(`
        UPDATE signal_pool
        SET pool_status = 'dismissed',
            push_reason = 'v21_launchpad_events_cleanup_r5',
            updated_at = ?
        WHERE id = ? AND pool_status != 'dismissed'
      `);
      for (const id of signalIdsToDismiss) {
        dismissedSignals += Number(dismissStmt.run(nowIso, id).changes || 0);
      }
    } catch { /* signal_pool absent in minimal standalone DBs */ }
  }

  let updatedSignals = 0;
  if (signalUpdates.length > 0) {
    try {
      const syncStmt = intelDb.prepare(
        `UPDATE signal_pool SET title_zh = ?, summary_zh = ?, updated_at = ? WHERE id = ?`,
      );
      for (const item of signalUpdates) {
        updatedSignals += Number(syncStmt.run(item.titleZh, item.summaryZh, nowIso, item.id).changes || 0);
      }
    } catch { /* signal_pool absent in minimal standalone DBs */ }
  }

  intelDb
    .prepare(`
      INSERT INTO system_kv (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    .run(
      LME_EVENTS_CLEANUP_R5_KV_KEY,
      JSON.stringify({
        deletedNumericEvents,
        deletedRoutineNoiseEvents,
        rewrittenDeadTemplateEvents,
        dismissedSignals,
        updatedSignals,
      }),
      nowIso,
    );

  return {
    alreadyRan: false,
    deletedNumericEvents,
    deletedRoutineNoiseEvents,
    rewrittenDeadTemplateEvents,
    dismissedSignals,
    updatedSignals,
  };
}
