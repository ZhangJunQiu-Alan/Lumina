import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { slideIn } from '../../../lib/motion';
import { ChevronRight, Loader2, XCircle } from 'lucide-react';
import type { PronunciationLocale, Word } from '../../../types';
import { ExampleSentenceList } from '../../shared/ExampleSentenceList';
import { cx, PronunciationReplayButton, RoundIndicator, WordSenseList } from '../../shared/LearningUI';
import { renderProgressBar } from '../Round1Cards';
import { StudyShortcutHint } from './StudyShortcutHelp';

export interface Round2ViewProps {
  viewedWord: Word;
  viewIndex: number;
  cardDirection: 1 | -1;
  audioLocale: PronunciationLocale;
  isPronunciationPlaying: boolean;
  displayedPhonetic: string;
  onPlayAudio: () => void;
  canPlayExampleAudio: boolean;
  activeExampleKey: string | null;
  onPlayExampleSentence: (sentence: string, key: string) => void;
  isViewingHistory: boolean;
  shouldShowRound3Answer: boolean;
  round3ExampleSentence: string;
  round3ExampleKey: string;
  showAnswer: boolean;
  isSubmittingAttempt: boolean;
  submitErrorBanner: React.ReactNode;
  onRound3PrimaryAction: () => void;
  onRound3Unknown: () => void;
  onCardTouchStart: (e: React.TouchEvent) => void;
  onCardTouchEnd: (e: React.TouchEvent) => void;
  onCardTouchCancel: () => void;
  sessionLeadingAction?: React.ReactNode;
  sessionActions?: React.ReactNode;
  displayProgressIndex: number;
  progressQueueLength: number;
  leftNavigationButton: React.ReactNode;
  rightNavigationButton: React.ReactNode;
  wordActionMenu: React.ReactNode;
  actionFeedbackToast: React.ReactNode;
  reportIssueSheet: React.ReactNode;
}

