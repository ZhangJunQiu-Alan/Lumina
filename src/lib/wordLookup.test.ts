import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from './api';
import {
  clearWordLookupCache,
  getCachedWordLookup,
  invalidateWord,
  lookupWord,
  prefetchWordLookups,
  updateCachedLookup,
} from './wordLookup';

vi.mock('./api', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function lookupResult(word: string) {
  return {
    vocabulary_item: { id: `id-${word}`, word, audio_uk_url: null, audio_us_url: null },
    senses: [{ pos: 'n.', meaning_zh: '释义' }],
    in_user_library: false,
    srs_state: null,
  };
}

function requestBody(callIndex: number) {
  return JSON.parse(String(mockedApiFetch.mock.calls[callIndex]?.[1]?.body ?? '{}'));
}

describe('wordLookup batch prefetch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWordLookupCache();
  });

  it('fetches many words in one request and serves later lookups from cache', async () => {
    mockedApiFetch.mockResolvedValueOnce(jsonResponse({ data: { oxygen: lookupResult('oxygen'), ozone: null } }));

    await prefetchWordLookups(['Oxygen', 'ozone', 'oxygen']);

    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    expect(mockedApiFetch.mock.calls[0]?.[0]).toBe('/api/vocab/lookup-batch');
    expect(requestBody(0)).toEqual({ words: ['oxygen', 'ozone'] });
    expect(getCachedWordLookup('OXYGEN')?.vocabulary_item.word).toBe('oxygen');

    await expect(lookupWord('oxygen')).resolves.toMatchObject({ vocabulary_item: { word: 'oxygen' } });
    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
  });

  it('still sends a real lookup for a prefetch miss so the server can record it', async () => {
    mockedApiFetch
      .mockResolvedValueOnce(jsonResponse({ data: { ozone: null } }))
      .mockResolvedValueOnce(jsonResponse({ data: null, missing: true }));

    await prefetchWordLookups(['ozone']);
    await prefetchWordLookups(['ozone']);
    expect(mockedApiFetch).toHaveBeenCalledTimes(1);

    await expect(lookupWord('ozone')).resolves.toBeNull();
    expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    expect(mockedApiFetch.mock.calls[1]?.[0]).toBe('/api/vocab/lookup');
  });

  it('lets a lookup wait for an in-flight batch instead of duplicating the request', async () => {
    let resolveBatch: (response: Response) => void = () => undefined;
    mockedApiFetch.mockReturnValueOnce(new Promise<Response>((resolve) => (resolveBatch = resolve)));

    const prefetch = prefetchWordLookups(['oxygen']);
    const lookup = lookupWord('oxygen');
    resolveBatch(jsonResponse({ data: { oxygen: lookupResult('oxygen') } }));

    await prefetch;
    await expect(lookup).resolves.toMatchObject({ vocabulary_item: { word: 'oxygen' } });
    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
  });

  it('drops batch results for words invalidated while the batch was in flight', async () => {
    let resolveBatch: (response: Response) => void = () => undefined;
    mockedApiFetch.mockReturnValueOnce(new Promise<Response>((resolve) => (resolveBatch = resolve)));

    const prefetch = prefetchWordLookups(['oxygen', 'ozone']);
    invalidateWord('oxygen');
    resolveBatch(jsonResponse({ data: { oxygen: lookupResult('oxygen'), ozone: lookupResult('ozone') } }));
    await prefetch;

    expect(getCachedWordLookup('oxygen')).toBeNull();
    expect(getCachedWordLookup('ozone')?.vocabulary_item.word).toBe('ozone');
  });

  it('drops an alias result when its vocabulary item was updated during the batch', async () => {
    let resolveBatch: (response: Response) => void = () => undefined;
    mockedApiFetch.mockReturnValueOnce(new Promise<Response>((resolve) => (resolveBatch = resolve)));

    const prefetch = prefetchWordLookups(['went']);
    updateCachedLookup('id-go', (current) => ({ ...current, in_user_library: true }));
    resolveBatch(jsonResponse({ data: { went: lookupResult('go') } }));
    await prefetch;

    expect(getCachedWordLookup('went')).toBeNull();
  });

  it('stops sending queued chunks after the cache is cleared', async () => {
    let resolveFirst: (response: Response) => void = () => undefined;
    mockedApiFetch.mockReturnValueOnce(new Promise<Response>((resolve) => (resolveFirst = resolve)));

    const words = Array.from({ length: 101 }, (_, index) => `word${index}`);
    const prefetch = prefetchWordLookups(words);
    clearWordLookupCache();
    resolveFirst(jsonResponse({ data: { word0: lookupResult('word0') } }));
    await prefetch;

    expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    expect(getCachedWordLookup('word0')).toBeNull();
  });

  it('splits large prefetches into chunks and tolerates a null payload', async () => {
    mockedApiFetch.mockResolvedValue(jsonResponse({ data: null, missing: true }));

    const words = Array.from({ length: 150 }, (_, index) => `word${index}`);
    await prefetchWordLookups(words);

    expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    expect(requestBody(0).words).toHaveLength(100);
    expect(requestBody(1).words).toHaveLength(50);
    expect(getCachedWordLookup('word0')).toBeNull();
  });
});
