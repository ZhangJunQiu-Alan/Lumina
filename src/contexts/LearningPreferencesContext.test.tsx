import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEARNING_PREFERENCES_DEFAULTS } from '../../shared/learningPreferences';
import { LearningPreferencesProvider, useLearningPreferences } from './LearningPreferencesContext';

const getLearningPreferences = vi.fn();
const getCachedLearningPreferences = vi.fn();
const saveLearningPreferences = vi.fn();

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ user: { id: 'alice' } }),
}));

vi.mock('../lib/learningPreferences', async () => {
  const shared = await vi.importActual<typeof import('../../shared/learningPreferences')>(
    '../../shared/learningPreferences',
  );
  return {
    LEARNING_PREFERENCES_DEFAULTS: shared.LEARNING_PREFERENCES_DEFAULTS,
    mergeLearningPreferences: shared.mergeLearningPreferences,
    getLearningPreferences: (userId: string) => getLearningPreferences(userId),
    getCachedLearningPreferences: (userId: string) => getCachedLearningPreferences(userId),
    saveLearningPreferences: (userId: string, preferences: unknown) => saveLearningPreferences(userId, preferences),
  };
});

function Probe() {
  const { preferences, loadError, savePreferences } = useLearningPreferences();
  return (
    <>
      <p>
        {preferences.defaultPronunciationLocale}|{String(preferences.autoPlayEnabled)}|{loadError}
      </p>
      <button type="button" onClick={() => void savePreferences({ speechPlaybackRate: 0.8 }).catch(() => {})}>
        save
      </button>
    </>
  );
}

const cached = { ...LEARNING_PREFERENCES_DEFAULTS, defaultPronunciationLocale: 'us' as const, autoPlayEnabled: true };

describe('LearningPreferencesProvider', () => {
  afterEach(cleanup);

  beforeEach(() => {
    getLearningPreferences.mockReset();
    getCachedLearningPreferences.mockReset();
    saveLearningPreferences.mockReset();
  });

  it('keeps the cached settings instead of resetting to defaults when the server read fails', async () => {
    getCachedLearningPreferences.mockReturnValue(cached);
    getLearningPreferences.mockRejectedValue(new Error('learning preferences lookup failed: JWT expired'));

    render(
      <LearningPreferencesProvider>
        <Probe />
      </LearningPreferencesProvider>,
    );

    await waitFor(() => expect(screen.getByText(/JWT expired/)).toBeTruthy());
    expect(screen.getByText(/^us\|true\|/)).toBeTruthy();
  });

  it('shows cached settings while the server read is still in flight', async () => {
    getCachedLearningPreferences.mockReturnValue(cached);
    getLearningPreferences.mockReturnValue(new Promise(() => {}));

    render(
      <LearningPreferencesProvider>
        <Probe />
      </LearningPreferencesProvider>,
    );

    await waitFor(() => expect(screen.getByText('us|true|')).toBeTruthy());
  });

  it('merges a change onto the server row when the initial read had failed', async () => {
    getCachedLearningPreferences.mockReturnValue(null);
    const serverRow = { ...cached, autoPlayRepeatCount: 2 as const };
    getLearningPreferences.mockRejectedValueOnce(new Error('JWT expired')).mockResolvedValueOnce(serverRow);
    saveLearningPreferences.mockImplementation(async (_userId: string, preferences: unknown) => preferences);

    const view = render(
      <LearningPreferencesProvider>
        <Probe />
      </LearningPreferencesProvider>,
    );
    await waitFor(() => expect(view.getByText(/JWT expired/)).toBeTruthy());

    fireEvent.click(view.getByRole('button', { name: 'save' }));

    await waitFor(() => expect(saveLearningPreferences).toHaveBeenCalledTimes(1));
    expect(saveLearningPreferences).toHaveBeenCalledWith('alice', {
      ...serverRow,
      speechPlaybackRate: 0.8,
    });
  });
});
