/**
 * 3-Stage Anti-Noise Funnel & Unified Signal Pool Ingestion for Launchpad New-Mode Events.
 * Stage 1: 0-Token hard filter (rejects RTs, replies, single-token shills, GM/GN, Spaces, giveaways).
 * Stage 2: Optional lightweight AI confirmation with deterministic rule-based graceful fallback.
 * Stage 3: 24h fingerprint dedup -> `launchpad_mode_events` + Reson unified `signal_pool` (ZERO Feishu push).
 */

import type { DatabaseSync } from 'node:sqlite';
import { classifyLaunchpadEventKind, type LaunchpadWatchlistEntry } from '@reson/core';
import { SignalPoolRepository, toUtcIsoTimestamp } from '@reson/db';
import { invalidateDbReadCache } from '../domain/read-cache.js';
import { LaunchpadEvidenceLedger } from './evidence-ledger.js';
import {
  LaunchpadRadarStore,
  type LaunchpadEventStage,
  type LaunchpadModeEventRecord,
  type LaunchpadSourceChannel,
} from './launchpad-db.js';
import { evaluateModeCandidateDeterministic } from './mode-llm-judge.js';

export interface TweetFilterResult {
  passed: boolean; reason: string; modeName: string; eventStage: LaunchpadEventStage; summaryZh: string;
}

export interface ModeEventCandidate {
  launchpad: LaunchpadWatchlistEntry; sourceChannel: LaunchpadSourceChannel; rawText: string;
  sourceUrl: string; heuristicModeName: string; heuristicStage: LaunchpadEventStage;
  heuristicSummaryZh: string; publishedAtIso?: string; occurredAtIso?: string;
}

export interface ModeEventConfirmResult {
  confirmed: boolean; mode_name: string; summary_zh: string; event_stage: LaunchpadEventStage;
  event_kind?: 'new_mode_live' | 'new_mode_teaser' | 'rule_or_migration' | 'noise';
}

export type ModeEventConfirmFn = (candidate: ModeEventCandidate) => Promise<ModeEventConfirmResult | null>;

export interface IngestModeEventResult {
  inserted: boolean; deduplicated: boolean; rejected: boolean; rejectReason?: string;
  event?: LaunchpadModeEventRecord; signalPoolId?: string;
}

export const LAUNCHPAD_EVENT_MAX_AGE_MS = 14 * 86_400_000;

export function isWithinLaunchpadFreshnessWindow(
  publishedAtIso: string | undefined,
  nowMs: number,
): boolean {
  const raw = String(publishedAtIso || '').trim();
  if (!raw) return true;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts <= LAUNCHPAD_EVENT_MAX_AGE_MS;
}

