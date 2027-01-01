import React, { useState } from 'react';
import { BanIcon, ChevronIcon, ShieldIcon, WarningIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';

/**
 * A subscription that runs through the vendor's own app on this computer
 * (Claude Code for a Claude plan, Antigravity CLI for a Google AI plan). The
 * app reads files and runs commands with the person's access, and what they
 * send goes to the vendor under the plan's terms. That comes with the
 * subscription, not with Nekko; this says so before they connect, with what
 * Nekko does about it and what it can't do, both open until folded.
 */
export interface SubscriptionApp {
  /** The vendor's app, as the person would know it. */
  app: string;
  vendor: string;
  /** What Nekko does on top of the protections every app gets. */
  extra: readonly string[];
  /** What Nekko can't do on this plan, on top of the limits every app has. */
  extraLimits: readonly string[];
}

export const CLAUDE_CODE_APP: SubscriptionApp = {
  app: 'Claude Code',
  vendor: 'Anthropic',
  extra: [],
  extraLimits: ['Can’t run scheduled tasks or Nekko tools on a plan without Anthropic’s approval. An API key can.'],
};

export const ANTIGRAVITY_APP: SubscriptionApp = {
  app: "Google's Antigravity app",
  vendor: 'Google',
  extra: [
    'Starts it with usage sharing turned off, so Nekko chats are not sent to Google as usage data.',
    'Keeps the files and terminals it opens through Nekko inside the chat’s folders.',
  ],
  extraLimits: [],
};

/** What Nekko does for every subscription app, verified against the launch code (no skip-permissions flag can be passed). */
export function subscriptionProtections(s: SubscriptionApp): string[] {
  return [
    `Never reads your ${s.vendor} sign-in or the app’s saved chats. The sign-in stays with the app.`,
    `Starts only the app as ${s.vendor} ships it, and never with its option to skip approvals.`,
    'Asks you before changes and commands the app asks about, following your chat’s mode.',
    'Runs it only when you send a message. Scheduled tasks stay off your plan unless you turn them on.',
    ...s.extra,
  ];
}

/** The limit that matters most, in bold at the top of the list. */
export function subscriptionRisk(s: SubscriptionApp): string {
  return `Can’t control what ${s.vendor} keeps or trains on (a risk of using this provider).`;
}

/** What else stays between the person, the app and its vendor, whatever Nekko does. */
export function subscriptionLimits(s: SubscriptionApp): string[] {
  return [
    'Can’t ask you about what the app does without asking. Anything its own settings allow runs with no prompt here.',
    'Can’t undo a command once it has run.',
    ...s.extraLimits,
  ];
}

export function SubscriptionAppNotice({ app, more }: {
  app: SubscriptionApp;
  /** A link after the last limit, to what works on this plan. */
  more?: React.ReactNode;
}) {
  useTexts();
  const limits = subscriptionLimits(app);
  return (
    <div className="claude-wiz-notice" data-tone="confirm" data-subscription-notice>
      <strong><WarningIcon className="h-4 w-4" />Your plan runs through {app.app} on this computer</strong>
      <p>
        It can read and change files in the folders you chat in and run commands there, under its own settings.
        What you send, code included, goes to {app.vendor}, and {app.vendor}’s terms decide how it is used: on a personal plan that can
        include training its models and people reviewing chats. That comes with the subscription, not with Nekko.
      </p>
      <NoticeList label={tx('What Nekko does to protect you')} id="protections">
        {subscriptionProtections(app).map((line) => <li key={line}><ShieldIcon className="h-3.5 w-3.5" />{line}</li>)}
      </NoticeList>
      <NoticeList label={tx('What Nekko can’t do for you')} id="limits">
        <li><BanIcon className="h-3.5 w-3.5" /><span><b className="font-semibold text-ink">{subscriptionRisk(app)}</b> Your {app.vendor} account settings and its terms decide that.</span></li>
        {limits.map((line, i) => (
          <li key={line}><BanIcon className="h-3.5 w-3.5" /><span>{line}{more && i === limits.length - 1 ? <> {more}</> : null}</span></li>
        ))}
      </NoticeList>
    </div>
  );
}

/** One list of the notice under its own heading, open until the person folds it. */
function NoticeList({ label, id, children }: { label: string; id: 'protections' | 'limits'; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return <>
    <button type="button" className="claude-wiz-disclosure mt-2" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <ChevronIcon className="h-3.5 w-3.5" />{label}
    </button>
    {open && <ul className="claude-wiz-protections claude-wiz-reveal" data-subscription-list={id}>{children}</ul>}
  </>;
}
