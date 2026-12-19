# Reson 全局架构总览

本文档面向开发者与自托管维护者，说明 Reson 的**进程模型、双库存储、七环节核心链路、五层分池状态机、隐私安全红线**以及**已停用/保留模块边界**。

---

## 1. 进程与运行时分层（Web / Worker 拆分）

Reson 仅依赖 Node.js（`>=22`，使用内置 `node:sqlite` 与原生 HTTP Server，零 Redis / PostgreSQL 运维负担），通过 `RESON_ROLE` 支持三种运行形态：

```mermaid
flowchart TB
    User["浏览器 / 前端 SPA (apps/web)"] -->|HTTPS| Web["reson-web (RESON_ROLE=web)\n纯读 API + 静态资源 + 认证/用户态写入\n无重型调度器 · 堆上限 384M"]
    Web <-->|只读 + 用户态| AppDB[("app.db (SQLite WAL)\n用户 / 会话 / 追踪 / 收件箱 / 通知Outbox")]
    Web -->|只读查询 + LRU预算缓存| IntelDB[("intel.db (SQLite WAL + FTS5)\n项目 / 聪明钱 / 信号 / 里程碑 / 任务队列")]
    Web -.->|可选内部RPC 127.0.0.1:3002| Worker["reson-worker (RESON_ROLE=worker)\n内置调度器 · 采集 / 过滤 / AI分析 / 推送\n堆上限 512M · MemoryHigh 640M"]
    Worker -->|写入情报与状态迁移| IntelDB
    Worker -->|读取追踪规则 & 投递Outbox| AppDB
    Worker -->|按需调用| LLM["LLM 网关 (stub 或 OpenAI 兼容)"]
    Worker -->|外部投递| Push["Telegram Bot / 飞书 Webhook"]
```

- **`RESON_ROLE=all`**：单进程模式，适合本地开发与离线演示（`npm run demo:offline`）。
- **`RESON_ROLE=web`**：面向公网流量的纯读 + 轻量用户态写入进程，关闭后台调度与重型全量预热，确保页面响应快且内存可控（参见 `deploy/reson.service`）。
- **`RESON_ROLE=worker`**：后台重活专属进程，承载内置调度器（`apps/server/src/scheduler/index.ts`），负责全部七环节定时任务与 Outbox 投递（参见 `deploy/reson-worker.service`）。

---

## 2. 双库存储职责（SQLite WAL + FTS5）

| 数据库 | 核心表 | 职责边界 |
| :--- | :--- | :--- |
| **`intel.db`**（情报事实库） | `projects`、`smart_accounts`、`follow_edges`、`signal_pool`、`project_milestones`、`project_campaigns`、`project_transitions`、`analyst_tasks`、`tracked_tweet_artifacts`、`mature_entity_registry`、`chain_rosters` | 存储所有客观项目档案、聪明钱关系图谱、信号事件、AI 研判结果、里程碑窗口、生命周期变更审计与任务队列。Web 进程原则上对其保持纯读。 |
| **`app.db`**（用户与投递库） | `users`、`sessions`、`user_project_states`、`user_notification_channels`、`user_alert_rules`、`delivery_outbox`、`push_cooldowns`、`feedback_items`、`billing_orders` | 存储账号会话、手动追踪（4 级池唯一来源）、Inbox Zero 阅读/忽略态、通知通道（凭据加密落库）与幂等推送 Outbox。 |

- 双库默认开启 `WAL` 模式，并由调度器 `wal_checkpoint` 每小时执行非阻塞 `PRAGMA wal_checkpoint(PASSIVE)` 防止 WAL 膨胀。
- 迁移脚本位于 `packages/db/src/`（`schema.ts`、`app-schema.ts` 及 `wave13`–`wave23` 幂等迁移），应用启动时自动幂等升级。

---

## 3. 七环节核心链路全景映射

Reson 的所有核心代码均围绕以下 7 个顺序环节组织，每个环节均有明确的单一事实来源（SSOT）：

