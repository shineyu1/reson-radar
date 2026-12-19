import { sanitizeUserCopy } from './copy-guard';
import type {
  AuthMeResponse,
  BillingOrder,
  CalendarResponse,
  MilestoneItem,
  PlanTier,
  UserOutcomeVerdict,
  UserPlayProfile,
  UserPlayStyle,
  UserProjectState,
  WarRoomChainItem,
  WarRoomDetailResponse,
  WarRoomRadarItem,
} from '../types/api';
import { normalizeAnchors } from './warroom-anchors';
import { adaptV3CalendarCampaigns } from './v3-adapters';

export { normalizeAnchors };
export { adaptOracleResponse } from './adapters-oracle';

export type AnyRec = Record<string, unknown>;

export function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

export function asNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function asBool(v: unknown): boolean {
  return v === true || v === 1 || v === '1';
}

export function asArr<T = AnyRec>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

export function normalizePlanTier(raw: unknown): PlanTier {
  const s = String(raw || '').toLowerCase();
  if (s === 'owner') return 'owner';
  if (s === 'pro_curator' || s === 'curator') return 'pro_curator';
  if (s === 'pro' || s === 'pro_personal' || s === 'personal') return 'pro';
  return 'free';
}

function adaptPlayProfile(raw: unknown): UserPlayProfile | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as AnyRec;
  const s = asStr(r.style, 'all');
  const style: UserPlayStyle =
    s === 'zero_cost' || s === 'boutique_single' || s === 'multi_wallet_studio' ? s : 'all';
  return {
    style,
    preferred_chains: asArr<string>(r.preferred_chains).map((c) => String(c || '').toLowerCase()).filter(Boolean).slice(0, 10),
    max_entry_usd: asNum(r.max_entry_usd),
    updated_at: asStr(r.updated_at),
  };
}

export function adaptAuthMe(raw: AnyRec): AuthMeResponse {
  const userObj = raw.user && typeof raw.user === 'object' ? (raw.user as AnyRec) : null;
  const planTier = normalizePlanTier(
    raw.plan_tier ||
      raw.effective_plan ||
      raw.plan ||
      (raw.is_owner ? 'owner' : raw.is_curator ? 'pro_curator' : raw.is_pro ? 'pro' : 'free')
  );
  return {
    authenticated: asBool(raw.authenticated) && Boolean(userObj),
    plan_tier: planTier,
    user: userObj
      ? {
          id: asStr(userObj.id || userObj.user_id),
          email: asStr(userObj.email) || null,
          tg_username: asStr(userObj.tg_username || userObj.telegram_username) || null,
          x_user_id: asStr(userObj.x_user_id) || null,
          x_username: asStr(userObj.x_username) || null,
          x_avatar_url: asStr(userObj.x_avatar_url) || null,
          display_name: asStr(userObj.display_name) || null,
          role: asStr(userObj.role, 'user') as 'user' | 'owner' | 'admin',
          expires_at: asStr(userObj.expires_at || userObj.plan_expires_at) || null,
        }
      : null,
    quotas: (raw.quotas as AuthMeResponse['quotas']) || undefined,
    official_tg_bot: asStr(raw.bot_username || raw.official_tg_bot) || null,
    x_oauth_enabled: asBool(raw.x_oauth_enabled),
    access: raw.access && typeof raw.access === 'object' ? (raw.access as AuthMeResponse['access']) : undefined,
    play_profile: adaptPlayProfile(raw.play_profile || userObj?.play_profile),
    device_sessions:
      raw.device_sessions && typeof raw.device_sessions === 'object'
        ? {
            active_count: asNum((raw.device_sessions as AnyRec).active_count) ?? 0,
            max_devices: asNum((raw.device_sessions as AnyRec).max_devices) ?? 2,
          }
        : undefined,
  };
}

