/**
 * Pure User-Facing Copy, Signal Firewall & Data Hygiene Helpers (`<160` lines).
 * Shared by Discover, Inspector, Signal Pool, Calendar, and WarRoom routes.
 */

const MILESTONE_PREFIX_RE = /^\[Milestone[^\]]*\]\s*/i;
const MILESTONE_META_SUFFIX_RE = /\s*\|\s*(?:starts_at|ends_at|status|stage_key|entry_url)=[^|]*/gi;
const INTERNAL_TZ_PARENS_RE = /[（(]\s*(?:官方未标明该截止的具体时区|官方未标明具体时区|原时区未标明[^）)]*)[）)]/g;
const PAST_DATE_BONUS_RE = /(?:[（(][^）)]*?)?(?:(\d{1,2})[\/月](\d{1,2})日?\s*(?:前|之前|截止)[^，,。；;）)]*)[，,。；;）)]*/g;
const ISO_TS_RE = /\b(20\d{2}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/g;
const INTERNAL_DB_FILE_RE = /\b(?:intel|radar|app)\.db\b/gi;
const PHISH_SCORE_ARTIFACT_RE = /钓鱼风险评分\s*[:：]?\s*(?:false|true|0)\s*[，,；;。.]?/gi;
const SIGNAL_BOILERPLATE_RES: ReadonlyArray<RegExp> = [
  /[（(]命中悬念预告词(?:[（(][^）)]*[）)]|[^）)])*[）)]/g,
  /[（(]命中[^）)]*词(?:[（(][^）)]*[）)]|[^）)])*[）)]/g,
  /[（(]历史动态回填(?:[（(][^）)]*[）)]|[^）)])*[）)]/g,
  /历史动态回填(?:[（(](?:[（(][^）)]*[）)]|[^）)])*[）)])?/g,
  /历史回填默认暂存信号池/g,
  /已收录原推文至信号池[（(][^）)]*AI\s*翻译暂未完成[^）)]*[）)][。.]?/gi,
  /[（(][^）)]*AI\s*翻译暂未完成[^）)]*[）)]/gi,
  /已收录原推文至信号池供核验[。.]?/g,
  /已暂存信号池并保留原推对照[。.]?/g,
  /已收录并保留原推对照[。.]?/g,
  /高噪信源单点信号[^。；\n]*共振[。；]?/g,
  /(?:此外[，,]?\s*)?(?:与)?任务标注(?:为|的)[^。；\n]*(?:生态|不一致|未见官方说明)[^。；\n]*[。；]?/g,
  /与任务标注的[^，,。；;\n]{0,28}生态不一致[，,。；;]?/g,
  /单点弱信号或传感器捕获[，,。；;]?/g,
  /后台冷缓冲等待共振[，,。；;]?/g,
  /疑似预告\/待定动态[（(]待补译[）)][，,。；;]?/g,
  /[（(]待补译[）)]/g,
  /待补译/g,
];
const REPEATED_LOC_PREFIX_RE = /^[^。]{2,60}发布(?:最新|可行动)?动态(?:[（(][^）)]*[）)])*[。.]?\s*项目定位[：:][^。]{6,220}[。.]?\s*/;
const PROFILE_ARCHIVE_ECHO_RE = /^(?:@?[A-Za-z0-9_]+\s*发布动态[：:]|Update recorded for @?[A-Za-z0-9_]+:)\s*\[项目档案\]/i;
const PROFILE_LOC_ECHO_RE = /^[^。]{2,60}发布(?:最新|可行动)?动态(?:[（(][^）)]*[）)])*[。.]?\s*项目定位[：:][^。]*[。.]?\s*/;
const GENERIC_SIGNAL_TITLE_RE = /^(?:(?:(?:🟡|⚪|🔴|🟢)\s*)?(?:不确定预告|日常互动)\s*·\s*@\S+\s*动向待进一步确认|(?:Uncertain Teaser|Routine)\s*·\s*@\S+|@?[A-Za-z0-9_]+\s*(?:官方重要动态更新|Official Update))$/iu;
const BARE_URL_RE = /^https?:\/\/\S+$/i;
const BOGUS_BJ_UTC_RE = /(北京(?:时间)?\s*\d{1,2}:\d{2})\s*UTC\b/gi;
const REDUNDANT_EST_UTC_RE = /[（(]\s*预计时间\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*UTC\s*[）)]/gi;

