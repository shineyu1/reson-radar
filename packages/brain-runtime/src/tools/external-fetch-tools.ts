/**
 * External Web3 Fetch Tools (`fetch_user_tweets`, `fetch_user_profile`, `check_website`,
 * `check_github`, `check_contract`, `probe_public_tg`).
 * Trims all responses <= 6KB, strips 100% of videos, and wraps untrusted text.
 */

import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  checkProjectContract,
  checkProjectGitHub,
  checkProjectWebsite,
  detectPersonalOrMediaBio,
  probePublicTgChannel,
  verifyTokenCaConfirmation,
  wrapUntrustedExternalData,
} from '@reson/tools';
import { isVideoUrlOrPath, trimToolPayload } from '../payload-trimmer.js';
import { redactError } from '../redaction.js';
import type { ExternalToolsDeps } from './external-tools.js';

export function createExternalFetchMastraTools(deps: ExternalToolsDeps) {
  const { config, gateway, intelDb, collector, xFetcher } = deps;

  const fetchUserTweetsTool = createTool({
    id: 'fetch_user_tweets',
    description: 'Fetch X profile & recent tweets (photos-only, videos strictly rejected, untrusted text wrapped, trimmed <= 6KB).',
    inputSchema: z.object({
      handle: z.string().min(1),
      limit: z.number().int().min(1).max(15).default(6),
    }),
    execute: async (input) => {
      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const res = await xFetcher.fetchUserTweets(input.handle, input.limit);
        collector.recordToolCall('fetch_user_tweets', res.ok);
        if (!res.ok) {
          return trimToolPayload({ ok: false, error_code: res.error_code, error: redactError(res.error) });
        }
        collector.addToolRefs(res.evidence_ref);
        collector.recordLatestTweetAt(
          res.data.profile?.handle || input.handle,
          res.data.tweets.map((tw) => tw.createdAt),
        );
        let rejectedVideos = 0;
        let injFound = false;
        const compactTweets = res.data.tweets.slice(0, 8).map((tw) => {
          rejectedVideos += Number(tw.rejectedVideoCount || 0) + Number(tw.quote?.rejectedVideoCount || 0);
          const wrapped = wrapUntrustedExternalData(tw.text, { source: `x_tweet:${tw.author}`, url: tw.url });
          if (wrapped.injection.detected) {
            injFound = true;
            if (wrapped.injection.autoScamVerdict) collector.promptInjectionDetected = true;
          }
          return {
            id: tw.id,
            url: tw.url,
            createdAt: tw.createdAt,
            likes: tw.likes,
            retweets: tw.retweets,
            isRepliesLocked: tw.isRepliesLocked,
            wrappedText: wrapped.wrapped.slice(0, 420),
            urls: tw.urls.slice(0, 4),
            photoUrls: tw.photoUrls.filter((u) => !isVideoUrlOrPath(u)).slice(0, 3),
            rejectedVideoCount: tw.rejectedVideoCount,
            promptInjectionDetected: wrapped.injection.detected,
          };
        });
        collector.videosRejectedCount += rejectedVideos;

        const prof = res.data.profile;
        if (prof) {
          collector.recordFetchedProfile(prof.handle || input.handle, {
            avatarUrl: prof.avatarUrl || prof.rawAvatarUrl,
            followers: prof.followers,
            createdAt: prof.createdAt,
            displayName: prof.name,
            website: prof.website,
          });
        }
        const bioWrap = prof ? wrapUntrustedExternalData(prof.bio, { source: `x_bio:${prof.handle}` }) : null;
        if (bioWrap?.injection.autoScamVerdict) collector.promptInjectionDetected = true;

        return trimToolPayload({
          ok: true,
          provider: res.data.provider,
          profile: prof
            ? {
                handle: prof.handle,
                name: prof.name,
                followers: prof.followers,
                following: prof.following,
                tweetsCount: prof.tweetsCount,
                createdAt: prof.createdAt,
                website: prof.website,
                bioWrapped: bioWrap?.wrapped.slice(0, 320) || '',
                personalOrMedia: detectPersonalOrMediaBio({ handle: prof.handle, bio: prof.bio }),
              }
            : null,
          tweetsCount: compactTweets.length,
          videosRejectedCount: rejectedVideos,
          anyPromptInjectionDetected: injFound || Boolean(bioWrap?.injection.detected),
          tweets: compactTweets,
        });
      } catch (err) {
        collector.recordToolCall('fetch_user_tweets', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });

  const fetchUserProfileTool = createTool({
    id: 'fetch_user_profile',
    description: 'Fetch X profile metadata, bio classification, and prompt-injection scan (trimmed <= 6KB).',
    inputSchema: z.object({ handle: z.string().min(1) }),
    execute: async (input) => {
      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const res = await xFetcher.fetchProfile(input.handle);
        collector.recordToolCall('fetch_user_profile', res.ok);
        if (!res.ok) {
          return trimToolPayload({ ok: false, error_code: res.error_code, error: redactError(res.error) });
        }
        collector.addToolRefs(res.evidence_ref);
        const p = res.data.profile;
        collector.recordFetchedProfile(p.handle || input.handle, {
          avatarUrl: p.avatarUrl || p.rawAvatarUrl,
          followers: p.followers,
          createdAt: p.createdAt,
          displayName: p.name,
          website: p.website,
        });
        const bioWrap = wrapUntrustedExternalData(p.bio, { source: `x_profile:${p.handle}` });
        if (bioWrap.injection.autoScamVerdict) collector.promptInjectionDetected = true;
        return trimToolPayload({
          ok: true,
          provider: res.data.provider,
          handle: p.handle,
          name: p.name,
          followers: p.followers,
          following: p.following,
          tweetsCount: p.tweetsCount,
          createdAt: p.createdAt,
          website: p.website,
          bioWrapped: bioWrap.wrapped.slice(0, 450),
          promptInjectionDetected: bioWrap.injection.detected,
          personalOrMedia: detectPersonalOrMediaBio({ handle: p.handle, bio: p.bio }),
        });
      } catch (err) {
        collector.recordToolCall('fetch_user_profile', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });

  const checkWebsiteTool = createTool({
    id: 'check_website',
    description: 'Check official website semantics & frontend fingerprint (preserves prior state on 504/403 degraded, <= 6KB).',
    inputSchema: z.object({
      handle: z.string().min(1),
      website_url: z.string().min(1),
      timeout_ms: z.number().int().min(500).max(15_000).default(5_000),
    }),
    execute: async (input) => {
      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const prevRow = intelDb
          ? (intelDb
              .prepare(
                `SELECT website_url, last_http_status, last_crawl_status, last_semantic_hash, last_semantic_tokens_json
                 FROM project_watch_state WHERE project_handle = ?`,
              )
              .get(input.handle.trim().toLowerCase()) as Record<string, unknown> | undefined)
          : undefined;

        const res = await checkProjectWebsite({
          handle: input.handle,
          websiteUrl: input.website_url,
          prevState: prevRow ?? null,
          fetchFn: config.fetchFn,
          nowMs: config.nowFn(),
          timeoutMs: input.timeout_ms,
        });
        const handled = Boolean(res.ok || res.error_code === 'WEB_DEGRADED_CF' || res.error_code === 'WEB_TIMEOUT');
        collector.recordToolCall('check_website', handled);
        if (res.ok) collector.addToolRefs(res.evidence_ref);
        if (res.data?.promptInjectionDetected) collector.promptInjectionDetected = true;

        return trimToolPayload({
          ok: res.ok,
          error_code: res.error_code ?? null,
          error: res.error ? redactError(res.error) : null,
          httpStatus: res.data?.httpStatus ?? null,
          crawlStatus: res.data?.crawlStatus ?? 'error',
          degraded: Boolean(res.data?.degraded),
          preservedPreviousData: Boolean(res.data?.preservedPreviousData),
          semanticHash: res.data?.semanticHash ?? null,
          tokens: res.data?.tokens?.slice(0, 20) ?? [],
          promptInjectionDetected: Boolean(res.data?.promptInjectionDetected),
          events: res.data?.events ?? [],
          snippetWrapped: res.data?.snippetWrapped?.slice(0, 1800) ?? null,
        });
      } catch (err) {
        collector.recordToolCall('check_website', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });

  const checkGithubTool = createTool({
    id: 'check_github',
    description: 'Inspect GitHub org or owner/repo for releases, commits, and contributors (trimmed <= 6KB).',
    inputSchema: z.object({
      target: z.string().min(1),
      include_contributors: z.boolean().default(false),
    }),
    execute: async (input) => {
      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const res = await checkProjectGitHub({
          targetText: input.target,
          includeContributors: input.include_contributors,
          githubToken: config.githubToken,
          fetchFn: config.fetchFn,
          nowMs: config.nowFn(),
        });
        collector.recordToolCall('check_github', res.ok);
        if (!res.ok) {
          return trimToolPayload({ ok: false, error_code: res.error_code, error: redactError(res.error) });
        }
        collector.addToolRefs(res.evidence_ref);
        return trimToolPayload({
          ok: true,
          githubTarget: res.data.githubTarget,
          kind: res.data.kind,
          notModified: res.data.notModified,
          rateLimited: res.data.rateLimited,
          events: res.data.events.slice(0, 6),
          contributors: res.data.contributors.slice(0, 8),
        });
      } catch (err) {
        collector.recordToolCall('check_github', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });

  const checkContractTool = createTool({
    id: 'check_contract',
    description: 'Read-only EVM contract inspection + Pre-TGE fake token confirmation check (trimmed <= 6KB).',
    inputSchema: z.object({
      handle: z.string().min(1),
      contract_address: z.string().min(1),
      chain: z.string().default('ethereum'),
      ticker: z.string().optional(),
      official_confirmed_cas: z.array(z.string()).default([]),
    }),
    execute: async (input) => {
      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const caCheck = verifyTokenCaConfirmation({
          contractAddress: input.contract_address,
          ticker: input.ticker,
          officialTweetCas: input.official_confirmed_cas,
        });
        const customRpc = config.rpcUrls[input.chain.toLowerCase()];
        const res = await checkProjectContract({
          handle: input.handle,
          contractAddress: input.contract_address,
          chain: input.chain,
          ...(customRpc ? { rpcUrls: [customRpc] } : {}),
          db: intelDb ?? undefined,
          fetchFn: config.fetchFn,
          nowMs: config.nowFn(),
        });
        collector.recordToolCall('check_contract', res.ok);
        if (res.ok) collector.addToolRefs(res.evidence_ref);
        return trimToolPayload({
          ok: res.ok,
          error_code: res.error_code ?? null,
          error: res.error ? redactError(res.error) : null,
          preTgeCaConfirmation: caCheck,
          contract: res.ok
            ? {
                chain: res.data.chain,
                codeDeployed: res.data.codeDeployed,
                pausedState: res.data.pausedState,
                publicMintState: res.data.publicMintState,
                totalSupplyGt0: res.data.totalSupplyGt0,
                events: res.data.events,
              }
            : null,
        });
      } catch (err) {
        collector.recordToolCall('check_contract', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });

  const probePublicTgTool = createTool({
    id: 'probe_public_tg',
    description: 'Scrape public Telegram channel https://t.me/s/<channel> (photos-only, videos stripped, untrusted wrapped, <= 6KB).',
    inputSchema: z.object({
      channel: z.string().min(1),
      limit: z.number().int().min(1).max(10).default(5),
    }),
    execute: async (input) => {
      const release = await gateway.toolSemaphore.acquire(1);
      try {
        const res = await probePublicTgChannel({
          channel: input.channel,
          limit: input.limit,
          fetchFn: config.fetchFn,
          nowMs: config.nowFn(),
        });
        collector.recordToolCall('probe_public_tg', res.ok);
        if (!res.ok) {
          return trimToolPayload({ ok: false, error_code: res.error_code, error: redactError(res.error) });
        }
        collector.addToolRefs(res.evidence_ref);
        if (res.data.anyPromptInjectionDetected) collector.promptInjectionDetected = true;
        const rejectedVideos = res.data.messages.reduce((acc, m) => acc + (m.rejectedVideoCount || 0), 0);
        collector.videosRejectedCount += rejectedVideos;

        return trimToolPayload({
          ok: true,
          channel: res.data.channel,
          publicUrl: res.data.publicUrl,
          videosRejectedCount: rejectedVideos,
          anyPromptInjectionDetected: res.data.anyPromptInjectionDetected,
          messages: res.data.messages.slice(0, 6).map((m) => ({
            postId: m.postId,
            url: m.url,
            publishedAt: m.publishedAt,
            wrappedText: m.wrappedText.slice(0, 420),
            externalUrls: m.externalUrls.slice(0, 3),
            photoUrls: m.photoUrls.filter((u) => !isVideoUrlOrPath(u)).slice(0, 2),
            rejectedVideoCount: m.rejectedVideoCount,
            promptInjectionDetected: m.promptInjectionDetected,
          })),
        });
      } catch (err) {
        collector.recordToolCall('probe_public_tg', false);
        return trimToolPayload({ ok: false, error_code: 'TOOL_EXCEPTION', error: redactError(err) });
      } finally {
        release();
      }
    },
  });

  return {
    fetch_user_tweets: fetchUserTweetsTool,
    fetch_user_profile: fetchUserProfileTool,
    check_website: checkWebsiteTool,
    check_github: checkGithubTool,
    check_contract: checkContractTool,
    probe_public_tg: probePublicTgTool,
  };
}