export function adaptUserState(raw: unknown): UserProjectState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const ws = asStr(r.work_state).toLowerCase();
  const capsuleRaw = asStr(r.progress_capsule || r.action_status, 'watching').toLowerCase();
  const action_status = (capsuleRaw === 'participated' ? 'joined' : capsuleRaw) as UserProjectState['action_status'];
  const rawVerdict = asStr(r.outcome_verdict || r.outcomeVerdict, '').toLowerCase();
  const outcome_verdict: UserOutcomeVerdict =
    rawVerdict === 'profit' || rawVerdict === 'rekt' || rawVerdict === 'noise' ? rawVerdict : '';
  return {
    project_id: asStr(r.project_id) || undefined,
    handle: asStr(r.project_handle || r.handle) || undefined,
    is_tracked:
      asBool(r.is_tracked) ||
      ['tracking', 'following', 'tracked', 'participated', 'claimable', 'claimed'].includes(ws),
    is_skipped: asBool(r.is_skipped) || ws === 'skipped',
    action_status,
    user_note: asStr(r.user_note),
    ddl_muted: asBool(r.stop_ddl_reminders || r.ddl_muted) || action_status === 'claimed',
    has_rule_change_alert: asBool(r.has_rule_change_alert),
    has_security_alert: asBool(r.has_security_alert),
    last_viewed_at: asStr(r.last_viewed_at) || null,
    outcome_verdict,
    outcome_note: asStr(r.outcome_note || r.outcomeNote),
    outcome_updated_at: asStr(r.outcome_updated_at || r.outcomeUpdatedAt) || null,
    updated_at: asStr(r.updated_at) || null,
    version: asNum(r.version ?? r.row_version) ?? undefined,
  };
}

export function adaptMilestone(raw: AnyRec, idx = 0): MilestoneItem {
  const statusRaw = asStr(raw.computed_status || raw.status, 'tba').toLowerCase();
  const status: MilestoneItem['status'] =
    statusRaw === 'ongoing' || statusRaw === 'upcoming' || statusRaw === 'live' || statusRaw === 'ended'
      ? statusRaw
      : 'tba';
  const catRaw = asStr(raw.action_category).toLowerCase();
  const action_category: MilestoneItem['action_category'] =
    catRaw === 'mint_wl' || catRaw === 'airdrop_claim' || catRaw === 'testnet_points' || catRaw === 'mainnet_tge' || catRaw === 'other'
      ? catRaw
      : undefined;
  const costRaw = asStr(raw.cost_tier).toLowerCase();
  const cost_tier: MilestoneItem['cost_tier'] =
    costRaw === 'free' || costRaw === 'gas_only' || costRaw === 'capital' || costRaw === 'unknown'
      ? costRaw
      : undefined;
  return {
    id: String(raw.id ?? `ms-${idx}`),
    project_id: asStr(raw.project_id) || undefined,
    handle: asStr(raw.handle || raw.project_handle) || undefined,
    project_name: asStr(raw.project_name || raw.display_name) || undefined,
    avatar_url: asStr(raw.avatar_url) || null,
    website_url: asStr(raw.website_url) || null,
    chain: asStr(raw.chain || raw.chain_slug || raw.ecosystem) || null,
    grade: asStr(raw.grade) || null,
    stage_name_zh: sanitizeUserCopy(asStr(raw.stage_name_zh || raw.stage_name || raw.title_zh || raw.title, '关键节点')),
    stage_name_en: sanitizeUserCopy(asStr(raw.stage_name_en || raw.stage_name || raw.title_en)) || null,
    action_category,
    action_label_zh: sanitizeUserCopy(asStr(raw.action_label_zh)) || null,
    action_label_en: sanitizeUserCopy(asStr(raw.action_label_en)) || null,
    cost_tier,
    cost_label_zh: sanitizeUserCopy(asStr(raw.cost_label_zh)) || null,
    status,
    starts_at: asStr(raw.starts_at || raw.event_time_iso || raw.time_iso) || null,
    ends_at: asStr(raw.ends_at) || null,
    effective_at: asStr(raw.effective_at) || null,
    previous_starts_at: asStr(raw.previous_starts_at || raw.previous_time_iso) || null,
    previous_ends_at: asStr(raw.previous_ends_at) || null,
    reschedule_note_zh: sanitizeUserCopy(asStr(raw.reschedule_note_zh || raw.reschedule_note)) || null,
    reschedule_note_en: sanitizeUserCopy(asStr(raw.reschedule_note_en)) || null,
    source_url: asStr(raw.entry_url || raw.source_url || raw.evidence_url) || null,
    is_tracked: typeof raw.is_tracked === 'boolean' ? raw.is_tracked : asBool(raw.is_tracked),
    locked: asBool(raw.locked || raw.paywall_locked),
  };
}

