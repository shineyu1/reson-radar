import type { DatabaseSync } from 'node:sqlite';
import {
  XFetcher,
  assessTrackerTweet,
  auditContractHardRisks,
  checkDeletedArtifacts,
  checkProjectContract,
  checkProjectDocs,
  checkProjectGitHub,
  checkProjectWebsite,
  createEvidenceRef,
  defaultRpcCircuitBreaker,
  defaultSourceHealthGate,
  deriveDomainVerification,
  deriveVetoBadges,
  detectLowSnrNoise,
  detectPersonalOrMediaBio,
  detectPhishingClaimRisk,
  detectProfileChanges,
  detectPromptInjection,
  detectUnsafeSecretInNote,
  okResult,
  probePublicTgChannel,
  sanitizeFastLaneTweetLinks,
  scoreAgedAccountAnomaly,
  verifyTokenCaConfirmation,
  wrapUntrustedExternalData,
  type FetchFn,
  type RpcCircuitBreaker,
  type SourceHealthGate,
  type ToolPermissionScope,
  type ToolResult,
} from '@reson/tools';

export interface McpToolDefinition {
  name: string;
  description: string;
  scope?: ToolPermissionScope;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<ToolResult<unknown>> | ToolResult<unknown>;
}

export interface Web3ToolContext {
  intelDb?: DatabaseSync;
  xFetcher?: XFetcher;
  fetchFn?: FetchFn;
  rpcCircuitBreaker?: RpcCircuitBreaker;
  sourceHealthGate?: SourceHealthGate;
}

