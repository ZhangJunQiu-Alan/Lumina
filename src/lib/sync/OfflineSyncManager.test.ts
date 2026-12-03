import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ userId: 'alice' }));
vi.mock('../supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: state.userId } } } }) } },
}));

import {
  clearDeadLetters,
  deadLetterJobs,
  enqueueSync,
  flushSyncQueue,
  pendingJobs,
  registerSyncHandler,
  retryDeadLetters,
} from './OfflineSyncManager';

beforeEach(() => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  state.userId = 'alice';
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('OfflineSyncManager: Poison Pill Isolation & Resilience', () => {
  it('isolates 400 Bad Request poison pill to Dead Letter Queue without blocking subsequent jobs', async () => {
    const executed: string[] = [];

    registerSyncHandler('item', async (payload: unknown) => {
      const p = payload as { name: string; fail?: boolean };
      if (p.fail) {
        const error = new Error('Invalid parameter: malformed ID');
        (error as { status?: number }).status = 400;
        throw error;
      }
      executed.push(p.name);
    });

    // Enqueue 3 jobs: Job 1 (normal), Job 2 (poison pill 400), Job 3 (normal)
    enqueueSync('alice', 'job-1', 'item', { name: 'first' });
    enqueueSync('alice', 'job-2', 'item', { name: 'poison-pill', fail: true });
    enqueueSync('alice', 'job-3', 'item', { name: 'third' });

    expect(pendingJobs('alice')).toHaveLength(3);

    await flushSyncQueue('alice');

    // Job 1 and Job 3 must succeed!
    expect(executed).toEqual(['first', 'third']);

    // Pending jobs must now be 0! The queue was completely unblocked!
    expect(pendingJobs('alice')).toHaveLength(0);

    // Job 2 must be safely preserved in Dead Letter Queue
    const deadLetters = deadLetterJobs('alice');
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0].id).toBe('job-2');
    expect(deadLetters[0].fatalReason).toContain('HTTP 400');
  });

  it('backs off on transient 500 errors and only dead-letters after many failures', async () => {
    let attempts = 0;
    registerSyncHandler('flaky', async () => {
      attempts += 1;
      const error = new Error('Internal Server Error');
      (error as { status?: number }).status = 500;
      throw error;
    });

    enqueueSync('alice', 'flaky-job', 'flaky', { attempt: 1 });

    await flushSyncQueue('alice');
    expect(attempts).toBe(1);
    expect(pendingJobs('alice')[0].retryCount).toBe(1);

    // Automatic flushes respect the backoff instead of burning retries.
    await flushSyncQueue('alice');
    await flushSyncQueue('alice');
    expect(attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(1100);
    expect(attempts).toBe(2);
    expect(deadLetterJobs('alice')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(attempts).toBe(20);
    expect(pendingJobs('alice')).toHaveLength(0);
    const deadLetters = deadLetterJobs('alice');
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0].fatalReason).toContain('Exceeded max retry');
  });

  it('treats an expired session (401) as transient', async () => {
    registerSyncHandler('auth-expired', async () => {
      const error = new Error('Unauthorized');
      (error as { status?: number }).status = 401;
      throw error;
    });
    enqueueSync('alice', 'auth-job', 'auth-expired', {});
    await flushSyncQueue('alice');
    expect(pendingJobs('alice')).toHaveLength(1);
    expect(deadLetterJobs('alice')).toHaveLength(0);
  });

  it('keeps FIFO order: a later job does not overtake one that is backing off', async () => {
    const executed: string[] = [];
    let failFirst = true;
    registerSyncHandler('ordered', async (payload: unknown) => {
      const name = (payload as { name: string }).name;
      if (name === 'first' && failFirst) {
        failFirst = false;
        throw Object.assign(new Error('Bad Gateway'), { status: 502 });
      }
      executed.push(name);
    });
    enqueueSync('alice', 'a', 'ordered', { name: 'first' });
    enqueueSync('alice', 'b', 'ordered', { name: 'second' });

    await flushSyncQueue('alice');
    expect(executed).toEqual([]);
    await vi.advanceTimersByTimeAsync(1100);
    expect(executed).toEqual(['first', 'second']);
  });

  it('manual retry ignores the backoff', async () => {
    let attempts = 0;
    registerSyncHandler('manual', async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('Service Unavailable'), { status: 503 });
    });
    enqueueSync('alice', 'manual-job', 'manual', {});
    await flushSyncQueue('alice');
    await flushSyncQueue('alice', { ignoreBackoff: true });
    expect(attempts).toBe(2);
    expect(pendingJobs('alice')).toHaveLength(0);
  });

  it('manual retry also retries a backing-off job behind one that succeeds', async () => {
    const executed: string[] = [];
    let failSecond = true;
    registerSyncHandler('pair', async (payload: unknown) => {
      const name = (payload as { name: string }).name;
      if (name === 'second' && failSecond) {
        failSecond = false;
        throw Object.assign(new Error('Service Unavailable'), { status: 503 });
      }
      executed.push(name);
    });
    enqueueSync('alice', 'p2', 'pair', { name: 'second' });
    await flushSyncQueue('alice');
    enqueueSync('alice', 'p1', 'pair', { name: 'first' });
    const queue = pendingJobs('alice');
    localStorage.setItem('lumina.sync.unified.v1.alice', JSON.stringify([queue[1], queue[0]]));

    await flushSyncQueue('alice', { ignoreBackoff: true });
    expect(executed).toEqual(['first', 'second']);
    expect(pendingJobs('alice')).toHaveLength(0);
  });

  it('restores dead letters ahead of jobs enqueued after them', async () => {
    const seen: string[] = [];
    let reject = true;
    registerSyncHandler('ordered-dead', async (payload: unknown) => {
      const name = (payload as { name: string }).name;
      if (reject && name === 'complete') throw Object.assign(new Error('Bad Request'), { status: 400 });
      seen.push(name);
    });
    enqueueSync('alice', 'session:g1', 'ordered-dead', { name: 'complete' });
    await flushSyncQueue('alice');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    vi.setSystemTime(Date.now() + 1000);
    enqueueSync('alice', 'session-after-complete:g1', 'ordered-dead', { name: 'after' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    reject = false;
    retryDeadLetters('alice');
    await vi.runOnlyPendingTimersAsync();
    expect(seen).toEqual(['complete', 'after']);
  });

  it('does not count a failure that happened because the device went offline', async () => {
    registerSyncHandler('drops-offline', async () => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      throw new Error('Failed to fetch');
    });
    enqueueSync('alice', 'offline-fail', 'drops-offline', {});
    await flushSyncQueue('alice');
    expect(pendingJobs('alice')[0].retryCount).toBe(0);
  });

  it('retrying dead letters keeps a newer pending job with the same id', async () => {
    const seen: string[] = [];
    let reject = true;
    registerSyncHandler('snapshot', async (payload: unknown) => {
      if (reject) throw Object.assign(new Error('Bad Request'), { status: 400 });
      seen.push((payload as { v: string }).v);
    });
    enqueueSync('alice', 'session:g1', 'snapshot', { v: 'old' });
    await flushSyncQueue('alice');
    expect(deadLetterJobs('alice')).toHaveLength(1);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    enqueueSync('alice', 'session:g1', 'snapshot', { v: 'new' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    reject = false;
    retryDeadLetters('alice');
    await vi.runOnlyPendingTimersAsync();
    await flushSyncQueue('alice');

    expect(seen).toEqual(['new']);
    expect(deadLetterJobs('alice')).toHaveLength(0);
  });

  it('announces newly registered handlers so a waiting queue can flush', async () => {
    const listener = vi.fn();
    window.addEventListener('lumina:sync-handlers-changed', listener);
    registerSyncHandler('late-a', async () => undefined);
    registerSyncHandler('late-b', async () => undefined);
    await Promise.resolve();
    window.removeEventListener('lumina:sync-handlers-changed', listener);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not burn retry count when offline', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false });

    const handler = vi.fn();
    registerSyncHandler('offline-kind', handler);
    enqueueSync('alice', 'offline-job', 'offline-kind', { data: 123 });

    await flushSyncQueue('alice');
    expect(handler).not.toHaveBeenCalled();

    const jobs = pendingJobs('alice');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].retryCount).toBe(0);
    expect(deadLetterJobs('alice')).toHaveLength(0);
  });

  it('migrates legacy lumina.sync.v1 but leaves the live attempt buffer key alone', async () => {
    localStorage.setItem(
      'lumina.sync.v1.alice',
      JSON.stringify([{ id: 'legacy-sync-1', kind: 'legacy-kind', revision: 'rev-1', payload: { ok: true } }]),
    );
    const attempts = JSON.stringify([
      { vocabularyItemId: 'vocab-old', source: 'review', wasCorrect: true, elapsedMs: 100 },
    ]);
    localStorage.setItem('lumina.attempt-queue.v2.alice', attempts);

    const jobs = pendingJobs('alice');
    expect(jobs.map((j) => j.id)).toEqual(['legacy-sync-1']);
    expect(localStorage.getItem('lumina.sync.v1.alice')).toBeNull();
    expect(localStorage.getItem('lumina.attempt-queue.v2.alice')).toBe(attempts);
  });

  it('supports dead letter retry and clear operations', async () => {
    const executed: string[] = [];
    registerSyncHandler('retryable', async (payload: unknown) => {
      executed.push((payload as { name: string }).name);
    });

    registerSyncHandler('failing', async () => {
      const err = new Error('HTTP 400 Bad Request');
      (err as { status?: number }).status = 400;
      throw err;
    });

    enqueueSync('alice', 'bad-job', 'failing', { name: 'repaired-later' });
    await flushSyncQueue('alice');

    expect(deadLetterJobs('alice')).toHaveLength(1);

    // Now repair handler
    registerSyncHandler('failing', async (payload: unknown) => {
      executed.push((payload as { name: string }).name);
    });

    retryDeadLetters('alice');
    expect(deadLetterJobs('alice')).toHaveLength(0);

    await flushSyncQueue('alice');
    expect(executed).toEqual(['repaired-later']);
    expect(pendingJobs('alice')).toHaveLength(0);

    // Clear operation test
    enqueueSync('alice', 'another-bad', 'never', {});
    clearDeadLetters('alice');
    expect(deadLetterJobs('alice')).toHaveLength(0);
  });
});
