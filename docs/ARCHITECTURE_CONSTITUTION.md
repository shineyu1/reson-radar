# Reson V2.1 全局总架构与主动式情报底座宪法（项目宪法 v3.1）

> **本文件为仓库内永久生效的最高架构宪法（`docs/ARCHITECTURE_CONSTITUTION.md`），与 Reson V2.1 现行代码及根目录 [AGENTS.md](../AGENTS.md) 完全对齐。**
> **对外唯一品牌名**：**Reson**（前端与对外可见文案严禁出现任何旧品牌名）。
> **战略定音（100% 专注 Web3 早期机会捕获与发射台异动监控）**：二级市场价格往往先于推特反应；唯独在 **Web3 早期未发币 / 未开盘新项目（水下建号、联创改简介、高纯度聪明钱悄悄关注、早期发射台冒头）** 与 **全链主流发射台新玩法首发** 领域，社交网络与协议先发探针才是全世界最早的一手发生地。
> **终局路线**：在 100% 复用同一套 **L0–L4 五层数据与认知底座** 与 **五层池 / 统一信号池 `signal_pool`** 的前提下，持续打磨本地与线上工作台（`:3480`）的信号纯度，并演进为把准备工作干到 90%、通过 **Action Inbox（行动预备匣）** 主动触达的 **Proactive Personal Agent**。

---

## 一、业界成熟框架对标（五大支柱）

| 业界参考框架 / 范式 | 核心机制 | 在 Reson 中的落点 |
| :--- | :--- | :--- |
| **1. LangChain `Ambient Agents` + `Agent Inbox`** | 事件触发（Event）+ 定时心跳（Heartbeat）驱动全天候巡航，通过 `Human-on-the-Loop` 把干到 90% 的活推进「行动预备匣」。 | **主动式 Personal Chief Agent + 三级行动阶梯（Auto-Do / Action Prep / Hard Gate）+ Action Inbox**。 |
| **2. Letta（MemGPT）· `Sleep-Time Compute`** | 拆为「后台驻场小 Agent 群（静默异步消化流数据）」与「顶层参谋 Agent」双速架构，推理成本直降 80%。 | **双速主从拓扑**：捕手/研判/巡检小 Agent 日常落库，Chief 轻装统筹与派单。 |
| **3. Zep / Graphiti · `Bi-Temporal Knowledge Graph`** | 区分原始事件流与实体事实，每条事实携带系统发现时间与现实生效/失效双时间轴。 | **L1 原始底账 + L2 双时效客观事实层**：旧状态打失效时间戳，保留完整轨迹。 |
| **4. CIA `ACH` + `Palantir Ontology`** | 数据库底层强制 **认知定性隔离（Epistemic Separation）**：已核验事实与待验证假设物理分表，杜绝 AI 自嗨幻觉（Bootstrapping Bias）。 | **L3 假设与研判隔离层**（`project_hypotheses`）：未经外部硬结果验证绝不转正。 |
| **5. LangChain `LangMem` + `LangGraph`** | 长期记忆严格拆分为 Episodic（情景）、Semantic（事实）与 Procedural（指令契约与个人偏好）。 | **L4 指令与画像层**（`watch_mandates` + `dynamic_signal_rules` + `Skills` + `play_profile_json`）。 |

---

## 二、L0–L4 五层数据与认知底座铁律（唯一数据标准）

> **数据分层第一铁律：严禁噪音落情报库，严禁 AI 猜测混充客观事实，严禁把主线程指令与底层事实数据混为一谈。**

```mermaid
flowchart TB
  STREAM["一手上游源 · 分频主动雷达(关注/言论/Bio) / 关键词搜新 / 69家13链发射台$0巡检与探针 / 多链与GitHub"]
  L0["L0 哨兵瞬时丢弃层 · 0-Token 拦截 GM/抽奖/情绪水贴/高软广/「多与水」降权"]
  L1["L1 原始证据底账层 · raw_events / endorsement_edges / scout_mentions / tracked_tweet_artifacts / launchpad_mode_events"]
  L2["L2 双时效客观事实层 · projects(五层池) / smart_accounts(五维底库) / project_milestones / signal_pool"]
  L3["L3 待验证假设隔离层 · project_hypotheses (水下蹲点/联创隐身/言论共振 · 14天外部硬验证)"]
  L4["L4 主线程指令与个人画像层 · watch_mandates + dynamic_signal_rules + governance/skills + user_project_states"]
  INBOX["Reson 工作台 + 主动式 Personal Chief Agent · 情报收件箱(已阅/重浮) + Action Inbox + 多渠道准点触达"]

  STREAM --> L0 -->|"有效实体/异动"| L1
  L1 --> L2
  L1 --> L3
  L3 -->|"外部硬验证兑现"| L2
  L4 -.->|"控制关注重心 · 排雷尺度 · 定向盯防"| L2 & L3
  L2 & L3 --> INBOX
  INBOX -.->|"站长指令 / 裁决反哺"| L4
```

