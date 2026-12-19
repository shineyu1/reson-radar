/**
 * Pod 2 Entity Identity Stripping & Canonical Dedup (`entity-identity-guard.ts`, <240L).
 * Ensures personal/founder accounts, regional community sub-handles (`*_cn`), and same-domain
 * duplicates NEVER occupy standalone `featured` slots — automatically merging founders into
 * `project_team_members` + `smart_accounts(founder_builder)` and seeding canonical projects.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AnalystDecisionOutput } from '@reson/brain-contract';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, IGNORED_DOMAINS, extractHandleString, isDisabledSmartAccountHandle, isPersonalOrNonPlayableAccount, isThirdPartyLaunchpadHostUrl } from '@reson/core';
import { ProjectTeamRepository, ProjectTransitionRepository, type ProjectTeamRole } from '@reson/db';
import { extractRootDomainFromUrl, sanitizeProjectWebsiteUrl } from '@reson/tools';

export interface EntityIdentityInput {
  handle: string; displayName?: string; bio?: string; oneLinerZh?: string; oneLinerEn?: string;
  stepsZh?: string; stepsEn?: string; contractAddress?: string;
  coreRiskZh?: string; coreRiskEn?: string; canonicalRootDomain?: string; websiteUrl?: string;
  isFounderPersonalHandle?: boolean; officialProjectHandles?: string[]; currentFollowers?: number | null;
  parentHandleExists?: boolean;
}
export type NonProjectEntityKind = 'personal_founder' | 'regional_sub_account' | 'duplicate_domain';
export interface NonProjectEntityDetection {
  isNonProject: boolean; kind: NonProjectEntityKind | null; canonicalProjectHandle: string | null;
  role: ProjectTeamRole; reasonZh: string; reasonEn: string;
}
export interface ReconcileEntityResult {
  mutated: boolean; decision: AnalystDecisionOutput; detection: NonProjectEntityDetection | null;
  seededCanonicalHandle: string | null; taskId: string | null;
}

const CN_REGIONAL_SUFFIX_RE = /_(?:cn|zh|china|tw|hk)$/i;
const OTHER_REGIONAL_SUFFIX_RE = /_(?:kr|jp|vn|ru|tr|id|th|es|fr|de|asia|korea|japan|vietnam)$/i;
const REGIONAL_TEXT_RE = /中文俱乐部|中文社区|华语社区|中文官推|中国社区|地区分号|区域社区|华语区|chinese\s+community|cn\s+community|(?:jp|kr|vietnam|korea|japan)\s+community/i;
const EXPLICIT_PERSONAL_ZH_RE = /个人账号|个人号|【创始人个人号】/;
const PERSONAL_SELF_ZH_RE = /创始人账号|联创账号|联合创始人账号|个人账号|个人号|开发者账号|核心开发者账号|研究员账号|本人账号|(?:创始人|联创)个人(?:号|账号|推特|主号)|【创始人个人号】/;
const PERSONAL_SUBJECT_ZH_RE = /(?:^|[，,。；;\s])@?[a-z0-9_]{0,30}\s*(?:是|为|系)\s*(?:@[a-z0-9_]+\s*)?(?:的\s*)?(?:创始人|联合创始人|联创|核心开发|开发者|研究员|CTO|CEO)(?:个人)?(?:账号|号)?(?:[，,。；;\s]|$)/i;
const PERSONAL_BIO_EN_RE = /\b(?:co-?founder|founder|cto|ceo|core\s+dev|researcher|builder|dev)\s+(?:of|at)\s+@?[a-z0-9_]+|\bpersonal\s+(?:account|handle|x\s+account)\b|\bfounder(?:'s)?\s+(?:personal\s+)?(?:account|handle)\b/i;
const PERSONAL_START_BUILDING_RE = /^(?:co-?founder|founder|cto|building)\s+@[a-z0-9_]{2,30}/i;
const ORG_ENTITY_HANDLE_RE = /(?:labs|studio|studios|foundation|protocol|network|dao|finance|capital|ventures|org)$/i;
const PROJECT_BIO_CUE_RE = /\b(?:kiln|protocol|platform|launchpad|network|backed\s+by|studio|labs|foundation|exchange|dex)\b/i;

const SHARED_DOMAINS = new Set([
  'github.com', 'linktr.ee', 'link3.to', 'mirror.xyz', 'medium.com', 'notion.site', 'notion.so',
  'substack.com', 'gitbook.io', 'pump.fun', 'four.meme', 'clanker.world', 'farcaster.xyz', 'warpcast.com',
  'galxe.com', 'zealy.io', 'guild.xyz', 'paragraph.xyz', 'hey.xyz', 'bento.me', 'beacons.ai', 'carrd.co',
  'vercel.app', 'netlify.app', 'pages.dev', 'forms.gle', 'typeform.com', 'google.com', 'apple.com', 'youtube.com', 'youtu.be',
]);

function inferPersonRole(text: string): ProjectTeamRole {
  if (/co-?founder|联合创始人|联创/i.test(text)) return 'co_founder';
  if (/\b(?:cto|core\s+dev|developer|engineer)\b|核心开发|开发者|研究员/i.test(text)) return 'core_dev';
  if (/\badvisor\b|顾问/i.test(text)) return 'advisor';
  if (/\b(?:operator|growth|bd|community)\b|运营|增长/i.test(text)) return 'operator';
  return 'founder';
}

function extractReferencedHandle(selfHandle: string, text: string, knownOfficials?: string[]): string | null {
  for (const off of knownOfficials || []) {
    const c = extractHandleString(off);
    if (c && c !== selfHandle && !HARD_INFRA_HANDLES.has(c)) return c;
  }
  const res = [
    /(?:官方(?:项目)?主号|项目主号|项目官推|官方主号|旗下项目|所属项目)\s*[:：]?\s*@([a-z0-9_]{2,30})/i,
    /(?:co-?founder|founder|cto|ceo|building|core\s*dev|dev|researcher|creator)\s*(?:of|at|@|:)?\s*@([a-z0-9_]{2,30})/i,
    /@([a-z0-9_]{2,30})\s*(?:的\s*)?(?:创始人|联合创始人|联创|核心开发|开发者|CTO|CEO)/i,
    /(?:创始人|联合创始人|联创|核心开发|开发者)\s*[@（(]?\s*@([a-z0-9_]{2,30})/i,
  ];
  for (const re of res) {
    const cand = extractHandleString(text.match(re)?.[1]);
    if (cand && cand !== selfHandle && !HARD_INFRA_HANDLES.has(cand)) return cand;
  }
  for (const raw of text.match(/@([a-z0-9_]{2,30})/gi) || []) {
    const cand = extractHandleString(raw);
    if (cand && cand !== selfHandle && !HARD_INFRA_HANDLES.has(cand)) return cand;
  }
  return null;
}

const SOLO_DEV_INTERACTIVE_SITE_RE =
  /\b(?:free\s*mint|freemint|mint(?:ing)?|inscription|ordinals?|runes?|brc-?20|rare\s*sat|nft|dapp|smart\s+contract|contract\s+address|deploy(?:ed|ing)?|on-?chain|testnet|mainnet|claim|launchpad|airdrop|whitelist|allowlist|staking|vault|swap|dex)\b|0x[a-f0-9]{40}|免费\s*mint|铸造|铭文|符文|稀有聪|合约|链上交互|测试网|主网|白名单|空投|官网直连/i;

export function isSoloDevDirectProject(input: EntityIdentityInput, canonicalProjectHandle: string | null): boolean {
  if (canonicalProjectHandle) return false;
  if (Array.isArray(input.officialProjectHandles) && input.officialProjectHandles.some((h) => Boolean(extractHandleString(h)))) {
    return false;
  }
  const cleanWebsite = sanitizeProjectWebsiteUrl(input.websiteUrl || '');
  const rootDomain = String(input.canonicalRootDomain || '').trim().toLowerCase().replace(/^www\./, '')
    || (cleanWebsite ? extractRootDomainFromUrl(cleanWebsite) : '');
  if (!rootDomain || SHARED_DOMAINS.has(rootDomain) || IGNORED_DOMAINS.has(rootDomain) || isThirdPartyLaunchpadHostUrl(input.handle, cleanWebsite || input.websiteUrl)) {
    return false;
  }
  const contractAddr = String(input.contractAddress || '').trim();
  if (contractAddr && /^0x[a-f0-9]{40}$/i.test(contractAddr)) {
    return true;
  }
  const productCorpus = [
    input.displayName,
    input.bio,
    input.oneLinerZh,
    input.oneLinerEn,
    input.stepsZh,
    input.stepsEn,
    cleanWebsite,
  ]
    .filter(Boolean)
    .join('\n');
  return SOLO_DEV_INTERACTIVE_SITE_RE.test(productCorpus);
}

export function detectNonProjectEntityHandle(input: EntityIdentityInput): NonProjectEntityDetection {
  const handle = extractHandleString(input.handle) || String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const display = String(input.displayName || '').trim();
  const bio = String(input.bio || '').trim();
  const oneZh = String(input.oneLinerZh || '').trim();
  const oneEn = String(input.oneLinerEn || '').trim();
  const riskZh = String(input.coreRiskZh || '').trim();
  const riskEn = String(input.coreRiskEn || '').trim();
  const combined = [display, bio, oneZh, oneEn, riskZh, riskEn].filter(Boolean).join('\n');

  const isCnSub = CN_REGIONAL_SUFFIX_RE.test(handle);
  const isOtherRegionalSub = OTHER_REGIONAL_SUFFIX_RE.test(handle);
  const regionalTextHit = REGIONAL_TEXT_RE.test(`${display}\n${bio}\n${oneZh}\n${oneEn}`);
  if (isCnSub || regionalTextHit || (isOtherRegionalSub && input.parentHandleExists === true)) {
    const stripped = isCnSub
      ? handle.replace(CN_REGIONAL_SUFFIX_RE, '')
      : isOtherRegionalSub
        ? handle.replace(OTHER_REGIONAL_SUFFIX_RE, '')
        : '';
    const refHandle = extractReferencedHandle(handle, combined, input.officialProjectHandles) || (stripped.length >= 2 ? stripped : null);
    return {
      isNonProject: true, kind: 'regional_sub_account', canonicalProjectHandle: refHandle && refHandle !== handle ? refHandle : null, role: 'operator',
      reasonZh: refHandle ? `地区/中文分号不单独占用精选位，已归档并归并至官方主号 @${refHandle}` : '地区/中文社区分号不单独占用精选位，已自动归档',
      reasonEn: refHandle ? `Regional sub-account archived in favor of canonical @${refHandle}.` : 'Regional community sub-account archived.',
    };
  }

  if (isPersonalOrNonPlayableAccount({ handle, display_name: display, bio, website_url: input.websiteUrl, one_liner_zh: oneZh, one_liner_en: oneEn, risk_note_zh: riskZh, risk_note_en: riskEn })) {
    return {
      isNonProject: true, kind: 'personal_founder', canonicalProjectHandle: null, role: 'operator',
      reasonZh: '个人交易/KOL/内容号或无参与路径账号，直接归入已淘汰',
      reasonEn: 'Personal/KOL/content or non-playable account; routed directly to dropped.',
    };
  }
  const isOrgHandle = ORG_ENTITY_HANDLE_RE.test(handle);
  const explicitPersonal = Boolean(input.isFounderPersonalHandle) || EXPLICIT_PERSONAL_ZH_RE.test(`${bio}\n${oneZh}`);
  const startBuildingHit = PERSONAL_START_BUILDING_RE.test(bio) && !PROJECT_BIO_CUE_RE.test(bio);
  const personHit = explicitPersonal || (!isOrgHandle && (
    PERSONAL_SELF_ZH_RE.test(`${bio}\n${oneZh}`) ||
    PERSONAL_SUBJECT_ZH_RE.test(`${oneZh}\n${bio}`) ||
    PERSONAL_BIO_EN_RE.test(`${bio}\n${oneEn}`) ||
    startBuildingHit
  ));
  if (personHit) {
    const canonicalProjectHandle = extractReferencedHandle(handle, `${bio}\n${oneZh}\n${oneEn}`, input.officialProjectHandles);
    // Solo-dev direct-launch exception: personal/dev handle shipping an interactive on-chain contract or mint site
    // on its own non-shared domain with NO separate official project @handle (e.g. @0xwhom -> qubitcats.com).
    if (isSoloDevDirectProject(input, canonicalProjectHandle)) {
      return {
        isNonProject: false,
        kind: null,
        canonicalProjectHandle: null,
        role: inferPersonRole(combined),
        reasonZh: '',
        reasonEn: '',
      };
    }
    return {
      isNonProject: true, kind: 'personal_founder',
      canonicalProjectHandle,
      role: inferPersonRole(combined),
      reasonZh: '个人/创始人账号已归入团队与聪明钱信源，不单独占用精选位',
      reasonEn: 'Personal/founder handle moved to team & smart-money sources; not kept as standalone featured project.',
    };
  }
  return { isNonProject: false, kind: null, canonicalProjectHandle: null, role: 'founder', reasonZh: '', reasonEn: '' };
}

export function findHigherRankedDomainOwner(
  intelDb: DatabaseSync | null | undefined, handle: string, rootDomain: string, currentFollowers: number | null | undefined,
): { handle: string; followers: number } | null {
  const cleanHandle = extractHandleString(handle) || '';
  const dom = String(rootDomain || '').trim().toLowerCase().replace(/^www\./, '');
  if (!intelDb || !cleanHandle || !dom || SHARED_DOMAINS.has(dom)) return null;
  try {
    const owner = intelDb.prepare(`
      SELECT handle, COALESCE(current_followers, 0) AS followers FROM projects
      WHERE LOWER(handle) != ? AND LOWER(canonical_root_domain) = ?
        AND pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
      ORDER BY COALESCE(current_followers, 0) DESC, CASE UPPER(grade) WHEN 'S' THEN 0 ELSE 1 END, first_seen_at ASC
      LIMIT 1
    `).get(cleanHandle, dom) as { handle?: string; followers?: number } | undefined;
    if (owner?.handle && Number(owner.followers || 0) >= Number(currentFollowers || 0)) {
      return { handle: owner.handle, followers: Number(owner.followers || 0) };
    }
  } catch { /* minimal fixture */ }
  return null;
}

