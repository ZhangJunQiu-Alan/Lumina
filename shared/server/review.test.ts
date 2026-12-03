import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  markVocabularyMastered,
  markVocabularyUnknown,
  recordReviewAttempt,
  redistributeDueReviewBacklog,
} from './review';
import { cleanupSavedLibrary } from './savedLibraryCleanup';

const db = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  state: {} as Record<string, unknown>,
  events: [] as Record<string, unknown>[],
  writes: vi.fn(),
  insertEvent: vi.fn(),
  writeStats: vi.fn(),
  beforeStatsUpdate: vi.fn(),
  groupOwner: 'user1',
  timeZone: 'Asia/Singapore',
  stats: new Map<string, Record<string, unknown>>(),
  statsWindows: [] as [string, string][],
}));
vi.mock('./supabase.ts', () => ({ supabaseAdmin: db }));

const now = Date.parse('2026-09-16T08:00:00Z');
const attempt = {
  userId: 'user1',
  vocabularyItemId: 'word1',
  learningGroupId: 'group1',
  source: 'review' as const,
  wasCorrect: false,
  elapsedMs: 2000,
  timestamp: now,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.events = [];
  db.stats.clear();
  db.statsWindows = [];
  db.groupOwner = 'user1';
  db.timeZone = 'Asia/Singapore';
  db.beforeStatsUpdate.mockReset();
  db.insertEvent.mockReset().mockImplementation(async (event: Record<string, unknown>) => {
    db.events.push(event);
    return { error: null };
  });
  db.writeStats.mockReset().mockImplementation(async (value: Record<string, unknown>) => {
    db.stats.set(String(value.date_key), value);
    return { error: null, data: [value] };
  });
  db.state = {
    user_id: 'user1',
    vocabulary_item_id: 'word1',
    memory_state: 'stable_recall',
    review_count: 12,
    lapse_count: 2,
    last_assessed_at: '2026-09-15T08:00:00Z',
    next_review_at: '2026-09-16T07:00:00Z',
    graduated_at: null,
  };
  // Default RPC mock returns function not found error to trigger fallback tests
  db.rpc.mockResolvedValue({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function record_review_attempt_atomic' },
  });
  db.from.mockImplementation((table: string) => {
    if (table === 'daily_routine_progress') {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        async maybeSingle() {
          return { data: { timezone: db.timeZone }, error: null };
        },
      };
    }
    if (table === 'learning_groups') {
      const filters: Record<string, unknown> = {};
      return {
        select() {
          return this;
        },
        eq(key: string, value: unknown) {
          filters[key] = value;
          return this;
        },
        async maybeSingle() {
          const owned = filters.id === 'group1' && filters.user_id === db.groupOwner;
          return { data: owned ? { id: 'group1' } : null, error: null };
        },
      };
    }
    if (table === 'daily_user_statistics') {
      const filters: Record<string, unknown> = {};
      let update: Record<string, unknown> | undefined;
      return {
        select() {
          if (!update) return this;
          db.beforeStatsUpdate();
          const current = db.stats.get(String(filters.date_key));
          if (!current || !Object.entries(filters).every(([key, value]) => current[key] === value)) {
            return { data: [], error: null };
          }
          return db.writeStats({ ...current, ...update });
        },
        eq(key: string, value: unknown) {
          filters[key] = value;
          return this;
        },
        async maybeSingle() {
          return { data: db.stats.get(String(filters.date_key)) ?? null, error: null };
        },
        insert: db.writeStats,
        update(value: Record<string, unknown>) {
          update = value;
          return this;
        },
      };
    }
    if (!['review_states', 'review_events'].includes(table)) throw new Error(`Unexpected access: ${table}`);
    const filters: Record<string, unknown> = {};
    let fromTime: string;
    let untilTime: string;
    return {
      select() {
        return this;
      },
      eq(key: string, value: unknown) {
        filters[key] = value;
        return this;
      },
      in() {
        return this;
      },
      gte(_key: string, value: string) {
        fromTime = value;
        return this;
      },
      lt(_key: string, value: string) {
        untilTime = value;
        return this;
      },
      order() {
        return this;
      },
      range(from: number, to: number) {
        db.statsWindows.push([fromTime, untilTime]);
        return {
          data: db.events
            .filter((event) => {
              const created = String(event.created_at);
              return event.user_id === filters.user_id && created >= fromTime && created < untilTime;
            })
            .slice(from, to + 1),
          error: null,
        };
      },
      async maybeSingle() {
        return { data: { ...db.state }, error: null };
      },
      async upsert(value: Record<string, unknown>) {
        db.writes(value);
        db.state = { ...db.state, ...value };
        return { error: null };
      },
      insert: db.insertEvent,
      then(resolve: (value: unknown) => void) {
        return Promise.resolve(
          resolve({
            data: db.events.filter((event) => Object.entries(filters).every(([key, value]) => event[key] === value)),
            count: db.events.length,
            error: null,
          }),
        );
      },
    };
  });
});

