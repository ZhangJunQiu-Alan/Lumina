import { useEffect, useState } from 'react';
import { normalizeWordKey } from '../../shared/wordBatch';
import { apiFetch } from './api';

export type MemoryState = 'new' | 'fuzzy' | 'slow_recall' | 'stable_recall' | 'mastered';
export type EnrichmentLevel = 'lite' | 'full';

export interface WordLookupVocabularyItem {
  id: string;
  word: string;
  ipa_uk: string | null;
  ipa_us: string | null;
  primary_meaning_zh: string | null;
  ner_label: string | null;
  morphology_summary_zh: string | null;
  memory_tip: string | null;
  source_type: string | null;
  enrichment_level: EnrichmentLevel;
  created_at: string | null;
  audio_uk_url: string | null;
  audio_us_url: string | null;
}

export interface WordLookupSense {
  pos: string;
  meaning_zh: string;
}

export interface WordLookupResult {
  vocabulary_item: WordLookupVocabularyItem;
  senses: WordLookupSense[];
  in_user_library: boolean;
  srs_state: MemoryState | null;
}

interface CachedLookup {
  data: WordLookupResult | null;
  fetchedAt: number;
  failedUntil?: number;
  missingUntil?: number;
  // A batch prefetch found nothing. Unlike missingUntil, a real lookup (popover open)
  // still goes to the server so the miss is recorded and confirmed.
  prefetchMissUntil?: number;
}

type WordLookupListener = () => void;

const FAILURE_CACHE_MS = 15 * 1000;
const MISSING_CACHE_MS = 30 * 60 * 1000;
const memoryCache = new Map<string, CachedLookup>();
const canonicalWordByLookupKey = new Map<string, string>();
const lookupKeysByCanonicalWord = new Map<string, Set<string>>();
const inflightRequests = new Map<string, Promise<WordLookupResult | null>>();
const batchInflight = new Map<string, Promise<void>>();
const LOOKUP_BATCH_SIZE = 100;
const MAX_BATCH_WORD_LENGTH = 64; // server rejects longer entries, which would fail the whole batch
// Mutation clock: a response may only be cached if nothing it covers (lookup key, canonical
// word, vocabulary item) was invalidated or updated after its request started. This stops a
// slow prefetch from writing back pre-save state, including through aliases (went -> go).
let mutationClock = 0;
let clearedAt = 0;
const keyMutatedAt = new Map<string, number>();
const itemMutatedAt = new Map<string, number>();
const listeners = new Set<WordLookupListener>();

// Same normalization as the server, so spacing variants share one cache entry.
function normalizeLookupKey(word: string) {
  return normalizeWordKey(word);
}

function markMutated(keys: string[], itemIds: string[]) {
  mutationClock += 1;
  for (const key of keys) keyMutatedAt.set(key, mutationClock);
  for (const itemId of itemIds) itemMutatedAt.set(itemId, mutationClock);
}

function isStaleResponse(startedAt: number, key: string, result: WordLookupResult | null) {
  if (clearedAt > startedAt || (keyMutatedAt.get(key) ?? 0) > startedAt) return true;
  if (!result) return false;
  return (
    (itemMutatedAt.get(result.vocabulary_item.id) ?? 0) > startedAt ||
    (keyMutatedAt.get(normalizeLookupKey(result.vocabulary_item.word)) ?? 0) > startedAt
  );
}

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function rememberCanonicalLookup(lookupKey: string, canonicalWord: string) {
  const normalizedCanonicalWord = normalizeLookupKey(canonicalWord);
  if (!lookupKey || !normalizedCanonicalWord) return;

  const previousCanonicalWord = canonicalWordByLookupKey.get(lookupKey);
  if (previousCanonicalWord && previousCanonicalWord !== normalizedCanonicalWord) {
    lookupKeysByCanonicalWord.get(previousCanonicalWord)?.delete(lookupKey);
  }

  canonicalWordByLookupKey.set(lookupKey, normalizedCanonicalWord);
  const lookupKeys = lookupKeysByCanonicalWord.get(normalizedCanonicalWord) ?? new Set<string>();
  lookupKeys.add(lookupKey);
  lookupKeysByCanonicalWord.set(normalizedCanonicalWord, lookupKeys);
}