function adaptRadarItem(r: AnyRec, idx: number): WarRoomRadarItem {
  const layerRaw = asStr(r.layer, 'L1').toUpperCase();
  const layer: 'L1' | 'L2' | 'L3' = layerRaw === 'L2' || layerRaw === 'L3' ? layerRaw : 'L1';
  return {
    id: String(r.id ?? `radar-${idx}`),
    layer,
    source_name: sanitizeUserCopy(asStr(r.source_name || r.author_name || r.source_handle || 'Source')),
    source_handle: asStr(r.source_handle) || null,
    summary_zh: sanitizeUserCopy(asStr(r.summary_zh || r.summary || r.text)),
    summary_en: sanitizeUserCopy(asStr(r.summary_en)) || null,
    occurred_at: asStr(r.occurred_at || r.created_at),
    related_handle: asStr(r.related_handle || r.project_handle) || null,
    evidence_url: asStr(r.evidence_url || r.url) || null,
  };
}

export function adaptWarRoomDetail(raw: AnyRec): WarRoomDetailResponse {
  const chainObj = raw.chain && typeof raw.chain === 'object' ? (raw.chain as AnyRec) : {};
  const chain: WarRoomChainItem = {
    slug: asStr(chainObj.slug || raw.slug),
    name: asStr(chainObj.display_name || chainObj.name || chainObj.slug),
    heat: asStr(chainObj.heat_tier || chainObj.heat || chainObj.temperature, 'warm'),
    patrol_interval_hours: asNum(chainObj.patrol_interval_hours) ?? 12,
    project_count: asNum(chainObj.project_count) ?? asArr(raw.sector_leaderboard).length,
    updated_at: asStr(chainObj.last_patrolled_at || chainObj.updated_at) || null,
    official_anchors: normalizeAnchors(raw.official_anchors || chainObj.official_anchors),
  };

  const sit = raw.sitrep && typeof raw.sitrep === 'object' ? (raw.sitrep as AnyRec) : null;
  const rawFeed = raw.radar_feed;
  let radar_feed: WarRoomRadarItem[] = [];
  if (Array.isArray(rawFeed)) {
    radar_feed = rawFeed.map((r, i) => adaptRadarItem(r as AnyRec, i));
  } else if (rawFeed && typeof rawFeed === 'object') {
    const obj = rawFeed as AnyRec;
    if (Array.isArray(obj.l1) || Array.isArray(obj.l2) || Array.isArray(obj.l3)) {
      radar_feed = [
        ...asArr<AnyRec>(obj.l1).map((r, i) => adaptRadarItem({ ...r, layer: 'L1' }, i)),
        ...asArr<AnyRec>(obj.l2).map((r, i) => adaptRadarItem({ ...r, layer: 'L2' }, i + 100)),
        ...asArr<AnyRec>(obj.l3).map((r, i) => adaptRadarItem({ ...r, layer: 'L3' }, i + 200)),
      ];
    } else {
      const l1Handles = asArr<string>(obj.l1_official);
      const l2Handles = asArr<string>(obj.l2_protocols);
      const l3Count = asNum(obj.l3_community_count) ?? 0;
      const nowIso = chain.updated_at || new Date().toISOString();
      radar_feed = [
        ...l1Handles.map((h, i) => ({
          id: `l1-${i}-${h}`,
          layer: 'L1' as const,
          source_name: `@${String(h).replace(/^@+/, '')}`,
          source_handle: String(h).replace(/^@+/, ''),
          summary_zh: `${chain.name} 官方及生态核心账号实时巡检节点`,
          summary_en: `${chain.name} official & core ecosystem radar anchor`,
          occurred_at: nowIso,
          related_handle: String(h).replace(/^@+/, ''),
          evidence_url: `https://x.com/${String(h).replace(/^@+/, '')}`,
        })),
        ...l2Handles.map((h, i) => ({
          id: `l2-${i}-${h}`,
          layer: 'L2' as const,
          source_name: `@${String(h).replace(/^@+/, '')}`,
          source_handle: String(h).replace(/^@+/, ''),
          summary_zh: `${chain.name} 头部原生协议与发射台生态节点`,
          summary_en: `${chain.name} top native protocol & launchpad hub`,
          occurred_at: nowIso,
          related_handle: String(h).replace(/^@+/, ''),
          evidence_url: `https://x.com/${String(h).replace(/^@+/, '')}`,
        })),
      ];
      if (l3Count > 0) {
        radar_feed.push({
          id: 'l3-summary',
          layer: 'L3',
          source_name: `${chain.name} L3`,
          summary_zh: `已纳入 ${l3Count} 个本土活跃信号源协同巡检（圈层聚合，零私密账号露出）`,
          summary_en: `${l3Count} local scout signals aggregated (zero private handles exposed)`,
          occurred_at: nowIso,
        });
      }
      asArr<AnyRec>(raw.tg_channels).forEach((tg, i) => {
        const subRaw = asStr(tg.subscribers_label, 'TG');
        const subZh = subRaw.replace(/\bsubscribers\b/gi, '订阅者');
        radar_feed.push({
          id: `tg-${i}`,
          layer: 'L2',
          source_name: asStr(tg.title || tg.channel_handle, 'Public TG'),
          summary_zh: `公开 Telegram 频道监测 (${subZh})`,
          summary_en: `Public Telegram channel monitor (${subRaw})`,
          occurred_at: asStr(tg.latest_post_at, nowIso),
          evidence_url: asStr(tg.public_url) || null,
        });
      });
    }
  }

  return {
    chain,
    sitrep: sit
      ? {
          generated_at: asStr(sit.generated_at || sit.created_at) || null,
          headline_zh: sanitizeUserCopy(asStr(sit.headline_zh || sit.headline, `${chain.name} 全链动态巡检简报`)),
          headline_en: sanitizeUserCopy(asStr(sit.headline_en, `${chain.name} Chain Feed Sitrep`)),
          summary_zh: sanitizeUserCopy(asStr(sit.summary_zh || sit.summary)),
          summary_en: sanitizeUserCopy(asStr(sit.summary_en || sit.summary)) || null,
          key_signals_zh: asArr<string>(sit.key_signals_zh).map(sanitizeUserCopy),
          key_signals_en: asArr<string>(sit.key_signals_en).map(sanitizeUserCopy),
        }
      : null,
    leaderboard: asArr<AnyRec>(raw.sector_leaderboard || raw.leaderboard).map((row, idx) => ({
      rank: asNum(row.rank) ?? idx + 1,
      handle: asStr(row.handle),
      display_name: sanitizeUserCopy(asStr(row.display_name || row.name || row.handle)),
      sector: asStr(row.sector || row.sector_narrative, 'Ecosystem'),
      grade: asStr(row.grade, 'A').toUpperCase(),
      score: asNum(row.score ?? row.signal_score) ?? 0,
      edge_summary_zh: sanitizeUserCopy(asStr(row.edge_summary_zh || row.summary_zh || row.one_liner)),
      edge_summary_en: sanitizeUserCopy(asStr(row.edge_summary_en || row.summary_en || row.one_liner)) || null,
      risk_note_zh: sanitizeUserCopy(asStr(row.risk_note_zh)) || null,
      risk_note_en: sanitizeUserCopy(asStr(row.risk_note_en)) || null,
      locked: asBool(row.locked || row.paywall_locked),
    })),
    radar_feed,
  };
}

