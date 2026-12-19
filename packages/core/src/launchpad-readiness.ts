/**
 * Reson Launchpad Readiness, Per-Deployment Traceable Evidence & Event-Kind SSOT (`<= 340L`).
 * First-principles rules:
 *   1. Official X + Website + Chain ONLY supports `identity_status = 'verified'`, NEVER proves
 *      `public_open`, `public_create`, `first_public_token`, or `mature`.
 *   2. Public open, public creation, first public token, and mature status REQUIRE traceable
 *      production evidence (evidence_id + source_url + occurred_at + specific chain).
 *   3. Single-chain evidence NEVER infers other chains on a multi-chain brand.
 *   4. Missing evidence ALWAYS resolves to `'unknown'` — NEVER negation (`not_open`/`not_yet`).
 *   5. First public token distinguishes `'verified'` (complete history + publicly tradable)
 *      vs `'first_observed'` (first observed token without full history proof) vs `'unknown'`.
 */

export type LaunchpadIdentityStatus = 'verified' | 'unverified' | 'conflict';
export type LaunchpadWaitlistStatus = 'open' | 'closed' | 'none' | 'unknown';
export type LaunchpadTestnetStatus = 'active' | 'ended' | 'none' | 'unknown';
export type LaunchpadPublicOpenStatus =
  | 'public_open'
  | 'announced_date'
  | 'announced_window'
  | 'waitlist_only'
  | 'testnet_only'
  | 'not_open'
  | 'unknown';
export type LaunchpadPublicCreateStatus = 'verified_open' | 'not_open' | 'unknown';
export type LaunchpadFirstTokenStatus = 'verified' | 'first_observed' | 'unknown';
export type LaunchpadPlatformTokenStatus = 'live' | 'pre_tge' | 'none' | 'unknown';
export type LaunchpadOpenTimeGroup = 'exact_time' | 'window_clue' | 'waitlist_only' | 'overdue_pending' | 'unknown';
export type LaunchpadEventKind =
  | 'new_mode_live'
  | 'new_mode_teaser'
  | 'rule_or_migration'
  | 'probe_diff'
  | 'mainnet_evidence';

export type TraceableEvidenceKind =
  | 'public_open_confirmed'
  | 'public_create_confirmed'
  | 'first_public_token_confirmed'
  | 'first_observed_token'
  | 'platform_token_live'
  | 'mature_operating_confirmed';

export interface LaunchpadTraceableEvidence {
  evidence_id: string;
  chain: string;
  evidence_kind: TraceableEvidenceKind;
  source_url: string;
  occurred_at: string;
  received_at?: string;
  summary_zh?: string;
}

export interface DeploymentReadinessSummary {
  chain: string;
  public_open_status: 'public_open' | 'unknown';
  public_create_status: 'verified_open' | 'unknown';
  first_public_token_status: LaunchpadFirstTokenStatus;
  evidence_ids: string[];
}

export interface LaunchpadReadinessInput {
  handle?: string | null;
  name?: string | null;
  website?: string | null;
  chains?: ReadonlyArray<string> | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  stage?: string | null;
  token_status?: string | null;
  campaign_phase_zh?: string | null;
  campaign_summary_zh?: string | null;
  window_text_zh?: string | null;
  in_watchlist?: boolean;
  announced_open_at?: string | null;
  recent_activity_text?: string | null;
  traceable_evidence?: ReadonlyArray<LaunchpadTraceableEvidence> | null;
}

export interface LaunchpadReadinessResult {
  identity_status: LaunchpadIdentityStatus;
  waitlist_status: LaunchpadWaitlistStatus;
  testnet_status: LaunchpadTestnetStatus;
  public_open_status: LaunchpadPublicOpenStatus;
  public_create_status: LaunchpadPublicCreateStatus;
  first_public_token_status: LaunchpadFirstTokenStatus;
  platform_token_status: LaunchpadPlatformTokenStatus;
  is_public_open_confirmed: boolean;
  is_mature_evidenced: boolean;
  open_time_group: LaunchpadOpenTimeGroup;
  exact_open_at: string | null;
  exact_open_ms: number | null;
  first_open_at: string | null;
  imminent_clue_zh: string | null;
  readiness_summary_zh: string;
  deployment_readiness: DeploymentReadinessSummary[];
  open_evidence_refs: string[];
}

