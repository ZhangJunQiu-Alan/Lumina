import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ImportView } from './ImportView';

const auth = vi.hoisted(() => ({ userId: 'alice' }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: auth.userId } }) }));
vi.mock('../../lib/api', () => ({ apiFetch: vi.fn() }));
vi.mock('../../lib/importFlow', () => ({}));

let storage: { getItem: (key: string) => string | null; setItem: ReturnType<typeof vi.fn> };
beforeEach(() => {
  auth.userId = 'alice';
  const values = new Map([['manual_vocab_import_draft', 'legacy']]);
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
  };
  vi.stubGlobal('localStorage', { ...storage, removeItem: (key: string) => values.delete(key) });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const route = () => (
  <MemoryRouter>
    <ImportView />
  </MemoryRouter>
);

it('only restores the active account’s draft, including after an in-place account change', () => {
  const view = render(route());
  const input = () => screen.getByRole('textbox', { name: '待导入的单词' });
  expect(input()).toHaveValue('');
  fireEvent.change(input(), { target: { value: 'allocate' } });
  expect(storage.getItem('manual_vocab_import_draft.alice')).toBe('allocate');

  auth.userId = 'bob';
  view.rerender(route());
  expect(input()).toHaveValue('');
  fireEvent.change(input(), { target: { value: 'sustainable' } });
  expect(storage.getItem('manual_vocab_import_draft.bob')).toBe('sustainable');

  auth.userId = 'alice';
  view.rerender(route());
  expect(input()).toHaveValue('allocate');
});

it('keeps the draft editable and reports storage failure when the quota is exhausted', () => {
  const storageError = vi.fn();
  window.addEventListener('lumina:storage-error', storageError, { once: true });
  storage.setItem.mockImplementationOnce(() => {
    throw new DOMException('Storage full', 'QuotaExceededError');
  });
  render(route());

  const input = screen.getByRole('textbox', { name: '待导入的单词' });
  fireEvent.change(input, { target: { value: 'allocate' } });

  expect(input).toHaveValue('allocate');
  expect(storageError).toHaveBeenCalledTimes(1);
});