| 环节 | 核心职责 | 关键代码模块（SSOT） | 主要调度任务 / 入口 | 落库表 |
| :--- | :--- | :--- | :--- | :--- |
| **① 信号发现** | 多源捕捉早期项目线索：聪明钱新增关注、猎手/发射台推文、创始人 Bio 变更、免费非 X 抢跑源（SSL CT Log / GitHub / 新链生态 Portal）与新链升温信号 | `apps/server/src/agent-loop/follow-delta-sync.ts`<br>`apps/server/src/agent-loop/founder-bio-watch.ts`<br>`apps/server/src/agent-loop/discovery-faucets.ts`<br>`apps/server/src/agent-loop/wave2-free-radars.ts`<br>`apps/server/src/agent-loop/chain-opportunity-radar.ts` | `smart_follow_delta_sync`<br>`scout_launchpad_scan`<br>`founder_bio_watch`<br>`ct_log_launchpad_radar`<br>`github_web3_radar`<br>`chain_portal_launchpad_radar`<br>`chain_opportunity_radar` | `follow_edges`<br>`signal_pool`<br>`projects` (候选入池)<br>`chain_rosters` |
| **② 信号处理** | 去重归一化、多源 `t.co` 短链/官网防抖、原推文发布时间真实锚定、实体主数据与创始人归并、聪明钱「多/水」防噪评分 | `packages/tools/src/bio-diff-tracker.ts`<br>`packages/tools/src/watcher-quality.ts`<br>`apps/server/src/domain/founder-entity-binding.ts`<br>`apps/server/src/agent-loop/follow-delta-funnel.ts`<br>`apps/server/src/agent-loop/pod1-scout-profile-sync.ts` | `live_sensor_ingest`<br>`tracked_x_fast_poll`<br>`profile_avatar_hydrator`<br>`compounding_moat` | `signal_pool`<br>`tracked_tweet_artifacts`<br>`smart_accounts` |
| **③ 规则过滤** | 0-Token 前置门禁：成熟实体黑名单拦截、个人号/媒体/单币/非加密过滤、Pre-TGE 三态判定、发射台域名纯度校验、入队前统一门禁 | `packages/tools/src/mature-entity-registry.ts`<br>`packages/core/src/project-prelaunch.ts`<br>`packages/core/src/entity-purity-guard.ts`<br>`apps/server/src/agent-loop/catcher-noise-gate.ts`<br>`apps/server/src/scheduler/analyst-task-gate.ts` | 同步执行于发现入库前与入队门禁 | `mature_entity_registry`<br>`analyst_tasks` |
| **④ AI 分析** | 消费 `analyst_tasks` 队列，预抓取官推/官网上下文，经 `BrainAdapter` 输出结构化结论（实体类型 `entity_kind`、独立发射台标记、评级、参与三件套、里程碑）并通过写库闸门落盘（成熟老盘自动反哺黑名单） | `apps/server/src/scheduler/analyst-task-worker.ts`<br>`packages/brain-runtime/src/agents/analyst-prefetch.ts`<br>`packages/tools/src/intel-write-gate.ts`<br>`apps/server/src/domain/v3-participation-profile.ts` | `analyst_task_worker`<br>`profile_template_self_heal` | `projects`<br>`project_milestones`<br>`analyst_tasks`<br>`mature_entity_registry` |
| **⑤ 分池子** | 将项目确定性映射至五层池（0–4 级）与前台精选/观察/赛道视图；前台统一受 `passesForegroundAiGate` 总闸保护（0-AI 占位卡永不泄露前台）；支持多链多标签归属 | `apps/server/src/domain/pool-level-resolver.ts`<br>`apps/server/src/domain/v3-discover-assembly.ts`<br>`apps/server/src/domain/v3-verdict-policy.ts`<br>`apps/server/src/domain/discover-universe-cache.ts`<br>`apps/server/src/domain/chain-ecosystem-ssot.ts` | `pool_3tier_poll`<br>`GET /api/v1/projects` | `projects.pool_tier`<br>`projects.grade`<br>`user_project_states` |
| **⑥ 持续跟进** | 分级轮询活跃度、活档案增量刷新、里程碑与活动窗口同步、真实静默归档 vs 规则过滤归档严格区分、三通道 0-Token 自动复活、4 类实质进展触发 Inbox Zero 回弹 | `apps/server/src/scheduler/live-runtime-jobs.ts`<br>`apps/server/src/scheduler/lifecycle-revive.ts`<br>`apps/server/src/domain/project-vitality-policy.ts`<br>`apps/server/src/domain/project-material-update.ts`<br>`packages/brain-runtime/src/agents/dossier-refresh.ts` | `pool_3tier_poll`<br>`living_dossier_refresh`<br>`observation_freshness_patrol`<br>`campaign_state_sync` | `projects`<br>`project_transitions`<br>`project_campaigns`<br>`user_project_states` |
| **⑦ 推送通知** | 遵循「默认只推手动追踪项目」红线 + 用户显式开启的精选快讯；统一经过去重冷却、凭据解密与 Outbox 幂等重试，投递至 Telegram Bot 或飞书四行决策卡 | `apps/server/src/delivery/v3-alert-engine.ts`<br>`apps/server/src/delivery/tracked-change-notifier.ts`<br>`apps/server/src/delivery/featured-project-alerts.ts`<br>`apps/server/src/delivery/outbox.ts`<br>`apps/server/src/delivery/push-cooldown.ts` | `v3_alert_engine_tick`<br>`milestone_alarm_tick`<br>`featured_project_pick_alerts`<br>`user_daily_digest`<br>`outbox_deliver` | `delivery_outbox`<br>`push_cooldowns`<br>`user_notification_channels`<br>`user_alert_rules` |

