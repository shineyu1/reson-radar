# Reson V2.1 Deployment & Operations Guide

> Zero-secret deployment guide covering local Windows development, Docker Compose on Linux VPS, and bare-metal `systemd` operations (`/opt/reson` + `reson.service`).

## 1. Prerequisites

- **Node.js `>= 22.0.0`** (required for native `node:sqlite`, WAL mode, and FTS5).
- **Reverse Proxy with TLS** (Nginx, Caddy, or Cloudflare Tunnel) forwarding public HTTPS traffic to `127.0.0.1:3480`.
- **LLM Endpoint**: OpenAI-compatible `/v1` API (`AI_BASE_URL`) supporting tool calling and `image_url` vision (any VPS-reachable or local OpenAI-compatible provider).
- **Billing (Production)**: Self-hosted crypto payment gateway (`PAYMENT_PROVIDER=gmpay` or `bepusdt`) reachable via `GMPAY_BASE_URL` or `BEPUSDT_BASE_URL` (`BEPUSDT_MOCK_MODE=0` enforced in production).

---

## 2. Fail-Fast `.env` Configuration Checklist

Copy `.env.example` to `.env` (`.gitignore` blocks `.env` from ever being committed):

```bash
cp .env.example .env
chmod 600 .env
```

When `NODE_ENV=production`, `packages/core/src/env.ts` enforces **Fail-Fast / Fail-Closed** validation and refuses to boot if any required secret is empty or starts with `change_me` / `your_` / `placeholder`:

| Variable | Production Requirement | Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Enables Fail-Fast env guard + `SOUL.md` SHA-256 boot check |
| `PUBLIC_APP_URL` | `https://your-domain.com` | Localhost / `127.0.0.1` rejected in production |
| `TRUST_PROXY` | `1` | Required behind Nginx/Caddy/Cloudflare for client IP rate-limiting |
| `ADMIN_API_TOKEN` | `>=32` random chars | Required for `/api/v1/admin/*` (`127.0.0.1` is NEVER trusted) |
| `INTERNAL_INGEST_TOKEN` | `>=32` random chars | Required for `POST /api/v1/internal/bell-event` |
| `AUTH_SESSION_SALT` | `>=32` random chars | Session & OTP HMAC salt |
| `BRAIN_ENGINE` | `mastra` | Uses `@reson/brain-runtime` (`stub` for offline CI tests) |
| `AI_BASE_URL` | OpenAI-compatible `/v1` URL | 1-line switchable between local or external OpenAI-compatible provider |
| `AI_API_KEY` | Non-placeholder API key | Required when `NODE_ENV=production` and `BRAIN_ENGINE=mastra` |
| `AI_MODEL_PRIMARY` / `AI_MODEL_FAST` / `AI_MODEL_VISION` | e.g. `group/group` | Plus comma-separated `AI_MODEL_FALLBACKS` |
| `OFFICIAL_TG_BOT_USERNAME` | Real bot username | Fake/placeholder bot usernames are rejected at startup |
| `OFFICIAL_TG_BOT_TOKEN` & `OFFICIAL_TG_WEBHOOK_SECRET` | Real bot secrets | External user delivery & 1-click Deep Link binding |
| `FEISHU_BOSS_WEBHOOK_URL` & `FEISHU_BOSS_SIGNING_SECRET` | `https://open.feishu.cn/...` | Internal Boss-only governance channel (issues, skill diffs, rollback) |
| `PAYMENT_PROVIDER` / `GMPAY_*` / `BEPUSDT_*` | Live gateway secrets | `BEPUSDT_MOCK_MODE=0` is strictly enforced in production |
| `EMAIL_OTP_MODE` | `resend` or `smtp` | `dev_console` and `RETURN_PLAINTEXT_OTP=1` are rejected in production |

---

## 3. V2.1 Runtime Switches & Data-Source Environment Variables

> **Zero-Secret Rule**: Never commit real API keys, tokens, proxy credentials, or private server IPs into `.env.example` or docs.

