/**
 * Human-friendly Chinese / English display labels for internal scheduler jobs,
 * AI agent task types, roles, and execution statuses.
 * Underlying backend identifiers remain unchanged in English.
 */

export interface LabelMeta {
  zh: string;
  en: string;
  descZh?: string;
  descEn?: string;
}

export const SCHEDULER_JOB_LABELS: Record<string, LabelMeta> = {
  outbox_deliver: {
    zh: '消息推送发件箱',
    en: 'Outbox Delivery',
    descZh: '将就绪情报与提醒投递到 Telegram / 推送通道',
    descEn: 'Deliver queued alerts and reminders to Telegram/webhooks',
  },
  billing_reconciler: {
    zh: '支付订单自动对账',
    en: 'Billing Reconciler',
    descZh: '每 15 秒核对 USDT 收款状态并自动开通会员',
    descEn: 'Reconcile USDT payment status every 15s',
  },
  wal_checkpoint: {
    zh: '数据库日志归档',
    en: 'SQLite WAL Checkpoint',
    descZh: '每小时整理本地数据库写入日志，保持读写顺畅',
    descEn: 'Hourly SQLite WAL checkpoint',
  },
  milestone_alarm_tick: {
    zh: '关键节点闹钟巡检',
    en: 'Milestone Alarm Tick',
    descZh: '每 30 秒检查申领、上线与截止倒计时提醒',
    descEn: 'Check claim/launch/DDL alarms every 30s',
  },
  dynamic_chain_patrol: {
    zh: '多链生态定期巡检',
    en: 'Dynamic Chain Patrol',
    descZh: '按各公链热度自动巡检生态新项目',
    descEn: 'Patrol registered chains by heat tier',
  },
  pool_3tier_poll: {
    zh: '三档项目池分层巡检',
    en: '3-Tier Pool Poll',
    descZh: '定时刷新精选、追踪、观察三档池子动态数据',
    descEn: 'Refresh featured/tracked/observation pool metrics',
  },
  compounding_moat: {
    zh: '情报图谱复利沉淀',
    en: 'Compounding Graph Moat',
    descZh: '整理创始人履历、聪明号背书与喊单团伙关联',
    descEn: 'Consolidate founder, endorsement & shill graphs',
  },
  day27_monthly_receipt: {
    zh: '会员月度战绩回执',
    en: 'Monthly Member Receipt',
    descZh: '定期向付费会员汇总当月捕获战绩回执',
    descEn: 'Generate monthly verified alpha receipts',
  },
  soul_integrity_check: {
    zh: '系统核心规则自检',
    en: 'SOUL Integrity Check',
    descZh: '每 30 分钟校验 AI 安全底线与核心配置文件',
    descEn: 'Verify governance & SOUL integrity every 30m',
  },
  chief_review: {
    zh: 'AI 总监定时复盘',
    en: 'AI Chief Review',
    descZh: '每 2 小时复审候选项目并晋级精选池',
    descEn: 'Review candidates and promote top picks every 2h',
  },
  analyst_task_worker: {
    zh: 'AI 分析师工单执行',
    en: 'AI Analyst Worker',
    descZh: '每 20 秒 4 路并行研判排队项目（高优线索优先占位）',
    descEn: 'Process queued analyst tasks 4-way in parallel every 20s',
  },
  live_sensor_ingest: {
    zh: '公开电报频道抓取',
    en: 'Public Telegram Ingest',
    descZh: '每 10 分钟免密钥抓取公开加密情报频道',
    descEn: 'Keyless scrape of public Telegram intel channels',
  },
  founder_team_enrich: {
    zh: '创始人与团队背景补全',
    en: 'Founder & Team Enrich',
    descZh: '每 15 分钟补充项目团队成员与过往履历',
    descEn: 'Enrich project founder & team history',
  },
  goal_wakeup_worker: {
    zh: '目标唤醒与自动自愈',
    en: 'Goal Wakeup & Self-Heal',
    descZh: '每 2 分钟执行漏翻补译、预告跟进与 B 级唤醒',
    descEn: 'Run retranslate retries, teaser followups & wakeups',
  },
  proactive_hunter: {
    zh: 'AI 主动猎手巡逻',
    en: 'Proactive Hunter',
    descZh: '每 30 分钟主动挖掘早期异动与关联爆发标的',
    descEn: 'Proactively hunt nascent momentum & cascades',
  },
  smart_follow_delta_sync: {
    zh: '路线一：聪明号关注增量同步',
    en: 'Route 1: Smart Follow Delta Sync',
    descZh: '每 5 分钟免费镜像轮询，捕捉聪明号刚关注的新项目',
    descEn: 'Zero-key 5m rolling poll for live follow deltas',
  },
  scout_launchpad_scan: {
    zh: '路线二：猎手与打新平台推文扫描',
    en: 'Route 2: Scout & Launchpad Scan',
    descZh: '每 3 分钟扫描推文入全文索引并识别抱团喊单',
    descEn: '3m scout tweet indexing + 60m shill-burst radar',
  },
  founder_bio_watch: {
    zh: '路线三：创始人简介变更监控',
    en: 'Route 3: Founder Bio-Diff Watch',
    descZh: '每 5 分钟比对简介变化并交 AI 识别隐秘新项目',
    descEn: '5m zero-token bio diff + AI semantic classifier',
  },
  defillama_new_protocols: {
    zh: '路线四：新协议 / RootData 融资与新链入册',
    en: 'Route 4: DeFiLlama & RootData Raises',
    descZh: '每 3 小时抓取新协议、实时融资并自动扩容新链',
    descEn: '3h DeFiLlama protocols + RootData raises + chain auto-seed',
  },
  farcaster_dev_radar: {
    zh: '路线五 A：Farcaster 新建频道雷达',
    en: 'Route 5A: Farcaster Channel Radar',
    descZh: '每 2 小时扫描 Farcaster 开发者新建项目频道',
    descEn: '2h scan of newly created Farcaster builder channels',
  },
  github_web3_radar: {
    zh: '路线五 B：GitHub Web3 新仓雷达',
    en: 'Route 5B: GitHub Web3 Repo Radar',
    descZh: '每 6 小时捕捉近期高星早期 Web3 开源项目',
    descEn: '6h scan of nascent Web3/DeFi/ZK GitHub repos',
  },
  owner_daily_brief: {
    zh: '站长每日晨报推送',
    en: 'Owner Daily Brief',
    descZh: '每天北京时间 09:00 发送 30 秒极简运行晨报',
    descEn: 'Send 30s owner daily brief at 09:00 UTC+8',
  },
  active_memory_outcome_review: {
    zh: '记忆复盘与沉默项目归档',
    en: 'Active Memory Outcome Review',
    descZh: '每 6 小时归档长期停滞标的、筛选历史战绩候选',
    descEn: 'Archive >45d inactive projects & surface win leads',
  },
  rl_reward_backtest: {
    zh: '强化学习奖励回测与信噪比统计',
    en: 'RL Reward Backtest & Route ROI',
    descZh: '每 4 小时回测 7天/30天真实命中率、执行超时假设止损并更新路线 ROI',
    descEn: '4h objective 7d/30d reward backtest, stop-loss & route ROI',
  },
  rl_approval_proposer: {
    zh: '站长审批提案自动生成',
    en: 'Owner Approval Proposer',
    descZh: '每 6 小时扫描新热链、高胜率猎手与战绩案例，推送 Telegram 一键审批单',
    descEn: '6h scan for hot chains, top hunters & win leads -> TG 1-click approval',
  },
  profile_avatar_hydrator: {
    zh: '头像与基础资料补全',
    en: 'Profile & Avatar Hydrator',
    descZh: '定期免费补全缺失头像、粉丝数、建号时间与初始评分',
    descEn: 'Periodic keyless backfill of missing avatars, followers & account age',
  },
  old_project_rewake_scanner: {
    zh: '老项目二次觉醒巡检',
    en: 'Old Project Re-Awakening Scanner',
    descZh: '定期巡检沉寂与白名单协议，捕捉发币/新季重启信号',
    descEn: 'Scan dormant & whitelisted protocols for fresh season/TGE revivals',
  },
  user_daily_digest: {
    zh: '用户每日定时小结',
    en: 'User Daily Digest',
    descZh: '按用户自选时间汇总追踪项目今日 DDL、明日预告与变动（无更新不发）',
    descEn: 'Send scheduled personal daily digest of tracked DDLs & updates',
  },
  campaign_state_sync: {
    zh: '多阶段活动状态提炼',
    en: 'Campaign State Sync',
    descZh: '自动提炼项目当前阶段、条件/日期里程碑与精简变动流',
    descEn: 'Distill multi-stage campaign phases, milestones & concise update feed',
  },
  living_dossier_refresh: {
    zh: '活档案玩法与节点自动刷新',
    en: 'Living Dossier Auto-Refresh',
    descZh: '每 30 分钟结合最新官推自动刷新玩法要点、过期节点与风控标签',
    descEn: 'Auto-refresh playbook, expired milestones & risk badges every 30m',
  },
  deep_detective_batch: {
    zh: 'S/A 四维侦探自动深挖',
    en: 'S/A 4D Deep Detective Batch',
    descZh: '每小时自动核验 S/A 标的官网文档、DeFiLlama TVL、团队溯源与反 PUA 风险',
    descEn: 'Hourly 4D audit of docs, DeFiLlama TVL, team trace & anti-PUA risk',
  },
};

