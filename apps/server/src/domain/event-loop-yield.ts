/**
 * Event-Loop Yield & Batching Utilities (`<= 40L`).
 * Shared across Discover universe warming, SWR caches, and heavy scheduled jobs
 * so no synchronous SQLite batch or JS loop starves HTTP requests.
 */

export const DEFAULT_HANDLE_BATCH_SIZE = 120;

export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function chunkArray<T>(items: ReadonlyArray<T>, chunkSize: number): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}
