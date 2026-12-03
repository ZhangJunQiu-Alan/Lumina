import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLearningGroupFromSavedWords, getSavedWords, saveWordToLibrary } from './library';
import { queueFullEnrichmentForVocabularyItemId } from './vocab';

const database = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  ids: [] as string[][],
  missingId: '',
}));

vi.mock('./supabase.ts', () => ({ supabaseAdmin: database }));
vi.mock('./vocab.ts', () => ({ queueFullEnrichmentForVocabularyItemId: vi.fn() }));
vi.mock('./home.ts', () => ({ OFFICIAL_LIBRARY_TITLES: {}, OFFICIAL_LIBRARY_TOTALS: {} }));

beforeEach(() => {
  vi.clearAllMocks();
  database.ids = [];
  database.missingId = '';
  database.rpc.mockResolvedValue({ data: 'group1', error: null });
  database.from.mockImplementation((table: string) => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn(async (_column: string, ids: string[]) => {
        database.ids.push(ids);
        return {
          data: ids.filter((id) => id !== database.missingId).map((id) => ({ vocabulary_item_id: id })),
          error: null,
        };
      }),
      then: (resolve: (value: unknown) => void) => resolve({ data: [], count: 2, error: null }),
    };
    if (table === 'learning_groups') return query;
    return query;
  });
});

describe('saved vocabulary learning groups', () => {
  it.each([null, { memory_state: 'new' }])('bookmarks a new word (%j)', async (reviewState) => {
    vi.mocked(queueFullEnrichmentForVocabularyItemId).mockResolvedValue({ queued: false, reason: 'already_full' });
    const upsert = vi.fn().mockReturnValue({ select: async () => ({ data: [{ id: 'saved1' }], error: null }) });
    database.from.mockImplementation((table: string) => {
      if (table === 'review_states') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: async () => ({ data: reviewState, error: null }),
        };
      }
      if (table !== 'user_saved_words') throw new Error(`Unexpected table ${table}`);
      return { upsert };
    });
    expect(await saveWordToLibrary('user1', 'new-word')).toMatchObject({ saved: true, inserted: true });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ vocabulary_item_id: 'new-word', user_id: 'user1' }),
      expect.objectContaining({ ignoreDuplicates: true }),
    );
  });

  it.each(['fuzzy', 'slow_recall', 'stable_recall', 'mastered'])('skips a word in %s state', async (memory_state) => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: async () => ({ data: { memory_state }, error: null }),
    };
    database.from.mockReturnValue(query);
    expect(await saveWordToLibrary('user1', 'learned-word')).toMatchObject({
      saved: false,
      inserted: false,
      skippedReason: 'non_new_state',
    });
    expect(database.from.mock.calls).toEqual([['review_states']]);
    expect(query.eq.mock.calls).toEqual([
      ['user_id', 'user1'],
      ['vocabulary_item_id', 'learned-word'],
    ]);
    expect(queueFullEnrichmentForVocabularyItemId).not.toHaveBeenCalled();
  });

  it('fetches saved words and active group memberships beyond the first page', async () => {
    const savedRows = Array.from({ length: 1001 }, (_, index) => ({
      id: `saved-${index}`,
      vocabulary_item_id: `word-${index}`,
      vocabulary_items: { id: `word-${index}`, word: `test word ${index}` },
    }));
    const pages = vi.fn();
    database.from.mockImplementation((table: string) => {
      const data =
        table === 'user_saved_words'
          ? savedRows
          : table === 'learning_group_words'
            ? savedRows.map(({ vocabulary_item_id }) => ({ vocabulary_item_id }))
            : table === 'learning_groups'
              ? [{ id: 'active-group' }]
              : [];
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
        in() {
          return this;
        },
        async range(from: number, to: number) {
          pages(table, from, to);
          return { data: data.slice(from, to + 1), error: null };
        },
        then(resolve: (value: unknown) => void) {
          resolve({ data: data.slice(0, 1000), error: null });
        },
      };
    });

    const words = await getSavedWords('user1');
    expect(words).toHaveLength(1001);
    expect(words[1000]).toMatchObject({ vocabularyItemId: 'word-1000', isInActiveLearningGroup: true });
    expect(pages.mock.calls).toContainEqual(['user_saved_words', 1000, 1999]);
    expect(pages.mock.calls).toContainEqual(['learning_group_words', 1000, 1999]);
  });

  it.each([1, 7, 30, 45, 1001])('accepts %i selected words and preserves order', async (count) => {
    const ids = Array.from({ length: count }, (_, index) => `word-${index}`);
    await expect(createLearningGroupFromSavedWords('user1', ids)).resolves.toEqual({
      groupId: 'group1',
      wordCount: count,
    });
    expect(database.ids.flat()).toEqual(ids);
    expect(database.ids.every((chunk) => chunk.length <= 200)).toBe(true);
    expect(database.rpc).toHaveBeenCalledWith(
      'create_learning_group_exclusive',
      expect.objectContaining({
        p_user_id: 'user1',
        p_vocabulary_item_ids: ids,
        p_group_name: `个人词库 · 第 3 组 · ${count} 词`,
      }),
    );
  });

  it('rejects an empty selection before writing', async () => {
    await expect(createLearningGroupFromSavedWords('user1', ['', ' '])).rejects.toThrow('请选择至少 1 个单词');
    expect(database.from).not.toHaveBeenCalled();
    expect(database.rpc).not.toHaveBeenCalled();
  });

  it('deduplicates selected ids and rejects words missing from the user library', async () => {
    await createLearningGroupFromSavedWords('user1', [' word1 ', 'word1']);
    expect(database.rpc.mock.calls[0][1].p_vocabulary_item_ids).toEqual(['word1']);
    database.rpc.mockClear();
    database.missingId = 'word2';
    await expect(createLearningGroupFromSavedWords('user1', ['word1', 'word2'])).rejects.toThrow(
      '部分单词已不在个人词库',
    );
    expect(database.rpc).not.toHaveBeenCalled();
  });
});