export const TASK_TYPE_LABELS: Record<string, { zh: string; en: string }> = {
  follow_delta_live_discovery: { zh: '聪明号新关注发现', en: 'Follow-Delta Discovery' },
  scout_tweet_discovery: { zh: '猎手推文提及发现', en: 'Scout Tweet Discovery' },
  founder_bio_ai_cascade: { zh: '创始人简介新项目联动', en: 'Founder Bio Cascade' },
  founder_bio_cascade: { zh: '创始人简介新项目联动', en: 'Founder Bio Cascade' },
  defillama_new_protocol: { zh: 'DeFiLlama 新协议研判', en: 'DeFiLlama New Protocol' },
  defillama_raise_discovery: { zh: 'RootData 融资项目研判', en: 'RootData Raise Review' },
  farcaster_dev_discovery: { zh: 'Farcaster 新频道研判', en: 'Farcaster Channel Review' },
  github_new_repo_discovery: { zh: 'GitHub 新仓项目研判', en: 'GitHub Repo Review' },
  fast_lane_deep: { zh: '实时信号深度复核', en: 'Fast-Lane Deep Review' },
  chain_patrol: { zh: '公链生态巡检', en: 'Chain Patrol' },
  chief_review: { zh: 'AI 总监复盘晋级', en: 'Chief Review' },
  manual_analyze: { zh: '手动触发深度研判', en: 'Manual Deep Analysis' },
  deep_analyze: { zh: '项目深度尽调', en: 'Deep Analysis' },
  proactive_discovery: { zh: '主动猎手发现', en: 'Proactive Discovery' },
  grade_b_wake: { zh: 'B 级潜力唤醒复查', en: 'Grade-B Wakeup' },
  retranslate_retry: { zh: '漏翻情报自动补译', en: 'Retranslate Retry' },
  teaser_followup: { zh: '纯预告跟进蹲守', en: 'Teaser Follow-Up' },
  outcome_review: { zh: '结果复盘归档', en: 'Outcome Review' },
};

