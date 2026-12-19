/**
 * Pure Deterministic Campaign Extractor Helper for Module M3 (`<280` lines).
 * Parses `raw_events` + `tracked_tweet_artifacts` into chronological evidence rows and extracts
 * dated + condition milestones, current campaign phase headline, and 1-line-per-fact updates.
 */

import { sanitizeBrainText } from '../payload-trimmer.js';
import { redactSecrets } from '../redaction.js';
import { extractRawEventText, formatUtc8Display, resolveRelativeTweetEventTime } from './dossier-refresh-helpers.js';

export interface CampaignEvidenceEvent {
  refId: string; occurredAt: string; text: string; cleanText: string; sourceUrl: string; sourceType: 'raw_event' | 'tracked_tweet';
}
export interface CampaignMilestoneCandidate {
  stage_key: string; milestone_kind: 'dated' | 'condition'; stage_name_zh: string; stage_name_en: string;
  starts_at: string | null; ends_at: string | null; status: 'ongoing' | 'upcoming' | 'live' | 'ended' | 'tba';
  time_label_zh: string; time_label_en: string; progress_text_zh: string; progress_text_en: string;
  change_note_zh: string; change_note_en: string; stage_order: number; source_url: string; entry_url: string;
}
export interface CampaignUpdateEntry {
  ref_id: string; occurred_at: string; summary_zh: string; summary_en: string; source_url: string; raw_text: string; is_breaking: boolean;
}
export interface CampaignDeltaResult {
  campaign_phase_zh: string; campaign_phase_en: string; campaign_summary_zh: string; campaign_summary_en: string;
  upcoming_milestones: CampaignMilestoneCandidate[]; recent_updates: CampaignUpdateEntry[]; used_llm: boolean;
}
export interface CampaignProjectContext {
  handle: string; display_name?: string; chain_slug?: string; one_liner_zh?: string; one_liner_en?: string;
  campaign_phase_zh?: string; campaign_phase_en?: string; campaign_summary_zh?: string; campaign_summary_en?: string;
}
export interface ExistingMilestoneRow {
  stage_key: string; starts_at?: string | null; ends_at?: string | null; status?: string;
  milestone_kind?: string; progress_text_zh?: string; stage_order?: number;
}

const BOILERPLATE_RE =
  /（历史动态回填（(?:Stage\s*1|初筛)规则））|（命中明确可行动节点词[^）]*）|已收录原推文至信号池供核验[。.]?|已暂存信号池并保留原推对照[。.]?|暂存信号池|\bStage\s*[123]\b/gi;