export function stripGenericSignalTitle(raw: string | null | undefined): string {
  const s = String(raw ?? '').trim();
  return !s || GENERIC_SIGNAL_TITLE_RE.test(s) ? '' : s;
}

function stripSignalBoilerplate(raw: string | null | undefined): string {
  let s = cleanSignalDebugText(raw).replace(BOGUS_BJ_UTC_RE, '$1');
  if (!s) return '';
  for (const re of SIGNAL_BOILERPLATE_RES) s = s.replace(re, '');
  if (/北京|UTC\+8/i.test(s)) s = s.replace(REDUNDANT_EST_UTC_RE, '');
  return s
    .replace(/\btcg[\s_]+pack[\s_]+collect\b/gi, '卡牌拆包收藏')
    .replace(/\bai[\s_]+agent[\s_]+compute\b/gi, 'AI 算力代理')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/。{2,}/g, '。')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,；;·。\s]+|[，,；;·\s]+$/g, '')
    .trim();
}

export function isPlaceholderNoiseText(raw: string | null | undefined): boolean {
  const s = String(raw ?? '').trim();
  if (!s) return true;
  if (GENERIC_SIGNAL_TITLE_RE.test(s) || BARE_URL_RE.test(s)) return true;
  if (/^(?:(?:🟡|⚪|🔴|🟢)\s*)?(?:疑似预告\/待定动态)?[（(]?待补译[）)]?[。.]?$/u.test(s)) return true;
  if (/^已收录原推文至信号池[（(][^）)]*AI\s*翻译暂未完成[^）)]*[）)][。.]?$/i.test(s)) return true;
  if (PROFILE_ARCHIVE_ECHO_RE.test(s)) return true;
  const base = stripSignalBoilerplate(s);
  if (!base) return true;
  if (PROFILE_ARCHIVE_ECHO_RE.test(base)) return true;
  if (PROFILE_LOC_ECHO_RE.test(base)) {
    const remaining = base.replace(PROFILE_LOC_ECHO_RE, '').replace(/[\s\p{P}\p{S}]+/gu, '');
    if (remaining.length < 8) return true;
  }
  const cleaned = cleanInspectorSignalSummary(s);
  return cleaned.length < 4 || GENERIC_SIGNAL_TITLE_RE.test(cleaned);
}