| 层级 | 对应 `intel.db` / `app.db` 表与模块 | 存什么 / 扔什么（硬边界） |
| :--- | :--- | :--- |
| **L0 瞬时丢弃层** | `catcher-noise-gate.ts` · `project-maturity-policy.ts` · `pre-tge-purity-policy.ts` · `watcher-quality.ts` · `launchpad-radar/noise-funnel.ts` | **绝不落情报库**：日常 GM/GN、转发抽奖留钱包、纯情绪喊单、高软广度（`promo_score >= 0.75`）恰饭贴、超 36h 陈旧水贴、假冒官网社交链接、发射台常规代币推销噪音。 |
| **L1 原始证据层** | `raw_events` · `endorsement_edges` · `scout_mentions` · `tracked_tweet_artifacts` · `profile_changes` · `launchpad_mode_events` | **只增不改呈堂证供（Append-Only）**：谁在什么精确时间关注了谁、Bio 原文改了什么、原推说了什么（原生 `created_at`）、发射台结构探针捕获的 Diff。所有上层结论必须可追溯回本层。 |
| **L2 双时效事实层** | `projects`（含 `pool_tier`、`pool_level`、`pool_sub_tag`、`token_status`、`last_tweet_at`、`deep_research_json`）· `smart_accounts` · `project_milestones` · `project_team_members` · `signal_pool` · `project_state_transitions` | **经核验死事实**：主官号、独立真官网、规范公链、代币状态（`pre_tge` / `post_tge` / `unknown`）、真实参与成本四要素、仅带真日期或已正式开启窗口的里程碑、反串清洗与「多/水」降权后的聪明号实力分、统一信号池 `signal_pool`。 |
| **L3 水下蹲点悬案层** | `project_hypotheses`（`stealth_stakeout` / `founder_stealth_watch` / `scout_discourse_resonance`） | **后台小 AI 的高频蹲守缉拿令（宁缺毋滥）**：仅针对尚未亮出官网/窗口的水下强关注空白号、联创改简介隐身二创业、跨圈多人讨论暗流立单；一旦亮出官网/测试网/打新窗口立刻高优唤醒转正，14 天无动静自动撤单，**严禁靠 AI 自评或散户涨粉转正**。 |
| **L4 指令与画像层** | `watch_mandates` · `dynamic_signal_rules` · `agent_goals` · `agent_policies` · `governance/skills/*.md` · `app.db: user_project_states` / `users.play_profile_json` | **调度契约与个人工作态**：定向盯防单、站长口述沉淀的永久排雷 Skill、个人偏好画像，以及 `user_project_states`（`is_read`、`last_viewed_at`、追踪/已参与/待领状态）。 |

---

## 三、V2.1 五层池边界、活力 SSOT 与广域重捕循环

### 1. 五层池模型（SSOT：`apps/server/src/domain/pool-level-resolver.ts`）

