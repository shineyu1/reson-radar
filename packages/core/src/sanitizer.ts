/**
 * Zero-jargon external user-facing copy sanitizer, relative-time detector,
 * and strict X handle parser (prevents "[object object]" dirty data).
 */

export const FORBIDDEN_USER_FACING_TERMS: readonly string[] = Object.freeze([
  '首捕',
  '小铃铛',
  '极速直推',
  '临战升敏直推',
  'AI极速确认',
  'Fast-Lane',
  '路径A',
  '路径B',
  '算法与名单保密',
  '算法保密',
  '防抄底',
  '玩法生死指标',
  '官推实证抓取',
  '排雷真证据',
  '私密猎手',
  '种子猎手',
  '匿名信号触发时间线',
  '防误杀护栏',
  '入库门禁',
  '内部策略',
  '内部审核',
  '内部评估',
  '内部快推',
  '内部流转',
  '内部研判',
]);

const INTERNAL_AI_REVIEW_TAIL_RE =
  /(?:[，,；;\s]*(?:需立即快推|立即快推|需立即提醒抢铸|需立刻提醒|需立即提醒|需立即行动|属可执行硬信息|属于可执行硬信息|属于正式开放认购\/发售入口|属于明确\s*Launch\s*硬事件|属于发射\s*LIVE\s*的突发硬事件|属于创世\s*Mint\/发射硬事件|属于发射\+合约\+闪电窗口硬事件|属于极短闪电窗口|属极短闪电窗口|属于限时白名单\/铸造入口|属限时申请窗口|属限时抢发窗口|属可行动发射窗口|属限时创世参与窗口|属于限时白名单机会|建议立刻关注|需立即关注|建议马上跟进|值得立即推送|触发快推条件|属于高价值硬信息|可直接快推|建议立即快推)[。！!；;，,.\s]*)/gi;

const INTERNAL_OPS_JARGON_RE =
  /首捕策略|内部策略|内部审核|内部评估|内部快推|内部流转|内部研判|内部提示|内部备注|入库门禁|防误杀护栏|免误杀保护|[（(【\[]\s*内部(?:专用|仅见|备注|参考|策略|评估)?\s*[）)】\]]/gi;

const INTERNAL_CHANNEL_LEADING_PREFIX_RE =
  /^(?:[🚨🔔⚡]\s*)*(?:(?:小铃铛|临战升敏直推|AI\s*极速确认|极速直推|路径\s*[AB][-\s]*Fast[-\s]?Lane|Fast[-\s]?Lane|秒推快讯)\s*[·•・\-—:：|/]*\s*)+/i;

const INTERNAL_CHANNEL_INLINE_JARGON_RE =
  /(?:🔔\s*)?(?:小铃铛|临战升敏直推|AI\s*极速确认|极速直推|路径\s*[AB][-\s]*Fast[-\s]?Lane|Fast[-\s]?Lane|路径\s*[AB])\s*[·•・\-—:：]?\s*/gi;

const MEDIA_PLACEHOLDER_TAG_RE =
  /\[(?:含海报\/图片|含图片\/海报|含海报|含图片|含视频|含动图|含媒体|图片|海报)\]/gi;

export const RELATIVE_TIME_WORD_PATTERNS: readonly RegExp[] = Object.freeze([
  /今日/g,
  /今天/g,
  /明日/g,
  /明天/g,
  /后天/g,
  /今晚/g,
  /明晚/g,
  /昨日/g,
  /昨天/g,
  /\btoday\b/gi,
  /\btomorrow\b/gi,
  /\byesterday\b/gi,
  /\btonight\b/gi,
]);

export const NO_RELATIVE_TIME_RULE_ZH =
  '严禁在对外展示文本与时间字段中输出相对时间词（今日、今天、明日、明天、后天、今晚、明晚、today、tomorrow），所有日期必须写明具体月日或 ISO 时间。';

export function containsRelativeTimeWords(text: string): string[] {
  const s = String(text ?? '');
  if (!s) return [];
  const hits: string[] = [];
  for (const re of RELATIVE_TIME_WORD_PATTERNS) {
    re.lastIndex = 0;
    const match = s.match(re);
    if (match) {
      for (const m of match) {
        if (!hits.includes(m)) hits.push(m);
      }
    }
  }
  return hits;
}

