/**
 * Pod 3 — Curated Website/Chain Hygiene & Self-QA Audit (`pod3-qa.ts`, <220 lines).
 * Companion module to `pod3-hygiene.ts` to keep every file well under the 400-line ceiling.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  canonicalizeMilestoneKey,
  extractRootDomainFromUrl,
  findSemanticDuplicateStageKey,
  inferCanonicalChainFromTexts,
  isSocialWebsiteUrl,
  sanitizeProjectChainLabel,
  type MilestoneCandidateLike,
} from '@reson/tools';

const ZERO_NEGATION_RE = /与\s*zero\s*生态无|no\s+confirmed.*zero|not\s+(?:on|built\s+on)\s+zero/i;
const ZERO_EVIDENCE_RE = /zero\s*chain|layerzero|zerointerop|tzer0|t0\.fun|t0dotfun|zero\s*链|zero\s*主网|zero\s*测试网|\bzro\b/i;

const NON_OFFICIAL_HOSTS = new Set([
  'pbs.twimg.com', 'video.twimg.com', 'pic.twitter.com', 'pic.x.com',
  'youtube.com', 'youtu.be', 'rootdata.com', 'www.rootdata.com',
  'linkedin.com', 'instagram.com', 'reddit.com', 'luma.com', 'lu.ma',
]);

function isUnknownChain(slug: string, label: string): boolean {
  const s = slug.trim().toLowerCase();
  const l = label.trim().toLowerCase();
  const bad = new Set(['', 'unknown_chain', 'unknown', 'unannounced', 'tba', 'tbd', '未知', '待公布', '暂未公布', '暂未公布链', '待定']);
  return bad.has(s) || bad.has(l);
}

function extractOfficialWebsiteFromText(text: string): string {
  const matches = String(text || '').match(/https?:\/\/[^\s"'<>)\]},\\]+/gi) ?? [];
  for (const raw of matches) {
    const clean = raw.replace(/[.,;:!?)]+$/, '');
    if (!clean || isSocialWebsiteUrl(clean)) continue;
    try {
      const host = new URL(clean).hostname.toLowerCase().replace(/^www\./, '');
      if (!host || NON_OFFICIAL_HOSTS.has(host)) continue;
      return clean;
    } catch { /* skip malformed url */ }
  }
  return '';
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function prepareCuratedWebsiteAndChainHygiene(intelDb: DatabaseSync, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  const projects = intelDb
    .prepare(
      `SELECT handle, display_name, website_url, canonical_root_domain, docs_url, chain_slug, chain_label,
              one_liner_zh, one_liner_en, why_worth_zh, why_worth_en, how_to_play_zh, how_to_play_en, profile_json
       FROM projects WHERE pool_tier IN ('featured', 'tracked')`,
    )
    .all() as Array<Record<string, string>>;

  const eventsStmt = intelDb.prepare(
    `SELECT payload_json FROM raw_events WHERE LOWER(project_handle) = LOWER(?) ORDER BY id DESC LIMIT 8`,
  );
  let scoutEcoStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    scoutEcoStmt = intelDb.prepare(
      `SELECT COALESCE(s.ecosystem_slug, '') AS eco, COALESCE(s.chain_tags_json, '[]') AS tags
       FROM endorsement_edges e
       INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
       WHERE LOWER(e.target_handle) = LOWER(?) AND s.status IN ('active', 'probation') LIMIT 15`,
    );
  } catch {
    try {
      scoutEcoStmt = intelDb.prepare(
        `SELECT COALESCE(s.ecosystem_slug, '') AS eco, COALESCE(s.ecosystems_json, '[]') AS tags
         FROM endorsement_edges e
         INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
         WHERE LOWER(e.target_handle) = LOWER(?) AND s.status IN ('active', 'probation') LIMIT 15`,
      );
    } catch { scoutEcoStmt = null; }
  }
  const updateStmt = intelDb.prepare(
    `UPDATE projects SET website_url = ?, canonical_root_domain = ?, chain_slug = ?, chain_label = ?, updated_at = ? WHERE handle = ?`,
  );

  let socialWebsitesCleared = 0;
  let websitesRecovered = 0;
  let rootDomainsBackfilled = 0;
  let chainLabelsCleaned = 0;
  let chainsInferred = 0;

  const processOne = (p: Record<string, string>) => {
    const origWebsite = String(p.website_url || '').trim();
    const origRootDomain = String(p.canonical_root_domain || '').trim().toLowerCase();
    let nextWebsite = origWebsite;
    let nextRootDomain = origRootDomain;
    if (nextWebsite && isSocialWebsiteUrl(nextWebsite)) {
      nextWebsite = '';
      socialWebsitesCleared += 1;
    }
    if (nextRootDomain && isSocialWebsiteUrl(nextRootDomain)) {
      nextRootDomain = '';
    }

    const needWebsite = !nextWebsite;
    const sanitizedChain = sanitizeProjectChainLabel(String(p.chain_label || ''), String(p.chain_slug || ''));
    let nextSlug = sanitizedChain.chain_slug;
    let nextLabel = sanitizedChain.chain_label;
    if (nextLabel !== String(p.chain_label || '').trim() || nextSlug !== String(p.chain_slug || '').trim().toLowerCase()) {
      chainLabelsCleaned += 1;
    }
    const needChain = isUnknownChain(nextSlug, nextLabel);

    let eventBlob = '';
    if (needWebsite || needChain) {
      try {
        const evRows = eventsStmt.all(p.handle) as Array<{ payload_json?: string }>;
        eventBlob = evRows.map((r) => String(r.payload_json || '')).join('\n');
      } catch { /* ignore */ }
    }

    if (needWebsite) {
      const recovered = extractOfficialWebsiteFromText(String(p.profile_json || ''))
        || extractOfficialWebsiteFromText(eventBlob)
        || extractOfficialWebsiteFromText(String(p.docs_url || ''));
      if (recovered) {
        nextWebsite = recovered;
        websitesRecovered += 1;
      }
    }

    if (nextWebsite && !nextRootDomain) {
      const derived = extractRootDomainFromUrl(nextWebsite);
      if (derived) {
        nextRootDomain = derived;
        rootDomainsBackfilled += 1;
      }
    }

    if (needChain) {
      let scoutEcoClue = '';
      try {
        const sRows = scoutEcoStmt ? (scoutEcoStmt.all(p.handle) as Array<{ eco?: string; tags?: string }>) : [];
        const counts = new Map<string, number>();
        for (const sr of sRows) {
          const eco = String(sr.eco || '').trim().toLowerCase();
          if (eco && eco !== 'multichain' && eco !== 'general') counts.set(eco, (counts.get(eco) ?? 0) + 1);
          try {
            for (const t of JSON.parse(String(sr.tags || '[]')) as string[]) {
              const ct = String(t || '').trim().toLowerCase();
              if (ct && ct !== 'multichain' && ct !== 'general') counts.set(ct, (counts.get(ct) ?? 0) + 1);
            }
          } catch { /* ignore */ }
        }
        const topEco = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0];
        if (topEco && topEco[1] >= 2) scoutEcoClue = `built on ${topEco[0]} ecosystem`;
      } catch { /* optional table */ }

      const inferred = inferCanonicalChainFromTexts(
        [
          p.handle, p.display_name, p.one_liner_zh, p.one_liner_en, p.why_worth_zh, p.why_worth_en,
          p.how_to_play_zh, p.how_to_play_en, nextWebsite, p.docs_url, p.profile_json, eventBlob, scoutEcoClue,
        ],
        nextSlug,
        nextLabel,
      );
      if (inferred) {
        nextSlug = inferred.chainSlug;
        nextLabel = inferred.chainLabel;
        chainsInferred += 1;
      }
    }

    if (
      nextWebsite !== origWebsite ||
      nextRootDomain !== origRootDomain ||
      nextSlug !== String(p.chain_slug || '') ||
      nextLabel !== String(p.chain_label || '')
    ) {
      updateStmt.run(nextWebsite, nextRootDomain, nextSlug, nextLabel, nowIso, p.handle);
    }
  };

  return {
    projects,
    processOne,
    buildSummary: () => ({
      scanned: projects.length,
      social_websites_cleared: socialWebsitesCleared,
      websites_recovered: websitesRecovered,
      root_domains_backfilled: rootDomainsBackfilled,
      chain_labels_cleaned: chainLabelsCleaned,
      chains_inferred: chainsInferred,
    }),
  };
}