function forgetLookupKey(lookupKey: string) {
  const itemId = memoryCache.get(lookupKey)?.data?.vocabulary_item.id;
  markMutated([lookupKey], itemId ? [itemId] : []);
  memoryCache.delete(lookupKey);
  const canonicalWord = canonicalWordByLookupKey.get(lookupKey);
  if (!canonicalWord) return;

  canonicalWordByLookupKey.delete(lookupKey);
  const lookupKeys = lookupKeysByCanonicalWord.get(canonicalWord);
  lookupKeys?.delete(lookupKey);
  if (lookupKeys?.size === 0) {
    lookupKeysByCanonicalWord.delete(canonicalWord);
  }
}

export function subscribeWordLookup(listener: WordLookupListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function lookupWord(word: string): Promise<WordLookupResult | null> {
  const key = normalizeLookupKey(word);
  if (!key) return null;

  const cached = memoryCache.get(key);
  if (cached?.missingUntil && Date.now() < cached.missingUntil) {
    return null;
  }

  if (cached?.failedUntil && Date.now() < cached.failedUntil) {
    return null;
  }

  if (cached?.data) {
    return cached.data;
  }

  const pendingBatch = batchInflight.get(key);
  if (pendingBatch) {
    await pendingBatch;
    const batched = memoryCache.get(key);
    if (batched?.data) return batched.data;
  }

  const inflight = inflightRequests.get(key);
  if (inflight) {
    return inflight;
  }

  const startedAt = mutationClock;
  const promise: Promise<WordLookupResult | null> = apiFetch('/api/vocab/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ word: key }),
  })
    .then(async (response) => {
      if (!response.ok) {
        const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
        throw new Error(body.error ?? `HTTP ${response.status}`);
      }

      const { data, missing } = (await response.json()) as {
        data: WordLookupResult | null;
        missing?: boolean;
      };
      const fetchedAt = Date.now();
      if (isStaleResponse(startedAt, key, data)) return data;
      if (!data) {
        memoryCache.set(key, {
          data: null,
          fetchedAt,
          missingUntil: missing !== false ? fetchedAt + MISSING_CACHE_MS : undefined,
        });
        return null;
      }

      memoryCache.set(key, { data, fetchedAt });
      rememberCanonicalLookup(key, data.vocabulary_item.word);
      return data;
    })
    .catch((error) => {
      console.error('word lookup failed:', error);
      if (clearedAt > startedAt) return null;
      memoryCache.set(key, {
        data: null,
        fetchedAt: Date.now(),
        failedUntil: Date.now() + FAILURE_CACHE_MS,
      });
      return null;
    })
    .finally(() => {
      if (inflightRequests.get(key) === promise) inflightRequests.delete(key);
    });

  inflightRequests.set(key, promise);
  return promise;
}

export function getCachedWordLookup(word: string): WordLookupResult | null {
  return memoryCache.get(normalizeLookupKey(word))?.data ?? null;
}

function needsPrefetch(key: string, now: number) {
  if (inflightRequests.has(key) || batchInflight.has(key)) return false;
  const cached = memoryCache.get(key);
  if (!cached) return true;
  if (cached.data) return false;
  if (cached.missingUntil && now < cached.missingUntil) return false;
  if (cached.failedUntil && now < cached.failedUntil) return false;
  if (cached.prefetchMissUntil && now < cached.prefetchMissUntil) return false;
  return true;
}

async function fetchLookupBatch(keys: string[]) {
  const startedAt = mutationClock;
  try {
    const response = await apiFetch('/api/vocab/lookup-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ words: keys }),
    });
    if (!response.ok) return;

    const payload = (await response.json().catch(() => null)) as {
      data?: Record<string, WordLookupResult | null> | null;
    } | null;
    const results = payload?.data;
    if (!results || typeof results !== 'object') return;

    const fetchedAt = Date.now();
    for (const key of keys) {
      const serverKey = normalizeWordKey(key);
      if (!Object.prototype.hasOwnProperty.call(results, serverKey)) continue;
      const result = results[serverKey] ?? null;
      if (isStaleResponse(startedAt, key, result)) continue;
      if (memoryCache.get(key)?.data || inflightRequests.has(key)) continue;

      if (result?.vocabulary_item) {
        memoryCache.set(key, { data: result, fetchedAt });
        rememberCanonicalLookup(key, result.vocabulary_item.word);
      } else {
        memoryCache.set(key, { data: null, fetchedAt, prefetchMissUntil: fetchedAt + MISSING_CACHE_MS });
      }
    }
  } catch (error) {
    console.error('word lookup prefetch failed:', error);
  }
}

