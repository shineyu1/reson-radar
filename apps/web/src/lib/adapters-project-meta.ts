import { sanitizeUserCopy } from './copy-guard';
import { asArr, asBool, asNum, asStr, type AnyRec } from './adapters-domain';
import type {
  AffiliatedFounderItem,
  EmptyFeedReason,
  MonitoringMode,
  ParticipationGateItem,
  ParticipationGateSummary,
  ProjectActivityStatus,
  ProjectMonitoringState,
  TeamMemberItem,
  VetoBadgeCode,
  VetoBadgeItem,
} from '../types/api';

export const LINK_TYPE_LABELS: Record<string, { zh: string; en: string; risk?: boolean }> = {
  same_founder: { zh: '同创始人', en: 'Same Founder' },
  same_github: { zh: '同开源代码库', en: 'Same GitHub' },
  same_frontend_fp: { zh: '同前端指纹', en: 'Same Frontend Fingerprint' },
  same_deployer_funding: { zh: '同部署资金源', en: 'Same Deployer Funding' },
  ecosystem_sibling: { zh: '同生态关联', en: 'Ecosystem Sibling' },
  ecosystem_hub: { zh: '生态核心中枢', en: 'Ecosystem Hub' },
  shill_ring: { zh: '疑似协同喊单', en: 'Suspected Shill Ring', risk: true },
};

const TEAM_ROLE_LABELS: Record<string, { zh: string; en: string }> = {
  founder: { zh: '创始人', en: 'Founder' },
  co_founder: { zh: '联合创始人', en: 'Co-Founder' },
  core_dev: { zh: '核心开发', en: 'Core Dev' },
  operator: { zh: '运营/增长', en: 'Ops / Growth' },
  advisor: { zh: '顾问', en: 'Advisor' },
  creator_studio: { zh: '出品团队', en: 'Creator Studio' },
};

