/**
 * Pod 3 Dossier & Tiering Hygiene Helpers (`pod3-dossier-hygiene.ts`, <260 lines).
 * Shared by `IntelWriteGate`, `@reson/brain-runtime` writers, and Pod 3 batch sweeps:
 *  - Semantic milestone key canonicalization, duplicate detection, `legacy_event` retirement & 4-cap
 *  - Dateless slogan milestone gate (`isDatelessSloganMilestone`)
 *  - Official website URL social-link sanitizer
 *  - Chain normalizer SSOT re-exports (`chain-normalizer.ts`)
 */

import type { DatabaseSync } from 'node:sqlite';
export {
  CHAIN_CANONICAL_MAP,
  inferCanonicalChainFromText,
  inferCanonicalChainFromTexts,
  sanitizeProjectChainLabel,
  type CanonicalChainResult,
} from './chain-normalizer.js';

export interface MilestoneCandidateLike {
  stage_key: string;
  stage_name_zh?: string | null;
  stage_name_en?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  status?: string | null;
  milestone_kind?: string | null;
  stage_order?: number | null;
  updated_at?: string | null;
}

const SYNONYM_STEM_RULES: ReadonlyArray<[RegExp, string]> = [
  [/(?:^|_)token_transfer(?:able|s|ability)?$/, 'token_transfer'],
  [/(?:^|_)mainnet_(?:date|launch|live|go_live|release|open)$|^mainnet$/, 'mainnet_launch'],
  [/(?:^|_)testnet_(?:date|launch|live|phase\d*|open|beta)$|^testnet$/, 'testnet_launch'],
  [/(?:^|_)(?:testnet_)?miner_onboarding$/, 'miner_onboarding'],
  [/(?:^|_)validator_(?:seats?|host_check_queue|onboarding|queue|registration)$/, 'validator_onboarding'],
  [/(?:^|_)agent_compute(?:_purchase_live|_track|_live|_sale)?$/, 'agent_compute'],
];

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'phase', 'stage', 'date',
  'live', 'open', 'new', 'event', 'official', 'round', 'wave', 'season',
]);

const ZH_TOPIC_STEMS = [
  '主网', '测试网', '白单', '白名单', '铸造', '空投', '申领', '质押', '预存',
  '转账', '公售', '预售', '快照', '验证', '矿工', '节点', '算力', '开服', '上线', '解锁', '交易', '发射台',
];

const SOCIAL_WEBSITE_HOSTS = new Set([
  'x.com', 'twitter.com', 'mobile.twitter.com', 't.co',
  't.me', 'telegram.me', 'telegram.org',
  'discord.gg', 'discord.com', 'discordapp.com',
  'linktr.ee', 'link3.to', 'bento.me',
]);

export interface MilestoneSloganCheckInput {
  stage_key?: string | null;
  stage_name_zh?: string | null;
  stage_name_en?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  time_label_zh?: string | null;
  time_label_en?: string | null;
  status?: string | null;
  milestone_kind?: string | null;
}

const CONCRETE_TIME_LABEL_RE =
  /(?:202\d[-/.年]\d{1,2}(?:[-/.月]\d{1,2})?|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d+\s*(?:d|day|days|h|hr|hrs|hour|hours)\s*(?:left|remaining|countdown)\b|倒计时\s*\d+|剩余\s*\d+\s*[天日小时]|还有\s*\d+\s*[天日小时]|\d+\s*[天日小时][后内](?:截止|结束|开始|开启|上线|快照))/i;

const VAGUE_SLOGAN_MILESTONE_RE =
  /(?:持续推进中?|时间待官方公布|待官方公布|时间待定|待公布|常规运营|日常推进|长期开放|持续开放|持续进行中?|敬请期待|即将公布|稍后公布|暂无明确时间|路线图推进|生态建设中?|社区建设中?|\b(?:tba|tbd|coming\s+soon|to\s+be\s+announced|ongoing\s+operations|stay\s+tuned|always\s+open|open\s+indefinitely|legacy_event)\b)/i;

