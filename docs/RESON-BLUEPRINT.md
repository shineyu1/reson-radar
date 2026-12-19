# Reson V2.1 项目全景蓝图与多 Agent 协作手册

> **版本基线**：Reson V2.1  
> **对外唯一品牌名**：**Reson**（前端与可见文案严禁出现任何旧品牌名）  
> **默认本地开发服务**：`http://127.0.0.1:3480`  
> **关联权威文档**：[AGENTS.md](../AGENTS.md) · [docs/ARCHITECTURE_CONSTITUTION.md](ARCHITECTURE_CONSTITUTION.md) · [docs/DEPLOYMENT.md](DEPLOYMENT.md)

---

## 一、项目定位与核心产品哲学

- **定位**：**Web3 0→1 共振情报雷达 × 全链活生态浏览器 × 独立发射台监控终端**
- **核心哲学**：不做「替用户赌暴富」的喊单机，只把三件事做到极致：
  1. **共振信号收集全且净**：0-Token 规则广撒网 + 按角色分频主动雷达 +「多/水」防噪降权 + 60 家 11 链发射台 `$0` 官推与结构探针，源头去噪。
  2. **事实与排雷分析透**：只对达标共振或高权信号调用 AI，输出客观背景事实、去水后的聪明钱背书、改名/换皮/买号排雷与真实参与路径；严格区分停更归档（`archived_silent`）与规则过滤归档（`archived_filtered`）。
  3. **后续节点跟踪牢**：围绕测试网、白名单、积分、打新、空投、TGE 节点做五层池动态升降频、情报收件箱已阅/重大催化重浮与 45s 实时追踪提醒。
- **体验底线**：一眼看懂、全站秒切零白屏转圈（永不清空 SWR + 磁盘热缓存）、深浅双主题精雕细琢、手机端（`<768px`）全视图自适应。

---

## 二、V2.1 已落地前端主视图全景（`apps/web/src/views/`）

| 导航分组 | 主视图模块 | V2.1 现行核心能力 |
| :--- | :--- | :--- |
| **情报发现** | **发现主战场**（`DiscoverHubView.tsx` / `DiscoverView.tsx` / `HeavyweightsView.tsx`） | 情报收件箱已阅/未读（`unread_only=1` + 重大催化自动重浮）、0-Token 未开盘筛选（`pre_launch_only=1`）、顶部跨三池双药丸 **「Meme 发射台」+「BTC 生态」**（`quick_view_counts` 零跳变计数）、捕获时间分组、右侧详情抽屉、监控状态徽标与空白态引导（`tracked_realtime` / `featured_active` / `observation_tiered` / `archived_silent` / `archived_filtered`）、`⌘K` 即时检索 |
| **情报发现** | **独立发射台监控**（`LaunchpadsView.tsx` + `components/launchpad/*`） | 60 家发射台 × 11 条主流/新兴链独立板块：链与 `head/standard` 分级快筛、顶部总览指标卡（`LaunchpadSummaryHeader`）、发射台目录网格（`LaunchpadDirectoryGrid`）、新玩法/探针异动事件流（`LaunchpadEventsFeed`）与右侧发射台详情抽屉（`LaunchpadDetailDrawer`） |
| **情报发现** | **共振雷达**（`ResonanceView.tsx`） | 跨圈聪明钱实时共振与去水背书视图 |
| **情报发现** | **全链动态**（`WarRoomView.tsx`） | 多链侧边栏、人/钱/生态三流总览、公链护照、赛道分布与融合 DefiLlama 的完整生态协议目录（严格 L3 隐私脱敏） |
| **情报发现** | **日历**（`CalendarView.tsx`） | 进行中 / 48h 临战 / 未来时间分桶、`.ics` 导出、与 3 级临战窗口联动 |
| **个人工具** | **追踪看板**（`TrackingView.tsx`） | 4 级专属 45s 实时监控列表；对 `archived_silent` 标的提供一键「+追踪」解冻并触发 0-Token 官推回填 |
| **个人工具** | **推送中心**（`PushCenterView.tsx`） | TG Bot 一键 Deep Link 绑定、飞书、浏览器桌面弹窗与定时每日摘要 |
| **个人工具** | **路线图 / 实验室**（`RoadmapView.tsx`） | 产品演进路线与受 `lab_enabled` 控制的实验性视图入口 |
| **验证与治理** | **历史捕获 / 反馈 / 落地页 / 站长后台**（`OracleView.tsx` / `FeedbackView.tsx` / `LandingPage.tsx` / `AdminConsole.tsx`） | 公开历史捕获验证、邮箱 OTP + TG 登录与 Crypto 订阅（GMPay / BEpusdt）、Owner/Pro/Free 48h 后端硬脱敏；站长专属后台（Action Inbox、五层池与聪明钱底库管控、Skills 与进化闭环） |

---

## 三、V2.1 后端服务与数据拓扑

