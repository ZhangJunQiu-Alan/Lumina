import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { OFFICIAL_LIBRARY_DEFINITIONS } from '../../lib/officialLibrary';
import type { OfficialLibrarySummary } from '../../types';
import { OfficialLibraryPanel } from './OfficialLibraryPanel';

afterEach(cleanup);

it('lets the user retry after the resume callback handles an open failure', async () => {
  const summary: OfficialLibrarySummary = {
    progress: 0,
    nextBatchSize: 30,
    unlockedWordCount: 1,
    completedMemoryWordCount: 0,
    totalWordCount: 100,
    activeResumeCandidate: {
      groupId: 'g1',
      groupTitle: '第 1 组',
      createdAt: new Date(0).toISOString(),
      round: 'round1',
      currentIndex: 0,
      queueLength: 1,
      queueWordIds: ['w1'],
      passedQueueIndices: [],
      round1ConfirmedWordIds: [],
      lastActiveAt: new Date(0).toISOString(),
      groupCompleted: false,
      completedAt: null,
      article: null,
    },
    reinforcementCandidate: null,
    completed: false,
  };
  let finishResume!: () => void;
  const onStartLearning = vi
    .fn()
    .mockImplementationOnce(() => new Promise<void>((resolve) => (finishResume = resolve)));
  render(
    <MemoryRouter>
      <OfficialLibraryPanel
        definition={OFFICIAL_LIBRARY_DEFINITIONS[0]}
        summary={summary}
        onStartLearning={onStartLearning}
      />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: '继续学习' }));
  expect(await screen.findByText('正在恢复学习进度…')).toBeInTheDocument();
  await act(async () => finishResume());

  fireEvent.click(await screen.findByRole('button', { name: '继续学习' }));
  expect(onStartLearning.mock.calls).toEqual([['g1'], ['g1']]);
});
