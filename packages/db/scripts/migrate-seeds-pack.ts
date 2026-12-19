/**
 * Helper for migrating legacy smart accounts, 13 PINNED_SEEDS, 80 3-chain pack entities
 * (explicitly reactivating the 4 Elysium hubs), endorsement edges, and 15 public TG channels.
 */

import type { DatabaseSync } from 'node:sqlite';
import { PINNED_SEEDS, PINNED_SEED_HANDLES, extractHandleString } from '@reson/core';

function wilsonLower95(hits: number, total: number): number {
  if (total <= 0) return 0;
  const z = 1.96;
  const p = Math.min(1, Math.max(0, hits / total));
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  return Math.max(0, Number(((center - spread) / denom).toFixed(4)));
}

export function importSmartAccountsAndPack(
  intelDb: DatabaseSync,
  legacySeeds: Record<string, unknown>[],
  syncSeeds: Record<string, unknown>[],
  nowIso: string,
): { reactivatedElysiumHubs: string[] } {
  const insertSmart = intelDb.prepare(`
    INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, weight, pinned_immune,
      entity_type, ecosystem_slug, cluster_tag, staff_role, slot_type,
      scout_style, org_or_title, background_note, ecosystems_json, avatar_url,
      followers, following_count, bio, following_head_json, last_tweet_id,
      hit_count, delta_hit_count, noise_count, total_followed, precision_rate,
      lead_score, noise_rate, endorse_weight, last_scanned_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET
      display_name = excluded.display_name,
      status = excluded.status,
      role = excluded.role,
      tier = excluded.tier,
      weight = excluded.weight,
      pinned_immune = MAX(smart_accounts.pinned_immune, excluded.pinned_immune),
      ecosystem_slug = CASE WHEN excluded.ecosystem_slug != '' THEN excluded.ecosystem_slug ELSE smart_accounts.ecosystem_slug END,
      cluster_tag = CASE WHEN excluded.cluster_tag != '' THEN excluded.cluster_tag ELSE smart_accounts.cluster_tag END,
      updated_at = excluded.updated_at
  `);

  const insertScore = intelDb.prepare(`
    INSERT INTO compounding_source_scores (
      handle, pinned_immune, sample_count, early_hits, wilson_lower_95,
      noise_ratio, avg_lead_hours, status, computed_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET
      pinned_immune = MAX(compounding_source_scores.pinned_immune, excluded.pinned_immune),
      sample_count = excluded.sample_count,
      early_hits = excluded.early_hits,
      wilson_lower_95 = excluded.wilson_lower_95,
      noise_ratio = excluded.noise_ratio,
      status = excluded.status,
      computed_at = excluded.computed_at
  `);

  for (const s of legacySeeds) {
    const handle = extractHandleString(s.handle);
    if (!handle) continue;
    const isPinned = PINNED_SEED_HANDLES.has(handle) ? 1 : 0;
    const statusRaw = String(s.status || 'active').toLowerCase();
    const status = ['active', 'probation', 'paused', 'demoted', 'rejected'].includes(statusRaw)
      ? statusRaw
      : 'active';
    const hits = Number(s.hit_count || 0);
    const noise = Number(s.noise_count || 0);
    const samples = Math.max(hits + noise, Number(s.total_followed || 0));

    insertSmart.run(
      handle,
      String(s.display_name || ''),
      status,
      String(s.role || 'scout'),
      String(s.tier || 'A'),
      Number(s.weight || 6),
      isPinned,
      String(s.entity_type || 'community_hunter'),
      String(s.ecosystem_slug || ''),
      String(s.cluster_tag || ''),
      String(s.staff_role || ''),
      String(s.slot_type || 'core'),
      String(s.scout_style || ''),
      String(s.org_or_title || ''),
      String(s.background_note || s.note || ''),
      String(s.ecosystems_json || '[]'),
      String(s.avatar_url || ''),
      Number(s.followers || 0),
      s.following_count === null || s.following_count === undefined ? null : Number(s.following_count),
      String(s.bio || ''),
      String(s.following_head_json || '[]'),
      String(s.last_tweet_id || ''),
      hits,
      Number(s.delta_hit_count || 0),
      noise,
      Number(s.total_followed || 0),
      Number(s.precision_rate || 0),
      Number(s.lead_score || 0),
      Number(s.noise_rate || 0),
      Number(s.endorse_weight || 0),
      String(s.last_scanned_at || ''),
      String(s.created_at || nowIso),
      String(s.updated_at || nowIso),
    );

    insertScore.run(
      handle,
      isPinned,
      samples,
      hits,
      wilsonLower95(hits, samples),
      Number(s.noise_rate || 0),
      status,
      nowIso,
    );
  }

  for (const pin of PINNED_SEEDS) {
    const handle = pin.handle.toLowerCase();
    intelDb
      .prepare(
        `INSERT INTO smart_accounts (
          handle, display_name, status, role, tier, weight, pinned_immune,
          background_note, created_at, updated_at
        ) VALUES (?, ?, 'active', ?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(handle) DO UPDATE SET pinned_immune = 1, status = 'active'`,
      )
      .run(handle, pin.handle, pin.role, pin.tier, pin.weight, pin.note, nowIso, nowIso);
    intelDb
      .prepare(
        `INSERT INTO compounding_source_scores (
          handle, pinned_immune, sample_count, early_hits, wilson_lower_95, status, computed_at
        ) VALUES (?, 1, 0, 0, 0, 'active', ?)
        ON CONFLICT(handle) DO UPDATE SET pinned_immune = 1, status = 'active'`,
      )
      .run(handle, nowIso);
  }

  const reactivatedElysiumHubs: string[] = [];
  const upsertPackSeed = intelDb.prepare(`
    INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, weight, pinned_immune,
      entity_type, ecosystem_slug, cluster_tag, staff_role, slot_type,
      scout_style, org_or_title, background_note, ecosystems_json,
      followers, bio, created_at, updated_at
    ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(handle) DO UPDATE SET
      display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE smart_accounts.display_name END,
      status = 'active',
      role = excluded.role,
      tier = excluded.tier,
      weight = MAX(smart_accounts.weight, excluded.weight),
      pinned_immune = MAX(smart_accounts.pinned_immune, excluded.pinned_immune),
      entity_type = excluded.entity_type,
      ecosystem_slug = excluded.ecosystem_slug,
      cluster_tag = excluded.cluster_tag,
      staff_role = excluded.staff_role,
      scout_style = excluded.scout_style,
      org_or_title = excluded.org_or_title,
      background_note = excluded.background_note,
      ecosystems_json = excluded.ecosystems_json,
      followers = MAX(smart_accounts.followers, excluded.followers),
      bio = CASE WHEN excluded.bio != '' THEN excluded.bio ELSE smart_accounts.bio END,
      updated_at = excluded.updated_at
  `);

  for (const ps of syncSeeds) {
    const handle = extractHandleString(ps.handle);
    if (!handle) continue;
    const isPinned = PINNED_SEED_HANDLES.has(handle) ? 1 : 0;
    if (String(ps.sync_action || '') === 'reactivate_rejected') {
      reactivatedElysiumHubs.push(handle);
    }
    upsertPackSeed.run(
      handle,
      String(ps.display_name || ''),
      String(ps.role || 'official'),
      String(ps.tier || 'A'),
      Number(ps.weight || 7.5),
      isPinned,
      String(ps.entity_type || 'founder_builder'),
      String(ps.ecosystem_slug || ''),
      String(ps.cluster_tag || ''),
      String(ps.staff_role || ''),
      String(ps.slot_type || 'core'),
      String(ps.scout_style || ''),
      String(ps.org_or_title || ''),
      String(ps.background_note || ''),
      String(ps.ecosystems_json || '[]'),
      Number(ps.followers || 0),
      String(ps.bio || ''),
      nowIso,
      nowIso,
    );
    intelDb
      .prepare(
        `INSERT INTO compounding_source_scores (
          handle, pinned_immune, sample_count, early_hits, wilson_lower_95, status, computed_at
        ) VALUES (?, ?, 0, 0, 0, 'active', ?)
        ON CONFLICT(handle) DO UPDATE SET status = 'active', computed_at = excluded.computed_at`,
      )
      .run(handle, isPinned, nowIso);
  }

  return { reactivatedElysiumHubs };
}