export function adaptTeamMembers(raw: unknown): TeamMemberItem[] {
  return asArr<AnyRec>(raw)
    .map((m) => {
      const personHandle = asStr(m.person_handle || m.handle).replace(/^@+/, '').trim();
      if (!personHandle) return null;
      const roleKey = asStr(m.role, 'operator').toLowerCase();
      const roleFallback = TEAM_ROLE_LABELS[roleKey] || { zh: '核心成员', en: 'Core Team' };
      const roleLabelRaw = sanitizeUserCopy(asStr(m.role_label));
      const others = asArr<AnyRec>(m.other_projects)
        .map((p) => {
          const h = asStr(p.handle).replace(/^@+/, '').trim();
          if (!h) return null;
          return {
            handle: h,
            display_name: sanitizeUserCopy(asStr(p.display_name || h)),
            grade: asStr(p.grade) ? asStr(p.grade).toUpperCase() : null,
            pool_tier: asStr(p.pool_tier) || null,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      return {
        person_handle: personHandle,
        display_name: sanitizeUserCopy(asStr(m.display_name || personHandle)),
        role: roleKey,
        role_label_zh: sanitizeUserCopy(asStr(m.role_label_zh)) || roleLabelRaw || roleFallback.zh,
        role_label_en: sanitizeUserCopy(asStr(m.role_label_en)) || roleFallback.en,
        bio: sanitizeUserCopy(asStr(m.bio)) || null,
        followers: asNum(m.followers),
        confidence: asNum(m.confidence),
        bidirectional_verified: asBool(m.bidirectional_verified),
        evidence_url: asStr(m.evidence_url) || null,
        other_projects: others,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
}

export function adaptAffiliatedFounders(raw: unknown): AffiliatedFounderItem[] {
  return asArr<AnyRec>(raw)
    .map((f) => {
      const handle = asStr(f.handle).replace(/^@+/, '').trim();
      if (!handle) return null;
      const xUrl = asStr(f.x_url) || `https://x.com/${encodeURIComponent(handle)}`;
      return {
        handle,
        display_name: sanitizeUserCopy(asStr(f.display_name || handle)),
        followers_count: Math.max(0, Math.floor(asNum(f.followers_count) ?? 0)),
        role_zh: sanitizeUserCopy(asStr(f.role_zh, '创始人')),
        x_url: xUrl,
      };
    })
    .filter((x): x is AffiliatedFounderItem => Boolean(x));
}

const VETO_CODES = new Set<VetoBadgeCode>([
  'kyc_required',
  'geo_restricted',
  'lockup_required',
  'fcfs_limited',
]);

export function adaptVetoBadges(raw: unknown): VetoBadgeItem[] {
  if (Array.isArray(raw)) return raw as VetoBadgeItem[];
  if (!raw || typeof raw !== 'object') return [];
  const out: VetoBadgeItem[] = [];
  for (const [k, v] of Object.entries(raw as AnyRec)) {
    if (!VETO_CODES.has(k as VetoBadgeCode)) continue;
    if (v === 'yes' || v === true) {
      out.push({ code: k as VetoBadgeCode, state: 'yes' });
    } else if (v && typeof v === 'object') {
      const obj = v as AnyRec;
      if (obj.state === 'yes' || obj.required === true) {
        out.push({
          code: k as VetoBadgeCode,
          state: 'yes',
          label_zh: asStr(obj.label_zh) || undefined,
          label_en: asStr(obj.label_en) || undefined,
          evidence: asStr(obj.evidence) || null,
        });
      }
    }
  }
  return out;
}

export function adaptParticipationGates(raw: unknown): ParticipationGateSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const stRaw = asStr(r.status);
  const status: ParticipationGateSummary['status'] =
    stRaw === 'gated' || stRaw === 'low_friction' ? stRaw : 'unknown';
  const items: ParticipationGateItem[] = asArr<AnyRec>(r.items)
    .map((it) => {
      const code = asStr(it.code) as ParticipationGateItem['code'];
      if (!code) return null;
      return {
        code,
        label_zh: sanitizeUserCopy(asStr(it.label_zh)),
        label_en: sanitizeUserCopy(asStr(it.label_en || it.label_zh)),
        tone: (asStr(it.tone) === 'low_friction' ? 'low_friction' : 'restrictive') as ParticipationGateItem['tone'],
        evidence: asStr(it.evidence) || undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  return {
    status,
    items,
    display_zh: sanitizeUserCopy(asStr(r.display_zh)) || '待确认',
    display_en: sanitizeUserCopy(asStr(r.display_en)) || 'TBD',
  };
}

export function adaptActivityStatus(raw: unknown): ProjectActivityStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const st = asStr(r.status);
  if (!['open', 'watching', 'ended', 'needs_update', 'inactive'].includes(st)) return null;
  return {
    status: st as ProjectActivityStatus['status'],
    label_zh: sanitizeUserCopy(asStr(r.label_zh)),
    label_en: sanitizeUserCopy(asStr(r.label_en || r.label_zh)),
    expired_deadline_at: asStr(r.expired_deadline_at) || null,
    expired_deadline_label_zh: sanitizeUserCopy(asStr(r.expired_deadline_label_zh)) || null,
    expired_deadline_label_en: sanitizeUserCopy(asStr(r.expired_deadline_label_en)) || null,
    reason_zh: sanitizeUserCopy(asStr(r.reason_zh)) || undefined,
    reason_en: sanitizeUserCopy(asStr(r.reason_en)) || undefined,
  };
}

const VALID_MONITORING_MODES = new Set<MonitoringMode>([
  'tracked_realtime',
  'featured_active',
  'observation_tiered',
  'archived_silent',
  'archived_filtered',
]);

const VALID_EMPTY_FEED_REASONS = new Set<EmptyFeedReason>([
  'none',
  'observation_low_freq_untracked',
  'archived_silent_paused',
  'archived_filtered_paused',
  'no_recent_tweets',
]);

export function adaptMonitoringMode(raw: unknown): MonitoringMode | null {
  const mode = asStr(raw).toLowerCase() as MonitoringMode;
  return VALID_MONITORING_MODES.has(mode) ? mode : null;
}

export function adaptMonitoringState(raw: unknown): ProjectMonitoringState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const mode = adaptMonitoringMode(r.mode);
  if (!mode) return null;
  const rawReason = asStr(r.empty_feed_reason, 'none').toLowerCase() as EmptyFeedReason;
  const empty_feed_reason: EmptyFeedReason = VALID_EMPTY_FEED_REASONS.has(rawReason) ? rawReason : 'none';
  const rawCadence = asNum(r.poll_cadence_days);
  const poll_cadence_days = rawCadence != null && rawCadence > 0 ? rawCadence : null;
  const is_truly_inactive =
    typeof r.is_truly_inactive === 'boolean' ? r.is_truly_inactive : mode === 'archived_silent';
  const vs =
    r.vitality_signals && typeof r.vitality_signals === 'object' ? (r.vitality_signals as AnyRec) : null;
  return {
    mode,
    poll_cadence_days,
    is_truly_inactive,
    empty_feed_reason,
    label_zh: sanitizeUserCopy(asStr(r.label_zh)),
    label_en: sanitizeUserCopy(asStr(r.label_en)) || null,
    hint_zh: sanitizeUserCopy(asStr(r.hint_zh)),
    hint_en: sanitizeUserCopy(asStr(r.hint_en)) || null,
    vitality_signals: {
      tweet_active: asBool(vs?.tweet_active),
      follower_growth_active: asBool(vs?.follower_growth_active),
      community_active: asBool(vs?.community_active),
      last_vitality_at: asStr(vs?.last_vitality_at) || null,
    },
  };
}
