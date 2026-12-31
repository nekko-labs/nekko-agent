import React, { useId, useState } from 'react';
import { Modal } from './primitives/Modal.js';
import { CloseIcon } from '../icons.js';
import { msg, tx, useTexts } from '../texts.js';

/** A page's first-visit guide: what it is, three short steps, and one thing to try. */
export interface PageGuide {
  /** Names the storage key and the `data-<page>-intro` hook journeys use. */
  page: string;
  /** The page's name as the rail shows it ("Skills"). */
  name: string;
  /** Defaults to "Welcome to <name>". */
  title?: string;
  eyebrow: string;
  lead: string;
  steps: [string, string][];
  tryThis: string;
  /** Defaults to "Try this". */
  tryLabel?: string;
  cta: string;
  artwork?: React.ReactNode;
}

export const introKey = (page: string) => `nekko.${page}IntroSeen`;

export function introSeen(page: string): boolean {
  try { return localStorage.getItem(introKey(page)) === '1'; } catch { return false; }
}

export function dismissIntro(page: string): void {
  try { localStorage.setItem(introKey(page), '1'); } catch { /* The guide remains dismissible without browser storage. */ }
}

/** The next visit is a first visit again. */
export function forgetIntro(page: string): void {
  try { localStorage.removeItem(introKey(page)); } catch { /* Nothing was remembered. */ }
}

/** Shown once on the first visit; `open` brings it back from the page's guide button. */
export function usePageIntro(page: string) {
  const [show, setShow] = useState(() => !introSeen(page));
  return { show, open: () => setShow(true), close: () => { dismissIntro(page); setShow(false); } };
}

export function PageIntro({ guide, onClose }: { guide: PageGuide; onClose: () => void }) {
  useTexts();
  const title = useId();
  const heading = guide.title ? tx(guide.title) : tx('Welcome to {name}', { name: tx(guide.name) });
  return <Modal title={heading} labelledBy={title} onClose={onClose} overlayClassName="p-4" className="max-h-[calc(100dvh-2rem)] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-surface shadow-2xl">
    <div {...{ [`data-${guide.page}-intro`]: '' }} className="relative p-5 sm:p-8">
      <button type="button" className="btn-icon absolute right-3 top-3" aria-label={tx('Close {name} guide', { name: tx(guide.name) })} onClick={onClose}><CloseIcon className="h-4 w-4" /></button>
      {guide.artwork && <div className="mx-auto max-w-xs">{guide.artwork}</div>}
      <p className="mt-1 text-center text-2xs font-semibold uppercase tracking-widest text-accent">{tx(guide.eyebrow)}</p>
      <h2 id={title} className="mt-2 text-center text-2xl font-semibold tracking-tight">{heading}</h2>
      <p className="mx-auto mt-3 max-w-md text-center text-sm text-ink-soft">{tx(guide.lead)}</p>
      <ol className="mt-6 grid gap-4 sm:grid-cols-3">
        {guide.steps.map(([step, text], i) => <li key={step}>
          <span className="mb-2 flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent" aria-hidden="true">{i + 1}</span>
          <h3 className="text-sm font-semibold">{tx(step)}</h3>
          <p className="mt-1 text-xs leading-relaxed text-ink-soft">{tx(text)}</p>
        </li>)}
      </ol>
      <div className="mt-6 rounded-xl border border-line bg-surface-2 p-3">
        <p className="text-xs font-semibold">{tx(guide.tryLabel ?? msg('Try this'))}</p>
        <p className="mt-1 text-sm text-ink-soft">{tx(guide.tryThis)}</p>
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-2xs text-ink-faint">{tx('You can reopen this from {name} guide.', { name: tx(guide.name) })}</p>
        <button type="button" className="btn btn-primary" onClick={onClose}>{tx(guide.cta)}</button>
      </div>
    </div>
  </Modal>;
}

/** The page's own button that reopens its guide. */
export function PageGuideButton({ name, onClick }: { name: string; onClick: () => void }) {
  return <button type="button" className="btn btn-ghost shrink-0 px-3 py-1 text-xs" onClick={onClick}>{tx('{name} guide', { name: tx(name) })}</button>;
}

