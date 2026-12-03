import { supabase } from '../supabase';
import { readLocal, writeLocal } from '../durableStorage';
import type { DeadLetterJob, SyncHandler, SyncJobError, UnifiedSyncJob } from './types';

const UNIFIED_QUEUE_PREFIX = 'lumina.sync.unified.v1.';
const DEAD_LETTER_PREFIX = 'lumina.sync.dead-letter.v1.';
const LEGACY_SYNC_PREFIX = 'lumina.sync.v1.';

// Transient failures (network, 5xx, expired session) keep retrying with backoff; only this many
// failures while online dead-letter a job, so a flaky connection never parks progress.
const DEFAULT_MAX_RETRIES = 20;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const handlers = new Map<string, SyncHandler>();
let handlerAnnouncementQueued = false;
const activeFlushes = new Map<string, Promise<void>>();
const backoffTimers = new Map<string, ReturnType<typeof setTimeout>>();

function unifiedKey(userId: string) {
  return `${UNIFIED_QUEUE_PREFIX}${userId}`;
}

function deadLetterKey(userId: string) {
  return `${DEAD_LETTER_PREFIX}${userId}`;
}

// A function call, so TypeScript does not narrow navigator.onLine across awaits.
export function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function extractErrorStatus(error: unknown): number | undefined {
  if (!error) return undefined;
  if (typeof error === 'object') {
    const candidate =
      (error as { status?: unknown; statusCode?: unknown }).status ??
      (error as { status?: unknown; statusCode?: unknown }).statusCode;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  if (error instanceof Error) {
    const match = error.message.match(/HTTP\s+(\d{3})/i) || error.message.match(/status:\s*(\d{3})/i);
    if (match) {
      const code = Number.parseInt(match[1], 10);
      if (Number.isFinite(code)) return code;
    }
  }
  return undefined;
}

export function isTransientError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  const status = extractErrorStatus(error);
  if (typeof status === 'number') {
    // 401 (expired session, refreshed on the next request), 408 and 429 are transient
    if (status === 401 || status === 408 || status === 429) return true;
    // 502, 503, 504 are transient gateway / service unavailable
    if (status === 502 || status === 503 || status === 504) return true;
    // Non-transient client errors (400 Bad Request, 401, 403, 404, 409, 422)
    if (status >= 400 && status < 500) return false;
    // 5xx server errors default to transient
    if (status >= 500) return true;
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (
      msg.includes('network') ||
      msg.includes('offline') ||
      msg.includes('fetch') ||
      msg.includes('timeout') ||
      msg.includes('connection')
    ) {
      return true;
    }
  }
  // Default to transient for unexpected network/system failures
  return true;
}

export function calculateBackoffDelayMs(retryCount: number): number {
  const baseDelay = 1000;
  const exponent = Math.min(20, Math.max(0, retryCount - 1));
  return Math.min(MAX_BACKOFF_MS, baseDelay * Math.pow(2, exponent));
}

function migrateLegacyStorageIfPresent(userId: string) {
  if (typeof window === 'undefined' || !userId) return;

  const legacySyncRaw = localStorage.getItem(`${LEGACY_SYNC_PREFIX}${userId}`);
  if (!legacySyncRaw) return;

  const currentJobs = readLocal<UnifiedSyncJob[]>(unifiedKey(userId)) ?? [];
  const nextJobs: UnifiedSyncJob[] = Array.isArray(currentJobs) ? [...currentJobs] : [];
  let changed = false;

  // lumina.attempt-queue.v2 is attemptBuffer's live key, not legacy: never migrate it here.
  if (legacySyncRaw) {
    try {
      const parsed = JSON.parse(legacySyncRaw);
      if (Array.isArray(parsed)) {
        parsed.forEach((item) => {
          if (item?.id && item.kind && item.revision) {
            if (!nextJobs.some((existing) => existing.id === item.id)) {
              nextJobs.push({
                id: item.id,
                kind: item.kind,
                revision: item.revision,
                userId,
                payload: item.payload,
                createdAt: Date.now(),
                retryCount: 0,
                maxRetries: DEFAULT_MAX_RETRIES,
                nextRetryAt: 0,
              });
              changed = true;
            }
          }
        });
      }
    } catch {
      // Ignore corrupted legacy payload
    }
    localStorage.removeItem(`${LEGACY_SYNC_PREFIX}${userId}`);
  }

  if (changed) {
    writeLocal(unifiedKey(userId), nextJobs);
    window.dispatchEvent(new Event('lumina:sync-change'));
  }
}

