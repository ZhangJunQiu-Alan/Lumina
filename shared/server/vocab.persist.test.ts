import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeminiWordResult } from './gemini';
import { persistFullVocabularyEntries } from './vocab';

const database = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  rows: new Map<string, Record<string, unknown>>(),
}));

vi.mock('./supabase.ts', () => ({ supabaseAdmin: database }));

function entry(word: string, meaning: string): GeminiWordResult {
  return {
    word,
    ipa_uk: '/x/',
    ipa_us: '/x/',
    primary_meaning_zh: meaning,
    ner_label: null,
    senses: [{ pos: 'n.', meaning_zh: meaning, example_sentence: 'An example.', example_translation_zh: '例句。' }],
    morphology: { summary_zh: '词根', parts: [] },
    derived_words: [],
    synonyms: [],
    antonyms: [],
    confusions: [],
    confused_word: null,
    confused_diff_zh: null,
    memory_tip: '记忆',
    forms: [],
  };
}

function row(word: string, meaning: string, ready = true) {
  return {
    id: `id-${word}`,
    word,
    ipa_uk: '/x/',
    ipa_us: '/x/',
    primary_meaning_zh: meaning,
    ner_label: null,
    morphology_summary_zh: ready ? '词根' : null,
    memory_tip: '记忆',
    vocabulary_senses: [
      { pos: 'n.', meaning_zh: meaning, example_sentence: 'An example.', example_translation_zh: '例句。' },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  database.rows.clear();
  database.rpc.mockImplementation(async (_name: string, args: { p_entries: GeminiWordResult[] }) => {
    for (const item of args.p_entries) database.rows.set(item.word, row(item.word, item.primary_meaning_zh));
    return { error: null };
  });
  database.from.mockImplementation(() => ({
    select: () => ({
      in: async (_column: string, words: string[]) => ({
        data: words.flatMap((word) => (database.rows.has(word) ? [database.rows.get(word)] : [])),
        error: null,
      }),
    }),
  }));
});

describe('persistFullVocabularyEntries', () => {
  it('never overwrites a finished shared entry with client-supplied content', async () => {
    database.rows.set('apple', row('apple', '苹果'));

    const result = await persistFullVocabularyEntries([entry('apple', '恶意释义'), entry('pear', '梨')]);

    expect(database.rpc).toHaveBeenCalledOnce();
    expect(database.rpc.mock.calls[0][1].p_entries.map((item: GeminiWordResult) => item.word)).toEqual(['pear']);
    expect(result.map((item) => [item.word, item.primary_meaning_zh])).toEqual([
      ['apple', '苹果'],
      ['pear', '梨'],
    ]);
  });

  it('still fills in an incomplete entry and skips the write when everything is finished', async () => {
    database.rows.set('apple', row('apple', '苹果', false));
    await persistFullVocabularyEntries([entry('apple', '苹果')]);
    expect(database.rpc.mock.calls[0][1].p_entries.map((item: GeminiWordResult) => item.word)).toEqual(['apple']);

    database.rpc.mockClear();
    await persistFullVocabularyEntries([entry('apple', '苹果')]);
    expect(database.rpc).not.toHaveBeenCalled();
  });
});
