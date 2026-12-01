type PlatformInfo = { platform: string; userAgentData?: { platform?: string } };

export function isMacPlatform(
  platform: PlatformInfo | undefined = typeof navigator === 'undefined' ? undefined : navigator,
) {
  return /mac|iphone|ipad/i.test(platform?.userAgentData?.platform ?? platform?.platform ?? '');
}

export const isMacStudyPlatform = isMacPlatform();
export const studyModLabel = isMacStudyPlatform ? '⌘' : 'Ctrl+';

type StudyShortcut = 'replay' | 'example' | 'prev' | 'next' | 'settings' | 'help';

type ShortcutEvent = Pick<
  KeyboardEvent,
  'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'keyCode' | 'repeat'
>;

export function shouldIgnoreStudyKey(event: ShortcutEvent) {
  return event.isComposing || event.keyCode === 229 || event.repeat;
}

export function matchStudyShortcut(
  event: ShortcutEvent,
  { isMac, isTyping, inputIsEmpty }: { isMac: boolean; isTyping: boolean; inputIsEmpty: boolean },
): StudyShortcut | null {
  if (shouldIgnoreStudyKey(event) || event.altKey) return null;

  const { code, metaKey, ctrlKey, shiftKey } = event;
  const hasMod = isMac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
  if (hasMod) {
    if (shiftKey) return code === 'Comma' ? 'settings' : null;
    if (code === 'Quote') return 'replay';
    if (code === 'Semicolon') return 'example';
    if (code === 'Slash') return 'help';
    return null;
  }

  if (metaKey || ctrlKey) return null;
  if (shiftKey) return code === 'Slash' && !isTyping ? 'help' : null;
  if (!isTyping || inputIsEmpty) {
    if (code === 'ArrowLeft') return 'prev';
    if (code === 'ArrowRight') return 'next';
  }
  return null;
}