function hasNonEmptyTimestamp(val: unknown): boolean {
  const s = String(val ?? '').trim();
  return Boolean(s && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined');
}

/**
 * Constitution Pod 3 Milestone Hard Gate:
 * Returns true when a milestone has neither `starts_at` nor `ends_at`, its time label lacks any
 * concrete date / month-day / countdown, AND (`status !== 'live'` OR stage/time text is vague filler).
 */
export function isDatelessSloganMilestone(input: MilestoneSloganCheckInput): boolean {
  if (hasNonEmptyTimestamp(input.starts_at) || hasNonEmptyTimestamp(input.ends_at)) return false;
  const timeZh = String(input.time_label_zh ?? '').trim();
  const timeEn = String(input.time_label_en ?? '').trim();
  if (CONCRETE_TIME_LABEL_RE.test(timeZh) || CONCRETE_TIME_LABEL_RE.test(timeEn)) return false;

  const status = String(input.status ?? '').trim().toLowerCase();
  if (status !== 'live') return true;

  const combined = [input.stage_key, input.stage_name_zh, input.stage_name_en, timeZh, timeEn]
    .filter(Boolean)
    .join(' ');
  return VAGUE_SLOGAN_MILESTONE_RE.test(combined);
}

export function canonicalizeMilestoneKey(rawKey: string): string {
  let s = String(rawKey || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-/]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!s) return '';
  s = s.replace(/(?:_?(?:202\d{5}|202\d_\d{2}_\d{2}|202\d))+$/g, '').replace(/_+$/g, '');
  s = s
    .replace(/pre_genesis/g, 'pregenesis')
    .replace(/pre_deposit/g, 'predeposit')
    .replace(/pre_sale/g, 'presale')
    .replace(/wait_list/g, 'waitlist')
    .replace(/white_list/g, 'whitelist')
    .replace(/allow_list/g, 'allowlist');
  for (const [re, canonical] of SYNONYM_STEM_RULES) {
    if (re.test(s)) return canonical;
  }
  return s;
}

function extractIsoDay(iso?: string | null): string {
  const m = String(iso || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1]! : '';
}

function extractTopicTokens(m: MilestoneCandidateLike): Set<string> {
  const tokens = new Set<string>();
  const asciiBlob = `${canonicalizeMilestoneKey(m.stage_key)} ${String(m.stage_name_en || '').toLowerCase()}`;
  for (const w of asciiBlob.split(/[^a-z0-9]+/)) {
    if (w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)) tokens.add(w);
  }
  const zhBlob = String(m.stage_name_zh || '');
  for (const stem of ZH_TOPIC_STEMS) {
    if (zhBlob.includes(stem)) tokens.add(stem);
  }
  return tokens;
}

export function findSemanticDuplicateStageKey(
  existingRows: ReadonlyArray<MilestoneCandidateLike>,
  incoming: MilestoneCandidateLike
): string | null {
  const openRows = existingRows.filter((r) => String(r.status || '').toLowerCase() !== 'ended');
  if (openRows.length === 0) return null;

  const incRaw = String(incoming.stage_key || '').trim().toLowerCase();
  const incCanon = canonicalizeMilestoneKey(incoming.stage_key);

  for (const row of openRows) {
    if (String(row.stage_key || '').trim().toLowerCase() === incRaw) return row.stage_key;
  }
  if (incCanon && incCanon !== 'legacy_event') {
    for (const row of openRows) {
      if (canonicalizeMilestoneKey(row.stage_key) === incCanon) return row.stage_key;
    }
  }

  const incDay = extractIsoDay(incoming.starts_at) || extractIsoDay(incoming.ends_at);
  if (incDay) {
    const incTokens = extractTopicTokens(incoming);
    if (incTokens.size > 0) {
      for (const row of openRows) {
        const rowDay = extractIsoDay(row.starts_at) || extractIsoDay(row.ends_at);
        if (rowDay !== incDay) continue;
        const rowTokens = extractTopicTokens(row);
        for (const t of incTokens) {
          if (rowTokens.has(t)) return row.stage_key;
        }
      }
    }
  }
  return null;
}

