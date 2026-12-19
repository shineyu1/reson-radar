/**
 * Autonomous Multi-Step Investigator Agent (`investigator.ts`).
 * Triggered ONLY when Slow Sentinels or Fast-Lane Master Gates catch a real anomaly.
 * Runs autonomous evidence tools BEFORE synthesizing:
 *   - Tool 1: EIP-1967 Proxy Penetration + Bytecode PUSH4/ASCII Extractor + Catalog Check (`contract-inspector.ts`)
 *   - Tool 2: GitHub Commit File & Patch Inspector
 *   - Tool 3: Cross-Platform Tweet Corroboration
 */

import type { DatabaseSync } from 'node:sqlite';
import { armTargetForFastLane, upsertLaunchpadCase, type CaseAudience, type CaseStage, type LaunchpadCaseRecord } from './case-store.js';
import { inspectContractOnChain, type ContractInspectionResult } from './contract-inspector.js';
import { getPlatformCoreContractAddresses, PLATFORM_MANIFESTS, type LaunchpadPlatformId } from './manifests.js';
import { fetchLatestTweetsFullText, type SentinelClue } from './slow-sentinels.js';

export interface InvestigationResult {
  caseRecord: LaunchpadCaseRecord;
  tools_used: string[];
  armed_count: number;
  used_ai: boolean;
  primaryInspection?: ContractInspectionResult | null;
}

