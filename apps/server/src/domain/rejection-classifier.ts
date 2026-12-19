/**
 * Reson V2.1 — Admin Pre-Gate Rejection Category Classifier (`<= 115` lines).
 * Produces accurate `rejection_category` and `rejection_category_label_zh` for every
 * intercepted / archived / dropped project in Admin Review Pool without overwriting
 * `one_liner_zh` with generic post-TGE boilerplate.
 */

export type RejectionCategory =
  | 'non_crypto_noise'
  | 'no_retail_reward'
  | 'inactive_stale'
  | 'post_tge_old'
  | 'risk_sybil_shell';

export const REJECTION_CATEGORY_LABELS_ZH: Readonly<Record<RejectionCategory, string>> = Object.freeze({
  non_crypto_noise: '非加密 / 个人闲聊',
  no_retail_reward: '无散户早期回报',
  inactive_stale: '连续停更超 14 天',
  post_tge_old: '主代币已完成 TGE',
  risk_sybil_shell: '买壳 / 刷粉高风险',
});

const SYBIL_SHELL_RE =
  /买壳|换皮|刷粉|虚假粉丝|水军|仿盘|钓鱼|诈骗|貔貅|资金盘|高风险|\b(bought\s+account|sybil|suspected_farm|scam|phishing|honeypot|fake\s+followers|shell\s+account)\b/i;

const INACTIVE_STALE_RE =
  /停更|静默|超\s*14\s*天|连续\s*(?:14|21|30|60)\s*天|无新动态|无新推|失效|停运|\b(inactive|silent|stale|zombie|confirmed_gone|no\s+tweets)\b/i;

const NON_CRYPTO_NOISE_RE =
  /非加密|泛科技|个人账号|个人闲聊|媒体|播客|记者|政客|政治|体育|生活|宠物|吃瓜|非独立项目|无\s*Web3\s*参与机制|\b(non[-\s]?crypto|non[-\s]?web3|personal\s+account|journalist|politics|sports|mass\s+media|lifestyle)\b/i;

const NO_RETAIL_REWARD_RE =
  /无散户|无早期回报|无发币预期|纯工具|纯\s*B2B|企业服务|成熟品牌常规营销|常规营销|仅限机构|无空投|不可参与|\b(no\s+retail|no\s+airdrop|pure\s+tool|b2b\s+only|routine\s+promo|no\s+incentive)\b/i;

const POST_TGE_OLD_RE =
  /主代币已完成\s*TGE|上线现货流通|代币已上线|代币已流通|已发币老协议|已成熟\/发币|成熟公链|\b(post[-\s]?tge|token\s+live|already\s+launched\s+token|mature\s+chain)\b/i;

export interface RejectionClassifyInput {
  poolReasonZh?: string | null;
  rejectReason?: string | null;
  riskNoteZh?: string | null;
  memorySummaryZh?: string | null;
  oneLinerZh?: string | null;
  tokenStatus?: string | null;
  sybilStatus?: string | null;
  boughtAccountScore?: number | null;
  lastTweetAt?: string | null;
  nowMs?: number;
}

export function classifyRejectionCategory(input: RejectionClassifyInput): {
  rejection_category: RejectionCategory;
  rejection_category_label_zh: string;
} {
  const primary = [input.poolReasonZh || '', input.rejectReason || '', input.riskNoteZh || '', input.memorySummaryZh || '']
    .join(' ')
    .trim();
  const full = `${primary} ${input.oneLinerZh || ''}`.trim();

  // 1. Sybil / Bought shell / High risk
  if (
    Number(input.boughtAccountScore || 0) >= 60 ||
    String(input.sybilStatus || '').toLowerCase() === 'suspected_farm' ||
    SYBIL_SHELL_RE.test(primary)
  ) {
    return {
      rejection_category: 'risk_sybil_shell',
      rejection_category_label_zh: REJECTION_CATEGORY_LABELS_ZH.risk_sybil_shell,
    };
  }

  // 2. Inactive / Stale > 14d
  const lastTweetMs = input.lastTweetAt ? Date.parse(input.lastTweetAt) : NaN;
  const nowMs = input.nowMs ?? Date.now();
  if (INACTIVE_STALE_RE.test(primary) || (Number.isFinite(lastTweetMs) && nowMs - lastTweetMs > 14 * 86_400_000 && !POST_TGE_OLD_RE.test(primary))) {
    return {
      rejection_category: 'inactive_stale',
      rejection_category_label_zh: REJECTION_CATEGORY_LABELS_ZH.inactive_stale,
    };
  }

  // 3. Non-crypto / Personal chatter
  if (NON_CRYPTO_NOISE_RE.test(primary) || NON_CRYPTO_NOISE_RE.test(full)) {
    return {
      rejection_category: 'non_crypto_noise',
      rejection_category_label_zh: REJECTION_CATEGORY_LABELS_ZH.non_crypto_noise,
    };
  }

  // 4. No retail early reward
  if (NO_RETAIL_REWARD_RE.test(primary) || NO_RETAIL_REWARD_RE.test(full)) {
    return {
      rejection_category: 'no_retail_reward',
      rejection_category_label_zh: REJECTION_CATEGORY_LABELS_ZH.no_retail_reward,
    };
  }

  // 5. Post-TGE / Mature old token
  if (
    String(input.tokenStatus || '').toLowerCase() === 'live' ||
    POST_TGE_OLD_RE.test(primary) ||
    POST_TGE_OLD_RE.test(full)
  ) {
    return {
      rejection_category: 'post_tge_old',
      rejection_category_label_zh: REJECTION_CATEGORY_LABELS_ZH.post_tge_old,
    };
  }

  // Fallback: no_retail_reward (never mislabel unknown intercepts as post-TGE!)
  return {
    rejection_category: 'no_retail_reward',
    rejection_category_label_zh: REJECTION_CATEGORY_LABELS_ZH.no_retail_reward,
  };
}