| 层级（`pool_level`） | 对应 `pool_tier` / `pool_sub_tag` | 轮询频次 | 定位与归档边界 |
| :--- | :--- | :--- | :--- |
| **Level 4（追踪狙击池）** | `tracked` / `tracked_sniper` | **45 秒实时** | 100% 用户手动追踪专属池，**完全免疫自动静默归档**，官推进展实时沉淀与提醒。 |
| **Level 3（临战窗口池）** | `featured` 或 `observation` 含近 14d/进行中里程碑：`window_urgent_48h` / `window_14d` | **3 分钟（48h 内/进行中） / 15 分钟（14d 内）** | 存在进行中或即将开启的重要测试网/白名单/打新/TGE 节点，高优保鲜。 |
| **Level 2（精选活跃池）** | `featured`：`featured_hot`（S 级/升温） / `featured_steady` | **20 分钟 / 60 分钟** | 经研判核验的 S/A 级高优机会池；**统一 21 天静默归档阈值**（存在未来有效里程碑或近 21d 活跃社区/涨粉信号则免疫）。 |
| **Level 1（阶梯观察池）** | `observation`（及早期种子 `parked`）：`obs_step_3d` → `obs_step_7d` → `obs_step_14d` | **3 天 → 7 天 → 14 天阶梯降频** | B 级低频观察池（**不等于停更**）；按最近活跃距今自动阶梯降频；仅当连续 **>14 天三信号全静默** 时自动归档暂停轮询。 |
| **Level 0（广域归档态）** | `archived` / `wild` / `dropped`（`wild_ocean`） | **0 轮询** | 零删库、永久保留 `project_memory` 与历史前科；按冷却期与突破条件支持广域重捕回到 Level 1。 |

### 2. 活力判定与监控状态 SSOT（`project-vitality-policy.ts` + `project-monitoring-state.ts` + `lifecycle-revive.ts`）

1. **三信号活力评估**：任一维度近 14 天内有信号即判定活跃，绝不误归档：
   - **官推活跃（`tweet_active`）**：`last_tweet_at` 或 `tracked_tweet_artifacts` 近 14 天有原生官推。
   - **粉丝增长活跃（`follower_growth_active` · 分档判定）**：
     - 小基数翻倍档：较首见基数 `>= 3x` 且净增 `>= 30`；
     - **中大基数涨粉档**：较首见基数 `>= 1.5x` 且净增 `>= 500`；
     - 近 14 天快照档：近 14 天快照净增 `>= 30` 且增幅 `>= 25%`。
   - **社区/聪明钱活跃（`community_active`）**：近 14 天有聪明钱新增关注或推文提及。
2. **监控状态严格二分（item:264 权威语义，彻底杜绝把规则过滤误报为停更僵尸）**：
   - `tracked_realtime`：45 秒实时追踪；
   - `featured_active`：高优精选持续监控；
   - `observation_tiered`：B 级低频观察（展示 `3天/7天/14天巡检`，`is_truly_inactive = false`）；
   - **`archived_silent`（真实三信号停更归档）**：`isTrueSilenceZombie = true`（非终态黑名单且命中停更/静默原因），`is_truly_inactive = true`，`empty_feed_reason = 'archived_silent_paused'`，触发 `zombie_warning`，提示用户点「+追踪」立即解冻；
   - **`archived_filtered`（规则过滤归档）**：因已发币/非加密/纯 B2B/买号刷粉/仿盘诈骗等终态规则过滤而归档，**并非停更**，`is_truly_inactive = false`，`empty_feed_reason = 'archived_filtered_paused'`，**绝不触发停更僵尸告警**，直接展示真实过滤原因。
3. **三通道 0-Token 自动复活与广域重捕**：
   - **Channel A（粉丝显著增长）**：`reviveArchivedByFollowerSurgeOnce` 自动扫描非终态归档项目，满足涨粉分档即 0-Token 复活回 `observation`（`obs_step_3d`）；
   - **Channel B（聪明钱社区信号）**：聪明钱新增关注或推文重新提及触发 `reviveArchivedOnCommunitySignal`；
   - **Channel C（官推恢复 & 用户解冻）**：检测到近 14d 新官推触发 `reviveArchivedOnOfficialTweet`；用户点击「+追踪」触发 `unfreezeProjectOnUserTrack` 立即解冻并 0-Token 回填官推；
   - **广域突破重捕（`evaluateWildProjectRecapture`）**：新挂独立官网、退池后新增 `>= 2` 位 S/Pinned 聪明钱关注、或显著涨粉，均可穿透冷却期重回 Level 1（绝不修改既有评级，绝不自动晋升 Level 4）。

---

## 四、五维关注人成分底库 × 按角色分频主动雷达与「多/水」防噪降权

