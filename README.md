# Reson

![Reson](docs/assets/reson-hero.webp)

**Web3 早期项目情报与跟进工作台** —— 聚焦 **Pre-TGE（未发币）到刚开盘抢头批** 的早期机会发现、降噪研判、分层跟进与精准提醒。

---

## 核心解决什么问题？

Web3 早期信息噪音极大：推特每天涌现大量水号、单币盘、已发币老项目和营销搬运号，人工盯盘既容易漏掉真正的早期新盘，又容易被无效动态反复打扰。

Reson 把「从发现到提醒」收口为一条**确定性七环节流水线**：

```mermaid
flowchart LR
    S1["1. 信号发现\n聪明钱异动 / 创始人Bio\nCT日志 / GitHub / 生态Portal"] --> S2["2. 信号处理\n去重归一化 / 防抖\n实体绑定 / 时间锚定"]
    S2 --> S3["3. 规则过滤\n0-Token 噪声拦截\n成熟老盘库 / 水号降权"]
    S3 --> S4["4. AI 分析\nMastra / LLM 结构化研判\n实体纯度 / 参与路径提取"]
    S4 --> S5["5. 分池子\n0归档 / 1观察 / 2精选\n3临战窗口 / 4手动追踪"]
    S5 --> S6["6. 持续跟进\n活档案增量刷新\n活力判定 / 三通道复活"]
    S6 --> S7["7. 推送通知\n追踪项目异动 / 精选快讯\nTelegram & 飞书 Outbox"]
```

- **严格 Pre-TGE 边界**：已发币老盘自动归档退出默认精选流，聚焦真正可提前埋伏的早期项目。
- **0-Token 规则前置**：先用确定性规则和成熟实体底表拦掉 80%+ 噪音，仅把有共识的候选送入 AI 研判，省钱且稳定。
- **收件箱零重复（Inbox Zero）**：看过即沉底，仅在出现「参与窗口更新 / 评级融资跃迁 / 官网文档首上线 / 24h 新增 ≥3 核心聪明钱共振」4 类实质进展时回弹。
- **红线级隐私与推送克制**：非站长视角自动剥离私有猎手身份仅显示聚合共振；默认只推送你**手动追踪**的项目动态（精选项目快讯需用户显式开启）。

---

## 3 分钟离线快速体验（零 API Key）

无需任何 X/Twitter、OpenAI、Telegram 或飞书密钥，一键启动完整前后端（纯合成示例数据 + 临时 SQLite + `BRAIN_ENGINE=stub` 零外呼）：

```bash
# 1. 安装依赖（需要 Node.js >= 22）
npm install

# 2. 构建前端与核心包
npm run build

# 3. 启动离线演示（自动注入合成项目、时间线与通知规则）
npm run demo:offline
```

启动后在浏览器打开终端打印的地址（默认 `http://127.0.0.1:3480`），即可体验：
- **项目发现**：按赛道（全部 / 发射台 / GameFi / BTC 生态 / NFT）、精选与公开可参与筛选，查看右侧完整决策卡与证据链；
- **行动日历**：按时间线查看即将到来的测试网、白名单与 TGE 参与窗口；
- **我的跟进**：一键追踪项目，体验 4 级专属监控池与 Inbox Zero 标记；
- **通知提醒**：查看与配置 Telegram / 飞书推送规则及精选项目可选快讯。

---

## 仓库目录导览