export function registerSyncHandler(kind: string, handler: SyncHandler) {
  handlers.set(kind, handler);
  // Handlers in lazily loaded modules register after the first flush already skipped their jobs.
  if (typeof window === 'undefined' || handlerAnnouncementQueued) return;
  handlerAnnouncementQueued = true;
  queueMicrotask(() => {
    handlerAnnouncementQueued = false;
    window.dispatchEvent(new Event('lumina:sync-handlers-changed'));
  });
}

export function pendingJobs(userId: string): UnifiedSyncJob[] {
  migrateLegacyStorageIfPresent(userId);
  const items = readLocal<UnifiedSyncJob[]>(unifiedKey(userId));
  return Array.isArray(items) ? items.filter((job) => job?.id && job.kind && job.revision) : [];
}

export function deadLetterJobs(userId: string): DeadLetterJob[] {
  const items = readLocal<DeadLetterJob[]>(deadLetterKey(userId));
  return Array.isArray(items) ? items.filter((job) => job?.id && job.kind && job.revision) : [];
}

function writePendingJobs(userId: string, jobs: UnifiedSyncJob[]) {
  writeLocal(unifiedKey(userId), jobs);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('lumina:sync-change'));
  }
}

function writeDeadLetterJobs(userId: string, jobs: DeadLetterJob[]) {
  writeLocal(deadLetterKey(userId), jobs);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('lumina:sync-change'));
    window.dispatchEvent(new Event('lumina:sync-dead-letter'));
  }
}

export function moveToDeadLetter(userId: string, job: UnifiedSyncJob, fatalReason: string): DeadLetterJob {
  const existing = deadLetterJobs(userId);
  const deadLetterItem: DeadLetterJob = {
    ...job,
    deadLetteredAt: Date.now(),
    fatalReason,
  };
  const filtered = existing.filter((item) => item.id !== job.id);
  writeDeadLetterJobs(userId, [...filtered, deadLetterItem]);

  console.warn(
    `[OfflineSyncManager] Poison pill job moved to Dead Letter Queue [${job.id}, kind: ${job.kind}]: ${fatalReason}`,
  );
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('lumina:sync-poison-pill', { detail: deadLetterItem }));
  }
  return deadLetterItem;
}

export function clearDeadLetters(userId: string) {
  writeDeadLetterJobs(userId, []);
}

export function retryDeadLetters(userId: string) {
  const deadList = deadLetterJobs(userId);
  if (deadList.length === 0) return;

  const current = pendingJobs(userId);
  // A pending job with the same id was enqueued after the failure, so it is newer: keep it.
  const pendingIds = new Set(current.map((job) => job.id));
  const restoredJobs: UnifiedSyncJob[] = deadList
    .filter((item) => !pendingIds.has(item.id))
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      revision: crypto.randomUUID(),
      userId: item.userId,
      payload: item.payload,
      createdAt: item.createdAt,
      retryCount: 0,
      maxRetries: DEFAULT_MAX_RETRIES,
      nextRetryAt: 0,
    }));

  // Restored jobs were enqueued before anything still pending for them: keep the original order.
  writePendingJobs(
    userId,
    [...current, ...restoredJobs].sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0)),
  );
  clearDeadLetters(userId);

  void flushSyncQueue(userId, { ignoreBackoff: true });
}

