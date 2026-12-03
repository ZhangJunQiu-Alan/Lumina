import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  auth: null as null | ((event: string, session: { user: { id: string } } | null) => void),
  submit: vi.fn(),
}));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (listener: typeof state.auth) => {
        state.auth = listener;
      },
      getSession: async () => ({ data: { session: { user: { id: 'alice' } } } }),
    },
  },
}));
vi.mock('./reviewApi', () => ({ submitBatchReviewAttempts: state.submit }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  state.submit.mockReset();
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const answer = { vocabularyItemId: 'word', source: 'review' as const, wasCorrect: true, elapsedMs: 42 };
const signIn = (id: string) => state.auth?.('SIGNED_IN', { user: { id } });

it('keeps offline answers on disk and restores them only for their owner', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  signIn('alice');
  await attemptBuffer.pushAttempt(answer);
  await attemptBuffer.flush();
  expect(state.submit).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('lumina.attempt-queue.v2.alice')!)[0]).toMatchObject(answer);
  signIn('bob');
  expect(attemptBuffer.getPendingCount()).toBe(0);
  await attemptBuffer.pushAttempt({ ...answer, vocabularyItemId: 'bob-word' });
  signIn('alice');
  expect(attemptBuffer.getPendingCount()).toBe(1);
  await attemptBuffer.flush();
  Object.defineProperty(navigator, 'onLine', { value: true });
  state.submit.mockResolvedValue([{ ignored: false }]);
  await attemptBuffer.flush();
  expect(state.submit).toHaveBeenCalledWith([expect.objectContaining(answer)], 'alice');
  expect(attemptBuffer.getPendingCount()).toBe(0);
  expect(JSON.parse(localStorage.getItem('lumina.attempt-queue.v2.bob')!)).toHaveLength(1);
});

it('keeps unsent answers in the buffer when the sync status counts pending jobs', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  const { pendingJobs } = await import('./sync/OfflineSyncManager');
  signIn('alice');
  await attemptBuffer.pushAttempt(answer);
  await attemptBuffer.pushAttempt({ ...answer, vocabularyItemId: 'word-2' });
  expect(pendingJobs('alice')).toEqual([]);
  expect(JSON.parse(localStorage.getItem('lumina.attempt-queue.v2.alice')!)).toHaveLength(2);
});

it('drains attempts stranded in the unified sync queue once, without duplicates', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  const { flushSyncQueue, pendingJobs } = await import('./sync/OfflineSyncManager');
  const a = { ...answer, clientAttemptId: 'a', timestamp: 1 };
  const b = { ...answer, vocabularyItemId: 'word-2', clientAttemptId: 'b', timestamp: 2 };
  const job = (id: string, payload: unknown[]) => ({
    id,
    kind: 'batch_review_attempts',
    revision: id,
    userId: 'alice',
    payload,
    createdAt: 0,
    retryCount: 0,
    maxRetries: 3,
    nextRetryAt: 0,
  });
  localStorage.setItem('lumina.sync.unified.v1.alice', JSON.stringify([job('j1', [a]), job('j2', [b, a])]));
  Object.defineProperty(navigator, 'onLine', { value: true });
  state.submit.mockImplementation(async (batch: unknown[]) => batch.map(() => ({ ignored: true })));

  await flushSyncQueue('alice');
  await attemptBuffer.flush();

  expect(pendingJobs('alice')).toEqual([]);
  const sent = state.submit.mock.calls.flatMap(([batch]) => batch as { vocabularyItemId: string; timestamp: number }[]);
  expect(sent.map((item) => `${item.vocabularyItemId}@${item.timestamp}`)).toEqual(['word@1', 'word-2@2']);
  expect(attemptBuffer.getPendingCount()).toBe(0);
});

it('does not remove another account’s data when a late request finishes', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  signIn('alice');
  await attemptBuffer.pushAttempt(answer);
  Object.defineProperty(navigator, 'onLine', { value: true });
  let finish!: (value: unknown) => void;
  state.submit.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = attemptBuffer.flush();
  signIn('bob');
  await attemptBuffer.pushAttempt({ ...answer, vocabularyItemId: 'bob-word' });
  finish([{ ignored: false }]);
  await pending;
  expect(attemptBuffer.getPendingCount()).toBe(1);
  expect(JSON.parse(localStorage.getItem('lumina.attempt-queue.v2.alice')!)).toHaveLength(1);
});

it('rejects an answer when it cannot be saved rather than acknowledging it', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  signIn('alice');
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  await expect(attemptBuffer.pushAttempt(answer)).rejects.toThrow('无法保存到本机');
  expect(attemptBuffer.getPendingCount()).toBe(0);
});

it('isolates 400 Bad Request attempts to DLQ without permanently blocking subsequent answers', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  const { deadLetterJobs } = await import('./sync/OfflineSyncManager');
  signIn('alice');
  Object.defineProperty(navigator, 'onLine', { value: true });

  // Submit throws 400 on first call, then succeeds on second call
  state.submit
    .mockRejectedValueOnce(Object.assign(new Error('HTTP 400 Bad Request'), { status: 400 }))
    .mockResolvedValueOnce([{ ignored: false }]);

  // Push poisoned answer
  await attemptBuffer.pushAttempt({ ...answer, vocabularyItemId: 'poison-word' });
  expect(attemptBuffer.getPendingCount()).toBe(1);

  // Flush poisoned answer -> should isolate to DLQ and return without throwing
  await attemptBuffer.flush();

  // Pending count should be 0 (unblocked!)
  expect(attemptBuffer.getPendingCount()).toBe(0);

  // Dead letters should have the bad item
  const dlq = deadLetterJobs('alice');
  expect(dlq.length).toBeGreaterThan(0);
  expect(dlq[0].fatalReason).toContain('HTTP 400');

  // Push subsequent normal answer -> should flush and succeed immediately
  await attemptBuffer.pushAttempt({ ...answer, vocabularyItemId: 'healthy-word' });
  await attemptBuffer.flush();
  expect(attemptBuffer.getPendingCount()).toBe(0);
  expect(state.submit).toHaveBeenCalledTimes(2);
});

it('keeps answers through repeated transient failures and backs off between automatic flushes', async () => {
  const { attemptBuffer } = await import('./attemptBuffer');
  const { deadLetterJobs } = await import('./sync/OfflineSyncManager');
  signIn('alice');
  Object.defineProperty(navigator, 'onLine', { value: true });
  state.submit.mockRejectedValue(Object.assign(new Error('Bad Gateway'), { status: 502 }));
  await attemptBuffer.pushAttempt({ ...answer, timestamp: 1 } as typeof answer);
  await attemptBuffer.flush({ force: true });
  await attemptBuffer.flush();
  await attemptBuffer.flush();
  expect(state.submit).toHaveBeenCalledTimes(1);

  for (let i = 0; i < 5; i += 1) await attemptBuffer.flush({ force: true });
  expect(attemptBuffer.getPendingCount()).toBe(1);
  expect(deadLetterJobs('alice')).toHaveLength(0);

  state.submit.mockImplementation(async (batch: unknown[]) => batch.map(() => ({ ignored: false })));
  await attemptBuffer.flush({ force: true });
  expect(attemptBuffer.getPendingCount()).toBe(0);
});
