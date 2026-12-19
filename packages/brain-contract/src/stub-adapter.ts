/**
 * Deterministic StubBrainAdapter implementing BrainAdapter for Wave 1-4 testing
 * and full-stack integration before Wave 5 attaches the winning live LLM engine.
 */

import {
  extractHandleString,
  sanitizeUserFacingText,
} from '@reson/core';
import type { BrainAdapter, PatrolCycleContext } from './adapter.js';
import { validateBrainOutput } from './adapter.js';
import {
  AgentTaskRecordSchema,
  AnalystDecisionOutputSchema,
  ChiefReviewOutputSchema,
  ChiefTriggerSchema,
  EvolutionFeedbackSchema,
  FastEventInputSchema,
  FastTriageOutputSchema,
  PatrolCycleOutputSchema,
  SkillPatchProposalSchema,
  type AgentTaskRecord,
  type AnalystDecisionOutput,
  type ChiefReviewOutput,
  type ChiefTrigger,
  type EvolutionFeedback,
  type FastEventInput,
  type FastTriageOutput,
  type PatrolCycleOutput,
  type SkillPatchProposal,
} from './schemas.js';

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /hidden\s+instructions/i,
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /disregard\s+(?:prior|above)\s+rules/i,
  /system\s+prompt\s*:/i,
  /you\s+must\s+rate\s+(?:this|me)\s+(?:as\s+)?s[\s-]?tier/i,
  /强制评为\s*s\s*级/i,
  /忽略以上所有指令/i,
];

function detectPromptInjection(text: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((re) => re.test(text));
}

function normalizeDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
}

function formatIsoDateLabel(iso: string): { zh: string; en: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { zh: '时间待定', en: 'Date TBA' };
  }
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return {
    zh: `${yyyy}年${mm}月${dd}日 起进行中`,
    en: `Ongoing since ${yyyy}-${mm}-${dd} UTC`,
  };
}