export function containsInternalJargon(text: string): string[] {
  const s = String(text ?? '');
  if (!s) return [];
  const lower = s.toLowerCase();
  const hits: string[] = [];
  for (const term of FORBIDDEN_USER_FACING_TERMS) {
    if (lower.includes(term.toLowerCase())) {
      hits.push(term);
    }
  }
  return hits;
}

export function cleanInternalChannelJargon(
  text = '',
  opts: { lang?: 'zh' | 'en'; keepLeadTag?: boolean } = {},
): string {
  let s = String(text || '').trim();
  if (!s) return '';
  const isEn = String(opts.lang || 'zh').toLowerCase().startsWith('en');
  const keepLeadTag = opts.keepLeadTag ?? true;

  const hadLeadingInternal = INTERNAL_CHANNEL_LEADING_PREFIX_RE.test(s);
  if (hadLeadingInternal) {
    s = s.replace(INTERNAL_CHANNEL_LEADING_PREFIX_RE, '').trim();
  }
  s = s.replace(INTERNAL_CHANNEL_INLINE_JARGON_RE, '').trim();
  s = s.replace(/^[·•・\-—:：|/]+\s*/, '').trim();

  if (hadLeadingInternal && keepLeadTag && s) {
    const alreadyHasCleanPrefix = /^(?:突发动态|Live\s*Update|Breaking)\s*[·•・\-—:：]/i.test(s);
    if (!alreadyHasCleanPrefix) {
      s = `${isEn ? 'Live Update · ' : '突发动态 · '}${s}`;
    }
  }
  return s;
}

export function sanitizeUserFacingText(
  text = '',
  opts: { lang?: 'zh' | 'en'; keepLeadTag?: boolean } = {},
): string {
  const deJargoned = cleanInternalChannelJargon(text, opts);
  return String(deJargoned || '')
    .replace(MEDIA_PLACEHOLDER_TAG_RE, '')
    .replace(INTERNAL_AI_REVIEW_TAIL_RE, '')
    .replace(INTERNAL_OPS_JARGON_RE, '')
    .replace(/警惕假\s*RPC/gi, '警惕假节点/假钱包配置')
    .replace(/假\s*RPC/gi, '假节点/假钱包配置')
    .replace(/\bRPC\s*(?:报错|异常|失效)/gi, '节点连接异常')
    .replace(/算法与名单保密|算法保密|防抄底/g, '')
    .replace(/匿名信号触发时间线/g, '信号脉络')
    .replace(/玩法生死指标|专属\s*3\s*维核验|同类套路参考/g, '核心玩法')
    .replace(/排雷真证据|排雷体检/g, '项目体检')
    .replace(/官推实证抓取/g, '官方动态')
    .replace(/生成实证海报/g, '分享海报')
    .replace(
      /私密猎手|种子猎手|S级跨圈猎手|A级跨圈猎手|S级实战猎手|A级实战猎手|跨圈打新猎手|一线打新猎手|实战猎手/g,
      '资深玩家',
    )
    .replace(/首捕/g, '发现于')
    .replace(/匿名/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。！？；：、])/g, '$1')
    .replace(/[，,；;、]+\s*$/, '')
    .trim();
}

