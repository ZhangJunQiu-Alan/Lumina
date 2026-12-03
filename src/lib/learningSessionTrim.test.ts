import { beforeEach, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  deleted: {} as Record<string, string[]>,
}));

vi.mock('./supabase', () => ({
  supabase: {
    from: (table: string) => {
      const filters: Array<(row: Row) => boolean> = [];
      let op: 'select' | 'delete' = 'select';
      const run = () => {
        const rows = (db.tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
        if (op === 'delete') {
          db.deleted[table] = [...(db.deleted[table] ?? []), ...rows.map((row) => String(row.vocabulary_item_id))];
          db.tables[table] = (db.tables[table] ?? []).filter((row) => !rows.includes(row));
        }
        return { data: rows, error: null, count: rows.length };
      };
      const query = {
        select: () => query,
        delete: () => {
          op = 'delete';
          return query;
        },
        eq: (column: string, value: unknown) => {
          if (!column.includes('.')) filters.push((row) => row[column] === value);
          return query;
        },
        neq: (column: string, value: unknown) => {
          filters.push((row) => row[column] !== value);
          return query;
        },
        in: (column: string, values: unknown[]) => {
          filters.push((row) => values.includes(row[column]));
          return query;
        },
        then: (resolve: (value: unknown) => unknown) => resolve(run()),
      };
      return query;
    },
    rpc: vi.fn(),
  },
}));
vi.mock('./syncQueue', () => ({
  registerSyncHandler: vi.fn(),
  enqueueSync: vi.fn(),
  flushSyncQueue: vi.fn(),
  pendingJobs: () => [],
}));

import { trimLearningGroupToWordIds } from './learningSessionApi';

beforeEach(() => {
  db.deleted = {};
  db.tables = {
    learning_group_words: [
      { learning_group_id: 'g1', vocabulary_item_id: 'kept' },
      { learning_group_id: 'g1', vocabulary_item_id: 'unconfirmed' },
      { learning_group_id: 'g1', vocabulary_item_id: 'mastered' },
    ],
    review_states: [
      { user_id: 'alice', vocabulary_item_id: 'unconfirmed', memory_state: 'new' },
      { user_id: 'alice', vocabulary_item_id: 'mastered', memory_state: 'mastered' },
    ],
    review_events: [
      { user_id: 'alice', vocabulary_item_id: 'unconfirmed' },
      { user_id: 'alice', vocabulary_item_id: 'mastered' },
    ],
  };
});

it('keeps the review state of a word marked mastered during Round 1', async () => {
  await trimLearningGroupToWordIds('alice', 'g1', ['kept']);

  expect(db.deleted.learning_group_words).toEqual(['unconfirmed', 'mastered']);
  expect(db.deleted.review_states).toEqual(['unconfirmed']);
  expect(db.deleted.review_events).toEqual(['unconfirmed']);
  expect(db.tables.review_states).toEqual([
    { user_id: 'alice', vocabulary_item_id: 'mastered', memory_state: 'mastered' },
  ]);
});