export interface EnqueueSyncOptions {
  maxRetries?: number;
}

export function enqueueSync<T = unknown>(
  userId: string,
  id: string,
  kind: string,
  payload: T,
  options?: EnqueueSyncOptions,
): UnifiedSyncJob<T> {
  migrateLegacyStorageIfPresent(userId);
  const job: UnifiedSyncJob<T> = {
    id,
    kind,
    payload,
    revision: crypto.randomUUID(),
    userId,
    createdAt: Date.now(),
    retryCount: 0,
    maxRetries: options?.maxRetries ?? DEFAULT_MAX_RETRIES,
    nextRetryAt: 0,
  };

  const queue = pendingJobs(userId).filter((item) => item.id !== id);
  writePendingJobs(userId, [...queue, job]);
  return job;
}

export interface FlushOptions {
  /** Retry the head job now even if it is backing off (user retry, network back online). */
  ignoreBackoff?: boolean;
}

function scheduleRetry(userId: string, delayMs: number) {
  if (typeof window === 'undefined') return;
  if (backoffTimers.has(userId)) clearTimeout(backoffTimers.get(userId)!);
  const timer = setTimeout(
    () => {
      backoffTimers.delete(userId);
      void flushSyncQueue(userId);
    },
    Math.max(100, delayMs),
  );
  backoffTimers.set(userId, timer);
}

export function flushSyncQueue(userId: string, options?: FlushOptions): Promise<void> {
  migrateLegacyStorageIfPresent(userId);
  if (activeFlushes.has(userId)) {
    return activeFlushes.get(userId)!;
  }

  const ignoreBackoff = options?.ignoreBackoff ?? false;

  const run = (async () => {
    while (navigator.onLine !== false) {
      // Strict FIFO among jobs this page can run: later jobs never overtake one that is backing off.
      const job = pendingJobs(userId).find((item) => handlers.has(item.kind));
      if (!job) return;

      const waitMs = job.nextRetryAt - Date.now();
      if (!ignoreBackoff && waitMs > 0) {
        scheduleRetry(userId, waitMs);
        return;
      }

      const handler = handlers.get(job.kind)!;
      const { data } = await supabase.auth.getSession();
      if (data.session?.user.id !== userId) return;

      try {
        await handler(job.payload, userId);

        const remaining = pendingJobs(userId).filter((item) => item.revision !== job.revision);
        writePendingJobs(userId, remaining);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('lumina:sync-job-done', { detail: { kind: job.kind } }));
        }
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        const status = extractErrorStatus(err);
        const transient = isTransientError(err);

        if (transient && isOffline()) return;

        const nextRetryCount = job.retryCount + 1;
        const maxRetries = Math.max(job.maxRetries || 0, DEFAULT_MAX_RETRIES);
        if (!transient || nextRetryCount >= maxRetries) {
          const fatalReason = !transient
            ? `Non-transient client error (HTTP ${status ?? 'unknown'}): ${errorMsg}`
            : `Exceeded max retry attempts (${maxRetries}): ${errorMsg}`;

          moveToDeadLetter(userId, job, fatalReason);
          const remaining = pendingJobs(userId).filter((item) => item.revision !== job.revision);
          writePendingJobs(userId, remaining);
          continue;
        }

        const backoffDelay = calculateBackoffDelayMs(nextRetryCount);
        const errorDetails: SyncJobError = { status, message: errorMsg, timestamp: Date.now() };
        const updatedJob: UnifiedSyncJob = {
          ...job,
          retryCount: nextRetryCount,
          nextRetryAt: Date.now() + backoffDelay,
          lastError: errorDetails,
        };
        writePendingJobs(
          userId,
          pendingJobs(userId).map((item) => (item.revision === job.revision ? updatedJob : item)),
        );
        scheduleRetry(userId, backoffDelay);
        return;
      }
    }
  })().finally(() => {
    activeFlushes.delete(userId);
  });

  activeFlushes.set(userId, run);
  return run;
}
