import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queueFullEnrichmentForVocabularyItemId } from './vocab';

const fakes = vi.hoisted(() => ({ from: vi.fn(), enrich: vi.fn(), log: vi.fn() }));
vi.mock('./supabase.ts', () => ({ supabaseAdmin: { from: fakes.from } }));
vi.mock('./gemini.ts', () => ({ enrichWords: fakes.enrich }));
vi.mock('./logger.ts', () => ({ logger: { info: fakes.log, error: fakes.log } }));

beforeEach(() => {
  vi.clearAllMocks();
  fakes.from.mockImplementation(() => ({
    select() {
      return this;
    },
    eq() {
      return this;
    },
    async maybeSingle() {
      return { data: { id: 'word-id', word: 'sample', enrichment_level: 'lite' }, error: null };
    },
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('queued vocabulary enrichment', () => {
  it('registers the pending task once with EdgeRuntime and releases it after settlement', async () => {
    let reject!: (error: Error) => void;
    fakes.enrich.mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectTask) => {
          reject = rejectTask;
        }),
    );
    const waitUntil = vi.fn<(task: Promise<unknown>) => void>();
    vi.stubGlobal('EdgeRuntime', { waitUntil });

    expect(await queueFullEnrichmentForVocabularyItemId('word-id')).toMatchObject({ queued: true });
    expect(await queueFullEnrichmentForVocabularyItemId('word-id')).toMatchObject({ reason: 'already_queued' });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(fakes.enrich).toHaveBeenCalledTimes(1);
    reject(new Error('mock provider failure'));
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined();

    fakes.enrich.mockRejectedValueOnce(new Error('mock provider failure'));
    expect(await queueFullEnrichmentForVocabularyItemId('word-id')).toMatchObject({ queued: true });
    await waitUntil.mock.calls[1][0];
    expect(fakes.enrich).toHaveBeenCalledTimes(2);
  });

  it('also queues enrichment when the Edge runtime is absent', async () => {
    vi.stubGlobal('EdgeRuntime', undefined);
    fakes.enrich.mockRejectedValueOnce(new Error('mock provider failure'));
    expect(await queueFullEnrichmentForVocabularyItemId('word-id')).toMatchObject({ queued: true });
    expect(fakes.enrich).toHaveBeenCalledTimes(1);
  });
});