- **五维底库（`packages/tools/src/watcher-quality.ts`）**：围绕 `web3_purity`（0/1 确定性纯度）、`role_axis`、`chain_tags`、`play_tags`、`hygiene_tier` 与反串清洗构建 `0–100` 质量分；彻底剥离政媒/体育/泛娱乐/自嘲玩梗号的机构光环。
- **按角色分频主动雷达（`apps/server/src/agent-loop/radar-tier-allocator.ts`）**：
  - `elite_hunter`（配额 220，含 **60 席发射台猎手专属高频配额** `launchpad_snipe` / `ai_agent_meme`）：**2m 关注 / 90s 推文 / 30m Bio**；
  - `vc_ecosystem`（配额 220）：**6m 关注 / 60m 推文 / 60m Bio**；
  - `founder_builder`（配额 220）：**10m 关注 / 60m 推文 / 10m Bio**；
  - `probation_kol`（配额 80）：**45m 关注 / 45m 推文 / 60m Bio**；
  - `vault_only`：沉底底库（0 主动轮询，仅作背书查重参考）。
- **「多 / 水」防噪降权 SSOT（`classifyScoutNoiseRisk`）**：
  - **「多」（`wide_following`）**：普通猎手关注数 `> 2,500` 或广域角色（VC/官方/联创/Pinned）关注数 `> 7,500`；
  - **「水」（`high_noise_ratio` / `watery_hygiene` / `heavy_shill_promo`）**：样本 `>= 8` 且噪音率 `>= 0.65`、`hygiene_tier = 'watery'`、或平均软广分 `>= 0.65` / 喊单簇 `>= 3`；
  - 命中「多/水」高噪者一律降权为 **`effectiveResonanceWeight = 0`、`countsForResonance = false`**，并禁止占用发射台猎手专属高频配额。

---

## 五、收件箱、未开盘门禁、跨三池双药丸与 L1 抓新防误杀

1. **情报收件箱已阅 / 未读 / 重大催化重浮（`apps/server/src/domain/project-inbox-policy.ts`）**：
   - 基于 `app.db: user_project_states`（`is_read`、`last_viewed_at`）与 `unread_only=1` 参数，严格 0-Token 判定每条标的的已阅/未读态；
   - 仅当已阅之后出现真实重大催化（`project_state_transitions` 的 `rewake_triggered` / `pool_promotion` / `stage_unlock` / `milestone_reschedule` / `verdict_change`、`signal_pool` 的 `confirmed_actionable` / `security_alert`、或高权聪明钱新增背书）才重浮为未读；常规轮询更新 `projects.updated_at` 或 `routine_engagement` 绝不误重浮。
2. **0-Token 三态未开盘门禁（`packages/core/src/project-prelaunch.ts`）**：
   - `resolveProjectLaunchStage` 将项目确定性划分为 `pre_launch` / `live_operating` / `post_tge` 三态，`isProjectPreLaunch` 与 `pre_launch_only=1` 严格收口为 `=== 'pre_launch'`（并在 Presenter 透出可选 `launch_stage`），精准拦截已运营 Beta / 正在 Mint 发射 / 活跃运行里程碑与已发币成熟平台，零 LLM 消耗。
3. **跨三池三药丸快筛、V2.2 发射台纯度硬拦与 AI 结构化双字段落库（`entity-purity-guard.ts` + `personal-plans.ts` + `discover-quick-views.ts` + `v22-launchpad-purity-cleanup.ts`）**：
   - `DiscoverSectorSlug` 与顶部三药丸快捷视角统一注册 **「Meme 发射台（`meme_launchpad`）」**、**「BTC 生态（`btc_ecosystem`）」** 与 **「GameFi（`gamefi`）」**；
   - 在默认精选视图下跨 `featured + tracked + observation` 活跃三池呈现（严格排除 `archived`/`wild`/`dropped`/`parked`/`REJECT` 以及未核验 `0 AI` 占位卡，绝不修改 DB `pool_tier`），并通过 `quick_view_counts` 保证切换前后计数零跳变；
   - **V2.2 实体纯度与发射台结构化双字段铁律**：`intel.db: projects` 幂等落库 `entity_kind`（`protocol_or_product | personal_kol | content_or_media | single_meme_token | ended_no_path`）与 `is_independent_launchpad`（`1 | 0 | NULL`），面板与分类 SSOT 享有绝对优先权（`entity_kind != 'protocol_or_product'` 强制 `dropped/REJECT`；`is_independent_launchpad = 0` 硬拦截 `.fun`/`launch*`/文本反盖；`isThirdPartyLaunchpadHostUrl` 硬拦非官方主号的 `pump.fun`/`flap.sh` 等第三方宿主链接；启动幂等执行 `v22_launchpad_purity_cleanup_r1` 清洗存量脏数据并补派 `priority = 92` 研报任务）；
   - BTC 生态 SSOT 覆盖 L2/元协议（Ordinals、Runes、BRC-20、RGB++、Citrea、Babylon、BitVM2、Mezo、Stacks、Botanix、OP_NET、Arch 等），主链模糊时仅接受严格 BTC 原生短语，拒收泛多链钱包/Perp 提及。
