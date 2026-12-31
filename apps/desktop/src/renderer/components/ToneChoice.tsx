import { useState } from 'react';
import { saveSettings, useFreshInstructions } from '../settingsIndex.js';
import { readTone, TONES, withTone, type ExperienceTone } from '../experienceTone.js';
import { CheckIcon } from '../icons.js';
import { useStore } from '../store.js';
import { msg, tx, useTexts } from '../texts.js';
import { radioKeys } from './primitives/radioKeys.js';
import { ToneArt } from './ToneArt.js';

/** One question, answered in each tone. */
export const TONE_SAMPLES: Record<ExperienceTone, string> = {
  Default: msg('Yes. Cool the rice quickly, freeze it the same day, and use it within a month. Reheat it until it is steaming hot.'),
  Friendly: msg('You can, and future you will be so glad! Cool it quickly, pop it in the freezer the same day, and you have an easy side ready for the next month. Just reheat it until it’s steaming.'),
  Professional: msg('Yes. Cool the rice promptly and freeze it the same day in sealed portions. Use within one month, and reheat until steaming throughout.'),
  Concise: msg('Yes. Cool fast, freeze same day, use within a month. Reheat until steaming.'),
  Explanatory: msg('Yes, and speed is what matters. Rice can carry spores that grow while it sits warm, and freezing stops them. So cool it fast (a thin layer on a tray works well), freeze it the same day, and reheat until steaming. For example, rice from dinner should be in the freezer before bed.'),
};
const NAMES = Object.keys(TONES) as ExperienceTone[];

/** Customize > Tone: Nekko in each tone, and one reply that changes with it. */
export function ToneChoice() {
  useTexts();
  useFreshInstructions();
  const saved = useStore((s) => readTone(s.settings?.systemInstructions ?? ''));
  // Shown at once; the saved tone again when the save ends, so a failed one goes back.
  const [picked, setPicked] = useState<ExperienceTone | null>(null);
  const tone = picked ?? saved;
  const choose = async (next: ExperienceTone) => {
    if (next === tone) return;
    setPicked(next);
    await saveSettings({ systemInstructions: withTone(useStore.getState().settings?.systemInstructions ?? '', next) });
    setPicked((now) => (now === next ? null : now));
  };
  return <>
    <div role="radiogroup" aria-label={tx('Agent tone')} className="tone-list">
      {NAMES.map((name) => (
        <button key={name} type="button" role="radio" aria-checked={name === tone} tabIndex={name === tone ? 0 : -1} data-tone={name} className="tone-choice" onClick={() => void choose(name)} onKeyDown={radioKeys}>
          <ToneArt tone={name} />
          <span className="tone-name">{tx(name)}<CheckIcon className="customize-check" aria-hidden /></span>
        </button>
      ))}
    </div>
    <div className="tone-sample">
      <div className="customize-ask">{tx('Can I freeze cooked rice?')}</div>
      {/* All five share one place, so the page keeps its height as they change. */}
      <div className="tone-replies" aria-live="polite">
        {NAMES.map((name) => <p key={name} aria-hidden={name !== tone} data-on={name === tone}>{tx(TONE_SAMPLES[name])}</p>)}
      </div>
    </div>
  </>;
}