describe('review persistence', () => {
  it('assesses a new word from its first result without graduating it', async () => {
    db.state = { memory_state: 'new', review_count: 0, lapse_count: 0, next_review_at: null };
    const result = await recordReviewAttempt({ ...attempt, wasCorrect: true });
    expect(result).toMatchObject({
      memoryState: 'stable_recall',
      graduated: false,
      nextReviewAt: '2026-09-23T01:00:00.000Z',
    });
    expect(db.state).toMatchObject({ review_count: 1, lapse_count: 0 });
  });

  it.each(['2026-09-15T07:00:00Z', '2026-09-20T07:00:00Z', null])(
    'keeps a wrong answer due even when the old due date is %s',
    async (due) => {
      db.state.next_review_at = due;
      const result = await recordReviewAttempt(attempt);
      expect(result.memoryState).toBe('fuzzy');
      expect(result.graduated).toBe(false);
      expect(Date.parse(result.nextReviewAt!)).toBe(Math.min(due ? Date.parse(due) : now, now));
      expect(db.state).toMatchObject({ interval_days: 1, review_count: 13, lapse_count: 3, graduated_at: null });
      expect(db.events).toHaveLength(1);
      expect(db.events[0]).toMatchObject({
        was_correct: false,
        next_state: 'fuzzy',
        next_review_at: result.nextReviewAt,
      });
    },
  );

  it('downgrades slow correct recall and schedules it for three days', async () => {
    const result = await recordReviewAttempt({ ...attempt, wasCorrect: true, elapsedMs: 6001 });
    expect(result).toMatchObject({
      memoryState: 'slow_recall',
      graduated: false,
      nextReviewAt: '2026-09-19T01:00:00.000Z',
    });
    expect(db.state).toMatchObject({ review_count: 13, lapse_count: 2, interval_days: 3 });
  });

  it('graduates only a fast correct stable review with enough successes', async () => {
    expect(await recordReviewAttempt({ ...attempt, wasCorrect: true, elapsedMs: 6000 })).toMatchObject({
      memoryState: 'mastered',
      nextReviewAt: null,
      graduated: true,
    });
  });

  it('replays a synced attempt and ignores older attempts without writing again', async () => {
    const first = await recordReviewAttempt(attempt);
    expect(await recordReviewAttempt(attempt)).toEqual(first);
    expect(await recordReviewAttempt({ ...attempt, wasCorrect: true, timestamp: now - 1000 })).toMatchObject({
      ignored: true,
      memoryState: 'fuzzy',
      graduated: false,
    });
    expect(db.writes).toHaveBeenCalledOnce();
    expect(db.events).toHaveLength(1);
  });

  it.each([recordReviewAttempt, markVocabularyUnknown])(
    'repairs a missing event after a state write (%s)',
    async (record) => {
      db.insertEvent.mockResolvedValueOnce({ error: { message: 'connection dropped' } });
      await expect(record(attempt)).rejects.toThrow('review_events insert failed');
      expect(db.state.review_count).toBe(13);
      expect(await record(attempt)).not.toHaveProperty('ignored', true);
      expect(db.writes).toHaveBeenCalledOnce();
      expect(db.events).toHaveLength(1);
      expect(db.stats.get('2026-09-16')).toMatchObject({ attempt_count: 1, review_word_count: 1 });
      await record(attempt);
      expect(db.events).toHaveLength(1);
      expect(db.writeStats).toHaveBeenCalledTimes(1);
    },
  );

  it.each([recordReviewAttempt, markVocabularyUnknown])('drops missing and foreign group IDs (%s)', async (record) => {
    db.groupOwner = 'another-user';
    await record(attempt);
    await record({ ...attempt, learningGroupId: 'deleted-group', timestamp: now + 1000 });
    expect(db.events.map((event) => event.learning_group_id)).toEqual([null, null]);
    expect(db.rpc.mock.calls.map(([, params]) => params.p_learning_group_id)).toEqual([null, null]);
  });

  it('retries without the group if it is deleted after the ownership lookup', async () => {
    db.insertEvent.mockResolvedValueOnce({ error: { code: '23503', message: 'missing group' } });
    await recordReviewAttempt(attempt);
    expect(db.insertEvent.mock.calls.map(([event]) => event.learning_group_id)).toEqual(['group1', null]);
    expect(db.events).toHaveLength(1);
  });

  it('surfaces a failed stats write and repairs it on same-timestamp replay', async () => {
    db.writeStats.mockResolvedValueOnce({ error: { message: 'write unavailable' } });
    await expect(recordReviewAttempt(attempt)).rejects.toThrow('daily_user_statistics insert failed');
    expect(db.events).toHaveLength(1);
    await recordReviewAttempt(attempt);
    expect(db.events).toHaveLength(1);
    expect(db.stats.get('2026-09-16')).toMatchObject({ attempt_count: 1, correct_count: 0 });
  });

  it('re-reads stats after a concurrent insert and preserves other columns', async () => {
    db.writeStats.mockImplementationOnce(async (value) => {
      db.stats.set(value.date_key, { ...value, attempt_count: 0, review_word_count: 0, learned_word_count: 4 });
      return { error: { code: '23505', message: 'row already exists' } };
    });
    await recordReviewAttempt(attempt);
    expect(db.stats.get('2026-09-16')).toMatchObject({ attempt_count: 1, review_word_count: 1, learned_word_count: 4 });
  });

  it('uses local 05:00 boundaries in Shanghai and counts each reviewed word once per routine day', async () => {
    db.timeZone = 'Asia/Shanghai';
    db.state.last_assessed_at = null;
    await recordReviewAttempt({ ...attempt, timestamp: Date.parse('2026-09-15T16:30:00Z') });
    await markVocabularyUnknown({ ...attempt, timestamp: Date.parse('2026-09-15T17:00:00Z') });
    await recordReviewAttempt({ ...attempt, timestamp: Date.parse('2026-09-15T21:00:00Z') });
    await markVocabularyUnknown({ ...attempt, timestamp: Date.parse('2026-09-15T23:00:00Z') });

    expect(db.statsWindows).toEqual([
      ['2026-09-14T21:00:00.000Z', '2026-09-15T21:00:00.000Z'],
      ['2026-09-14T21:00:00.000Z', '2026-09-15T21:00:00.000Z'],
      ['2026-09-15T21:00:00.000Z', '2026-09-16T21:00:00.000Z'],
      ['2026-09-15T21:00:00.000Z', '2026-09-16T21:00:00.000Z'],
    ]);
    expect([...db.stats.values()].map((stat) => [stat.date_key, stat.attempt_count, stat.review_word_count])).toEqual([
      ['2026-09-15', 2, 1],
      ['2026-09-16', 2, 1],
    ]);
    expect(db.rpc.mock.calls.map(([, params]) => params.p_routine_date)).toEqual([
      '2026-09-15',
      '2026-09-15',
      '2026-09-16',
      '2026-09-16',
    ]);
  });

  it.each(['round2', 'round3'] as const)(
    'does not postpone an already due word after wrong %s practice',
    async (source) => {
      const oldDue = db.state.next_review_at;
      const result = await recordReviewAttempt({ ...attempt, source });
      expect(result.memoryState).toBe('fuzzy');
      expect(Date.parse(result.nextReviewAt!)).toBe(Date.parse(oldDue as string));
      expect(result.graduated).toBe(false);
    },
  );

  it('keeps a manually marked unknown word due', async () => {
    db.state.next_review_at = '2026-09-20T08:00:00Z';
    const result = await markVocabularyUnknown(attempt);
    expect(result).toMatchObject({ memoryState: 'fuzzy', graduated: false, nextReviewAt: new Date(now).toISOString() });
  });

  it('marking mastered changes review state without accessing bookmarks or learning groups', async () => {
    await markVocabularyMastered(attempt);
    expect(db.state.memory_state).toBe('mastered');
    expect(db.from.mock.calls.map(([table]) => table)).toEqual(['review_states', 'review_states', 'review_events']);
  });

  it('calls record_review_attempt_atomic RPC and returns its response when available', async () => {
    db.rpc.mockResolvedValueOnce({
      data: {
        success: true,
        memory_state: 'slow_recall',
        next_review_at: '2026-09-19T01:00:00.000Z',
        graduated: false,
        transition: {
          from: 'fuzzy',
          to: 'slow_recall',
          source: 'review',
          result: 'slow_correct',
          graduated: false,
          nextReviewAt: '2026-09-19T01:00:00.000Z',
        },
      },
      error: null,
    });

    const result = await recordReviewAttempt({ ...attempt, wasCorrect: true, elapsedMs: 3000 });
    expect(db.rpc).toHaveBeenCalledWith(
      'record_review_attempt_atomic',
      expect.objectContaining({
        p_user_id: 'user1',
        p_vocabulary_item_id: 'word1',
        p_source: 'review',
        p_was_correct: true,
      }),
    );
    expect(result).toMatchObject({
      memoryState: 'slow_recall',
      nextReviewAt: '2026-09-19T01:00:00.000Z',
      graduated: false,
    });
  });

  it('does not overwrite stats changed by a concurrent writer', async () => {
    await recordReviewAttempt(attempt);
    db.beforeStatsUpdate.mockImplementationOnce(() => {
      const stat = db.stats.get('2026-09-16')!;
      db.stats.set('2026-09-16', { ...stat, attempt_count: 2, correct_count: 1 });
    });

    await recordReviewAttempt({ ...attempt, timestamp: now + 1000, wasCorrect: true });
    expect(db.writeStats).toHaveBeenCalledTimes(1);
    expect(db.stats.get('2026-09-16')).toMatchObject({ attempt_count: 2, correct_count: 1, review_word_count: 1 });
  });
});

