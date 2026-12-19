/**
 * Automated 3-Topic Telegram Group Broadcaster (configured via RESON_TG_GROUP_CHAT_ID).
 * - Topic FLAP (`RESON_TG_TOPIC_FLAP`): live BSC Flap.sh new launches & graduations.
 * - Topic NEWCHAIN (`RESON_TG_TOPIC_NEWCHAIN`): mainnet readiness stage upgrades.
 * - Topic SIGNALS (`RESON_TG_TOPIC_SIGNALS`): newly captured S/A curated projects & smart-money resonance.
 * - Strictly deduped in `appDb.tg_group_broadcast_log` (zero SQL DELETE, never floods historical items on first boot).
 */

import type { DatabaseSync } from 'node:sqlite';
import { listAllChainReadinessDetails } from '../domain/mainnet-readiness-service.js';
import { syncAndGetFlapMiniApps, type FlapMiniAppItem, type FlapTopLaunch } from '../routes/flap-monitor.js';
import { sendTelegramMessage } from './telegram-bot.js';

const initializedDbs = new WeakSet<DatabaseSync>();

/** Kill switch: default ON to preserve existing behavior; set TG_GROUP_BROADCAST_ENABLED=0 to stop public group broadcasts. */
export function isTgGroupBroadcastEnabled(env: Record<string, string | undefined>): boolean {
  const raw = String(env.TG_GROUP_BROADCAST_ENABLED ?? '').trim().toLowerCase();
  if (!raw) return true;
  return !['0', 'false', 'off', 'no'].includes(raw);
}

