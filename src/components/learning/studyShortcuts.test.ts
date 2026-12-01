import { describe, expect, it } from 'vitest';
import { isMacPlatform, isMacStudyPlatform, matchStudyShortcut } from './studyShortcuts';

const typing = { isTyping: true, inputIsEmpty: false };
const idle = { isTyping: false, inputIsEmpty: false };

function match(code: string, event: KeyboardEventInit = {}, options = { ...idle, isMac: false }) {
  return matchStudyShortcut(new KeyboardEvent('keydown', { code, ...event }), options);
}

describe('study shortcut platform', () => {
  it.each(['MacIntel', 'macOS', 'iPhone', 'iPad'])('uses Meta for %s', (platform) => {
    expect(isMacPlatform({ platform })).toBe(true);
  });

  it('prefers user agent data and falls back to the legacy platform', () => {
    expect(isMacPlatform({ platform: 'MacIntel', userAgentData: { platform: 'Windows' } })).toBe(false);
    expect(isMacPlatform({ platform: 'Win32', userAgentData: { platform: 'macOS' } })).toBe(true);
    expect(isMacPlatform({ platform: 'MacIntel', userAgentData: {} })).toBe(true);
    expect(isMacPlatform({ platform: 'Win32' })).toBe(false);
    expect(isMacPlatform()).toBe(isMacStudyPlatform);
  });
});

describe('matchStudyShortcut', () => {
  it.each([
    { isMac: true, mod: { metaKey: true }, wrongMod: { ctrlKey: true } },
    { isMac: false, mod: { ctrlKey: true }, wrongMod: { metaKey: true } },
  ])('matches physical Mod keys with isMac=$isMac even while typing', ({ isMac, mod, wrongMod }) => {
    const options = { ...typing, isMac };
    const shortcuts = [
      { code: 'Quote', event: { key: '＇' }, action: 'replay' },
      { code: 'Semicolon', event: { key: '；' }, action: 'example' },
      { code: 'Slash', event: { key: '／' }, action: 'help' },
      { code: 'Comma', event: { key: '，', shiftKey: true }, action: 'settings' },
    ];
    for (const { code, event, action } of shortcuts) {
      expect(match(code, { ...event, ...mod }, options)).toBe(action);
      expect(match(code, { ...event, ...wrongMod }, options)).toBeNull();
      expect(match(code, { ...event, ...mod, ...wrongMod }, options)).toBeNull();
      expect(match(code, { ...event, ...mod, altKey: true }, options)).toBeNull();
    }
    expect(match('KeyQ', { ...mod, key: "'" }, options)).toBeNull();
    expect(match('Quote', { ...mod, shiftKey: true }, options)).toBeNull();
    expect(match('Slash', { ...mod, shiftKey: true }, options)).toBeNull();
    expect(match('Comma', mod, options)).toBeNull();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }, { repeat: true }])(
    'ignores composition and repeat across shortcuts (%j)',
    (event) => {
      expect(match('Quote', { ...event, ctrlKey: true })).toBeNull();
      expect(match('ArrowLeft', event)).toBeNull();
      expect(match('Slash', { ...event, shiftKey: true })).toBeNull();
    },
  );

  it('allows Shift+Slash only outside text editing and uses code even for a full-width question mark', () => {
    expect(match('Slash', { key: '？', shiftKey: true })).toBe('help');
    expect(match('Slash', { key: '？', shiftKey: true }, { ...typing, isMac: false })).toBeNull();
    expect(match('Slash', { key: '？' })).toBeNull();
    expect(match('Slash', { key: '？', shiftKey: true, altKey: true })).toBeNull();
  });

  it.each([
    ['ArrowLeft', 'prev'],
    ['ArrowRight', 'next'],
  ])('supports %s when a text input is empty', (code, action) => {
    expect(match(code)).toBe(action);
    expect(match(code, {}, { ...typing, inputIsEmpty: true, isMac: false })).toBe(action);
    expect(match(code, {}, { ...typing, isMac: false })).toBeNull();
    expect(match(code, { ctrlKey: true })).toBeNull();
    expect(match(code, { metaKey: true })).toBeNull();
    expect(match(code, { shiftKey: true })).toBeNull();
    expect(match(code, { altKey: true })).toBeNull();
  });

  it('does not bind digit keys', () => {
    for (const code of ['Digit1', 'Digit4', 'Numpad1', 'Numpad4']) {
      expect(match(code)).toBeNull();
    }
  });

  it('leaves browser and OS shortcuts alone', () => {
    for (const letter of 'WTNRQLKFPDJACVXZ') {
      expect(match(`Key${letter}`, { ctrlKey: true })).toBeNull();
      expect(match(`Key${letter}`, { metaKey: true }, { ...idle, isMac: true })).toBeNull();
    }
    for (const code of ['Space', 'Period', 'Comma', 'Digit5', 'Numpad5', 'Enter', 'Escape']) {
      expect(match(code, { ctrlKey: true })).toBeNull();
      expect(match(code)).toBeNull();
    }
  });
});
