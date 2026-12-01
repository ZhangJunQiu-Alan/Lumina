import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEARNING_PREFERENCES_DEFAULTS } from '../shared/learningPreferences';
import App from './App';
import type { SessionRouteViewProps } from './components/learning/SessionRouteView';
import { isMacStudyPlatform } from './components/learning/studyShortcuts';

vi.mock('./contexts/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
vi.mock('./contexts/LearningPreferencesContext', () => ({
  useLearningPreferences: () => ({ preferences: LEARNING_PREFERENCES_DEFAULTS }),
}));
vi.mock('./lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: vi.fn(),
    },
  },
}));
vi.mock('./components/shared/WhatsNewModal', () => ({ WhatsNewModal: () => null }));
vi.mock('./components/shared/AnimalPrimitives', () => ({ IslandIconButton: 'button' }));
vi.mock('./components/settings/SettingsView', () => ({ SettingsView: () => <p>普通设置页</p> }));
vi.mock('./components/learning/SessionRouteView', () => ({
  SessionRouteView: ({ sessionActions }: SessionRouteViewProps) => (
    <>
      <input aria-label="答案" />
      {sessionActions}
    </>
  ),
}));

const mod = { metaKey: isMacStudyPlatform, ctrlKey: !isMacStudyPlatform };
Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });

function AppWithRouteControl() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => void navigate('/app/settings')}>切换到普通设置页</button>
      <App />
    </>
  );
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/app/session']}>
      <Routes>
        <Route path="/app/*" element={<AppWithRouteControl />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe('study session shortcuts', () => {
  it('opens help with the physical question-mark key, closes on Esc, and restores focus', async () => {
    renderApp();
    const helpButton = await screen.findByRole('button', { name: '键盘快捷键' });
    helpButton.focus();
    expect(fireEvent.keyDown(helpButton, { code: 'Slash', key: '？', shiftKey: true })).toBe(false);

    expect(screen.getByRole('dialog', { name: '键盘快捷键' })).toHaveAttribute('aria-modal', 'true');
    const closeButton = screen.getByRole('button', { name: '关闭键盘快捷键' });
    expect(closeButton).toHaveFocus();
    expect(fireEvent.keyDown(closeButton, { code: 'Escape', isComposing: true })).toBe(true);
    expect(closeButton).toHaveFocus();

    expect(fireEvent.keyDown(closeButton, { code: 'Escape', key: 'Escape' })).toBe(false);
    expect(screen.queryByRole('dialog', { name: '键盘快捷键' })).not.toBeInTheDocument();
    expect(helpButton).toHaveFocus();

    fireEvent.click(helpButton);
    fireEvent.click(screen.getByRole('button', { name: '关闭键盘快捷键' }));
    expect(helpButton).toHaveFocus();
  });

  it('opens help and toggles settings while typing, and leaves both shortcuts inactive off the session route', async () => {
    renderApp();
    const input = await screen.findByRole('textbox', { name: '答案' });
    input.focus();
    const settingsShortcut = { ...mod, code: 'Comma', shiftKey: true };
    const helpShortcut = { ...mod, code: 'Slash' };

    expect(fireEvent.keyDown(input, { code: 'Slash', shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(input, settingsShortcut)).toBe(false);
    expect(screen.getByRole('button', { name: '关闭学习节奏设置' })).toHaveAttribute('aria-pressed', 'true');

    expect(fireEvent.keyDown(input, helpShortcut)).toBe(false);
    const closeHelp = screen.getByRole('button', { name: '关闭键盘快捷键' });
    expect(fireEvent.keyDown(closeHelp, settingsShortcut)).toBe(false);
    expect(screen.getByRole('button', { name: '打开学习节奏设置' })).toHaveAttribute('aria-pressed', 'false');
    expect(fireEvent.keyDown(closeHelp, helpShortcut)).toBe(false);
    expect(input).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '切换到普通设置页' }));
    await screen.findByText('普通设置页');
    expect(fireEvent.keyDown(window, settingsShortcut)).toBe(true);
    expect(fireEvent.keyDown(window, helpShortcut)).toBe(true);
    expect(screen.queryByRole('dialog', { name: '键盘快捷键' })).not.toBeInTheDocument();
  });
});