const NOISE_GM_RE = /^\s*(gm|gn|good morning|good night|happy\s+\w+|wagmi|lfg)\b[\s!.,🚀🔥]*$/i;
const NOISE_SPACE_RE = /\b(x\s*space|twitter\s*space|twitter\s*spaces|join\s+(?:us\s+on\s+)?(?:our|the)\s+spaces?|live\s+space|ama\s+with|set\s+a\s+reminder)\b|直播间|语音空间/i;
const NOISE_GIVEAWAY_RE = /\b(giveaway|raffle|retweet\s+to\s+win|rt\s+to\s+win|follow\s*(&|and)\s*rt|like\s*(&|and)\s*rt|drop\s+your\s+wallet|tag\s+a\s+friend)\b|抽奖|转发抽|福利送/i;
export const NOISE_ROUTINE_CAMPAIGN_RE = /\b(meme\s+monday|weekly\s+(?:contest|challenge|meme|showcase|spotlight|winners?)|each\s+week|every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)|community\s+call|town\s*hall|office\s+hours|shill\s+your\s+(?:bags?|tokens?|memes?))\b|每周活动|社区例会|每周一活动|常规抽奖/i;
const NOISE_RECAP_OR_STATS_RE = /\b(weekly\s*(?:recap|digest|roundup|update|report)?|monthly\s*recap|podcast|episode\s*#?\d+|recap|digest|milestone|hit\s*\$\d|reached\s*\$\d|surpassed\s*\$\d|total\s+volume|trading\s+volume\s+(?:hit|reached|crossed|surpassed))\b|周报|月报|播客|复盘|数据晒单|总交易量突破|累计交易量/i;
const SINGLE_TOKEN_SHILL_RE = /(\$[A-Z]{2,12}\b.*(\b0x[a-f0-9]{8,}\b|\bca\b|\bpump\.fun\/|\+\d{2,}%|\b\d+x\b|\bath\b|\bmcap\b|\bmarket\s*cap\b|\bape\s+in\b|\bbuy\s+now\b))|((\b0x[a-f0-9]{12,}\b|\bca:\s*[a-z0-9]{10,}).*\$[A-Z]{2,12}\b)/i;

export const MIGRATION_OR_DEPRECATION_RE = /\b(sunset(?:ting)?|clocks?\s+out|deprecat(?:ed|ing|ion)?|retir(?:e|ing|ed)|wind(?:ing)?\s+down|migrat(?:e|ion|ing)|move\s+(?:new\s+)?launches?\s+to|shut(?:ting)?\s+down\s+(?:v\d|old|legacy))\b|停用|停工|下线|弃用|强制迁移|迁移至/i;

const STRONG_MECHANISM_CUES_RE = /\b(dlmm\s*pro|v[2-9](?:\.\d)?(?:\s+pro)?|launchpad\s+v\d|curve\s+v\d|burn\s+mechanism|buyback\s+mode|new\s+mode|new\s+mechanism|launch\s+mode|tax\s+mode|tax\s+token|protocol\s+v\d|bonding\s+curve|vault(?:\s*mode)?|poollaunch|tapeout|agent\s*id|openfour|mayhem|bonkers|melt|fair\s*mint|genesis\s+launch|creator\s+fee|fee\s+share|presale\s+mode|block\s*0|anti-?sniper|sniper\s*fee|perps?|perpetual|cross-?chain|now\s+supports?|tcg|sunset(?:ting)?|clocks?\s+out|deprecat(?:ed|ing|ion)?|factory|migrat(?:e|ion|ing)|custom\s+quote|launch\s+to\s+seed|4stock|bstock|stock\s+meme|trading\s+competition|spot\s+trading)\b|新模式|新玩法|新机制|大版本|发币模板|税收模式|销毁机制|回购模式|防狙击|跨链支持|工厂迁移|股票\s*Meme/i;

const MODE_KEYWORD_RE = /\b(introducing|v[2-9](?:\.\d)?|dlmm\s*pro|v\d\s+pro|launchpad\s+v\d|curve\s+v\d|burn\s+mechanism|buyback\s+mode|new\s+mode|new\s+mechanism|new\s+feature|launch\s+mode|tax\s+mode|tax\s+token|rwa|template|upgrade|protocol\s+v\d|bonding\s+curve|vault(?:\s*mode)?|poollaunch|tapeout|agent\s*id|openfour|mayhem|bonkers|melt|fair\s*mint|genesis\s+launch|creator\s+fee|fee\s+share|presale\s+mode|block\s*0|anti-?sniper|sniper\s*fee|perps?|perpetual|cross-?chain|now\s+supports?|tcg|sunset(?:ting)?|clocks?\s+out|deprecat(?:ed|ing|ion)?|factory|migrat(?:e|ion|ing)|custom\s+quote|launch\s+to\s+seed|4stock|bstock|stock\s+meme|trading\s+competition|spot\s+trading)\b|新模式|新玩法|正式上线|即将上线|新机制|大版本|全新功能|重磅升级|发币模板|税收模式|销毁机制|回购模式|防狙击|跨链支持|工厂迁移|股票\s*Meme/i;

const TEASER_RE = /\b(coming\s+soon|soon|teaser|preview|sneak\s+peek|next\s+week|tomorrow|stay\s+tuned|rolling\s+out\s+soon|launching\s+soon|beta\s+soon|upcoming)\b|即将上线|预告|敬请期待|即将推出|内测中/i;
const LIVE_RE = /\b(is\s+live|now\s+live|live\s+now|officially\s+live|launched|available\s+now|out\s+now|introducing|shipping|rolled\s+out|enabled|published)\b|正式上线|已上线|现已开放|全面上线/i;

const LEADING_STOPWORDS = new Set([
  'of', 'to', 'the', 'a', 'an', 'is', 'are', 'was', 'were', 'in', 'on', 'for', 'at', 'by',
  'with', 'from', 'as', 'and', 'or', 'our', 'new', 'your', 'this', 'that', 'their', 'its',
  'my', 'his', 'her', 'each', 'every', 'no', 'not', 'any', 'some',
  'into', 'via', 'now', 'all', 'just', 'here', 'be', 'been', 'being', 'has', 'have', 'had',
  'will', 'can', 'about', 'out', 'up', 'we', 'you', 'it', 'today', 'officially',
]);
const TRAILING_STOPWORDS = new Set([
  'of', 'to', 'the', 'a', 'an', 'is', 'are', 'in', 'on', 'for', 'at', 'by', 'with', 'from',
  'as', 'and', 'or', 'now', 'live', 'soon', 'here', 'today',
]);
const GENERIC_BARE_NAMES = new Set([
  'mode', 'feature', 'upgrade', 'launch', 'live', 'soon', 'new', 'now', 'update', 'protocol',
  'mechanism', 'platform', 'template', 'release', 'beta', 'alpha',
]);

function sanitizeModeNameCandidate(raw: string): string {
  const tokens = raw
    .replace(/^[\s:：—–\-!,.|()\[\]「」《》“”"']+|[\s:：—–\-!,.|()\[\]「」《》“”"']+$/g, '')
    .split(/\s+/)
    .filter(Boolean);

  while (tokens.length > 0 && LEADING_STOPWORDS.has(tokens[0]!.toLowerCase())) {
    tokens.shift();
  }
  while (tokens.length > 0 && TRAILING_STOPWORDS.has(tokens[tokens.length - 1]!.toLowerCase())) {
    tokens.pop();
  }

  const joined = tokens.join(' ').trim();
  if (joined.length < 2) return '';
  if (GENERIC_BARE_NAMES.has(joined.toLowerCase())) return '';
  return joined;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function extractMonthDayTag(text: string): { slash: string; zh: string } | null {
  const m = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\b/i);
  if (!m) return null;
  const mon = MONTH_MAP[m[1]!.toLowerCase()];
  const day = Number(m[2]);
  if (!mon || !Number.isFinite(day) || day < 1 || day > 31) return null;
  return { slash: `${mon}/${day}`, zh: `${mon} 月 ${day} 日` };
}

function parseMigrationParts(text: string): { fromV: string; toV: string; dateTag: { slash: string; zh: string } | null; hasFactory: boolean } | null {
  if (!MIGRATION_OR_DEPRECATION_RE.test(text)) return null;
  const uniqueVers = [...new Set([...text.matchAll(/\bv([1-9](?:\.\d)?)\b/gi)].map((m) => `V${m[1]}`))];
  return {
    fromV: uniqueVers[0] || '',
    toV: uniqueVers.length >= 2 ? uniqueVers[uniqueVers.length - 1]! : '',
    dateTag: extractMonthDayTag(text),
    hasFactory: /\bfactory\b|工厂/i.test(text),
  };
}

export function extractModeNameFromText(text: string, fallbackName = '平台机制动态'): string {
  const clean = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  const mig = parseMigrationParts(clean);
  if (mig) {
    if (mig.fromV && mig.toV) {
      if (mig.hasFactory && mig.dateTag) return `${mig.fromV} 工厂 ${mig.dateTag.slash} 停工，迁移至 ${mig.toV}`;
      if (mig.hasFactory) return `${mig.fromV} 工厂停用，迁移至 ${mig.toV}`;
      if (mig.dateTag) return `${mig.fromV} ${mig.dateTag.slash} 停用，迁移至 ${mig.toV}`;
      return `${mig.fromV} 停用并迁移至 ${mig.toV}`;
    }
    return mig.fromV ? `${mig.fromV}${mig.hasFactory ? ' 工厂' : ''}停用/迁移公告` : '规则/版本迁移公告';
  }

  const patterns = [
    /\b(?:introducing|announcing|launching|unveiling|shipping|presenting)\s+(?:(?:the|our|a|an|new)\s+){0,2}([A-Z0-9][A-Za-z0-9._-]*(?:\s+[A-Za-z0-9._-]+){0,3}?)(?=\s*(?:[:—–\-!,.|]|(?:\s+(?:on|for|is|are|now|to|with|by|from|that|which|enabling|bringing)\b)|$))/i,
    /\b(DLMM\s+Pro|Launchpad\s+V\d(?:\.\d)?|Curve\s+V\d(?:\.\d)?|Flap\s+(?:TVM|Tax|Vault(?:\s+V\d)?)|CloudflareMode|Dynamic\s+Liquidity\s+Exchange|PoolLaunch(?:\s+V\d)?|OpenFour|AgentID|Tapeout(?:\s+V\d)?|Mayhem(?:\s+Mode)?|Bonkers|FairMint|Trench\s+Tax|Bags\s+RWA|o1\s+RWA|VaultMode(?:\s+V\d)?|[A-Z][a-z]{2,14}Mode)\b/i,
    /\b([A-Za-z0-9]{2,18}\s+V[2-9](?:\.\d)?|V[2-9](?:\.\d)?)\b/i,
    /[「《“"]([A-Za-z0-9\u4e00-\u9fa5 ._-]{2,28})[」》”"]/,
  ];
  for (const re of patterns) {
    const m = clean.match(re);
    if (m?.[1]) {
      const sanitized = sanitizeModeNameCandidate(m[1]);
      if (sanitized) return sanitized;
    }
  }
  return fallbackName;
}

export function buildDeterministicModeSummaryZh(
  launchpadName: string,
  modeName: string,
  _eventStage: LaunchpadEventStage,
  rawText: string,
): string {
  const lpName = launchpadName.trim() || '发射台';
  const compact = String(rawText || '').replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  const excerpt = compact.length > 88 ? `${compact.slice(0, 88)}…` : compact;
  const mig = parseMigrationParts(compact);
  if (mig) {
    if (mig.fromV && mig.toV) {
      const when = mig.dateTag ? `${mig.dateTag.zh}起` : '即将';
      const target = mig.hasFactory ? `${mig.fromV.toLowerCase()} 发币工厂` : `${mig.fromV.toLowerCase()} 版本`;
      return `${lpName} 公告${when}停用 ${target}，新发币需迁移至 ${mig.toV.toLowerCase()}（待 AI 深度解析）。`;
    }
    return `${lpName} 发布规则/版本迁移公告：${excerpt || modeName}（待 AI 深度解析）。`;
  }
  const zhChars = (compact.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (excerpt && zhChars >= 8) {
    return `${lpName} 动态「${modeName}」：${excerpt}（待 AI 深度解析）`;
  }
  return `${lpName} 发布机制动态「${modeName}」，具体细节请以原文为准（待 AI 深度解析）。`;
}

export function inferEventStage(text: string): LaunchpadEventStage {
  const hasTeaser = TEASER_RE.test(text);
  const hasLive = LIVE_RE.test(text);
  if (hasTeaser && !hasLive) return 'teaser';
  if (hasLive) return 'live';
  return hasTeaser ? 'teaser' : 'live';
}

export function filterTweetForModeCandidate(
  rawText: string,
  opts: { isOwn?: boolean; replyingTo?: string; launchpadName?: string } = {},
): TweetFilterResult {
  const text = String(rawText || '').trim();
  const reject = (reason: string): TweetFilterResult => ({
    passed: false,
    reason,
    modeName: '',
    eventStage: 'teaser',
    summaryZh: '',
  });

  if (!text || text.length < 12) return reject('too_short');
  if (opts.isOwn === false || /^RT\s+@/i.test(text)) return reject('retweet');
  if ((opts.replyingTo && opts.replyingTo.trim() !== '') || /^@[A-Za-z0-9_]+/.test(text)) {
    return reject('reply');
  }
  if (NOISE_GM_RE.test(text)) return reject('gm_gn');
  if (NOISE_SPACE_RE.test(text)) return reject('x_space');
  if (NOISE_GIVEAWAY_RE.test(text)) return reject('giveaway');
  if (NOISE_ROUTINE_CAMPAIGN_RE.test(text)) return reject('routine_campaign');
  if (NOISE_RECAP_OR_STATS_RE.test(text) && !STRONG_MECHANISM_CUES_RE.test(text)) {
    return reject('recap_or_stats');
  }
  if (SINGLE_TOKEN_SHILL_RE.test(text)) return reject('single_token_shill');
  if (!MODE_KEYWORD_RE.test(text)) return reject('no_mode_keyword');

  const modeName = extractModeNameFromText(text, `${opts.launchpadName || 'Platform'} 新模式`);
  const eventStage = inferEventStage(text);
  const summaryZh = buildDeterministicModeSummaryZh(
    opts.launchpadName || '发射台',
    modeName,
    eventStage,
    text,
  );

  return { passed: true, reason: 'matched_mode_keyword', modeName, eventStage, summaryZh };
}

export function normalizeModeFingerprint(modeName: string): string {
  const norm = String(modeName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return norm || 'new_mode';
}

export function buildModeEventDedupKey(
  launchpadId: string,
  modeName: string,
  nowMs: number,
): string {
  const dayBucket = Math.floor(nowMs / 86_400_000);
  return `lp_mode:${launchpadId.toLowerCase()}:${normalizeModeFingerprint(modeName)}:${dayBucket}`;
}

export async function confirmOrFallbackModeEvent(
  candidate: ModeEventCandidate,
  confirmFn?: ModeEventConfirmFn,
): Promise<ModeEventConfirmResult> {
  if (confirmFn) {
    try {
      const res = await confirmFn(candidate);
      if (res && typeof res.confirmed === 'boolean') {
        return {
          confirmed: res.confirmed,
          mode_name: String(res.mode_name || candidate.heuristicModeName).trim() || candidate.heuristicModeName,
          summary_zh: String(res.summary_zh || candidate.heuristicSummaryZh).trim() || candidate.heuristicSummaryZh,
          event_stage: res.event_stage === 'teaser' ? 'teaser' : 'live',
          ...(res.event_kind ? { event_kind: res.event_kind } : {}),
        };
      }
    } catch {
      // Graceful fallback to deterministic rule confirmation on AI error
    }
  }
  return evaluateModeCandidateDeterministic(candidate);
}

export async function ingestLaunchpadModeCandidate(
  intelDb: DatabaseSync,
  candidate: ModeEventCandidate,
  opts: { nowMs?: number; confirmFn?: ModeEventConfirmFn } = {},
): Promise<IngestModeEventResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const rawPub = (candidate.publishedAtIso || candidate.occurredAtIso || '').trim();
  const publishedAtIso = rawPub ? toUtcIsoTimestamp(rawPub, '') : '';

  // Hard 14-day freshness gate: reject stale historical tweets BEFORE writing DB or signal_pool
  if (publishedAtIso && !isWithinLaunchpadFreshnessWindow(publishedAtIso, nowMs)) {
    return { inserted: false, deduplicated: false, rejected: true, rejectReason: 'stale_over_14d' };
  }

  const verdict = await confirmOrFallbackModeEvent(candidate, opts.confirmFn);
  if (!verdict.confirmed) {
    return { inserted: false, deduplicated: false, rejected: true, rejectReason: 'unconfirmed' };
  }

  const eventKind = classifyLaunchpadEventKind({
    event_kind: verdict.event_kind,
    event_stage: verdict.event_stage,
    source_channel: candidate.sourceChannel,
    mode_name: verdict.mode_name,
    summary_zh: verdict.summary_zh,
    raw_text: candidate.rawText,
  });
  const primaryChain = candidate.launchpad.chains[0] || 'solana';
  const dedupKey = buildModeEventDedupKey(candidate.launchpad.id, verdict.mode_name, nowMs);
  const store = new LaunchpadRadarStore(intelDb);
  const { inserted, event } = store.insertModeEventIfNew({
    launchpad_id: candidate.launchpad.id,
    chain: primaryChain,
    source_channel: candidate.sourceChannel,
    event_stage: verdict.event_stage,
    event_kind: eventKind,
    mode_name: verdict.mode_name,
    summary_zh: verdict.summary_zh,
    raw_text: candidate.rawText,
    source_url: candidate.sourceUrl || candidate.launchpad.website,
    published_at: publishedAtIso,
    detected_at: nowIso,
    received_at: nowIso,
    first_visible_at: nowIso,
    is_historical_backfill: 0,
    dedup_key: dedupKey,
  });

  if (!inserted) {
    return {
      inserted: false,
      deduplicated: true,
      rejected: false,
      event,
      signalPoolId: event.signal_pool_id || undefined,
    };
  }

  // Record in immutable launchpad_evidence_ledger (separating published_at from received_at)
  try {
    new LaunchpadEvidenceLedger(intelDb).recordIfNew({
      canonical_id: candidate.launchpad.id,
      handle: candidate.launchpad.x_handle,
      chain: primaryChain,
      node_type: candidate.sourceChannel === 'api_probe' ? 'probe_diff' : 'official_announcement',
      occurred_at: publishedAtIso,
      received_at: nowIso,
      source_channel: candidate.sourceChannel,
      source_url: candidate.sourceUrl || candidate.launchpad.website,
      summary_zh: verdict.summary_zh,
      meta: { event_kind: eventKind, mode_name: verdict.mode_name },
      dedup_key: `ev:${dedupKey}`,
      nowIso,
    });
  } catch { /* optional ledger */ }

  // Synchronously upsert into Reson unified `signal_pool` (ZERO independent Feishu push)
  const isMigration = eventKind === 'rule_or_migration';
  const stageTag = isMigration ? '规则迁移' : verdict.event_stage === 'live' ? '上线' : '预告';
  const titlePrefix = isMigration ? '发射台动态' : '发射台新模式';
  const projectHandle = candidate.launchpad.x_handle || candidate.launchpad.id;
  const signalRepo = new SignalPoolRepository(intelDb);
  const sig = signalRepo.upsert({
    dedupKey,
    projectHandle,
    sourceType: 'launchpad_mode',
    sourceUrl: candidate.sourceUrl || candidate.launchpad.website,
    authorHandle: projectHandle,
    certainty: 'confirmed_actionable',
    poolStatus: 'held_in_pool',
    translationQuality: 'verified_zh',
    titleZh: `[${titlePrefix}·${stageTag}] ${candidate.launchpad.name}：${verdict.mode_name}`,
    summaryZh: verdict.summary_zh,
    rawText: candidate.rawText,
    actionUrl: candidate.sourceUrl || candidate.launchpad.website,
    eventOccurredAt: publishedAtIso,
    nowIso,
    ruleTrace: [
      {
        ruleId: 'launchpad_mode_funnel',
        verdict: 'confirmed',
        reason: `${candidate.sourceChannel}:${verdict.event_stage}`,
      },
    ],
  });

  store.updateEventSignalPoolId(event.id, sig.id);
  event.signal_pool_id = sig.id;
  invalidateDbReadCache(intelDb, 'launchpad:');

  return {
    inserted: true,
    deduplicated: false,
    rejected: false,
    event,
    signalPoolId: sig.id,
  };
}
