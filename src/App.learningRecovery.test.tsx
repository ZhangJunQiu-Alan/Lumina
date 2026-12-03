import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LEARNING_PREFERENCES_DEFAULTS } from '../shared/learningPreferences';
import App from './App';
import type { SessionRouteViewProps } from './components/learning/SessionRouteView';
import { createInitialLearningSession } from './lib/learningSession';
import type { Word } from './types';

const mocks = vi.hoisted(() => ({
  user: { id: 'alice' },
  fetchDueReviewWords: vi.fn(),
  markRoutineReviewStarted: vi.fn(async () => null),
  fetchLearningGroupSession: vi.fn(),
  completeLearningGroupAtomic: vi.fn(async () => undefined),
  persistLearningGroupSession: vi.fn(async () => undefined),
  navigateWithFreshHomeStats: vi.fn(),
}));

vi.mock('./contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('./contexts/LearningPreferencesContext', () => ({
  useLearningPreferences: () => ({ preferences: LEARNING_PREFERENCES_DEFAULTS }),
}));
vi.mock('./contexts/SavedWordsContext', () => ({
  SavedWordsProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('./contexts/WordPopoverContext', () => ({
  WordPopoverProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('./lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: vi.fn(),
    },
  },
}));
vi.mock('./lib/homeApi', () => ({ resolveBrowserTimeZone: () => 'Asia/Singapore' }));
vi.mock('./lib/reviewApi', () => ({ fetchDueReviewWords: mocks.fetchDueReviewWords }));
vi.mock('./lib/attemptBuffer', () => ({ attemptBuffer: { subscribe: () => () => undefined } }));
vi.mock('./lib/learningSessionApi', () => ({
  fetchLearningGroupSession: mocks.fetchLearningGroupSession,
  completeLearningGroupAtomic: mocks.completeLearningGroupAtomic,
  clearLearningGroupSession: vi.fn(async () => undefined),
  persistLearningGroupSession: mocks.persistLearningGroupSession,
}));
vi.mock('./lib/dailyRoutineApi', () => ({
  markRoutineReviewStarted: mocks.markRoutineReviewStarted,
  bindRoutineMainLearningGroup: vi.fn(async () => null),
}));
vi.mock('./hooks/useHomeStats', async (importOriginal) => {
  const { buildEmptyStats } = await importOriginal<typeof import('./hooks/useHomeStats')>();
  const stats = buildEmptyStats();
  stats.routineCard.ctaMode = 'start_review';
  const result = {
    stats,
    homeStats: stats,
    fetchStats: vi.fn(async () => undefined),
    trackLearningHomeSync: vi.fn(),
    navigateWithFreshHomeStats: mocks.navigateWithFreshHomeStats,
  };
  return { useHomeStats: () => result };
});
vi.mock('./components/shared/WhatsNewModal', () => ({ WhatsNewModal: () => null }));
vi.mock('./components/layout/Sidebar', () => ({ Sidebar: () => null }));
vi.mock('./components/home/HomeView', () => ({
  HomeView: ({ onStart }: { onStart: () => void }) => <button onClick={() => onStart()}>开始复习</button>,
}));
vi.mock('./components/learning/SessionRouteView', () => ({
  SessionRouteView: ({
    words,
    round,
    activeReviewRecovery,
    onReviewChange,
    onLearningSessionChange,
  }: SessionRouteViewProps) => {
    useEffect(() => {
      if (round === 'review' && words.length > 0) {
        onReviewChange(activeReviewRecovery ?? { words, currentIndex: 0, passedQueueIndices: [] });
      } else if (round === 'round1' && words.length > 1) {
        onLearningSessionChange({
          round,
          currentIndex: 1,
          queueWordIds: words.map((word) => word.id),
          passedQueueIndices: [0],
          round1ConfirmedWordIds: [],
        });
      }
    }, [activeReviewRecovery, onLearningSessionChange, onReviewChange, round, words]);
    return <p>{words.map((word) => word.word).join(', ')}</p>;
  },
}));

const due: Word = {
  id: 'due-today',
  word: 'today',
  phonetic: '',
  pos_tags: [],
  ner_entities: [],
  chinese_definition: '',
  senses: [],
  example_sentences: [],
  morphology: { summaryZh: '', parts: [] },
  derivedWords: [],
  synonyms: [],
  antonyms: [],
  confusingPairs: [],
  round2ChoiceDistractors: [],
};
const saved = { ...due, id: 'previous-word', word: 'previous' };
const recoveryKey = 'lumina.review-recovery.v1.alice';
const modeKey = 'lumina.last-session-mode.v1.alice';

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/app/*" element={<App />} />
      </Routes>
    </MemoryRouter>,
  );
}

let storage: {
  getItem: (key: string) => string | null;
  setItem: ReturnType<typeof vi.fn>;
  removeItem: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(new Date('2026-12-02T21:00:00Z'));
  const values = new Map<string, string>();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    removeItem: vi.fn((key: string) => values.delete(key)),
  };
  vi.stubGlobal('localStorage', storage);
  mocks.fetchDueReviewWords.mockResolvedValue([due]);
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['/app/home', undefined],
  ['/app/home', '2026-12-02'],
  ['/app/session', '2026-12-02'],
])('discards stale review recovery on %s and fetches due words', async (path, routineDate) => {
  localStorage.setItem(
    recoveryKey,
    JSON.stringify({ words: [saved], currentIndex: 0, passedQueueIndices: [], routineDate }),
  );
  localStorage.setItem(modeKey, JSON.stringify('review'));

  renderApp(path);
  if (path === '/app/home') fireEvent.click(await screen.findByRole('button', { name: '开始复习' }, { timeout: 5000 }));

  expect(await screen.findByText('today', {}, { timeout: 5000 })).toBeInTheDocument();
  expect(storage.removeItem).toHaveBeenCalledWith(recoveryKey);
  expect(mocks.fetchDueReviewWords).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem(recoveryKey)!)).toMatchObject({ words: [due], routineDate: '2026-12-03' });
});

it('resumes the previous calendar day’s review before the 5 am routine reset', async () => {
  vi.setSystemTime(new Date('2026-12-02T20:59:00Z'));
  localStorage.setItem(
    recoveryKey,
    JSON.stringify({ words: [saved], currentIndex: 0, passedQueueIndices: [], routineDate: '2026-12-02' }),
  );
  localStorage.setItem(modeKey, JSON.stringify('review'));
  renderApp('/app/session');

  expect(await screen.findByText('previous')).toBeInTheDocument();
  expect(mocks.fetchDueReviewWords).not.toHaveBeenCalled();
  expect(storage.removeItem).not.toHaveBeenCalledWith(recoveryKey);
});

it('completes a restored article group with its confirmed word IDs', async () => {
  const lastLearningKey = 'lumina.last-learning.v1.alice';
  localStorage.setItem(lastLearningKey, JSON.stringify('g1'));
  mocks.completeLearningGroupAtomic.mockImplementationOnce(async () => {
    localStorage.removeItem(lastLearningKey);
  });
  mocks.fetchLearningGroupSession.mockResolvedValue({
    words: [due, saved],
    completed: false,
    session: {
      ...createInitialLearningSession('g1', [due, saved], 'article', { groupCompleted: true }),
      round1ConfirmedWordIds: [due.id],
    },
  });
  renderApp('/app/session');

  await waitFor(() => expect(mocks.navigateWithFreshHomeStats).toHaveBeenCalledWith('/app/home'));
  expect(mocks.completeLearningGroupAtomic).toHaveBeenCalledExactlyOnceWith('alice', 'g1', [due.id], {
    timeZone: 'Asia/Singapore',
  });
});

it.each(['review', 'learning'] as const)(
  'reports a quota failure while caching %s without losing the page',
  async (kind) => {
    if (kind === 'learning') {
      localStorage.setItem('lumina.last-learning.v1.alice', JSON.stringify('g1'));
      mocks.fetchLearningGroupSession.mockResolvedValue({
        words: [due, saved],
        completed: false,
        session: createInitialLearningSession('g1', [due, saved]),
      });
    }
    storage.setItem.mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    const storageError = vi.fn();
    window.addEventListener('lumina:storage-error', storageError, { once: true });

    renderApp(kind === 'review' ? '/app/home' : '/app/session');
    if (kind === 'review') fireEvent.click(await screen.findByRole('button', { name: '开始复习' }, { timeout: 5000 }));

    expect(await screen.findByText(kind === 'review' ? 'today' : 'today, previous')).toBeInTheDocument();
    expect(storageError).toHaveBeenCalledTimes(1);
  },
);