4. **L1 抓新提速、Meme 发射台极速快车道、防误杀与只读反挖**：
   - **Meme 发射台首波豁免、高召回直通与极速快车道（`pre-tge-purity-policy.ts` + `project-maturity-policy.ts` + `launchpad-fast-lane.ts` + `v21-launchpad-wave1-bootstrap.ts`）**：低粉/30d 内新发射台自发平台币享 Pre-TGE 首波豁免、绝不误杀进 `archived/dropped`；强命名新台（`.fun`/`pad`/`launch`/`memepad`/`pump`）单活跃 Web3 关注即直通 `observation` 与 `meme_launchpad` 并获 `priority = 94`；启动幂等入池 21 位高价值审计/猎手/生态信源并回捞历史误杀发射台，水号与普通项目仍严守 `minScouts = 2`；
   - **防误杀与首抓落盘（`packages/brain-runtime/src/agents/analyst-prefetch.ts`）**：扩充 `WEB3_EVIDENCE_RE`（覆盖 `perpetuals`/`futures`/`leverage`/`orderbook`/`clob`/`amm`/`prediction markets`/`stablecoins` 等），避免极早期衍生品与预测市场项目被误杀；首抓即 0-Token 落盘 `projects.last_tweet_at` 与 `tracked_tweet_artifacts`（至多 3 条近期原生推文），彻底消除首抓空窗误判静默；
   - **可控关键词搜新（`launchpad-keyword-scout.ts`）**：纯 `TWITTERAPI_IO_KEY` 每 15 分钟控频扫描 3 组高纯度发射台词组，默认每轮上限 3 条入队，0 登录 0 封号风险；
   - **只读反挖猎手（`scripts/mine-launchpad-scouts.mjs`）**：强制 `{ readOnly: true }` 打开 `intel.db`，0 写库，输出候选早期发射台猎手交站长审阅；
   - **Wave 2 三大 `$0` 免费非 X 抢跑源（`wave2-free-radars.ts`）**：全部 0 付费 Key、不依赖 `fxtwitter`、默认随调度器开启并支持独立 env 关闭——① `ct_log_launchpad_radar`（30m，`CT_LOG_LAUNCHPAD_RADAR_ENABLED=0` 关闭，扫描 `crt.sh` 新签 `.fun`/`*pad.*` 证书并做 ≤32KB 首页语义提纯）；② `github_web3_radar`（90m，`GITHUB_WEB3_RADAR_ENABLED=0` 关闭，近 7d 发射台新仓发现 + `LAUNCHPAD_WATCHLIST` `github_org` 新仓入 `launchpad_mode_events` + 403/429 自动退避）；③ `chain_portal_launchpad_radar`（60m，`CHAIN_PORTAL_RADAR_ENABLED=0` 关闭，声明式监控 RISE / Starknet 等官方生态 Portal 差集入池且单源故障隔离）。

---

## 六、独立发射台监控板块与统一信号池 `signal_pool`

