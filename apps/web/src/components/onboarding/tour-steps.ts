import type { NavTab } from '../../types/api';

export type TourPlacement = 'right' | 'left' | 'bottom' | 'top';

export interface TourStep {
  id: string;
  tab: NavTab;
  selector: string;
  fallbackSelector?: string;
  placement: TourPlacement;
  areaLabel: string;
  title: string;
  body: string;
  tip: string;
}

export const TOUR_STORAGE_KEY = 'ar_tour_done_v1';

export const ONBOARDING_TOUR_STEPS: TourStep[] = [
  {
    id: 'discover-selected',
    tab: 'discover',
    selector: '[data-testid="discover-filter-bar"]',
    fallbackSelector: '[data-testid="discover-hub"]',
    placement: 'bottom',
    areaLabel: '项目发现',
    title: '开启「只看精选」，先扫真早鸟',
    body: '顶排可按全部、发射台、GameFi、BTC 生态与 NFT 分类；勾选「只看精选」直接聚焦聪明钱刚扎堆的高优新项目。',
    tip: '点左侧任意项目，右侧即可查看参与方式、官方入口与最新动态。',
  },
  {
    id: 'calendar-tracking',
    tab: 'calendar',
    selector: '[data-testid="calendar-top-summary"]',
    fallbackSelector: '[data-testid="calendar-view"]',
    placement: 'bottom',
    areaLabel: '行动日历 · 我的跟进',
    title: '看中就点「+ 追踪」，紧盯截止窗口',
    body: '在项目详情点「+ 追踪」放入「我的跟进」统一管理；「行动日历」自动按 48 小时急件与近期节点排好顺序。',
    tip: '只追踪你真正打算参与的项目，后续提醒更精准、零打扰。',
  },
  {
    id: 'delivery-settings',
    tab: 'delivery',
    selector: '[data-testid="push-settings-btn"]',
    fallbackSelector: '[data-testid="push-command-bar"]',
    placement: 'bottom',
    areaLabel: '通知提醒',
    title: '点「⚙ 通知设置」开启桌面通知或飞书群',
    body: '在「通知提醒」顶部点开「⚙ 通知设置」，开启浏览器桌面通知或绑定飞书群机器人（Telegram 待开放），关键进展准时送达。',
    tip: '默认只推送你手动追踪的项目，也可自选开启「精选项目提醒」；随时可点右上角「?」重看指引。',
  },
];

export function isTourCompleted(): boolean {
  try {
    return Boolean(localStorage.getItem(TOUR_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function markTourCompleted(value = '1'): void {
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, value);
  } catch {
    /* ignore storage errors */
  }
}
