import { useOnboardingT, type OnboardingKey } from '../../onboardingMessages.js';
import React, { useEffect, useRef } from 'react';

export interface WizardStepDef {
  id: string;
  title: string;
}

/**
 * The onboarding wizard frame: a calm, centered column laid over the whole
 * app, with step dots up top and Back / Skip / the primary button at the bottom.
 *
 * There is no skip-everything: Back is on every page after Hello, optional
 * pages carry their own Skip, and the dots only go back. Owns the keyboard
 * model: ArrowRight/ArrowLeft step through and Escape does nothing (it used to
 * skip setup entirely).
 *
 * Rendered `absolute` inside the area below the title bar so the window's own
 * controls stay reachable while the wizard is up.
 */
export function WizardShell({
  steps,
  index,
  onBack,
  onNext,
  onSkipStep,
  onGoTo,
  nextLabel,
  showSkipStep = true,
  skipLabel,
  showNext = true,
  corner,
  legal,
  wide = false,
  children,
}: {
  steps: readonly WizardStepDef[];
  index: number;
  onBack: () => void;
  onNext: () => void;
  onSkipStep: () => void;
  /** Dots only go to pages already passed. */
  onGoTo: (index: number) => void;
  nextLabel?: string;
  showSkipStep?: boolean;
  /** The per-step skip's words, e.g. "Not now" on an optional question. */
  skipLabel?: string;
  /** False when the page has its own primary button (Updates). */
  showNext?: boolean;
  /** The header's top-right corner: the language picker on Hello, Sign in on Updates. */
  corner?: React.ReactNode;
  /** A line directly above the primary button (Hello's Terms agreement); it centres the footer. */
  legal?: React.ReactNode;
  /** Lay the step out in a wider column (card grids, side-by-side previews). */
  wide?: boolean;
  children: React.ReactNode;
}) {
  const t = useOnboardingT();
  const stepRef = useRef<HTMLElement>(null);
  const step = steps[index];

  // Move focus to the new step's region so keyboard and screen-reader users
  // land on the content that just appeared rather than staying on a footer
  // button from the previous step.
  useEffect(() => {
    stepRef.current?.focus({ preventScroll: true });
  }, [index]);

  const handleKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Stop wizard keys from bubbling up to global shortcut listeners.
    e.stopPropagation();

    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Let inputs, contenteditable regions, grids, and single-choice groups
    // handle their own arrow keys.
    if (target.isContentEditable) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (target.closest('[role="grid"], [role="radiogroup"], [contenteditable]')) return;

    if (e.key === 'ArrowRight' && showNext) {
      e.preventDefault();
      onNext();
    } else if (e.key === 'ArrowLeft') {
      if (index > 0) {
        e.preventDefault();
        onBack();
      }
    }
  };

  return (
    <div
      className="absolute inset-0 z-50 flex flex-col bg-paper"
      role="dialog"
      aria-modal="true"
      aria-label={t('setup')}
      data-testid="Nekko Agent setup"
      onKeyDown={handleKey}
    >
      {/* Header: step dots centered; the corner (language, or Sign in) trails. The side columns
          share the spare width so the dots stay centred unless the corner needs more room. */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 px-6 py-5">
        <div aria-hidden="true" />
        <div className="flex items-center justify-center gap-2" role="group" aria-label={t('progress')}>
          {steps.map((s, i) => {
            const current = i === index;
            const visited = i < index;
            return (
              <button
                key={s.id}
                onClick={() => onGoTo(i)}
                disabled={i > index}
                aria-label={t('stepCount', { index: i + 1, total: steps.length, title: t(`step.${s.id}` as OnboardingKey) })}
                aria-current={current ? 'step' : undefined}
                className={`h-2.5 rounded-full transition-colors ${
                  current ? 'w-6 bg-accent' : visited ? 'w-2.5 bg-accent-soft' : 'w-2.5 bg-line'
                }`}
              />
            );
          })}
        </div>
        <div className="flex items-center justify-end gap-2 whitespace-nowrap">{corner}</div>
      </div>

      {/* Step content: a single centered column, scrolled if it ever overflows. */}
      <section
        ref={stepRef}
        tabIndex={-1}
        aria-label={t(`step.${step.id}` as OnboardingKey)}
        className="flex flex-1 justify-center overflow-y-auto px-6 py-4 outline-none"
      >
        {/* `my-auto` centers a short step but collapses to top-aligned when the
            content overflows, so nothing is clipped above the scroll area (a
            justify-center column would push the top out of reach). */}
        <div className={`my-auto flex w-full flex-col items-center ${wide ? 'max-w-5xl' : 'max-w-xl'}`}>{children}</div>
      </section>

      {/* Footer: Back on the left (never on Hello), Skip + the primary on the right. */}
      {legal ? (
        <div className="flex flex-col items-center gap-3 px-6 py-6">
          <p className="max-w-md text-center text-xs leading-relaxed text-ink-faint">{legal}</p>
          <button className="btn btn-primary" onClick={onNext}>{nextLabel ?? t('next')}</button>
        </div>
      ) : (
        <div className="flex items-center justify-between px-6 py-5">
          {index > 0 ? (
            <button className="btn btn-ghost" onClick={onBack}>{t('back')}</button>
          ) : <span aria-hidden="true" />}
          <div className="flex items-center gap-2">
            {showSkipStep && (
              <button className="btn btn-ghost" onClick={onSkipStep}>
                {skipLabel ?? t('skipStep')}
              </button>
            )}
            {showNext && (
              <button className="btn btn-primary" onClick={onNext}>
                {nextLabel ?? t('next')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