const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function cleanCampaignText(raw: string, lang: 'zh' | 'en', refIso: string, fallback = ''): string {
  const stripped = redactSecrets(String(raw || '')).replace(BOILERPLATE_RE, '').replace(/\s+/g, ' ').trim();
  return stripped ? sanitizeBrainText(stripped, lang, refIso, fallback) : fallback;
}
function safeIso(raw: unknown, fallbackIso: string): string {
  const ms = Date.parse(String(raw || '').trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
}
function firstHttpUrl(candidates: unknown[]): string {
  for (const c of candidates) { const s = String(c || '').trim(); if (/^https?:\/\/\S+$/i.test(s)) return s; }
  return '';
}

export function collectCampaignEvidence(
  rawEventRows: Array<Record<string, unknown>>,
  artifactRows: Array<Record<string, unknown>>,
  nowIso: string,
): CampaignEvidenceEvent[] {
  const out: CampaignEvidenceEvent[] = [];
  const seen = new Set<string>();
  const push = (ev: CampaignEvidenceEvent) => {
    const tk = ev.text.toLowerCase().replace(/\s+/g, ' ').slice(0, 72);
    if (!ev.text || seen.has(ev.refId) || seen.has(tk)) return;
    seen.add(ev.refId); seen.add(tk); out.push(ev);
  };
  for (const r of rawEventRows) {
    let p: Record<string, unknown> = {};
    try { p = JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>; } catch { p = {}; }
    const text = extractRawEventText(p);
    if (!text) continue;
    const occurredAt = safeIso(p.created_at ?? p.posted_at ?? p.published_at ?? p.event_occurred_at ?? r.received_at, nowIso);
    const extraUrls = Array.isArray(p.urls) ? p.urls : Array.isArray(p.external_urls) ? p.external_urls : [];
    push({
      refId: String(r.external_id || p.tweet_id || p.id || `raw_${r.id || out.length}`).trim(),
      occurredAt, text: redactSecrets(text).slice(0, 1200), cleanText: cleanCampaignText(text, 'zh', occurredAt),
      sourceUrl: firstHttpUrl([p.url, p.tweet_url, p.source_url, p.action_url, ...extraUrls]), sourceType: 'raw_event',
    });
  }
  for (const a of artifactRows) {
    const text = String(a.text_excerpt || '').trim();
    if (!text) continue;
    const tid = String(a.tweet_id || `tw_${out.length}`).trim();
    const author = String(a.author_handle || a.project_handle || '').trim().replace(/^@+/, '');
    let urls: string[] = [];
    try { const arr = JSON.parse(String(a.extracted_urls_json || '[]')); if (Array.isArray(arr)) urls = arr.map(String); } catch { urls = []; }
    const occurredAt = safeIso(a.captured_at, nowIso);
    push({
      refId: tid, occurredAt, text: redactSecrets(text).slice(0, 1200), cleanText: cleanCampaignText(text, 'zh', occurredAt),
      sourceUrl: firstHttpUrl([author && /^\d+$/.test(tid) ? `https://x.com/${author}/status/${tid}` : '', ...urls]), sourceType: 'tracked_tweet',
    });
  }
  return out.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

function parseExplicitDateIso(text: string, refIso: string): string | null {
  const refYear = new Date(Date.parse(refIso) || Date.now()).getUTCFullYear();
  const isoM = text.match(/\b(202[4-9])[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2}))?/);
  if (isoM) return new Date(Date.UTC(+isoM[1]!, +isoM[2]! - 1, +isoM[3]!, +(isoM[4] || 0), +(isoM[5] || 0))).toISOString();
  const zhM = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (zhM) return new Date(Date.UTC(refYear, +zhM[1]! - 1, +zhM[2]!, 0, 0)).toISOString();
  const enM = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(202[4-9]))?/i);
  if (enM && MONTH_MAP[enM[1]!.toLowerCase()]) {
    return new Date(Date.UTC(enM[3] ? +enM[3] : refYear, MONTH_MAP[enM[1]!.toLowerCase()]! - 1, +enM[2]!, 0, 0)).toISOString();
  }
  return null;
}

const DATED_STAGE_DEFS: ReadonlyArray<[RegExp, string, string, string]> = [
  [/\b(?:claim|airdrop)\b|空投|领取/i, 'claim_window', '空投领取窗口', 'Airdrop Claim Window'], [/\b(?:mint|free\s*mint|公售|铸造)\b/i, 'mint_window', '铸造开放窗口', 'Mint Window'],
  [/\b(?:snapshot)\b|快照/i, 'snapshot_date', '快照截止节点', 'Snapshot Cutoff'], [/\b(?:tge|listing|token\s*launch)\b|上线发币/i, 'tge_launch', 'TGE 节点', 'TGE Launch'],
  [/\b(?:whitelist|allowlist|wl)\b|白名单|白单/i, 'whitelist_window', '白名单窗口', 'Whitelist Window'], [/\b(?:launchpad)\b|打新/i, 'launchpad_date', 'Launchpad 节点', 'Launchpad Window'],
  [/\b(?:mainnet)\b|主网/i, 'mainnet_date', '主网上线节点', 'Mainnet Launch'], [/\b(?:testnet)\b|测试网/i, 'testnet_date', '测试网节点', 'Testnet Window'],
];

