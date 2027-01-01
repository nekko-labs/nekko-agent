import React, { useEffect, useRef } from 'react';
import type { ProviderConfig } from '@nekko-agent/shared';
import { TerminalIcon } from '../../icons.js';
import { TerminalPane } from '../TerminalPane.js';
import { useClaudeCodeStatus } from './ClaudeAgent.js';
import { claudeIdentityLine, useInlineTerminal } from './ClaudeSetup.js';
import { tx, useTexts } from '../../texts.js';

/**
 * A signed-out Claude Code's fix, on the chat's Sign-in expired notice (#3782):
 * Sign in again runs `claude auth login` for the chat's Claude account in a
 * terminal right under the notice. Claude Code opens Anthropic's sign-in page
 * in the browser; the terminal is there for the link and a pasted code. Once
 * Claude Code reports a login the terminal closes and `onSignedIn` lets the
 * notice make Retry the next step. Nekko never sees the login.
 */
export function ClaudeSignInAgain({ provider, onSignedIn }: { provider: ProviderConfig; onSignedIn: (who: string) => void }) {
  useTexts();
  const account = provider.claudeCode?.account;
  const { status, refresh } = useClaudeCodeStatus(provider.id, account);
  const terminal = useInlineTerminal(refresh);
  const done = useRef(onSignedIn);
  done.current = onSignedIn;
  // Only a login seen after Sign in again counts: a status that already read
  // signed in may be the very token Claude Code just refused.
  useEffect(() => {
    if (!terminal.term || !status?.installed || !status.loggedIn) return;
    terminal.close();
    done.current(claudeIdentityLine(status));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  return <>
    {/* Once open, the terminal's own Start again takes over. */}
    {!terminal.term && <button type="button" className="btn btn-primary shrink-0 px-3 py-0.5 text-2xs" data-notice-sign-in-again
      title={account ? tx('Sign Claude Code in again for {account}', { account }) : tx('Sign Claude Code in again')}
      onClick={() => void terminal.open('signin', account)}>
      {tx('Sign in again')}
    </button>}
    {/* Under the whole row of actions, however many there are. */}
    {terminal.term && <div className="claude-terminal order-last basis-full" data-notice-sign-in-terminal>
      <div className="claude-terminal-bar">
        <TerminalIcon className="h-4 w-4" />
        <span className="min-w-0 flex-1">{tx('Finish in your browser: Claude Code opened Anthropic’s sign-in page. No page? Open the link below, and paste any code it gives you here.')}</span>
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={terminal.retry}>{tx('Start again')}</button>
        <button type="button" className="btn btn-ghost py-1 text-xs" onClick={terminal.close}>{tx('Hide')}</button>
      </div>
      <div className="claude-terminal-body"><TerminalPane terminalId={terminal.term.id} embedded /></div>
    </div>}
  </>;
}
