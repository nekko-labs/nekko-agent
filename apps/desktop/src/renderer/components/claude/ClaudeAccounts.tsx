import React, { useEffect, useState } from 'react';
import type { ClaudeCodeIdentity, ClaudeCodeStatus, ProviderConfig } from '@nekko-agent/shared';
import { sameClaudeLogin } from '@nekko-agent/shared';
import { accountIdentity, identityLine } from '../../providerAccounts.js';
import { ClaudeSignInAgain } from './ClaudeSignInAgain.js';
import { claudeProfileConflict } from './claudeProfiles.js';
import { tx, useTexts } from '../../texts.js';

/**
 * "Add another Claude account": what is connected already, what this computer
 * is signed in to but Nekko is not using, and a sign-in aimed at one email.
 * Anthropic's page signs in whoever the browser is on, so without that aim
 * "another account" quietly comes back as the same one.
 */

/** A Claude Code folder: an account name, or null for the usual `~/.claude`. */
export type ClaudeFolder = string | null;

export interface FoundLogin { folder: ClaudeFolder; status: ClaudeCodeStatus }
export interface FoundLogins {
  /** Folders signed in to a Claude plan that no saved account uses. */
  found: FoundLogin[];
  /** An unused, signed-out folder; undefined if none could be confirmed. */
  free: ClaudeFolder | undefined;
}

/** How many of Nekko's numbered folders are looked at. */
const MAX_FOLDERS = 13;

export function claudeFolderInUse(providers: ProviderConfig[], folder: ClaudeFolder): boolean {
  return folder === null
    ? providers.some((p) => p.kind === 'claude-code' && !p.claudeCode?.account)
    : !!claudeProfileConflict(providers, folder);
}

/**
 * Asks Claude Code about each folder Nekko signs accounts in to, up to the
 * first one that is signed out. It reads `claude auth status` only.
 */
export async function findClaudeLogins(
  providers: ProviderConfig[],
  read: (folder: ClaudeFolder) => Promise<ClaudeCodeStatus>,
): Promise<FoundLogins> {
  const numbered = Array.from({ length: MAX_FOLDERS }, (_, i) => `account-${i + 2}`);
  const found: FoundLogin[] = [];
  for (const folder of [null, ...numbered]) {
    if (claudeFolderInUse(providers, folder)) continue;
    const status = await read(folder).catch(() => null);
    if (!status?.installed) continue;
    if (!status.loggedIn && !status.message) return { found, free: folder };
    if (status.loggedIn && status.auth === 'subscription') found.push({ folder, status });
  }
  return { found, free: undefined };
}

export type KnownIdentity = ClaudeCodeIdentity & { label: string };

/** Found logins worth offering: not connected already, and each account once. */
export function addableLogins(found: FoundLogin[], connected: readonly ClaudeCodeIdentity[]): FoundLogin[] {
  const out: FoundLogin[] = [];
  for (const f of found) {
    const who = identityOf(f.status);
    if (!who?.email || connected.some((c) => sameClaudeLogin(who, c)) || out.some((o) => sameClaudeLogin(who, identityOf(o.status)!))) continue;
    out.push(f);
  }
  return out;
}

const identityOf = (s: ClaudeCodeStatus): ClaudeCodeIdentity | null => (s.installed && s.loggedIn ? s : null);

/**
 * An email safe to hand to `claude auth login --email`: the terminal runs it
 * as a command line, so nothing a shell could read as more than one word.
 */
export function signInEmail(typed: string): string | undefined {
  const email = typed.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._+-]*@[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z]{2,}$/.test(email) ? email : undefined;
}

export function useFoundLogins(active: boolean, providers: ProviderConfig[]): FoundLogins | null {
  const [logins, setLogins] = useState<FoundLogins | null>(null);
  const key = providers.filter((p) => p.kind === 'claude-code').map((p) => `${p.id}|${p.claudeCode?.account ?? ''}`).join(',');
  useEffect(() => {
    if (!active) return;
    let live = true;
    setLogins(null);
    void findClaudeLogins(providers, (folder) => window.nekko.getClaudeCodeStatus(undefined, folder ?? undefined)).then((r) => { if (live) setLogins(r); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key]);
  return logins;
}

/** One account in words: "Personal · Max" over its email. */
function Who({ provider, status }: { provider?: ProviderConfig; status?: ClaudeCodeStatus | null }) {
  const identity = accountIdentity(provider ?? { id: '', kind: 'claude-code', label: '', baseUrl: '', enabled: true }, { claude: status });
  return (
    <span className="min-w-0 flex-1">
      <strong>{identityLine(identity)}</strong>
      {identity.email && <small>{identity.email}</small>}
    </span>
  );
}

export function ClaudeAccounts({ connected, statuses, addable, canSignIn = true, email, onEmail, onUse, onSignedInAgain }: {
  connected: ProviderConfig[];
  statuses: Record<string, ClaudeCodeStatus>;
  addable: FoundLogin[];
  canSignIn?: boolean;
  email: string;
  onEmail: (email: string) => void;
  onUse: (folder: ClaudeFolder) => void;
  onSignedInAgain: () => void;
}) {
  useTexts();
  const emailOf = (p: ProviderConfig) => { const s = statuses[p.id]; return (s?.installed && s.loggedIn ? s.email : p.account?.email) ?? ''; };
  const typed = email.trim().toLowerCase();
  const already = !!typed && connected.some((p) => emailOf(p).toLowerCase() === typed);
  const bad = !!typed && !signInEmail(email);
  return <>
    <h3>{tx('Add another Claude account')}</h3>
    {connected.length > 0 && (
      <div className="claude-accounts" role="group" aria-label={tx('Connected now')} data-claude-accounts="connected">
        <h4>{tx('Connected now')}</h4>
        {connected.map((p) => {
          const s = statuses[p.id];
          const out = s ? s.installed && !s.loggedIn : p.account?.signedIn === false;
          return (
            <div key={p.id} className="claude-account">
              <Who provider={p} status={s} />
              {out
                ? <ClaudeSignInAgain provider={p} onSignedIn={onSignedInAgain} />
                : <span className="claude-wiz-meta"><span className="claude-wiz-dot" />{tx('Connected')}</span>}
            </div>
          );
        })}
      </div>
    )}
    {addable.length > 0 && (
      <div className="claude-accounts" role="group" aria-label={tx('Already signed in on this computer')} data-claude-accounts="found">
        <h4>{tx('Already signed in on this computer')}</h4>
        {addable.map((f) => (
          <div key={f.folder ?? ''} className="claude-account">
            <Who status={f.status} />
            <button type="button" className="btn" onClick={() => onUse(f.folder)}>{tx('Add')}</button>
          </div>
        ))}
      </div>
    )}
    {canSignIn && <label className="claude-accounts">
      <h4>{tx('Sign in to a different one')}</h4>
      <input className="quiet-field" type="email" autoComplete="off" spellCheck={false} value={email} placeholder={tx('Email of the account to add')}
        aria-invalid={bad || undefined} onChange={(e) => onEmail(e.target.value)} />
    </label>}
    <p className="claude-wiz-faint" data-claude-accounts-hint>
      {!canSignIn ? tx('No unused Claude Code folder is confirmed signed out.') : already
        ? tx('This email is connected. To add its other plan or organization, pick that one when Anthropic asks.')
        : tx('Your browser may still be on an account you already added. If Anthropic’s page shows that one, switch accounts there.')}
    </p>
  </>;
}