| 目录 | 状态 | 职责说明 |
| :--- | :--- | :--- |
| `apps/server/` | **核心活跃** | Node.js（`>=22`）HTTP API + 后台调度器，支持 `RESON_ROLE=all \| web \| worker` 进程拆分 |
| `apps/web/` | **核心活跃** | React + Vite + Tailwind 前端工作台（深浅双主题、零外部字体 CDN） |
| `packages/core/` | **核心活跃** | 零依赖核心契约、环境变量 Fail-Fast 校验、赛道/实体纯度/Pre-TGE 判定、SOUL 完整性校验 |
| `packages/db/` | **核心活跃** | Node 内置 `node:sqlite` 双库（`intel.db` 情报库 + `app.db` 用户/推送库）WAL + FTS5 迁移与仓储 |
| `packages/tools/` | **核心活跃** | 无状态采集与判定工具：X/Web 抓取、聪明钱去水评分、成熟实体黑名单、Bio 防抖 |
| `packages/brain-runtime/` | **核心活跃** | AI 网关适配层（`stub` 离线桩 / `mastra` OpenAI 兼容多模型兜底）、分析师预抓取与活档案刷新 |
| `packages/brain-contract/` | **核心活跃** | 大脑输入输出契约定义 |
| `governance/` | **核心活跃** | 只读 Agent 行为规范（`soul/*.md` + `soul.sha256` 完整性校验） |
| `examples/` | **核心活跃** | 零密钥离线演示启动脚本（`minimal-offline-demo.mjs`） |
| `deploy/` | **部署参考** | `systemd`（Web/Worker 内存护栏模板）、Nginx/Caddy 与 Docker 参考配置 |
| `apps/bell-agent/` & `apps/extension/` | 独立可选 | 独立低内存推送代理与浏览器伴侣插件（物理隔离，主站运行不依赖） |
| `packages/mcp-server/` | 独立可选 | MCP 协议适配层（当前主站默认不对外暴露） |
| `apps/server/src/launchpad-radar/` / `radar/` / `wallet-radar/` | 默认暂停 | 独立老台巡检与实验性雷达模块（默认关闭以节省额度，代码保留可按环境变量恢复） |

更详细的进程分工、数据库表结构与七环节代码映射，请参阅 **[全局架构总览（docs/ARCHITECTURE_OVERVIEW.md）](docs/ARCHITECTURE_OVERVIEW.md)**。

---

## 完整自托管配置

1. 复制环境变量模板：
   ```bash
   cp .env.example .env
   ```
2. 按需填写 `.env`：
   - **离线/纯本地开发**：保持 `BRAIN_ENGINE=stub`、`LIVE_SENSORS_ENABLED=0`、`DELIVERY_DRY_RUN=1` 即可直接 `npm run build && node apps/server/dist/index.js`。
   - **生产部署（推荐 2GB+ Linux VPS，Web/Worker 双进程拆分）**：
     - 设置 `NODE_ENV=production`、`PUBLIC_APP_URL=https://your-domain.com`，并把所有 `change_me_*` 占位符替换为 32 位以上随机密钥（系统启动会 Fail-Fast 校验，占位符直接拒启）。
     - 设置 `BRAIN_ENGINE=mastra` 并配置任意 OpenAI 兼容接口（`AI_BASE_URL` + `AI_API_KEY` + `AI_MODEL_PRIMARY`）。
     - 按需配置 Telegram Bot（`OFFICIAL_TG_BOT_TOKEN`）或飞书 Webhook，并将 `DELIVERY_DRY_RUN=0`。
     - 参考 `deploy/reson.service`（`RESON_ROLE=web`）与 `deploy/reson-worker.service`（`RESON_ROLE=worker`）配置 `systemd` 内存护栏。

---

## 测试验证

```bash
# 纯离线核心回归（零密钥、零外网、零私有数据，覆盖七环节/安全/隐私/通知/分池）
npm run test:offline

# 全量构建检查
npm run build
```

---

## 开源声明与边界

- 本仓库为**个人开源项目**，按现状（AS-IS）提供代码与架构参考，**不承诺长期商业 SLA、实时工单支持或托管服务**。
- 本仓库**不包含**任何生产数据库、私有聪明钱/猎手名单、API 密钥或用户数据；自托管时请务必自行生成密钥并妥善保管 `.env`（已被 `.gitignore` 严格忽略）。
