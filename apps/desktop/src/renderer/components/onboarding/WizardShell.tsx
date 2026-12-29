import { useOnboardingT, type OnboardingKey } from '../../onboardingMessages.js';
import React, { useEffect, useRef } from 'react';
import { SHORTCUTS } from '../../shortcuts.js';

export interface WizardStepDef {
  id: string;
  title: string;
}

/**
 * The onboarding wizard frame: a calm, centered column laid over the whole
 * app, with step dots up top and Back / Skip / the primary button at the bottom.
 *
 * The navigation (Back, Skip, the primary button) is one centred group at the
 * bottom; Hello has no Back and puts its Terms line and button under its text.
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
  navHidden = false,
  error,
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
  /** False when the page has its own primary button. */
  showNext?: boolean;
  /** The header's top-right corner: the language picker on Hello, Sign in on You. */
  corner?: React.ReactNode;
  /** A line directly above the primary button (Hello's Terms agreement). The pair then sits under the page's content, not at the window's bottom. */
  legal?: React.ReactNode;
  /** Lay the step out in a wider column (card grids, side-by-side previews). */
  wide?: boolean;
  /** The page is still loading (Models looking at this computer, Setting up getting ready): no Back, Skip or Next, and no arrow keys, until it is. */
  navHidden?: boolean;
  /** Why the last press did not move on, said right above the buttons that try again. */
  error?: string;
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
    // Text size (Ctrl/⌘ + Plus, Minus, 0) works in setup as everywhere else: let it reach textZoom.ts.
    const key = e.nativeEvent;
    if (SHORTCUTS.textBigger.matches(key) || SHORTCUTS.textSmaller.matches(key) || SHORTCUTS.textReset.matches(key)) return;
    // Stop wizard keys from bubbling up to global shortcut listeners.
    e.stopPropagation();

    const target = e.target as HTMLElement | null;
    if (!target) return;

    // Let inputs, contenteditable regions, grids, and single-choice groups
    // handle their own arrow keys.
    if (navHidden) return;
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

  const problem = error && <p role="alert" data-setup-error className="w-full text-center text-sm" style={{ color: 'var(--danger-text)' }}>{error}</p>;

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
        <div className={`my-auto flex w-full flex-col items-center ${wide ? 'max-w-5xl' : 'max-w-xl'}`}>
          {children}
          {/* Hello: the agreement and Let's go belong to the introduction, so they follow its text. */}
          {legal && (
            <div data-testid="setup-intro-footer" className="setup-nav-dock mt-10 flex flex-col items-center gap-3">
              <p className="max-w-md text-center text-xs leading-relaxed text-ink-faint">{legal}</p>
              {problem}
              <button className="btn btn-primary" onClick={onNext}>{nextLabel ?? t('next')}</button>
            </div>
          )}
          {/* Every other page: Back, Skip and the primary button as one centred group that closes the
              form, right under its content rather than at the window's bottom edge. In a short window
              (a half-screen or small laptop) setup-nav-dock keeps it pinned in view instead of below
              the fold, so the way forward never needs a scroll to find. */}
          {!legal && !navHidden && (
            <div data-testid="setup-nav" className="setup-nav-dock mt-10 flex flex-wrap items-center justify-center gap-2">
              {problem}
              {/* Back and Skip are outlined so they read as buttons; all three are one size (setup-nav-button),
                  and only the colour tells the way forward apart. */}
              {index > 0 && <button className="btn btn-outline setup-nav-button" onClick={onBack}>{t('back')}</button>}
              {showSkipStep && (
                <button className="btn btn-outline setup-nav-button" onClick={onSkipStep}>
                  {skipLabel ?? t('skipStep')}
                </button>
              )}
              {showNext && (
                <button className="btn btn-primary setup-nav-button" onClick={onNext}>
                  {nextLabel ?? t('next')}
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