| Variable / Switch | Default | Scope & Behavior |
| :--- | :--- | :--- |
| `LIVE_SENSORS_ENABLED` | Auto (`1` in non-test file DB; `0` in `test` / `:memory:`) | Master switch for live sensor ingestion, active radar loops, and `$0` launchpad patrols (`0`/`false`/`off` disables cleanly). |
| `RESON_ROLE` | `all` (single process) / `web` + `worker` (production split) | `web` is the HTTP tier (0 scheduler jobs; heavy multi-endpoint SWR warm loop is **OFF by default** — only the chunked Discover universe warm runs at boot). `worker` runs all background jobs + DB repairs/external cache refresh. |
| `RESON_WEB_WARMUP_ENABLED` | `0` (`=== '1'` opt-in) | Explicit opt-in for the old periodic `warmWebReadSnapshots` loop in `RESON_ROLE=web`. Keep `0` on memory-constrained VPS: it precomputes ~30 list views + 16 warroom details and was the main OOM/event-loop-lag driver (removed as default 2026-12-17). |
| `FX_API_BASE` | `https://api.fxtwitter.com` | Primary `$0` public X mirror base URL used by `XFetcher`, observation backfill, and `launchpad_official_x_patrol`. |
| `PROXY_POOL_URLS` | Empty | Optional comma-separated outbound proxy URLs for multi-source failover (keep real credentials only in local/VPS `.env`). |
| `TWITTERAPI_IO_KEY` | Empty | Optional read-only `twitterapi.io` API key for `launchpad_keyword_scout` and X search fallback (0 X login / 0 cookie risk). |
| `LAUNCHPAD_KEYWORD_SCOUT_ENABLED` | Enabled when `TWITTERAPI_IO_KEY` is set & live sensors active | Set `0` to explicitly disable the 15-minute `launchpad_keyword_scout` job. |
| `LAUNCHPAD_KEYWORD_SCOUT_QUERIES` | 3 built-in high-purity launchpad queries | Optional `||`-delimited custom X `advanced_search` query strings for `launchpad_keyword_scout`. |
| `LAUNCHPAD_KEYWORD_SCOUT_MAX_PER_TICK` | `3` (clamped `1..10`) | Maximum new launchpad candidates enqueued per 15-minute tick (default priority `74`). |
| `USER_DAILY_DIGEST_ENABLED` | Enabled (`!== '0'`) | Controls the 15-minute `user_daily_digest` scheduler job for user daily summaries. Set `0` to disable. |
| `FEATURED_PICK_ALERTS_ENABLED` | Enabled (`!== '0'`) | Controls the 5-minute `featured_project_pick_alerts` worker job that detects newly featured S/A projects (`projects.featured_at`), dedups each project once (`featured_pick_log`), caps at 3 announcements per UTC+8 day, and enqueues `featured_pick` only for users who explicitly enabled `featured_project_alert` (default OFF). Set `0` to disable. |
| `OWNER_DAILY_BRIEF_ENABLED` | Enabled (`!== '0'` when sensors active) | Controls the Owner daily brief scheduler job. Set `0` to disable. |
| `ZERO_CHAIN_DEPLOY_ALERT_ENABLED` | Enabled (`!== '0'`) | **Ops-only** kill switch for Zero mainnet (33002) whitelisted contract deploy Feishu alerts (`zero_chain_contract_deploy_watch`). Set `0` to stop outbound ops alerts while scanning/records continue. This is NOT a user tracking alert. |
| `TG_GROUP_BROADCAST_ENABLED` | Enabled (`!== '0'`) | Kill switch for the public Telegram group broadcaster (`runTgGroupBroadcastTick` + worker 2-minute timer). Set `0` to stop public group broadcasts; personal tracked-project alerts are unaffected. |
| `DELIVERY_CREDENTIAL_KEY` | Empty (plaintext legacy mode) | Optional at-rest encryption key for sensitive `user_delivery_channels.config_json` fields (Feishu `webhook_url` / signing `secret`, custom Telegram `bot_token`). Derives an AES-256-GCM key via SHA-256; empty keeps existing plaintext behavior; once set, the worker boot runs an idempotent one-way encryption migration and API responses only ever return masks. Keep it stable — rotating it makes existing ciphertext unreadable. |
| `AI_RETRANSLATE_ENABLED` | Disabled (`=== '1'` opt-in) | Opt-in switch for the background `signal-pipeline` retranslate worker (off by default to save LLM tokens). |
| `AI_DEV_RADAR_ENABLED` | Disabled (`=== '1'` opt-in) | Opt-in switch for AI-driven dev/ecosystem radar jobs (off by default to keep background token burn minimal). |
| `lab_enabled` (`site_feature_flags`) | `0` (DB flag in `app.db`) | Runtime feature flag toggling experimental Lab UI/routes via Admin API; can be overridden via `LAB_ENABLED` or `LAUNCHPAD_LAB_ENABLED` (`1`/`true`/`0`/`false`). |

