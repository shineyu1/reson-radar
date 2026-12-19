/**
 * Layer B Head-Launchpad Structural Probe Patrol (`<= 160L`).
 * Executes real public structural probes with 0-Token diff, silent baseline init,
 * unsupported (404/403/405) isolation, and preserves `founder_tweets` metadata in `probe_snapshots_json`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { LAUNCHPAD_WATCHLIST, type LaunchpadWatchlistEntry } from '@reson/core';
import { LaunchpadEvidenceLedger } from './evidence-ledger.js';
import { LaunchpadRadarStore } from './launchpad-db.js';
import {
  ingestLaunchpadModeCandidate,
  type ModeEventConfirmFn,
} from './noise-funnel.js';
import {
  diffProbeSnapshot,
  executeLaunchpadProbe,
  isMeaningfulProbeModeLabel,
  mapProbeKindToSourceChannel,
  type StoredProbeSnapshot,
} from './head-probes.js';

export interface HeadProbePatrolOptions {
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  watchlist?: ReadonlyArray<LaunchpadWatchlistEntry>;
  confirmFn?: ModeEventConfirmFn;
}

export interface HeadProbePatrolResult {
  launchpads_checked: number;
  probes_run: number;
  baselines_initialized: number;
  events_created: number;
  events_deduplicated: number;
  probe_errors: Array<{ launchpad_id: string; probe_key: string; error: string }>;
}

function parseSnapshotsObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function runLaunchpadHeadProbePatrolOnce(
  opts: HeadProbePatrolOptions,
): Promise<HeadProbePatrolResult> {
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const store = new LaunchpadRadarStore(opts.intelDb);
  const watchlist = (opts.watchlist ?? LAUNCHPAD_WATCHLIST).filter((lp) => lp.probes.length > 0);
  const fetchFn = opts.fetchFn ?? globalThis.fetch;

  const result: HeadProbePatrolResult = {
    launchpads_checked: 0,
    probes_run: 0,
    baselines_initialized: 0,
    events_created: 0,
    events_deduplicated: 0,
    probe_errors: [],
  };

  for (const lp of watchlist) {
    result.launchpads_checked += 1;
    const prevState = store.getWatchState(lp.id);
    const snapshots = parseSnapshotsObject(prevState.probe_snapshots_json);
    let probeHistory: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(prevState.probe_history_json || '[]');
      if (Array.isArray(parsed)) probeHistory = parsed.slice(0, 29);
    } catch { /* ignore */ }
    let lpHadSuccess = false;
    let lpHadHardError = false;
    let lpLastError = '';

    for (const probe of lp.probes) {
      result.probes_run += 1;
      const probeRes = await executeLaunchpadProbe(probe, fetchFn);
      const prevSnap = snapshots[probe.key] as StoredProbeSnapshot | undefined;

      if (!probeRes.ok) {
        if (probeRes.unsupported) {
          snapshots[probe.key] = {
            hash: prevSnap?.hash || '',
            items: prevSnap?.items || [],
            last_checked_at: nowIso,
            status: 'unsupported',
            last_error: probeRes.error || 'unsupported',
          };
          continue;
        }
        lpHadHardError = true;
        lpLastError = `${probe.key}: ${probeRes.error || 'failed'}`;
        result.probe_errors.push({
          launchpad_id: lp.id,
          probe_key: probe.key,
          error: probeRes.error || 'failed',
        });
        snapshots[probe.key] = {
          hash: prevSnap?.hash || '',
          items: prevSnap?.items || [],
          last_checked_at: nowIso,
          status: 'degraded',
          last_error: probeRes.error || 'failed',
        };
        continue;
      }

      lpHadSuccess = true;
      const prevItems = prevSnap && prevSnap.hash ? prevSnap.items : null;
      const diff = diffProbeSnapshot(prevItems, probeRes.items);

      snapshots[probe.key] = {
        hash: probeRes.snapshotHash,
        items: probeRes.items,
        last_checked_at: nowIso,
        status: 'ok',
        last_error: '',
      };

      if (diff.isBaseline) {
        result.baselines_initialized += 1;
        probeHistory.unshift({
          probe_key: probe.key,
          received_at: nowIso,
          snapshot_hash: probeRes.snapshotHash,
          item_count: probeRes.items.length,
          kind: 'baseline',
          added: [],
          unlocked: [],
        });
        continue;
      }

      if (diff.changes.length > 0) {
        const addedLabels = diff.changes.filter((c) => c.changeKind === 'added').map((c) => c.item.label);
        const unlockedLabels = diff.changes.filter((c) => c.changeKind === 'unlocked').map((c) => c.item.label);
        probeHistory.unshift({
          probe_key: probe.key,
          received_at: nowIso,
          snapshot_hash: probeRes.snapshotHash,
          item_count: probeRes.items.length,
          kind: 'diff',
          added: addedLabels,
          unlocked: unlockedLabels,
        });
        try {
          new LaunchpadEvidenceLedger(opts.intelDb).recordIfNew({
            canonical_id: lp.id,
            handle: lp.x_handle,
            chain: lp.chains[0] || 'multi',
            node_type: 'probe_diff',
            occurred_at: '', // Probe directory diff has no upstream publish timestamp — do NOT fabricate
            received_at: nowIso,
            source_channel: mapProbeKindToSourceChannel(probe.kind),
            source_url: probe.url,
            summary_zh: `${lp.name}（${probe.label}）目录变更：新增 ${addedLabels.length} 项、解锁 ${unlockedLabels.length} 项`,
            meta: { probe_key: probe.key, snapshot_hash: probeRes.snapshotHash, added: addedLabels, unlocked: unlockedLabels },
            dedup_key: `probe_diff:${lp.id}:${probe.key}:${probeRes.snapshotHash}`,
            nowIso,
          });
        } catch { /* optional ledger */ }
      }

      const sourceChannel = mapProbeKindToSourceChannel(probe.kind);
      for (const change of diff.changes) {
        if (!isMeaningfulProbeModeLabel(change.item.label)) continue;
        const isUnlock = change.changeKind === 'unlocked';
        const summaryZh = isUnlock
          ? `${lp.name}（${probe.label}）检测到模式「${change.item.label}」状态解锁（${change.prevStatus} -> ${change.nextStatus}）`
          : `${lp.name}（${probe.label}）检测到新增可用模式/模板「${change.item.label}」`;
        const rawText = isUnlock
          ? `[${probe.key}] ${change.item.label} status ${change.prevStatus} -> ${change.nextStatus}`
          : `[${probe.key}] new structural mode: ${change.item.label}`;

        const ingested = await ingestLaunchpadModeCandidate(
          opts.intelDb,
          {
            launchpad: lp,
            sourceChannel,
            rawText,
            sourceUrl: change.item.url || probe.url,
            heuristicModeName: change.item.label,
            heuristicStage: 'live',
            heuristicSummaryZh: summaryZh,
            publishedAtIso: '', // Probe diff knows receipt time only, not upstream publish time
            occurredAtIso: '',
          },
          { nowMs, confirmFn: opts.confirmFn },
        );

        if (ingested.inserted) result.events_created += 1;
        else if (ingested.deduplicated) result.events_deduplicated += 1;
      }
    }

    const nextHealthStatus = lpHadSuccess
      ? 'ok'
      : prevState.health_status === 'rate_limited'
        ? 'rate_limited'
        : lpHadHardError && prevState.health_status !== 'ok'
          ? 'degraded'
          : prevState.health_status === 'degraded' && !lpHadHardError
            ? 'ok'
            : prevState.health_status;

    store.upsertWatchState({
      launchpad_id: lp.id,
      last_probe_polled_at: nowIso,
      probe_snapshots_json: JSON.stringify(snapshots),
      probe_history_json: JSON.stringify(probeHistory.slice(0, 30)),
      health_status: nextHealthStatus,
      ...(lpHadSuccess ? { last_success_at: nowIso, is_stale: 0 } : {}),
      last_error: lpHadSuccess || !lpHadHardError ? '' : lpLastError,
      updated_at: nowIso,
    });
  }

  return result;
}
