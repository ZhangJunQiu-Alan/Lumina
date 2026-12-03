import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fetchDifficultWords } from '../../lib/libraryApi';
import { NotebookView } from './NotebookView';

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'alice' } }) }));
vi.mock('../../contexts/LearningPreferencesContext', () => ({
  useLearningPreferences: () => ({ preferences: { defaultPronunciationLocale: 'uk' } }),
}));
vi.mock('../../lib/libraryApi', () => ({ fetchDifficultWords: vi.fn() }));
vi.mock('../learning/hooks/useLearningAudio', () => ({ useLearningAudio: () => ({}) }));

afterEach(cleanup);

it('replaces the load error with notebook content after a successful retry', async () => {
  vi.mocked(fetchDifficultWords).mockRejectedValueOnce(new Error('离线')).mockResolvedValueOnce([]);
  render(<NotebookView />);

  expect(await screen.findByText('加载生词本失败')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));

  expect(await screen.findByText('暂无待巩固单词')).toBeInTheDocument();
  expect(screen.queryByText('加载生词本失败')).not.toBeInTheDocument();
});
