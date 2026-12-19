/**
 * Pure presentation & action helpers for `launchpad_mode` items inside the Resonance Feed.
 * Zero DOM / React / network dependencies — fully testable in Node.
 */

import { safeExternalUrl } from './format';
import { formatLaunchpadChainLabel, getSourceChannelLabel } from './launchpad-helpers';
import type { LiveResonanceFeedItem } from './resonance-api';

export interface LaunchpadResonanceCardModel {
  launchpadId: string;
  launchpadName: string;
  avatarUrl: string;
  xHandle: string;
  chainSlug: string;
  chainName: string;
  stage: 'live' | 'teaser';
  stageBadgeLabel: string;
  stageBadgeClass: string;
  stageDotClass: string;
  modeName: string;
  summaryZh: string;
  sourceChannelLabel: string;
  occurredAt: string;
  externalUrl: string | null;
}

export type LaunchpadResonanceClickAction =
  | { kind: 'navigate_launchpad'; launchpadId: string }
  | { kind: 'open_external'; url: string }
  | { kind: 'noop' };

export function isLaunchpadModeResonanceItem(
  item?: Partial<LiveResonanceFeedItem> | null,
): boolean {
  if (!item) return false;
  return item.type === 'launchpad_mode' || item.resonance_kind === 'launchpad_mode';
}

export function buildLaunchpadResonanceCardModel(
  item: LiveResonanceFeedItem,
): LaunchpadResonanceCardModel {
  const launchpadId = String(item.launchpad_id || '').trim();
  const launchpadName =
    String(item.launchpad_name || item.display_name || launchpadId || '发射台').trim();
  const avatarUrl = String(item.avatar_url || '').trim();
  const xHandle = String(item.x_handle || item.handle || '').trim().replace(/^@+/, '');
  const chainSlug = String(item.chain_slug || item.chain || '').trim().toLowerCase();
  const chainName =
    String(item.chain_name || '').trim() || formatLaunchpadChainLabel(chainSlug || 'all');
  const stage: 'live' | 'teaser' = item.event_stage === 'teaser' ? 'teaser' : 'live';

  const stageBadgeLabel = stage === 'live' ? '🔥 新模式上线' : '预告';
  const stageBadgeClass =
    stage === 'live'
      ? 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]'
      : 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]';
  const stageDotClass = stage === 'live' ? 'bg-[var(--green)]' : 'bg-[var(--amber)]';

  const modeName = String(item.mode_name || '').trim() || '新发射模式';
  const summaryZh =
    String(item.summary_zh || item.one_liner_zh || '').trim() ||
    '检测到发射台新模式结构或机制异动。';
  const sourceChannelLabel = getSourceChannelLabel(item.source_channel || '');
  const occurredAt = String(
    item.published_at || item.occurred_at || item.latest_event_at || '',
  ).trim();
  const externalUrl = safeExternalUrl(item.source_url) || safeExternalUrl(item.website_url);

  return {
    launchpadId,
    launchpadName,
    avatarUrl,
    xHandle,
    chainSlug,
    chainName,
    stage,
    stageBadgeLabel,
    stageBadgeClass,
    stageDotClass,
    modeName,
    summaryZh,
    sourceChannelLabel,
    occurredAt,
    externalUrl,
  };
}

/**
 * Resolve safe click action for a launchpad_mode resonance card.
 * Never routes to `/api/v1/projects/:handle` (legacy launchpads are not in `projects`).
 */
export function resolveLaunchpadResonanceClickAction(
  item: LiveResonanceFeedItem,
): LaunchpadResonanceClickAction {
  const launchpadId = String(item.launchpad_id || '').trim();
  if (launchpadId) {
    return { kind: 'navigate_launchpad', launchpadId };
  }
  const externalUrl = safeExternalUrl(item.source_url) || safeExternalUrl(item.website_url);
  if (externalUrl) {
    return { kind: 'open_external', url: externalUrl };
  }
  return { kind: 'noop' };
}