async function fetchJsonOptional<T>(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 8000,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<T | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { signal: ctrl.signal, headers: { 'User-Agent': 'ResonInvestigator/2.0', ...headers } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function toolInspectGithubCommit(
  repo: string,
  sha: string,
  githubToken: string | undefined,
  fetchFn: typeof globalThis.fetch
): Promise<{ message: string; files: string[]; patchSummary: string; contractsFound: string[] } | null> {
  const token = (githubToken || '').trim();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const j = await fetchJsonOptional<{
    commit?: { message?: string };
    files?: Array<{ filename?: string; status?: string; patch?: string }>;
  }>(`https://api.github.com/repos/${repo}/commits/${sha}`, headers, 8000, fetchFn);
  if (!j) return null;
  const files = (j.files || []).map((f) => `${f.status || 'mod'}:${f.filename || ''}`).slice(0, 15);
  const allPatches = (j.files || []).map((f) => `--- ${f.filename}\n${String(f.patch || '').slice(0, 350)}`).join('\n').slice(0, 1800);
  const contractsFound = [...new Set((allPatches.match(/0x[a-fA-F0-9]{40}/g) || []).map((a) => a.toLowerCase()))]
    .filter((a) => a !== '0x0000000000000000000000000000000000000000')
    .slice(0, 8);
  return { message: String(j.commit?.message || '').slice(0, 500), files, patchSummary: allPatches, contractsFound };
}

async function toolCrossCheckTweets(
  platform: LaunchpadPlatformId,
  fetchFn: typeof globalThis.fetch
): Promise<string> {
  const manifest = PLATFORM_MANIFESTS.find((m) => m.id === platform);
  const handles = [...new Set([...(manifest?.twitter_handles || []), '_unisignal'])].slice(0, 3);
  const lines: string[] = [];
  for (const h of handles) {
    const tws = await fetchLatestTweetsFullText(h, 2, fetchFn);
    for (const t of tws) {
      lines.push(`@${h} (${t.createdAt}): ${t.text.replace(/\s+/g, ' ').slice(0, 220)}`);
    }
  }
  return lines.join('\n').slice(0, 1200);
}

function formatCatalogVerdict(info: ContractInspectionResult): string {
  if (info.catalogStatus === 'known_app_upgrade') {
    return `命中官网已知小程序 [${info.matchedKnownApps.join(', ')}]（目录共 ${info.knownAppCatalogCount} 个），疑似已有小程序升级/新工厂`;
  }
  if (info.catalogStatus === 'unlisted_new_mode') {
    return `未在当前 ${info.knownAppCatalogCount} 个官方小程序目录发现，疑似全新未上线模式`;
  }
  if (info.catalogStatus === 'catalog_unavailable') {
    return '本地暂无官网小程序快照，暂无法对照';
  }
  return '未归类';
}

function buildDeterministicFallback(
  clue: SentinelClue,
  inspections: ContractInspectionResult[],
  autoArmedAddr: string
): { headlineZh: string; summaryZh: string; confirmedFacts: string[]; hypotheses: string[]; stage: CaseStage; confidence: number } {
  const primary = inspections[0];
  if (!primary) {
    return {
      headlineZh: clue.title.slice(0, 54),
      summaryZh: clue.detail.slice(0, 260),
      confirmedFacts: [clue.detail.slice(0, 180)],
      hypotheses: ['待研究员核查具体上线时间、参与门槛及首批标的入口'],
      stage: 'rumour',
      confidence: 55,
    };
  }

  const targetShort = primary.address.slice(0, 10);
  const proxyInfo = primary.implAddress
    ? `代理 ${targetShort} 穿透至实现 ${primary.implAddress.slice(0, 10)} (${primary.implByteSize}B)`
    : `合约 ${targetShort} (${primary.byteSize}B)`;
  const catalogVerdict = formatCatalogVerdict(primary);

  let headlineZh = clue.title.slice(0, 54);
  if (primary.catalogStatus === 'known_app_upgrade' && primary.matchedKnownApps.length > 0) {
    headlineZh = `${clue.platform.toUpperCase()} 老小程序 ${primary.matchedKnownApps[0]} 疑似升级/新工厂`;
  } else if (primary.catalogStatus === 'unlisted_new_mode' && primary.productName) {
    headlineZh = `${clue.platform.toUpperCase()} 疑似未公开新模式：${primary.productName}`;
  } else if (primary.productName) {
    headlineZh = `${clue.platform.toUpperCase()} 新工厂：${primary.productName}`;
  }

  const clueBits: string[] = [];
  if (primary.productName) clueBits.push(`项目标识 ${primary.productName}`);
  if (primary.descriptionSentence) clueBits.push(`核心说明 "${primary.descriptionSentence.slice(0, 150)}"`);
  else if (primary.businessStrings.length > 0) clueBits.push(`字节码标识 ${primary.businessStrings.slice(0, 4).join(', ')}`);
  const armNote = autoArmedAddr ? `；已自动武装 1s 快轨监控 ${autoArmedAddr}` : '';
  const summaryZh = `${proxyInfo}${clueBits.length > 0 ? `，提炼出${clueBits.join('、')}` : ''}；${catalogVerdict}${armNote}。`.slice(0, 480);

  const confirmedFacts: string[] = [
    primary.implAddress
      ? `代理穿透: ${primary.address} (${primary.byteSize}B, ${primary.proxyType}) -> 实现合约 ${primary.implAddress} (${primary.implByteSize}B)`
      : `链上合约: ${primary.address} (${primary.byteSize}B)`,
  ];
  if (primary.businessStrings.length > 0) {
    confirmedFacts.push(`字节码业务线索: ${primary.businessStrings.slice(0, 6).join(' | ')}`);
  }
  if (primary.catalogStatus !== 'inconclusive') {
    confirmedFacts.push(`官网目录比对: ${catalogVerdict}`);
  }
  if (autoArmedAddr) {
    confirmedFacts.push(`已自动武装 1s 快轨监控地址: ${autoArmedAddr}`);
  }
  if (primary.functions.length > 0) {
    confirmedFacts.push(`公开函数签名: ${primary.functions.slice(0, 6).join(', ')}`);
  }

  const hypotheses =
    primary.catalogStatus === 'known_app_upgrade'
      ? [`待核查 ${primary.matchedKnownApps.join(', ')} 本次工厂升级的权限、费率及上线时间`]
      : ['待核查新模式上线窗口、前端入口及首批发射标的'];

  const hasStrongEvidence = Boolean(primary.implAddress || primary.businessStrings.length > 0);
  return {
    headlineZh: headlineZh.slice(0, 60),
    summaryZh,
    confirmedFacts: confirmedFacts.slice(0, 5),
    hypotheses,
    stage: hasStrongEvidence ? 'investigating' : 'rumour',
    confidence: hasStrongEvidence ? 75 : 55,
  };
}

export async function runAutonomousInvestigation(
  appDb: DatabaseSync,
  env: Record<string, string | undefined>,
  clue: SentinelClue,
  nowMs = Date.now(),
  opts: { fetchFn?: typeof globalThis.fetch } = {}
): Promise<InvestigationResult> {
  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  const nowIso = new Date(nowMs).toISOString();
  const toolsUsed: string[] = [];
  const evidenceParts: string[] = [`[原始线索] ${clue.title}\n${clue.detail}`];
  const coreGateAddrs = getPlatformCoreContractAddresses();
  const autoArmedAddr = clue.meta?.auto_armed_address?.trim().toLowerCase() || '';

  const discoveredContracts = new Set<string>();
  if (autoArmedAddr) discoveredContracts.add(autoArmedAddr);
  for (const c of clue.meta?.contracts || []) {
    if (c) discoveredContracts.add(c.toLowerCase());
  }

  if (clue.meta?.repo && clue.meta?.sha) {
    const gh = await toolInspectGithubCommit(clue.meta.repo, clue.meta.sha, env.GITHUB_TOKEN, fetchImpl);
    if (gh) {
      toolsUsed.push('github_commit_diff');
      gh.contractsFound.forEach((c) => discoveredContracts.add(c));
      evidenceParts.push(`[GitHub Commit 详情]\nMessage: ${gh.message}\nFiles: ${gh.files.join(', ')}\nPatch节选:\n${gh.patchSummary}`);
    }
  }

  const nonGate = [...discoveredContracts].filter((a) => !coreGateAddrs.has(a));
  const toInspect = (nonGate.length > 0 ? nonGate : [...discoveredContracts]).slice(0, 2);
  const inspections: ContractInspectionResult[] = [];
  for (const addr of toInspect) {
    const info = await inspectContractOnChain(appDb, clue.platform, addr, fetchImpl);
    if (info.isContract) {
      inspections.push(info);
      toolsUsed.push(info.implAddress ? `contract_4byte:${addr.slice(0, 10)}->${info.implAddress.slice(0, 10)}` : `contract_4byte:${addr.slice(0, 10)}`);
      const proxyDesc = info.implAddress
        ? `${info.address} (${info.byteSize}B, ${info.proxyType}) -> impl=${info.implAddress} (${info.implByteSize}B)`
        : `${info.address} (${info.byteSize}B)`;
      evidenceParts.push(
        `[链上合约深度反查] ${proxyDesc}\n目录比对=${formatCatalogVerdict(info)}\n` +
        `项目名=${info.productName || '未知'} | 核心说明=${info.descriptionSentence || '无'}\n` +
        `业务字符串=${info.businessStrings.join(' | ') || '无'} | 函数签名=${info.functions.join(', ') || '未命中公开签名库'}`
      );
    }
  }

  if (clue.source !== 'twitter') {
    const twContext = await toolCrossCheckTweets(clue.platform, fetchImpl);
    if (twContext) {
      toolsUsed.push('twitter_cross_check');
      evidenceParts.push(`[近期官推与情报源交叉核对]\n${twContext}`);
    }
  }

  const weakAiEnabled = String(env.LAUNCHPAD_ENABLE_WEAK_AI || '').trim() === '1';
  const baseUrl = String(env.AI_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(env.AI_API_KEY || '').trim();
  const model = String(env.AI_MODEL_PRIMARY || 'group/group').trim();

  const fallback = buildDeterministicFallback(clue, inspections, autoArmedAddr);
  let { headlineZh, summaryZh, confirmedFacts, hypotheses, stage, confidence } = fallback;
  let usedAi = false;

  if (!weakAiEnabled) {
    console.warn('[Investigator] AI skipped -> deterministic fallback (reason=weak_ai_disabled_pika_primary)');
  } else if (!baseUrl) {
    console.warn('[Investigator] AI degraded -> deterministic fallback (reason=missing_ai_base_url)');
  } else {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 22_000);
    try {
      const resp = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({
          model,
          temperature: 0.15,
          max_tokens: 650,
          messages: [
            {
              role: 'system',
              content:
                '你是 Reson 首席发射台新模式调查 Agent。请根据工具取证材料输出严格 JSON，重点写清项目/模式名、玩法机制、属于未公开新模式还是老小程序升级，以及是否已自动武装1s监控：' +
                '{"headline_zh":"18字内醒目标题","stage":"rumour或confirmed","confidence":0到100整数,"summary_zh":"2句话讲清是什么新玩法、官网对照结论及现在到了哪一步","confirmed_facts":["只写证据里实锤的规则/机制/目录比对/费率，最多4条"],"hypotheses":["未官宣或待研究员核查的要点，最多2条"]}。',
            },
            { role: 'user', content: evidenceParts.join('\n\n').slice(0, 3600) },
          ],
        }),
      });
      if (!resp.ok) {
        console.warn(`[Investigator] AI degraded -> deterministic fallback (reason=http_${resp.status})`);
      } else {
        const j = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const raw = String(j.choices?.[0]?.message?.content || '');
        const m = raw.match(/\{[\s\S]*\}/);
        const parsed = m
          ? (JSON.parse(m[0]) as {
              headline_zh?: string; stage?: string; confidence?: number;
              summary_zh?: string; confirmed_facts?: unknown[]; hypotheses?: unknown[];
            })
          : null;
        if (parsed?.headline_zh && parsed?.summary_zh) {
          usedAi = true;
          headlineZh = parsed.headline_zh.trim().slice(0, 60);
          summaryZh = parsed.summary_zh.trim().slice(0, 360);
          stage = parsed.stage === 'confirmed' ? 'confirmed' : 'rumour';
          confidence = Math.max(10, Math.min(99, Number(parsed.confidence || 65)));
          if (Array.isArray(parsed.confirmed_facts) && parsed.confirmed_facts.length > 0) {
            confirmedFacts = parsed.confirmed_facts.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5);
          }
          if (Array.isArray(parsed.hypotheses)) {
            hypotheses = parsed.hypotheses.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3);
          }
        } else {
          console.warn('[Investigator] AI degraded -> deterministic fallback (reason=invalid_ai_payload)');
        }
      }
    } catch (err) {
      const reason = (err as Error)?.name === 'AbortError' ? 'timeout' : 'request_failed';
      console.warn(`[Investigator] AI degraded -> deterministic fallback (reason=${reason})`);
    } finally {
      clearTimeout(timer);
    }
  }

  const audience: CaseAudience = stage === 'confirmed' && confidence >= 80 ? 'public_lab' : 'researcher_only';
  const contractsArr = [...discoveredContracts].slice(0, 5);

  const { caseRecord } = upsertLaunchpadCase(appDb, {
    caseKey: clue.caseKey,
    platform: clue.platform,
    stage,
    audience,
    confidence,
    headlineZh,
    summaryZh,
    confirmedFacts,
    hypotheses,
    actionUrl: clue.actionUrl,
    evidenceItem: { source: clue.source, title: clue.title, detail: clue.detail.slice(0, 300), url: clue.actionUrl, captured_at: nowIso },
    armedContracts: contractsArr,
    nowIso,
  });

  let armedCount = 0;
  for (const c of contractsArr) {
    if (coreGateAddrs.has(c.toLowerCase())) continue;
    const shouldArm = stage === 'confirmed' || confidence >= 65 || c.toLowerCase() === autoArmedAddr;
    if (!shouldArm) continue;
    armTargetForFastLane(appDb, {
      caseId: caseRecord.id,
      platform: clue.platform,
      targetType: 'contract',
      addressOrSlug: c,
      labelZh: headlineZh,
      actionUrl: clue.actionUrl,
      quotaMax: 3,
      nowIso,
    });
    armedCount += 1;
  }

  return {
    caseRecord,
    tools_used: toolsUsed,
    armed_count: armedCount,
    used_ai: usedAi,
    primaryInspection: inspections[0] ?? null,
  };
}