describe('review backlog redistribution', () => {
  it('uses due rows and future day capacity from subsequent pages', async () => {
    const due = Array.from({ length: 1001 }, (_, index) => ({
      vocabulary_item_id: `word-${String(index).padStart(4, '0')}`,
      memory_state: 'fuzzy',
      next_review_at: '2026-09-15T09:00:00.000Z',
      last_assessed_at: '2026-09-14T09:00:00.000Z',
    }));
    const future = Array.from({ length: 1001 }, (_, index) => ({
      next_review_at: index < 901 ? '2026-10-16T09:00:00.000Z' : '2026-09-17T09:00:00.000Z',
    }));
    const ranges = vi.fn();
    const writes = new Map<string, string[]>();
    db.from.mockImplementation(() => {
      let rows: typeof due | typeof future;
      let nextReviewAt: string;
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        not() {
          return this;
        },
        neq() {
          return this;
        },
        lte() {
          rows = due;
          return this;
        },
        gt() {
          rows = future;
          return this;
        },
        order() {
          return this;
        },
        async range(from: number, to: number) {
          ranges(from, to);
          return { data: rows.slice(from, to + 1), error: null };
        },
        update(value: { next_review_at: string }) {
          nextReviewAt = value.next_review_at;
          return this;
        },
        async in(_key: string, ids: string[]) {
          writes.set(nextReviewAt, ids);
          return { error: null };
        },
      };
    });

    expect(await redistributeDueReviewBacklog('user1', { now: new Date(now), timeZone: 'UTC' })).toEqual({
      activeDueCount: 100,
      rescheduledCount: 901,
    });
    expect(ranges.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
      [0, 999],
      [1000, 1999],
    ]);
    expect(writes.has('2026-09-17T09:00:00.000Z')).toBe(false);
    expect([...writes.values()].flat()).toContain('word-1000');
  });
});

describe('retired saved-library cleanup', () => {
  it.each([true, false])('does not read or mutate any user data (apply=%s)', async (apply) => {
    const before = { ...db.state };
    for (let visit = 0; visit < 3; visit += 1) {
      expect(await cleanupSavedLibrary({ apply, userId: 'user1' })).toMatchObject({
        retired: true,
        deletedCustomGroups: 0,
        removedSavedWords: 0,
        createdReviewStates: 0,
      });
    }
    expect(db.from).not.toHaveBeenCalled();
    expect(db.state).toEqual(before);
  });
});
