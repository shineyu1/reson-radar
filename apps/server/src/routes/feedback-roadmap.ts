/**
 * Feedback & Upcoming Roadmap Routes.
 * - `GET /api/v1/roadmap`: upcoming features with live community votes.
 * - `POST /api/v1/roadmap/:featureId/vote`: toggle vote (zero SQL DELETE — uses voted flag).
 * - `GET /api/v1/feedback`: user's own feedback (or all feedback for owner).
 * - `POST /api/v1/feedback`: submit text + up to 3 screenshots, fires Feishu boss alert.
 * - `PATCH /api/v1/feedback/:id/status`: owner updates status (open/planned/resolved).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

export interface RoadmapFeatureDef {
  id: string;
  title_zh: string;
  title_en: string;
  desc_zh: string;
  desc_en: string;
  status: 'live' | 'building' | 'soon' | 'planned';
  eta_zh: string;
  eta_en: string;
  tag_zh: string;
  tag_en: string;
}

const ROADMAP_FEATURES: RoadmapFeatureDef[] = [
  {
    id: 'live-resonance-stream',
    title_zh: '聪明钱实时共振信号流',
    title_en: 'Real-Time Smart Money Resonance Stream',
    desc_zh: '7×24 监控全球头部基金、创始人与早期猎手的新关注与推文热议，分钟级捕捉几百粉早鸟新盘。',
    desc_en: '24/7 monitoring of top VCs, founders, and early scouts to surface low-follower gems in minutes.',
    status: 'live',
    eta_zh: '已上线',
    eta_en: 'Live',
    tag_zh: '共振信号',
    tag_en: 'Signals',
  },
  {
    id: 'live-poster-proof',
    title_zh: '历史捕获战绩墙 & 一键晒图海报',
    title_en: 'Early Capture Wall & 1-Click Proof Poster',
    desc_zh: '自动追踪早期捕获项目的粉丝倍增轨迹，支持一键生成带时间戳的战绩海报，方便复盘与社交分享。',
    desc_en: 'Tracks organic follower expansion from first capture with 1-click timestamped proof posters.',
    status: 'live',
    eta_zh: '已上线',
    eta_en: 'Live',
    tag_zh: '历史捕获',
    tag_en: 'Captures',
  },
  {
    id: 'tg-bot-instant',
    title_zh: 'Telegram 官方机器人秒级推送',
    title_en: 'Official Telegram Bot Instant Alerts',
    desc_zh: '绑定 TG 账号后，追踪项目发测试网、开积分或聪明钱集中异动，10 秒内推送到手机。',
    desc_en: 'Get instant mobile alerts on Telegram whenever tracked projects ship testnets or smart money clusters.',
    status: 'building',
    eta_zh: '开发中 · 即将上线',
    eta_en: 'In Progress',
    tag_zh: '通知推送',
    tag_en: 'Alerts',
  },
  {
    id: 'custom-smart-list',
    title_zh: '自定义聪明钱雷达分组',
    title_en: 'Custom Smart Money Lists',
    desc_zh: '支持按赛道或生态自由分组（如 AI 基金 / MegaETH 生态 / 早期猎手），独立过滤共振信号。',
    desc_en: 'Create custom smart-account watchlists by sector or chain to filter live resonance streams.',
    status: 'building',
    eta_zh: '开发中',
    eta_en: 'In Progress',
    tag_zh: '共振信号',
    tag_en: 'Signals',
  },
  {
    id: 'ai-daily-brief',
    title_zh: '每日 3 分钟早报卡片',
    title_en: 'Daily 3-Minute Alpha Digest',
    desc_zh: '每天早上自动汇总过去 24h 最强早鸟、融资异动与今日必做交互清单，直推飞书 / TG。',
    desc_en: 'Morning digest summarizing top early captures, funding moves, and urgent deadlines.',
    status: 'soon',
    eta_zh: '近期上线',
    eta_en: 'Coming Soon',
    tag_zh: '效率工具',
    tag_en: 'Digest',
  },
  {
    id: 'chrome-extension',
    title_zh: 'X (Twitter) 浏览器伴随插件',
    title_en: 'X (Twitter) Companion Extension',
    desc_zh: '刷推时直接在项目主页显示 Reson 首次捕获时间、聪明钱关注数与一键加入追踪。',
    desc_en: 'See Reson early capture timestamp, smart-money count, and 1-click track directly on X profiles.',
    status: 'planned',
    eta_zh: '规划中',
    eta_en: 'Planned',
    tag_zh: '生态插件',
    tag_en: 'Extension',
  },
  {
    id: 'onchain-wallet-resonance',
    title_zh: '链上聪明钱建仓 + 推特共振双引擎',
    title_en: 'On-Chain + X Dual Resonance Engine',
    desc_zh: '打通链上头部地址首笔交互与 X 关注信号，把“只看社交”升级为“社交 + 资金”双重验证。',
    desc_en: 'Combine first on-chain smart-wallet interactions with X follow resonance for dual confirmation.',
    status: 'planned',
    eta_zh: '规划中',
    eta_en: 'Planned',
    tag_zh: '数据引擎',
    tag_en: 'Engine',
  },
  {
    id: 'mobile-pwa',
    title_zh: '手机端桌面快捷终端 (PWA)',
    title_en: 'Mobile PWA App Mode',
    desc_zh: '支持一键添加到手机桌面，独立全屏体验并接收关键快照与领币节点提醒。',
    desc_en: 'Install Reson to your home screen for a native-like mobile experience with push reminders.',
    status: 'planned',
    eta_zh: '规划中',
    eta_en: 'Planned',
    tag_zh: '移动端',
    tag_en: 'Mobile',
  },
];

const VALID_FEATURE_IDS = new Set(ROADMAP_FEATURES.map((f) => f.id));
const VALID_CATEGORIES = new Set(['feature', 'bug', 'data', 'other']);
const VALID_STATUSES = new Set(['open', 'planned', 'resolved']);
const initializedDbs = new WeakSet<DatabaseSync>();

function ensureFeedbackRoadmapTables(db: DatabaseSync): void {
  if (initializedDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_feedback (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      x_username TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'feature',
      content TEXT NOT NULL,
      images_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_feedback_created ON user_feedback(created_at DESC);
    CREATE TABLE IF NOT EXISTS roadmap_votes (
      feature_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      voted INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (feature_id, user_id)
    );
  `);
  initializedDbs.add(db);
}

const CAT_LABELS: Record<string, string> = {
  feature: '💡 功能建议',
  bug: '🐛 Bug 反馈',
  data: '📊 数据纠错',
  other: '💬 其他反馈',
};

function notifyFeishuFeedback(
  webhookUrl: string | undefined,
  opts: { id: string; category: string; xUsername: string; content: string; imageCount: number }
): void {
  const url = String(webhookUrl || '').trim();
  if (!url) return;
  const catLabel = CAT_LABELS[opts.category] || opts.category;
  const preview = opts.content.length > 360 ? `${opts.content.slice(0, 360)}…` : opts.content;
  const payload = {
    msg_type: 'interactive',
    card: {
      header: {
        template: opts.category === 'bug' ? 'orange' : 'blue',
        title: { tag: 'plain_text', content: `Reson 收到新反馈 · ${catLabel}` },
      },
      elements: [
        {
          tag: 'markdown',
          content: [
            `**提交用户**：${opts.xUsername ? `@${opts.xUsername}` : '站内用户'}`,
            `**附带截图**：${opts.imageCount} 张`,
            `**反馈内容**：\n${preview}`,
            `\n> 前往 ${String(process.env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '')}/?tab=feedback 查看完整截图与处理状态`,
          ].join('\n'),
        },
      ],
    },
  };
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

export const feedbackRoadmapRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/roadmap',
    access: 'public',
    handler: ({ auth, deps }) => {
      ensureFeedbackRoadmapTables(deps.appDb);
      const countRows = deps.appDb
        .prepare(`SELECT feature_id, COUNT(*) AS cnt FROM roadmap_votes WHERE voted = 1 GROUP BY feature_id`)
        .all() as Array<{ feature_id?: string; cnt?: number }>;
      const countMap = new Map<string, number>();
      for (const r of countRows) {
        if (r.feature_id) countMap.set(r.feature_id, Number(r.cnt || 0));
      }

      const myVoted = new Set<string>();
      if (auth.authenticated && auth.activeUserId) {
        const myRows = deps.appDb
          .prepare(`SELECT feature_id FROM roadmap_votes WHERE user_id = ? AND voted = 1`)
          .all(auth.activeUserId) as Array<{ feature_id?: string }>;
        for (const r of myRows) if (r.feature_id) myVoted.add(r.feature_id);
      }

      const items = ROADMAP_FEATURES.map((f) => ({
        ...f,
        votes: countMap.get(f.id) || 0,
        voted: myVoted.has(f.id),
      }));
      return { data: { items } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/roadmap/:featureId/vote',
    access: 'authenticated',
    handler: ({ auth, params, deps }) => {
      ensureFeedbackRoadmapTables(deps.appDb);
      const featureId = String(params.featureId || '').trim();
      if (!VALID_FEATURE_IDS.has(featureId)) {
        throw new HttpError(404, 'FEATURE_NOT_FOUND', 'Feature not found');
      }
      const userId = auth.activeUserId;
      if (!userId) throw new HttpError(401, 'AUTH_REQUIRED', 'Please sign in first');

      const existing = deps.appDb
        .prepare(`SELECT voted FROM roadmap_votes WHERE feature_id = ? AND user_id = ? LIMIT 1`)
        .get(featureId, userId) as { voted?: number } | undefined;
      const nextVoted = existing?.voted === 1 ? 0 : 1;
      const nowIso = new Date(deps.nowFn()).toISOString();

      deps.appDb
        .prepare(`
          INSERT INTO roadmap_votes (feature_id, user_id, voted, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(feature_id, user_id) DO UPDATE SET voted = excluded.voted, updated_at = excluded.updated_at
        `)
        .run(featureId, userId, nextVoted, nowIso);

      const cntRow = deps.appDb
        .prepare(`SELECT COUNT(*) AS cnt FROM roadmap_votes WHERE feature_id = ? AND voted = 1`)
        .get(featureId) as { cnt?: number } | undefined;

      return { data: { feature_id: featureId, voted: nextVoted === 1, votes: Number(cntRow?.cnt || 0) } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/feedback',
    access: 'authenticated',
    handler: ({ auth, deps }) => {
      ensureFeedbackRoadmapTables(deps.appDb);
      const isOwner = auth.user?.role === 'owner';
      const rows = isOwner
        ? (deps.appDb
            .prepare(`SELECT id, user_id, x_username, category, content, images_json, status, created_at FROM user_feedback ORDER BY created_at DESC LIMIT 100`)
            .all() as Array<Record<string, unknown>>)
        : (deps.appDb
            .prepare(`SELECT id, user_id, x_username, category, content, images_json, status, created_at FROM user_feedback WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`)
            .all(auth.activeUserId || '') as Array<Record<string, unknown>>);

      const items = rows.map((r) => {
        let images: string[] = [];
        try {
          const parsed = JSON.parse(String(r.images_json || '[]'));
          if (Array.isArray(parsed)) images = parsed.filter((x): x is string => typeof x === 'string');
        } catch {
          images = [];
        }
        return {
          id: String(r.id || ''),
          x_username: String(r.x_username || ''),
          category: String(r.category || 'feature'),
          content: String(r.content || ''),
          images,
          status: String(r.status || 'open'),
          created_at: String(r.created_at || ''),
        };
      });
      return { data: { items, is_owner: isOwner } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/feedback',
    access: 'authenticated',
    handler: async ({ auth, req, deps }) => {
      ensureFeedbackRoadmapTables(deps.appDb);
      const body = await readJsonBody(req, 6 * 1024 * 1024);
      const category = String(body.category || 'feature').trim().toLowerCase();
      if (!VALID_CATEGORIES.has(category)) {
        throw new HttpError(400, 'INVALID_CATEGORY', 'Unsupported feedback category');
      }
      const content = String(body.content || '').trim();
      if (content.length < 2) {
        throw new HttpError(400, 'CONTENT_TOO_SHORT', '请至少输入 2 个字的反馈内容');
      }
      if (content.length > 2000) {
        throw new HttpError(400, 'CONTENT_TOO_LONG', '反馈内容请控制在 2000 字以内');
      }

      const rawImages = Array.isArray(body.images) ? body.images : [];
      if (rawImages.length > 3) {
        throw new HttpError(400, 'TOO_MANY_IMAGES', '最多支持上传 3 张截图');
      }
      const images: string[] = [];
      for (const item of rawImages) {
        if (typeof item !== 'string') continue;
        if (!item.startsWith('data:image/')) {
          throw new HttpError(400, 'INVALID_IMAGE', '仅支持 PNG/JPG/WebP 图片格式');
        }
        if (item.length > 1_500_000) {
          throw new HttpError(400, 'IMAGE_TOO_LARGE', '单张图片过大，请压缩后再上传');
        }
        images.push(item);
      }

      const userRow = auth.activeUserId
        ? (deps.appDb
            .prepare(`SELECT x_username, email FROM users WHERE id = ? LIMIT 1`)
            .get(auth.activeUserId) as { x_username?: string; email?: string } | undefined)
        : undefined;
      const xUsername = String(userRow?.x_username || '').replace(/^@+/, '').trim();
      const id = `fb_${crypto.randomBytes(8).toString('hex')}`;
      const nowIso = new Date(deps.nowFn()).toISOString();

      deps.appDb
        .prepare(`
          INSERT INTO user_feedback (id, user_id, x_username, category, content, images_json, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
        `)
        .run(id, auth.activeUserId || '', xUsername, category, content, JSON.stringify(images), nowIso);

      notifyFeishuFeedback(deps.env.FEISHU_BOSS_WEBHOOK_URL, {
        id,
        category,
        xUsername,
        content,
        imageCount: images.length,
      });

      return {
        status: 201,
        data: {
          item: { id, x_username: xUsername, category, content, images, status: 'open', created_at: nowIso },
        },
      };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/feedback/:id/status',
    access: 'admin',
    handler: async ({ params, req, deps }) => {
      ensureFeedbackRoadmapTables(deps.appDb);
      const body = await readJsonBody(req);
      const id = String(params.id || '').trim();
      const status = String(body.status || '').trim().toLowerCase();
      if (!VALID_STATUSES.has(status)) {
        throw new HttpError(400, 'INVALID_STATUS', 'Unsupported status');
      }
      deps.appDb.prepare(`UPDATE user_feedback SET status = ? WHERE id = ?`).run(status, id);
      return { data: { id, status } };
    },
  },
];
