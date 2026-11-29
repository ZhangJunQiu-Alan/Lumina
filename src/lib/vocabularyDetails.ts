import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { toConfusingPairs, toWordMorphology, toWordRelations } from '../types';
import type { EnrichedWordRelation, LibraryGroupWord } from '../types';

export type VocabularyDetail = Pick<
  LibraryGroupWord,
  | 'memoryTip'
  | 'posTags'
  | 'examples'
  | 'morphology'
  | 'derivedWords'
  | 'synonyms'
  | 'antonyms'
  | 'confusingPairs'
  | 'confusingWord'
  | 'confusingDiff'
>;

export interface VocabularyDetailRow {
  id: string;
  memory_tip?: string | null;
  morphology_summary_zh?: string | null;
  vocabulary_senses?:
    | {
        pos: string | null;
        example_sentence?: string | null;
        example_translation_zh?: string | null;
      }[]
    | null;
  vocabulary_morphology_parts?:
    | {
        part_text: string | null;
        part_kind: 'prefix' | 'root' | 'suffix' | null;
        meaning_zh: string | null;
        note_zh: string | null;
        sort_order: number | null;
      }[]
    | null;
  vocabulary_relations?:
    | {
        relation_type: 'derived' | 'synonym' | 'antonym' | null;
        related_word: string | null;
        meaning_zh: string | null;
        note_zh: string | null;
        sort_order: number | null;
      }[]
    | null;
  confused_words?:
    | {
        confused_word: string | null;
        difference_note_zh: string | null;
        sort_order?: number | null;
      }[]
    | null;
}

const VOCABULARY_DETAIL_SELECT = `
  id,
  memory_tip,
  morphology_summary_zh,
  vocabulary_senses (
    pos,
    example_sentence,
    example_translation_zh
  ),
  vocabulary_morphology_parts (
    part_text,
    part_kind,
    meaning_zh,
    note_zh,
    sort_order
  ),
  vocabulary_relations (
    relation_type,
    related_word,
    meaning_zh,
    note_zh,
    sort_order
  ),
  confused_words (
    confused_word,
    difference_note_zh,
    sort_order
  )
`;

// Pre-enrichment schema (no morphology parts / relations / sort_order columns).
const LEGACY_VOCABULARY_DETAIL_SELECT = `
  id,
  memory_tip,
  vocabulary_senses (
    pos,
    example_sentence,
    example_translation_zh
  ),
  confused_words (
    confused_word,
    difference_note_zh
  )
`;

function isMissingRichVocabularySchemaError(error: { message?: string } | null | undefined) {
  const message = error?.message ?? '';
  return ['morphology_summary_zh', 'vocabulary_morphology_parts', 'vocabulary_relations', 'sort_order'].some((part) =>
    message.includes(part),
  );
}

const bySortOrder = (left: { sort_order?: number | null }, right: { sort_order?: number | null }) =>
  (left.sort_order ?? 0) - (right.sort_order ?? 0);

export function mapVocabularyDetail(row: VocabularyDetailRow): VocabularyDetail {
  const senses = row.vocabulary_senses ?? [];
  const relations = [...(row.vocabulary_relations ?? [])].sort(bySortOrder);
  const confusingPairs = toConfusingPairs(
    [...(row.confused_words ?? [])].sort(bySortOrder).map((item) => ({
      word: item.confused_word ?? '',
      difference_zh: item.difference_note_zh ?? '',
    })),
  ).filter((pair) => pair.word);
  const confusingWord = confusingPairs[0];

  const mapRelations = (type: 'derived' | 'synonym' | 'antonym'): EnrichedWordRelation[] =>
    relations
      .filter((relation) => relation.relation_type === type)
      .map((relation) => ({
        word: relation.related_word ?? '',
        meaning_zh: relation.meaning_zh ?? '',
        note_zh: relation.note_zh ?? '',
      }))
      .filter((relation) => relation.word);

  return {
    memoryTip: row.memory_tip ?? '',
    posTags: senses.map((sense) => sense.pos ?? '').filter(Boolean),
    examples: senses
      .map((sense) => ({
        sentence: sense.example_sentence ?? '',
        translation: sense.example_translation_zh ?? '',
      }))
      .filter((example) => example.sentence),
    morphology: toWordMorphology({
      summary_zh: row.morphology_summary_zh ?? '',
      parts: [...(row.vocabulary_morphology_parts ?? [])].sort(bySortOrder).map((part) => ({
        text: part.part_text ?? '',
        kind: part.part_kind ?? 'root',
        meaning_zh: part.meaning_zh ?? '',
        note_zh: part.note_zh ?? '',
      })),
    }),
    derivedWords: toWordRelations(mapRelations('derived')),
    synonyms: toWordRelations(mapRelations('synonym')),
    antonyms: toWordRelations(mapRelations('antonym')),
    confusingPairs,
    confusingWord: confusingWord?.word ?? null,
    confusingDiff: confusingWord?.difference ?? null,
  };
}

