import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  rangeResponses: [] as Array<{ data: unknown[]; error: null }>,
}));

vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    rpc: state.rpc,
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        range: async () => state.rangeResponses.shift() ?? { data: [], error: null },
      };
      return chain;
    },
  },
}));

import { fetchOfficialCompletionCounts } from './libraryApi';

describe('fetchOfficialCompletionCounts', () => {
  beforeEach(() => {
    state.rpc.mockReset();
    state.rangeResponses = [];
  });

  it('uses the server-side counts when the RPC exists', async () => {
    state.rpc.mockResolvedValue({
      data: [
        { library_id: 'ielts-vocab', completed_count: 12 },
        { library_id: 'unknown-library', completed_count: 99 },
      ],
      error: null,
    });

    const counts = await fetchOfficialCompletionCounts('user-1');

    expect(state.rpc).toHaveBeenCalledWith('official_completion_counts');
    expect(counts['ielts-vocab']).toBe(12);
    expect(counts['cet4-vocab']).toBe(0);
    expect(counts).not.toHaveProperty('unknown-library');
  });

  it('falls back to counting client-side while the migration is not applied', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    state.rangeResponses.push({
      data: [
        { vocabulary_item_id: 'a', vocabulary_items: { word: 'Abandon' } },
        { vocabulary_item_id: 'b', vocabulary_items: { word: 'not-an-official-word-xyz' } },
      ],
      error: null,
    });

    const counts = await fetchOfficialCompletionCounts('user-1');

    // 'abandon' is in several bundled lists; the non-official word counts nowhere.
    expect(Object.values(counts).some((count) => count === 1)).toBe(true);
    expect(Object.values(counts).every((count) => count <= 1)).toBe(true);
  });

  it('surfaces other RPC errors instead of silently falling back', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'statement timeout' } });
    await expect(fetchOfficialCompletionCounts('user-1')).rejects.toThrow('statement timeout');
  });
});