const WAITLIST_ONLY_RE =
  /邮箱候补|候补名单|候补开放|开放候补|预约登记|白名单登记|等待名单|等候名单|日期未公布|时间未公布|暂未公布日期|\b(?:waitlist|email\s+waitlist|opening\s+soon|coming\s+soon|date\s+unannounced|tba\s+launch|join\s+(?:the\s+)?waitlist|early\s+access\s+signup)\b/i;

const TESTNET_ONLY_RE =
  /测试网|预测试网|先导测试网|内测网|封测|\b(?:testnet|devnet|sepolia|goerli|holesky|signet|closed\s+beta|private\s+beta)\b/i;

const NO_PRODUCT_EVIDENCE_RE =
  /文档[、,，\s]*合约[、,，\s]*(?:参与)?入口(?:均)?未公布|(?:合约|入口|文档)(?:尚|暂|还)?未公布|尚未公开(?:产品|合约|文档|入口)|仅概念阶段|信息极少|暂无公开产品|\b(?:no\s+public\s+(?:docs|product|contract|app)|stealth\s+mode|unannounced\s+product|docs?\s+not\s+(?:yet\s+)?live)\b/i;

const EXPLICIT_NOT_OPEN_RE =
  /尚未(?:正式)?开放|暂未(?:正式)?开放|未开放公众|主网(?:尚未|还未|暂未|未)(?:正式)?上线|未开盘|\b(?:not\s+(?:yet\s+)?open|not\s+(?:yet\s+)?live|mainnet\s+not\s+live)\b/i;

const WINDOW_CLUE_RE =
  /(?:主网(?:将于|即将|定于)|(?:本周|下周|本月)(?:正式|公开)?(?:开放|上线主网)|公众(?:开放|上线)(?:将于|倒计时)|公测(?:将于|定于)|倒计时\s*\d+\s*[天小时])|\b(?:mainnet\s+(?:launching|opens?|going\s+live)\s+(?:this|next)\s+(?:week|month)|public\s+(?:launch|open|access)\s+(?:this|next)\s+(?:week|month)|launching\s+(?:this|next)\s+(?:week|month)|official\s+launch\s+countdown)\b/i;

export const LAUNCHPAD_MIGRATION_KIND_RE =
  /\b(sunset(?:ting)?|clocks?\s+out|deprecat(?:ed|ing|ion)?|retir(?:e|ing|ed)|wind(?:ing)?\s+down|migrat(?:e|ion|ing)|move\s+(?:new\s+)?launches?\s+to|shut(?:ting)?\s+down\s+(?:v\d|old|legacy))\b|停用|停工|下线|弃用|强制迁移|迁移至|规则迁移|工厂停用|工厂迁移/i;

export function classifyLaunchpadEventKind(input: {
  event_kind?: string | null;
  event_stage?: string | null;
  source_channel?: string | null;
  mode_name?: string | null;
  summary_zh?: string | null;
  raw_text?: string | null;
}): LaunchpadEventKind {
  const explicit = String(input.event_kind || '').trim().toLowerCase();
  if (
    explicit === 'rule_or_migration' ||
    explicit === 'new_mode_live' ||
    explicit === 'new_mode_teaser' ||
    explicit === 'probe_diff' ||
    explicit === 'mainnet_evidence'
  ) {
    return explicit;
  }
  const combined = `${input.mode_name || ''} ${input.summary_zh || ''} ${input.raw_text || ''}`;
  if (String(input.event_stage || '').toLowerCase() === 'migration' || LAUNCHPAD_MIGRATION_KIND_RE.test(combined)) {
    return 'rule_or_migration';
  }
  if (String(input.source_channel || '').toLowerCase() === 'api_probe') {
    return 'probe_diff';
  }
  return String(input.event_stage || '').toLowerCase() === 'teaser' ? 'new_mode_teaser' : 'new_mode_live';
}

