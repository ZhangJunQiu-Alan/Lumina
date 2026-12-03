import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getHomeOverview } from './home';

const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('./supabase.ts', () => ({ supabaseAdmin: db }));
vi.mock('./review.ts', () => ({ redistributeDueReviewBacklog: vi.fn() }));

const today = new Date('2026-12-03T10:00:00Z');
function dateDaysAgo(days: number) {
  return new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

type Fixtures = {
  stats?: Array<{ date_key: string; learned_word_count: number }>;
  protectedDate?: string;
  officialWordCount?: number;
};

function mockHomeData({ stats = [], protectedDate, officialWordCount = 0 }: Fixtures = {}) {
  const statsWindows = vi.fn();
  const groupWordPages = vi.fn();
  const officialWords = Array.from({ length: officialWordCount }, (_, index) => ({
    learning_group_id: `group-${Math.floor(index / 30)}`,
    vocabulary_item_id: `word-${index}`,
  }));
  db.from.mockImplementation((table: string) => {
    let minDate = '';
    let maxDate = '9999-12-31';
    let vocabularyIds: string[] | undefined;
    function rows() {
      if (table === 'daily_user_statistics') {
        statsWindows(minDate, maxDate);
        return stats.filter(({ date_key }) => date_key >= minDate && date_key <= maxDate);
      }
      if (table === 'streak_protection_events' && protectedDate) return [{ protected_date: protectedDate }];
      if (table === 'learning_groups') {
        return Array.from({ length: Math.ceil(officialWordCount / 30) }, (_, index) => ({
          id: `group-${index}`,
          group_name: 'CET-4',
          source_type: 'system',
          library_id: 'cet4-vocab',
          status: 'completed',
          created_at: today.toISOString(),
          word_count: 30,
        }));
      }
      if (table === 'learning_group_words') return officialWords;
      if (table === 'review_states' && vocabularyIds) {
        return vocabularyIds.map((vocabulary_item_id) => ({ vocabulary_item_id }));
      }
      return [];
    }
    return {
      select() {
        return this;
      },
      eq() {
        return this;
      },
      neq() {
        return this;
      },
      not() {
        return this;
      },
      order() {
        return this;
      },
      gte(column: string, value: string) {
        if (column === 'date_key') minDate = value;
        return this;
      },
      lte(column: string, value: string) {
        if (column === 'date_key') maxDate = value;
        return this;
      },
      in(column: string, ids: string[]) {
        if (column === 'vocabulary_item_id') vocabularyIds = ids;
        return this;
      },
      async maybeSingle() {
        return { data: null, error: null };
      },
      async range(from: number, to: number) {
        if (table === 'learning_group_words') groupWordPages(from, to);
        return { data: rows().slice(from, to + 1), error: null };
      },
      then(resolve: (result: unknown) => void) {
        resolve({ data: rows().slice(0, 1000), count: 0, error: null });
      },
    };
  });
  return { statsWindows, groupWordPages };
}

describe('home overview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(today);
  });
  afterEach(() => vi.useRealTimers());

  it('continues a streak beyond 91 days through protected dates and stops at the first gap', async () => {
    const stats = Array.from({ length: 125 }, (_, index) => ({
      date_key: dateDaysAgo(index + 1),
      learned_word_count: 1,
    })).filter(({ date_key }) => ![dateDaysAgo(95), dateDaysAgo(121)].includes(date_key));
    const { statsWindows } = mockHomeData({ stats, protectedDate: dateDaysAgo(95) });
    const result = await getHomeOverview('user1', 'UTC');
    expect(result.streak).toBe(120);
    expect(statsWindows.mock.calls).toContainEqual([dateDaysAgo(179), dateDaysAgo(90)]);
    expect(statsWindows.mock.calls).not.toContainEqual([dateDaysAgo(269), dateDaysAgo(180)]);
  });

  it('includes official memory completions from later group-word pages', async () => {
    const { groupWordPages } = mockHomeData({ officialWordCount: 1001 });
    const result = await getHomeOverview('user1', 'UTC');
    expect(result.routineCard.officialLibraryOptions).toContainEqual(
      expect.objectContaining({ libraryId: 'cet4-vocab', completedMemoryWordCount: 1001 }),
    );
    expect(groupWordPages.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });
});
