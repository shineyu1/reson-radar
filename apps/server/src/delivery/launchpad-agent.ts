/**
 * Reson Multi-Platform Launchpad New-Mode Monitor & AI Research Agent.
 * Covers Flap.sh, Four.meme (Openfour), Gang.fun (Pad 3.0), and BSC launchpad intel.
 * Three-way change detection:
 *   1) On-Chain Contracts (EIP-1967 proxy impl/beacon slots)
 *   2) Official Websites / Public APIs / Config Diffs
 *   3) Official Twitter / Intelligence Accounts (@flapdotsh, @four_meme_, @gangdotfun, @_unisignal)
 * Zero SQL DELETE. Clean human-readable briefs without raw hex dumps.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { syncAndGetFlapMiniApps, type FlapLabSnapshot } from '../routes/flap-monitor.js';
import { getLabEnabledSetting } from './lab-feature-flag.js';
import { sendTelegramMessage } from './telegram-bot.js';
import {
  PLATFORM_DEFS, WATCHED_X_HANDLES, collectWebsiteAndContractProbes,
  seedBaselineReportsIfEmpty, shaShort,
  type LaunchpadIntelReport, type LaunchpadPlatformId, type LaunchpadPlatformStatus,
} from './launchpad-agent-data.js';

export type { LaunchpadIntelReport, LaunchpadPlatformId, LaunchpadPlatformStatus };

/**
 * V2 Cost Gate: Background Launchpad Lab polling is OFF by default (0 HTTP / 0 AI).
 * Reads unified `site_feature_flags.lab_enabled` contract (with env override).
 */
export function isLaunchpadLabPollingEnabled(
  appDb: DatabaseSync,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return getLabEnabledSetting(appDb, env).lab_enabled;
}

const initializedDbs = new WeakSet<DatabaseSync>();

