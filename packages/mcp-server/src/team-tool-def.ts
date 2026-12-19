import type { DatabaseSync } from 'node:sqlite';
import {
  discoverProjectTeam,
  normHandle,
  safeJsonParse,
  type XFetcher,
} from '@reson/tools';
import type { McpToolDefinition } from './web3-tool-defs.js';

export interface TeamToolContext {
  intelDb?: DatabaseSync;
  xFetcher?: XFetcher;
}

export function buildTeamToolDefinitions(ctx: TeamToolContext): McpToolDefinition[] {
  return [
    {
      name: 'discover_project_team',
      description:
        'Discover verified founders, co-founders, core devs, operators/BD, advisors & creator studios for a Web3 project from project bio/tweets, local smart_accounts graph, and optional live reciprocal X bio verification.',
      inputSchema: {
        type: 'object',
        properties: {
          project_handle: { type: 'string', description: 'Project X handle (with or without @)' },
          project_bio: { type: 'string', description: 'Optional project X bio text (auto-loaded from intel.db if omitted)' },
          project_tweets: {
            type: 'array',
            items: {
              type: 'object',
              properties: { text: { type: 'string' }, url: { type: 'string' } },
              required: ['text'],
            },
          },
          smart_account_bios: {
            type: 'array',
            description: 'Optional list of smart account bios; auto-queried from intel.db smart_accounts when omitted',
            items: {
              type: 'object',
              properties: {
                handle: { type: 'string' },
                displayName: { type: 'string' },
                bio: { type: 'string' },
                followers: { type: 'number' },
                entityType: { type: 'string' },
              },
            },
          },
          verify_top_n: { type: 'number', default: 0, description: 'Max top unverified candidates to reciprocally verify via XFetcher (0 = offline/zero-API)' },
        },
        required: ['project_handle'],
      },
      handler: async (args) => {
        const handle = normHandle(args.project_handle);
        let projectBio = typeof args.project_bio === 'string' ? args.project_bio : undefined;

        if (!projectBio && ctx.intelDb && handle) {
          try {
            const row = ctx.intelDb.prepare('SELECT profile_json FROM projects WHERE handle = ?').get(handle) as
              | { profile_json?: string }
              | undefined;
            if (row?.profile_json) {
              const prof = safeJsonParse<Record<string, unknown>>(row.profile_json, {});
              projectBio = String(prof.bio || prof.description || '') || undefined;
            }
          } catch {}
        }

        let smartAccountBios = Array.isArray(args.smart_account_bios)
          ? (args.smart_account_bios as Array<{
              handle: string;
              displayName?: string;
              bio?: string;
              followers?: number;
              entityType?: string;
            }>)
          : undefined;

        if (!smartAccountBios && ctx.intelDb && handle) {
          try {
            const rows = ctx.intelDb
              .prepare(
                `SELECT handle, display_name, bio, followers, entity_type
                 FROM smart_accounts
                 WHERE LOWER(bio) LIKE ?
                 LIMIT 200`
              )
              .all(`%@${handle}%`) as Array<Record<string, unknown>>;
            smartAccountBios = rows.map((r) => ({
              handle: String(r.handle || ''),
              displayName: String(r.display_name || ''),
              bio: String(r.bio || ''),
              followers: Number(r.followers || 0),
              entityType: String(r.entity_type || ''),
            }));
          } catch {
            smartAccountBios = [];
          }
        }

        const verifyTopN = args.verify_top_n !== undefined ? Number(args.verify_top_n) : 0;
        return discoverProjectTeam({
          projectHandle: handle,
          projectBio,
          projectTweets: Array.isArray(args.project_tweets)
            ? (args.project_tweets as Array<{ text: string; url?: string }>)
            : undefined,
          smartAccountBios,
          xFetcher: verifyTopN > 0 ? ctx.xFetcher : null,
          verifyTopN,
        });
      },
    },
  ];
}