### 3.1 用户追踪提醒 vs 站长/运维通知（边界说明）

- **用户级追踪提醒（唯一外发承诺）**：`delivery_outbox` 在入队前强制经过 `isExplicitlyTrackedByUserForPush` 硬闸（仅 `tracking / participated / claimable` 且未静音的手动追踪项目），通道偏好、免打扰、每日上限均由各用户自己的 `user_delivery_channels` 控制。2026-12-17 起：`web_browser`「网页桌面弹窗」渠道已下线（接口不再暴露/新建，停止新派发，历史数据保留）；`mainnet_launch_alert`「新链开闸提醒」派发已停用（`user_chain_launch_alerts` 状态与链就绪快照仍保留，但不再发送任何提醒）；通知渠道仅保留飞书群 Webhook 与 Telegram（官方 Bot / 自带 Bot）。2026-12-18 新增窄口子：`alert_prefs.featured_project_alert`（默认关闭）开启且已绑定飞书/TG 渠道的用户，可收到少量「项目精选」`featured_pick` 提醒（新入选精选的 S/A 项目，每项目全局仅一次，每日上限 3 条，不要求追踪；未开启偏好/未绑渠道的用户永不收到）。同日起未绑定渠道的用户也可在「通知设置」里保存提醒规则（写入 `app.db: user_delivery_pref_defaults` 用户级默认偏好，由 `PATCH /api/v1/delivery/preferences` 校验并落库，`GET /api/v1/delivery/channels` / `GET /api/v1/delivery/preferences` 回显）；该用户之后首次绑定官方 TG Bot / 自带 Bot / 飞书群时，新渠道继承这些默认值（含 `featured_project_alert`、免打扰、每日摘要），未绑渠道期间不产生任何推送。
- **站长/运维通知（不属于用户追踪提醒，不受用户通知设置影响）**：`owner_daily_brief`（站长每日晨报）、`zero_chain_contract_deploy_watch`（Zero 白名单新合约部署告警，`ZERO_CHAIN_DEPLOY_ALERT_ENABLED` 控制）、`boss-feishu-notifier`（治理/审批/告警）、`tunnel-watchdog`（隧道健康）统一归为站长运维通道，只发给站长/Boss 飞书。
- **公开群播报**：`tg-group-broadcaster` 向公开 Telegram 群发送新盘/精选内容（`TG_GROUP_BROADCAST_ENABLED=0` 可整体关闭），不属于个人追踪提醒。
- **Telegram 套餐策略**：官方 Bot 一键绑定（`telegram_official` 平台托管通道）对所有套餐开放且**不占自定义通道配额**；飞书群 Webhook 与自带 Bot Token 仍为 Pro 专属（`max_custom_channels` 只统计自定义通道）。

---

## 4. Local Startup

```bash
# Install dependencies, build workspaces, and launch offline demo (zero API keys)
npm ci
npm run build
npm run demo:offline

# Or start full server with your own .env
node apps/server/dist/index.js
```

Verify health in another terminal:

```bash
node scripts/health-check.mjs
```

---

## 5. Linux VPS Deployment — Docker Compose (Recommended)

1. Provision `/opt/reson` with the repository, `.env`, persistent `data/` (`app.db` + `intel.db`), and `governance/`.
2. Launch with Docker Compose (volume-mounts `./data` and `./governance`, binds `127.0.0.1:3480`):