interface ConditionRule {
  re: RegExp; key: string; nameZh: string; nameEn: string; status: CampaignMilestoneCandidate['status']; phaseZh: string; phaseEn: string;
  summarize: (t: string) => { progZh: string; progEn: string; factZh: string; factEn: string };
}

function extractCleanCount(t: string): string {
  const near = t.match(/\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?\s*[kKmM万]\+?|\d{3,}\+?)\s*(?:(?:app|chrome|rgb|wallet)\s+){0,2}(?:downloads?|users?|wallets?|installs?|下载|用户|钱包)/i)?.[1];
  return (near || t.match(/(?<![vV\d.])\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?[kKmM万]\+?)\b/)?.[1] || '').replace(/^[,.]+|[,.]+$/g, '').replace(/\s+/g, '').trim();
}

const EN_TOPIC_CUES: ReadonlyArray<[RegExp, string]> = [
  [/\bmemecoins?\b/i, 'Meme 生态'], [/\bnft\s*marketplaces?\b|\bnfts?\b/i, 'NFT 市场'], [/\b(?:token\s*)?launchpads?\b/i, 'Token Launchpad'],
  [/\bwallets?\b|\bchrome\b/i, '钱包产品'], [/\bmining\b|\bpoints?\b|\bquests?\b/i, '挖矿/积分活动'], [/\bairdrops?\b|\brewards?\b/i, '空投奖励'],
  [/\bmainnet\b/i, '主网进展'], [/\btestnet\b|\bsignet\b/i, '测试网验证'], [/\bpartnerships?\b|\bcollab/i, '生态合作'],
  [/\broadmap\b|\bmilestone/i, '路线图进展'], [/\bdownload|\busers?\b/i, '用户规模增长'], [/\bv\d+\.\d+/i, '版本更新'],
];

function distillFallbackChineseFact(raw: string, cleanText: string): string {
  const cjk = (cleanText.match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjk >= 6 && (cleanText.match(/\b[a-zA-Z]{3,}\b/g) || []).length <= cjk) return cleanText.slice(0, 96);
  const cues = EN_TOPIC_CUES.filter(([re]) => re.test(raw)).map(([, label]) => label).slice(0, 3);
  const extra = [extractCleanCount(raw), raw.match(/\b(v\d+\.\d+(?:\.\d+)?)\b/i)?.[1] || ''].filter(Boolean).join(' ');
  return cues.length > 0 ? `官方发布${cues.join('、')}相关进展${extra ? `（${extra}）` : ''}` : extra ? `官方披露最新阶段数据与动态（${extra}）` : '官方发布最新项目进展动态';
}

