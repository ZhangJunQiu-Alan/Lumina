import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  responses: [] as Array<{ data: unknown; error: { message: string } | null }>,
  selects: [] as string[],
}));

vi.mock('./supabase', () => ({
  supabase: {
    from: () => {
      const chain = {
        select: (columns: string) => {
          state.selects.push(columns);
          return chain;
        },
        eq: () => chain,
        maybeSingle: async () => state.responses.shift() ?? { data: null, error: null },
      };
      return chain;
    },
  },
}));

import { clearVocabularyDetailCache, fetchVocabularyDetail } from './vocabularyDetails';

const richRow = {
  id: 'item-1',
  memory_tip: 'tip',
  morphology_summary_zh: 'bene + fit',
  vocabulary_senses: [{ pos: 'n.', example_sentence: 'A benefit.', example_translation_zh: '好处。' }],
  vocabulary_morphology_parts: [
    { part_text: 'bene', part_kind: 'prefix', meaning_zh: '好', note_zh: '', sort_order: 0 },
  ],
  vocabulary_relations: [
    { relation_type: 'synonym', related_word: 'advantage', meaning_zh: '优势', note_zh: '', sort_order: 0 },
  ],
  confused_words: [{ confused_word: 'benefactor', difference_note_zh: '人', sort_order: 0 }],
};

describe('fetchVocabularyDetail', () => {
  beforeEach(() => {
    state.responses = [];
    state.selects = [];
    clearVocabularyDetailCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('maps rich fields and serves repeat opens from cache', async () => {
    state.responses.push({ data: richRow, error: null });

    const detail = await fetchVocabularyDetail('item-1');
    expect(detail).toMatchObject({
      memoryTip: 'tip',
      posTags: ['n.'],
      examples: [{ sentence: 'A benefit.', translation: '好处。' }],
      confusingWord: 'benefactor',
    });
    expect(detail?.synonyms.map((item) => item.word)).toEqual(['advantage']);
    expect(detail?.morphology.parts).toHaveLength(1);

    await fetchVocabularyDetail('item-1');
    expect(state.selects).toHaveLength(1);
  });

  it('falls back to the legacy projection when rich vocabulary tables are missing', async () => {
    state.responses.push(
      { data: null, error: { message: 'Could not find a relationship for vocabulary_morphology_parts' } },
      { data: { id: 'item-1', memory_tip: 'tip', vocabulary_senses: [], confused_words: [] }, error: null },
    );

    await expect(fetchVocabularyDetail('item-1')).resolves.toMatchObject({ memoryTip: 'tip' });
    expect(state.selects).toHaveLength(2);
    expect(state.selects[1]).not.toContain('vocabulary_morphology_parts');
  });

  it('rejects on other errors so the drawer can show a failure instead of empty content', async () => {
    state.responses.push({ data: null, error: { message: 'network down' } });
    await expect(fetchVocabularyDetail('item-1')).rejects.toThrow('network down');
  });

  it('refetches after the cache entry expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T00:00:00Z'));
    state.responses.push({ data: richRow, error: null }, { data: { ...richRow, memory_tip: 'new tip' }, error: null });

    await fetchVocabularyDetail('item-1');
    vi.setSystemTime(new Date('2026-11-29T00:06:00Z'));

    await expect(fetchVocabularyDetail('item-1')).resolves.toMatchObject({ memoryTip: 'new tip' });
    expect(state.selects).toHaveLength(2);
  });
});