export const Round2View: React.FC<Round2ViewProps> = ({
  viewedWord,
  viewIndex,
  cardDirection,
  audioLocale,
  isPronunciationPlaying,
  displayedPhonetic,
  onPlayAudio,
  canPlayExampleAudio,
  activeExampleKey,
  onPlayExampleSentence,
  isViewingHistory,
  shouldShowRound3Answer,
  round3ExampleSentence,
  round3ExampleKey,
  showAnswer,
  isSubmittingAttempt,
  submitErrorBanner,
  onRound3PrimaryAction,
  onRound3Unknown,
  onCardTouchStart,
  onCardTouchEnd,
  onCardTouchCancel,
  sessionLeadingAction,
  sessionActions,
  displayProgressIndex,
  progressQueueLength,
  leftNavigationButton,
  rightNavigationButton,
  wordActionMenu,
  actionFeedbackToast,
  reportIssueSheet,
}) => {
  return (
    <div className="relative w-full max-w-4xl mx-auto flex h-full min-h-0 flex-col items-center">
      {wordActionMenu}
      {actionFeedbackToast}
      {reportIssueSheet}
      <div className="flex w-full max-w-3xl items-center gap-2">
        {sessionLeadingAction && <div className="shrink-0">{sessionLeadingAction}</div>}
        <RoundIndicator type="round2" className="min-w-0 flex-1" />
        {sessionActions}
      </div>
      <div className="grid w-full flex-1 min-h-0 grid-cols-[minmax(0,1fr)] items-stretch gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-3">
        <div className="hidden items-center sm:flex">{leftNavigationButton}</div>

        <motion.div
          key={`${viewedWord.id}:${viewIndex}`}
          {...slideIn(cardDirection)}
          onTouchStart={onCardTouchStart}
          onTouchEnd={onCardTouchEnd}
          onTouchCancel={onCardTouchCancel}
          style={{ touchAction: 'pan-y' }}
          className="w-full flex min-h-0 flex-col items-center justify-center py-[var(--layout-space)]"
        >
          <motion.div
            initial={{ y: -10, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            className="mb-4 flex max-w-full flex-wrap items-baseline justify-center gap-x-3 gap-y-1"
          >
            <div className="max-w-full text-center text-[clamp(2.5rem,1.75rem+3vw,4.5rem)] font-black leading-tight text-text-primary [overflow-wrap:anywhere]">
              {viewedWord.word}
            </div>
            {displayedPhonetic && (
              <span className="max-w-full text-sm font-medium text-text-secondary [overflow-wrap:anywhere] sm:text-base">
                {displayedPhonetic}
              </span>
            )}
            <PronunciationReplayButton isPlaying={isPronunciationPlaying} onPlay={onPlayAudio} />
          </motion.div>

          <div className="text-sm font-bold text-text-secondary uppercase tracking-widest mb-8">
            {viewedWord.pos_tags[0]}
          </div>

          <AnimatePresence>
            {shouldShowRound3Answer && (
              <motion.div
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="mt-4 text-center"
              >
                <div className="[&_span]:bg-black/5">
                  <WordSenseList word={viewedWord} centered />
                </div>
                {round3ExampleSentence && (
                  <div className="mx-auto mt-4 w-full max-w-xl">
                    <ExampleSentenceList
                      hasStudyShortcut
                      items={[
                        {
                          key: round3ExampleKey,
                          sentence: round3ExampleSentence,
                        },
                      ]}
                      locale={audioLocale}
                      activeExampleKey={activeExampleKey}
                      canPlayAudio={canPlayExampleAudio}
                      onPlayExample={({ sentence, key }) => {
                        onPlayExampleSentence(sentence, key);
                      }}
                      emptyMessage="暂无例句。"
                      variant="inline"
                    />
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {!shouldShowRound3Answer && (
            <p className="text-text-secondary/40 text-sm mt-8">先自己判断，再决定要不要展开答案。</p>
          )}
        </motion.div>

        <div className="hidden items-center sm:flex">{rightNavigationButton}</div>
      </div>

      {renderProgressBar(displayProgressIndex, progressQueueLength)}

      <div className="w-full max-w-3xl space-y-3 px-4 pb-4 sm:pb-8">
        {submitErrorBanner}
        <div
          className={cx(
            'grid gap-3',
            showAnswer && !isViewingHistory ? 'sm:grid-cols-[minmax(0,0.72fr)_minmax(0,1fr)]' : 'grid-cols-1',
          )}
        >
          {showAnswer && !isViewingHistory && (
            <button
              type="button"
              onClick={onRound3Unknown}
              disabled={isSubmittingAttempt}
              className="flex w-full items-center justify-center gap-2 rounded-2xl border border-apple-red/20 bg-apple-red/10 px-5 py-4 font-bold text-apple-red transition-all hover:scale-[1.01] hover:bg-apple-red/15 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
            >
              {isSubmittingAttempt ? <Loader2 className="h-5 w-5 animate-spin" /> : <XCircle className="h-5 w-5" />}
              不认识
            </button>
          )}
          <button
            type="button"
            onClick={onRound3PrimaryAction}
            disabled={isViewingHistory || isSubmittingAttempt}
            className="w-full py-4 bg-[#0ea5e9] text-white font-bold rounded-2xl flex items-center justify-center gap-2 shadow-[0_16px_34px_rgba(14,165,233,0.22)] hover:scale-[1.01] hover:bg-[#0284c7] active:scale-[0.99] transition-all disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100 disabled:hover:bg-[#0ea5e9]"
          >
            {isViewingHistory ? '回看中' : isSubmittingAttempt ? '正在保存…' : showAnswer ? '继续下一个词' : '展开释义'}
            {isSubmittingAttempt ? <Loader2 className="w-5 h-5 animate-spin" /> : <ChevronRight className="w-5 h-5" />}
          </button>
        </div>
        <StudyShortcutHint primaryActionLabel="展开 / 继续" />
      </div>
    </div>
  );
};