const CONDITION_RULES: ReadonlyArray<ConditionRule> = [
  {
    re: /\b(?:is\s+now\s+(?:officially\s+)?live|officially\s+live|now\s+(?:officially\s+)?live\s+on|launchpad\s+is\s+(?:now\s+)?live)\b|正式上线|现已上线|已正式启动/i,
    key: 'official_launch_live', nameZh: '平台/产品已正式上线', nameEn: 'Official Launch Live', status: 'live', phaseZh: '已正式上线', phaseEn: 'Officially Live',
    summarize: (t) => {
      const url = t.match(/https?:\/\/(?!(?:x\.com|twitter\.com|t\.co|pbs\.twimg\.com))[^\s)）\]】>,"'`]+/i)?.[0]?.replace(/[.,!?;:]+$/, '') || '';
      return url
        ? { progZh: `已正式上线开放访问（入口：${url}）`, progEn: `Officially live at ${url}`, factZh: `项目已正式上线开放访问（${url}）`, factEn: `Officially launched live (${url})` }
        : { progZh: '项目已正式上线开放参与', progEn: 'Officially live and open', factZh: '项目官宣已正式上线', factEn: 'Announced official live launch' };
    },
  },
  {
    re: /\b(?:ios\s*web\s*preview|web\s*preview|invite\s*open|early\s*invite)\b|ios\s*网页版|网页预览|开放邀请/i,
    key: 'ios_web_preview', nameZh: 'iOS 网页版预览与邀请开放', nameEn: 'iOS Web Preview & Invite', status: 'live', phaseZh: 'iOS 网页版开放', phaseEn: 'iOS Web Preview Live',
    summarize: (t) => (/invite|邀请/i.test(t)
      ? { progZh: 'iOS 网页版预览上线，邀请入口已开放', progEn: 'iOS web preview live with invites open', factZh: '开放 iOS 网页版预览并开启邀请参与', factEn: 'Launched iOS web preview with invite access' }
      : { progZh: 'iOS 网页版预览已开放体验', progEn: 'iOS web preview open', factZh: '上线 iOS 网页版预览入口', factEn: 'Launched iOS web preview' }),
  },
  {
    re: /\b(?:new\s*mission|mission\s*unlocked|new\s*quest|season\s*[2-9])\b|新任务解锁|新任务|第二季/i,
    key: 'mission_unlock', nameZh: '新任务/新赛季解锁', nameEn: 'New Mission / Season Unlock', status: 'ongoing', phaseZh: '新任务解锁', phaseEn: 'New Mission Unlocked',
    summarize: (t) => {
      const s = t.match(/season\s*(\d+)/i)?.[1];
      return s
        ? { progZh: `Season ${s} 新阶段任务进行中`, progEn: `Season ${s} campaign active`, factZh: `开启 Season ${s} 新赛季活动`, factEn: `Started Season ${s} campaign` }
        : { progZh: '新任务阶段已解锁，可立即参与积累进度', progEn: 'New mission unlocked and active', factZh: '解锁新任务节点，活动持续推进', factEn: 'Unlocked new campaign mission' };
    },
  },
  {
    re: /(?:🔜|coming\s*soon|next|soon|prep|upcoming)[^.\n]{0,24}\b(?:token\s*)?launchpads?\b|\b(?:token\s*)?launchpads?\b\s*(?:next|soon|coming|live|prep|upcoming|🔜)|launchpad\s*筹备|下一站\s*launchpad/i,
    key: 'launchpad_next', nameZh: 'Launchpad 下一阶段筹备', nameEn: 'Launchpad Next Stage', status: 'upcoming', phaseZh: 'Launchpad 筹备中', phaseEn: 'Launchpad Up Next',
    summarize: (t) => {
      const dl = extractCleanCount(t);
      return dl && /download|下载/i.test(t)
        ? { progZh: `应用下载达 ${dl}，官方预告下一阶段进入 Launchpad`, progEn: `${dl} downloads reached; Launchpad next`, factZh: `应用下载突破 ${dl}，官方预告下一步开启 Launchpad`, factEn: `Reached ${dl} downloads and teased Launchpad next` }
        : { progZh: '官方预告下一阶段进入 Token Launchpad', progEn: 'Token Launchpad announced as next stage', factZh: '官方预告下一阶段开启 Token Launchpad', factEn: 'Teased Token Launchpad as next milestone' };
    },
  },
  {
    re: /(?:(?:\b\d{1,3}(?:,\d{3})+|\b\d+(?:\.\d+)?\s*[kKmM万]\+?)\s*(?:app|chrome|rgb|wallet)?\s*(?:downloads?|users?|wallets?|installs?)|chrome\s*rgb|v\d+\.\d+\s*wallet)/i,
    key: 'wallet_milestone', nameZh: '钱包/用户规模里程碑', nameEn: 'Wallet & Adoption Milestone', status: 'live', phaseZh: '钱包规模突破', phaseEn: 'Wallet Growth Milestone',
    summarize: (t) => {
      const cnt = extractCleanCount(t);
      const product = [/chrome/i.test(t) ? 'Chrome' : '', /rgb/i.test(t) ? 'RGB' : '', t.match(/\b(v\d+\.\d+(?:\.\d+)?)\b/i)?.[1] || ''].filter(Boolean).join(' ');
      const unit = /wallet|钱包/i.test(t) ? '钱包' : '应用下载';
      const label = [cnt, product, unit].filter(Boolean).join(' ');
      return { progZh: label ? `已达成 ${label} 里程碑` : '已达成阶段性钱包增长里程碑', progEn: `Reached ${[cnt, product, 'wallet milestone'].filter(Boolean).join(' ')}`, factZh: label ? `${unit}进展突破 ${[cnt, product].filter(Boolean).join(' ')}` : '钱包与下载量突破新里程碑', factEn: `Wallet adoption hit ${[cnt, product].filter(Boolean).join(' ') || 'new milestone'}` };
    },
  },
  {
    re: /\b(?:signet|sandbox\s*passed|usdt0|testnet\s*passed|audit\s*passed)\b|沙盒通过|测试网通过/i,
    key: 'signet_sandbox', nameZh: 'Signet/沙盒技术验证通过', nameEn: 'Signet / Sandbox Verification Passed', status: 'live',
    phaseZh: '技术沙盒验收通过', phaseEn: 'Signet Sandbox Passed',
    summarize: (t) => (/usdt0/i.test(t)
      ? { progZh: 'Utexo USDT0 Signet 沙盒联调已通过', progEn: 'Utexo USDT0 Signet sandbox passed', factZh: 'Utexo USDT0 Signet 沙盒验证通过', factEn: 'Passed Utexo USDT0 Signet sandbox check' }
      : { progZh: '测试网/Signet 沙盒验证已通过', progEn: 'Signet/sandbox verification passed', factZh: '完成 Signet/沙盒关键技术验证', factEn: 'Passed Signet/sandbox verification' }),
  },
  {
    re: /(?:已铸\s*\d{1,3}%|minted\s*\d{1,3}%|\d[\d,.]*\s*万份空投|\d[\d,.]*\s*[kKmM]\+?\s*(?:airdrop|allocation))/i,
    key: 'progress_cap', nameZh: '铸造/空投进度节点', nameEn: 'Mint / Airdrop Progress', status: 'ongoing',
    phaseZh: '额度进度推进中', phaseEn: 'Allocation Progress Active',
    summarize: (t) => {
      const m = t.match(/已铸\s*\d{1,3}%|minted\s*\d{1,3}%|\d[\d,.]*\s*万份空投|\d[\d,.]*\s*[kKmM]\+?\s*(?:airdrop|allocation)/i)?.[0] || '进度推进中';
      return { progZh: `当前进度：${m}`, progEn: `Current progress: ${m}`, factZh: `活动进度更新：${m}`, factEn: `Campaign progress update: ${m}` };
    },
  },
];

