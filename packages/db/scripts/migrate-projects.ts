/**
 * Helper for migrating active recent-30d + S/A/following projects, living memory,
 * opportunities, FTS5 index, milestones, aliases, deleted tweet artifacts, profile changes,
 * and follower snapshots into `intel.db`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { extractHandleString, sanitizeUserFacingText } from '@reson/core';
import { upsertFtsDocument } from '../src/index.js';

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
}

function mapLegacyPoolTier(pool: string, grade: string): string {
  const p = String(pool || '').toLowerCase();
  const g = String(grade || '').toUpperCase();
  if (p === 'following') return 'tracked';
  if (p === 'watching') return 'featured';
  if (p === 'candidate' && (g === 'S' || g === 'A')) return 'featured';
  if (p === 'archived') return 'archived';
  if (p === 'rejected' || g === 'REJECT') return 'dropped';
  return 'observation';
}

function inferChainSlug(rawChain: string, handle: string): string {
  const s = `${rawChain || ''} ${handle || ''}`.toLowerCase();
  if (s.includes('elysium')) return 'elysium';
  if (s.includes('robinhood') || /_rh$|rh$/.test(handle.toLowerCase())) return 'robinhood';
  if (s.includes('zero') || s.includes('layerzero')) return 'zero';
  if (s.includes('hyperevm') || s.includes('hyperliquid')) return 'hyperevm';
  if (s.includes('base') || s.includes('clanker')) return 'base';
  if (s.includes('solana') || s.includes('sol')) return 'solana';
  if (s.includes('bsc') || s.includes('bnb')) return 'bsc';
  if (s.includes('monad')) return 'monad';
  if (s.includes('megaeth')) return 'megaeth';
  if (s.includes('arbitrum')) return 'arbitrum';
  if (s.includes('sui')) return 'sui';
  return '';
}

function mapMilestoneStatus(rawStatus: string, startsAt: string | null, endsAt: string | null): string {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (startsAt && !endsAt && (s === 'ended' || s === 'expired' || s === 'live' || s === 'active')) {
    return 'ongoing';
  }
  if (s === 'ongoing' || s === 'upcoming' || s === 'live' || s === 'ended' || s === 'tba') return s;
  if (s === 'active' || s === 'open') return 'live';
  if (s === 'expired' || s === 'closed') return startsAt && !endsAt ? 'ongoing' : 'ended';
  if (startsAt && !endsAt) return 'ongoing';
  return 'tba';
}

function mapAliasType(raw: string): string {
  const t = String(raw || '').toLowerCase();
  return ['x_rest_id', 'old_handle', 'handle_rename', 'domain', 'contract', 'cashtag'].includes(t)
    ? t
    : 'old_handle';
}

export function importProjectsAndArtifacts(
  intelDb: DatabaseSync,
  payload: {
    legacyProjects: Record<string, unknown>[];
    importedHandleSet: Set<string>;
    legacyMilestones: Record<string, unknown>[];
    legacyAliases: Record<string, unknown>[];
    legacyArtifacts: Record<string, unknown>[];
    legacyProfileChanges: Record<string, unknown>[];
    legacySnapshots: Record<string, unknown>[];
  },
  nowIso: string,
): { ftsIndexedDocs: number; milestonesImported: number; followerSnapshotsImported: number } {
  const insertProject = intelDb.prepare(`
    INSERT OR REPLACE INTO projects (
      handle, display_name, avatar_url, pool_tier, grade, opportunity_kind,
      chain_slug, chain_label, sector_narrative, mechanism_type, sub_narrative, stage,
      one_liner_zh, one_liner_en, why_worth_zh, why_worth_en,
      how_to_play_zh, how_to_play_en, risk_note_zh, risk_note_en,
      window_text_zh, window_text_en, website_url, canonical_root_domain,
      domain_verification_json, best_tweet_url, confidence, signal_score,
      first_seen_at, first_seen_followers, followers_24h_delta, followers_24h_pct,
      first_discoverer, veto_badges_json, cost_breakdown_json, security_alert_json,
      funding_verification_status, endorsement_summary_json, bot_grade, bot_ratio,
      bot_evidence_json, deleted_artifacts_json, rename_history_json, profile_json,
      last_researched_at, last_tweet_at, last_tracker_tweet_id, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const insertMemory = intelDb.prepare(`
    INSERT OR REPLACE INTO project_memory (
      project_handle, version, summary_zh, summary_en,
      living_doc_json, diff_history_json, provenance_json, evidence_refs_json,
      updated_by_agent, updated_at
    ) VALUES (?, 1, ?, ?, ?, '[]', ?, '[]', 'legacy_migration', ?)
  `);

  const insertOpp = intelDb.prepare(`
    INSERT OR REPLACE INTO opportunities (
      id, project_handle, kind, title_zh, title_en, summary_zh, summary_en,
      action_url, source_tweet_url, chain_slug, grade, pool_tier, signal_score,
      published_at, created_at, updated_at
    ) VALUES (?, ?, 'new_project', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let ftsIndexedDocs = 0;
  for (const p of payload.legacyProjects) {
    const handle = extractHandleString(p.handle);
    if (!handle) continue;
    const displayName = String(p.display_name || handle);
    const poolTier = mapLegacyPoolTier(String(p.pool || ''), String(p.grade || ''));
    const gradeRaw = String(p.grade || 'PENDING').toUpperCase();
    const grade = ['S', 'A', 'B', 'REJECT', 'PENDING'].includes(gradeRaw) ? gradeRaw : 'PENDING';
    const chainLabel = String(p.chain || '');
    const chainSlug = inferChainSlug(chainLabel, handle);
    const i18nEn = parseJsonSafe<Record<string, string>>(p.i18n_en_json, {});

    const oneLinerZh = sanitizeUserFacingText(String(p.one_liner || `${displayName} 早期 Web3 项目`), { lang: 'zh' });
    const oneLinerEn = sanitizeUserFacingText(
      String(i18nEn.one_liner || `Early-stage Web3 protocol ${displayName}${chainLabel ? ` on ${chainLabel}` : ''}`),
      { lang: 'en' },
    );
    const whyWorthZh = sanitizeUserFacingText(String(p.why_worth || ''), { lang: 'zh' });
    const whyWorthEn = sanitizeUserFacingText(String(i18nEn.why_worth || ''), { lang: 'en' });
    const howToPlayZh = sanitizeUserFacingText(String(p.how_to_play || ''), { lang: 'zh' });
    const howToPlayEn = sanitizeUserFacingText(String(i18nEn.how_to_play || ''), { lang: 'en' });
    const riskNoteZh = sanitizeUserFacingText(String(p.risk_note || ''), { lang: 'zh' });
    const riskNoteEn = sanitizeUserFacingText(String(i18nEn.risk_note || ''), { lang: 'en' });
    const windowZh = sanitizeUserFacingText(String(p.window_text || ''), { lang: 'zh' });
    const windowEn = sanitizeUserFacingText(String(i18nEn.window_text || ''), { lang: 'en' });

    const firstSeen = String(p.first_seen_at || nowIso);
    const updatedAt = String(p.updated_at || firstSeen);

    insertProject.run(
      handle,
      displayName,
      String(p.avatar_url || ''),
      poolTier,
      grade,
      'new_project',
      chainSlug,
      chainLabel,
      String(p.sector_narrative || p.category || ''),
      String(p.mechanism_type || ''),
      String(p.sub_narrative || ''),
      String(p.stage || ''),
      oneLinerZh,
      oneLinerEn,
      whyWorthZh,
      whyWorthEn,
      howToPlayZh,
      howToPlayEn,
      riskNoteZh,
      riskNoteEn,
      windowZh,
      windowEn,
      String(p.website_url || ''),
      String(p.canonical_root_domain || ''),
      String(p.domain_verification_json || '{}'),
      String(p.best_tweet_url || ''),
      Number(p.confidence || 0),
      Number(p.signal_score || 0),
      firstSeen,
      p.first_seen_followers === null || p.first_seen_followers === undefined ? null : Number(p.first_seen_followers),
      Number(p.followers_24h_delta || 0),
      Number(p.followers_24h_pct || 0),
      String(p.first_discoverer || ''),
      String(p.veto_badges_json || '{}'),
      String(p.cost_breakdown_json || '{}'),
      String(p.security_alert_json || '{}'),
      String(p.funding_verification_status || 'unannounced'),
      String(p.endorsement_summary_json || '{}'),
      String(p.bot_grade || 'unknown'),
      p.bot_ratio === null || p.bot_ratio === undefined ? null : Number(p.bot_ratio),
      String(p.bot_evidence_json || '[]'),
      String(p.deleted_artifacts_json || '[]'),
      String(p.rename_history_json || '[]'),
      String(p.profile_json || '{}'),
      String(p.last_researched_at || ''),
      String(p.last_tweet_at || ''),
      String(p.last_tracker_tweet_id || ''),
      firstSeen,
      updatedAt,
    );

    insertMemory.run(
      handle,
      oneLinerZh,
      oneLinerEn,
      JSON.stringify({ whyWorthZh, whyWorthEn, howToPlayZh, howToPlayEn, riskNoteZh, riskNoteEn }),
      JSON.stringify({ source: 'legacy_radar_db', migratedAt: nowIso }),
      updatedAt,
    );

    if (poolTier === 'featured' || poolTier === 'tracked' || grade === 'S' || grade === 'A') {
      insertOpp.run(
        `legacy:${handle}`,
        handle,
        `${displayName} · ${oneLinerZh.slice(0, 60)}`,
        `${displayName} · ${oneLinerEn.slice(0, 80)}`,
        oneLinerZh,
        oneLinerEn,
        String(p.website_url || ''),
        String(p.best_tweet_url || ''),
        chainSlug,
        grade,
        poolTier,
        Number(p.signal_score || 0),
        firstSeen,
        firstSeen,
        updatedAt,
      );
    }

    upsertFtsDocument(intelDb, {
      docId: `project:${handle}`,
      docType: 'project',
      projectHandle: handle,
      chainSlug,
      title: `${displayName} (@${handle})`,
      body: `${oneLinerZh}\n${oneLinerEn}\n${whyWorthZh}\n${howToPlayZh}\n${chainLabel}`,
    });
    ftsIndexedDocs += 1;
  }

  const insertMilestone = intelDb.prepare(`
    INSERT OR REPLACE INTO project_milestones (
      project_handle, stage_key, stage_name_zh, stage_name_en,
      starts_at, ends_at, time_label_zh, time_label_en,
      status, entry_url, source, source_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let milestonesImported = 0;
  for (const m of payload.legacyMilestones) {
    const handle = extractHandleString(m.project_handle);
    if (!handle || !payload.importedHandleSet.has(handle)) continue;
    const startsAt = m.start_time_iso ? String(m.start_time_iso) : null;
    const endsAt = m.end_time_iso ? String(m.end_time_iso) : null;
    const status = mapMilestoneStatus(String(m.status || ''), startsAt, endsAt);
    const stageName = String(m.stage_name || m.stage_key || 'Stage');
    const timeLabel = String(m.time_label || m.start_time_bj || 'TBA');
    insertMilestone.run(
      handle,
      String(m.stage_key || `stage_${milestonesImported}`),
      stageName,
      stageName,
      startsAt,
      endsAt,
      timeLabel,
      timeLabel,
      status,
      String(m.entry_url || ''),
      String(m.source || 'official_tweet'),
      String(m.source_url || ''),
      String(m.created_at || nowIso),
      String(m.updated_at || nowIso),
    );
    milestonesImported += 1;
  }

  const insertAlias = intelDb.prepare(`
    INSERT OR REPLACE INTO project_aliases (
      alias_type, alias_value, project_handle, source, first_seen_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const a of payload.legacyAliases) {
    const target = extractHandleString(a.target_handle || a.project_handle);
    const val = String(a.alias_value || '').trim().toLowerCase();
    if (!target || !val) continue;
    insertAlias.run(
      mapAliasType(String(a.alias_type || '')),
      val,
      target,
      String(a.source || 'legacy_migration'),
      String(a.first_seen_at || a.created_at || nowIso),
      String(a.updated_at || nowIso),
    );
  }

  const insertArtifact = intelDb.prepare(`
    INSERT OR REPLACE INTO tracked_tweet_artifacts (
      tweet_id, project_handle, author_handle, kind, text_excerpt,
      extracted_cas_json, extracted_urls_json, captured_at, last_checked_at,
      status, detected_deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const t of payload.legacyArtifacts) {
    const handle = extractHandleString(t.project_handle);
    const tweetId = String(t.tweet_id || '').trim();
    if (!handle || !tweetId) continue;
    const status = ['alive', 'deleted', 'check_error'].includes(String(t.status || ''))
      ? String(t.status)
      : 'alive';
    insertArtifact.run(
      tweetId,
      handle,
      extractHandleString(t.author_handle) || handle,
      String(t.kind || 'announcement'),
      String(t.text_excerpt || ''),
      String(t.extracted_cas_json || '[]'),
      String(t.extracted_urls_json || '[]'),
      String(t.captured_at || nowIso),
      String(t.last_checked_at || ''),
      status,
      String(t.detected_deleted_at || ''),
    );
  }

  const existingProfileSet = new Set(
    (
      intelDb
        .prepare('SELECT project_handle, field_name, detected_at FROM profile_changes')
        .all() as Array<{ project_handle: string; field_name: string; detected_at: string }>
    ).map((r) => `${r.project_handle}|${r.field_name}|${r.detected_at}`),
  );
  const insertProfileChange = intelDb.prepare(`
    INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const pc of payload.legacyProfileChanges) {
    const handle = extractHandleString(pc.project_handle);
    if (!handle) continue;
    const fieldName = String(pc.field_name || 'bio');
    const detectedAt = String(pc.detected_at || nowIso);
    const key = `${handle}|${fieldName}|${detectedAt}`;
    if (existingProfileSet.has(key)) continue;
    existingProfileSet.add(key);
    insertProfileChange.run(
      handle,
      fieldName,
      String(pc.old_val || ''),
      String(pc.new_val || ''),
      Number(pc.is_strong || 0),
      detectedAt,
    );
  }

  const existingSnapSet = new Set(
    (
      intelDb
        .prepare('SELECT project_handle, captured_at FROM follower_snapshots')
        .all() as Array<{ project_handle: string; captured_at: string }>
    ).map((r) => `${r.project_handle}|${r.captured_at}`),
  );
  const insertSnapshot = intelDb.prepare(`
    INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  let followerSnapshotsImported = 0;
  for (const sn of payload.legacySnapshots) {
    const handle = extractHandleString(sn.project_handle);
    if (!handle || !payload.importedHandleSet.has(handle)) continue;
    const capturedAt = String(sn.captured_at || nowIso);
    const key = `${handle}|${capturedAt}`;
    if (!existingSnapSet.has(key)) {
      existingSnapSet.add(key);
      insertSnapshot.run(
        handle,
        Number(sn.followers || 0),
        Number(sn.following || 0),
        Number(sn.tweets_count || 0),
        capturedAt,
      );
    }
    followerSnapshotsImported += 1;
  }

  return { ftsIndexedDocs, milestonesImported, followerSnapshotsImported };
}
