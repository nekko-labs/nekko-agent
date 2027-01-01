import { useCallback, useEffect, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { stepsFolded, WORKING_STEPS } from '@nekko-agent/shared';
import { CheckIcon, ChevronDownIcon, GlobeIcon, PencilIcon, SearchIcon, TerminalIcon, ToolStepIcon } from '../icons.js';
import { reducedMotion } from '../motion.js';
import { useWorkingSteps } from '../simpleMode.js';
import { msg, tx, useTexts } from '../texts.js';
import { radioKeys } from './primitives/radioKeys.js';
import './customizeExperience.css';

/*
 * Working steps, in Customize and in Settings > Look and layout: the three choices over two sample chats, one about
 * code and one not. The chats stay mid-reply, because that is when the choice
 * shows: finished steps fold to one line whichever is picked.
 */

type Step = { Icon: ComponentType<SVGProps<SVGSVGElement>>; text: string; what?: string; now: string };
const CHATS: Array<{ title: string; ask: string; coding: boolean; steps: Step[] }> = [
  {
    title: msg('A coding request'), ask: msg('Sign-in drops people on the home page. Fix it.'), coding: true,
    steps: [
      { Icon: SearchIcon, text: msg('Searched {what}'), what: 'redirect', now: msg('Searching the code') },
      { Icon: ToolStepIcon, text: msg('Read {what}'), what: 'auth/callback.ts', now: msg('Reading the sign-in code') },
      { Icon: PencilIcon, text: msg('Edited {what}'), what: 'auth/session.ts', now: msg('Editing the sign-in code') },
      { Icon: TerminalIcon, text: msg('Running {what}'), what: 'npm test', now: msg('Running the tests') },
    ],
  },
  {
    title: msg('Any other chat'), ask: msg('Where should we go for a quiet weekend by the sea?'), coding: false,
    steps: [
      { Icon: SearchIcon, text: msg('Searched for quiet seaside towns'), now: msg('Searching the web') },
      { Icon: GlobeIcon, text: msg('Read 3 travel guides'), now: msg('Reading travel guides') },
      { Icon: SearchIcon, text: msg('Searched for small hotels'), now: msg('Looking for small hotels') },
      { Icon: GlobeIcon, text: msg('Checking weekend trains'), now: msg('Checking weekend trains') },
    ],
  },
];
const LAST = 4;
const STEP_MS = 1300;

/** A step's words, with the file or command it names as code. */
function StepText({ text, what }: { text: string; what?: string }) {
  const [before, after] = tx(text).split('{what}');
  return <span>{before}{what && <code>{what}</code>}{after}</span>;
}

export function WorkingStepsExample() {
  useTexts();
  const [choice, setChoice] = useWorkingSteps();
  const [done, setDone] = useState(LAST);
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);
  const chats = useRef<HTMLDivElement>(null);
  const play = useCallback(() => {
    clearInterval(timer.current);
    if (reducedMotion()) { setDone(LAST); return; }
    let n = 1;
    setDone(n);
    timer.current = setInterval(() => {
      setDone(++n);
      if (n === LAST) clearInterval(timer.current);
    }, STEP_MS);
  }, []);
  // Plays once, when it is scrolled to: it sits at the foot of the page.
  useEffect(() => {
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      play();
    }, { threshold: 0.5 });
    seen.observe(chats.current!);
    return () => { seen.disconnect(); clearInterval(timer.current); };
  }, [play]);

  return <div className="steps-example">
    <div role="radiogroup" aria-label={tx('Working steps')} className="steps-choices">
      {WORKING_STEPS.map((s) => (
        <button key={s.id} type="button" role="radio" aria-checked={s.id === choice} tabIndex={s.id === choice ? 0 : -1} data-steps={s.id} className="steps-choice" onClick={() => setChoice(s.id)} onKeyDown={radioKeys}>
          <span className="steps-choice-name">{tx(s.label)}<CheckIcon className="customize-check" aria-hidden /></span>
          <span className="block text-xs text-ink-faint">{tx(s.detail)}</span>
        </button>
      ))}
    </div>
    <div ref={chats} className="steps-chats" aria-hidden="true">
      {CHATS.map((chat) => (
        <div key={chat.title} className="min-w-0">
          <div className="steps-chat-title">{tx(chat.title)}</div>
          <div className="steps-chat" data-open={!stepsFolded(choice, chat.coding)}>
            <div className="customize-ask">{tx(chat.ask)}</div>
            <div>
              <div className="steps-line">
                <ChevronDownIcon className="steps-chevron" />
                <span className="steps-now">{chat.steps.map((s, i) => <span key={s.text} data-on={i === done - 1}>{tx(s.now)}</span>)}</span>
              </div>
              <div className="steps-fold"><div>
                {chat.steps.map(({ Icon, text, what }, i) => (
                  <div key={text} className="steps-step" data-in={i < done} data-live={i === done - 1}>
                    <div><Icon className="h-3 w-3 shrink-0" /><StepText text={text} what={what} /></div>
                  </div>
                ))}
              </div></div>
            </div>
            <div className="steps-status"><span className="dots dots-lead" />{tx('Working')}<span className="steps-clock">{done * 4}s</span></div>
          </div>
        </div>
      ))}
    </div>
    <div className="mt-3 flex items-center justify-between gap-4 text-xs">
      <span className="text-ink-faint">{tx('A sample, not your chats.')}</span>
      <button type="button" className="customize-link" onClick={play}>{tx('Play again')}</button>
    </div>
  </div>;
}