function ensureLogTable(appDb: DatabaseSync): void {
  if (initializedDbs.has(appDb)) return;
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS tg_group_broadcast_log (
      dedupe_key TEXT PRIMARY KEY,
      topic_key TEXT NOT NULL,
      sent_at TEXT NOT NULL
    );
  `);
  initializedDbs.add(appDb);
}

function escHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function hasAnyForTopic(appDb: DatabaseSync, topicKey: string): boolean {
  const row = appDb
    .prepare(`SELECT 1 AS ok FROM tg_group_broadcast_log WHERE topic_key = ? LIMIT 1`)
    .get(topicKey) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

function isSent(appDb: DatabaseSync, dedupeKey: string): boolean {
  const row = appDb
    .prepare(`SELECT 1 AS ok FROM tg_group_broadcast_log WHERE dedupe_key = ? LIMIT 1`)
    .get(dedupeKey) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

function markSent(appDb: DatabaseSync, dedupeKey: string, topicKey: string, nowIso: string): void {
  appDb
    .prepare(`INSERT OR IGNORE INTO tg_group_broadcast_log (dedupe_key, topic_key, sent_at) VALUES (?, ?, ?)`)
    .run(dedupeKey, topicKey, nowIso);
}

function formatNewMiniAppHtml(app: FlapMiniAppItem, publicBase: string): string {
  const lines = [
    `🚨 <b>[FLAP 新小程序上线] ${escHtml(app.title_zh)}</b>`,
    app.desc_zh ? escHtml(app.desc_zh.slice(0, 180)) : 'Flap 刚刚上线全新玩法小程序，建议第一时间查看。',
    `<a href="${escHtml(app.app_url)}">👉 打开小程序查看</a> | <a href="${escHtml(publicBase)}/?tab=roadmap">Reson 实验室</a>`,
  ];
  return lines.join('\n');
}

function formatTopLaunchHtml(item: FlapTopLaunch, publicBase: string): string {
  const medal = item.rank_no === 1 ? '🥇 龙一 (1/3)' : item.rank_no === 2 ? '🥈 龙二 (2/3)' : '🥉 龙三 (3/3)';
  const lines = [
    `${medal} <b>${escHtml(item.app_title)}</b> 新盘出现`,
    `该新玩法已发出第 <b>${item.rank_no}</b> 个盘，点击直达页面查看详情：`,
    `<a href="${escHtml(item.launch_url)}">👉 立即前往查看</a> | <a href="${escHtml(publicBase)}/?tab=roadmap">Reson 实验室</a>`,
  ];
  return lines.join('\n');
}

export async function runTgGroupBroadcastTick(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  env: Record<string, string | undefined>,
  nowMs = Date.now()
): Promise<{ flap: number; newchain: number; signals: number }> {
  if (!isTgGroupBroadcastEnabled(env)) return { flap: 0, newchain: 0, signals: 0 };
  const botToken = String(env.RESON_TG_BROADCAST_BOT_TOKEN || '').trim();
  const chatId = String(env.RESON_TG_GROUP_CHAT_ID || '').trim();
  if (!botToken || !chatId) return { flap: 0, newchain: 0, signals: 0 };

  ensureLogTable(appDb);
  const publicBase = String(env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');
  const nowIso = new Date(nowMs).toISOString();
  const topicFlap = Number(env.RESON_TG_TOPIC_FLAP || 0);
  const topicNewChain = Number(env.RESON_TG_TOPIC_NEWCHAIN || 0);
  const topicSignals = Number(env.RESON_TG_TOPIC_SIGNALS || 0);

  let flapSent = 0;
  let newchainSent = 0;
  let signalsSent = 0;

  // 1) Topic FLAP: ONLY new Flap Mini-Apps + Top-3 launches (龙一/龙二/龙三) — zero random token spam
  if (topicFlap > 0) {
    try {
      const snap = await syncAndGetFlapMiniApps(appDb, nowMs, true);
      const appMap = new Map(snap.apps.map((a) => [a.slug, a]));

      for (const slug of snap.newly_discovered_slugs) {
        if (flapSent >= 3) break;
        const key = `flap_app:${slug}`;
        if (isSent(appDb, key)) continue;
        const app = appMap.get(slug);
        if (!app) continue;
        const res = await sendTelegramMessage({
          botToken, chatId, messageThreadId: topicFlap, text: formatNewMiniAppHtml(app, publicBase), dryRun: false, env,
        });
        if (res.ok && res.sent) {
          markSent(appDb, key, 'flap_app', nowIso);
          flapSent += 1;
        }
      }

      for (const launch of snap.newly_discovered_launches) {
        if (flapSent >= 3) break;
        const key = `flap_launch:${launch.id}`;
        if (isSent(appDb, key)) continue;
        const res = await sendTelegramMessage({
          botToken, chatId, messageThreadId: topicFlap, text: formatTopLaunchHtml(launch, publicBase), dryRun: false, env,
        });
        if (res.ok && res.sent) {
          markSent(appDb, key, 'flap_launch', nowIso);
          flapSent += 1;
        }
      }
    } catch {
      /* non-fatal */
    }
  }

  // 2) Topic NEWCHAIN: mainnet launch readiness upgrades
  if (topicNewChain > 0) {
    try {
      const chains = listAllChainReadinessDetails(intelDb, nowMs) as unknown as Array<Record<string, unknown>>;
      const seeded = hasAnyForTopic(appDb, 'newchain');
      const sorted = [...chains].sort((a, b) => Number(b.readiness_score || 0) - Number(a.readiness_score || 0));
      const fmtChain = (c: Record<string, unknown>) => {
        const name = String(c.display_name || c.name || c.slug || 'New Chain');
        const slug = String(c.slug || '');
        const stage = String(c.stage_label_zh || c.stage || '追踪中');
        const score = Number(c.readiness_score || 0);
        const headline = String(c.headline_zh || c.summary_zh || '主网就绪信号更新，点击查看最新生态与交互窗口。');
        return [
          `<b>[新链主网监控] ${escHtml(name)}</b>  · ${escHtml(stage)} (${score}分)`,
          escHtml(headline.slice(0, 180)),
          `<a href="${escHtml(publicBase)}/?tab=warroom&chain=${encodeURIComponent(slug)}">打开 Reson 新链前沿 →</a>`,
        ].join('\n');
      };

      if (!seeded && sorted.length > 0) {
        const top = sorted[0]!;
        const res = await sendTelegramMessage({
          botToken, chatId, messageThreadId: topicNewChain, text: fmtChain(top), dryRun: false, env,
        });
        if (res.ok && res.sent) newchainSent += 1;
        for (const c of sorted) {
          markSent(appDb, `newchain:${String(c.slug || '')}:${String(c.stage || c.stage_code || '')}`, 'newchain', nowIso);
        }
      } else {
        for (const c of sorted) {
          if (newchainSent >= 2) break;
          const key = `newchain:${String(c.slug || '')}:${String(c.stage || c.stage_code || '')}`;
          if (isSent(appDb, key)) continue;
          const res = await sendTelegramMessage({
            botToken, chatId, messageThreadId: topicNewChain, text: fmtChain(c), dryRun: false, env,
          });
          if (res.ok && res.sent) {
            markSent(appDb, key, 'newchain', nowIso);
            newchainSent += 1;
          }
        }
      }
    } catch {
      /* non-fatal */
    }
  }

  // 3) Topic SIGNALS (通知): newly captured S/A curated projects
  if (topicSignals > 0) {
    try {
      const rows = intelDb.prepare(`
        SELECT handle, display_name, grade, chain_label, chain_slug, signal_score,
               current_followers, funding_label_zh, one_liner_zh, first_seen_at
        FROM projects
        WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
        ORDER BY first_seen_at DESC, signal_score DESC
        LIMIT 25
      `).all() as Array<Record<string, unknown>>;
      const seeded = hasAnyForTopic(appDb, 'signals');
      const fmtProj = (p: Record<string, unknown>) => {
        const handle = String(p.handle || '').replace(/^@+/, '');
        const name = String(p.display_name || handle);
        const grade = String(p.grade || 'A').toUpperCase();
        const chain = String(p.chain_label || p.chain_slug || '多链');
        const fol = Number(p.current_followers || 0);
        const funding = String(p.funding_label_zh || '').trim();
        const pitch = String(p.one_liner_zh || '').trim().slice(0, 160);
        return [
          `<b>[精选早鸟] ${escHtml(name)}</b> (<b>${grade}级</b> · ${escHtml(chain)})`,
          `@${escHtml(handle)} · 当前粉丝 <b>${fol.toLocaleString('en-US')}</b>${funding ? ` · ${escHtml(funding)}` : ''}`,
          pitch ? escHtml(pitch) : '',
          `<a href="${escHtml(publicBase)}/?focus=${encodeURIComponent(handle)}">查看 Reson 完整档案 →</a> | <a href="https://x.com/${encodeURIComponent(handle)}">官推</a>`,
        ].filter(Boolean).join('\n');
      };

      if (!seeded && rows.length > 0) {
        const top = rows[0]!;
        const res = await sendTelegramMessage({
          botToken, chatId, messageThreadId: topicSignals, text: fmtProj(top), dryRun: false, env,
        });
        if (res.ok && res.sent) signalsSent += 1;
        for (const p of rows) {
          markSent(appDb, `signal:${String(p.handle || '').toLowerCase()}`, 'signals', nowIso);
        }
      } else {
        for (const p of rows) {
          if (signalsSent >= 2) break;
          const key = `signal:${String(p.handle || '').toLowerCase()}`;
          if (isSent(appDb, key)) continue;
          const res = await sendTelegramMessage({
            botToken, chatId, messageThreadId: topicSignals, text: fmtProj(p), dryRun: false, env,
          });
          if (res.ok && res.sent) {
            markSent(appDb, key, 'signals', nowIso);
            signalsSent += 1;
          }
        }
      }
    } catch {
      /* non-fatal */
    }
  }

  return { flap: flapSent, newchain: newchainSent, signals: signalsSent };
}
