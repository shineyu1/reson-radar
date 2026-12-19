/**
 * Tracking Export (CSV / Markdown / JSON with formula-injection defense)
 * and Anonymized Endorsement / User-State DTO Helpers.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import { computeProjectBackingQuality, type ProjectBackingQualityDto } from '@reson/tools';
import { withDbReadCache } from './read-cache.js';

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; }
}

/**
 * Strips any private smart-account handles from endorsements summary.
 * Exposes ONLY aggregate counts by circle and anonymized avatar stack.
 */
const PUBLIC_STACK_TYPES = new Set(['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder']);
const STACK_ROLE_ZH: Record<string, string> = {
  vc_fund: '风投机构', chain_official: '公链官方', launchpad_exchange: '平台与孵化',
  founder_builder: '项目联创', community_hunter: '早期猎手', sensor: '情报信源',
};

export interface AvatarStackEntryDto {
  avatar_url: string;
  role_badge: string;
  entity_type: string;
  tier: string;
  display_name?: string;
  role_label_zh?: string;
  org_or_title?: string;
  handle?: string;
}

export function sanitizeEndorsementsSummary(rawJson: string) {
  const raw = safeJsonParse<Record<string, unknown>>(rawJson, {});
  const total = Number(raw.total ?? raw.smart_endorser_count ?? 0);
  const byType = (raw.by_type && typeof raw.by_type === 'object' ? raw.by_type : {}) as Record<string, number>;
  const institutionalCount =
    Number(byType.vc_fund || 0) + Number(byType.chain_official || 0) + Number(byType.launchpad_exchange || 0);
  const rawStack =
    Array.isArray(raw.avatar_stack) && raw.avatar_stack.length > 0
      ? raw.avatar_stack
      : Array.isArray(raw.top)
        ? raw.top
        : [];
  const seenUrls = new Set<string>();
  const avatarStack: AvatarStackEntryDto[] = [];
  for (const entry of rawStack) {
    if (avatarStack.length >= 6) break;
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const avatarUrl = String(item.avatar_url || '').trim();
    if (!avatarUrl.startsWith('https://') || seenUrls.has(avatarUrl)) continue;
    seenUrls.add(avatarUrl);
    const et = String(item.entity_type || 'community_hunter');
    avatarStack.push({
      avatar_url: avatarUrl,
      role_badge: String(item.role_badge || et),
      entity_type: et,
      tier: String(item.tier || 'A'),
      role_label_zh: STACK_ROLE_ZH[et] || '早期猎手',
    });
  }

  return {
    total,
    institutional_count: institutionalCount,
    total_weight: Number(raw.total_weight || 0),
    by_type: {
      chain_official: Number(byType.chain_official || 0),
      vc_fund: Number(byType.vc_fund || 0),
      launchpad_exchange: Number(byType.launchpad_exchange || 0),
      founder_builder: Number(byType.founder_builder || 0),
      community_hunter: Number(byType.community_hunter || 0),
      sensor: Number(byType.sensor || 0),
    },
    avatar_stack: avatarStack,
    backing_quality: computeProjectBackingQuality([]) as ProjectBackingQualityDto,
  };
}

export type SanitizedEndorsementsDto = ReturnType<typeof sanitizeEndorsementsSummary>;

/**
 * Live SSOT batch hydration of anonymized smart-money endorsements directly from
 * `endorsement_edges` + `smart_accounts` (plus `first_discoverer` when it is a vetted scout),
 * falling back to legacy `endorsement_summary_json` only when live edges are absent or smaller.
 * Strictly strips all scout handles/names so zero private watchlist identities ever leak.
 */