function ensureAgentTables(appDb: DatabaseSync): void {
  if (initializedDbs.has(appDb)) return;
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
    CREATE INDEX IF NOT EXISTS idx_lp_reports_created ON launchpad_intel_reports(created_at DESC);
  `);
  initializedDbs.add(appDb);
}

async function analyzeWithResearchAgent(
  env: Record<string, string | undefined>,
  input: { platform: string; source: string; rawTitle: string; diffDetail: string }
): Promise<{ headline_zh: string; summary_zh: string; bullets: string[]; ai_status: 'ai_analyzed' | 'needs_researcher' }> {
  const baseUrl = String(env.AI_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(env.AI_API_KEY || '').trim();
  const model = String(env.AI_MODEL_PRIMARY || 'group/group').trim();

  if (baseUrl) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 14_000);
    try {
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 450,
          messages: [
            {
              role: 'system',
              content:
                '你是 Reson 发射台机制研究员。请把检测到的官网/合约/推特变化翻译成人话，输出严格 JSON：{"headline_zh":"15字内醒目标题","summary_zh":"2句话说明发生了什么新变化以及研究员要重点核查什么","bullets":["核心点1","核心点2","核心点3"]}。不要输出任何十六进制合约地址。',
            },
            {
              role: 'user',
              content: `平台：${input.platform}\n触发源：${input.source}\n事件：${input.rawTitle}\n变更详情：${input.diffDetail.slice(0, 900)}`,
            },
          ],
        }),
      });
      if (resp.ok) {
        const j = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const txt = String(j.choices?.[0]?.message?.content || '').trim();
        const m = txt.match(/\{[\s\S]*\}/);
        if (m) {
          const parsed = JSON.parse(m[0]) as { headline_zh?: string; summary_zh?: string; bullets?: unknown[] };
          if (parsed.headline_zh && parsed.summary_zh) {
            const bullets = Array.isArray(parsed.bullets)
              ? parsed.bullets.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 4)
              : [];
            return {
              headline_zh: parsed.headline_zh.trim().slice(0, 60),
              summary_zh: parsed.summary_zh.trim().slice(0, 260),
              bullets: bullets.length > 0 ? bullets : ['建议研究员第一时间核查官方最新玩法与参与门槛'],
              ai_status: 'ai_analyzed',
            };
          }
        }
      }
    } catch {
      /* fallback below */
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    headline_zh: input.rawTitle.slice(0, 60),
    summary_zh: `监控 Agent 检测到 ${input.platform} 出现${input.source}级变更，请研究员第一时间跟进确认是否上线新玩法或新模式。`,
    bullets: [input.diffDetail.slice(0, 120), '建议核对官网入口、参与门槛及首批上线标的（龙一/龙二/龙三）'],
    ai_status: 'needs_researcher',
  };
}

function notifyResearcherAndGroup(
  env: Record<string, string | undefined>,
  report: LaunchpadIntelReport
): void {
  const publicBase = String(env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');
  const labUrl = `${publicBase}/?tab=roadmap`;
  const feishuUrl = String(env.FEISHU_BOSS_WEBHOOK_URL || '').trim();
  const srcLabel = report.change_source === 'contract' ? '链上合约' : report.change_source === 'website' ? '官网/配置' : report.change_source === 'miniapp' ? '新小程序' : '官方推特';
  if (feishuUrl) {
    const bulletLines = report.bullets.map((b) => `• ${b}`).join('\n');
    void fetch(feishuUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msg_type: 'interactive',
        card: {
          header: {
            template: 'purple',
            title: { tag: 'plain_text', content: `🔬 研究员提醒 · [${report.platform.toUpperCase()}] ${report.headline_zh}` },
          },
          elements: [
            {
              tag: 'markdown',
              content: `**触发渠道**：${srcLabel}\n**AI 初步解读**：${report.summary_zh}\n${bulletLines}\n\n[👉 打开目标页核查](${report.action_url}) | [打开 Reson 实验室](${labUrl})`,
            },
          ],
        },
      }),
    }).catch(() => {});
  }

  const botToken = String(env.RESON_TG_BROADCAST_BOT_TOKEN || '').trim();
  const chatId = String(env.RESON_TG_GROUP_CHAT_ID || '').trim();
  const topicFlap = Number(env.RESON_TG_TOPIC_FLAP || 0);
  if (botToken && chatId && topicFlap > 0 && report.ai_status !== 'baseline') {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = [
      `🔬 <b>[${esc(report.platform.toUpperCase())} 新模式监测] ${esc(report.headline_zh)}</b>`,
      `来源：${srcLabel}`,
      esc(report.summary_zh),
      ...report.bullets.slice(0, 3).map((b) => `• ${esc(b)}`),
      `<a href="${esc(report.action_url)}">👉 直达查看</a> | <a href="${esc(labUrl)}">Reson 实验室</a>`,
    ].join('\n');
    void sendTelegramMessage({ botToken, chatId, messageThreadId: topicFlap, text: html, dryRun: false, env }).catch(() => {});
  }
}

export async function runLaunchpadIntelAgentTick(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  env: Record<string, string | undefined>,
  nowMs = Date.now()
): Promise<{ checked: number; new_reports: number }> {
  ensureAgentTables(appDb);
  const nowIso = new Date(nowMs).toISOString();
  seedBaselineReportsIfEmpty(appDb, nowIso);

  let checked = 0;
  let newReports = 0;

  const recordIfChanged = async (opts: {
    snapKey: string;
    platform: LaunchpadPlatformId;
    sourceType: 'contract' | 'website' | 'twitter' | 'miniapp';
    fingerprint: string;
    rawTitle: string;
    diffDetail: string;
    actionUrl: string;
  }) => {
    checked += 1;
    const prev = appDb
      .prepare(`SELECT fingerprint FROM launchpad_snapshots WHERE snap_key = ? LIMIT 1`)
      .get(opts.snapKey) as { fingerprint?: string } | undefined;

    appDb.prepare(`
      INSERT INTO launchpad_snapshots (snap_key, platform, source_type, fingerprint, summary_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(snap_key) DO UPDATE SET fingerprint = excluded.fingerprint, summary_json = excluded.summary_json, updated_at = excluded.updated_at
    `).run(opts.snapKey, opts.platform, opts.sourceType, opts.fingerprint, JSON.stringify({ detail: opts.diffDetail.slice(0, 400) }), nowIso);

    if (!prev || prev.fingerprint === opts.fingerprint) return;

    const analysis = await analyzeWithResearchAgent(env, {
      platform: opts.platform,
      source: opts.sourceType,
      rawTitle: opts.rawTitle,
      diffDetail: opts.diffDetail,
    });
    const dupCutoff = new Date(nowMs - 6 * 3600 * 1000).toISOString();
    const recentDup = appDb
      .prepare(`SELECT id FROM launchpad_intel_reports WHERE platform = ? AND change_source = ? AND headline_zh = ? AND created_at >= ? LIMIT 1`)
      .get(opts.platform, opts.sourceType, analysis.headline_zh, dupCutoff) as { id?: string } | undefined;
    if (recentDup) return;

    const report: LaunchpadIntelReport = {
      id: `lp_${opts.platform}_${crypto.randomBytes(6).toString('hex')}`,
      platform: opts.platform,
      change_source: opts.sourceType,
      severity: opts.sourceType === 'contract' || opts.sourceType === 'miniapp' ? 'critical' : 'high',
      headline_zh: analysis.headline_zh,
      summary_zh: analysis.summary_zh,
      bullets: analysis.bullets,
      action_url: opts.actionUrl,
      ai_status: analysis.ai_status,
      created_at: nowIso,
    };
    appDb.prepare(`
      INSERT INTO launchpad_intel_reports
      (id, platform, change_source, severity, headline_zh, summary_zh, mechanism_bullets_json, action_url, ai_status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      report.id, report.platform, report.change_source, report.severity,
      report.headline_zh, report.summary_zh, JSON.stringify(report.bullets),
      report.action_url, report.ai_status, report.created_at
    );
    notifyResearcherAndGroup(env, report);
    newReports += 1;
  };

  // 1) Flap Mini-Apps Directory Diff
  try {
    const flapSnap = await syncAndGetFlapMiniApps(appDb, nowMs, true);
    const slugList = flapSnap.apps.map((a) => a.slug).sort().join(',');
    if (slugList) {
      await recordIfChanged({
        snapKey: 'website:flap:apps',
        platform: 'flap',
        sourceType: 'miniapp',
        fingerprint: shaShort(slugList),
        rawTitle: flapSnap.newly_discovered_slugs.length > 0
          ? `Flap 上线新小程序：${flapSnap.newly_discovered_slugs.join(', ')}`
          : 'Flap 官方小程序目录更新',
        diffDetail: `最新小程序总数 ${flapSnap.total_apps}，新增：${flapSnap.newly_discovered_slugs.join(', ') || '目录结构变动'}`,
        actionUrl: flapSnap.newly_discovered_slugs[0]
          ? `https://flap.sh/apps/${encodeURIComponent(flapSnap.newly_discovered_slugs[0])}`
          : 'https://flap.sh/apps',
      });
    }
  } catch { /* non-fatal */ }

  // 2) Websites, Public Configs & On-Chain EIP-1967 Proxy Implementation Watchers
  for (const probe of await collectWebsiteAndContractProbes()) {
    await recordIfChanged(probe);
  }

  // 5) Official Twitter / Intel Watchers from intelDb
  try {
    const rows = intelDb.prepare(`
      SELECT handle, last_tweet_id FROM smart_accounts
      WHERE LOWER(handle) IN (${WATCHED_X_HANDLES.map(() => '?').join(',')}) AND COALESCE(last_tweet_id, '') != ''
    `).all(...WATCHED_X_HANDLES) as Array<{ handle: string; last_tweet_id: string }>;
    for (const r of rows) {
      const h = r.handle.toLowerCase();
      const platform: LaunchpadPlatformId =
        h === 'flapdotsh' ? 'flap' : h === 'four_meme_' || h === 'openfour_dev' || h === 'fourdotmemezh' ? 'four' : h === 'gangdotfun' ? 'gang' : 'bsc_other';
      await recordIfChanged({
        snapKey: `twitter:${h}`,
        platform,
        sourceType: 'twitter',
        fingerprint: r.last_tweet_id,
        rawTitle: `@${r.handle} 发布最新推文动态`,
        diffDetail: `监听到 @${r.handle} 出现新推文（ID: ${r.last_tweet_id}），请研究员核查是否公布新玩法或新模式。`,
        actionUrl: `https://x.com/${encodeURIComponent(r.handle)}`,
      });
    }
  } catch { /* non-fatal */ }

  return { checked, new_reports: newReports };
}