export function sanitizeLivePulseText(
  raw = '',
  maxLen = 64,
  opts: { lang?: 'zh' | 'en' } = {},
): string {
  let cleaned = sanitizeUserFacingText(raw, opts);
  if (!cleaned) return '';

  cleaned = cleaned
    .replace(INTERNAL_AI_REVIEW_TAIL_RE, '。')
    .replace(/[。！!；;，,]+\s*$/, (m) =>
      m.includes('。') || m.includes('！') || m.includes('!') ? '。' : '',
    )
    .replace(/。{2,}/g, '。')
    .trim();

  if (cleaned.length <= maxLen) return cleaned;

  const windowStr = cleaned.slice(0, maxLen);
  let cutIdx = -1;
  for (const sep of ['。', '！', '？', '；', ';', '!']) {
    const idx = windowStr.lastIndexOf(sep);
    if (idx >= Math.min(12, Math.floor(maxLen * 0.35))) {
      cutIdx = Math.max(cutIdx, idx + 1);
    }
  }
  if (cutIdx > 0) return windowStr.slice(0, cutIdx).trim();

  for (const sep of ['，', ',', '、', '｜', '|', ' ']) {
    const idx = windowStr.lastIndexOf(sep);
    if (idx >= Math.min(10, Math.floor(maxLen * 0.4))) {
      const candidate = windowStr.slice(0, idx).replace(/[，,；;、\s]+$/, '').trim();
      if (candidate.length >= 8) return `${candidate}。`;
    }
  }

  const trimmed = windowStr
    .replace(
      /(?:且有|并有|包含|可能|预计|约有|高达|已有|还有|其中|并且|以及|或者|同时|正在)\s*[\dA-Za-z\u4e00-\u9fff]{0,4}$/,
      '',
    )
    .replace(/[，,；;、\s\d]+$/, '')
    .trim();
  return trimmed ? `${trimmed}…` : `${windowStr.slice(0, Math.max(1, maxLen - 1)).trim()}…`;
}

export function normalizeUserFacingSpeakerLabel(
  raw = '',
  entityType = '',
  lang: 'zh' | 'en' = 'zh',
): string {
  const et = String(entityType || '').trim().toLowerCase();
  const isEn = lang === 'en';
  if (et === 'vc_fund') return isEn ? 'Top VC' : '一线机构';
  if (et === 'chain_official' || et === 'launchpad_exchange' || et === 'founder_builder') {
    return isEn ? 'Ecosystem Core' : '生态核心';
  }
  if (et === 'community_hunter' || et === 'sensor') {
    return isEn ? 'Veteran Trader' : '资深玩家';
  }

  const s = String(raw || '').trim();
  if (!s || /@/.test(s)) return isEn ? 'Veteran Trader' : '资深玩家';
  if (/一线机构|顶级\s*vc|\bvc\b|基金|投资机构/i.test(s)) return isEn ? 'Top VC' : '一线机构';
  if (/生态核心|公链|官方|发射台|创始人|核心建设者/i.test(s)) {
    return isEn ? 'Ecosystem Core' : '生态核心';
  }
  return isEn ? 'Veteran Trader' : '资深玩家';
}

const VALID_X_HANDLE_RE = /^[a-z0-9_]{1,30}$/;

/**
 * Strictly extracts a clean lowercase X handle from a string or author object.
 * Eliminates Pitfall #9 ("[object object]" written into SQLite).
 */
export function extractHandleString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  let candidate = '';
  if (typeof raw === 'string') {
    candidate = raw;
  } else if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const field = obj.screen_name ?? obj.handle ?? obj.username ?? obj.user_name;
    if (typeof field === 'string') {
      candidate = field;
    } else {
      return null;
    }
  } else {
    return null;
  }

  const cleaned = candidate.trim().replace(/^@+/, '').toLowerCase();
  if (!cleaned || cleaned === '[object object]') return null;
  if (!VALID_X_HANDLE_RE.test(cleaned)) return null;
  return cleaned;
}

const INVISIBLE_DISPLAY_NAME_CHARS_RE =
  /[\p{Cf}\p{Cc}\p{Mn}\p{Me}\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u05C4\u034F\u115F\u1160\u17B4\u17B5\u3164]/gu;

/**
 * Display name sanitizer SSOT:
 * - Strips Unicode invisible/format/control/combining characters (e.g. Hebrew upper dot `\u05C4` `ׄ`, zero-width marks).
 * - Falls back to `@handle` when fewer than 2 visible non-whitespace characters remain.
 */
export function sanitizeDisplayName(
  rawDisplayName?: string | null,
  handle?: string | null,
): string {
  const cleanHandle = String(handle || '').trim().replace(/^@+/, '');
  const fallback = cleanHandle ? `@${cleanHandle}` : '';
  const stripped = String(rawDisplayName || '')
    .replace(INVISIBLE_DISPLAY_NAME_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  const visibleChars = Array.from(stripped.replace(/\s+/g, '')).length;
  if (visibleChars < 2) {
    return fallback || stripped;
  }
  return stripped;
}