/**
 * Warms the lookup cache for many words with one request per LOOKUP_BATCH_SIZE words.
 * Resolves once every requested word has settled, including lookups other callers started.
 */
export async function prefetchWordLookups(words: string[]) {
  const requestedKeys = [
    ...new Set(words.map(normalizeLookupKey).filter((key) => key && key.length <= MAX_BATCH_WORD_LENGTH)),
  ];
  const clearedAtStart = clearedAt;

  let index = 0;
  while (index < requestedKeys.length) {
    if (clearedAt !== clearedAtStart) return;

    // Re-check per chunk: an overlapping prefetch may have covered later keys meanwhile.
    const now = Date.now();
    const chunk: string[] = [];
    while (index < requestedKeys.length && chunk.length < LOOKUP_BATCH_SIZE) {
      const key = requestedKeys[index];
      index += 1;
      if (key && needsPrefetch(key, now)) chunk.push(key);
    }
    if (chunk.length === 0) continue;

    const request: Promise<void> = fetchLookupBatch(chunk).finally(() => {
      for (const key of chunk) {
        if (batchInflight.get(key) === request) batchInflight.delete(key);
      }
    });
    for (const key of chunk) {
      batchInflight.set(key, request);
    }
    await request;
  }

  if (clearedAt !== clearedAtStart) return;
  const pending = requestedKeys
    .map((key) => batchInflight.get(key) ?? inflightRequests.get(key))
    .filter((request): request is Promise<void> | Promise<WordLookupResult | null> => Boolean(request));
  await Promise.allSettled(pending);
}

export function invalidateWord(word: string) {
  const key = normalizeLookupKey(word);
  if (!key) return;

  const lookupKeys = lookupKeysByCanonicalWord.get(key);
  if (lookupKeys) {
    for (const lookupKey of [...lookupKeys]) {
      forgetLookupKey(lookupKey);
    }
  }

  forgetLookupKey(key);
  notifyListeners();
}

export function updateCachedLookup(vocabularyItemId: string, updater: (current: WordLookupResult) => WordLookupResult) {
  let changed = false;
  // Also covers aliases whose lookups are still in flight and not cached yet.
  markMutated([], [vocabularyItemId]);

  for (const [key, cached] of memoryCache.entries()) {
    if (cached.data?.vocabulary_item.id !== vocabularyItemId) continue;
    memoryCache.set(key, {
      ...cached,
      data: updater(cached.data),
      fetchedAt: Date.now(),
    });
    changed = true;
  }

  if (changed) {
    notifyListeners();
  }
}

export function clearWordLookupCache() {
  mutationClock += 1;
  clearedAt = mutationClock;
  keyMutatedAt.clear();
  itemMutatedAt.clear();
  memoryCache.clear();
  canonicalWordByLookupKey.clear();
  lookupKeysByCanonicalWord.clear();
  inflightRequests.clear();
  batchInflight.clear();
  notifyListeners();
}

export function useWordLookup(word: string | null) {
  const [data, setData] = useState<WordLookupResult | null | undefined>(undefined);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(
    () =>
      subscribeWordLookup(() => {
        setRefreshTick((current) => current + 1);
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;

    if (!word) {
      setData(undefined);
      setMissing(false);
      setError(false);
      return () => {
        cancelled = true;
      };
    }

    const key = normalizeLookupKey(word);
    const cached = memoryCache.get(key);
    const now = Date.now();
    if (cached?.data) {
      setData(cached.data);
      setMissing(false);
      setError(false);
      return () => {
        cancelled = true;
      };
    }

    if (cached?.missingUntil && now < cached.missingUntil) {
      setData(null);
      setMissing(true);
      setError(false);
      return () => {
        cancelled = true;
      };
    }

    if (cached?.failedUntil && now < cached.failedUntil) {
      setData(null);
      setMissing(false);
      setError(true);
      return () => {
        cancelled = true;
      };
    }

    setData(undefined);
    setMissing(false);
    setError(false);
    lookupWord(word).then((result) => {
      if (!cancelled) {
        const latest = memoryCache.get(key);
        const latestNow = Date.now();
        setData(result);
        setMissing(Boolean(latest?.missingUntil && latestNow < latest.missingUntil));
        setError(Boolean(latest?.failedUntil && latestNow < latest.failedUntil));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [word, refreshTick]);

  return {
    data,
    missing,
    error,
    loading: data === undefined,
  };
}