- **声明式清单 SSOT（`packages/core/src/launchpad-watchlist*.ts`）**：覆盖 **69 家发射台 × 13 条主流与新兴链**（含 `starknet`、`rise` 及 `solana`/`bsc`/`elysium`/`robinhood`/`base`/`ethereum`/`monad`/`xlayer`/`arc`/`hyperevm`/`megaeth`），按 `head` / `standard` 分级排序，不依赖第三方 TVL 排名；`noise-funnel.ts` 同步覆盖 C4 实证新模式/迁移/防狙击/TCG 金库/股票 Meme 词库。
- **双层低成本巡检引擎（`apps/server/src/launchpad-radar/`）**：
  - **Layer A（`$0` 官推串行巡检）**：每 1 分钟平滑巡检 9 个官推（400ms 间隔），经 `noise-funnel.ts` 过滤常规代币推销，仅保留发射台新模式/新机制/大更新；
  - **Layer B（头部结构探针）**：每 8 分钟对头部发射台执行结构探针（`flap_apps_api`、`four_template_api`、`four_config_api`、`gang_config_api`、`llms_txt`、`sitemap_xml`、`json_keys`、`github_releases`），捕获接口/模板/文档增量变化；
  - **统一入池**：所有有效事件落盘 `launchpad_mode_events` 并同步写入统一信号池 `signal_pool`，供 `GET /api/v1/launchpads`、`/events`、`/:id` 与前端独立板块 `LaunchpadsView` 消费。
- **目录边界铁律**：`apps/server/src/launchpad-radar/` 为现行 V2.1 独立发射台板块；`apps/server/src/radar/` 为 V1 遗留已停用模块，禁止新增或复挂。

---

## 七、全站十条永久红线与三级主动行动阶梯

### 全站十条永久红线
1. **严禁猜号造号**：任何采集源未抓到明确 `x.com/<handle>` 或 `@handle` 直接丢弃；严禁用域名、项目名硬猜 X 账号。
2. **严禁删库丢底账**：任何项目退场、过滤或静默一律归入软状态（`archived` / `wild` / `dropped`），永久保留首见前科与 `project_memory`，严禁 `DELETE` 业务主表。
3. **严禁假官网充数**：`x.com`、`twitter.com`、`t.me`、`discord.gg` 等社交链接一律禁止写入 `projects.website_url`。
4. **严禁旧推当新讯（36h 真时间锁）**：动态与推送只认推文原生发布时间 `created_at`，超 `36 小时` 老推不触发实时推送。
5. **严格区分停更与过滤**：`archived_silent` 与 `archived_filtered` 语义隔离，严禁把规则过滤归档的项目误报为停更僵尸。
6. **前台极简、后台全控与隐私脱敏**：普通/Free 视角严禁泄露 L3 私有 handle 与 48h 锁定项目详情；信源库、裁决与规则教导仅站长（Owner）可见。
7. **严禁 AI 左手批右手作业**：L3 假设晋升与第 5 关 RL 回测只认外部硬验证与跨圈社交战果共识（`Social Outcome Consensus`），严禁把 AI 自评当验证成功。
8. **聪明号反串验真与「多/水」降权**：自嘲玩梗简介剥离机构光环；关注过泛或高噪水号权重归零，不计入有效共振。
9. **成本中立与只读灵魂保护**：默认推荐公平对待零撸与资金参与项目；永久遵守 **Tier 3 Hard Gate**（绝不托管私钥、绝不代签交易、绝不修改只读 `governance/soul/*.md` 与 `soul.sha256`）。
10. **工程边界与本地先验**：单文件 `<= 400` 行、零外部字体 CDN、前后端目录物理隔离、对外唯一品牌 **Reson**；本地构建测试通过后再由发布人统一推送上线，私有实验分支切勿混入公有推送。

### 三级主动行动阶梯（`Human-on-the-Loop`）
- **Tier 1 · 全自动静默代劳（`Auto-Do`，0 打扰）**：派 `Deep Detective` 扒官网/Docs/GitHub/团队背景；0-Token 三通道复活与首抓落盘；提前拆好中文实操卡与日历闹钟；按站长排雷 Skill 自动清退脏盘。
- **Tier 2 · 90% 行动预备包（`Action Prep`，10 秒拍板）**：高确定性水下首盘、发射台新玩法异动与 48h 必做窗口推入收件箱与「行动匣」，附 `[+追踪]` / `[已阅]` / `[标反撸/噪音]` 一键操作。
- **Tier 3 · 资金与灵魂禁区（`Hard Gate`，100% 人工拍板）**：严禁托管主钱包私钥、严禁代签链上交易、严禁改动只读 `governance/soul/*.md`。

---

## 十、Wave 3 独立「新链信号灯」与发射台/公链三栏分桶 SSOT 契约

