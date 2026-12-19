/**
 * Reson V2.1 — Launchpad Wave 1 Idempotent Boot Seeding & Historical Mis-Drop Rescue (`<= 320L`).
 * 1. `seedLaunchpadWave1ScoutsOnce` (`v21_seed_launchpad_wave1_scouts`):
 *    Idempotently seeds public security auditors and emerging-chain ecosystem scouts.
 *    Never overwrites existing `owner_customized = 1` rows and never revives `rejected` rows.
 * 2. `rescueMisdroppedLaunchpadsWave1Once` (`v21_launchpad_wave1_rescue_r1`):
 *    Idempotently rescues historically parked / Pre-TGE-dropped / infra-misdropped / ticker-collision
 *    new launchpads (e.g. `@leptonpad`, `@Fateondotfun`, `@VoltaFamily`, `@Stoxesfun`) back to
 *    `observation`, clearing `zombie_flagged_at` and stale drop reasons.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  MATURE_PROTOCOL_FOLLOWER_FLOOR,
  classifyProjectSector,
  detectCanonicalHandleMismatch,
  hasRealAiSummary,
  isDisabledSmartAccountHandle,
  isLaunchpadNamingHandleOrWebsite,
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isSyntheticPlaceholderHandle,
  isThirdPartyLaunchpadHostUrl,
  normalizeIndependentLaunchpadFlag,
} from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import { SATIRICAL_OR_RETAIL_BIO_RE, classifyWeb3Purity, isPureNonCryptoNgoEntity } from '@reson/tools';
import { ensurePod1SmartAccountSchema } from '../agent-loop/smart-money-lifecycle.js';
import { isPersonalWalletOrTraderUrl } from '../agent-loop/follow-delta-funnel.js';

export const V21_LAUNCHPAD_WAVE1_SCOUT_SEED_ACTOR = 'v21_seed_launchpad_wave1_scouts';
export const V21_LAUNCHPAD_WAVE1_RESCUE_ACTOR = 'v21_launchpad_wave1_rescue_r1';

export interface Wave1ScoutSeedSpec {
  handle: string;
  displayName: string;
  category: 'auditor' | 'launchpad_hunter' | 'emerging_eco' | 'reactivate';
  tier: 'S' | 'A';
  weight: number;
  entityType: string;
  roleAxis: string;
  radarTier: 'elite_hunter' | 'vc_ecosystem' | 'founder_builder';
  playTags: readonly string[];
  chainTags: readonly string[];
  note: string;
}

export const WAVE1_LAUNCHPAD_SCOUT_SEEDS: ReadonlyArray<Wave1ScoutSeedSpec> = [
  // 7 Public Security Auditors
  { handle: '0xGuard', displayName: '0xGuard', category: 'auditor', tier: 'A', weight: 86, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'bsc', 'base', 'solana'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  { handle: 'CertiK', displayName: 'CertiK', category: 'auditor', tier: 'A', weight: 86, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'bsc', 'base', 'solana'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  { handle: 'PeckShield', displayName: 'PeckShield', category: 'auditor', tier: 'A', weight: 86, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'bsc', 'base', 'solana'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  { handle: 'SlowMist_Team', displayName: 'SlowMist', category: 'auditor', tier: 'A', weight: 86, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'bsc', 'base', 'solana'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  { handle: 'HackenClub', displayName: 'Hacken', category: 'auditor', tier: 'A', weight: 85, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'bsc', 'base', 'solana'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  { handle: 'SherlockDeFi', displayName: 'Sherlock', category: 'auditor', tier: 'A', weight: 86, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'base', 'arbitrum'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  { handle: 'CantinaXYZ', displayName: 'Cantina', category: 'auditor', tier: 'A', weight: 86, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe', 'security_audit'], chainTags: ['ethereum', 'base', 'solana'], note: 'Wave1 auditor seed: early pre-launch contract audit signals' },
  // Public Emerging-Chain Ecosystem Accounts
  { handle: 'risechain', displayName: 'RISE Chain', category: 'emerging_eco', tier: 'A', weight: 85, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe'], chainTags: ['rise'], note: 'Wave1 RISE ecosystem official scout' },
  { handle: 'StarkLaunchy', displayName: 'Launchy', category: 'emerging_eco', tier: 'A', weight: 84, entityType: 'founder_builder', roleAxis: 'founder_builder', radarTier: 'elite_hunter', playTags: ['launchpad_snipe'], chainTags: ['starknet'], note: 'Wave1 Starknet head launchpad scout' },
  { handle: 'StarknetEco', displayName: 'StarknetEco', category: 'emerging_eco', tier: 'A', weight: 84, entityType: 'vc_fund', roleAxis: 'vc_angel', radarTier: 'elite_hunter', playTags: ['launchpad_snipe'], chainTags: ['starknet'], note: 'Wave1 Starknet ecosystem scout' },
];

export interface Wave1ScoutSeedSummary {
  total: number;
  inserted: number;
  updated: number;
  reactivated: number;
  skipped_owner_customized: number;
  skipped_rejected: number;
  unchanged: number;
}

function parseTags(raw: unknown): string[] {
  try {
    const arr = JSON.parse(String(raw || '[]')) as unknown;
    return Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function mergeUniqueTags(primary: readonly string[], existing: readonly string[], cap = 6): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of [...primary, ...existing]) {
    const clean = String(t || '').trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= cap) break;
  }
  return out;
}

export function seedLaunchpadWave1ScoutsOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): Wave1ScoutSeedSummary {
  ensurePod1SmartAccountSchema(intelDb);
  const summary: Wave1ScoutSeedSummary = {
    total: WAVE1_LAUNCHPAD_SCOUT_SEEDS.length,
    inserted: 0,
    updated: 0,
    reactivated: 0,
    skipped_owner_customized: 0,
    skipped_rejected: 0,
    unchanged: 0,
  };

  const cols = new Set(
    (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>)
      .map((c) => String(c.name || '').toLowerCase()),
  );
  const hasRadarTier = cols.has('radar_tier');
  const hasWatcherScore = cols.has('watcher_quality_score');
  const hasWeb3Purity = cols.has('web3_purity');

  const selectStmt = intelDb.prepare(`
    SELECT handle, COALESCE(status, 'active') AS status, COALESCE(tier, 'B') AS tier,
           COALESCE(weight, 0) AS weight, COALESCE(scout_power_score, 0) AS scout_power_score,
           COALESCE(role_axis, '') AS role_axis, COALESCE(entity_type, '') AS entity_type,
           COALESCE(play_tags_json, '[]') AS play_tags_json, COALESCE(chain_tags_json, '[]') AS chain_tags_json,
           COALESCE(owner_customized, 0) AS owner_customized,
           ${hasRadarTier ? `COALESCE(radar_tier, '')` : `''`} AS radar_tier,
           ${hasWatcherScore ? `COALESCE(watcher_quality_score, 0)` : `0`} AS watcher_quality_score
    FROM smart_accounts WHERE LOWER(handle) = LOWER(?) LIMIT 1
  `);

  for (const seed of WAVE1_LAUNCHPAD_SCOUT_SEEDS) {
    const cleanHandle = seed.handle.trim().replace(/^@+/, '').toLowerCase();
    if (isDisabledSmartAccountHandle(cleanHandle)) {
      summary.skipped_rejected += 1;
      continue;
    }
    const existing = selectStmt.get(cleanHandle) as Record<string, unknown> | undefined;

    if (!existing) {
      const colNames = [
        'handle', 'display_name', 'status', 'role', 'tier', 'weight', 'scout_power_score',
        'entity_type', 'role_axis', 'play_tags_json', 'chain_tags_json', 'background_note',
        'owner_customized', 'created_at', 'updated_at',
      ];
      const values: Array<string | number | null> = [
        cleanHandle, seed.displayName, 'active', 'scout', seed.tier, seed.weight, seed.weight,
        seed.entityType, seed.roleAxis, JSON.stringify([...seed.playTags]), JSON.stringify([...seed.chainTags]),
        seed.note, 0, nowIso, nowIso,
      ];
      if (hasRadarTier) { colNames.push('radar_tier'); values.push(seed.radarTier); }
      if (hasWatcherScore) { colNames.push('watcher_quality_score'); values.push(seed.weight); }
      if (hasWeb3Purity) { colNames.push('web3_purity'); values.push(1); }
      intelDb.prepare(`INSERT INTO smart_accounts (${colNames.join(', ')}) VALUES (${colNames.map(() => '?').join(', ')})`).run(...values);
      summary.inserted += 1;
      continue;
    }

    const curStatus = String(existing.status || '').trim().toLowerCase();
    if (curStatus === 'rejected') {
      summary.skipped_rejected += 1;
      continue;
    }

    const isOwnerCustom = Number(existing.owner_customized || 0) === 1;
    const curRadar = String(existing.radar_tier || '').trim().toLowerCase();
    if (seed.category === 'reactivate') {
      const needsReactivate = curStatus !== 'active' || (hasRadarTier && curRadar === 'vault_only');
      if (!needsReactivate) {
        summary.unchanged += 1;
        continue;
      }
      const nextPlays = JSON.stringify(mergeUniqueTags(seed.playTags, parseTags(existing.play_tags_json)));
      const setSql = hasRadarTier
        ? `status = 'active', radar_tier = CASE WHEN COALESCE(radar_tier, '') IN ('', 'vault_only') THEN ? ELSE radar_tier END, play_tags_json = ?, updated_at = ?`
        : `status = 'active', play_tags_json = ?, updated_at = ?`;
      const params = hasRadarTier ? [seed.radarTier, nextPlays, nowIso, String(existing.handle)] : [nextPlays, nowIso, String(existing.handle)];
      intelDb.prepare(`UPDATE smart_accounts SET ${setSql} WHERE handle = ?`).run(...params);
      summary.reactivated += 1;
      continue;
    }

    if (isOwnerCustom) {
      summary.skipped_owner_customized += 1;
      continue;
    }

    const nextWeight = Math.max(Number(existing.weight || 0), seed.weight);
    const nextPower = Math.max(Number(existing.scout_power_score || 0), seed.weight);
    const nextTier = String(existing.tier || '').toUpperCase() === 'S' ? 'S' : seed.tier;
    const nextPlays = JSON.stringify(mergeUniqueTags(seed.playTags, parseTags(existing.play_tags_json)));
    const nextChains = JSON.stringify(mergeUniqueTags(seed.chainTags, parseTags(existing.chain_tags_json)));
    const nextRadar = curRadar && curRadar !== 'vault_only' ? curRadar : seed.radarTier;
    const changed =
      curStatus !== 'active' ||
      String(existing.tier || '').toUpperCase() !== nextTier ||
      Number(existing.weight || 0) !== nextWeight ||
      Number(existing.scout_power_score || 0) !== nextPower ||
      String(existing.play_tags_json || '[]') !== nextPlays ||
      String(existing.chain_tags_json || '[]') !== nextChains ||
      (hasRadarTier && curRadar !== nextRadar);

    if (!changed) {
      summary.unchanged += 1;
      continue;
    }

    const updates = [
      `status = 'active'`, `tier = ?`, `weight = ?`, `scout_power_score = ?`,
      `play_tags_json = ?`, `chain_tags_json = ?`, `updated_at = ?`,
    ];
    const params: Array<string | number | null> = [nextTier, nextWeight, nextPower, nextPlays, nextChains, nowIso];
    if (hasRadarTier) { updates.push(`radar_tier = ?`); params.push(nextRadar); }
    if (hasWatcherScore) { updates.push(`watcher_quality_score = MAX(COALESCE(watcher_quality_score, 0), ?)`); params.push(seed.weight); }
    if (hasWeb3Purity) { updates.push(`web3_purity = 1`); }
    params.push(String(existing.handle));
    intelDb.prepare(`UPDATE smart_accounts SET ${updates.join(', ')} WHERE handle = ?`).run(...params);
    summary.updated += 1;
  }

  return summary;
}

const MATURE_GIANT_LAUNCHPAD_HANDLES = new Set([
  'pumpdotfun', 'pumpfun', 'four_meme_', 'fourdotmemezh', 'flapdotsh',
  'bonk_fun', 'bagsapp', 'believeapp', 'clankeronbase', 'clanker_world',
  'virtuals_io', 'raydiumprotocol', 'meteoraag', 'pancakefi', 'pinkecosystem',
]);

const HARD_SCAM_DROP_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam/i;

export interface Wave1LaunchpadRescueSummary {
  scanned: number;
  rescued_count: number;
  rescued_handles: string[];
}

export function rescueMisdroppedLaunchpadsWave1Once(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): Wave1LaunchpadRescueSummary {
  const summary: Wave1LaunchpadRescueSummary = { scanned: 0, rescued_count: 0, rescued_handles: [] };
  let cols: Set<string>;
  try {
    cols = new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return summary;
  }

  const sel = (name: string, fallback = `''`) => (cols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  const rows = intelDb.prepare(`
    SELECT handle, ${sel('display_name')} AS display_name, ${sel('pool_tier')} AS pool_tier,
           ${sel('grade')} AS grade, ${sel('sector_narrative')} AS sector_narrative,
           ${sel('mechanism_type')} AS mechanism_type, ${sel('sub_narrative')} AS sub_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url, ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('affiliated_project_handle')} AS affiliated_project_handle,
           ${sel('is_independent_launchpad', 'NULL')} AS is_independent_launchpad
    FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) IN ('parked', 'archived', 'dropped')
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;
  const toRescue: Array<{ handle: string; fromTier: string; fromGrade: string }> = [];

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean || MATURE_GIANT_LAUNCHPAD_HANDLES.has(clean) || isMajorInfraOrChainHandle(clean)) continue;

    const followers = Math.max(Number(r.current_followers || 0) || 0, Number(r.first_seen_followers || 0) || 0);
    if (followers >= MATURE_PROTOCOL_FOLLOWER_FLOOR) continue;

    const website = String(r.website_url || '').trim();
    if (isPersonalWalletOrTraderUrl(website, clean) || isThirdPartyLaunchpadHostUrl(clean, website)) continue;
    if (isNonProtocolEntityKind(r.entity_kind as string | null) || String(r.affiliated_project_handle || '').trim()) continue;
    if (isSyntheticPlaceholderHandle({ handle: clean, display_name: String(r.display_name || ''), website_url: website, entity_kind: r.entity_kind as string | null, sector_narrative: String(r.sector_narrative || ''), one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''), current_followers: Number(r.current_followers || 0), first_seen_followers: Number(r.first_seen_followers || 0) })) continue;
    if (normalizeIndependentLaunchpadFlag(r.is_independent_launchpad as number | null) === 0) continue;

    const oneZh = String(r.one_liner_zh || '');
    const oneEn = String(r.one_liner_en || '');
    const riskZh = String(r.risk_note_zh || '');
    const reasonZh = String(r.pool_reason_zh || '');
    const disp = String(r.display_name || '');

    if (isPersonalOrNonPlayableAccount({ handle: clean, display_name: disp, website_url: website, sector_narrative: String(r.sector_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn, risk_note_zh: riskZh, pool_reason_zh: reasonZh })) continue;
    if (HARD_SCAM_DROP_RE.test(`${reasonZh} ${riskZh}`)) continue;
    if (SATIRICAL_OR_RETAIL_BIO_RE.test(`${oneZh} ${oneEn}`)) continue;
    if (classifyWeb3Purity({ handle: clean, displayName: disp, recentText: `${oneZh} ${oneEn} ${website}` }).web3Purity === 0) continue;
    if (isPureNonCryptoNgoEntity({ handle: clean, displayName: disp, oneLinerZh: oneZh, oneLinerEn: oneEn, websiteUrl: website }).isPureNgo) continue;

    const mismatch = detectCanonicalHandleMismatch(clean, `${disp}\n${oneZh}\n${oneEn}\n${riskZh}`);
    if (mismatch.mismatched) continue;

    const sector = classifyProjectSector({
      handle: clean, display_name: disp, website_url: website,
      sector_narrative: String(r.sector_narrative || ''), mechanism_type: String(r.mechanism_type || ''),
      sub_narrative: String(r.sub_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn,
      entity_kind: r.entity_kind as string | null, is_independent_launchpad: r.is_independent_launchpad as number | null,
    });
    const hasAi = hasRealAiSummary(oneZh, oneEn);
    const isLaunchpad =
      sector === 'meme_launchpad' ||
      (!hasAi && isLaunchpadNamingHandleOrWebsite(clean, website)) ||
      isMemeLaunchpadCandidate({ handle: clean, displayName: disp, website, sector_narrative: String(r.sector_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn, entity_kind: r.entity_kind as string | null, is_independent_launchpad: r.is_independent_launchpad as number | null });
    if (!isLaunchpad) continue;

    const fromTier = String(r.pool_tier || '').toLowerCase();
    const fromGrade = String(r.grade || '').toUpperCase();
    // Skip empty/wrong-handle stubs whose pool_reason explicitly cites another canonical handle (e.g. @volta -> @voltafamily)
    if (fromTier === 'dropped' && /官方账号实为\s*@|空号个人账号/i.test(reasonZh)) continue;

    toRescue.push({ handle, fromTier, fromGrade });
  }

  if (toRescue.length === 0) return summary;

  const setParts = [
    `pool_tier = 'observation'`,
    `grade = CASE WHEN UPPER(COALESCE(grade, '')) = 'REJECT' THEN 'B' ELSE grade END`,
    `updated_at = ?`,
  ];
  if (cols.has('pool_level')) setParts.push(`pool_level = 1`);
  if (cols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
  if (cols.has('pool_reason_zh')) setParts.push(`pool_reason_zh = 'Wave1 新发射台首波豁免与高召回直通自动回捞至观察池'`);
  if (cols.has('pool_reason_en')) setParts.push(`pool_reason_en = 'Rescued to observation via Wave 1 launchpad first-wave exemption & high-recall pass'`);
  const updStmt = intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE LOWER(handle) = LOWER(?)`);
  const transRepo = new ProjectTransitionRepository(intelDb);

  for (const item of toRescue) {
    const res = updStmt.run(nowIso, item.handle);
    if (Number(res.changes || 0) > 0) {
      summary.rescued_count += 1;
      summary.rescued_handles.push(item.handle);
      try {
        transRepo.record({
          projectHandle: item.handle,
          transitionType: 'pool_promotion',
          fromValue: item.fromTier,
          toValue: 'observation',
          reasonZh: 'Wave1 新发射台首波豁免与高召回直通自动回捞',
          reasonEn: 'Rescued to observation under Wave 1 launchpad exemption & high-recall pass',
          actor: V21_LAUNCHPAD_WAVE1_RESCUE_ACTOR,
          createdAt: nowIso,
        });
      } catch { /* minimal schema without project_state_transitions */ }
    }
  }

  return summary;
}