const ROLE_LABELS: Record<string, { zh: string; en: string }> = {
  analyst: { zh: 'AI 分析师', en: 'Analyst' },
  chief: { zh: 'AI 总监', en: 'Chief' },
  patrol: { zh: '生态巡逻员', en: 'Patrol' },
  hunter: { zh: '主动猎手', en: 'Hunter' },
  fast_lane: { zh: '实时信号通道', en: 'Fast Lane' },
  signal_pipeline: { zh: '信号流水线', en: 'Signal Pipeline' },
  scheduler: { zh: '任务调度器', en: 'Scheduler' },
  sensor: { zh: '情报采集器', en: 'Sensor' },
  system: { zh: '系统', en: 'System' },
};

const STATUS_LABELS: Record<string, { zh: string; en: string }> = {
  running: { zh: '运行中', en: 'Running' },
  ok: { zh: '正常', en: 'OK' },
  idle: { zh: '待机中', en: 'Idle' },
  error: { zh: '异常', en: 'Error' },
  queued: { zh: '排队中', en: 'Queued' },
  done: { zh: '已完成', en: 'Done' },
  completed: { zh: '已完成', en: 'Completed' },
  failed: { zh: '失败', en: 'Failed' },
  active: { zh: '生效中', en: 'Active' },
  superseded: { zh: '已替代', en: 'Superseded' },
  rolled_back: { zh: '已回滚', en: 'Rolled Back' },
  pending: { zh: '待支付', en: 'Pending' },
  paid: { zh: '已支付', en: 'Paid' },
  expired: { zh: '已过期', en: 'Expired' },
  critical: { zh: '严重', en: 'Critical' },
  warn: { zh: '警告', en: 'Warning' },
  proposed: { zh: '待验证', en: 'Proposed' },
  validated: { zh: '验证通过', en: 'Validated' },
  rejected: { zh: '已驳回', en: 'Rejected' },
  abandoned: { zh: '超时止损', en: 'Stopped Out' },
};

