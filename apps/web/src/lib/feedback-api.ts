import { apiRequest } from './api-client';

export interface RoadmapFeatureItem {
  id: string;
  title_zh: string;
  title_en: string;
  desc_zh: string;
  desc_en: string;
  status: 'live' | 'building' | 'soon' | 'planned';
  eta_zh: string;
  eta_en: string;
  tag_zh: string;
  tag_en: string;
  votes: number;
  voted: boolean;
}

export type FeedbackCategory = 'feature' | 'bug' | 'data' | 'other';
export type FeedbackStatus = 'open' | 'planned' | 'resolved';

export interface UserFeedbackItem {
  id: string;
  x_username: string;
  category: FeedbackCategory;
  content: string;
  images: string[];
  status: FeedbackStatus;
  created_at: string;
}

export async function fetchRoadmap(): Promise<{ items: RoadmapFeatureItem[] }> {
  return apiRequest<{ items: RoadmapFeatureItem[] }>('/api/v1/roadmap');
}

export async function toggleRoadmapVote(
  featureId: string
): Promise<{ feature_id: string; voted: boolean; votes: number }> {
  return apiRequest<{ feature_id: string; voted: boolean; votes: number }>(
    `/api/v1/roadmap/${encodeURIComponent(featureId)}/vote`,
    { method: 'POST' }
  );
}

export async function fetchFeedbackList(): Promise<{ items: UserFeedbackItem[]; is_owner: boolean }> {
  return apiRequest<{ items: UserFeedbackItem[]; is_owner: boolean }>('/api/v1/feedback');
}

export async function submitFeedback(payload: {
  category: FeedbackCategory;
  content: string;
  images: string[];
}): Promise<{ item: UserFeedbackItem }> {
  return apiRequest<{ item: UserFeedbackItem }>('/api/v1/feedback', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateFeedbackStatus(
  id: string,
  status: FeedbackStatus
): Promise<{ id: string; status: FeedbackStatus }> {
  return apiRequest<{ id: string; status: FeedbackStatus }>(
    `/api/v1/feedback/${encodeURIComponent(id)}/status`,
    { method: 'PATCH', body: JSON.stringify({ status }) }
  );
}
