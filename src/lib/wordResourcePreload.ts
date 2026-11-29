import type { PronunciationLocale, Word } from '../types';
import { fetchWordAudioUrl, primeWordAudioUrl } from './wordAudio';
import { getCachedWordLookup, prefetchWordLookups } from './wordLookup';

function primeLookupAudio(word: string, locale: PronunciationLocale) {
  const result = getCachedWordLookup(word);
  if (!result) return null;

  const canonicalWord = result.vocabulary_item.word.trim();
  const lookupAudioUrl = locale === 'uk' ? result.vocabulary_item.audio_uk_url : result.vocabulary_item.audio_us_url;
  if (canonicalWord && lookupAudioUrl) {
    primeWordAudioUrl(canonicalWord, locale, lookupAudioUrl);
  }

  return { canonicalWord, lookupAudioUrl };
}

export function preloadWordPronunciation(word: Word, locale: PronunciationLocale) {
  const cachedUrl = locale === 'uk' ? word.audio_uk_url : word.audio_us_url;
  if (cachedUrl) {
    primeWordAudioUrl(word.word, locale, cachedUrl);
    return Promise.resolve(cachedUrl);
  }

  return fetchWordAudioUrl(word.word, locale);
}

/**
 * High-value words: one batched lookup, then a direct audio request only for words the
 * lookup did not already supply a pronunciation URL for (that request may synthesize TTS).
 */
export async function preloadClickableWordResources(words: string[], locale: PronunciationLocale) {
  if (words.length === 0) return;

  await prefetchWordLookups(words);
  await Promise.allSettled(
    words.map((word) => {
      const primed = primeLookupAudio(word, locale);
      if (primed?.lookupAudioUrl) return Promise.resolve(primed.lookupAudioUrl);
      return fetchWordAudioUrl(primed?.canonicalWord || word, locale);
    }),
  );
}

/** Context words: one batched lookup, never a direct audio request. */
export async function preloadClickableWordLookups(words: string[], locale: PronunciationLocale) {
  if (words.length === 0) return;

  await prefetchWordLookups(words);
  for (const word of words) {
    primeLookupAudio(word, locale);
  }
}