export function extractCampaignDeltaDeterministic(
  project: CampaignProjectContext,
  events: CampaignEvidenceEvent[],
  existingMilestones: ExistingMilestoneRow[],
  nowIso: string,
): CampaignDeltaResult {
  const milestonesByKey = new Map<string, CampaignMilestoneCandidate>();
  const phaseTagsZh: string[] = [];
  const phaseTagsEn: string[] = [];
  const updates: CampaignUpdateEntry[] = [];
  const existingMap = new Map(existingMilestones.map((m) => [m.stage_key, m]));

  for (const ev of events) {
    const raw = ev.text;
    const explicitDate = parseExplicitDateIso(raw, ev.occurredAt || nowIso);
    const relTime = resolveRelativeTweetEventTime(raw, ev.occurredAt || nowIso);
    let factZh = ''; let factEn = ''; let breaking = false;

    if (relTime) {
      const isDl = relTime.kind === 'deadline';
      const utc8 = formatUtc8Display(relTime.resolvedIso);
      const tMs = Date.parse(relTime.resolvedIso);
      const isStaleGenericStart = !isDl && relTime.stageKey === 'upcoming_stage' && tMs < Date.parse(nowIso) - 12 * 3_600_000;
      if (!isStaleGenericStart) {
        milestonesByKey.set(relTime.stageKey, {
          stage_key: relTime.stageKey, milestone_kind: 'dated', stage_name_zh: relTime.stageNameZh, stage_name_en: relTime.stageNameEn,
          starts_at: isDl ? null : relTime.resolvedIso, ends_at: isDl ? relTime.resolvedIso : null,
          status: isDl ? (tMs <= Date.parse(nowIso) ? 'ended' : 'upcoming') : (tMs > Date.parse(nowIso) ? 'upcoming' : 'ongoing'),
          time_label_zh: isDl ? `截止 ${utc8}` : `${utc8} 开启`, time_label_en: isDl ? `Ends ${relTime.resolvedIso.slice(0, 16)} UTC` : `Starts ${relTime.resolvedIso.slice(0, 16)} UTC`,
          progress_text_zh: '', progress_text_en: '', change_note_zh: isDl ? `${relTime.stageNameZh}（截止 ${utc8}）` : `${relTime.stageNameZh}（开启 ${utc8}）`, change_note_en: isDl ? `${relTime.stageNameEn} (Ends ${relTime.resolvedIso.slice(0, 16)} UTC)` : `${relTime.stageNameEn} (Starts ${relTime.resolvedIso.slice(0, 16)} UTC)`,
          stage_order: 0, source_url: ev.sourceUrl, entry_url: ev.sourceUrl,
        });
        factZh = isDl ? `${relTime.stageNameZh}（${utc8}）` : `${relTime.stageNameZh}定于 ${utc8}`;
        factEn = isDl ? `${relTime.stageNameEn} (${relTime.resolvedIso.slice(0, 16)} UTC)` : `${relTime.stageNameEn} at ${relTime.resolvedIso.slice(0, 16)} UTC`;
        breaking = true;
      }
    } else if (explicitDate) {
      const dateStr = explicitDate.slice(0, 10);
      const isDl = /\b(?:end|ends|deadline|cutoff|closes?|left)\b|截止|结束|停铸/i.test(raw);
      const def = DATED_STAGE_DEFS.find(([re]) => re.test(raw));
      if (def) {
        const [, key, nameZh, nameEn] = def;
        const changed = Boolean(existingMap.get(key)?.starts_at && existingMap.get(key)?.starts_at !== explicitDate);
        milestonesByKey.set(key, {
          stage_key: key, milestone_kind: 'dated', stage_name_zh: nameZh, stage_name_en: nameEn,
          starts_at: isDl ? null : explicitDate, ends_at: isDl ? explicitDate : null,
          status: isDl && Date.parse(explicitDate) <= Date.parse(nowIso) ? 'ended' : (Date.parse(explicitDate) > Date.parse(nowIso) ? 'upcoming' : 'ongoing'),
          time_label_zh: isDl ? `截止 ${dateStr}` : `${dateStr} 开启`, time_label_en: isDl ? `Ends ${dateStr}` : `Starts ${dateStr}`,
          progress_text_zh: '', progress_text_en: '', change_note_zh: changed ? `时间节点调整至 ${dateStr}` : `官方公布 ${nameZh}（${dateStr}）`, change_note_en: changed ? `Rescheduled to ${dateStr}` : `Announced ${nameEn} (${dateStr})`,
          stage_order: 0, source_url: ev.sourceUrl, entry_url: ev.sourceUrl,
        });
        factZh = `${nameZh}确定为 ${dateStr}`; factEn = `${nameEn} set for ${dateStr}`; breaking = true;
      }
    }

    for (const rule of CONDITION_RULES) {
      if (!rule.re.test(raw)) continue;
      const sum = rule.summarize(raw);
      milestonesByKey.set(rule.key, {
        stage_key: rule.key, milestone_kind: 'condition', stage_name_zh: rule.nameZh, stage_name_en: rule.nameEn,
        starts_at: null, ends_at: null, status: rule.status,
        time_label_zh: rule.status === 'upcoming' ? '条件触发 · 待开启' : '阶段推进中', time_label_en: rule.status === 'upcoming' ? 'Condition-based · Upcoming' : 'Stage Active',
        progress_text_zh: cleanCampaignText(sum.progZh, 'zh', nowIso, rule.nameZh), progress_text_en: cleanCampaignText(sum.progEn, 'en', nowIso, rule.nameEn),
        change_note_zh: cleanCampaignText(sum.factZh, 'zh', nowIso, rule.nameZh), change_note_en: cleanCampaignText(sum.factEn, 'en', nowIso, rule.nameEn),
        stage_order: 0, source_url: ev.sourceUrl, entry_url: ev.sourceUrl,
      });
      if (!phaseTagsZh.includes(rule.phaseZh)) phaseTagsZh.push(rule.phaseZh);
      if (!phaseTagsEn.includes(rule.phaseEn)) phaseTagsEn.push(rule.phaseEn);
      if (!factZh) { factZh = sum.factZh; factEn = sum.factEn; }
      breaking = true;
    }

    const fbZh = distillFallbackChineseFact(raw, ev.cleanText);
    if (factZh || ev.cleanText.length >= 8) {
      updates.push({
        ref_id: ev.refId, occurred_at: ev.occurredAt,
        summary_zh: cleanCampaignText(factZh || fbZh, 'zh', ev.occurredAt, fbZh).slice(0, 120), summary_en: cleanCampaignText(factEn || ev.text.slice(0, 110), 'en', ev.occurredAt, 'Official project update.').slice(0, 140),
        source_url: ev.sourceUrl, raw_text: ev.text.slice(0, 800), is_breaking: breaking,
      });
    }
  }

  const orderedMilestones = [...milestonesByKey.values()].map((m, idx) => ({ ...m, stage_order: idx + 1 }));
  const phaseZh = phaseTagsZh.length > 0 ? phaseTagsZh.slice(-3).join(' · ')
    : orderedMilestones.length > 0 ? orderedMilestones.slice(-2).map((m) => m.stage_name_zh).join(' · ') : (project.campaign_phase_zh || '持续推进中');
  const phaseEn = phaseTagsEn.length > 0 ? phaseTagsEn.slice(-3).join(' · ')
    : orderedMilestones.length > 0 ? orderedMilestones.slice(-2).map((m) => m.stage_name_en).join(' · ') : (project.campaign_phase_en || 'Campaign Active');
  const recent = updates.slice(-8).reverse();
  const sumZh = recent.length > 0
    ? `当前处于「${phaseZh}」，近期关键进展：${recent.slice(0, 3).map((u) => u.summary_zh).join('；')}。`
    : (project.campaign_summary_zh || project.one_liner_zh || `持续跟进 @${project.handle} 阶段进展。`);
  const sumEn = recent.length > 0
    ? `Currently in "${phaseEn}". Recent highlights: ${recent.slice(0, 3).map((u) => u.summary_en).join('; ')}.`
    : (project.campaign_summary_en || project.one_liner_en || `Tracking ongoing campaign milestones for @${project.handle}.`);

  return {
    campaign_phase_zh: cleanCampaignText(phaseZh, 'zh', nowIso, '持续推进中').slice(0, 120),
    campaign_phase_en: cleanCampaignText(phaseEn, 'en', nowIso, 'Campaign Active').slice(0, 140),
    campaign_summary_zh: cleanCampaignText(sumZh, 'zh', nowIso, '持续跟进项目多阶段活动进展。').slice(0, 360),
    campaign_summary_en: cleanCampaignText(sumEn, 'en', nowIso, 'Tracking multi-stage campaign progress.').slice(0, 420),
    upcoming_milestones: orderedMilestones, recent_updates: recent, used_llm: false,
  };
}
