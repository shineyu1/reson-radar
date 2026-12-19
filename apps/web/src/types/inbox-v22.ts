/**
 * Reson V2.2 Inbox Zero & 5-Tab Discover Hub Contracts.
 */

export type InboxMode = 'pending' | 'all' | 'seen' | 'muted';

export type UserInboxStatus = 'unread' | 'resurfaced' | 'seen' | 'muted';

export type InboxAction = 'seen' | 'mute' | 'unread';

export type DiscoverHubMode = 'early' | 'funding' | 'meme_launchpad' | 'gamefi' | 'btc_ecosystem';

export interface InboxCounts {
  pending: number;
  unread: number;
  resurfaced: number;
  seen: number;
  muted: number;
  all: number;
}

export interface ProjectInboxActionResult {
  ok: boolean;
  skipped_auth?: boolean;
  handle: string;
  user_inbox_status: UserInboxStatus;
  last_seen_at: string | null;
  muted_at: string | null;
}

export interface ProjectInboxBatchResult {
  ok: boolean;
  skipped_auth?: boolean;
  updated_count: number;
  action: InboxAction;
  handles: string[];
}

export interface DiscoverNavigationIntent {
  hubMode: DiscoverHubMode;
  chainSlug?: string | null;
  nonce: number;
}

declare module './api' {
  interface ProjectSummary {
    user_inbox_status?: UserInboxStatus;
    has_material_update?: boolean;
    last_material_update_at?: string | null;
    material_update_reason_zh?: string | null;
    muted_at?: string | null;
  }
  interface DiscoverQuery {
    inboxMode?: InboxMode;
  }
  interface DiscoverResponse {
    inbox_counts?: InboxCounts;
  }
}