export function hygieneCuratedWebsiteAndChain(intelDb: DatabaseSync, nowMs: number) {
  const ctx = prepareCuratedWebsiteAndChainHygiene(intelDb, nowMs);
  for (const p of ctx.projects) ctx.processOne(p);
  return ctx.buildSummary();
}

export async function hygieneCuratedWebsiteAndChainAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  batchSize = 25,
) {
  const chunk = Math.max(1, Math.floor(batchSize));
  const ctx = prepareCuratedWebsiteAndChainHygiene(intelDb, nowMs);
  for (let i = 0; i < ctx.projects.length; i += 1) {
    ctx.processOne(ctx.projects[i]!);
    if ((i + 1) % chunk === 0) await yieldTick();
  }
  return ctx.buildSummary();
}

export function runPod3SelfQaAudit(intelDb: DatabaseSync, _nowMs: number) {
  const overCapRow = intelDb
    .prepare(
      `SELECT COUNT(*) AS cnt FROM (
         SELECT project_handle FROM project_milestones
         WHERE LOWER(COALESCE(status, '')) != 'ended'
         GROUP BY project_handle HAVING COUNT(*) > 4
       )`,
    )
    .get() as { cnt?: number } | undefined;

  const openMilestones = intelDb
    .prepare(
      `SELECT project_handle, stage_key, stage_name_zh, stage_name_en, starts_at, ends_at, status
       FROM project_milestones WHERE LOWER(COALESCE(status, '')) != 'ended'`,
    )
    .all() as unknown as Array<MilestoneCandidateLike & { project_handle: string }>;
  const byProject = new Map<string, MilestoneCandidateLike[]>();
  for (const m of openMilestones) {
    const arr = byProject.get(m.project_handle) ?? [];
    arr.push(m);
    byProject.set(m.project_handle, arr);
  }
  let semanticDupCount = 0;
  for (const list of byProject.values()) {
    const seen: MilestoneCandidateLike[] = [];
    const hasDated = list.some((m) => canonicalizeMilestoneKey(m.stage_key) !== 'legacy_event' && Boolean(m.starts_at || m.ends_at));
    for (const m of list) {
      if (canonicalizeMilestoneKey(m.stage_key) === 'legacy_event' && hasDated) {
        semanticDupCount += 1;
        continue;
      }
      if (findSemanticDuplicateStageKey(seen, m)) semanticDupCount += 1;
      else seen.push(m);
    }
  }

  const orphanRow = intelDb
    .prepare(
      `SELECT COUNT(*) AS cnt FROM projects p
       WHERE p.pool_tier = 'observation' AND p.grade = 'PENDING'
         AND NOT EXISTS (
           SELECT 1 FROM agent_tasks t
           WHERE LOWER(t.target_handle) = LOWER(p.handle) AND t.status IN ('queued', 'running')
         )`,
    )
    .get() as { cnt?: number } | undefined;

  const stuckGradeARow = intelDb
    .prepare(
      `SELECT COUNT(*) AS cnt FROM projects
       WHERE pool_tier = 'observation' AND grade IN ('S', 'A')
         AND LOWER(COALESCE(health_status, 'healthy')) != 'confirmed_gone'
         AND NOT (COALESCE(bought_account_score, 0) >= 70 AND LOWER(COALESCE(funding_verification_status, 'unannounced')) != 'verified')`,
    )
    .get() as { cnt?: number } | undefined;

  const curated = intelDb
    .prepare(`SELECT website_url, chain_slug, chain_label FROM projects WHERE pool_tier IN ('featured', 'tracked')`)
    .all() as Array<{ website_url?: string; chain_slug?: string; chain_label?: string }>;

  let socialOrEmptyWebsite = 0;
  let parentheticalChain = 0;
  let unknownChain = 0;
  for (const c of curated) {
    const w = String(c.website_url || '').trim();
    if (!w || isSocialWebsiteUrl(w)) socialOrEmptyWebsite += 1;
    if (/[()（）]/.test(String(c.chain_label || ''))) parentheticalChain += 1;
    if (isUnknownChain(String(c.chain_slug || ''), String(c.chain_label || ''))) unknownChain += 1;
  }

  let falseZeroChainCount = 0;
  try {
    const zeroRows = intelDb
      .prepare(
        `SELECT handle, display_name, chain_label, one_liner_zh, one_liner_en, why_worth_zh, why_worth_en, profile_json
         FROM projects
         WHERE pool_tier IN ('observation', 'featured', 'tracked') AND LOWER(COALESCE(chain_slug, '')) = 'zero'`,
      )
      .all() as Array<Record<string, string>>;
    for (const zr of zeroRows) {
      const blob = [
        zr.handle, zr.display_name, zr.chain_label, zr.one_liner_zh, zr.one_liner_en,
        zr.why_worth_zh, zr.why_worth_en, zr.profile_json,
      ].join('\n');
      if (ZERO_NEGATION_RE.test(blob) || !ZERO_EVIDENCE_RE.test(blob)) falseZeroChainCount += 1;
    }
  } catch { /* ignore */ }

  const report = {
    projects_over_milestone_cap: Number(overCapRow?.cnt || 0),
    semantic_duplicate_milestones: semanticDupCount,
    orphan_pending_count: Number(orphanRow?.cnt || 0),
    stuck_observation_grade_a: Number(stuckGradeARow?.cnt || 0),
    curated_social_or_empty_website: socialOrEmptyWebsite,
    curated_parenthetical_chain_label: parentheticalChain,
    curated_unknown_chain: unknownChain,
    false_zero_chain_count: falseZeroChainCount,
  };
  const hasWarn = Object.values(report).some((v) => v > 0);
  return { ...report, overall_status: (hasWarn ? 'warn' : 'ok') as 'ok' | 'warn' };
}
