/**
 * 3-Layer Chain Insider Graph Harvester (`chain-insider-harvester.ts`, <230L).
 * Harvests L1 Official/Exec/BD handles, L2 native S/A protocols, and L2 founder/operator
 * personal handles while keeping L3 private hunter handles count-only in public summaries.
 */

import { normHandle, safeJsonParse } from './types.js';
import {
  EXCLUDED_NON_PERSON_HANDLES, PROJECT_NEGATIVE_PREFIX_RE, ROLE_LABELS,
  classifyRoleFromText, splitBioClauses, type TeamMemberRole,
} from './team-discovery-rules.js';

export interface ChainInsiderSummary {
  l1_official_count: number; l2_protocol_count: number; l2_founder_ops_count: number; l3_hunter_count: number;
  public_official_and_founders: Array<{ handle: string; display_name: string; role_label_zh: string; project_handle?: string }>;
}

export interface ChainInsiderProjectRow {
  handle: string; display_name?: string | null; grade?: string | null; pool_tier?: string | null;
  signal_score?: number | null; followers?: number | null; current_followers?: number | null;
  bio?: string | null; description?: string | null; one_liner_zh?: string | null; one_liner_en?: string | null;
}

export interface ChainInsiderTeamMemberRow {
  project_handle: string; member_handle: string; display_name?: string | null;
  role?: string | null; role_label_zh?: string | null; confidence?: number | null;
}

export interface ExistingChainRosterLike {
  l1_official_handles?: string[]; l2_protocol_handles?: string[]; l3_hunter_handles?: string[];
  l1_official_handles_json?: string | null; l2_protocol_handles_json?: string | null; l3_hunter_handles_json?: string | null;
}

export interface HarvestedInsiderEntry {
  handle: string; display_name: string; layer: 'l1_official' | 'l2_founder_ops';
  role_axis: 'eco_official' | 'founder_builder'; role_label_zh: string; project_handle?: string;
  source: 'curated_seed' | 'existing_roster' | 'project_team_members' | 'project_bio_mention';
}

export interface HarvestChainInsiderGraphInput {
  chainSlug: string; projects?: ChainInsiderProjectRow[]; teamMembers?: ChainInsiderTeamMemberRow[];
  existingRoster?: ExistingChainRosterLike | null; maxL2Protocols?: number;
}

export interface HarvestChainInsiderGraphResult {
  chainSlug: string; l1OfficialHandles: string[]; l2ProtocolHandles: string[];
  l2FounderOps: HarvestedInsiderEntry[]; l2FounderOpsHandles: string[]; l3HunterHandles: string[];
  smartAccountCandidates: HarvestedInsiderEntry[]; summary: ChainInsiderSummary;
}

const FOCUS_L1_OFFICIAL_SEEDS: Readonly<Record<string, ReadonlyArray<{ handle: string; display_name: string; role_label_zh: string }>>> = Object.freeze({
  giwa: [
    { handle: 'giwa_by_upbit', display_name: 'GIWA by Upbit', role_label_zh: '链官方账号' },
    { handle: 'giwachain', display_name: 'GIWA Chain', role_label_zh: '链官方账号' },
  ],
  zero: [
    { handle: 'layerzero_core', display_name: 'LayerZero Core', role_label_zh: '链官方核心' },
    { handle: 'layerzero_labs', display_name: 'LayerZero Labs', role_label_zh: '链官方团队' },
    { handle: 'layerzero_fndn', display_name: 'LayerZero Foundation', role_label_zh: '生态基金会' },
    { handle: 'primordialaa', display_name: 'Bryan Pellegrino', role_label_zh: 'L1 联合创始人' },
    { handle: 'ryanzarick', display_name: 'Ryan Zarick', role_label_zh: 'L1 联合创始人' },
    { handle: 'caleb_banister', display_name: 'Caleb Banister', role_label_zh: 'L1 联合创始人' },
  ],
  elysium: [
    { handle: 'enter_elysium', display_name: 'Elysium', role_label_zh: '链官方账号' },
    { handle: 'kinetiq_xyz', display_name: 'Kinetiq', role_label_zh: '核心生态协议' },
    { handle: 'hyperfoundation', display_name: 'Hyper Foundation', role_label_zh: '生态基金会' },
  ],
});

