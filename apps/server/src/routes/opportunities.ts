/**
 * Opportunities Stream Routes (`/api/v1/opportunities`):
 * Supports `new_project` | `old_protocol_play` | `fast_alert` with backend Free paywall field stripping.
 */

import { sanitizeUserFacingText } from '@reson/core';
import { evaluateProjectPaywall, formatFollowersBand } from '../domain/paywall.js';
import type { RouteDef } from '../types.js';

interface OpportunityJoinRow {
  id: string;
  project_handle: string;
  kind: string;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
  action_url: string;
  source_tweet_url: string;
  chain_slug: string;
  grade: string;
  pool_tier: string;
  signal_score: number;
  is_security_alert: number;
  strip_external_links: number;
  published_at: string;
  first_seen_at: string | null;
  first_seen_followers: number | null;
  current_followers: number | null;
}

export const opportunityRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/opportunities',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const typeFilter = (sp.get('type') || sp.get('kind') || '').trim().toLowerCase();
      const chainFilter = (sp.get('chain') || sp.get('ecosystem') || '').trim().toLowerCase();
      const poolFilter = (sp.get('pool') || '').trim().toLowerCase();
      const limit = Math.min(100, Math.max(1, Number(sp.get('limit') || 40)));
      const nowMs = ctx.deps.nowFn();
      const isEn = ctx.auth.lang === 'en';

      const clauses: string[] = [];
      const params: Array<string | number> = [];
      if (typeFilter && ['new_project', 'old_protocol_play', 'fast_alert'].includes(typeFilter)) {
        clauses.push('o.kind = ?');
        params.push(typeFilter);
      }
      if (chainFilter) {
        clauses.push('LOWER(o.chain_slug) = ?');
        params.push(chainFilter);
      }
      if (poolFilter) {
        clauses.push('LOWER(o.pool_tier) = ?');
        params.push(poolFilter);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(limit);

      const rows = ctx.deps.intelDb.prepare(`
        SELECT o.*, p.first_seen_at, p.first_seen_followers, p.current_followers
        FROM opportunities o
        LEFT JOIN projects p ON p.handle = o.project_handle
        ${where}
        ORDER BY o.published_at DESC
        LIMIT ?
      `).all(...params) as unknown as OpportunityJoinRow[];

      const items = rows.map((row, idx) => {
        const paywall = evaluateProjectPaywall(
          {
            first_seen_at: row.first_seen_at || row.published_at,
            grade: row.grade,
            pool_tier: row.pool_tier,
            followers: row.current_followers,
            first_seen_followers: row.first_seen_followers,
          },
          { isPro: ctx.auth.is_pro, nowMs }
        );

        // Security alerts are NEVER paywalled — safety first!
        if (paywall.locked && Number(row.is_security_alert) !== 1) {
          return {
            id: `locked_opp_${idx}`,
            project_handle: null,
            kind: row.kind,
            chain_slug: row.chain_slug,
            grade: row.grade,
            pool_tier: row.pool_tier,
            title: isEn ? 'Early Opportunity (Pro 48h Window)' : '早期机会（48h Pro 优先窗口）',
            summary: isEn
              ? 'Upgrade to Pro to unlock real-time entry details, or verify free after 72h.'
              : '48 小时 Pro 优先窗口已保护具体标识，满 72 小时后自动开放 Free 核验。',
            action_url: null,
            published_at: row.published_at,
            paywall_locked: true,
            locked_meta: {
              lock_type: 'early_48h_alpha',
              followers_band: formatFollowersBand(row.first_seen_followers ?? row.current_followers),
              available_for_free_at: paywall.available_for_free_at,
            },
          };
        }

        const safeActionUrl = Number(row.strip_external_links) === 1 ? null : (row.action_url || row.source_tweet_url || null);
        return {
          id: row.id,
          project_handle: row.project_handle,
          kind: row.kind,
          chain_slug: row.chain_slug,
          grade: row.grade,
          pool_tier: row.pool_tier,
          signal_score: row.signal_score,
          is_security_alert: Number(row.is_security_alert) === 1,
          strip_external_links: Number(row.strip_external_links) === 1,
          title: sanitizeUserFacingText(isEn ? (row.title_en || row.title_zh) : row.title_zh, { lang: ctx.auth.lang }),
          summary: sanitizeUserFacingText(isEn ? (row.summary_en || row.summary_zh) : row.summary_zh, { lang: ctx.auth.lang }),
          action_url: safeActionUrl,
          published_at: row.published_at,
          paywall_locked: false,
        };
      });

      return { data: { items, total: items.length } };
    },
  },
];
