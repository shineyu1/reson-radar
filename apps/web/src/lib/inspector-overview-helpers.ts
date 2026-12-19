import type {
  LangCode,
  MonitoringMode,
  ProjectActivityStatusCode,
  ProjectDetail,
  ProjectSummary,
} from '../types/api';
import {
  extractFrontendTextDeadlines,
  isFrontendMilestoneExpired,
  sanitizeOverviewText,
  stripFrontendExpiredClauses,
} from './inspector-overview-deadlines';
import {
  resolveMonitoringStatePresentation,
  resolveMonitoringStatusOverride,
} from './inspector-monitoring-helpers';

export {
  extractFrontendTextDeadlines,
  isFrontendMilestoneExpired,
  sanitizeOverviewText,
  stripFrontendExpiredClauses,
  type FrontendParsedDeadline,
} from './inspector-overview-deadlines';
export {
  resolveInspectorParticipationGates,
  type ResolvedInspectorGate,
} from './inspector-overview-gates';
export {
  isProjectTrulyInactive,
  resolveMonitoringStatePresentation,
  resolveRawMonitoringState,
  type MonitoringTone,
  type ResolvedMonitoringPresentation,
} from './inspector-monitoring-helpers';

const TUTORIAL_NOISE_RE =
  /^(?:每次参与前|参与前请?).{0,14}(?:核对官网|在官网核对)|^关注官方\s*X|^仅使用官网主域名|^非投资建议|^不构成(?:任何)?投资建议|^dyor\b|^not financial advice|^1\.?\s*核验官方渠道|^准备.{0,14}钱包|^连接.{0,8}钱包|^打开(?:官网|官方)|^进入\s*https?:/i;

