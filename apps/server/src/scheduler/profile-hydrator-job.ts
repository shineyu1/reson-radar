/**
 * Wave 12+V2.1 Scheduled Profile, Follower Pulse & Channel-A Auto-Revival Job (`profile_avatar_hydrator`).
 * Backfills zero scores on rated projects, hydrates missing X profiles via free keyless `fxtwitter`,
 * and runs 0-Token follower-surge auto-revival for archived/wild projects via SSOT `lifecycle-revive.ts`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  backfillZeroSignalScores,
  hydrateMissingProjectProfiles,
  refreshActiveProjectFollowerPulse,
  type XFetcher,
} from '@reson/tools';
import { reviveArchivedByFollowerSurgeOnceAsync } from './lifecycle-revive.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export interface ProfileAvatarHydratorSummary {
  scores_backfilled: number;
  profiles_checked: number;
  profiles_updated: number;
  avatars_filled: number;
  followers_filled: number;
  profiles_failed: number;
  pulse_checked: number;
  pulse_updated: number;
  pulse_failed: number;
  revived_handles: string[];
  skipped_test: boolean;
}

export async function runProfileAvatarHydratorOnce(
  intelDb: DatabaseSync,
  opts: {
    limit?: number;
    concurrency?: number;
    nowMs?: number;
    xFetcher?: XFetcher;
    pageSize?: number;
    revivalPageSize?: number;
    onChunkYield?: () => void;
  } = {},
): Promise<ProfileAvatarHydratorSummary> {
  const scores = backfillZeroSignalScores(intelDb);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const profiles = await hydrateMissingProjectProfiles(intelDb, {
    xFetcher: opts.xFetcher,
    limit: opts.limit ?? 25,
    concurrency: opts.concurrency ?? 4,
  });
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const pulse = await refreshActiveProjectFollowerPulse(intelDb, {
    xFetcher: opts.xFetcher,
    limit: Math.min(20, opts.limit ?? 20),
    concurrency: Math.min(3, opts.concurrency ?? 3),
    pageSize: opts.pageSize,
    onChunkYield: opts.onChunkYield,
  });
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const revived = await reviveArchivedByFollowerSurgeOnceAsync(
    intelDb,
    opts.nowMs ?? Date.now(),
    undefined,
    { pageSize: opts.revivalPageSize, onChunkYield: opts.onChunkYield },
  );
  return {
    scores_backfilled: scores.updated,
    profiles_checked: profiles.checked,
    profiles_updated: profiles.updated,
    avatars_filled: profiles.avatarsFilled,
    followers_filled: profiles.followersFilled,
    profiles_failed: profiles.failed,
    pulse_checked: pulse.checked,
    pulse_updated: pulse.updated,
    pulse_failed: pulse.failed,
    revived_handles: revived.revived_handles,
    skipped_test: Boolean(profiles.skippedTest && pulse.skippedTest),
  };
}
