/**
 * Forgiving Zod Normalizers & Schema for Living Dossier Refresh LLM Output (`<160` lines).
 * Handles real-world Magpie reasoning-model JSON quirks (boolean veto flags, `active`/`completed`
 * statuses, `campaign`/`launch` milestone kinds, Chinese cost tiers, prose unit prices, `null`s)
 * without rejecting valid synthesis payloads.
 */

import { z } from 'zod';

const REAL_NUMERIC_PRICE_RE =
  /(?:\$\s*\d|\d+(?:\.\d+)?\s*(?:ETH|WETH|SOL|BNB|BTC|SUI|USDC|USDT|USD|美元|元|U\b))/i;
const NON_PRICE_PROSE_RE = /以官网为准|待公布|仅\s*Gas|视情况|不固定|待定|TBA/i;

export const CANONICAL_SECTORS = [
  'nft_collectibles', 'tcg_pack_collect', 'defi_dex', 'defi_perps', 'defi_yield',
  'onchain_stocks', 'launchpad', 'ai_agent_compute', 'gaming_entertainment',
  'prediction_market', 'new_chains_infra', 'meme_culture', 'rwa_payfi',
  'socialfi', 'wallet_infra', 'privacy_zk', 'tooling_abstraction',
] as const;

export type CanonicalSectorSlug = (typeof CANONICAL_SECTORS)[number];
const CANONICAL_SECTOR_SET = new Set<string>(CANONICAL_SECTORS);
const NFT_UDA_CUE_RE = /\b(?:nft|uda)\b|藏品|发射台/i;
const TCG_PACK_CUE_RE = /拆包|卡包|卡牌|抽卡|盲盒|宝可梦|\bpsa\b|\btcg\b|\bgacha\b|\bpack\b/i;

export function normalizeSectorNarrative(val: unknown): CanonicalSectorSlug | undefined {
  const s = String(val ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return CANONICAL_SECTOR_SET.has(s) ? (s as CanonicalSectorSlug) : undefined;
}

export function resolveSectorNarrativeWithGuard(
  currentSector: unknown,
  llmSector: CanonicalSectorSlug | undefined,
  combinedText: string,
): string {
  const base = llmSector || String(currentSector ?? '').trim().toLowerCase();
  if (base === 'tcg_pack_collect' && NFT_UDA_CUE_RE.test(combinedText) && !TCG_PACK_CUE_RE.test(combinedText)) {
    return 'nft_collectibles';
  }
  return llmSector || '';
}

export function scrubDossierBoilerplate(raw: string): string {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s
    .replace(/[（(]?\s*(?:以上)?(?:仅作参考|仅供参考)?[，,、；;\s]*(?:均)?(?:不构成|非)投资建议\s*[。!！]?[）)]?/gi, '')
    .replace(/[（(]?\s*\bDYOR\b\s*[。!！]?[）)]?/gi, '')
    .replace(/(?:^|[。\n；;])\s*(?:\d+[.、)）]\s*)?(?:每次)?参与前(?:请)?(?:务必)?(?:在官网|前往官网|先)?核对(?:最新)?(?:官网)?规则[^。\n；;]*[。；;]?/g, '')
    .replace(/([；;。])\s*(?:[；;。]\s*)+/g, '$1')
    .replace(/^[；;，,\s]+|[；;，,\s]+$/g, '')
    .trim();
  return s || String(raw || '').trim();
}

export function normalizeOptStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeVetoFlag(val: unknown): 'yes' | 'no' | 'unknown' {
  if (val === true) return 'yes';
  if (val === false) return 'no';
  const s = String(val ?? '').trim().toLowerCase();
  if (/^(?:yes|true|1|y|是|有|存在|受限|需要|必须)$/.test(s)) return 'yes';
  if (/^(?:no|false|0|n|否|无|不限|无需|不需要)$/.test(s)) return 'no';
  return 'unknown';
}

export function normalizeCostTier(val: unknown): 'free' | 'gas_only' | 'fixed_price' | 'capital' | 'paid_tba' {
  const s = String(val ?? '').trim().toLowerCase();
  if (!s) return 'capital';
  if (/^(?:free)$|零撸|免费|0\s*成本/.test(s) && !/gas|本金|usdc|拆包/.test(s)) return 'free';
  if (/gas_only|仅\s*gas|只付\s*gas|手续费/.test(s) && !/本金|usdc|拆包|质押/.test(s)) return 'gas_only';
  if (/fixed_price|fixed|定价|一口价/.test(s)) return 'fixed_price';
  if (/paid_tba|\btba\b|待公布|待定/.test(s)) return 'paid_tba';
  if (/capital|flexible_capital|usdc|usdt|eth|sol|本金|拆包|质押|买|paid_play|公开拆包|public\s*rip/.test(s)) return 'capital';
  return 'capital';
}

export function normalizeUnitPrice(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim().replace(/(?:\s*[（(][^）)]{1,40}[）)])+\s*$/g, '').trim();
  if (!trimmed || trimmed.length > 24) return '';
  if (NON_PRICE_PROSE_RE.test(trimmed)) return '';
  return REAL_NUMERIC_PRICE_RE.test(trimmed) ? trimmed : '';
}

