import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { shouldIgnoreStudyKey, studyModLabel } from '../studyShortcuts';

const shortcutGroups = [
  {
    title: '发音',
    shortcuts: [
      { label: '重播单词发音', keys: [`${studyModLabel}'`] },
      { label: '播放或停止当前例句', keys: [`${studyModLabel};`] },
    ],
  },
  {
    title: '答题',
    shortcuts: [{ label: '提交 / 展开释义 / 下一个', keys: ['Enter'] }],
  },
  {
    title: '导航',
    shortcuts: [
      { label: '上一张词卡（输入框为空时可用）', keys: ['←'] },
      { label: '下一张词卡（输入框为空时可用）', keys: ['→'] },
    ],
  },
  {
    title: '其他',
    shortcuts: [
      { label: '打开或关闭学习设置', keys: [`${studyModLabel}Shift+,`] },
      { label: '打开或关闭快捷键面板', keys: ['?', `${studyModLabel}/`] },
      { label: '关闭快捷键面板', keys: ['Esc'] },
    ],
  },
];

export function StudyShortcutHelp({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement;
    const closeButton = closeButtonRef.current;
    closeButton?.focus();

    const keepFocus = (event: FocusEvent) => {
      if (event.target !== closeButton) closeButton?.focus();
    };
    document.addEventListener('focusin', keepFocus);
    return () => {
      document.removeEventListener('focusin', keepFocus);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/18 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-[28px] border border-white/85 bg-white p-5 text-text-primary shadow-[0_28px_70px_rgba(61,52,40,0.22)] sm:p-6"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (shouldIgnoreStudyKey(event.nativeEvent)) return;
          if (event.code === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) event.preventDefault();
          if (event.code === 'Enter' || event.code === 'NumpadEnter') event.stopPropagation();
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg font-black">
            键盘快捷键
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="关闭键盘快捷键"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/5 text-text-secondary transition-colors hover:bg-black/8"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {shortcutGroups.map(({ title, shortcuts }) => (
          <div key={title} className="mt-4 border-t border-black/6 pt-3">
            <h3 className="mb-2 text-xs font-bold text-text-secondary">{title}</h3>
            <dl className="space-y-2">
              {shortcuts.map(({ label, keys }) => (
                <div key={label} className="flex items-center justify-between gap-2">
                  <dt className="min-w-0 text-sm">{label}</dt>
                  <dd className="flex shrink-0 gap-1">
                    {keys.map((key) => (
                      <kbd
                        key={key}
                        className="rounded-md border border-black/10 bg-black/5 px-1.5 py-0.5 text-xs font-bold"
                      >
                        {key}
                      </kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </section>
    </div>,
    document.body,
  );
}

export function StudyShortcutHint({ primaryActionLabel }: { primaryActionLabel: string }) {
  const hints = [
    { key: `${studyModLabel}'`, label: '重读' },
    { key: `${studyModLabel};`, label: '例句' },
    { key: 'Enter', label: primaryActionLabel },
    { key: '← →', label: '切换' },
    { key: `${studyModLabel}/`, label: '全部快捷键' },
  ];

  return (
    <p
      aria-label="键盘快捷键提示"
      className="hidden shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-text-secondary/70 lg:flex"
    >
      {hints.map(({ key, label }) => (
        <span key={label} className="inline-flex items-center gap-1">
          <kbd className="rounded border border-black/10 bg-black/[0.03] px-1 font-sans text-[10px] font-bold">
            {key}
          </kbd>
          {label}
        </span>
      ))}
    </p>
  );
}