---

## 4. 五层池状态机（`pool_level: 0 | 1 | 2 | 3 | 4`）

```mermaid
stateDiagram-v2
    [*] --> L1_Observation: 信号命中 & 规则过滤通过
    L1_Observation --> L2_Featured: AI研判达标 (S/A) + 有效共识
    L2_Featured --> L3_Window: 出现进行中或14天内关键窗口
    L1_Observation --> L4_Tracked: 用户手动点击「追踪」
    L2_Featured --> L4_Tracked: 用户手动点击「追踪」
    L3_Window --> L4_Tracked: 用户手动点击「追踪」
    L1_Observation --> L0_Archived: 连续 >14d 三信号全静默 / 规则终态
    L2_Featured --> L0_Archived: 连续 >21d 静默 (无未来窗口) / 已发币
    L0_Archived --> L1_Observation: 三通道0-Token复活 (涨粉/聪明钱/官推恢复)
```

- **4 级（手动追踪）**：45 秒高频监控（`tracked_x_fast_poll`），完全免疫自动静默归档。
- **3 级（临战窗口）**：存在进行中或 14 天内重要节点的活跃项目，高频巡检。
- **2 级（精选池 `featured`）**：通过 AI 深度研判的 S/A 级早期项目。
- **1 级（观察池 `observation`）**：B 级或早鸟观察项目，按活跃度自动落入 3d → 7d → 14d 阶梯巡检。
- **0 级（归档/广域池）**：0 轮询、零删库，严格区分 `archived_silent`（真实停更）与 `archived_filtered`（已发币/非加密等终态，不误报僵尸）。

---

## 5. 隐私、安全与治理红线

1. **私有猎手身份隔离**：`project-backing-breakdown.ts` 与 `v3-inspector-presenter.ts` 共享同一隐私策略——对非站长（`guest` / `free` / `pro`）剥离私有 scout 的 `handle`、`evidence_url` 与个体条目，仅展示聚合共振计数与公开机构/联创信息。
2. **Fail-Fast 生产启动校验**：`packages/core/src/env.ts` 在 `NODE_ENV=production` 下拒绝任何缺失或占位符密钥、拒绝 `localhost` 作为 `PUBLIC_APP_URL`、拒绝明文 OTP 与 Mock 支付。
3. **通知凭据加密**：Telegram Chat / 飞书 Webhook 凭据经 `DELIVERY_CREDENTIAL_KEY`（或 `AUTH_SESSION_SALT` 派生）加密落库，API 回显仅返回脱敏摘要。
4. **只读 SOUL 治理校验**：`governance/soul/*.md` 由 `governance/soul.sha256` 保护，生产启动与每 30 分钟定期校验完整性，防止 Prompt 规则被静默篡改。

---

## 6. 已停用 / 遗留 / 独立模块边界

为保持主链路精简稳定，以下模块在仓库中**保留代码但默认关闭或物理隔离**，外部开发者无需关注其运行状态：

| 模块 | 当前状态 | 说明 |
| :--- | :--- | :--- |
| `apps/server/src/launchpad-radar/` & `apps/web/src/views/LaunchpadsView.tsx` | 默认暂停 | 旧独立 69 家老台巡检板块（`LAUNCHPAD_WORKBENCH_PATROL_ENABLED=0`），所有新发射台抓新与展示已统一归口「项目发现 → 发射台」。 |
| `apps/server/src/radar/` & `apps/server/src/wallet-radar/` | 默认暂停 | 实验性链上钱包雷达与旧雷达同步，调度器中默认 `enabled: false`。 |
| `apps/server/src/launchpad-agent/` & `deploy/reson-launchpad-agent.service` | 独立实验 | 独立发射台代理脚本，默认关闭，不参与主站七环节。 |
| `apps/bell-agent/` & `apps/extension/` & `packages/mcp-server/` | 独立可选 | 独立进程/插件/MCP 适配层，与主站物理隔离，按需单独构建。 |
