import { describe, expect, it } from 'vitest';
import {
  FAST_RECALL_MS,
  FIRST_MEMORY_STATE,
  getRoutineDayBounds,
  MAX_DAILY_REVIEW_WORDS,
  planReviewBacklogRedistribution,
  resolveReviewState,
  resolveRound2State,
  sortDueReviewRows,
  toNextReviewAt,
  toReviewDateKey,
  toRoutineDateKey,
  toResultType,
  type MemoryState,
} from './review-domain';

const BASE_TIME = new Date('2026-04-15T00:00:00.000Z');

function addDays(days: number) {
  const next = new Date(BASE_TIME);
  next.setUTCDate(next.getUTCDate() + days);
  next.setUTCHours(9, 0, 0, 0);
  return next.toISOString();
}

describe('review scheduling domain', () => {
  it.each<[MemoryState, MemoryState]>([
    ['new', 'stable_recall'],
    ['fuzzy', 'slow_recall'],
    ['slow_recall', 'stable_recall'],
    ['stable_recall', 'mastered'],
    ['mastered', 'mastered'],
  ])('maps fast correct recall from %s to %s', (previous, expected) => {
    expect(resolveReviewState(previous, 'fast_correct', 3)).toBe(expected);
  });

  it.each<MemoryState>(['new', 'fuzzy', 'slow_recall', 'stable_recall', 'mastered'])(
    'never graduates a wrong or slow answer from %s, regardless of historical successes',
    (state) => {
      for (const successes of [0, 2, 3, 100]) {
        expect(resolveReviewState(state, 'wrong', successes)).toBe('fuzzy');
        expect(resolveReviewState(state, 'slow_correct', successes)).toBe('slow_recall');
      }
      expect(resolveRound2State(state, 'wrong')).toBe('fuzzy');
    },
  );

  it('requires rebuilding recall after a lapse and never graduates on slow answers', () => {
    let state = resolveReviewState('stable_recall', 'wrong', 100);
    state = resolveReviewState(state, 'fast_correct', 101);
    expect(state).toBe('slow_recall');
    state = resolveReviewState(state, 'fast_correct', 102);
    expect(state).toBe('stable_recall');
    state = resolveReviewState(state, 'slow_correct', 103);
    expect(state).toBe('slow_recall');
    expect(resolveReviewState('stable_recall', 'fast_correct', 2)).toBe('stable_recall');
  });
  it('classifies recall speed and schedules the next review from dictation outcomes', () => {
    expect(toResultType(false, 0)).toBe('wrong');
    expect(toResultType(true, FAST_RECALL_MS)).toBe('fast_correct');
    expect(toResultType(true, FAST_RECALL_MS + 1)).toBe('slow_correct');

    expect(resolveRound2State('new', 'wrong')).toBe(FIRST_MEMORY_STATE);
    expect(toNextReviewAt('fuzzy', BASE_TIME)).toBe(addDays(1));

    expect(resolveRound2State('new', 'slow_correct')).toBe('slow_recall');
    expect(toNextReviewAt('slow_recall', BASE_TIME)).toBe(addDays(3));

    expect(resolveRound2State('new', 'fast_correct')).toBe('stable_recall');
    expect(toNextReviewAt('stable_recall', BASE_TIME)).toBe(addDays(7));

    expect(resolveRound2State('fuzzy', 'fast_correct')).toBe('fuzzy');
  });

  it('graduates stable recall only after enough successful reviews', () => {
    expect(resolveReviewState('fuzzy', 'wrong', 0)).toBe('fuzzy');
    expect(resolveReviewState('stable_recall', 'wrong', 0)).toBe('fuzzy');
    expect(resolveReviewState('fuzzy', 'slow_correct', 1)).toBe('slow_recall');
    expect(resolveReviewState('stable_recall', 'slow_correct', 2)).toBe('slow_recall');
    expect(resolveReviewState('fuzzy', 'fast_correct', 1)).toBe('slow_recall');
    expect(resolveReviewState('slow_recall', 'fast_correct', 2)).toBe('stable_recall');
    expect(resolveReviewState('stable_recall', 'fast_correct', 3)).toBe('mastered');
    expect(toNextReviewAt('mastered', BASE_TIME)).toBeNull();
  });

  it('orders due reviews by due time, memory urgency, and oldest assessment', () => {
    const sorted = sortDueReviewRows([
      {
        memory_state: 'stable_recall',
        next_review_at: '2026-04-15T08:00:00.000Z',
        last_assessed_at: '2026-04-14T12:00:00.000Z',
        id: 'stable-late',
      },
      {
        memory_state: 'slow_recall',
        next_review_at: '2026-04-15T08:00:00.000Z',
        last_assessed_at: '2026-04-14T08:00:00.000Z',
        id: 'slow',
      },
      {
        memory_state: 'fuzzy',
        next_review_at: '2026-04-15T08:00:00.000Z',
        last_assessed_at: '2026-04-14T09:00:00.000Z',
        id: 'fuzzy',
      },
      {
        memory_state: 'stable_recall',
        next_review_at: '2026-04-14T08:00:00.000Z',
        last_assessed_at: '2026-04-14T07:00:00.000Z',
        id: 'oldest-due',
      },
      {
        memory_state: 'stable_recall',
        next_review_at: '2026-04-15T08:00:00.000Z',
        last_assessed_at: '2026-04-14T06:00:00.000Z',
        id: 'stable-early',
      },
    ]);

    expect(sorted.map((item) => item.id)).toEqual(['oldest-due', 'fuzzy', 'slow', 'stable-early', 'stable-late']);
  });

  it('keeps today within the daily review cap and spreads excess backlog forward', () => {
    const overdueRows = Array.from(
      { length: 250 },
      (_, index) =>
        ({
          vocabulary_item_id: `word-${index}`,
          memory_state: index % 3 === 0 ? 'fuzzy' : index % 3 === 1 ? 'slow_recall' : 'stable_recall',
          next_review_at: '2026-04-10T08:00:00.000Z',
          last_assessed_at: `2026-04-09T${String(index % 24).padStart(2, '0')}:00:00.000Z`,
        }) as const,
    );

    const backlogPlan = planReviewBacklogRedistribution(overdueRows, [], {
      now: BASE_TIME,
      timeZone: 'UTC',
    });

    expect(backlogPlan.activeRows).toHaveLength(MAX_DAILY_REVIEW_WORDS);
    expect(backlogPlan.rescheduledRows).toHaveLength(150);
    expect(backlogPlan.updates).toHaveLength(150);

    const rescheduledCounts = backlogPlan.updates.reduce((counts, update) => {
      const dateKey = toReviewDateKey(new Date(update.nextReviewAt), 'UTC');
      counts.set(dateKey, (counts.get(dateKey) ?? 0) + 1);
      return counts;
    }, new Map<string, number>());

    expect(rescheduledCounts.get('2026-04-16')).toBe(MAX_DAILY_REVIEW_WORDS);
    expect(rescheduledCounts.get('2026-04-17')).toBe(50);
  });
});