export function buildWeb3ToolDefinitions(ctx: Web3ToolContext): McpToolDefinition[] {
  const xFetcher = ctx.xFetcher || new XFetcher({ fetchFn: ctx.fetchFn });
  const rpcBreaker = ctx.rpcCircuitBreaker || defaultRpcCircuitBreaker;
  const healthGate = ctx.sourceHealthGate || defaultSourceHealthGate;

  return [
    {
      name: 'x_fetch_profile',
      description: 'Fetch an X/Twitter user profile via proxy-rotated fxtwitter with automatic twitterapi.io failover.',
      inputSchema: {
        type: 'object',
        properties: { handle: { type: 'string', description: 'X handle (with or without @)' } },
        required: ['handle'],
      },
      handler: (args) => xFetcher.fetchProfile(String(args.handle || '')),
    },
    {
      name: 'x_fetch_tweets',
      description: 'Fetch recent X tweets for a handle. Strictly strips ALL videos, keeps photos URLs only, and detects reply-lock state.',
      inputSchema: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          limit: { type: 'number', default: 18 },
        },
        required: ['handle'],
      },
      handler: (args) => xFetcher.fetchUserTweets(String(args.handle || ''), Number(args.limit || 18)),
    },
    {
      name: 'x_fetch_following',
      description: 'Fetch accounts followed by an X handle for smart-account endorsement graph tracking.',
      inputSchema: {
        type: 'object',
        properties: { handle: { type: 'string' }, limit: { type: 'number', default: 100 } },
        required: ['handle'],
      },
      handler: (args) => xFetcher.fetchFollowing(String(args.handle || ''), Number(args.limit || 100)),
    },
    {
      name: 'x_fetch_followers',
      description: 'Fetch recent followers of an X handle and compute early-follower bot/shill quality heuristics.',
      inputSchema: {
        type: 'object',
        properties: { handle: { type: 'string' }, limit: { type: 'number', default: 40 } },
        required: ['handle'],
      },
      handler: (args) => xFetcher.fetchFollowers(String(args.handle || ''), Number(args.limit || 40)),
    },
    {
      name: 'web_watch_check',
      description: 'Check a project website for semantic diff transitions, SPA shell guard, CF 403/503 degraded buffer (never overwrites valid data), and frontend structural fingerprint.',
      inputSchema: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          website_url: { type: 'string' },
          prev_state: { type: 'object' },
        },
        required: ['handle', 'website_url'],
      },
      handler: (args) =>
        checkProjectWebsite({
          handle: String(args.handle || ''),
          websiteUrl: String(args.website_url || ''),
          prevState: (args.prev_state as Record<string, unknown> | undefined) ?? null,
          fetchFn: ctx.fetchFn,
        }),
    },
    {
      name: 'doc_watch_check',
      description: 'Watch Medium / Mirror / Docs / GitBook / Notion pages for silent pre-TGE edits to Sybil, KYC, vesting/lockup, geo-restriction, or allocation rules.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          prev_snapshot: { type: 'object' },
        },
        required: ['url'],
      },
      handler: (args) =>
        checkProjectDocs({
          url: String(args.url || ''),
          prevSnapshot: (args.prev_snapshot as never) ?? null,
          fetchFn: ctx.fetchFn,
        }),
    },
    {
      name: 'github_watch_check',
      description: 'Track GitHub repo/org via ETag 304 zero-quota polling for sensitive repos, critical releases, 30d silent commit bursts, and contributor linkage.',
      inputSchema: {
        type: 'object',
        properties: {
          target_text: { type: 'string' },
          include_contributors: { type: 'boolean', default: true },
          prev_state: { type: 'object' },
        },
        required: ['target_text'],
      },
      handler: (args) =>
        checkProjectGitHub({
          targetText: String(args.target_text || ''),
          includeContributors: args.include_contributors !== false,
          prevState: (args.prev_state as Record<string, unknown> | undefined) ?? null,
          fetchFn: ctx.fetchFn,
        }),
    },
    {
      name: 'contract_watch_check',
      description: 'Strictly read-only EVM JSON-RPC watcher (eth_getCode + eth_call 4 flips) with 3-timeout 5m RPC circuit breaker and pre-TGE look-alike fake CA guard.',
      inputSchema: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          contract_address: { type: 'string' },
          chain: { type: 'string', default: 'ethereum' },
          rpc_urls: { type: 'array', items: { type: 'string' } },
          prev_state: { type: 'object' },
          official_tweet_cas: { type: 'array', items: { type: 'string' } },
          locked_website_cas: { type: 'array', items: { type: 'string' } },
        },
        required: ['handle', 'contract_address'],
      },
      handler: async (args) => {
        const res = await checkProjectContract({
          handle: String(args.handle || ''),
          contractAddress: String(args.contract_address || ''),
          chain: String(args.chain || 'ethereum'),
          rpcUrls: Array.isArray(args.rpc_urls) ? args.rpc_urls.map(String) : undefined,
          prevState: (args.prev_state as Record<string, unknown> | undefined) ?? null,
          circuitBreaker: rpcBreaker,
          db: ctx.intelDb,
          fetchFn: ctx.fetchFn,
        });
        if (!res.ok) return res;
        const caGuard =
          Array.isArray(args.official_tweet_cas) || Array.isArray(args.locked_website_cas)
            ? verifyTokenCaConfirmation({
                contractAddress: String(args.contract_address || ''),
                officialTweetCas: Array.isArray(args.official_tweet_cas) ? args.official_tweet_cas.map(String) : [],
                lockedWebsiteCas: Array.isArray(args.locked_website_cas) ? args.locked_website_cas.map(String) : [],
              })
            : null;
        return okResult({ ...res.data, caConfirmationGuard: caGuard }, res.evidence_ref);
      },
    },
    {
      name: 'contract_risk_audit',
      description: 'Run 4 hard contract risk metrics: verified source (Sourcify/GoPlus), deployer 1-hop funding trace, free GoPlus fatal flags, and on-chain activity snapshot.',
      inputSchema: {
        type: 'object',
        properties: {
          address: { type: 'string' },
          chain: { type: 'string', default: 'ethereum' },
        },
        required: ['address'],
      },
      handler: (args) =>
        auditContractHardRisks({
          address: String(args.address || ''),
          chain: String(args.chain || 'ethereum'),
          fetchFn: ctx.fetchFn,
        }),
    },
    {
      name: 'deleted_artifacts_check',
      description: 'Verify tracked tweet artifacts for deletion with global 5m >3 unrelated 404 source-health gate preventing false deletion verdicts.',
      inputSchema: {
        type: 'object',
        properties: {
          artifacts: { type: 'array', items: { type: 'object' } },
          dry_run: { type: 'boolean', default: false },
        },
        required: ['artifacts'],
      },
      handler: (args) =>
        checkDeletedArtifacts({
          artifacts: (Array.isArray(args.artifacts) ? args.artifacts : []) as never[],
          healthGate,
          db: ctx.intelDb,
          dryRun: Boolean(args.dry_run),
        }),
    },
    {
      name: 'profile_anomaly_check',
      description: 'Diff X profile fields (rename, bio, website, pinned) and compute bought/rebranded aged-account wash-trading anomaly score.',
      inputSchema: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          prev_profile: { type: 'object' },
          new_profile: { type: 'object' },
          earliest_visible_tweet_at: { type: 'string' },
          name_changes_count: { type: 'number', default: 0 },
          handle_changes_count: { type: 'number', default: 0 },
        },
        required: ['handle', 'new_profile'],
      },
      handler: (args) => {
        const newProfile = (args.new_profile || {}) as Record<string, unknown>;
        const diff = detectProfileChanges({
          handle: String(args.handle || ''),
          prevProfile: (args.prev_profile as Record<string, unknown> | undefined) ?? null,
          newProfile,
        });
        const agedAnomaly = scoreAgedAccountAnomaly({
          createdAt: String(newProfile.createdAt || newProfile.created_at || ''),
          followers: Number(newProfile.followers || 0),
          tweetsCount: Number(newProfile.tweetsCount || newProfile.tweets_count || 0),
          earliestVisibleTweetAt: args.earliest_visible_tweet_at ? String(args.earliest_visible_tweet_at) : undefined,
          verified: Boolean(newProfile.verified),
          nameChangesCount: Number(args.name_changes_count || 0),
          handleChangesCount: Number(args.handle_changes_count || 0),
        });
        return okResult({ diff, agedAnomaly }, [
          createEvidenceRef({
            source_type: 'x_profile',
            source_url: `https://x.com/${String(args.handle || '').replace(/^@+/, '')}`,
            tool_name: 'profile_anomaly_check',
            excerpt: `changes=${diff.changes.length}, aged_risk=${agedAnomaly.riskLevel}(${agedAnomaly.score})`,
          }),
        ]);
      },
    },
    {
      name: 'public_tg_probe',
      description: 'Keyless scrape of public Telegram channel messages via https://t.me/s/<channel> (photos only, zero videos, prompt-injection isolated).',
      inputSchema: {
        type: 'object',
        properties: {
          channel: { type: 'string', description: 'Channel handle or t.me URL' },
          limit: { type: 'number', default: 20 },
        },
        required: ['channel'],
      },
      handler: (args) =>
        probePublicTgChannel({
          channel: String(args.channel || ''),
          limit: Number(args.limit || 20),
          fetchFn: ctx.fetchFn,
        }),
    },
    {
      name: 'security_analyze_text',
      description: 'Run deterministic security suite: prompt-injection detection + <untrusted_external_data> wrap, phishing/foreign-domain fast-lane stripping, Layer-0 spam filter, veto badges, personal bio filter, and secret-note check.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          urls: { type: 'array', items: { type: 'string' } },
          handle: { type: 'string' },
          website_url: { type: 'string' },
          canonical_root_domain: { type: 'string' },
          is_replies_locked: { type: 'boolean', default: false },
          bio: { type: 'string' },
        },
        required: ['text'],
      },
      handler: (args) => {
        const text = String(args.text || '');
        const urls = Array.isArray(args.urls) ? args.urls.map(String) : [];
        const lockedRoot = args.canonical_root_domain ? String(args.canonical_root_domain) : undefined;
        const wrapped = wrapUntrustedExternalData(text, { source: 'security_analyze_text' });
        const injection = detectPromptInjection(text);
        const noise = detectLowSnrNoise(text, urls, { hasOfficialPortal: Boolean(args.website_url) });
        const phishing = detectPhishingClaimRisk(text, urls, {
          handle: args.handle ? String(args.handle) : undefined,
          website_url: args.website_url ? String(args.website_url) : undefined,
          canonical_root_domain: lockedRoot,
        });
        const fastLane = sanitizeFastLaneTweetLinks(text, urls, lockedRoot, {
          isRepliesLocked: Boolean(args.is_replies_locked),
        });
        const tracker = assessTrackerTweet(text, urls, {
          handle: args.handle ? String(args.handle) : undefined,
          website_url: args.website_url ? String(args.website_url) : undefined,
          canonical_root_domain: lockedRoot,
        });
        const domainVerification = deriveDomainVerification({
          website_url: args.website_url,
          canonical_root_domain: lockedRoot,
          bio: args.bio,
        });
        const vetoBadges = deriveVetoBadges({ how_to_play: text });
        const personalBio = args.bio ? detectPersonalOrMediaBio({ handle: String(args.handle || ''), bio: String(args.bio) }) : null;
        const secretCheck = detectUnsafeSecretInNote(text);
        return okResult(
          {
            wrappedText: wrapped.wrapped,
            injection,
            noise,
            phishing,
            fastLane,
            tracker,
            domainVerification,
            vetoBadges,
            personalBio,
            secretCheck,
          },
          [
            createEvidenceRef({
              source_type: 'manual',
              source_url: 'internal://security_analyze_text',
              tool_name: 'security_analyze_text',
              excerpt: `injection=${injection.detected}, phishing=${phishing.phishingRisk}, foreignDomain=${fastLane.foreignDomainDetected}`,
            }),
          ]
        );
      },
    },
  ];
}