function normalizeProseFragment(raw: string): string {
  return sanitizeOverviewText(raw)
    .replace(/^(?:入场成本|操作步骤|核心风险|收益逻辑|玩法说明|参与方式)[：:]\s*/i, '')
    .replace(/(?:^|\s)(?:步骤\s*)?(?:\d+[、)）]|\d+\.(?!\d)\s*|[①②③④⑤⑥])\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function escRe(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function coreComparable(raw: string, handle: string, displayName: string): string {
  let base = String(raw || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/^(?:\[[^\]]{1,28}\]|【[^】]{1,28}】)\s*/g, '');
  if (handle.length >= 2) base = base.replace(new RegExp(`@?${escRe(handle)}`, 'giu'), '');
  if (displayName.length >= 2) base = base.replace(new RegExp(escRe(displayName), 'giu'), '');
  return base.replace(/[\s·•,，。；;：:()（）【】\[\]"'“”‘’!！?？\-_/@]+/g, '').toLowerCase();
}

function charBigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

function overlapsAnyText(candidate: string, references: ReadonlyArray<string>, handle: string, displayName: string): boolean {
  const c = coreComparable(candidate, handle, displayName);
  if (c.length < 10) return false;
  const cBi = c.length >= 16 ? charBigrams(c) : null;
  for (const ref of references) {
    const f = coreComparable(ref, handle, displayName);
    if (f.length < 10) continue;
    if (c === f) return true;
    if (c.length >= 14 && f.includes(c)) return true;
    if (f.length >= 14 && c.includes(f)) return true;
    if (c.length >= 18 && f.length >= 18 && c.slice(0, 18) === f.slice(0, 18)) return true;
    if (cBi && f.length >= 16) {
      const fBi = charBigrams(f);
      let hits = 0;
      for (const bg of cBi) {
        if (fBi.has(bg)) hits += 1;
      }
      const denom = Math.min(cBi.size, fBi.size);
      if (denom > 0 && hits / denom >= 0.68) return true;
    }
  }
  return false;
}

function stripFeedOverlap(
  rawText: string,
  feedTexts: ReadonlyArray<string>,
  handle: string,
  displayName: string,
  lang: LangCode,
  allowEmpty = false,
): string {
  const clean = sanitizeOverviewText(rawText);
  if (!clean || feedTexts.length === 0) return clean;
  const isEn = lang === 'en';
  const splitRe = isEn ? /(?<=[.!?])\s+|\n+/ : /[。！？!?\n]+/;
  const sentences = clean
    .split(splitRe)
    .map((s) => s.trim().replace(/^[，,；;·\s]+|[，,；;·。\s]+$/g, ''))
    .filter(Boolean);

  if (sentences.length >= 2) {
    const kept = sentences.filter((s) => !overlapsAnyText(s, feedTexts, handle, displayName));
    if (kept.length > 0) return isEn ? kept.join('. ') : kept.join('。');
    return allowEmpty ? '' : sentences[0]!;
  }

  const clauses = clean
    .split(/[；;]+|\s+[—–-]{2,}\s+/)
    .map((s) => s.trim().replace(/[。！？!?]+$/, ''))
    .filter(Boolean);
  if (clauses.length >= 2) {
    const kept = clauses.filter((s) => !overlapsAnyText(s, feedTexts, handle, displayName));
    if (kept.length > 0 && kept.length < clauses.length) {
      return isEn ? kept.join('; ') : kept.join('；');
    }
  }

  if (allowEmpty && overlapsAnyText(clean, feedTexts, handle, displayName)) return '';
  return clean;
}

/* -------------------------------------------------------------------------- */
/* Top Overview Narrative (Decoupled from Latest Updates & Expired Promos)    */
/* -------------------------------------------------------------------------- */

function collectFeedTexts(
  item: ProjectSummary,
  detail: ProjectDetail | null,
  bilingual: (zh?: string | null, en?: string | null) => string,
): string[] {
  const out: string[] = [];
  if (item.latest_signal) {
    const s = bilingual(item.latest_signal.summary_zh, item.latest_signal.summary_en);
    const t = bilingual(item.latest_signal.title_zh, item.latest_signal.title_en);
    if (s) out.push(s);
    if (t) out.push(t);
  }
  for (const sig of detail?.signal_timeline || []) {
    const s = bilingual(sig.summary_zh, sig.summary_en);
    const t = bilingual(sig.title_zh, sig.title_en);
    if (s) out.push(s);
    if (t) out.push(t);
  }
  for (const ru of detail?.campaign?.recent_updates || []) {
    if (ru.summary) out.push(ru.summary);
    if (ru.title) out.push(ru.title);
  }
  for (const tu of detail?.tracking_updates || []) {
    if (!tu.was_pushed) continue;
    const s = bilingual(tu.summary_zh, tu.summary_en);
    const t = bilingual(tu.title_zh, tu.title_en);
    if (s) out.push(s);
    if (t) out.push(t);
  }
  return out;
}

export function buildInspectorOverviewNarrative(
  item: ProjectSummary,
  detail: ProjectDetail | null,
  lang: LangCode,
  bilingual: (zh?: string | null, en?: string | null) => string,
  pick: (zh: string, en: string) => string,
  nowMs = Date.now(),
): string {
  const handle = (detail?.handle || item.handle || '').replace(/^@+/, '').trim();
  const displayName = (detail?.display_name || item.display_name || '').trim();
  const feedTexts = collectFeedTexts(item, detail, bilingual);

  const rawOneLiner = sanitizeOverviewText(
    bilingual(detail?.one_liner_zh || item.one_liner_zh, detail?.one_liner_en || item.one_liner_en),
  );
  const decoupledOneLiner = stripFeedOverlap(rawOneLiner, feedTexts, handle, displayName, lang, false);
  const oneLinerExp = stripFrontendExpiredClauses(decoupledOneLiner, nowMs, lang);
  const cleanOneLiner = oneLinerExp.cleaned;

  const rawSteps =
    (lang === 'en' && detail?.gameplay?.steps_en?.length
      ? detail.gameplay.steps_en
      : detail?.gameplay?.steps_zh) || [];
  const cleanMechanismBits = rawSteps
    .map((s) => normalizeProseFragment(s))
    .map((s) => stripFrontendExpiredClauses(s, nowMs, lang).cleaned)
    .filter((s) => s.length >= 8 && !TUTORIAL_NOISE_RE.test(s))
    .filter((s) => !overlapsAnyText(s, feedTexts, handle, displayName))
    .filter((s) => !cleanOneLiner || !overlapsAnyText(s, [cleanOneLiner], handle, displayName));

  const profitLogic = normalizeProseFragment(
    bilingual(detail?.gameplay?.profit_logic_zh, detail?.gameplay?.profit_logic_en),
  );
  const cleanProfit = profitLogic
    ? stripFrontendExpiredClauses(stripFeedOverlap(profitLogic, feedTexts, handle, displayName, lang, true), nowMs, lang).cleaned
    : '';

  const parts: string[] = [];
  if (cleanOneLiner) parts.push(cleanOneLiner);

  for (const bit of cleanMechanismBits) {
    const joined = parts.join(' ');
    if (joined.length >= 100) break;
    if (joined && overlapsAnyText(bit, [joined], handle, displayName)) continue;
    parts.push(bit);
  }

  if (parts.join(' ').length < 65 && cleanProfit && cleanProfit.length >= 8 && !TUTORIAL_NOISE_RE.test(cleanProfit)) {
    const joined = parts.join(' ');
    if (!joined || !overlapsAnyText(cleanProfit, [joined], handle, displayName)) {
      parts.push(cleanProfit);
    }
  }

  const combined = parts
    .map((p) => p.replace(/[。；;，,]+$/, ''))
    .filter(Boolean)
    .join(lang === 'en' ? '. ' : '。');

  if (!combined) {
    if (oneLinerExp.latestExpired) {
      return lang === 'en'
        ? `Previous campaign ended on ${oneLinerExp.latestExpired.labelEn}; awaiting official update on the next stage.`
        : `前期活动已于 ${oneLinerExp.latestExpired.labelZh} 截止，暂无新的可参与进展，等待官方更新。`;
    }
    return pick(
      '早期项目持续跟进中，官方暂未公布详细参与规则。',
      'Early-stage project under observation; detailed participation mechanics not yet published.',
    );
  }
  return lang === 'en' ? `${combined}.` : `${combined}。`;
}

/* -------------------------------------------------------------------------- */
/* Activity Status Auto-Downgrade (Expired Campaigns -> 已结束 / 待更新)       */
/* -------------------------------------------------------------------------- */

export interface ResolvedInspectorStatus {
  code: ProjectActivityStatusCode;
  label: string;
  dotCls: string;
  textCls: string;
  badgeCls?: string;
  reason?: string;
  subHint?: string;
  monitoringMode?: MonitoringMode;
  isTrulyInactive?: boolean;
}

const STATUS_STYLE: Record<ProjectActivityStatusCode, { dotCls: string; textCls: string }> = {
  inactive: { dotCls: 'bg-[rgb(248,113,113)]', textCls: 'text-[var(--rose)]' },
  archived_filtered: { dotCls: 'bg-slate-400 dark:bg-slate-500', textCls: 'text-slate-600 dark:text-slate-300' },
  watching: { dotCls: 'bg-[rgb(251,191,36)]', textCls: 'text-[var(--amber-ink)]' },
  ended: { dotCls: 'bg-[var(--muted-2)]', textCls: 'text-[var(--muted)]' },
  needs_update: { dotCls: 'bg-[rgb(251,191,36)]', textCls: 'text-[var(--amber-ink)]' },
  open: { dotCls: 'bg-[rgb(52,211,153)]', textCls: 'text-[var(--ink)]' },
};

const FRONTEND_UNSCHEDULED_TBA_RE =
  /暂无参与窗口|暂无明确打新|暂无打新|无明确打新|暂未开放|暂无活动|暂无节点|时间待公布|时间未定|暂未公布|待公布|待更新|规则待更新|等待官方更新|\b(?:coming\s*soon|to\s+be\s+announced|awaiting\s+update|tba|tbd)\b/i;
const FRONTEND_ACTIVE_PARTICIPATION_RE =
  /测试网|领水|水龙头|积分|挖矿|质押|节点|挂机|早期访问|抢先体验|持续开放|持续供应|长期开放|长期进行|主网上线|主网开放|公测|内测|运行中|进行中|开放中|已开放|已上线|免费参与|免费领|注册领|拍卖|公售|预售|申领|空投|铸造|交易|\b(?:testnet|faucet|points?|mining|staking|farming|early\s*access|beta|mainnet|ongoing|live(?:\s*now)?|auction|mint|claim|airdrop|supply)\b/i;

export function resolveInspectorActivityStatus(
  item: ProjectSummary,
  detail: ProjectDetail | null,
  lang: LangCode,
  pick: (zh: string, en: string) => string,
  nowMs = Date.now(),
): ResolvedInspectorStatus {
  const mon = resolveMonitoringStatePresentation(item, detail, lang, pick);
  const monOverride = resolveMonitoringStatusOverride(mon);
  if (monOverride) return monOverride;
  if (!mon) {
    const isZombie = Boolean(item.zombie_warning || detail?.zombie_warning);
    if (isZombie) return { code: 'inactive', label: pick('近期停更', 'Inactive'), ...STATUS_STYLE.inactive, isTrulyInactive: true };
    if (item.pool_tier === 'observation') return { code: 'watching', label: pick('观察中', 'Watching'), ...STATUS_STYLE.watching, isTrulyInactive: false };
  }
  const monMeta = mon ? { monitoringMode: mon.mode, isTrulyInactive: false as const } : {};

  // 1. Always respect unexpired active / ongoing milestones FIRST so top status stays
  //    consistent with any "进行中 / 即将开启" activity card rendered below.
  const rawUpcoming = detail?.campaign?.upcoming || [];
  const rawEnded = detail?.campaign?.ended || [];
  const legacyMs = detail?.milestones || (item.next_milestone ? [item.next_milestone] : []);
  const activeMs = (rawUpcoming.length > 0 ? rawUpcoming : legacyMs).filter((m) => !isFrontendMilestoneExpired(m, nowMs));
  if (activeMs.length > 0) {
    return {
      code: 'open',
      label: pick('可参与', 'Open'),
      ...STATUS_STYLE.open,
      ...monMeta,
      reason: pick('存在进行中或即将开启的官方节点', 'Active or upcoming official milestone'),
    };
  }

  // 2. No active milestone -> trust server-evaluated downgraded status (ended / needs_update)
  const serverSt = detail?.activity_status || item.activity_status;
  if (serverSt && (serverSt.status === 'ended' || serverSt.status === 'needs_update')) {
    return {
      code: serverSt.status,
      label: lang === 'en' ? serverSt.label_en : serverSt.label_zh,
      ...STATUS_STYLE[serverSt.status],
      ...monMeta,
      reason: lang === 'en' ? serverSt.reason_en : serverSt.reason_zh,
    };
  }

  // 3. Client-side defense-in-depth: detect expired milestones or text deadlines
  const endedMs = [
    ...rawEnded.filter((m) => {
      const st = String(m.status || '').trim().toLowerCase();
      return st === 'ended' || st === 'cancelled' || isFrontendMilestoneExpired(m, nowMs);
    }),
    ...rawUpcoming.filter((m) => isFrontendMilestoneExpired(m, nowMs)),
    ...legacyMs.filter((m) => isFrontendMilestoneExpired(m, nowMs)),
  ];

  const textCorpus = [
    detail?.one_liner_zh, detail?.one_liner_en, item.one_liner_zh, item.one_liner_en,
    detail?.campaign?.summary, detail?.gameplay?.narrative_zh,
    ...(detail?.gameplay?.steps_zh || []),
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join('\n');
  const deadlines = extractFrontendTextDeadlines(textCorpus, nowMs);
  const hasFutureDeadline = deadlines.some((d) => !d.expired);
  const expiredDeadlines = deadlines.filter((d) => d.expired);

  let latestExpiredMs = expiredDeadlines[0]?.deadlineMs ?? NaN;
  const latestExpiredLabel = lang === 'en' ? expiredDeadlines[0]?.labelEn : expiredDeadlines[0]?.labelZh;
  for (const em of endedMs) {
    const rawTs = em.ends_at || em.starts_at;
    const ms = rawTs ? Date.parse(rawTs) : NaN;
    if (Number.isFinite(ms) && ms <= nowMs && (!Number.isFinite(latestExpiredMs) || ms > latestExpiredMs)) {
      latestExpiredMs = ms;
    }
  }

  const latestSignalAt =
    detail?.campaign?.recent_updates?.[0]?.occurred_at ||
    detail?.signal_timeline?.[0]?.occurred_at ||
    item.latest_signal?.occurred_at ||
    null;
  const latestSigMs = latestSignalAt ? Date.parse(latestSignalAt) : NaN;
  const hasNewerPostDeadlineSignal =
    Number.isFinite(latestSigMs) && Number.isFinite(latestExpiredMs) && latestSigMs > latestExpiredMs + 6 * 3_600_000;

  if (!hasFutureDeadline && (expiredDeadlines.length > 0 || endedMs.length > 0)) {
    if (hasNewerPostDeadlineSignal) {
      return {
        code: 'needs_update',
        label: pick('待更新', 'Needs Update'),
        ...STATUS_STYLE.needs_update,
        ...monMeta,
        reason: latestExpiredLabel
          ? pick(`前期活动已于 ${latestExpiredLabel} 截止，新阶段参与规则待更新`, `Previous stage ended ${latestExpiredLabel}; awaiting update`)
          : pick('前期节点已截止，新阶段规则待更新', 'Previous stage ended; awaiting update'),
      };
    }
    return {
      code: 'ended',
      label: pick('已结束', 'Ended'),
      ...STATUS_STYLE.ended,
      ...monMeta,
      reason: latestExpiredLabel
        ? pick(`活动已于 ${latestExpiredLabel} 截止，暂无新动态`, `Campaign ended on ${latestExpiredLabel}`)
        : pick('已知活动节点均已结束', 'All campaign stages have ended'),
    };
  }

  if (!hasFutureDeadline && textCorpus && FRONTEND_UNSCHEDULED_TBA_RE.test(textCorpus) && !FRONTEND_ACTIVE_PARTICIPATION_RE.test(textCorpus)) {
    return {
      code: 'needs_update',
      label: pick('待更新', 'Needs Update'),
      ...STATUS_STYLE.needs_update,
      ...monMeta,
      reason: pick('暂无进行中活动或明确参与窗口，等待官方更新', 'No active campaign window yet; awaiting official update'),
    };
  }

  return {
    code: 'open',
    label: pick('可参与', 'Open'),
    ...STATUS_STYLE.open,
    ...monMeta,
    reason: mon?.hint,
  };
}