describe('9 AM calendar scheduling', () => {
  it.each(['2026-09-23T00:15:00Z', '2026-09-23T09:00:27Z', '2026-09-23T15:59:00Z'])(
    'uses the next local morning regardless of study time %s',
    (instant) => {
      expect(toNextReviewAt('fuzzy', new Date(instant), 'Asia/Singapore')).toBe('2026-09-24T01:00:00.000Z');
    },
  );
  it('uses the local date across the UTC date boundary', () => {
    expect(toNextReviewAt('fuzzy', new Date('2026-09-23T18:00:00Z'), 'Asia/Singapore')).toBe(
      '2026-09-25T01:00:00.000Z',
    );
  });
  it('keeps 9 AM across daylight saving changes and month boundaries', () => {
    expect(toNextReviewAt('fuzzy', new Date('2027-03-13T20:00:00Z'), 'America/New_York')).toBe(
      '2027-03-14T13:00:00.000Z',
    );
    expect(toNextReviewAt('fuzzy', new Date('2026-10-31T20:00:00Z'), 'America/New_York')).toBe(
      '2026-11-01T14:00:00.000Z',
    );
    expect(toNextReviewAt('slow_recall', new Date('2026-12-30T09:00:00Z'), 'Asia/Singapore')).toBe(
      '2027-01-02T01:00:00.000Z',
    );
  });
});

it('uses the same local 05:00 boundary across a 23-hour DST routine day', () => {
  const zone = 'America/New_York';
  const bounds = getRoutineDayBounds('2027-03-13', zone);
  expect(bounds).toEqual({ start: '2027-03-13T10:00:00.000Z', end: '2027-03-14T09:00:00.000Z' });
  expect(toRoutineDateKey(new Date('2027-03-14T08:59:59Z'), zone)).toBe('2027-03-13');
  expect(toRoutineDateKey(new Date(bounds.end), zone)).toBe('2027-03-14');
});
