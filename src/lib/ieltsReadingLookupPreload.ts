import type { PronunciationLocale } from '../types';
import { extractIeltsReadingLookupWords } from './ieltsReadingLookupWords';
import { preloadClickableWordLookups } from './wordResourcePreload';

export { extractIeltsReadingLookupWords } from './ieltsReadingLookupWords';

/**
 * A passage has hundreds of clickable words, so only dictionary lookups are batched here.
 * Pronunciation is fetched when a word is actually played, which keeps passage opens from
 * synthesizing TTS for every token and spending the user's daily TTS quota.
 */
export async function preloadIeltsReadingPassageLookupResources(passageBody: string, locale: PronunciationLocale) {
  const words = extractIeltsReadingLookupWords(passageBody);
  if (words.length === 0) return;

  await preloadClickableWordLookups(words, locale);
}