export function retireLegacyEventMilestones(
  db: DatabaseSync,
  projectHandle: string,
  nowIso = new Date().toISOString()
): number {
  const res = db
    .prepare(
      `UPDATE project_milestones
       SET status = 'ended',
           change_note_zh = CASE WHEN COALESCE(change_note_zh, '') = '' THEN '已有明确时间节点，旧占位事件自动归档' ELSE change_note_zh END,
           updated_at = ?
       WHERE project_handle = ? AND LOWER(stage_key) = 'legacy_event' AND status != 'ended'`
    )
    .run(nowIso, projectHandle);
  return Number(res.changes || 0);
}

function scoreMilestoneForCap(row: MilestoneCandidateLike, nowMs: number): [number, number, number, string] {
  const status = String(row.status || '').toLowerCase();
  const isLegacy = String(row.stage_key || '').toLowerCase() === 'legacy_event';
  const startMs = Date.parse(String(row.starts_at || ''));
  const endMs = Date.parse(String(row.ends_at || ''));
  const hasFuture = (Number.isFinite(startMs) && startMs > nowMs) || (Number.isFinite(endMs) && endMs > nowMs);
  const hasAnyDate = Number.isFinite(startMs) || Number.isFinite(endMs);
  const actionableRank = isLegacy ? -1 : status === 'ongoing' || status === 'live' || hasFuture ? 2 : hasAnyDate ? 1 : 0;
  const kindRank = String(row.milestone_kind || 'dated').toLowerCase() === 'dated' ? 1 : 0;
  const orderVal = Number(row.stage_order || 0);
  const orderRank = orderVal > 0 ? orderVal : 999;
  return [actionableRank, kindRank, orderRank, String(row.updated_at || '')];
}

export function enforceProjectMilestoneCap(
  db: DatabaseSync,
  projectHandle: string,
  maxOpen = 4,
  nowIso = new Date().toISOString()
): { kept: string[]; retired: string[] } {
  const cap = Math.max(1, Math.floor(maxOpen));
  const rows = db
    .prepare(
      `SELECT stage_key, starts_at, ends_at, status, milestone_kind, stage_order, updated_at
       FROM project_milestones
       WHERE project_handle = ? AND status != 'ended'`
    )
    .all(projectHandle) as unknown as MilestoneCandidateLike[];
  if (rows.length <= cap) return { kept: rows.map((r) => r.stage_key), retired: [] };

  const nowMs = Date.parse(nowIso) || Date.now();
  const ranked = [...rows].sort((a, b) => {
    const [aAct, aKind, aOrd, aUpd] = scoreMilestoneForCap(a, nowMs);
    const [bAct, bKind, bOrd, bUpd] = scoreMilestoneForCap(b, nowMs);
    if (bAct !== aAct) return bAct - aAct;
    if (bKind !== aKind) return bKind - aKind;
    if (aOrd !== bOrd) return aOrd - bOrd;
    return bUpd.localeCompare(aUpd);
  });

  const kept = ranked.slice(0, cap).map((r) => r.stage_key);
  const retired = ranked.slice(cap).map((r) => r.stage_key);
  const retireStmt = db.prepare(
    `UPDATE project_milestones
     SET status = 'ended',
         change_note_zh = CASE WHEN COALESCE(change_note_zh, '') = '' THEN '超出展示上限，自动归档低优先级节点' ELSE change_note_zh END,
         updated_at = ?
     WHERE project_handle = ? AND stage_key = ?`
  );
  for (const sk of retired) retireStmt.run(nowIso, projectHandle, sk);
  return { kept, retired };
}

export function isSocialWebsiteUrl(rawUrl: string): boolean {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (SOCIAL_WEBSITE_HOSTS.has(host)) return true;
    for (const sh of SOCIAL_WEBSITE_HOSTS) {
      if (host.endsWith(`.${sh}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function sanitizeProjectWebsiteUrl(rawUrl: string): string {
  const s = String(rawUrl || '').trim();
  if (!s || isSocialWebsiteUrl(s)) return '';
  return s;
}

export function extractRootDomainFromUrl(rawUrl: string): string {
  const clean = sanitizeProjectWebsiteUrl(rawUrl);
  if (!clean) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const host = String(u.hostname || '').toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
    if (!host || !host.includes('.') || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return '';
    return host;
  } catch {
    return '';
  }
}