function parseFiniteMs(iso?: string | null): number | null {
  const s = String(iso || '').trim();
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

function isValidTraceableEvidence(ev: LaunchpadTraceableEvidence): boolean {
  const hasRef = Boolean(String(ev.evidence_id || '').trim() && String(ev.source_url || '').trim());
  const hasTime = Boolean(parseFiniteMs(ev.occurred_at) !== null || parseFiniteMs(ev.received_at) !== null);
  return hasRef && hasTime;
}

export function evaluateLaunchpadReadiness(
  input: LaunchpadReadinessInput,
  nowMs: number = Date.now(),
): LaunchpadReadinessResult {
  const text = [
    input.one_liner_zh,
    input.one_liner_en,
    input.campaign_phase_zh,
    input.campaign_summary_zh,
    input.window_text_zh,
    input.recent_activity_text,
  ]
    .filter(Boolean)
    .join(' ');

  const validEvidence = (input.traceable_evidence ?? []).filter(isValidTraceableEvidence);
  const chains = Array.from(
    new Set(
      [...(input.chains ?? []), ...validEvidence.map((e) => e.chain)]
        .map((c) => String(c || '').trim().toLowerCase())
        .filter(Boolean),
    ),
  );
  const effectiveChains = chains.length > 0 ? chains : ['multi'];

  // Per-chain deployment evaluation: single-chain evidence NEVER infers other chains!
  const deployment_readiness: DeploymentReadinessSummary[] = effectiveChains.map((ch) => {
    const chainEvs = validEvidence.filter((e) => String(e.chain || '').trim().toLowerCase() === ch);
    const hasOpen = chainEvs.some((e) => e.evidence_kind === 'public_open_confirmed');
    const hasCreate = chainEvs.some((e) => e.evidence_kind === 'public_create_confirmed');
    const hasFirstToken = chainEvs.some((e) => e.evidence_kind === 'first_public_token_confirmed');
    const hasObservedToken = chainEvs.some((e) => e.evidence_kind === 'first_observed_token');
    return {
      chain: ch,
      public_open_status: hasOpen ? 'public_open' : 'unknown',
      public_create_status: hasCreate ? 'verified_open' : 'unknown',
      first_public_token_status: hasFirstToken ? 'verified' : hasObservedToken ? 'first_observed' : 'unknown',
      evidence_ids: chainEvs.map((e) => e.evidence_id),
    };
  });

  const openEvs = validEvidence.filter((e) => e.evidence_kind === 'public_open_confirmed');
  const createEvs = validEvidence.filter((e) => e.evidence_kind === 'public_create_confirmed');
  const firstTokenEvs = validEvidence.filter((e) => e.evidence_kind === 'first_public_token_confirmed');
  const observedTokenEvs = validEvidence.filter((e) => e.evidence_kind === 'first_observed_token');
  const platformTokenEvs = validEvidence.filter((e) => e.evidence_kind === 'platform_token_live');
  const matureEvs = validEvidence.filter((e) => e.evidence_kind === 'mature_operating_confirmed');

  const hasWebsite = Boolean(input.website && /^https?:\/\//i.test(String(input.website).trim()));
  const hasNoProductEvidence = NO_PRODUCT_EVIDENCE_RE.test(text);
  const hasWaitlist = WAITLIST_ONLY_RE.test(text);
  const hasTestnet = TESTNET_ONLY_RE.test(text);
  const hasExplicitNotOpen = EXPLICIT_NOT_OPEN_RE.test(text);
  const hasTraceablePublicOpen = openEvs.length > 0;

  // 1. Identity status (X + Website + Chain ONLY supports identity, NEVER open/available!)
  const identity_status: LaunchpadIdentityStatus =
    input.in_watchlist || validEvidence.length > 0 || (hasWebsite && !hasNoProductEvidence)
      ? 'verified'
      : hasNoProductEvidence
        ? 'unverified'
        : input.handle
          ? 'verified'
          : 'unverified';

  // 2. Orthogonal Waitlist & Testnet
  const waitlist_status: LaunchpadWaitlistStatus = hasWaitlist ? 'open' : 'unknown';
  const testnet_status: LaunchpadTestnetStatus = hasTestnet ? 'active' : 'unknown';

  // 3. Platform token status (strictly requires traceable evidence)
  const platform_token_status: LaunchpadPlatformTokenStatus =
    platformTokenEvs.length > 0 ? 'live' : 'unknown';

  // 4. Announced open time & explicit credible window clue
  const announcedMs = parseFiniteMs(input.announced_open_at);
  const exact_open_at = announcedMs !== null ? new Date(announcedMs).toISOString() : null;
  const windowMatch = text.match(WINDOW_CLUE_RE);
  const explicitWindowText = String(input.window_text_zh || '').trim();
  const hasExplicitWindowClue = Boolean(windowMatch || explicitWindowText);

  // 5. Public open / create / first public token (STRICT traceable evidence only; unknown != negation)
  const isOverdueAnnouncement = announcedMs !== null && announcedMs <= nowMs;
  let public_open_status: LaunchpadPublicOpenStatus = 'unknown';
  if (hasTraceablePublicOpen) {
    public_open_status = 'public_open';
  } else if (hasNoProductEvidence) {
    public_open_status = 'unknown';
  } else if (hasWaitlist) {
    public_open_status = 'waitlist_only';
  } else if (hasTestnet) {
    public_open_status = 'testnet_only';
  } else if (announcedMs !== null && announcedMs > nowMs) {
    public_open_status = 'announced_date';
  } else if (isOverdueAnnouncement) {
    // Expired announcement without confirmed mainnet evidence MUST stay unknown (never fall through to announced_window!)
    public_open_status = 'unknown';
  } else if (hasExplicitWindowClue) {
    public_open_status = 'announced_window';
  } else if (hasExplicitNotOpen) {
    public_open_status = 'not_open';
  }

  const public_create_status: LaunchpadPublicCreateStatus =
    createEvs.length > 0 ? 'verified_open' : 'unknown';

  const first_public_token_status: LaunchpadFirstTokenStatus =
    firstTokenEvs.length > 0 ? 'verified' : observedTokenEvs.length > 0 ? 'first_observed' : 'unknown';

  const is_public_open_confirmed = public_open_status === 'public_open';
  const is_mature_evidenced = matureEvs.length > 0;

  // 6. Open time grouping (strictly separates exact_time, window_clue, waitlist_only, overdue_pending, unknown)
  // Testnet-only WITHOUT an explicit mainnet open announcement NEVER occupies `window_clue`!
  let open_time_group: LaunchpadOpenTimeGroup = 'unknown';
  let imminent_clue_zh: string | null = null;
  if (!is_public_open_confirmed) {
    if (announcedMs !== null) {
      if (announcedMs > nowMs) {
        open_time_group = 'exact_time';
      } else {
        open_time_group = 'overdue_pending';
        imminent_clue_zh = '已过预告时间，尚无主网开放实证，待核实';
      }
    } else if (hasExplicitWindowClue) {
      open_time_group = 'window_clue';
      imminent_clue_zh = explicitWindowText || `原文开放窗口线索：「${windowMatch![0]}」`;
    } else if (hasWaitlist) {
      open_time_group = 'waitlist_only';
    }
  }

  // Historical first-open time stays null (unknown) unless explicitly proved (never inferred from current operational date)
  const first_open_at: string | null = null;

  const readiness_summary_zh =
    public_open_status === 'public_open'
      ? `当前可公开使用（${openEvs.map((e) => e.chain).filter(Boolean).join('/') || '主网'}，历史首开时间未知）`
      : open_time_group === 'overdue_pending'
        ? '已过预告时间，尚无主网开放实证，待核实'
        : public_open_status === 'waitlist_only'
          ? '仅开放候补/预约（开放日未定）'
          : public_open_status === 'testnet_only'
            ? '仅测试网运行（无主网开放预告）'
            : public_open_status === 'announced_date'
              ? '已公布开放预告时间'
              : public_open_status === 'announced_window'
                ? '有官方开放窗口预告，精确时刻未知'
                : public_open_status === 'not_open'
                  ? '官方明示尚未向公众开放'
                  : '公众开放状态未知（缺可追溯主网证据）';

  return {
    identity_status,
    waitlist_status,
    testnet_status,
    public_open_status,
    public_create_status,
    first_public_token_status,
    platform_token_status,
    is_public_open_confirmed,
    is_mature_evidenced,
    open_time_group,
    exact_open_at,
    exact_open_ms: announcedMs,
    first_open_at,
    imminent_clue_zh,
    readiness_summary_zh,
    deployment_readiness,
    open_evidence_refs: openEvs.map((e) => e.evidence_id),
  };
}