export function normalizeMilestoneStatus(val: unknown): 'ongoing' | 'upcoming' | 'live' | 'ended' | 'tba' {
  const s = String(val ?? '').trim().toLowerCase();
  if (/^(?:ongoing|active|open|in_progress|running)$|进行中/.test(s)) return 'ongoing';
  if (/^(?:ended|completed|closed|done|expired|finished|past|retired)$|已结束|已截止|已售罄/.test(s)) return 'ended';
  if (/^(?:upcoming|scheduled|soon|pending|planned)$|待开启|即将/.test(s)) return 'upcoming';
  if (/^(?:live|launched|released)$|已上线|已达成/.test(s)) return 'live';
  return 'tba';
}

export function normalizeMilestoneKind(
  rawKind: unknown,
  startsAt?: string | null,
  endsAt?: string | null,
): 'dated' | 'condition' {
  const s = String(rawKind ?? '').trim().toLowerCase();
  if (s === 'condition' || s === 'progress') return 'condition';
  const hasValidDate =
    (typeof startsAt === 'string' && Number.isFinite(Date.parse(startsAt))) ||
    (typeof endsAt === 'string' && Number.isFinite(Date.parse(endsAt)));
  return hasValidDate ? 'dated' : 'condition';
}

export const zOptStr = z.preprocess((v) => normalizeOptStr(v), z.string().min(1).optional());
export const zVetoFlag = z.preprocess((v) => normalizeVetoFlag(v), z.enum(['yes', 'no', 'unknown']));
export const zCostTier = z.preprocess((v) => normalizeCostTier(v), z.enum(['free', 'gas_only', 'fixed_price', 'capital', 'paid_tba']));
export const zUnitPrice = z.preprocess((v) => normalizeUnitPrice(v), z.string());
export const zMilestoneStatus = z.preprocess((v) => normalizeMilestoneStatus(v), z.enum(['ongoing', 'upcoming', 'live', 'ended', 'tba']));
export const zSectorNarrative = z.preprocess((v) => normalizeSectorNarrative(v), z.enum(CANONICAL_SECTORS).optional());

const RawMilestoneSchema = z.preprocess(
  (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const r = v as Record<string, unknown>;
    return {
      ...r,
      stage_key: r.stage_key ?? r.key ?? r.id,
      stage_name_zh: r.stage_name_zh ?? r.stage_name ?? r.title ?? r.name ?? r.label_zh ?? r.label,
      time_label_zh: r.time_label_zh ?? r.time_label ?? r.schedule_zh ?? r.date_label,
    };
  },
  z.object({
    stage_key: z.preprocess((v) => normalizeOptStr(v) ?? 'stage', z.string().min(1).max(64)),
    milestone_kind: z.unknown().optional(),
    stage_name_zh: z.preprocess((v) => normalizeOptStr(v) ?? '关键节点', z.string().min(1)),
    stage_name_en: z.preprocess((v) => normalizeOptStr(v) ?? 'Milestone', z.string().min(1)),
    starts_at: z.preprocess((v) => normalizeOptStr(v) ?? null, z.string().nullable()),
    ends_at: z.preprocess((v) => normalizeOptStr(v) ?? null, z.string().nullable()),
    status: zMilestoneStatus,
    time_label_zh: z.preprocess((v) => normalizeOptStr(v) ?? '时间待公布', z.string().min(1)),
    time_label_en: z.preprocess((v) => normalizeOptStr(v) ?? '', z.string()),
    progress_text_zh: z.preprocess((v) => normalizeOptStr(v) ?? '', z.string()),
    change_note_zh: z.preprocess((v) => normalizeOptStr(v) ?? '', z.string()),
    source_url: z.preprocess((v) => normalizeOptStr(v) ?? '', z.string()),
  }).transform((m) => ({
    ...m,
    milestone_kind: normalizeMilestoneKind(m.milestone_kind, m.starts_at, m.ends_at),
  })),
);

const CostBreakdownSchema = z.preprocess(
  (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined),
  z.object({
    tier: zCostTier,
    detail_zh: z.preprocess((v) => normalizeOptStr(v) ?? '核心玩法需结合最新规则参与', z.string().min(2)),
    unit_price_text: zUnitPrice.optional(),
  }).optional(),
);

const VetoBadgesSchema = z.preprocess(
  (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined),
  z.object({
    geo_restricted: zVetoFlag.optional(),
    lockup_required: zVetoFlag.optional(),
    fcfs_limited: zVetoFlag.optional(),
    kyc_required: zVetoFlag.optional(),
  }).optional(),
);

export const LlmDossierSchema = z.object({
  sector_narrative: zSectorNarrative,
  one_liner_zh: zOptStr,
  one_liner_en: zOptStr,
  how_to_play_zh: z.preprocess((v) => normalizeOptStr(v) ?? '', z.string().min(8)),
  how_to_play_en: zOptStr,
  why_worth_zh: zOptStr,
  why_worth_en: zOptStr,
  risk_note_zh: zOptStr,
  risk_note_en: zOptStr,
  window_text_zh: zOptStr,
  window_text_en: zOptStr,
  campaign_phase_zh: zOptStr,
  campaign_phase_en: zOptStr,
  campaign_summary_zh: zOptStr,
  campaign_summary_en: zOptStr,
  cost_breakdown: CostBreakdownSchema,
  veto_badges: VetoBadgesSchema,
  retire_stage_keys: z.preprocess(
    (v) => (Array.isArray(v) ? v.map((x) => normalizeOptStr(x)).filter((x): x is string => Boolean(x)) : []),
    z.array(z.string()).max(10),
  ),
  milestones: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, 8) : []),
    z.array(RawMilestoneSchema).max(8),
  ),
});

export type NormalizedLlmDossier = z.infer<typeof LlmDossierSchema>;