function upsertFounderSmartAccount(intelDb: DatabaseSync, handle: string, displayName: string, bio: string, followers: number, nowIso: string): void {
  if (isDisabledSmartAccountHandle(handle)) return;
  try {
    const cols = new Set((intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
    if (cols.has('role_axis') && cols.has('scout_power_score')) {
      intelDb.prepare(`
        INSERT INTO smart_accounts (handle, display_name, status, role, tier, weight, entity_type, role_axis, scout_power_score, bio, followers, created_at, updated_at)
        VALUES (?, ?, 'active', 'scout', 'A', 6.5, 'founder_builder', 'founder_builder', 60, ?, ?, ?, ?)
        ON CONFLICT(handle) DO UPDATE SET
          status = CASE WHEN smart_accounts.status = 'rejected' THEN 'rejected' ELSE 'active' END,
          entity_type = 'founder_builder', role_axis = 'founder_builder',
          scout_power_score = MAX(COALESCE(smart_accounts.scout_power_score, 0), 60),
          followers = MAX(COALESCE(smart_accounts.followers, 0), excluded.followers), updated_at = excluded.updated_at
      `).run(handle, displayName || handle, bio.slice(0, 400), followers, nowIso, nowIso);
    } else {
      intelDb.prepare(`
        INSERT INTO smart_accounts (handle, display_name, status, role, tier, weight, entity_type, bio, followers, created_at, updated_at)
        VALUES (?, ?, 'active', 'scout', 'A', 6.5, 'founder_builder', ?, ?, ?, ?)
        ON CONFLICT(handle) DO UPDATE SET
          status = CASE WHEN smart_accounts.status = 'rejected' THEN 'rejected' ELSE 'active' END,
          entity_type = 'founder_builder',
          followers = MAX(COALESCE(smart_accounts.followers, 0), excluded.followers), updated_at = excluded.updated_at
      `).run(handle, displayName || handle, bio.slice(0, 400), followers, nowIso, nowIso);
    }
  } catch { /* minimal fixture */ }
}

function seedAndEnqueueCanonicalProject(
  intelDb: DatabaseSync, canonicalHandle: string, sourceHandle: string, chainSlug: string, websiteUrl: string, rootDomain: string, nowIso: string,
): string | null {
  try {
    const existing = intelDb.prepare(`SELECT handle, pool_tier, grade FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(canonicalHandle) as { handle?: string; pool_tier?: string; grade?: string } | undefined;
    if (!existing) {
      intelDb.prepare(`
        INSERT OR IGNORE INTO projects (
          handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, website_url, canonical_root_domain,
          one_liner_zh, one_liner_en, first_discoverer, first_seen_at, version, created_at, updated_at
        ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        canonicalHandle, canonicalHandle, chainSlug || 'unannounced', websiteUrl, rootDomain,
        `@${canonicalHandle} 由创始人/关联号 @${sourceHandle} 自动剥离发现，待深度核验。`,
        `@${canonicalHandle} discovered from personal/sub-account @${sourceHandle}; pending due diligence.`,
        `founder:${sourceHandle}`, nowIso, nowIso, nowIso,
      );
    } else if (existing.pool_tier === 'featured' || existing.pool_tier === 'tracked' || existing.pool_tier === 'dropped' || String(existing.grade || '').toUpperCase() === 'REJECT') {
      return null;
    }
    const cutoff7dIso = new Date((Date.parse(nowIso) || Date.now()) - 7 * 86_400_000).toISOString();
    const dup = intelDb.prepare(`
      SELECT id FROM agent_tasks
      WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst'
        AND (
          status IN ('queued','running')
          OR (status = 'completed' AND COALESCE(result_json, '') NOT LIKE '%"grade":"PENDING"%' AND COALESCE(NULLIF(finished_at, ''), created_at) >= ?)
        )
      LIMIT 1
    `).get(canonicalHandle, cutoff7dIso) as { id?: string } | undefined;
    if (dup?.id) return dup.id;
    const taskId = `task_ent_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    intelDb.prepare(`
      INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
      VALUES (?, 'founder_entity_redirect', 'analyst', ?, ?, 80, 'queued', ?, ?, ?, 'entity_identity_guard', ?)
    `).run(taskId, canonicalHandle, chainSlug || 'unannounced', Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps), AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify({ from_personal_handle: sourceHandle, website_url: websiteUrl }), nowIso);
    return taskId;
  } catch { return null; }
}

export function reconcileNonProjectOrDuplicateEntity(
  intelDb: DatabaseSync | null | undefined, decision: AnalystDecisionOutput, signals: Partial<EntityIdentityInput>, nowIso: string,
): ReconcileEntityResult {
  const handle = extractHandleString(signals.handle || decision.projectHandle) || decision.projectHandle.toLowerCase();
  const cleanWebsite = sanitizeProjectWebsiteUrl(signals.websiteUrl || '');
  const rootDomain = String(signals.canonicalRootDomain || '').trim().toLowerCase() || (cleanWebsite ? extractRootDomainFromUrl(cleanWebsite) : '');

  let parentHandleExists = signals.parentHandleExists;
  if (parentHandleExists === undefined && intelDb && OTHER_REGIONAL_SUFFIX_RE.test(handle)) {
    const parentCandidate = handle.replace(OTHER_REGIONAL_SUFFIX_RE, '');
    if (parentCandidate.length >= 2) {
      try {
        const pRow = intelDb.prepare(`SELECT 1 AS ok FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(parentCandidate) as { ok?: number } | undefined;
        parentHandleExists = Boolean(pRow?.ok);
      } catch { parentHandleExists = false; }
    }
  }

  let detection = detectNonProjectEntityHandle({
    ...signals, handle, parentHandleExists, oneLinerZh: signals.oneLinerZh ?? decision.oneLiner.zh, oneLinerEn: signals.oneLinerEn ?? decision.oneLiner.en,
    stepsZh: signals.stepsZh ?? decision.gameplay.steps.zh, stepsEn: signals.stepsEn ?? decision.gameplay.steps.en,
    coreRiskZh: signals.coreRiskZh ?? decision.gameplay.coreRisk.zh, coreRiskEn: signals.coreRiskEn ?? decision.gameplay.coreRisk.en,
    canonicalRootDomain: rootDomain, websiteUrl: cleanWebsite,
  });
  if (!detection.isNonProject && rootDomain) {
    const owner = findHigherRankedDomainOwner(intelDb, handle, rootDomain, signals.currentFollowers);
    if (owner) {
      detection = {
        isNonProject: true, kind: 'duplicate_domain', canonicalProjectHandle: owner.handle, role: 'operator',
        reasonZh: `同官网重复账号，已归档并保留主官号 @${owner.handle}`,
        reasonEn: `Duplicate handle sharing canonical root domain with @${owner.handle}; archived.`,
      };
    }
  }
  if (!detection.isNonProject) return { mutated: false, decision, detection: null, seededCanonicalHandle: null, taskId: null };

  let seededCanonicalHandle: string | null = null;
  let taskId: string | null = null;
  if (intelDb) {
    const followers = Math.max(0, Math.round(Number(signals.currentFollowers || 0)));
    if (detection.kind === 'personal_founder') {
      upsertFounderSmartAccount(intelDb, handle, String(signals.displayName || handle), String(signals.bio || decision.oneLiner.zh), followers, nowIso);
      if (detection.canonicalProjectHandle) {
        try {
          new ProjectTeamRepository(intelDb).upsertMember({
            projectHandle: detection.canonicalProjectHandle, personHandle: handle, displayName: String(signals.displayName || handle),
            role: detection.role, bio: String(signals.bio || ''), followers, confidence: 84, source: 'entity_identity_guard', nowIso,
          });
        } catch { /* ignore */ }
        taskId = seedAndEnqueueCanonicalProject(intelDb, detection.canonicalProjectHandle, handle, decision.chainSlug, cleanWebsite, rootDomain, nowIso);
        seededCanonicalHandle = detection.canonicalProjectHandle;
      }
    } else if (detection.kind === 'regional_sub_account' && detection.canonicalProjectHandle) {
      taskId = seedAndEnqueueCanonicalProject(intelDb, detection.canonicalProjectHandle, handle, decision.chainSlug, cleanWebsite, rootDomain, nowIso);
      seededCanonicalHandle = detection.canonicalProjectHandle;
    }
    const targetTier = detection.kind === 'personal_founder' ? 'dropped' : 'archived';
    try {
      new ProjectTransitionRepository(intelDb).record({
        projectHandle: handle, transitionType: 'pool_demotion', fromValue: decision.poolTier, toValue: targetTier,
        reasonZh: detection.reasonZh, reasonEn: detection.reasonEn, actor: 'entity_identity_guard', createdAt: nowIso,
      });
    } catch { /* ignore */ }
  }
  const isFounder = detection.kind === 'personal_founder';
  return {
    mutated: true, detection, seededCanonicalHandle, taskId,
    decision: {
      ...decision,
      poolTier: isFounder ? 'dropped' : 'archived',
      grade: isFounder ? 'REJECT' : 'B',
      ...(isFounder ? { entityKind: 'founder_personal' as const } : {}),
      ...(isFounder && detection.canonicalProjectHandle ? { affiliatedProjectHandle: detection.canonicalProjectHandle } : {}),
      memorySummary: { zh: detection.reasonZh, en: detection.reasonEn },
    },
  };
}
