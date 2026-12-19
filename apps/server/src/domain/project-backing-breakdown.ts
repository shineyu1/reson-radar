/**
 * Wave 7 — Role-Gated Smart-Backing Breakdown (`关注阵容与机构背书`, <160L).
 * Non-Owner: strips `community_hunter`/`sensor` identities (`owner_scouts: null`), exposes public entities without `@handle`/`twitter_url` + `private_hunter_count`.
 * Owner: returns `owner_scouts` (up to 30 non-watery scouts) with `@handle`, `short_intro_zh`, and `twitter_url`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { SATIRICAL_OR_RETAIL_BIO_RE, UNVERIFIED_HUNTER_TITLE_RE } from '@reson/tools';
import { safeJsonParse } from './tracking-export.js';

export interface PublicBackingEntityDto {
  display_name: string; avatar_url: string; entity_type: string;
  role_label_zh: string; role_label_en: string; short_intro_zh: string; short_intro_en: string;
}
export interface OwnerBackingScoutDto {
  handle: string; display_name: string; avatar_url: string; tier: string; entity_type: string;
  short_intro_zh: string; short_intro_en: string; twitter_url: string; pinned_immune: boolean;
}
export interface SmartBackingGroupedCountsDto {
  vc_count: number;
  builder_official_count: number;
  hunter_count: number;
  external_elite_count: number;
}
export interface SmartBackingRoleCountsDto {
  vc_fund: number;
  founder_builder: number;
  chain_official: number;
  launchpad_exchange: number;
  community_hunter: number;
  sensor: number;
}
export interface SmartBackingBreakdownDto {
  total_count: number; public_entities: PublicBackingEntityDto[];
  private_hunter_count: number; owner_scouts: OwnerBackingScoutDto[] | null;
  grouped_counts: SmartBackingGroupedCountsDto;
  role_counts: SmartBackingRoleCountsDto;
}

const PUBLIC_TYPES = new Set(['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder']);
const ROLES: Readonly<Record<string, { zh: string; en: string }>> = Object.freeze({
  vc_fund: { zh: '风投机构', en: 'VC / Fund' }, chain_official: { zh: '公链官方', en: 'Chain Official' },
  launchpad_exchange: { zh: '平台与孵化', en: 'Platform / Incubator' }, founder_builder: { zh: '项目联创', en: 'Founder / Builder' },
  community_hunter: { zh: '早期猎手', en: 'Early Scout' }, sensor: { zh: '情报信源', en: 'Signal Source' },
});
const CHAIN_ZH: Readonly<Record<string, string>> = Object.freeze({
  giwa_kr: 'GIWA', giwa: 'GIWA', zero: 'Zero', elysium: 'Elysium', hyperevm: 'HyperEVM',
  robinhood: 'Robinhood', btc_rgb: 'BTC生态', solana: 'Solana', bsc: 'BSC', eth_l2: '新公链', all_chain_roamer: '全链打新',
});
const TIER_RANK: Readonly<Record<string, number>> = Object.freeze({ S: 3, A: 2, B: 1 });

interface RawScout {
  handle: string; display_name: string; avatar_url: string; tier: string; entity_type: string;
  pinned_immune: number; power_score: number; org_or_title: string; scout_style: string;
  ecosystem_slug: string; chain_tags_json: string; hygiene_tier: string; status: string; radar_tier?: string;
}

function cleanIntro(raw: string, handleLower: string, entityType = ''): string {
  const s = String(raw || '').replace(/\[[^\]]*\]/g, '').replace(/@[a-zA-Z0-9_]+/g, '').replace(/https?:\/\/\S+/gi, '').trim();
  if (!s || /^[a-z0-9_\-\s]+$/i.test(s) || (handleLower.length >= 3 && s.toLowerCase().includes(handleLower))) return '';
  const segments = s.split(/[\/｜|·，,。]/).map((p) => p.trim()).filter((p) => p.length >= 2);
  for (const part of segments) {
    if (SATIRICAL_OR_RETAIL_BIO_RE.test(part)) continue;
    if (entityType === 'community_hunter' && UNVERIFIED_HUNTER_TITLE_RE.test(part)) continue;
    return part.length > 14 ? `${part.slice(0, 13)}…` : part;
  }
  return '';
}

function pickChain(ecoSlug: string, tagsJson: string): string {
  const eco = String(ecoSlug || '').trim().toLowerCase();
  if (eco && CHAIN_ZH[eco]) return CHAIN_ZH[eco];
  const tags = safeJsonParse<unknown[]>(tagsJson, []);
  for (const t of tags) {
    const k = String(t || '').trim().toLowerCase();
    if (k && k !== 'all_chain_roamer' && CHAIN_ZH[k]) return CHAIN_ZH[k];
  }
  return tags.some((t) => String(t).toLowerCase() === 'all_chain_roamer') ? '全链' : '';
}

function buildIntro(r: RawScout, isOwner: boolean): { zh: string; en: string } {
  const et = String(r.entity_type || 'community_hunter').toLowerCase();
  const role = ROLES[et] ?? ROLES.community_hunter;
  const tier = String(r.tier || 'A').toUpperCase();
  const hLow = r.handle.toLowerCase();
  const title = cleanIntro(r.org_or_title, hLow, et);
  const style = cleanIntro(r.scout_style, hLow, et);
  const chain = pickChain(r.ecosystem_slug, r.chain_tags_json);
  if (!isOwner) {
    const suffix = chain || (title && title !== role.zh && title.length <= 8 ? title : '');
    return { zh: suffix && !role.zh.includes(suffix) ? `${role.zh} · ${suffix}` : role.zh, en: chain ? `${role.en} · ${chain}` : role.en };
  }
  if (title) return { zh: title.length <= 12 ? title : `${title.slice(0, 11)}…`, en: `${tier}-Tier ${role.en}` };
  const prefix = et === 'community_hunter' ? `${tier}级猎手` : role.zh;
  const tag = style || (chain ? `擅长${chain}` : '');
  return { zh: tag ? `${prefix} · ${tag}` : prefix, en: `${tier}-Tier ${role.en}` };
}

export function buildSmartBackingBreakdown(
  intelDb: DatabaseSync, projectHandle: string, firstDiscoverer: string | null | undefined, isOwner: boolean,
): SmartBackingBreakdownDto {
  const target = String(projectHandle || '').trim().toLowerCase();
  if (!target) {
    return {
      total_count: 0, public_entities: [], private_hunter_count: 0, owner_scouts: isOwner ? [] : null,
      grouped_counts: { vc_count: 0, builder_official_count: 0, hunter_count: 0, external_elite_count: 0 },
      role_counts: { vc_fund: 0, founder_builder: 0, chain_official: 0, launchpad_exchange: 0, community_hunter: 0, sensor: 0 },
    };
  }

  const map = new Map<string, RawScout>();
  try {
    const cols = new Set((intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
    const pExpr = cols.has('scout_power_score') ? 'COALESCE(s.scout_power_score, s.weight, 10)' : 'COALESCE(s.weight, 10)';
    const hExpr = cols.has('hygiene_tier') ? `COALESCE(s.hygiene_tier, '')` : `''`;
    const tExpr = cols.has('chain_tags_json') ? `COALESCE(s.chain_tags_json, '[]')` : `'[]'`;
    const purExpr = cols.has('web3_purity') ? `COALESCE(s.web3_purity, 1)` : `1`;
    const rtExpr = cols.has('radar_tier') ? `COALESCE(s.radar_tier, '')` : `''`;
    const sel = `COALESCE(s.display_name, '') AS display_name, COALESCE(s.avatar_url, '') AS avatar_url, COALESCE(s.tier, 'A') AS tier,
      COALESCE(s.entity_type, 'community_hunter') AS entity_type, COALESCE(s.pinned_immune, 0) AS pinned_immune, ${pExpr} AS power_score,
      COALESCE(s.org_or_title, '') AS org_or_title, COALESCE(s.scout_style, '') AS scout_style,
      COALESCE(s.ecosystem_slug, '') AS ecosystem_slug, ${tExpr} AS chain_tags_json, ${hExpr} AS hygiene_tier, ${purExpr} AS web3_purity, ${rtExpr} AS radar_tier, COALESCE(s.status, 'active') AS status`;

    const edgeRows = intelDb.prepare(
      `SELECT LOWER(e.entity_handle) AS eh, COALESCE(s.handle, e.entity_handle) AS handle, ${sel}
       FROM endorsement_edges e LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
       WHERE LOWER(e.target_handle) = ? GROUP BY LOWER(e.entity_handle)`,
    ).all(target) as unknown as Array<RawScout & { eh: string; web3_purity?: number }>;
    for (const r of edgeRows) {
      const h = String(r.eh || '').trim().toLowerCase();
      const st = String(r.status || 'active').toLowerCase();
      if (!h || h === target || isDisabledSmartAccountHandle(h) || Number(r.web3_purity ?? 1) === 0 || ['paused', 'rejected', 'demoted', 'inactive'].includes(st) || String(r.hygiene_tier || '').toLowerCase() === 'watery') continue;
      map.set(h, { ...r, handle: String(r.handle || h).replace(/^@+/, '') });
    }

    const disc = String(firstDiscoverer || '').trim().replace(/^@+/, '').toLowerCase();
    if (disc && disc !== target && !disc.includes(':') && !isDisabledSmartAccountHandle(disc) && !map.has(disc)) {
      const d = intelDb.prepare(`SELECT s.handle, ${sel} FROM smart_accounts s WHERE LOWER(s.handle) = ? LIMIT 1`).get(disc) as (RawScout & { web3_purity?: number }) | undefined;
      if (d && String(d.status || '').toLowerCase() === 'active' && Number(d.web3_purity ?? 1) !== 0 && String(d.hygiene_tier || '').toLowerCase() !== 'watery') {
        map.set(disc, { ...d, handle: String(d.handle || disc).replace(/^@+/, '') });
      }
    }
  } catch { /* ignore minimal test schema */ }

  const sorted = Array.from(map.values()).sort(
    (a, b) => Number(b.pinned_immune || 0) - Number(a.pinned_immune || 0) || Number(b.power_score || 0) - Number(a.power_score || 0) ||
      (TIER_RANK[String(b.tier || '').toUpperCase()] ?? 0) - (TIER_RANK[String(a.tier || '').toUpperCase()] ?? 0),
  );

  const publicEntities: PublicBackingEntityDto[] = [];
  let privateHunterCount = 0;
  let vcCount = 0;
  let builderOfficialCount = 0;
  const roleCounts: SmartBackingRoleCountsDto = {
    vc_fund: 0, founder_builder: 0, chain_official: 0, launchpad_exchange: 0, community_hunter: 0, sensor: 0,
  };
  for (const s of sorted) {
    const rawEt = String(s.entity_type || 'community_hunter').toLowerCase();
    const et = rawEt === 'founder' ? 'founder_builder' : rawEt;
    const isDemotedFounder = et === 'founder_builder' && String(s.radar_tier || '').toLowerCase() === 'vault_only';
    const effectiveEt = isDemotedFounder ? 'community_hunter' : et;
    if (effectiveEt in roleCounts) roleCounts[effectiveEt as keyof SmartBackingRoleCountsDto] += 1;
    else roleCounts.community_hunter += 1;
    if (!PUBLIC_TYPES.has(effectiveEt)) { privateHunterCount += 1; continue; }
    if (effectiveEt === 'vc_fund') vcCount += 1;
    else builderOfficialCount += 1;
    if (publicEntities.length >= 16) continue;
    const role = ROLES[effectiveEt] ?? ROLES.founder_builder;
    const hLow = s.handle.toLowerCase();
    const rawName = String(s.display_name || '').trim();
    const safeName = !rawName || rawName.toLowerCase() === hLow || rawName.toLowerCase().includes(hLow) ? role.zh : rawName;
    const intro = buildIntro({ ...s, entity_type: effectiveEt }, false);
    publicEntities.push({
      display_name: safeName, avatar_url: String(s.avatar_url || '').startsWith('https://') ? String(s.avatar_url) : '',
      entity_type: effectiveEt, role_label_zh: role.zh, role_label_en: role.en, short_intro_zh: intro.zh, short_intro_en: intro.en,
    });
  }

  let externalEliteCount = 0;
  try {
    const pRow = intelDb.prepare(`SELECT inbound_elites_json FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(target) as { inbound_elites_json?: string } | undefined;
    const elites = safeJsonParse<unknown>(pRow?.inbound_elites_json || '[]', []);
    if (Array.isArray(elites)) {
      externalEliteCount = elites.filter((e) => {
        if (!e || typeof e !== 'object') return false;
        const kind = String((e as Record<string, unknown>).eliteKind ?? (e as Record<string, unknown>).elite_kind ?? '');
        return kind === 'external_tech_vc_elite';
      }).length;
    }
  } catch { /* ignore minimal schema without inbound_elites_json */ }

  const ownerScouts: OwnerBackingScoutDto[] | null = isOwner
    ? sorted.slice(0, 30).map((s) => {
        const cleanH = s.handle.replace(/^@+/, '');
        const intro = buildIntro(s, true);
        return {
          handle: cleanH, display_name: String(s.display_name || '').trim() || cleanH,
          avatar_url: String(s.avatar_url || '').startsWith('https://') ? String(s.avatar_url) : '',
          tier: String(s.tier || 'A').toUpperCase(), entity_type: String(s.entity_type || 'community_hunter').toLowerCase(),
          short_intro_zh: intro.zh, short_intro_en: intro.en, twitter_url: `https://x.com/${cleanH}`,
          pinned_immune: Number(s.pinned_immune || 0) === 1,
        };
      })
    : null;

  return {
    total_count: sorted.length, public_entities: publicEntities, private_hunter_count: privateHunterCount,
    owner_scouts: ownerScouts,
    grouped_counts: {
      vc_count: vcCount,
      builder_official_count: builderOfficialCount,
      hunter_count: privateHunterCount,
      external_elite_count: externalEliteCount,
    },
    role_counts: roleCounts,
  };
}