1. **新链发现与项目发现物理分层**：成熟公链官推（`@Enter_Elysium`/`@Starknet`/`@RobinhoodCrypto`/`@arc`/`@XLayerOfficial`/`@risechain`）在 `projects` 表继续保持降噪，绝不污染 Discover 卡片；独立「新链升温雷达」（`chain-opportunity-scoring.ts` + `chain-opportunity-radar.ts`）融合链上 TVL/链费脉冲、72h 同链新发射台/新项目扎堆与链级强催化三类 `$0` 免费信号，通过 `GET /api/v1/chains/opportunities` 暴露轻量信号灯契约，并在链升温时联动更新 `chain_rosters` / `chain_onchain_snapshots` / `signal_pool (source_type='chain_opportunity')` 与加速该链发射台评测。
2. **发射台 & 公链三栏 MECE 看板 SSOT（左成熟 / 中预告 / 右新发现）**：
   - `GET /api/v1/launchpads/board`（`packages/core/src/launchpad-board-policy.ts` + `apps/server/src/domain/launchpad-board.ts`）：融合活跃 `meme_launchpad` 项目与 69 台白名单（按 handle 去重），经 `isPersonalCommentaryOrNonProjectAccount` 强负向门禁剔除个人主播/点评/纯返佣号，严格 MECE 归入 `mature_live` / `upcoming_launch` / `newly_discovered` 三栏；并在 `GET /api/v1/projects?quick_view=meme_launchpad` 兼容透出 `launchpad_bucket`。
   - `GET /api/v1/chains/board`（`apps/server/src/domain/chain-board.ts`）：只读融合 `chain_rosters` + `listChainOpportunities` + 早期未上主网 L1/L2/AppChain 项目（绝不改写 `projects.pool_tier`），按 `slug`/`handle` 去重并严格 MECE 归入 `mature_active` / `upcoming_mainnet` / `newly_discovered` 三栏。
   - 启动幂等补跑 `v21_launchpad_placeholder_ai_backfill_r1` 限量 `maxPerBoot = 40` 为 `observation` 0-AI 占位真发射台派发 `priority = 90` 标准深研任务（老号改 Bio 复活检测已下线，保留其余 5 路抓新与基础创始人 Bio 监控）。

---

## 十一、V2.2 Inbox Zero 零重复看盘、4 类重大动态回弹与 GameFi RWA 门禁 SSOT

1. **零重复看盘 SSOT（不另建新表）**：在 `app.db: user_project_states` 幂等扩展 `last_seen_at` / `muted_at`（与旧 `is_read` / `last_viewed_at`、`/seen`、`/mark-seen` 100% 统一底层写入），在 `intel.db: projects` 幂等扩展 `last_material_update_at` / `material_update_reason_zh`。每条项目统一返回 `user_inbox_status`（`unread | resurfaced | seen | muted`）、`has_material_update`、`last_material_update_at`、`material_update_reason_zh` 与 `muted_at`；`muted` 永久忽略绝不自动回弹，仅人工 `action='unread'` 恢复。
2. **严格 4 类重大动态判定（`project-material-update.ts`）**：仅 (1) 新增/更新有效参与窗口 `project_milestones`、(2) 阶段/评级/融资跃迁、(3) 官网/文档从无到有上线、(4) 近 24h 新增 `>= 3` 位活跃非水核心聪明钱共振触发 `resurfaced`，严禁以当前时间伪造存量老项目时间戳，日常水推/Bio 微调/轮询 `updated_at`/+1~2 关注绝不误回弹。
3. **5 大顶排板块统一契约**：`GET /api/v1/projects` 与 `GET /api/v1/projects/heavyweights` 均支持 `inbox_mode=pending|all|seen|muted`（向后兼容 `unread_only=1`）并返回按当前板块筛选口径计算的零跳变 `inbox_counts: { pending, unread, resurfaced, seen, muted, all }`；新增 `POST /api/v1/projects/:handle/inbox` 与 `POST /api/v1/projects/inbox/batch`（单批上限 500）。
4. **GameFi RWA 强负向门禁（`packages/core/src/sector-gamefi.ts`）**：`classifyProjectSector` 对历史脏值 `sector_narrative='gamefi'` 不再直接短路放行，统一经过 `isGameFiSector` 强排除 RWA / 代币化美股与商品 / 手续费回购平台（如 `ChipWorks` / `BasedNouns`），同时保留全部真实可玩链游。