export const HYPOTHESIS_STATUS_LABELS: Record<string, { zh: string; en: string }> = {
  proposed: { zh: '高频蹲点中', en: 'Stakeout Active' },
  active: { zh: '高频蹲点中', en: 'Stakeout Active' },
  validated: { zh: '已亮牌转正', en: 'Revealed & Verified' },
  rejected: { zh: '已证伪淘汰', en: 'Disproved' },
  abandoned: { zh: '到期撤单', en: 'Expired' },
};

export const ROUTE_KEY_LABELS: Record<string, { zh: string; en: string }> = {
  stealth_stakeout: { zh: '水下强关注蹲点', en: 'Stealth Stakeout' },
  founder_stealth_watch: { zh: '联创隐身新盘', en: 'Founder Stealth Watch' },
  scout_discourse_resonance: { zh: '跨圈言论暗流', en: 'Discourse Resonance' },
  spinoff_watch_lead: { zh: '老盘孵新线索', en: 'Spin-Off Watch Lead' },
  route1_follow_delta: { zh: '路线一：聪明号关注增量', en: 'Route 1: Follow Delta' },
  route2_scout_tweets: { zh: '路线二：猎手与打新扫描', en: 'Route 2: Scout Tweets' },
  route3_founder_bio: { zh: '路线三：创始人简介异动', en: 'Route 3: Founder Bio' },
  route4_defillama_raises: { zh: '路线四：新协议与融资入册', en: 'Route 4: DeFiLlama & Raises' },
  route5_farcaster_github: { zh: '路线五：开发者开源雷达', en: 'Route 5: Farcaster & GitHub' },
  tg_channel: { zh: '公开电报频道线索', en: 'Public TG Channels' },
  chain_patrol: { zh: '公链生态巡检', en: 'Chain Patrol' },
  manual_seed: { zh: '人工提交/历史建档', en: 'Manual / Seed' },
  other: { zh: '其他来源', en: 'Other' },
};

export function getHypothesisStatusLabel(status: string, lang: 'zh' | 'en'): string {
  const meta = HYPOTHESIS_STATUS_LABELS[status.toLowerCase()];
  return meta ? (lang === 'en' ? meta.en : meta.zh) : getStatusLabel(status, lang);
}

export function getRouteLabel(routeKey: string, labelZh: string | undefined, lang: 'zh' | 'en'): string {
  const meta = ROUTE_KEY_LABELS[routeKey];
  if (lang === 'en') return meta?.en || labelZh || routeKey;
  return labelZh || meta?.zh || routeKey;
}

export function getJobLabel(jobName: string, lang: 'zh' | 'en'): { title: string; desc: string } {
  const meta = SCHEDULER_JOB_LABELS[jobName];
  if (!meta) return { title: jobName, desc: '' };
  return {
    title: lang === 'en' ? meta.en : meta.zh,
    desc: (lang === 'en' ? meta.descEn : meta.descZh) || '',
  };
}

export function getTaskTypeLabel(taskType: string, lang: 'zh' | 'en'): string {
  const meta = TASK_TYPE_LABELS[taskType];
  return meta ? (lang === 'en' ? meta.en : meta.zh) : taskType;
}

export function getRoleLabel(role: string, lang: 'zh' | 'en'): string {
  const meta = ROLE_LABELS[role.toLowerCase()];
  return meta ? (lang === 'en' ? meta.en : meta.zh) : role;
}

export function getStatusLabel(status: string, lang: 'zh' | 'en'): string {
  const meta = STATUS_LABELS[status.toLowerCase()];
  return meta ? (lang === 'en' ? meta.en : meta.zh) : status;
}