export function adaptCalendarResponse(raw: AnyRec): CalendarResponse {
  const bucketsObj = raw.buckets && typeof raw.buckets === 'object' ? (raw.buckets as AnyRec) : raw;
  const urgent = [...asArr<AnyRec>(bucketsObj.urgent_48h), ...asArr<AnyRec>(bucketsObj.today_24h)].map(
    (m, i) => adaptMilestone(m, i)
  );
  const seen = new Set<string>();
  const dedupUrgent = urgent.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  const thisWeek = asArr<AnyRec>(bucketsObj.this_week).map((m, i) => adaptMilestone(m, i + 100));
  const later = asArr<AnyRec>(bucketsObj.later).map((m, i) => adaptMilestone(m, i + 200));
  const ongoing = asArr<AnyRec>(bucketsObj.ongoing).map((m, i) => adaptMilestone(m, i + 300));
  const tba = asArr<AnyRec>(bucketsObj.tba).map((m, i) => adaptMilestone(m, i + 400));
  const recentlyEnded = asArr<AnyRec>(bucketsObj.recently_ended).map((m, i) => adaptMilestone(m, i + 500));

  const chainSet = new Map<string, string>();
  [...dedupUrgent, ...thisWeek, ...later, ...ongoing, ...tba].forEach((m) => {
    if (m.chain) chainSet.set(m.chain.toLowerCase(), m.chain);
  });
  const chains = asArr<AnyRec>(raw.chains).length
    ? asArr<AnyRec>(raw.chains).map((c) => ({
        slug: asStr(c.slug || c.id || c.name).toLowerCase(),
        name: asStr(c.name || c.slug),
      }))
    : Array.from(chainSet.entries()).map(([slug, name]) => ({ slug, name }));

  const calendarCampaigns = adaptV3CalendarCampaigns(raw.calendar_campaigns);
  return {
    timezone: asStr(raw.timezone) || undefined,
    chains,
    buckets: { urgent_48h: dedupUrgent, this_week: thisWeek, later, ongoing, tba, recently_ended: recentlyEnded },
    calendar_campaigns: calendarCampaigns,
    total: dedupUrgent.length + thisWeek.length + later.length + ongoing.length + tba.length + calendarCampaigns.length,
  };
}

