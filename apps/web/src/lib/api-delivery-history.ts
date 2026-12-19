import { apiRequest } from './api-client';

export interface DeliveryHistoryItem {
  id: number;
  channel_id: string;
  channel_name: string;
  channel_type: 'web' | 'feishu' | 'telegram';
  event_type: string;
  project_handle: string;
  project_name: string;
  project_avatar_url?: string;
  project_chain: string;
  project_grade: string;
  title: string;
  summary: string;
  action_url: string;
  status: string;
  attempts: number;
  last_error: string;
  created_at: string;
  sent_at: string;
  latency_ms: number | null;
}

export interface DeliveryHistoryStats {
  total_24h: number;
  sent_24h: number;
  pending_count: number;
  failed_count: number;
  by_type: Record<string, number>;
}

export interface DeliveryHistoryResponse {
  items: DeliveryHistoryItem[];
  stats: DeliveryHistoryStats;
}

function normalizeHistoryChannelType(raw: unknown): 'web' | 'feishu' | 'telegram' {
  const s = String(raw || '').toLowerCase();
  if (s === 'web' || s === 'web_browser' || s.includes('browser')) return 'web';
  if (s.includes('telegram') || s === 'tg') return 'telegram';
  return 'feishu';
}

export async function fetchDeliveryHistory(params: {
  event_type?: string;
  limit?: number;
} = {}): Promise<DeliveryHistoryResponse> {
  const qs = new URLSearchParams();
  if (params.event_type && params.event_type !== 'all') qs.set('event_type', params.event_type);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiRequest<DeliveryHistoryResponse>(`/api/v1/delivery/history${suffix}`);
  return {
    ...res,
    items: Array.isArray(res.items)
      ? res.items.map((it) => ({
          ...it,
          project_avatar_url: typeof it.project_avatar_url === 'string' ? it.project_avatar_url : '',
          channel_type: normalizeHistoryChannelType(it.channel_type),
        }))
      : [],
  };
}