const GENERIC_NOISE_HANDLES = new Set<string>([
  ...EXCLUDED_NON_PERSON_HANDLES,
  'uniswap', 'ethereum', 'eth', 'solana', 'sol', 'bitcoin', 'btc', 'arbitrum', 'optimism', 'base',
  'binance', 'coinbase', 'upbit', 'upbitglobal', 'dunamu', 'robinhoodapp', 'metamask', 'phantom',
  'opensea', 'coingecko', 'coinmarketcap', 'defillama', 'dexscreener', 'github', 'x', 'twitter',
  'telegram', 'discord', 't0dotfun', 'layerzero', 'giwa', 'elysium', 'zero', 'chainlink', 'aave',
  'makerdao', 'lido', 'curvefinance', 'pendle_fi', 'eigenlayer', 'morpholabs', 'polymarket',
]);

function parseHandleList(arr?: string[], json?: string | null): string[] {
  const raw = Array.isArray(arr) ? arr : safeJsonParse<unknown[]>(json, []);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const h = normHandle(typeof item === 'string' ? item : '');
    if (h && !seen.has(h)) { seen.add(h); out.push(h); }
  }
  return out;
}

function mapRoleLabelZh(role?: string | null, explicitZh?: string | null): string {
  const cleanExplicit = String(explicitZh || '').trim();
  if (cleanExplicit) return cleanExplicit;
  const key = String(role || '').trim().toLowerCase() as TeamMemberRole;
  if (key && ROLE_LABELS[key]) return ROLE_LABELS[key].zh;
  if (/co[-_ ]?founder/i.test(key)) return '联合创始人';
  if (/founder|ceo/i.test(key)) return '创始人';
  if (/cto|dev|eng/i.test(key)) return '核心开发';
  if (/ops|bd|growth|marketing|mod/i.test(key)) return '运营/增长';
  return '核心团队';
}

function extractBioFounderMentions(projectHandle: string, rawText: string): Array<{ handle: string; role: TeamMemberRole }> {
  if (!rawText) return [];
  const found: Array<{ handle: string; role: TeamMemberRole }> = [];
  const seen = new Set<string>();
  for (const clause of splitBioClauses(rawText)) {
    for (const m of clause.matchAll(/(?:^|[^a-z0-9_])@([a-z0-9_]{2,30})\b/gi)) {
      const h = normHandle(m[1]);
      if (!h || h === projectHandle || seen.has(h) || GENERIC_NOISE_HANDLES.has(h)) continue;
      const atIdx = (m.index ?? 0) + (m[0].startsWith('@') ? 0 : 1);
      const before = clause.slice(Math.max(0, atIdx - 65), atIdx);
      const after = clause.slice(atIdx + h.length + 1, Math.min(clause.length, atIdx + h.length + 45));
      if (PROJECT_NEGATIVE_PREFIX_RE.test(before)) continue;
      const beforeCue = before.replace(/(?:@[a-z0-9_]{2,30}\s*(?:,|&|\band\b|、|\/)\s*)+$/i, '').trim();
      let role = classifyRoleFromText(beforeCue);
      if (!role && /^\s*(?:\(|-|–|—|:|,)/.test(after)) {
        const paren = after.match(/^\s*\(([^)]{1,45})\)/);
        role = classifyRoleFromText(paren?.[1] || after);
      }
      if (!role || role === 'creator_studio') continue;
      seen.add(h);
      found.push({ handle: h, role });
    }
  }
  return found;
}

