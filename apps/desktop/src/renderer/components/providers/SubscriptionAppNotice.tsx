import { useState } from 'react';
import { ChevronIcon, ShieldIcon, WarningIcon } from '../../icons.js';
import { tx, useTexts } from '../../texts.js';

/**
 * A subscription that runs through the vendor's own app on this computer
 * (Claude Code for a Claude plan, Antigravity CLI for a Google AI plan). The
 * app reads files and runs commands with the person's access, and what they
 * send goes to the vendor under the plan's terms. That comes with the
 * subscription, not with Nekko; this says so before they connect, and what
 * Nekko does about it sits behind a tap.
 */
export interface SubscriptionApp {
  /** The vendor's app, as the person would know it. */
  app: string;
  vendor: string;
  /** What Nekko does on top of the protections every app gets. */
  extra: readonly string[];
}

export const CLAUDE_CODE_APP: SubscriptionApp = {
  app: 'Claude Code',
  vendor: 'Anthropic',
  extra: [],
};

export const ANTIGRAVITY_APP: SubscriptionApp = {
  app: "Google's Antigravity app",
  vendor: 'Google',
  extra: [
    'Starts it with usage sharing turned off, so Nekko chats are not sent to Google as usage data.',
    'Keeps the files and terminals it opens through Nekko inside the chat’s folders.',
  ],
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

export function SubscriptionAppNotice({ app }: { app: SubscriptionApp }) {
  useTexts();
  const [open, setOpen] = useState(false);
  return (
    <div className="claude-wiz-notice" data-tone="confirm" data-subscription-notice>
      <strong><WarningIcon className="h-4 w-4" />Your plan runs through {app.app} on this computer</strong>
      <p>
        It can read and change files in the folders you chat in and run commands there, under its own settings.
        What you send, code included, goes to {app.vendor}, and {app.vendor}’s terms decide how it is used: on a personal plan that can
        include training its models and people reviewing chats. That comes with the subscription, not with Nekko.
      </p>
      <button type="button" className="claude-wiz-disclosure" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronIcon className="h-3.5 w-3.5" />{tx('What Nekko does to protect you')}
      </button>
      {open && (
        <ul className="claude-wiz-protections claude-wiz-reveal" data-subscription-protections>
          {subscriptionProtections(app).map((line) => <li key={line}><ShieldIcon className="h-3.5 w-3.5" />{line}</li>)}
        </ul>
      )}
    </div>
  );
}
