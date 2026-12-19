/**
 * Campaign Access Gate, X Follow+Repost Auto-Verification, 7-Day Daily Retention Check,
 * Early Supporter Avatar Wall, and Owner Control Panel User Management.
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import { computeUserPlanAndQuotas, type UserRow } from '../middleware/auth-context.js';

export function resolveOwnerXUserId(env: Record<string, string | undefined> = process.env): string {
  return String(env.RESON_OWNER_X_USER_ID || env.RESON_OWNER_USER_ID || '').trim();
}

export function resolveDefaultTargetXHandle(env: Record<string, string | undefined> = process.env): string {
  return String(env.RESON_OWNER_X_HANDLE || '').replace(/^@+/, '').trim();
}

function resolvePublicAppHost(env: Record<string, string | undefined> = process.env): string {
  const raw = String(env.PUBLIC_APP_URL || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export const OWNER_X_USER_ID = resolveOwnerXUserId(process.env);

export interface CampaignSettings {
  gate_enabled: boolean;
  campaign_enabled: boolean;
  target_x_handle: string;
  target_tweet_url: string;
  retention_days_required: number;
  updated_at: string;
}

export interface UserCampaignGrantRow {
  user_id: string;
  x_username: string;
  grant_source: string;
  status: 'active' | 'revoked' | 'banned';
  proof_tweet_url: string;
  proof_tweet_id: string;
  verified_at: string;
  last_checked_at: string;
  retention_days: number;
  retention_locked_at: string;
  revoke_reason: string;
  updated_at: string;
}

export interface UserAccessState {
  has_access: boolean;
  access_reason: 'owner' | 'paid' | 'campaign' | 'manual' | 'open_gate' | 'locked' | 'revoked' | 'banned';
  gate_enabled: boolean;
  campaign_enabled: boolean;
  target_x_handle: string;
  target_tweet_url: string;
  retention_days: number;
  retention_days_required: number;
  retention_locked: boolean;
  proof_tweet_url: string;
  revoke_reason: string;
}

export function getCampaignSettings(appDb: DatabaseSync, nowMs = Date.now()): CampaignSettings {
  const row = appDb.prepare(`SELECT * FROM campaign_settings WHERE id = 1 LIMIT 1`).get() as {
    gate_enabled?: number;
    campaign_enabled?: number;
    target_x_handle?: string;
    target_tweet_url?: string;
    retention_days_required?: number;
    updated_at?: string;
  } | undefined;
  const defaultHandle = resolveDefaultTargetXHandle();
  if (!row) {
    const nowIso = new Date(nowMs).toISOString();
    appDb.prepare(`
      INSERT OR IGNORE INTO campaign_settings (id, gate_enabled, campaign_enabled, target_x_handle, target_tweet_url, retention_days_required, updated_at)
      VALUES (1, 1, 1, ?, '', 7, ?)
    `).run(defaultHandle, nowIso);
    return {
      gate_enabled: true,
      campaign_enabled: true,
      target_x_handle: defaultHandle,
      target_tweet_url: '',
      retention_days_required: 7,
      updated_at: nowIso,
    };
  }
  return {
    gate_enabled: Number(row.gate_enabled ?? 1) === 1,
    campaign_enabled: Number(row.campaign_enabled ?? 1) === 1,
    target_x_handle: String(row.target_x_handle || defaultHandle).replace(/^@+/, '').trim(),
    target_tweet_url: String(row.target_tweet_url || '').trim(),
    retention_days_required: Math.max(1, Number(row.retention_days_required || 7)),
    updated_at: String(row.updated_at || ''),
  };
}

export function updateCampaignSettings(
  appDb: DatabaseSync,
  patch: Partial<CampaignSettings>,
  nowMs = Date.now(),
): CampaignSettings {
  const cur = getCampaignSettings(appDb, nowMs);
  const next: CampaignSettings = {
    gate_enabled: patch.gate_enabled !== undefined ? Boolean(patch.gate_enabled) : cur.gate_enabled,
    campaign_enabled: patch.campaign_enabled !== undefined ? Boolean(patch.campaign_enabled) : cur.campaign_enabled,
    target_x_handle: patch.target_x_handle !== undefined
      ? String(patch.target_x_handle).replace(/^@+/, '').trim()
      : cur.target_x_handle,
    target_tweet_url: patch.target_tweet_url !== undefined ? String(patch.target_tweet_url).trim() : cur.target_tweet_url,
    retention_days_required: patch.retention_days_required !== undefined
      ? Math.max(1, Math.min(30, Math.trunc(Number(patch.retention_days_required) || 7)))
      : cur.retention_days_required,
    updated_at: new Date(nowMs).toISOString(),
  };
  appDb.prepare(`
    UPDATE campaign_settings
    SET gate_enabled = ?, campaign_enabled = ?, target_x_handle = ?, target_tweet_url = ?, retention_days_required = ?, updated_at = ?
    WHERE id = 1
  `).run(
    next.gate_enabled ? 1 : 0,
    next.campaign_enabled ? 1 : 0,
    next.target_x_handle,
    next.target_tweet_url,
    next.retention_days_required,
    next.updated_at,
  );
  return next;
}

export function computeUserAccessState(
  appDb: DatabaseSync,
  user: UserRow | null,
  nowMs = Date.now(),
): UserAccessState {
  const settings = getCampaignSettings(appDb, nowMs);
  const base = {
    gate_enabled: settings.gate_enabled,
    campaign_enabled: settings.campaign_enabled,
    target_x_handle: settings.target_x_handle,
    target_tweet_url: settings.target_tweet_url,
    retention_days_required: settings.retention_days_required,
    retention_days: 0,
    retention_locked: false,
    proof_tweet_url: '',
    revoke_reason: '',
  };

  if (!user) {
    return { ...base, has_access: !settings.gate_enabled, access_reason: settings.gate_enabled ? 'locked' : 'open_gate' };
  }

  const ownerXId = resolveOwnerXUserId();
  const isOwner = String(user.role || '').toLowerCase() === 'owner' || (Boolean(ownerXId) && String(user.x_user_id || '') === ownerXId);
  if (isOwner) {
    return { ...base, has_access: true, access_reason: 'owner', retention_locked: true };
  }

  const grant = appDb.prepare(`SELECT * FROM user_campaign_grants WHERE user_id = ? LIMIT 1`).get(user.id) as unknown as UserCampaignGrantRow | undefined;
  if (grant?.status === 'banned') {
    return { ...base, has_access: false, access_reason: 'banned', revoke_reason: grant.revoke_reason || '账号已被限制访问' };
  }

  const planInfo = computeUserPlanAndQuotas(user, nowMs);
  if (planInfo.is_pro) {
    return { ...base, has_access: true, access_reason: 'paid', retention_locked: true };
  }

  if (grant?.status === 'active') {
    const days = Math.max(grant.retention_days || 0, Math.floor((nowMs - Date.parse(grant.verified_at)) / 86_400_000));
    return {
      ...base,
      has_access: true,
      access_reason: grant.grant_source === 'manual' ? 'manual' : 'campaign',
      retention_days: Math.max(0, days),
      retention_locked: Boolean(grant.retention_locked_at) || grant.grant_source === 'manual',
      proof_tweet_url: grant.proof_tweet_url || '',
    };
  }

  if (!settings.gate_enabled) {
    return { ...base, has_access: true, access_reason: 'open_gate' };
  }

  if (grant?.status === 'revoked') {
    return {
      ...base,
      has_access: false,
      access_reason: 'revoked',
      proof_tweet_url: grant.proof_tweet_url || '',
      revoke_reason: grant.revoke_reason || '检测到转发或评论推文在 7 天内已删除，请重新完成后解锁',
    };
  }

  return { ...base, has_access: false, access_reason: 'locked' };
}

function parseXTweetUrl(rawUrl: string): { handle: string; tweetId: string; canonicalUrl: string } | null {
  const m = String(rawUrl || '').trim().match(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})\/status\/(\d{10,22})/i);
  if (!m) return null;
  return {
    handle: m[1]!,
    tweetId: m[2]!,
    canonicalUrl: `https://x.com/${m[1]}/status/${m[2]}`,
  };
}

export async function verifyAndUnlockCampaign(
  appDb: DatabaseSync,
  user: UserRow,
  opts: { proofUrl?: string; nowMs?: number; fetchFn?: typeof globalThis.fetch } = {},
) {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const settings = getCampaignSettings(appDb, nowMs);
  if (!settings.campaign_enabled) {
    throw new HttpError(403, 'CAMPAIGN_CLOSED', '当前免费活动已暂停，请直接升级 Pro 解锁');
  }

  const userHandle = String(user.x_username || '').replace(/^@+/, '').trim();
  if (!userHandle) {
    throw new HttpError(400, 'X_ACCOUNT_REQUIRED', '请先使用 X (Twitter) 账号登录');
  }

  const targetHandleLower = settings.target_x_handle.toLowerCase();
  let verifiedTweetUrl = '';
  let verifiedTweetId = '';

  const rawProof = String(opts.proofUrl || '').trim();
  if (rawProof) {
    const parsed = parseXTweetUrl(rawProof);
    if (!parsed) {
      throw new HttpError(400, 'INVALID_TWEET_URL', '请输入有效的 X 推文链接（例如 https://x.com/你的用户名/status/...）');
    }
    if (parsed.handle.toLowerCase() !== userHandle.toLowerCase()) {
      throw new HttpError(400, 'TWEET_AUTHOR_MISMATCH', `该推文属于 @${parsed.handle}，请提交你当前登录账号 @${userHandle} 发布的转发/评论链接`);
    }
    const resp = await fetchFn(`https://api.fxtwitter.com/${encodeURIComponent(parsed.handle)}/status/${parsed.tweetId}`, {
      headers: { 'User-Agent': 'ResonVerifier/1.0' },
      signal: AbortSignal.timeout(12_000),
    }).catch(() => null);
    if (!resp || !resp.ok) {
      throw new HttpError(400, 'TWEET_NOT_FOUND', '未检测到该公开推文，请确认推文已发布且账号未设为私密');
    }
    const body = (await resp.json().catch(() => ({}))) as {
      tweet?: {
        text?: string;
        replying_to?: string | null;
        quote?: { author?: { screen_name?: string } } | null;
        author?: { screen_name?: string };
      };
    };
    const tw = body.tweet;
    if (!tw) {
      throw new HttpError(400, 'TWEET_NOT_FOUND', '无法读取该推文内容，请确认推文为公开可见');
    }
    const authorMatch = String(tw.author?.screen_name || '').toLowerCase() === userHandle.toLowerCase();
    if (!authorMatch) {
      throw new HttpError(400, 'TWEET_AUTHOR_MISMATCH', `该推文作者并非 @${userHandle}`);
    }
    const blob = [
      tw.text || '',
      tw.replying_to || '',
      tw.quote?.author?.screen_name || '',
    ].join(' ').toLowerCase();
    const publicHost = resolvePublicAppHost();
    const matchedTarget = (Boolean(targetHandleLower) && blob.includes(targetHandleLower)) || (Boolean(publicHost) && blob.includes(publicHost));
    if (!matchedTarget) {
      throw new HttpError(
        400,
        'TWEET_TARGET_MISMATCH',
        `未在该推文中检测到对 @${settings.target_x_handle} 的转发/引用或评论，请确认转发或评论 @${settings.target_x_handle} 后再验证`,
      );
    }
    verifiedTweetUrl = parsed.canonicalUrl;
    verifiedTweetId = parsed.tweetId;
  } else {
    // Auto-check user's recent public posts via X syndication timeline
    const synResp = await fetchFn(
      `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(userHandle)}`,
      { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10_000) },
    ).catch(() => null);
    const html = synResp && synResp.ok ? await synResp.text().catch(() => '') : '';
    const lowerHtml = html.toLowerCase();
    const publicHost = resolvePublicAppHost();
    const matchedTimeline = (Boolean(targetHandleLower) && lowerHtml.includes(targetHandleLower)) || (Boolean(publicHost) && lowerHtml.includes(publicHost));
    if (matchedTimeline) {
      const idMatch = targetHandleLower
        ? html.match(new RegExp(`"id_str":"(\\d{15,22})"[^}]{0,1200}${targetHandleLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'))
        : null;
      verifiedTweetId = idMatch?.[1] || '';
      verifiedTweetUrl = verifiedTweetId ? `https://x.com/${userHandle}/status/${verifiedTweetId}` : `https://x.com/${userHandle}`;
    } else {
      throw new HttpError(
        400,
        'PROOF_LINK_NEEDED',
        `暂未在 @${userHandle} 公开时间线自动检测到转发/评论（X 接口存在几分钟延迟），请直接把你的转发或评论链接粘贴到下方输入框，立刻秒过！`,
      );
    }
  }

  appDb.prepare(`
    INSERT INTO user_campaign_grants (
      user_id, x_username, grant_source, status, proof_tweet_url, proof_tweet_id,
      verified_at, last_checked_at, retention_days, retention_locked_at, revoke_reason, updated_at
    ) VALUES (?, ?, 'campaign', 'active', ?, ?, ?, ?, 0, '', '', ?)
    ON CONFLICT(user_id) DO UPDATE SET
      x_username = excluded.x_username,
      grant_source = 'campaign',
      status = 'active',
      proof_tweet_url = excluded.proof_tweet_url,
      proof_tweet_id = excluded.proof_tweet_id,
      verified_at = excluded.verified_at,
      last_checked_at = excluded.last_checked_at,
      retention_days = 0,
      retention_locked_at = '',
      revoke_reason = '',
      updated_at = excluded.updated_at
  `).run(user.id, userHandle, verifiedTweetUrl, verifiedTweetId, nowIso, nowIso, nowIso);

  return {
    unlocked: true,
    proof_tweet_url: verifiedTweetUrl,
    access: computeUserAccessState(appDb, user, nowMs),
  };
}

export async function runDailyRetentionCheck(
  appDb: DatabaseSync,
  opts: { nowMs?: number; fetchFn?: typeof globalThis.fetch } = {},
) {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const settings = getCampaignSettings(appDb, nowMs);

  const rows = appDb.prepare(`
    SELECT * FROM user_campaign_grants
    WHERE status = 'active' AND grant_source = 'campaign' AND (retention_locked_at IS NULL OR retention_locked_at = '')
  `).all() as unknown as UserCampaignGrantRow[];

  let checked = 0;
  let graduated = 0;
  let revoked = 0;

  for (const row of rows) {
    checked++;
    const daysHeld = Math.max(0, Math.floor((nowMs - Date.parse(row.verified_at)) / 86_400_000));
    let stillAlive = true;

    if (row.proof_tweet_id && row.x_username) {
      const resp = await fetchFn(
        `https://api.fxtwitter.com/${encodeURIComponent(row.x_username)}/status/${row.proof_tweet_id}`,
        { headers: { 'User-Agent': 'ResonRetentionBot/1.0' }, signal: AbortSignal.timeout(10_000) },
      ).catch(() => null);
      if (resp && (resp.status === 404 || resp.status === 410)) {
        stillAlive = false;
      }
    }

    if (!stillAlive) {
      revoked++;
      appDb.prepare(`
        UPDATE user_campaign_grants
        SET status = 'revoked', last_checked_at = ?, retention_days = ?, revoke_reason = ?, updated_at = ?
        WHERE user_id = ?
      `).run(nowIso, daysHeld, `转发/评论推文在 ${settings.retention_days_required} 天留存期内已删除`, nowIso, row.user_id);
    } else if (daysHeld >= settings.retention_days_required) {
      graduated++;
      appDb.prepare(`
        UPDATE user_campaign_grants
        SET last_checked_at = ?, retention_days = ?, retention_locked_at = ?, updated_at = ?
        WHERE user_id = ?
      `).run(nowIso, daysHeld, nowIso, nowIso, row.user_id);
    } else {
      appDb.prepare(`
        UPDATE user_campaign_grants
        SET last_checked_at = ?, retention_days = ?, updated_at = ?
        WHERE user_id = ?
      `).run(nowIso, daysHeld, nowIso, row.user_id);
    }
  }

  return { checked, graduated, revoked, checked_at: nowIso };
}

export function listEarlyUsersWall(appDb: DatabaseSync, limit = 60) {
  const safeLimit = Math.max(1, Math.min(120, Math.trunc(limit)));
  const rows = appDb.prepare(`
    SELECT u.id, u.x_username, u.x_avatar_url, u.display_name, u.created_at,
           g.status AS grant_status, g.verified_at
    FROM users u
    LEFT JOIN user_campaign_grants g ON g.user_id = u.id
    WHERE u.x_username IS NOT NULL AND u.x_username != ''
      AND (u.role = 'owner' OR u.plan_code != 'free' OR g.status = 'active')
    ORDER BY COALESCE(g.verified_at, u.created_at) DESC
    LIMIT ?
  `).all(safeLimit) as Array<{
    x_username: string;
    x_avatar_url: string;
    display_name: string;
    created_at: string;
    verified_at?: string | null;
  }>;

  return rows.map((r) => ({
    x_username: r.x_username,
    display_name: r.display_name || `@${r.x_username}`,
    avatar_url: r.x_avatar_url || `https://unavatar.io/x/${encodeURIComponent(r.x_username)}`,
    joined_at: r.verified_at || r.created_at,
  }));
}

export function listAdminControlUsers(appDb: DatabaseSync, nowMs = Date.now()) {
  const rows = appDb.prepare(`
    SELECT u.id, u.email, u.x_user_id, u.x_username, u.x_avatar_url, u.display_name,
           u.role, u.plan_code, u.plan_expires_at, u.created_at, u.last_login_at,
           g.grant_source, g.status AS grant_status, g.proof_tweet_url, g.verified_at,
           g.last_checked_at, g.retention_days, g.retention_locked_at, g.revoke_reason
    FROM users u
    LEFT JOIN user_campaign_grants g ON g.user_id = u.id
    ORDER BY u.created_at DESC
    LIMIT 300
  `).all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const u = r as unknown as UserRow;
    const access = computeUserAccessState(appDb, u, nowMs);
    return {
      id: String(r.id),
      x_user_id: String(r.x_user_id || ''),
      x_username: String(r.x_username || ''),
      x_avatar_url: String(r.x_avatar_url || ''),
      display_name: String(r.display_name || ''),
      email: String(r.email || ''),
      role: String(r.role || 'member'),
      plan_code: String(r.plan_code || 'free'),
      plan_expires_at: String(r.plan_expires_at || ''),
      created_at: String(r.created_at || ''),
      last_login_at: String(r.last_login_at || ''),
      grant_status: String(r.grant_status || ''),
      grant_source: String(r.grant_source || ''),
      proof_tweet_url: String(r.proof_tweet_url || ''),
      retention_days: access.retention_days,
      retention_locked: access.retention_locked,
      has_access: access.has_access,
      access_reason: access.access_reason,
      revoke_reason: String(r.revoke_reason || ''),
    };
  });
}

export function adminUpdateUserAccess(
  appDb: DatabaseSync,
  targetUserId: string,
  action: 'grant_free' | 'revoke' | 'grant_pro_30d' | 'ban' | 'unban',
  nowMs = Date.now(),
) {
  const nowIso = new Date(nowMs).toISOString();
  const user = appDb.prepare(`SELECT * FROM users WHERE id = ? LIMIT 1`).get(targetUserId) as unknown as UserRow | undefined;
  if (!user) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
  const ownerXId = resolveOwnerXUserId();
  if ((Boolean(ownerXId) && String(user.x_user_id || '') === ownerXId) || String(user.role || '').toLowerCase() === 'owner') {
    throw new HttpError(400, 'CANNOT_MODIFY_OWNER', '不能修改站长账号权限');
  }

  if (action === 'grant_free' || action === 'unban') {
    appDb.prepare(`
      INSERT INTO user_campaign_grants (
        user_id, x_username, grant_source, status, proof_tweet_url, proof_tweet_id,
        verified_at, last_checked_at, retention_days, retention_locked_at, revoke_reason, updated_at
      ) VALUES (?, ?, 'manual', 'active', '', '', ?, ?, 7, ?, '', ?)
      ON CONFLICT(user_id) DO UPDATE SET
        grant_source = 'manual', status = 'active', retention_locked_at = excluded.retention_locked_at,
        revoke_reason = '', updated_at = excluded.updated_at
    `).run(user.id, String(user.x_username || ''), nowIso, nowIso, nowIso, nowIso);
  } else if (action === 'revoke') {
    appDb.prepare(`
      INSERT INTO user_campaign_grants (
        user_id, x_username, grant_source, status, proof_tweet_url, proof_tweet_id,
        verified_at, last_checked_at, retention_days, retention_locked_at, revoke_reason, updated_at
      ) VALUES (?, ?, 'manual', 'revoked', '', '', ?, ?, 0, '', '站长手动收回访问权限', ?)
      ON CONFLICT(user_id) DO UPDATE SET
        status = 'revoked', retention_locked_at = '', revoke_reason = '站长手动收回访问权限', updated_at = excluded.updated_at
    `).run(user.id, String(user.x_username || ''), nowIso, nowIso, nowIso);
    appDb.prepare(`UPDATE users SET plan_code = 'free', plan_expires_at = '', updated_at = ? WHERE id = ?`).run(nowIso, user.id);
  } else if (action === 'ban') {
    appDb.prepare(`
      INSERT INTO user_campaign_grants (
        user_id, x_username, grant_source, status, proof_tweet_url, proof_tweet_id,
        verified_at, last_checked_at, retention_days, retention_locked_at, revoke_reason, updated_at
      ) VALUES (?, ?, 'manual', 'banned', '', '', ?, ?, 0, '', '站长封禁', ?)
      ON CONFLICT(user_id) DO UPDATE SET
        status = 'banned', retention_locked_at = '', revoke_reason = '站长封禁', updated_at = excluded.updated_at
    `).run(user.id, String(user.x_username || ''), nowIso, nowIso, nowIso);
    appDb.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at = ''`).run(nowIso, user.id);
  } else if (action === 'grant_pro_30d') {
    const expIso = new Date(nowMs + 30 * 86_400_000).toISOString();
    appDb.prepare(`UPDATE users SET plan_code = 'pro_personal', plan_expires_at = ?, updated_at = ? WHERE id = ?`).run(expIso, nowIso, user.id);
  }

  const fresh = appDb.prepare(`SELECT * FROM users WHERE id = ? LIMIT 1`).get(targetUserId) as unknown as UserRow;
  return { user_id: targetUserId, action, access: computeUserAccessState(appDb, fresh, nowMs) };
}