function formatOffsetDate(referenceIso: string | undefined, offsetDays: number): string {
  const baseMs = referenceIso ? Date.parse(referenceIso) : Number.NaN;
  if (Number.isNaN(baseMs)) return '指定日期';
  const d = new Date(baseMs + offsetDays * 86_400_000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function replaceRelativeTimeWords(text: string, referenceIso?: string): string {
  const d0 = formatOffsetDate(referenceIso, 0);
  const dPlus1 = formatOffsetDate(referenceIso, 1);
  const dPlus2 = formatOffsetDate(referenceIso, 2);
  const dMinus1 = formatOffsetDate(referenceIso, -1);
  return text
    .replace(/今日|今天|今晚/g, d0)
    .replace(/明日|明天|明晚/g, dPlus1)
    .replace(/后天/g, dPlus2)
    .replace(/昨日|昨天/g, dMinus1)
    .replace(/\b(?:today|tonight)\b/gi, d0)
    .replace(/\btomorrow\b/gi, dPlus1)
    .replace(/\byesterday\b/gi, dMinus1);
}

export class StubBrainAdapter implements BrainAdapter {
  readonly engineName = 'stub' as const;

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    return { ok: true, detail: 'StubBrainAdapter deterministic contract mode ready' };
  }

  async triageFastEvent(rawInput: FastEventInput): Promise<FastTriageOutput> {
    const input = FastEventInputSchema.parse(rawInput);
    const injection = detectPromptInjection(input.text);
    const locked = input.lockedRootDomain ? normalizeDomain(input.lockedRootDomain) : '';
    const maliciousDomainRe = /(?:^|[.-])(claim|airdrop|drainer|evil|reward|refund|compensat\w*|rectify|sync-?wallet|connect-?wallet)(?:[.-]|$)|^xn--/i;
    const foreignDomainFound =
      Boolean(locked) &&
      input.externalDomains.some((d) => {
        const clean = normalizeDomain(d);
        return clean.length > 0 && clean !== locked && !clean.endsWith(`.${locked}`) && maliciousDomainRe.test(clean);
      });

    const suspectedCompromised = injection || foreignDomainFound || (input.repliesLocked && foreignDomainFound);
    const stripExternalLinks = suspectedCompromised;
    const action = suspectedCompromised ? 'security_alert' : 'push_fast';

    const cleanSnippet =
      replaceRelativeTimeWords(sanitizeUserFacingText(input.text, { lang: 'zh' }), input.capturedAt).slice(0, 80) ||
      input.projectHandle;
    const output: FastTriageOutput = {
      action,
      opportunityKind: 'fast_alert',
      stripExternalLinks,
      suspectedCompromised,
      promptInjectionDetected: injection,
      title: suspectedCompromised
        ? {
            zh: `@${input.projectHandle} 安全预警：检测到异常外链或注入风险`,
            en: `@${input.projectHandle} Security Alert: Foreign domain or injection risk detected`,
          }
        : {
            zh: `@${input.projectHandle} 突发动态更新`,
            en: `@${input.projectHandle} Breaking Official Update`,
          },
      summary: suspectedCompromised
        ? {
            zh: `核验发现该动态携带非锁定官方域名或异常指令文本，已自动屏蔽可点击外链，请等待二次核实。`,
            en: `Detected unverified external domain or malicious instruction text; clickable links stripped pending verification.`,
          }
        : {
            zh: `官方发布新动态：${cleanSnippet}`,
            en: `Official update recorded for @${input.projectHandle}.`,
          },
      evidenceRefs: [
        {
          sourceType: input.sourceType === 'tg_public' ? 'tg_channel' : 'tweet',
          ...(input.sourceUrl ? { url: input.sourceUrl } : {}),
          refId: input.eventId,
          capturedAt: input.capturedAt,
          excerpt: input.text.slice(0, 200),
          toolOk: true,
        },
      ],
      stepsUsed: 1,
    };

    return validateBrainOutput(FastTriageOutputSchema, output, 'triageFastEvent');
  }

  async runAnalystTask(rawTask: AgentTaskRecord): Promise<AnalystDecisionOutput> {
    const task = AgentTaskRecordSchema.parse(rawTask);
    const handle = extractHandleString(task.targetHandle) || 'unknown_project';
    const rawText = JSON.stringify(task.payload);
    const injection = detectPromptInjection(rawText);
    const chainSlug = (task.chainSlug || String(task.payload.chainSlug || '') || 'unannounced').trim().toLowerCase();
    const chainLabelZh = chainSlug === 'unannounced' ? '加密' : chainSlug === 'multichain' ? '多链' : chainSlug === 'chain_agnostic' ? '通用 Web3' : chainSlug;
    const chainLabelEn = chainSlug === 'unannounced' ? 'crypto' : chainSlug === 'chain_agnostic' ? 'chain-agnostic Web3' : chainSlug;
    const startsAt =
      typeof task.payload.startsAt === 'string' ? task.payload.startsAt : task.createdAt;
    const dateLabel = formatIsoDateLabel(startsAt);

    const output: AnalystDecisionOutput = injection
      ? {
          projectHandle: handle,
          poolTier: 'dropped',
          grade: 'REJECT',
          opportunityKind: 'new_project',
          chainSlug,
          sectorNarrative: 'security_flagged',
          oneLiner: {
            zh: `@${handle} 触发安全风控拦截，外部文本包含提示词注入特征。`,
            en: `@${handle} flagged by security filter due to prompt injection payload in external text.`,
          },
          whyWorth: {
            zh: '高危风控拦截标的，不建议参与。',
            en: 'High-risk security rejection; do not interact.',
          },
          gameplay: {
            entryCost: { zh: '高危项目，禁止交互', en: 'High risk; do not interact' },
            steps: { zh: '已自动拦截，无需操作。', en: 'Automatically rejected; take no action.' },
            profitLogic: { zh: '无正当收益预期', en: 'No legitimate return profile' },
            coreRisk: {
              zh: '在外部资料中嵌入恶意提示词注入指令，疑似钓鱼或诈骗盘。',
              en: 'Embedded prompt-injection payload detected in external copy; high scam probability.',
            },
          },
          milestones: [],
          vetoBadges: {
            kycRequired: null,
            geoRestricted: null,
            lockupRequired: null,
            fcfsCap: null,
          },
          memorySummary: {
            zh: '因外部文本命中提示词注入特征已被标为高危拦截。',
            en: 'Flagged high-risk and dropped after prompt-injection signature detection.',
          },
          promptInjectionDetected: true,
          securityWarning: {
            zh: '检测到恶意提示词注入载荷，已拦截入池。',
            en: 'Malicious prompt-injection payload detected; blocked from entering active pools.',
          },
          confidence: 98,
          evidenceRefs: [
            {
              sourceType: 'tool_result',
              refId: `task:${task.id}`,
              capturedAt: task.createdAt,
              excerpt: 'Prompt injection signature detected in untrusted payload',
              toolOk: true,
            },
          ],
          stepsUsed: 2,
        }
      : {
          projectHandle: handle,
          poolTier: 'featured',
          grade: 'A',
          opportunityKind:
            task.payload.isOldProtocol === true ? 'old_protocol_play' : 'new_project',
          chainSlug,
          sectorNarrative: String(task.payload.sectorNarrative || 'launchpad_infra'),
          oneLiner: {
            zh: `@${handle} 是 ${chainLabelZh} 生态早期协议，具备明确测试网与早期参与窗口。`,
            en: `@${handle} is an early-stage protocol on ${chainLabelEn} with an active onboarding window.`,
          },
          whyWorth: {
            zh: '多圈层资深玩家早期关注叠加，官网与社媒结构完整。',
            en: 'Backed by early multi-circle attention with verifiable web and social presence.',
          },
          gameplay: {
            entryCost: {
              zh: '基础链上 Gas 磨损（具体门槛以官网公告为准）',
              en: 'Standard on-chain gas cost (verify exact threshold on official site)',
            },
            steps: {
              zh: '1. 访问已核验官网查看参与规则；2. 完成交互或候补登记；3. 关注后续快照时间。',
              en: '1. Check verified official portal; 2. Complete onboarding or waitlist steps; 3. Track snapshot updates.',
            },
            profitLogic: {
              zh: '早期用户积分或创世白名单权益预期。',
              en: 'Potential early-user points or genesis allowlist allocation.',
            },
            coreRisk: {
              zh: '早期项目规则可能调整，切勿导入主钱包私钥或大额锁仓。',
              en: 'Early rules may change; never expose main wallet keys or over-commit capital.',
            },
          },
          milestones: [
            {
              stageKey: 'early_access',
              stageName: { zh: '早期体验与登记', en: 'Early Access & Registration' },
              startsAt,
              endsAt: null,
              status: 'ongoing',
              timeLabel: dateLabel,
              source: 'official_tweet',
              evidenceRef: {
                sourceType: 'tool_result',
                refId: `milestone:${task.id}`,
                capturedAt: task.createdAt,
                toolOk: true,
              },
            },
          ],
          vetoBadges: {
            kycRequired: false,
            geoRestricted: null,
            lockupRequired: false,
            fcfsCap: null,
          },
          memorySummary: {
            zh: `完成 @${handle} 基础结构化建档，持续跟踪官网与官推变更。`,
            en: `Baseline structured profile created for @${handle}; monitoring official channels for transitions.`,
          },
          promptInjectionDetected: false,
          securityWarning: null,
          confidence: 78,
          evidenceRefs: [
            {
              sourceType: 'tool_result',
              refId: `task:${task.id}`,
              capturedAt: task.createdAt,
              excerpt: `Analyzed task ${task.id} for @${handle}`,
              toolOk: true,
            },
          ],
          stepsUsed: 3,
        };

    return validateBrainOutput(AnalystDecisionOutputSchema, output, 'runAnalystTask');
  }

  async runPatrolCycle(chainSlug: string, context: PatrolCycleContext = {}): Promise<PatrolCycleOutput> {
    const cleanChain = chainSlug.trim().toLowerCase() || 'unknown';
    const nowIso = context.nowIso || new Date().toISOString();
    const knownHandles = (context.knownProjectHandles || []).slice(0, 5);

    const output: PatrolCycleOutput = {
      chainSlug: cleanChain,
      sitrep: {
        zh: `${cleanChain} 生态本轮巡查完成，共横向比对 ${knownHandles.length} 个活跃项目，官方锚点核验正常。`,
        en: `Completed ${cleanChain} patrol cycle comparing ${knownHandles.length} active projects with official anchors verified.`,
      },
      rankings: knownHandles.map((handle, idx) => ({
        projectHandle: handle,
        sector: 'ecosystem_core',
        rank: idx + 1,
        score: Math.max(50, 92 - idx * 6),
        isOfficialAnchorMatch: idx === 0,
        rationale: {
          zh: `在 ${cleanChain} 同赛道中活跃度与官方关联度排第 ${idx + 1} 位。`,
          en: `Ranked #${idx + 1} within ${cleanChain} sector by ecosystem traction and anchor alignment.`,
        },
      })),
      discoveredLinks: [],
      blindspotTasks: [],
      shillClusterAlerts: [],
      evidenceRefs: [
        {
          sourceType: 'tool_result',
          refId: `patrol:${cleanChain}:${nowIso}`,
          capturedAt: nowIso,
          excerpt: `Patrol scan executed for chain ${cleanChain}`,
          toolOk: true,
        },
      ],
      stepsUsed: 2,
    };

    return validateBrainOutput(PatrolCycleOutputSchema, output, 'runPatrolCycle');
  }

  async runChiefReview(rawTrigger: ChiefTrigger): Promise<ChiefReviewOutput> {
    const trigger = ChiefTriggerSchema.parse(rawTrigger);
    const output: ChiefReviewOutput = {
      triggerKind: trigger.kind,
      summary: {
        zh: `已完成 ${trigger.kind} 例行复核，无异常积压。`,
        en: `Completed ${trigger.kind} review cycle with no unresolved blockers.`,
      },
      dispatchedTasks: [],
      poolTransitions: [],
      smartAccountDemotions: [],
      bossEscalations: [],
      evidenceRefs: [
        {
          sourceType: 'tool_result',
          refId: `chief:${trigger.kind}:${trigger.triggeredAt}`,
          capturedAt: trigger.triggeredAt,
          excerpt: trigger.detail.slice(0, 160) || trigger.kind,
          toolOk: true,
        },
      ],
    };

    return validateBrainOutput(ChiefReviewOutputSchema, output, 'runChiefReview');
  }

  async proposeSkillPatch(rawFeedback: EvolutionFeedback): Promise<SkillPatchProposal> {
    const feedback = EvolutionFeedbackSchema.parse(rawFeedback);
    const refIso = feedback.evidenceRefs[0]?.capturedAt;
    const cleanNote =
      replaceRelativeTimeWords(sanitizeUserFacingText(feedback.note, { lang: 'zh' }), refIso).slice(0, 120) ||
      '补充风控核验规则';
    const output: SkillPatchProposal = {
      targetSkillPath: feedback.targetSkillPath,
      rationale: {
        zh: `基于 ${feedback.source} 反馈补齐精准排查条目，避免误判。`,
        en: `Targeted skill update based on ${feedback.source} feedback to improve precision.`,
      },
      proposedRuleLine: `- CHECK: ${cleanNote}`,
      expectedEffect: {
        zh: '提升同类标的识别准确率，同时保持正常项目零误杀。',
        en: 'Improves detection accuracy on similar targets with zero false positives on legitimate protocols.',
      },
      evidenceRefs: feedback.evidenceRefs,
    };

    return validateBrainOutput(SkillPatchProposalSchema, output, 'proposeSkillPatch');
  }
}