```mermaid
flowchart LR
  subgraph Core["基础包层 (packages/*)"]
    PC["packages/core\nenv / personal-plans / project-prelaunch\nlaunchpad-watchlist(60家11链) / soul-guard"]
    PDB["packages/db\napp.db + intel.db (SQLite WAL + FTS5)"]
    PT["packages/tools\nXFetcher / watcher-quality / intel-write-gate\nlaunchpad-scout-miner / deep-detective"]
    PBR["packages/brain-runtime\nMastra Gateway / analyst-prefetch\nWEB3_EVIDENCE_RE + ai-calls.jsonl"]
  end

  subgraph Server["后端服务层 (apps/server/src/*)"]
    DOM["domain/*\n五层池 / 活力与监控状态 / 收件箱\n跨三池双药丸 / BTC生态SSOT"]
    LOOP["agent-loop/* & scheduler/*\n4角色分频雷达(含60席发射台猎手)\n关键词搜新 / 三通道0-Token复活"]
    LPR["launchpad-radar/*\nLayer A: $0官推巡检(1m/9号)\nLayer B: 头部结构探针(8m)"]
    PIPE["signal-pipeline/* & delivery/*\n统一 signal_pool / 36h真时间锁\nTG / 飞书 / 桌面推送 / 每日摘要"]
    API["routes/*\n/api/v1/projects · /launchpads · /calendar\n/tracking · /delivery · /admin"]
  end

  Core --> Server
  DOM & LOOP & LPR --> PIPE --> API
```

### 核心数据与目录说明
- **双 SQLite 底座（`DATA_DIR`，默认 `./data`）**：
  - `intel.db`：`projects`、`smart_accounts`、`endorsement_edges`、`follower_snapshots`、`profile_changes`、`tracked_tweet_artifacts`、`project_milestones`、`project_state_transitions`、`signal_pool`、`launchpad_mode_events`、`launchpad_watch_states`、`agent_tasks`。
  - `app.db`：`users`、`sessions`、`user_project_states`（`is_read`、`last_viewed_at`、追踪/参与态）、`billing_orders`、`site_feature_flags`（`lab_enabled`）等。
  - 热缓存与审计：`data/cache/`（DefiLlama / 链上流缓存）、`data/logs/ai-calls.jsonl`（全量 LLM 调用审计）。
- **发射台模块目录边界**：
  - `apps/server/src/launchpad-radar/`：**现行 V2.1 独立发射台监控板块**；
  - `apps/server/src/radar/`：**V1 遗留已停用模块**，仅作历史保留，严禁新增功能；
  - 本地私有实验分支及未公开文件切勿混入公有分支或公有推送。

---

## 四、多 Agent 协作边界与工程硬红线

### 1. 前后端物理目录隔离
- **后端线**：`packages/**`、`apps/server/**`、`tests/**`（后端/跨端契约测试）；
- **前端线**：`apps/web/**`（及对应前端单测）；
- **插件/旁路**：`apps/extension/**`、`apps/bell-agent/**` 物理隔离。

### 2. 工程硬红线
1. **单文件 `<= 400` 行铁律**：`apps/web/src`、`apps/server/src`、`packages/brain-runtime/src` 下所有 `.ts` / `.tsx` 文件必须 `<= 400` 行。
2. **品牌严格为 Reson**：前端与对外可见文案 0 处旧品牌泄漏。
3. **严禁 `DELETE` 删库**：业务主表一律软状态归档，保留 `project_memory`。
4. **严格隐私与 48h 付费脱敏**：未登录/Free 严禁暴露 L3 私有 handle 与 48h 锁定项目详情。
5. **零外部字体 CDN**：全站静态资源自托管。
6. **只读灵魂保护**：严禁修改 `governance/soul/{chief,analyst,patrol}.md` 与 `governance/soul/soul.sha256`。
7. **AI 审计日志规范**：所有 LLM 调用必须经 `MastraGatewayClient.runWithModelFallback({ caller })` 记录至 `data/logs/ai-calls.jsonl`。
8. **架构改动同步文档 & 本地先验**：核心架构/SSOT 变更同步更新 `AGENTS.md` 与 `docs/*.md`；本地构建与回归通过后再由发布人统一推送上线。

### 3. 编译与 V2.1 回归门禁
```powershell
# 全工作区编译
npm run build --workspaces --if-present

# V2.1 核心后端 / 前端 / 跨端回归
npx tsx --test tests/06-web-build-and-e2e.test.ts tests/62-reson-v21-backend.test.ts tests/62-reson-v21-frontend.test.ts tests/63-reson-v21-cross-contract.test.ts tests/71-v21-lifecycle-revive-loop.test.ts tests/75-v21-inbox-and-prelaunch.test.ts tests/77-v21-btc-ecosystem.test.ts tests/79-v21-launchpad-capture-l1.test.ts tests/80-v21-launchpad-section.test.ts tests/81-v21-launchpad-section-fe.test.ts

# 校验 SOUL 完整性
npx tsx -e "import { verifySoulIntegrity } from './packages/core/src/index.ts'; console.log(verifySoulIntegrity('./governance'));"
```