export function importEdgesAndTgChannels(
  intelDb: DatabaseSync,
  legacyEdges: Record<string, unknown>[],
  tgChannels: Record<string, unknown>[],
  nowIso: string,
): void {
  const insertEdge = intelDb.prepare(`
    INSERT OR REPLACE INTO endorsement_edges (
      entity_handle, target_handle, discovery_mode, source, source_type,
      cluster_tag, target_followers_at_seen, endorse_weight, first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const e of legacyEdges) {
    const entityHandle = extractHandleString(e.entity_handle);
    const targetHandle = extractHandleString(e.target_handle);
    if (!entityHandle || !targetHandle) continue;
    const mode = e.discovery_mode === 'baseline_sync' ? 'baseline_sync' : 'live_delta';
    insertEdge.run(
      entityHandle,
      targetHandle,
      mode,
      String(e.source || 'following_sync'),
      String(e.source_type || 'twitter_follow'),
      String(e.cluster_tag || ''),
      e.target_followers_at_seen === null || e.target_followers_at_seen === undefined
        ? null
        : Number(e.target_followers_at_seen),
      Number(e.endorse_weight || 0),
      String(e.first_seen_at || nowIso),
      String(e.last_seen_at || nowIso),
    );
  }

  const insertTg = intelDb.prepare(`
    INSERT OR REPLACE INTO public_tg_channels (
      channel_handle, public_url, title, subscribers_label,
      ecosystem_coverage_json, language, signal_type, status,
      latest_post_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
  `);
  for (const ch of tgChannels) {
    const chHandle = String(ch.channel_handle || '').trim().toLowerCase();
    if (!chHandle) continue;
    insertTg.run(
      chHandle,
      String(ch.public_url || `https://t.me/s/${chHandle}`),
      String(ch.title || chHandle),
      String(ch.subscribers || ''),
      JSON.stringify(ch.ecosystem_coverage || []),
      String(ch.language || 'en'),
      String(ch.signal_type || 'official_announcements'),
      String(ch.latest_post_at || ''),
      nowIso,
      nowIso,
    );
  }
}