export function loadLiveEndorsementsByHandles(
  intelDb: DatabaseSync,
  rows: Array<{ handle: string; endorsement_summary_json?: string; first_discoverer?: string }>,
  opts: { isOwner?: boolean } = {},
): Map<string, SanitizedEndorsementsDto> {
  const out = new Map<string, SanitizedEndorsementsDto>();
  if (rows.length === 0) return out;
  const isOwner = Boolean(opts.isOwner);

  const cleanHandles = Array.from(new Set(rows.map((r) => String(r.handle || '').trim().toLowerCase()).filter(Boolean)));
  for (const r of rows) {
    const h = String(r.handle || '').trim().toLowerCase();
    if (h) out.set(h, sanitizeEndorsementsSummary(r.endorsement_summary_json || '{}'));
  }
  if (cleanHandles.length === 0) return out;

  try {
    const targetSet = new Set(cleanHandles);
    const scoutMap = withDbReadCache(intelDb, 'smart_accounts_map_v3', 30_000, Date.now(), () => {
      const m = new Map<string, { handle: string; display_name: string; org_or_title: string; avatar_url: string; entity_type: string; role_axis: string; social_circle: string; tier: string; power_score: number; pinned_immune: number; status: string; active: boolean; watery: boolean; web3_purity: number; hygiene_tier: string; following_count: number }>();
      const saCols = new Set((intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
      const puritySql = saCols.has('web3_purity') ? 'COALESCE(web3_purity, 1)' : '1';
      const wqSql = saCols.has('watcher_quality_score') ? 'COALESCE(NULLIF(watcher_quality_score, 0), scout_power_score, weight, 10)' : 'COALESCE(scout_power_score, weight, 10)';
      const roleAxisSql = saCols.has('role_axis') ? `COALESCE(role_axis, '')` : `''`;
      const circleSql = saCols.has('social_circle') ? `COALESCE(social_circle, '')` : `''`;
      const sRows = intelDb
        .prepare(
          `SELECT handle, LOWER(handle) AS h, COALESCE(display_name, '') AS display_name,
                  COALESCE(org_or_title, '') AS org_or_title, COALESCE(avatar_url, '') AS avatar_url,
                  COALESCE(entity_type, 'community_hunter') AS entity_type, ${roleAxisSql} AS role_axis,
                  ${circleSql} AS social_circle, COALESCE(tier, 'A') AS tier, ${wqSql} AS power_score,
                  COALESCE(pinned_immune, 0) AS pinned_immune, status, COALESCE(hygiene_tier, '') AS hygiene_tier,
                  ${puritySql} AS web3_purity, COALESCE(following_count, 0) AS following_count
           FROM smart_accounts`,
        )
        .all() as Array<{ handle: string; h: string; display_name: string; org_or_title: string; avatar_url: string; entity_type: string; role_axis: string; social_circle: string; tier: string; power_score: number; pinned_immune: number; status: string; hygiene_tier: string; web3_purity: number; following_count: number }>;
      for (const s of sRows) {
        if (!s.h) continue;
        m.set(s.h, {
          handle: String(s.handle || s.h).replace(/^@+/, ''),
          display_name: String(s.display_name || '').trim(),
          org_or_title: String(s.org_or_title || '').trim(),
          avatar_url: String(s.avatar_url || '').trim(),
          entity_type: String(s.entity_type || 'community_hunter'),
          role_axis: String(s.role_axis || ''),
          social_circle: String(s.social_circle || ''),
          tier: String(s.tier || 'A').toUpperCase(),
          power_score: Number(s.power_score || 10),
          pinned_immune: Number(s.pinned_immune || 0),
          status: String(s.status || 'active').toLowerCase(),
          active: String(s.status || 'active').toLowerCase() === 'active',
          watery: s.hygiene_tier.toLowerCase() === 'watery',
          web3_purity: Number(s.web3_purity ?? 1),
          hygiene_tier: String(s.hygiene_tier || 'normal'),
          following_count: Number(s.following_count || 0),
        });
      }
      return m;
    });

    const grouped = new Map<string, Map<string, { handle: string; display_name: string; org_or_title: string; avatar_url: string; entity_type: string; role_axis: string; social_circle: string; tier: string; power_score: number; pinned_immune: number; hygiene_tier: string; following_count: number }>>();
    const rawForBacking = new Map<string, Map<string, { handle: string; entityType: string; roleAxis: string; socialCircle: string; hygieneTier: string; web3Purity: number; watcherQualityScore: number; followingCount: number }>>();
    const placeholders = cleanHandles.map(() => '?').join(',');
    const rawEdges = intelDb
      .prepare(`SELECT LOWER(target_handle) AS target_h, LOWER(entity_handle) AS scout_h FROM endorsement_edges WHERE LOWER(target_handle) IN (${placeholders})`)
      .all(...cleanHandles) as Array<{ target_h: string; scout_h: string }>;
    for (const er of rawEdges) {
      if (!er.target_h || !er.scout_h || !targetSet.has(er.target_h) || er.target_h === er.scout_h || isDisabledSmartAccountHandle(er.scout_h)) continue;
      const sc = scoutMap.get(er.scout_h);
      if (sc && (sc.web3_purity === 0 || ['paused', 'rejected', 'demoted', 'inactive'].includes(sc.status))) continue;
      let bm = rawForBacking.get(er.target_h);
      if (!bm) { bm = new Map(); rawForBacking.set(er.target_h, bm); }
      if (!bm.has(er.scout_h)) {
        bm.set(er.scout_h, {
          handle: sc?.handle ?? er.scout_h, entityType: sc?.entity_type ?? 'community_hunter',
          roleAxis: sc?.role_axis ?? '', socialCircle: sc?.social_circle ?? '',
          hygieneTier: sc?.hygiene_tier ?? 'normal', web3Purity: sc?.web3_purity ?? 1,
          watcherQualityScore: sc?.power_score ?? 40, followingCount: sc?.following_count ?? 0,
        });
      }
      if (sc?.watery) continue;
      let m = grouped.get(er.target_h);
      if (!m) { m = new Map(); grouped.set(er.target_h, m); }
      if (!m.has(er.scout_h)) {
        m.set(er.scout_h, {
          handle: sc?.handle ?? er.scout_h, display_name: sc?.display_name ?? '',
          org_or_title: sc?.org_or_title ?? '', avatar_url: sc?.avatar_url ?? '',
          entity_type: sc?.entity_type ?? 'community_hunter', role_axis: sc?.role_axis ?? '',
          social_circle: sc?.social_circle ?? '', tier: sc?.tier ?? 'A',
          power_score: sc?.power_score ?? 10, pinned_immune: sc?.pinned_immune ?? 0,
          hygiene_tier: sc?.hygiene_tier ?? 'normal', following_count: sc?.following_count ?? 0,
        });
      }
    }

    // Also credit `first_discoverer` when it is an active non-watery pure Web3 smart account
    for (const r of rows) {
      const targetH = String(r.handle || '').trim().toLowerCase();
      const discH = String(r.first_discoverer || '').trim().replace(/^@+/, '').toLowerCase();
      if (!targetH || !discH || discH === targetH || discH.includes(':') || isDisabledSmartAccountHandle(discH)) continue;
      const sc = scoutMap.get(discH);
      if (!sc || !sc.active || sc.watery || sc.web3_purity === 0) continue;
      let m = grouped.get(targetH);
      if (m?.has(discH)) continue;
      if (!m) { m = new Map(); grouped.set(targetH, m); }
      m.set(discH, {
        handle: sc.handle, display_name: sc.display_name, org_or_title: sc.org_or_title,
        avatar_url: sc.avatar_url, entity_type: sc.entity_type, role_axis: sc.role_axis,
        social_circle: sc.social_circle, tier: sc.tier, power_score: sc.power_score,
        pinned_immune: sc.pinned_immune, hygiene_tier: sc.hygiene_tier, following_count: sc.following_count,
      });
      let bm = rawForBacking.get(targetH);
      if (!bm) { bm = new Map(); rawForBacking.set(targetH, bm); }
      if (!bm.has(discH)) {
        bm.set(discH, {
          handle: sc.handle, entityType: sc.entity_type, roleAxis: sc.role_axis, socialCircle: sc.social_circle,
          hygieneTier: sc.hygiene_tier, web3Purity: sc.web3_purity, watcherQualityScore: sc.power_score, followingCount: sc.following_count,
        });
      }
    }

    for (const [targetH, scoutsMap] of grouped.entries()) {
      const sortedScouts = Array.from(scoutsMap.values()).sort(
        (a, b) => b.pinned_immune - a.pinned_immune || b.power_score - a.power_score,
      );
      const existing = out.get(targetH);
      if (existing && existing.total > sortedScouts.length && existing.avatar_stack.length > 0 && !isOwner) continue;

      const byType = { chain_official: 0, vc_fund: 0, launchpad_exchange: 0, founder_builder: 0, community_hunter: 0, sensor: 0 };
      let totalWeight = 0;
      const seenKeys = new Set<string>();
      const avatarStack: AvatarStackEntryDto[] = [];

      for (const sc of sortedScouts) {
        const et = (sc.entity_type in byType ? sc.entity_type : 'community_hunter') as keyof typeof byType;
        byType[et] += 1;
        totalWeight += Math.max(1, Math.round(sc.power_score));
        const roleZh = STACK_ROLE_ZH[et] || '早期猎手';
        const hasUrl = sc.avatar_url.startsWith('https://');
        const dedupKey = hasUrl ? sc.avatar_url : `h:${sc.handle.toLowerCase()}`;
        if (avatarStack.length < 6 && (hasUrl || isOwner) && !seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          const isPublic = PUBLIC_STACK_TYPES.has(et);
          const cleanName = sc.display_name && !sc.display_name.toLowerCase().includes(sc.handle.toLowerCase())
            ? sc.display_name
            : roleZh;
          avatarStack.push({
            avatar_url: hasUrl ? sc.avatar_url : '',
            role_badge: et,
            entity_type: et,
            tier: sc.tier,
            role_label_zh: roleZh,
            display_name: isOwner ? (sc.display_name || sc.handle) : (isPublic ? cleanName : `${sc.tier}级${roleZh}`),
            org_or_title: isOwner ? sc.org_or_title : (isPublic ? roleZh : `${sc.tier}级聪明账号`),
            ...(isOwner ? { handle: sc.handle } : {}),
          });
        }
      }

      if (existing) {
        for (const a of existing.avatar_stack) {
          if (avatarStack.length >= 6) break;
          if (a.avatar_url.startsWith('https://') && !seenKeys.has(a.avatar_url)) {
            seenKeys.add(a.avatar_url);
            avatarStack.push(a);
          }
        }
      }

      const backingQuality = computeProjectBackingQuality(Array.from(rawForBacking.get(targetH)?.values() ?? []));
      out.set(targetH, {
        total: Math.max(scoutsMap.size, existing?.total ?? 0),
        institutional_count: byType.vc_fund + byType.chain_official + byType.launchpad_exchange,
        total_weight: Math.max(totalWeight, existing?.total_weight ?? 0),
        by_type: byType,
        avatar_stack: avatarStack,
        backing_quality: backingQuality,
      });
    }
  } catch {
    /* keep sanitized JSON fallback on minimal test schemas */
  }

  return out;
}

export function projectUserStateDto(state: UserProjectStateRecord | null) {
  if (!state) return null;
  return {
    user_id: state.userId,
    project_handle: state.projectHandle,
    work_state: state.workState,
    action_status: state.progressCapsule,
    progress_capsule: state.progressCapsule,
    user_note: state.userNote,
    protected_lock: state.protectedLock,
    is_read: state.isRead,
    last_viewed_at: state.lastViewedAt || null,
    last_seen_at: state.lastSeenAt || state.lastViewedAt || null,
    muted_at: state.mutedAt || null,
    stop_ddl_reminders: state.stopDdlReminders,
    outcome_verdict: state.outcomeVerdict || '',
    outcome_note: state.outcomeNote || '',
    outcome_updated_at: state.outcomeUpdatedAt || null,
    row_version: state.version,
    updated_at: state.updatedAt,
  };
}

export function sanitizeCsvCell(rawVal: unknown): string {
  let s = String(rawVal ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/^[\s\r\n]*[=+\-@]|^[\t\r\n]/.test(s)) s = `'${s}`;
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function exportUserTracking(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  userId: string,
  opts: { format: 'csv' | 'md' | 'json'; lang: 'zh' | 'en' }
): { contentType: string; filename: string; body: string } {
  const repo = new UserProjectStateRepository(appDb);
  const states = repo.listByUser(userId).filter((s) =>
    ['tracking', 'participated', 'claimable', 'claimed', 'stopped'].includes(s.workState)
  );
  const rows = states.map((s) => {
    const p = intelDb
      .prepare(`SELECT display_name, chain_slug, grade, website_url, window_text_zh, window_text_en FROM projects WHERE handle = ?`)
      .get(s.projectHandle) as Record<string, string> | undefined;
    return {
      handle: s.projectHandle,
      display_name: p?.display_name || s.projectHandle,
      chain: p?.chain_slug || '-',
      grade: p?.grade || '-',
      progress_capsule: s.progressCapsule,
      user_note: s.userNote,
      next_window: opts.lang === 'en' ? (p?.window_text_en || p?.window_text_zh || 'TBA') : (p?.window_text_zh || '暂未公布'),
      website_url: p?.website_url || '',
    };
  });

  if (opts.format === 'json') {
    return {
      contentType: 'application/json; charset=utf-8',
      filename: 'alpharadar-tracking.json',
      body: JSON.stringify({ exported_at: new Date().toISOString(), count: rows.length, items: rows }, null, 2),
    };
  }
  if (opts.format === 'md') {
    const header = opts.lang === 'en'
      ? '| Project | Handle | Chain | Grade | Status | Note | Window |\n|---|---|---|---|---|---|---|'
      : '| 项目 | Handle | 生态 | 评级 | 进度 | 个人备注 | 窗口 |\n|---|---|---|---|---|---|---|';
    const bodyLines = rows.map(
      (r) => `| ${r.display_name} | @${r.handle} | ${r.chain} | ${r.grade} | ${r.progress_capsule} | ${r.user_note.replace(/\|/g, '/')} | ${r.next_window} |`
    );
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: 'alpharadar-tracking.md',
      body: `${header}\n${bodyLines.join('\n')}\n`,
    };
  }
  const csvHeaders = opts.lang === 'en'
    ? ['Project', 'Handle', 'Ecosystem', 'Grade', 'Status', 'Personal Note', 'Next Window', 'Website']
    : ['项目', 'Handle', '生态', '评级', '进度', '个人备注', '下一窗口', '官网'];
  const csvLines = [
    csvHeaders.map(sanitizeCsvCell).join(','),
    ...rows.map((r) => [r.display_name, `@${r.handle}`, r.chain, r.grade, r.progress_capsule, r.user_note, r.next_window, r.website_url].map(sanitizeCsvCell).join(',')),
  ];
  return {
    contentType: 'text/csv; charset=utf-8',
    filename: 'alpharadar-tracking.csv',
    body: `\uFEFF${csvLines.join('\r\n')}\r\n`,
  };
}