export function harvestChainInsiderGraph(input: HarvestChainInsiderGraphInput): HarvestChainInsiderGraphResult {
  const slug = String(input.chainSlug || '').trim().toLowerCase();
  const roster = input.existingRoster || null;
  const maxL2 = Math.max(1, Number(input.maxL2Protocols || 30));

  const l1Map = new Map<string, HarvestedInsiderEntry>();
  for (const seed of FOCUS_L1_OFFICIAL_SEEDS[slug] || []) {
    const h = normHandle(seed.handle);
    if (h) l1Map.set(h, { handle: h, display_name: seed.display_name, layer: 'l1_official', role_axis: 'eco_official', role_label_zh: seed.role_label_zh, source: 'curated_seed' });
  }
  for (const h of parseHandleList(roster?.l1_official_handles, roster?.l1_official_handles_json)) {
    if (!l1Map.has(h)) l1Map.set(h, { handle: h, display_name: `@${h}`, layer: 'l1_official', role_axis: 'eco_official', role_label_zh: '链官方账号', source: 'existing_roster' });
  }

  const projects = Array.isArray(input.projects) ? input.projects : [];
  const gScore = (g?: string | null) => (String(g || '').toUpperCase() === 'S' ? 2 : String(g || '').toUpperCase() === 'A' ? 1 : 0);
  const activeProjects = projects
    .filter((p) => {
      const h = normHandle(p?.handle), tier = String(p?.pool_tier || '').toLowerCase(), grade = String(p?.grade || '').toUpperCase();
      return Boolean(h) && !l1Map.has(h) && tier !== 'dropped' && tier !== 'archived' && grade !== 'REJECT';
    })
    .sort((a, b) => gScore(b.grade) - gScore(a.grade) || Number(b.signal_score || 0) - Number(a.signal_score || 0) || Number(b.current_followers ?? b.followers ?? 0) - Number(a.current_followers ?? a.followers ?? 0));

  const l2ProtocolHandles: string[] = [];
  const l2ProtocolSet = new Set<string>();
  const addL2 = (raw: string) => {
    const h = normHandle(raw);
    if (h && !l1Map.has(h) && !l2ProtocolSet.has(h) && l2ProtocolHandles.length < maxL2) { l2ProtocolSet.add(h); l2ProtocolHandles.push(h); }
  };
  for (const p of activeProjects) {
    const g = String(p.grade || '').toUpperCase(), t = String(p.pool_tier || '').toLowerCase();
    if (g === 'S' || g === 'A' || t === 'featured' || t === 'tracked') addL2(p.handle);
  }
  for (const h of parseHandleList(roster?.l2_protocol_handles, roster?.l2_protocol_handles_json)) addL2(h);

  const projectHandleSet = new Set(projects.map((p) => normHandle(p?.handle)).filter(Boolean));
  const founderMap = new Map<string, HarvestedInsiderEntry>();
  const addFounder = (entry: HarvestedInsiderEntry) => {
    if (!entry.handle || l1Map.has(entry.handle) || l2ProtocolSet.has(entry.handle) || GENERIC_NOISE_HANDLES.has(entry.handle)) return;
    if (entry.project_handle && entry.handle === entry.project_handle) return;
    const prev = founderMap.get(entry.handle);
    if (!prev || (prev.source === 'project_bio_mention' && entry.source === 'project_team_members')) founderMap.set(entry.handle, entry);
  };

  for (const tm of Array.isArray(input.teamMembers) ? input.teamMembers : []) {
    const projH = normHandle(tm?.project_handle), memH = normHandle(tm?.member_handle);
    if (!memH || (projectHandleSet.size > 0 && projH && !projectHandleSet.has(projH))) continue;
    addFounder({
      handle: memH, display_name: String(tm.display_name || '').trim() || `@${memH}`,
      layer: 'l2_founder_ops', role_axis: 'founder_builder', role_label_zh: mapRoleLabelZh(tm.role, tm.role_label_zh),
      project_handle: projH || undefined, source: 'project_team_members',
    });
  }
  for (const p of activeProjects) {
    const projH = normHandle(p.handle);
    const text = [p.bio, p.description, p.one_liner_zh, p.one_liner_en].filter(Boolean).join('\n');
    for (const m of extractBioFounderMentions(projH, text)) {
      addFounder({
        handle: m.handle, display_name: `@${m.handle}`, layer: 'l2_founder_ops', role_axis: 'founder_builder',
        role_label_zh: ROLE_LABELS[m.role].zh, project_handle: projH, source: 'project_bio_mention',
      });
    }
  }

  const l3HunterHandles = parseHandleList(roster?.l3_hunter_handles, roster?.l3_hunter_handles_json);
  const l1Entries = Array.from(l1Map.values()), l2FounderOps = Array.from(founderMap.values());
  const smartAccountCandidates = [...l1Entries, ...l2FounderOps];

  return {
    chainSlug: slug, l1OfficialHandles: l1Entries.map((e) => e.handle), l2ProtocolHandles,
    l2FounderOps, l2FounderOpsHandles: l2FounderOps.map((e) => e.handle), l3HunterHandles, smartAccountCandidates,
    summary: {
      l1_official_count: l1Entries.length, l2_protocol_count: l2ProtocolHandles.length,
      l2_founder_ops_count: l2FounderOps.length, l3_hunter_count: l3HunterHandles.length,
      public_official_and_founders: smartAccountCandidates.map((e) => ({
        handle: e.handle, display_name: e.display_name, role_label_zh: e.role_label_zh,
        ...(e.project_handle ? { project_handle: e.project_handle } : {}),
      })),
    },
  };
}