// Bounded so details enriched later in the session (lite -> full) show up on reopen.
const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
const detailCache = new Map<string, { detail: VocabularyDetail; fetchedAt: number }>();
const detailInflight = new Map<string, Promise<VocabularyDetail | null>>();

export function getCachedVocabularyDetail(vocabularyItemId: string) {
  const entry = detailCache.get(vocabularyItemId);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > DETAIL_CACHE_TTL_MS) {
    detailCache.delete(vocabularyItemId);
    return null;
  }
  return entry.detail;
}

export function clearVocabularyDetailCache() {
  detailCache.clear();
  detailInflight.clear();
}

/** Rich fields for one word, fetched when its detail view opens instead of with every list row. */
export function fetchVocabularyDetail(vocabularyItemId: string): Promise<VocabularyDetail | null> {
  const cached = getCachedVocabularyDetail(vocabularyItemId);
  if (cached) return Promise.resolve(cached);

  const inflight = detailInflight.get(vocabularyItemId);
  if (inflight) return inflight;

  const request = (async () => {
    const select = (columns: string) =>
      supabase.from('vocabulary_items').select(columns).eq('id', vocabularyItemId).maybeSingle();

    let { data, error } = await select(VOCABULARY_DETAIL_SELECT);
    if (error && isMissingRichVocabularySchemaError(error)) {
      ({ data, error } = await select(LEGACY_VOCABULARY_DETAIL_SELECT));
    }
    if (error) throw new Error(error.message);
    if (!data) return null;

    const detail = mapVocabularyDetail(data as unknown as VocabularyDetailRow);
    detailCache.set(vocabularyItemId, { detail, fetchedAt: Date.now() });
    return detail;
  })().finally(() => {
    detailInflight.delete(vocabularyItemId);
  });

  detailInflight.set(vocabularyItemId, request);
  return request;
}

export function useVocabularyDetail(vocabularyItemId: string | null) {
  const [state, setState] = useState<{
    id: string | null;
    detail: VocabularyDetail | null;
    isLoading: boolean;
    failed: boolean;
  }>(() => {
    const cached = vocabularyItemId ? getCachedVocabularyDetail(vocabularyItemId) : null;
    return { id: vocabularyItemId, detail: cached, isLoading: Boolean(vocabularyItemId && !cached), failed: false };
  });

  useEffect(() => {
    if (!vocabularyItemId) {
      setState({ id: null, detail: null, isLoading: false, failed: false });
      return undefined;
    }

    const cached = getCachedVocabularyDetail(vocabularyItemId);
    if (cached) {
      setState({ id: vocabularyItemId, detail: cached, isLoading: false, failed: false });
      return undefined;
    }

    let cancelled = false;
    setState({ id: vocabularyItemId, detail: null, isLoading: true, failed: false });
    fetchVocabularyDetail(vocabularyItemId)
      .then((detail) => {
        if (!cancelled) setState({ id: vocabularyItemId, detail, isLoading: false, failed: false });
      })
      .catch((error) => {
        console.error('vocabulary detail fetch failed:', error);
        if (!cancelled) setState({ id: vocabularyItemId, detail: null, isLoading: false, failed: true });
      });

    return () => {
      cancelled = true;
    };
  }, [vocabularyItemId]);

  const isCurrent = state.id === vocabularyItemId;
  return {
    detail: isCurrent ? state.detail : null,
    isLoading: isCurrent ? state.isLoading : Boolean(vocabularyItemId),
    failed: isCurrent && state.failed,
  };
}