export function adaptBillingOrder(raw: AnyRec): BillingOrder {
  const o = raw.order && typeof raw.order === 'object' ? (raw.order as AnyRec) : raw;
  const rawStatus = asStr(o.status, 'pending').toLowerCase();
  const status: BillingOrder['status'] =
    rawStatus === 'pending_order' || rawStatus === 'pending'
      ? 'pending'
      : rawStatus === 'paid' || rawStatus === 'fulfilled'
        ? 'paid'
        : rawStatus === 'expired'
          ? 'expired'
          : 'cancelled';
  const rail = asStr(o.chain_code || o.trade_type, 'usdt.bep20') as BillingOrder['chain_code'];
  const rawCycle = asStr(o.billing_cycle, 'monthly').toLowerCase();
  const billing_cycle: BillingOrder['billing_cycle'] =
    rawCycle === 'yearly' || rawCycle === 'quarterly' ? rawCycle : 'monthly';
  return {
    order_id: asStr(o.order_id || o.id),
    trade_id: asStr(o.provider_trade_id || o.trade_id) || null,
    plan_tier: asStr(o.plan_tier || o.target_plan_code || o.plan_code, 'pro_personal') === 'pro_curator' ? 'pro_curator' : 'pro',
    billing_cycle,
    duration_days: asNum(o.duration_days) ?? undefined,
    chain_code: rail,
    fiat: 'USD',
    amount_usd: asNum(o.amount_usd ?? o.fiat_amount ?? o.amount) ?? 29,
    actual_amount: String(o.pay_amount ?? o.actual_amount ?? o.amount_usd ?? o.amount ?? '29.00'),
    token_symbol: asStr(o.token_symbol, rail.startsWith('usdc') ? 'USDC' : 'USDT'),
    pay_address: asStr(o.receive_address || o.pay_address || o.token_address || o.address),
    status,
    expires_at: asStr(o.expires_at),
    created_at: asStr(o.created_at),
  };
}
