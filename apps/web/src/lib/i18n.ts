import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type { LangCode } from '../types/api';

const LANG_STORAGE_KEY = 'ar_lang';

export function getStoredLang(): LangCode {
  // English edition paused until core Chinese system is 100% settled
  try {
    localStorage.setItem(LANG_STORAGE_KEY, 'zh');
  } catch {
    // ignore storage errors
  }
  return 'zh';
}

export function setStoredLang(_lang: LangCode): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, 'zh');
  } catch {
    // ignore storage errors
  }
}

type DictEntry = { zh: string; en: string };

const DICT = {
  // Top-level flat navigation
  'nav.discover': { zh: '项目发现', en: 'Discover' },
  'nav.launchpads': { zh: '发射台', en: 'Launchpads' },
  'nav.heavyweights': { zh: '融资项目', en: 'Funded' },
  'nav.tracking': { zh: '我的跟进', en: 'Watchlist' },
  'nav.calendar': { zh: '行动日历', en: 'Calendar' },
  'nav.delivery': { zh: '通知提醒', en: 'Alerts' },
  'nav.warroom': { zh: '公链雷达', en: 'Chain Radar' },
  'nav.radar': { zh: '共振信号', en: 'Signals' },
  'nav.meme': { zh: '共振信号', en: 'Signals' },
  'nav.oracle': { zh: '历史捕获', en: 'Early Captures' },
  'nav.roadmap': { zh: '实验室', en: 'Lab' },
  'nav.feedback': { zh: '反馈建议', en: 'Feedback' },

  // TopBar
  'topbar.searchPlaceholder': { zh: '搜索项目名称或 @推特账号…', en: 'Search project or @account…' },
  'topbar.delivery': { zh: '消息提醒', en: 'Alerts' },
  'topbar.themeLight': { zh: '浅色', en: 'Light' },
  'topbar.themeDark': { zh: '深色', en: 'Dark' },
  'topbar.login': { zh: '登录', en: 'Sign in' },
  'topbar.upgrade': { zh: '升级 Pro', en: 'Go Pro' },
  'topbar.prefsTitle': { zh: '显示偏好', en: 'Preferences' },
  'topbar.fontScale': { zh: '字号缩放', en: 'Text Size' },
  'topbar.deliveryCenter': { zh: '消息与提醒设置', en: 'Alert Settings' },
  'topbar.adminConsole': { zh: '站长控制台', en: 'Admin Console' },
  'topbar.logout': { zh: '退出登录', en: 'Sign out' },
  'topbar.expiresAt': { zh: '有效期至', en: 'Valid until' },
  'topbar.tierFree': { zh: 'Free', en: 'Free' },
  'topbar.tierPro': { zh: 'Pro', en: 'Pro' },
  'topbar.tierCurator': { zh: 'Pro', en: 'Pro' },
  'topbar.tierOwner': { zh: 'Owner', en: 'Owner' },

  // Discover 7-control orthogonal filter bar
  'ws.subFeatured': { zh: '推荐', en: 'Top' },
  'ws.subSurging': { zh: '升温', en: 'Warming' },
  'ws.subLatest': { zh: '最新', en: 'Latest' },
  'ws.subIcm': { zh: '官推异动币', en: 'Official ICM' },
  'ws.kindAll': { zh: '全部机会', en: 'All' },
  'ws.kindNew': { zh: '早期新项目', en: 'Early Project' },
  'ws.kindOldPlay': { zh: '老团队新盘', en: 'Protocol Event' },
  'ws.kindFastAlert': { zh: '突发机会', en: 'Fast Opportunity' },
  'ws.allChains': { zh: '全部公链', en: 'All Chains' },
  'ws.urgent48h': { zh: '48h 内截止', en: '48h Deadline' },
  'ws.early1k': { zh: '<1K 粉', en: '<1K Fol.' },
  'ws.filters': { zh: '筛选', en: 'Filters' },
  'ws.clearFilters': { zh: '清空筛选', en: 'Clear' },
  'ws.skipped': { zh: '已略过', en: 'Skipped' },
  'ws.sortScore': { zh: '综合推荐', en: 'Recommended' },
  'ws.sortResonance': { zh: '聪明钱关注', en: 'Smart Money' },
  'ws.sortGrowth': { zh: '7 日涨粉', en: '7D Growth' },
  'ws.sortWindow': { zh: '即将截止', en: 'Soonest' },
  'ws.sortLatest': { zh: '最新发现', en: 'Newest' },
  'ws.endorseAll': { zh: '全部背景', en: 'All Backing' },
  'ws.endorseVc': { zh: '机构参投', en: 'VC Backed' },
  'ws.endorseLaunchpad': { zh: '平台打新', en: 'Launchpad / CEX' },
  'ws.endorseEco': { zh: '公链官方支持', en: 'Chain Supported' },
  'ws.costAll': { zh: '全部成本', en: 'All Costs' },
  'ws.costFreeGas': { zh: '免费 / 仅 Gas', en: 'Free / Gas' },
  'ws.costCapital': { zh: '需投入资金', en: 'Capital Needed' },

  // Binary tracking & personal note
  'status.all': { zh: '全部', en: 'All' },
  'status.watching': { zh: '观察中', en: 'Watching' },
  'status.joined': { zh: '已参与', en: 'Joined' },
  'status.claimable': { zh: '待领取', en: 'Claimable' },
  'status.claimed': { zh: '已归档', en: 'Archived' },
  'status.stopped': { zh: '已止损', en: 'Stopped' },
  'status.claimedStopsDdl': { zh: '取消追踪后自动停止提醒', en: 'Untracking stops alerts' },
  'status.notePlaceholder': { zh: '记一句个人备注（如：已完成交互）…', en: '1-line personal note…' },
  'status.noteWarning': {
    zh: '仅记录个人备注，切勿填写私钥或助记词',
    en: 'Personal notes only — never enter private keys or seed phrases',
  },
  'status.secretBlocked': {
    zh: '检测到疑似私钥或助记词，已拦截保存，请勿存放任何敏感信息',
    en: 'Potential private key or seed phrase blocked. Never store credentials here.',
  },

  // Security & Domain Verification
  'sec.criticalTitle': { zh: '高危风险提醒', en: 'HIGH-RISK ALERT' },
  'sec.warningTitle': { zh: '风险提示', en: 'Risk Notice' },
  'sec.verifiedDomain': { zh: '已核实官网', en: 'Verified Site' },
  'sec.changedDomain': { zh: '域名变更提醒', en: 'Domain Changed' },
  'sec.unverifiedDomain': { zh: '待核实链接', en: 'Unverified' },
  'sec.guardTitle': { zh: '外部链接风险确认', en: 'External Link Warning' },
  'sec.guardCancel': { zh: '返回安全页面', en: 'Stay Safe' },
  'sec.guardProceed': { zh: '已知风险，继续访问', en: 'Continue Anyway' },

  // Inspector 5 sections
  'insp.track': { zh: '追踪', en: 'Track' },
  'insp.tracked': { zh: '已追踪', en: 'Tracked' },
  'insp.skip': { zh: '略过', en: 'Skip' },
  'insp.sharePoster': { zh: '生成分享图', en: 'Share Image' },
  'insp.curatorBrief': { zh: '复制文字简报', en: 'Copy Brief' },
  'insp.zoneGameplay': { zh: '参与方式与成本', en: 'How to Join & Cost' },
  'insp.zoneTimeline': { zh: '活动时间线', en: 'Event Timeline' },
  'insp.zoneRisk': { zh: '项目评估与要点', en: 'Review & Key Notes' },
  'insp.zoneMemory': { zh: '项目动态记录', en: 'Project Updates' },
  'insp.zoneSignals': { zh: '关注动态', en: 'Recent Signals' },

  // Chain Ecosystem Feed
  'warroom.title': { zh: '全链动态', en: 'Chain Ecosystem Feed' },
  'warroom.sitrep': { zh: '生态概览', en: 'Ecosystem Overview' },
  'warroom.leaderboard': { zh: '同赛道对比', en: 'Sector Comparison' },
  'warroom.radar': { zh: '生态动态', en: 'Ecosystem Updates' },
  'warroom.anchors': { zh: '官方入口', en: 'Official Links' },

  // Calendar
  'cal.title': { zh: '项目日程', en: 'Project Schedule' },
  'cal.urgent48h': { zh: '48 小时内', en: 'Next 48 Hours' },
  'cal.thisWeek': { zh: '本周日程', en: 'This Week' },
  'cal.ongoing': { zh: '长期进行中', en: 'Ongoing' },
  'cal.tba': { zh: '时间待定', en: 'TBA' },

  // Track Record / Early Captures
  'oracle.title': { zh: '历史捕获', en: 'Early Captures' },
  'oracle.denomTotal': { zh: '累计精选项目', en: 'Featured Projects' },
  'oracle.denomWins': { zh: '已兑现收益', en: 'Verified Wins' },
  'oracle.denomIncubating': { zh: '持续跟进中', en: 'Following' },
  'oracle.denomRiskAvoided': { zh: '已排雷拦截', en: 'Risks Avoided' },
  'oracle.winsTitle': { zh: '实盘收益记录', en: 'Verified Returns' },
  'oracle.stealthTitle': { zh: '早期发现记录', en: 'Early Discoveries' },
  'oracle.boardTitle': { zh: '早期发现统计', en: 'Discovery Stats' },

  // Auth / Billing / Delivery
  'auth.title': { zh: '免钱包安全登录', en: 'Wallet-Free Sign In' },
  'auth.subtitle': {
    zh: '无需连接钱包，使用邮箱验证码或 Telegram 即可快速登录',
    en: 'No wallet connection needed. Sign in with email code or Telegram.',
  },
  'auth.emailTab': { zh: '邮箱验证码', en: 'Email Code' },
  'auth.tgTab': { zh: 'Telegram 登录', en: 'Telegram' },
  'upgrade.title': { zh: '升级 Reson Pro', en: 'Upgrade to Reson Pro' },
  'delivery.title': { zh: '消息与提醒设置', en: 'Alert Settings' },
} as const satisfies Record<string, DictEntry>;

export type DictKey = keyof typeof DICT;

interface I18nContextValue {
  lang: LangCode;
  setLang: (next: LangCode) => void;
  toggleLang: () => void;
  t: (key: DictKey) => string;
  pick: (zh: string, en: string) => string;
  bilingual: (zh?: string | null, en?: string | null, fallback?: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang] = useState<LangCode>(() => getStoredLang());

  const setLang = useCallback((_next: LangCode) => {
    setStoredLang('zh');
  }, []);

  const toggleLang = useCallback(() => {
    setStoredLang('zh');
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [lang]);

  const t = useCallback((key: DictKey): string => DICT[key][lang], [lang]);

  const pick = useCallback((zh: string, en: string): string => (lang === 'en' ? en : zh), [lang]);

  const bilingual = useCallback(
    (zh?: string | null, en?: string | null, fallback = ''): string => {
      if (lang === 'en') return (en && en.trim()) || (zh && zh.trim()) || fallback;
      return (zh && zh.trim()) || (en && en.trim()) || fallback;
    },
    [lang]
  );

  return createElement(
    I18nContext.Provider,
    { value: { lang, setLang, toggleLang, t, pick, bilingual } },
    children
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