export const PLUGINS_GUIDE: PageGuide = {
  page: 'plugins',
  name: msg('Plugins'),
  eyebrow: msg('Make Nekko do more'),
  lead: msg('A plugin adds something to Nekko: a look, a panel, a skill for your agents, or a link to another app.'),
  steps: [
    [msg('Look around'), msg('Pick a group on the left, or stay on All to see what is new. Open a plugin to see pictures of it.')],
    [msg('See what it can do'), 'Style only changes looks. Mod adds to the app and asks first. Full access runs a program on this computer.'],
    [msg('Change your mind'), msg('Turn a plugin off to pause it, or remove it. Everything it added goes with it.')],
  ],
  tryThis: msg('Open Themes and click one. It is on at once, and a click on another changes it back.'),
  cta: msg('Explore Plugins'),
};

export const SKILLS_GUIDE: PageGuide = {
  page: 'skills',
  name: msg('Skills'),
  eyebrow: msg('Know-how your agents can pick up'),
  lead: msg('A skill is saved know-how: the steps for one kind of task, written down once so an agent can follow them whenever that task comes up.'),
  steps: [
    [msg('The agent picks it up'), msg('When what you ask matches a skill, the agent reads it and follows its steps. You do not need to name it.')],
    [msg('Use one yourself'), msg('Open a skill to see what it does and how it runs, then press Use in chat to add it to your message.')],
    [msg('Add more'), msg('The Marketplace has more skills to add. Skills from other apps on this computer show up under Installed on their own.')],
  ],
  tryThis: msg('Open a skill that sounds useful, read its steps, and press Use in chat.'),
  cta: msg('Explore Skills'),
};

export const DESIGN_GUIDE: PageGuide = {
  page: 'design',
  name: msg('Design'),
  eyebrow: msg('Draw it or describe it'),
  lead: msg('Show the agent what you want, by drawing it or saying it, and it makes a design you can click through.'),
  steps: [
    [msg('Draw or describe'), msg('Press Sketch to draw boxes and labels, or Generate to say what you want in your own words.')],
    [msg('Get a design'), msg('The agent turns it into a working page that lands on this board as a card, saved in your project as a file.')],
    [msg('Change it'), msg('Open a card and tell it what to change, as many times as you like. Earlier versions are kept, so you can go back.')],
  ],
  tryThis: msg('Press Generate and ask for “a landing page for a neighborhood bakery”.'),
  cta: msg('Start designing'),
};

export const CONNECTORS_GUIDE: PageGuide = {
  page: 'connectors',
  name: msg('Connectors'),
  eyebrow: msg('Bring your other apps in'),
  lead: msg('Connect the apps where your work lives, then browse their resources when you need them.'),
  steps: [
    [msg('Connect an app'), 'Press Manage accounts and sign in to an app. Its details stay on this computer and are checked when you connect.'],
    [msg('Browse on demand'), msg('Choose Browse resources to view results. Save a specific snapshot if you want new chats to start with that text.')],
    [msg('Chat from a messaging app'), 'Messaging channels let you talk to an agent from an app like Telegram. Only chats you allow can reach it.'],
  ],
  tryThis: msg('Connect an app you use every day, then browse its resources and preview a snapshot.'),
  cta: msg('Explore Connectors'),
};

export const MEMORY_GUIDE: PageGuide = {
  page: 'memory',
  name: msg('Memory|what agents remember'),
  eyebrow: msg('What your agents remember'),
  lead: msg('Memory is a set of short notes your agents read before they start, so you do not have to repeat yourself.'),
  steps: [
    [msg('Notes for every chat'), msg('Global notes are read by every chat. Workspace notes are read only by chats in that workspace.')],
    [msg('Agents add to it'), msg('When an agent learns something lasting about you, it saves a note and shows a card in the chat.')],
    [msg('You stay in charge'), 'Open any note to change or delete it, or press + to write your own. Private chats read none of it.'],
  ],
  tryThis: msg('Press + and write one note about how you like answers, for example “Keep replies short”.'),
  cta: msg('Explore Memory'),
};