---

## 十二、V2.3 三大系统模块 SSOT（实体主数据与创始人归并 · 空壳档案自愈 · 信号降噪与融资筛选对齐）

1. **实体主数据与创始人自动归并层（`wave23-migrations.ts` + `entity-purity-guard.ts` + `founder-entity-binding.ts` + `v23-entity-ssot-cleanup.ts`）**：
   - `intel.db: projects` 幂等新增 `affiliated_project_handle TEXT NOT NULL DEFAULT ''` 与索引 `idx_projects_affiliated_project_handle`；`entity_kind` 完整扩展为 7 态：`protocol_or_product | founder_personal | personal_kol | content_or_media | single_meme_token | ended_no_path | synthetic_placeholder`。
   - 合成假占位硬拦截 `isSyntheticPlaceholderHandle`（涵盖 `*_native_launchpad*` / `*_native_dex*` / `*_placeholder*` / `*_seed_stub*` / `*_ecosystem_slot*` 与 AI 明文占位判定、0 粉无档案无官网空壳）在 `IntelWriteGate`、`analyst-pod2-guards` 与所有历史回捞脚本（R1/R2/R3/V22）双层加锁，直接落 `dropped/REJECT` 永不复活。
   - 创始人个人号三路确定性归并（AI 结构化 `founder_personal` + `affiliated_project_handle`、Bio/简介显式 `@official`、共享独立根域名）：自动落 `founder_personal + dropped/REJECT`（保留 `display_name`/`followers`/`profile_json`），补齐正主缺失官网、写入 `project_team_members`，若正主仍处空壳模板态立即去重派发 `priority=94` 深研任务；`GET /api/v1/projects/:handle` 索引 O(logN) 透出 `affiliated_founders`。
   - 发射台看板合并 `LAUNCHPAD_WATCHLIST` 时同步回填 `projects` 真实粉丝/头像/简介（根治 `Nad.fun` 等已归档头部台 0 粉僵尸卡），`v23_entity_ssot_cleanup_r1` 一键幂等清理残废静态种子、合成占位、历史创始人重复号与内部脚本污染信号。
2. **AI 空壳档案自愈管道（`isGenericTemplateProfile` + `profile-template-self-heal.ts` + `analyst-correlation.ts`）**：
   - 统一 `isGenericTemplateProfile` SSOT 识别活跃池通用模板/0-AI 占位项目；调度器 `profile_template_self_heal`（30m，`PROFILE_SELF_HEAL_ENABLED=0` 可关，启动幂等首波）按 `tracked > featured > observation` → 绑定创始人/聪明钱数 → `signal_score` 排序，每轮限量 `cap=20` 去重派发深研（`priority=94/88`）；深研阶段自动将 `affiliated_founders` 零外部请求注入 AI 上下文。
3. **Inbox Zero 信号降噪与融资项目统一筛选对齐（`material-update-hygiene.ts` + `project-transition-repo.ts` + `project-material-update.ts` + `project-inbox-policy.ts` + `heavyweights-presenter.ts`）**：
   - 写时与读时双层拦截 `INTERNAL_SYSTEM_ACTORS_RE` 与内部脚本文案（如 `Wave1 新发射台首波豁免`），严禁内部状态迁移成为 `material_update_reason_zh`；`formatMaterialUpdateReasonZh(raw, 40)` 禁止在 `YYYY-MM-DD` 日期或数字中间硬截断。
   - 严格收紧亮标：`unread` 恒为 `has_material_update=false`，仅看过后且 `last_material_update_at > seen_at` 且处于**近 7 天新鲜窗口**内的真实重大动态才触发 `resurfaced` 与 `has_material_update=true`。
   - `GET /api/v1/projects/heavyweights` 与 `GET /api/v1/projects` 统一对齐 `sort=recommended|heating|latest`（兼容旧别名）、`inbox_mode` + `inbox_counts`、`pre_launch_only=1`、`chain`/`ecosystem`、`time_window=all|24h|3d|7d`、顶层 `today_new_count` / `today_active_count` 及单条时间分组与收件箱字段。
