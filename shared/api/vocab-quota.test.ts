import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../server/supabase.ts', () => ({ supabaseAdmin: db }));
vi.mock('./middleware/auth.ts', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'test-user');
    await next();
  },
}));

const provider = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.resetModules();
  provider.mockReset();
  vi.stubGlobal('fetch', provider);
  vi.stubEnv('GEMINI_API_KEY', 'mock-provider-key');
  vi.stubEnv('LUMINA_AI_FEATURES_ENABLED', 'true');
  vi.stubEnv('LUMINA_RATE_LIMIT_AI_VOCAB_HOUR', '1');

  const items = new Map<string, { id: string; word: string; primary_meaning_zh: string; enrichment_level: string }>();
  items.set('known', { id: 'known-id', word: 'known', primary_meaning_zh: '已知', enrichment_level: 'full' });
  db.from.mockImplementation((table: string) => {
    let word: string | undefined;
    let inserted: ReturnType<typeof items.get>;
    return {
      select() {
        return this;
      },
      eq(column: string, value: string) {
        if (column === 'word') word = value;
        return this;
      },
      order() {
        return this;
      },
      delete() {
        return this;
      },
      async insert() {
        return { error: null };
      },
      async maybeSingle() {
        return { data: table === 'vocabulary_items' && word ? (items.get(word) ?? null) : null, error: null };
      },
      upsert(value: NonNullable<ReturnType<typeof items.get>>) {
        inserted = { ...value, id: `${value.word}-id` };
        items.set(value.word, inserted);
        return this;
      },
      then(resolve: (value: unknown) => void) {
        resolve({ data: inserted ? [inserted] : [], error: null });
      },
    };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function post(path: string, body: object) {
  const { vocabRouter } = await import('./routes/vocab');
  return vocabRouter.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('vocabulary AI quota', () => {
  it('charges one AI word for duplicate misses and lets database hits through after quota is exhausted', async () => {
    const result = [
      {
        input: 'unknown',
        word: 'unknown',
        primary_meaning_zh: '未知',
        senses: [{ pos: 'adj.', meaning_zh: '未知' }],
        forms: [],
      },
    ];
    provider.mockResolvedValueOnce(
      Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }],
      }),
    );

    const mixed = await post('/lemmatize-batch', { words: ['known', 'Unknown', 'unknown', 'known'] });
    expect(mixed.status).toBe(200);
    expect((await mixed.json()).data.map((entry: { word: string }) => entry.word)).toEqual([
      'known',
      'unknown',
      'unknown',
      'known',
    ]);
    expect(provider).toHaveBeenCalledTimes(1);
    const prompt = JSON.parse(String(provider.mock.calls[0][1]?.body)).contents[0].parts[0].text;
    expect(prompt).toMatch(/Words to process: unknown$/);

    for (const path of ['/lemmatize', '/lite-enrich', '/full-enrich']) {
      expect((await post(path, { word: 'known' })).status).toBe(200);
    }
    expect((await post('/lemmatize-batch', { words: ['known', 'unknown'] })).status).toBe(200);
    const rejected = await post('/lemmatize-batch', { words: ['another'] });
    expect(rejected.status).toBe(429);
    expect(rejected.headers.get('Retry-After')).not.toBeNull();
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('validates full enrichment input before quota and charges the words about to go to the provider', async () => {
    expect((await post('/enrich', { words: ['foo', 'bar', 42] })).status).toBe(400);
    expect((await post('/enrich', { words: ['foo', 'bar'] })).status).toBe(429);
    expect(provider).not.toHaveBeenCalled();
  });
});