```bash
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps
```

3. Verify inside or outside the container:

```bash
node scripts/health-check.mjs --url=http://127.0.0.1:3480
```

4. Front with Caddy or Nginx (example Caddyfile):

```caddy
reson.example.com {
  reverse_proxy 127.0.0.1:3480
}
```

---

## 6. Linux VPS Deployment — Bare-Metal `systemd` (`reson.service`)

```bash
# Provision /opt/reson with repository, .env, persistent data/ and governance/
sudo -u ubuntu npm ci --no-audit --no-fund
sudo -u ubuntu npm run build --workspaces --if-present
sudo cp deploy/reson.service /etc/systemd/system/reson.service
sudo systemctl daemon-reload
sudo systemctl enable --now reson.service
sudo journalctl -u reson.service -f
```

- **Web/Worker Memory & Event-Loop Guard (2026-12-17 OOM fix)**: `deploy/reson.service` keeps `NODE_OPTIONS=--max-old-space-size=384` as V8 guardrail and adds systemd `MemoryHigh=640M` / `MemoryMax=800M` so the 2GB VPS host and `reson-worker.service` (`MemoryMax=768M`) are never starved. Do **not** raise `--max-old-space-size` alone to mask OOM: root fixes are (1) `RESON_ROLE=web` no longer runs the heavy multi-endpoint warm loop (`RESON_WEB_WARMUP_ENABLED=0` default; only chunked Discover universe warm), (2) `read-cache` is LRU + estimated-byte budgeted (160 entries / 64MB) with cross-process refresh throttled (`30s`), (3) heavy loaders no longer full-scan `follower_snapshots` (540K rows) / parked-project `endorsement_edges`, (4) web process no longer triggers external DeFiLlama/onchain-flow network refreshes or disk-cache writes (`worker` owns those, web re-reads disk cache). Apply the unit change with `sudo cp deploy/reson.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl restart reson.service` (deploy script does this automatically).
- **Observe**: `journalctl -u reson.service | grep event_loop_lag` should show no 10s+ stalls and `systemctl status reson.service` memory should stay well below `MemoryHigh`. If ever needed, temporary `RESON_WEB_WARMUP_ENABLED=1` restores the old warm loop for debugging only.

---

## 7. Operations, Backups & Governance Safety

- **Health Check Exit Codes**: `node scripts/health-check.mjs` (default `--timeout=30000` to avoid cold-start false timeouts on `brain-health`) exits `0` when `/api/v1/health`, `/api/v1/admin/scheduler-health`, and `/api/v1/admin/ai-company/brain-health` (including `SOUL.md` SHA-256 integrity) are healthy, and `1` otherwise.
- **VPS Code Update**: Pull latest commits, run `npm ci --no-audit --no-fund && npm run build`, restart `reson.service` and `reson-worker.service` (preserving `/opt/reson/data/*` and `.env`), and verify with `node scripts/health-check.mjs --timeout=30000`.
- **Immutable `SOUL.md` Guard**: Never edit `governance/soul/{chief,analyst,patrol}.md` without regenerating `governance/soul/soul.sha256`. On production boot, tampered SOUL files halt startup immediately.
- **Skills Evolution & 1-Click Rollback**: All `governance/skills/**/*.md` patches pass `skills_lint`, archive snapshots in `governance/skills/.versions/`, and push line Diffs to the private Feishu Boss webhook. Roll back any patch via Admin Console (`/?tab=admin`) or `POST /api/v1/admin/ai-company/skills/:skillPath/rollback`.
- **SQLite WAL Backups**: The built-in scheduler runs hourly `PRAGMA wal_checkpoint(TRUNCATE)`. For off-box backups, use SQLite's online backup command (`sqlite3 data/app.db ".backup '/backups/app.db'"` and same for `intel.db`) rather than raw `cp` while writing.
- **Standalone Bell Agent**: Run `apps/bell-agent` on a separate low-RAM host/WSL node (`about:blank` + `sw.js`), posting signed events to `POST https://your-domain.com/api/v1/internal/bell-event` with `X-Internal-Token: <INTERNAL_INGEST_TOKEN>`.
