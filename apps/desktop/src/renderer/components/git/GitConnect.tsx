import React, { useState } from 'react';
import { CONNECTOR_CATALOG, type GitPrList } from '@nekko-agent/shared';
import { ConnectorRow, useConnectorSetup } from '../ConnectorGrid.js';
import { HYPERGATE_ENTRY_ID } from '../HypergateConnector.js';
import { useStore } from '../../store.js';
import { NekkoAvatar } from '../Mascot.js';
import { PlusIcon } from '../../icons.js';
import { HostMark } from './GitParts.js';

/**
 * The Git page with nothing connected: an illustration, one line on what the
 * page does, and a tile for every Git host. GitHub and GitLab connect here,
 * with the same steps as the Connectors page; hosts the panel cannot read yet
 * ask for support, and so does a host that is not listed.
 */

/** Where "Ask for it" goes: a prefilled issue the person reads and submits themselves. */
export function hostRequestUrl(host: string, url = ''): string {
  const title = `Git panel: support ${host}`;
  const body = `I would like the Git panel to show my pull requests on ${host}.${url ? `\n\nHost: ${url}` : ''}`;
  return `https://github.com/nekko-labs/nekko-agent/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

/** Git connector kinds the panel now supports (shown as full connect steps). */
const GIT_PANEL_KINDS = ['github', 'gitlab', 'ghe', 'gitea', 'forgejo', 'bitbucket', 'azure'] as const;

/** Branches meeting at a merge, with Nekko on it. Tokens only, so it follows the theme. */
export function GitIllustration({ size = 'page' }: { size?: 'page' | 'dock' }) {
  const w = size === 'page' ? 260 : 160;
  return (
    <div className="git-art" style={{ width: w, height: w * 0.52 }} aria-hidden>
      <svg viewBox="0 0 260 136" width={w} height={w * 0.52} fill="none" strokeLinecap="round">
        <path d="M14 104H246" stroke="var(--line)" strokeWidth="2" />
        <path d="M44 104c22 0 26-58 56-58h34c22 0 30 58 52 58" stroke="var(--accent)" strokeWidth="2.5" />
        <path d="M70 104c16 0 18-28 40-28h40c18 0 22 28 36 28" stroke="var(--info)" strokeWidth="2.5" />
        {[[44, 104], [100, 46], [134, 46], [186, 104], [110, 76], [150, 76], [228, 104]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i === 3 ? 7 : 4.5} fill="var(--paper)" stroke={i === 3 ? 'var(--success)' : i > 3 && i < 6 ? 'var(--info)' : i === 6 ? 'var(--ink-faint)' : 'var(--accent)'} strokeWidth="2.5" />
        ))}
        <path d="M182.5 104l2.5 2.5 5-5.5" stroke="var(--success)" strokeWidth="2" strokeLinejoin="round" />
      </svg>
      <span className="git-art__cat"><NekkoAvatar size={size === 'page' ? 40 : 26} stationary quiet /></span>
    </div>
  );
}

function OtherHostTile() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  return (
    <div className="git-host git-host--other" data-open={open || undefined}>
      <span className="git-host__plus"><PlusIcon className="h-4 w-4" /></span>
      <span className="git-pr__text">
        <span className="git-pr__title">Another host</span>
        <span className="git-pr__detail">A company server or anything not listed above</span>
      </span>
      {!open && <button type="button" className="btn btn-ghost py-0.5 text-xs" onClick={() => setOpen(true)}>Add</button>}
      {open && (
        <form className="git-host__form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void window.nekko.openPath(hostRequestUrl(name.trim(), url.trim())); setOpen(false); } }}>
          <input className="quiet-field py-1 text-xs" aria-label="Host name" placeholder="Name, like Azure DevOps" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
          <input className="quiet-field py-1 text-xs" aria-label="Host address" placeholder="Address (optional)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <p className="git-faint">Self-managed GitLab works today: connect GitLab and give its address.</p>
          <div className="flex gap-2">
            <button type="submit" className="btn btn-primary py-0.5 text-xs" disabled={!name.trim()}>Ask for it</button>
            <button type="button" className="btn btn-ghost py-0.5 text-xs" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * The connect step: on the Git page when no host is connected. A host that
 * failed to answer says why above the tiles: paired with Hypergate, that is
 * usually Hypergate not yet allowing Nekko Agent a GitHub credential, so the
 * Hypergate tab is one click away.
 */
export function GitConnect({ errors = [] }: { errors?: GitPrList['errors'] }) {
  const setup = useConnectorSetup();
  const paired = useStore((s) => (s.settings?.mcpServers ?? []).some((m) => m.id === HYPERGATE_ENTRY_ID && m.enabled));
  const git = CONNECTOR_CATALOG.filter((m) => (GIT_PANEL_KINDS as readonly string[]).includes(m.kind));
  return (
    <div className="git-connect">
      <GitIllustration />
      <h2 className="git-connect__title">Connect a Git host</h2>
      <p className="git-connect__lede">See every open pull request you made, its checks and its comments, across all your repositories. Merge, reply and tidy branches from here.</p>
      {errors.map((e) => (
        <p key={e.provider} className="git-error" role="alert">
          {e.provider === 'github' ? 'GitHub' : 'GitLab'}: {e.message}
          {paired && /hypergate/i.test(e.message) && (
            <> <button type="button" className="git-link" onClick={() => useStore.getState().openHypergatePane()}>Open Hypergate</button></>
          )}
        </p>
      ))}
      <div className="git-hosts">
        {git.map((meta) => (
          <div key={meta.kind} className="git-host git-host--live" data-host={meta.kind}>
            <ConnectorRow meta={meta} compact {...setup.rowProps(meta.kind)} />
          </div>
        ))}
        <OtherHostTile />
      </div>
    </div>
  );
}