export async function getLaunchpadLabOverview(
  appDb: DatabaseSync,
  nowMs = Date.now()
): Promise<{
  updated_at: string;
  platforms: LaunchpadPlatformStatus[];
  flap_snapshot: FlapLabSnapshot;
  reports: LaunchpadIntelReport[];
}> {
  ensureAgentTables(appDb);
  const nowIso = new Date(nowMs).toISOString();
  seedBaselineReportsIfEmpty(appDb, nowIso);
  const flap_snapshot = await syncAndGetFlapMiniApps(appDb, nowMs);

  const reportRows = appDb
    .prepare(`SELECT * FROM launchpad_intel_reports WHERE ai_status != 'archived' ORDER BY created_at DESC LIMIT 30`)
    .all() as Array<Record<string, unknown>>;

  const reports: LaunchpadIntelReport[] = reportRows.map((r) => {
    let bullets: string[] = [];
    try {
      const parsed = JSON.parse(String(r.mechanism_bullets_json || '[]'));
      if (Array.isArray(parsed)) bullets = parsed.map((x) => String(x || '').trim()).filter(Boolean);
    } catch {
      bullets = [];
    }
    return {
      id: String(r.id || ''),
      platform: (String(r.platform || 'flap') as LaunchpadPlatformId),
      change_source: (String(r.change_source || 'website') as LaunchpadIntelReport['change_source']),
      severity: (String(r.severity || 'high') as LaunchpadIntelReport['severity']),
      headline_zh: String(r.headline_zh || ''),
      summary_zh: String(r.summary_zh || ''),
      bullets,
      action_url: String(r.action_url || ''),
      ai_status: (String(r.ai_status || 'ai_analyzed') as LaunchpadIntelReport['ai_status']),
      created_at: String(r.created_at || nowIso),
    };
  });

  const snapRows = appDb
    .prepare(`SELECT platform, MAX(updated_at) AS last_at FROM launchpad_snapshots GROUP BY platform`)
    .all() as Array<{ platform?: string; last_at?: string }>;
  const lastAtByPlatform = new Map(snapRows.map((s) => [String(s.platform || ''), String(s.last_at || nowIso)]));

  const platforms: LaunchpadPlatformStatus[] = PLATFORM_DEFS.map((p) => {
    const cnt = reports.filter((r) => r.platform === p.id).length;
    return {
      ...p,
      watched_channels: ['contract', 'website', 'twitter'],
      last_checked_at: lastAtByPlatform.get(p.id) || nowIso,
      alerts_count: cnt,
      status: cnt > 0 ? 'alert' : 'monitoring',
    };
  });

  return { updated_at: nowIso, platforms, flap_snapshot, reports };
}
