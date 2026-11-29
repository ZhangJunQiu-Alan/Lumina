import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWordAudioUrl, primeWordAudioUrl } from './wordAudio';
import { getCachedWordLookup, prefetchWordLookups } from './wordLookup';
import { preloadClickableWordLookups, preloadClickableWordResources } from './wordResourcePreload';

vi.mock('./wordAudio', () => ({
  fetchWordAudioUrl: vi.fn(() => Promise.resolve('/audio/direct.mp3')),
  primeWordAudioUrl: vi.fn(),
}));

vi.mock('./wordLookup', () => ({
  prefetchWordLookups: vi.fn(() => Promise.resolve()),
  getCachedWordLookup: vi.fn(),
}));

const mockedFetchWordAudioUrl = vi.mocked(fetchWordAudioUrl);
const mockedPrimeWordAudioUrl = vi.mocked(primeWordAudioUrl);
const mockedPrefetchWordLookups = vi.mocked(prefetchWordLookups);
const mockedGetCachedWordLookup = vi.mocked(getCachedWordLookup);

function lookupResult(word: string, audioUrl: string | null) {
  return {
    vocabulary_item: { word, audio_uk_url: audioUrl, audio_us_url: audioUrl },
  } as unknown as ReturnType<typeof getCachedWordLookup>;
}

describe('wordResourcePreload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetCachedWordLookup.mockImplementation((word) =>
      word === 'oxygen' ? lookupResult('oxygen', '/audio/uk.mp3') : null,
    );
  });

  it('batches lookup-only words into one prefetch and never fetches direct audio', async () => {
    await preloadClickableWordLookups(['oxygen', 'nitrogen'], 'uk');

    expect(mockedPrefetchWordLookups).toHaveBeenCalledTimes(1);
    expect(mockedPrefetchWordLookups).toHaveBeenCalledWith(['oxygen', 'nitrogen']);
    expect(mockedPrimeWordAudioUrl).toHaveBeenCalledWith('oxygen', 'uk', '/audio/uk.mp3');
    expect(mockedFetchWordAudioUrl).not.toHaveBeenCalled();
  });

  it('reuses lookup audio for high-value words and only fetches audio the lookup lacks', async () => {
    mockedGetCachedWordLookup.mockImplementation((word) => {
      if (word === 'oxygen') return lookupResult('oxygen', '/audio/uk.mp3');
      if (word === 'Ozone') return lookupResult('ozone', null);
      return null;
    });

    await preloadClickableWordResources(['oxygen', 'Ozone', 'unknownword'], 'uk');

    expect(mockedPrefetchWordLookups).toHaveBeenCalledTimes(1);
    expect(mockedPrimeWordAudioUrl).toHaveBeenCalledWith('oxygen', 'uk', '/audio/uk.mp3');
    expect(mockedFetchWordAudioUrl).toHaveBeenCalledTimes(2);
    expect(mockedFetchWordAudioUrl).toHaveBeenCalledWith('ozone', 'uk');
    expect(mockedFetchWordAudioUrl).toHaveBeenCalledWith('unknownword', 'uk');
    expect(mockedFetchWordAudioUrl).not.toHaveBeenCalledWith('oxygen', 'uk');
  });
});
