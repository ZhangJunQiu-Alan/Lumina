import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ pending: [] as Array<{ id: string }> }));
vi.mock('./sync/OfflineSyncManager', () => ({ pendingJobs: () => state.pending }));

import { sweepLocalStorage } from './storageHygiene';

function memoryStorage(initial: Record<string, unknown>) {
  const map = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]));
  return {
    get length() {
      return map.size;
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    map,
  };
}

const now = new Date('2026-12-03T04:00:00Z'); // 12:00 in Asia/Shanghai

beforeEach(() => {
  state.pending = [];
});

it('removes stale drafts, old home snapshots and the words of synced completed groups only', () => {
  const words = [{ id: 'w1' }];
  const storage = memoryStorage({
    'lumina.input.v1.alice.g1.round3.0.w1': { input: 'ab', showAnswer: true },
    'lumina.input.v1.alice.g1.round3.5.w5': { input: 'xy', showAnswer: false },
    'lumina.input.v1.alice.g1.round3.1.w2': { input: 'cd', showAnswer: false, savedAt: now.getTime() - 1000 },
    'lumina.input.v1.alice.g1.round3.2.w3': { input: 'ef', savedAt: now.getTime() - 3 * 24 * 3600 * 1000 },
    'lumina.input.v1.bob.g9.round3.0.w1': { input: 'zz' },
    'lumina.learning-cache.v1.alice.done': { groupTitle: 'A', words, session: null, completed: true },
    'lumina.learning-cache.v1.alice.owed': { groupTitle: 'B', words, session: null, completed: true },
    'lumina.learning-cache.v1.alice.active': { groupTitle: 'C', words, session: null },
    'lumina:home-overview:v1:alice:2026-12-02:Asia/Shanghai': {},
    'lumina:home-overview:v1:alice:2026-12-03:Asia/Shanghai': {},
  });
  state.pending = [{ id: 'session:owed' }];

  sweepLocalStorage('alice', now, storage as unknown as Storage);

  expect(Array.from(storage.map.keys()).sort()).toEqual(
    [
      'lumina.input.v1.alice.g1.round3.0.w1',
      'lumina.input.v1.alice.g1.round3.1.w2',
      'lumina.input.v1.bob.g9.round3.0.w1',
      'lumina.learning-cache.v1.alice.done',
      'lumina.learning-cache.v1.alice.owed',
      'lumina.learning-cache.v1.alice.active',
      'lumina:home-overview:v1:alice:2026-12-03:Asia/Shanghai',
    ].sort(),
  );
  expect(JSON.parse(storage.getItem('lumina.input.v1.alice.g1.round3.0.w1')!).savedAt).toBe(now.getTime());
  expect(JSON.parse(storage.getItem('lumina.learning-cache.v1.alice.done')!).words).toEqual([]);
  expect(JSON.parse(storage.getItem('lumina.learning-cache.v1.alice.owed')!).words).toEqual(words);
  expect(JSON.parse(storage.getItem('lumina.learning-cache.v1.alice.active')!).words).toEqual(words);
});

it('keeps sweeping when storage is full and a rewrite fails', () => {
  const storage = memoryStorage({
    'lumina.input.v1.alice.g1.round3.0.w1': { input: 'ab', showAnswer: true },
    'lumina.input.v1.alice.g1.round3.1.w2': { input: 'cd', savedAt: now.getTime() - 3 * 24 * 3600 * 1000 },
    'lumina:home-overview:v1:alice:2026-12-01:Asia/Shanghai': {},
  });
  storage.setItem = () => {
    throw new DOMException('full', 'QuotaExceededError');
  };
  expect(() => sweepLocalStorage('alice', now, storage as unknown as Storage)).not.toThrow();
  expect(storage.map.has('lumina.input.v1.alice.g1.round3.1.w2')).toBe(false);
  expect(storage.map.has('lumina:home-overview:v1:alice:2026-12-01:Asia/Shanghai')).toBe(false);
});