const LEADING_BRACKET_TAG_RE = /^(?!\[48h\s+Pro)(?:\[[^\]"'{}\r\n]{2,24}\]|【[^】\r\n]{2,24}】)\s*(?=\S)/i;

export function stripLeadingBracketTag(raw: string | null | undefined): string {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  for (let i = 0; i < 3; i += 1) {
    const next = s.replace(LEADING_BRACKET_TAG_RE, '').trim();
    if (!next || next === s) break;
    s = next;
  }
  return s;
}

export function cleanInternalDbArtifacts(raw: string | null | undefined): string {
  const s = stripLeadingBracketTag(raw);
  if (!s) return '';
  return s
    .replace(INTERNAL_DB_FILE_RE, '历史档案')
    .replace(PHISH_SCORE_ARTIFACT_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,；;·\s]+|[，,；;·\s]+$/g, '')
    .trim();
}

export function cleanInternalDbArtifactsDeep<T>(val: T): T {
  if (typeof val === 'string') return cleanInternalDbArtifacts(val) as unknown as T;
  if (Array.isArray(val)) return val.map((v) => cleanInternalDbArtifactsDeep(v)) as unknown as T;
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = cleanInternalDbArtifactsDeep(v);
    return out as T;
  }
  return val;
}

export function cleanSignalDebugText(raw: string | null | undefined): string {
  const s = cleanInternalDbArtifacts(raw);
  if (!s) return '';
  return s
    .replace(MILESTONE_PREFIX_RE, '')
    .replace(MILESTONE_META_SUFFIX_RE, '')
    .replace(/规则判定为不确定预告[，,]?\s*暂存信号池不外推[，,]?/g, '当前为早期预告，')
    .replace(/命中明确可行动节点规则[，,]?\s*已沉淀至信号池并保留官方入口[。.]?/g, '已确认官方可参与入口。')
    .replace(/已暂存信号池与日历供查阅[，,]?\s*未触发强提醒闹钟[。.]?/g, '已收录至日历供持续跟进。')
    .replace(/已暂存信号池并保留原推对照/g, '已收录并保留原推对照')
    .replace(/暂存信号池不外推/g, '待官方进一步明确细则')
    .replace(/已沉淀至信号池并保留官方入口/g, '已保留官方参与入口')
    .replace(/Stage\s*1\s*规则/gi, '初筛规则')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function cleanInspectorSignalSummary(raw: string | null | undefined): string {
  let s = stripSignalBoilerplate(raw);
  if (!s) return '';
  const strippedLead = s.replace(REPEATED_LOC_PREFIX_RE, '').trim();
  if (strippedLead.length >= 8) s = strippedLead;
  return stripLeadingBracketTag(
    s.replace(/[（(]\s*[）)]/g, '').replace(/。{2,}/g, '。').replace(/\s{2,}/g, ' ').replace(/^[，,；;·。\s]+|[，,；;·\s]+$/g, '').trim(),
  );
}

export function cleanMilestoneCopy(raw: string | null | undefined, nowMs = Date.now()): string {
  let s = cleanSignalDebugText(raw).replace(INTERNAL_TZ_PARENS_RE, '').trim();
  if (!s) return '';
  const nowYear = new Date(nowMs).getUTCFullYear();
  s = s.replace(PAST_DATE_BONUS_RE, (full, mmRaw, ddRaw) => {
    const mm = Number(mmRaw);
    const dd = Number(ddRaw);
    if (!Number.isFinite(mm) || !Number.isFinite(dd) || mm < 1 || mm > 12 || dd < 1 || dd > 31) return full;
    const candidateMs = Date.UTC(nowYear, mm - 1, dd, 23, 59, 59);
    return nowMs - candidateMs > 86_400_000 && nowMs - candidateMs < 180 * 86_400_000 ? '' : full;
  });
  return s.replace(/[（(]\s*[）)]/g, '').replace(/。{2,}/g, '。').replace(/\s{2,}/g, ' ').replace(/^[，,；;·。\s]+|[，,；;·\s]+$/g, '').trim();
}

export function cleanWarRoomChainName(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/垂直生态战区|生态战区|战区|战情室|战壕/g, '生态')
    .replace(/[（(]\s*(?:热门|中温|冷门高赔率|冷门|热|冷|高赔率)\s*[）)]/g, '')
    .replace(/生态\s*生态/g, '生态')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function sanitizeWarRoomSitrepText(raw: string | null | undefined, lockedHandles?: ReadonlySet<string>): string {
  let s = cleanInspectorSignalSummary(raw);
  if (!s) return '';
  s = s
    .replace(/\bfeatured\s*\/\s*([SAB])\s*级/gi, '精选 $1 级')
    .replace(/\btracked\s*\/\s*([SAB])\s*级/gi, '重点追踪 $1 级')
    .replace(/\bobservation\s*\/\s*([SAB]|PENDING)\s*级?/gi, '观察池项目')
    .replace(/\bwarm\s*热度链/gi, '活跃生态').replace(/\bhot\s*热度链/gi, '热门生态').replace(/\bcold\s*热度链/gi, '潜力生态')
    .replace(/canonical_root_domain\s*为空/gi, '官网域名待补充').replace(/\bofficial_anchors\b/gi, '官方锚定')
    .replace(/\broster\s*仅/gi, '生态已收录').replace(/Cloudflare\s*503\s*降级目标/gi, '部分站点访问受限')
    .replace(/盲区补采工单/g, '待补充线索').replace(/运维记录/g, '生态巡检记录').replace(/战区|战情室|战壕/g, '生态')
    .replace(ISO_TS_RE, '$1')
    .replace(/\bbsc\b/g, 'BSC').replace(/\bmonad\b/g, 'Monad').replace(/\bgiwa\b/g, 'GIWA')
    .replace(/\bxlayer\b/g, 'X Layer').replace(/\bhyperevm\b/g, 'HyperEVM').replace(/\baptos\b/g, 'Aptos')
    .replace(/\bsolana\b/g, 'Solana').replace(/\bethereum\b/g, 'Ethereum').replace(/\barbitrum\b/g, 'Arbitrum');
  if (lockedHandles && lockedHandles.size > 0) {
    for (const h of lockedHandles) {
      if (!h || h.length < 3) continue;
      s = s.replace(new RegExp(`@?\\b${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), '[48h Pro 优先项目]');
    }
  }
  return s.replace(/\s{2,}/g, ' ').trim();
}

const EXPLICIT_COST_CUE_RE =
  /\b(gas|mint|eth|usdc|usdt|bnb|sol|stake|staking|deposit|fee|free|0\s*cost)\b|零撸|免费|无需本金|手续费|质押|铸造费|测试币|领水|入金|存款|美元|美金|人民币|单抽|付费|投入|成本|购买|\d+\s*元/i;

export function sanitizeCostBreakdownForProject(costObj: Record<string, unknown>, howToPlayText: string): Record<string, unknown> {
  if (!costObj || typeof costObj !== 'object' || !EXPLICIT_COST_CUE_RE.test(howToPlayText || '')) return costObj || {};
  const out = { ...costObj };
  for (const key of ['label', 'summary_zh', 'entry_and_cost_zh', 'entry_and_cost']) {
    if (typeof out[key] === 'string' && /暂未披露明确成本要求/.test(out[key] as string)) out[key] = '';
  }
  return out;
}

const FALLBACK_GRADE_SCORE: Readonly<Record<string, number>> = Object.freeze({ S: 86, A: 76, B: 66, C: 54 });

export function resolveDisplaySignalScore(rawScore: unknown, grade: unknown): number {
  const n = Number(rawScore || 0);
  if (Number.isFinite(n) && n > 0) return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
  return FALLBACK_GRADE_SCORE[String(grade || '').trim().toUpperCase()] ?? 0;
}

const LEADING_FEED_EMOJI_RE = /^(?:[\u{1F300}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}]\uFE0F?\s*)+/gu;
const TEMPLATE_EMOJI_RE = /[🚀⏰🔔🔥🟡⚡🚨📋⚪🟢🔴]\uFE0F?\s*/gu;
const LEGACY_TEST_PUSH_ZH_RE =
  /点击此通知即可直达「推送」板块检查全部最新情报[。.]?\s*外部飞书\/电报通道当前已暂停[，,]?\s*验证满意后可随时一键接通[。.]?/g;
const LEGACY_TEST_PUSH_EN_RE =
  /Click this notification to inspect all live alerts in the Push Center\.?\s*External Feishu\/TG channels are paused until you re-enable them\.?/gi;

export function stripLeadingFeedEmojis(raw: string | null | undefined): string {
  return String(raw ?? '').trim().replace(LEADING_FEED_EMOJI_RE, '').trim();
}

export function cleanChainFeedText(raw: string | null | undefined, handle?: string | null): string {
  let s = stripLeadingBracketTag(stripLeadingFeedEmojis(raw))
    .replace(/节点预告/g, '活动预告')
    .replace(/节点日程/g, '时间提醒');
  const h = String(handle || '').trim().replace(/^@+/, '');
  if (h) {
    const esc = h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s
      .replace(new RegExp(`(?:^|\\s*·\\s*)@${esc}\\s*(?:·\\s*)?`, 'gi'), (m) => (m.trim().startsWith('·') ? ' · ' : ''))
      .replace(new RegExp(`@${esc}\\s*·\\s*`, 'gi'), '');
  }
  s = s
    .replace(/(?:^|\s*·\s*)@[a-zA-Z0-9_]{2,30}\s*·\s*/g, (m) => (m.trim().startsWith('·') ? ' · ' : ''))
    .replace(/^·\s*|\s*·$/g, '')
    .replace(/\s*·\s*·\s*/g, ' · ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return s;
}

export function cleanProjectUpdateTitle(raw: string | null | undefined, projectName?: string, handle?: string): string {
  let s = stripLeadingBracketTag(cleanChainFeedText(raw, handle))
    .replace(/\*\*/g, '')
    .replace(/^(?:新阶段开启|节点改期|确定动态|活动预告|时间提醒|快讯提醒)\s*·\s*/i, '')
    .replace(/(?:^|\s*·\s*)[^·]{1,48}[（(][^）)]*[SAB]级[）)]\s*(?:·\s*)?/gi, ' ')
    .replace(/\s*[（(]\s*(?:[^）)]*·\s*)?[SAB]级\s*[）)]/gi, '');
  if (projectName && projectName.trim().length >= 2) {
    const escName = projectName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^(?:${escName})\\s*·\\s*`, 'i'), '');
  }
  return stripLeadingBracketTag(
    s
      .replace(/^·\s*|\s*·$/g, '')
      .replace(/\s*·\s*·\s*/g, ' · ')
      .replace(/\s{2,}/g, ' ')
      .trim(),
  );
}

export function cleanProjectUpdateSummary(raw: string | null | undefined): string {
  const s = stripLeadingBracketTag(stripLeadingFeedEmojis(String(raw ?? '').replace(/\*\*/g, '')))
    .replace(TEMPLATE_EMOJI_RE, '')
    .replace(LEGACY_TEST_PUSH_ZH_RE, '网页实时提醒已连接，重要项目进展与截止时间将第一时间通知您。')
    .replace(LEGACY_TEST_PUSH_EN_RE, 'Real-time web alerts are connected. Key project updates and deadlines will notify you immediately.')
    .replace(/外部飞书\/电报通道当前已暂停[，,]?\s*验证满意后可随时一键接通[。.]?/g, '网页实时提醒已连接，重要项目进展与截止时间将第一时间通知您。')
    .replace(/^你追踪的\s*[^：:\n]{1,80}?(?:进入新进展|关键节点调整|最新进展|阶段更新)[：:]\s*/i, '')
    .replace(/解锁新阶段[：:]\s*/gi, '')
    .replace(/^项目定位[：:][\s\S]{4,240}?(?:赛道标签[：:][^\n]{1,50}\s*)?核心内容[：:]\s*/i, '')
    .replace(/\s*实操参考[：:][\s\S]*$/i, '')
    .replace(/\s*Action Guide[：:][\s\S]*$/i, '')
    .replace(/节点预告/g, '活动预告')
    .replace(/节点日程/g, '时间提醒')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return stripLeadingBracketTag(s);
}

export function deduplicateProjectMilestones<
  T extends { starts_at?: unknown; ends_at?: unknown; stage_key?: unknown; stage_name?: unknown; stage_name_zh?: unknown },
>(items: T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const seenHourIdx = new Map<string, number>();
  for (const m of items) {
    const tsRaw = String(m.starts_at || m.ends_at || '').trim();
    const ms = tsRaw ? Date.parse(tsRaw) : NaN;
    const hourKey = Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 13) : tsRaw.slice(0, 13);
    const stageKey = String(m.stage_key || '').trim().toLowerCase();
    const normTitle = String(m.stage_name || m.stage_name_zh || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 14);
    const key = `${hourKey || 'tba'}:${stageKey && stageKey !== 'legacy_event' ? stageKey : (normTitle || 'event')}`;
    if (seen.has(key)) continue;
    if (hourKey && seenHourIdx.has(hourKey)) {
      const prevIdx = seenHourIdx.get(hourKey)!;
      const prev = out[prevIdx]!;
      const prevIsLegacy = String(prev.stage_key || '').toLowerCase() === 'legacy_event';
      const curIsLegacy = stageKey === 'legacy_event';
      if (curIsLegacy) continue;
      if (prevIsLegacy) { out[prevIdx] = m; seen.add(key); continue; }
    }
    seen.add(key);
    if (hourKey && !seenHourIdx.has(hourKey)) seenHourIdx.set(hourKey, out.length);
    out.push(m);
  }
  return out;
}
