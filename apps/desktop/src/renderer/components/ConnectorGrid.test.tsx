import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null } }); });
import { CONNECTOR_CATALOG, connectorVia, type ConnectorKind } from '@nekko-agent/shared';
import { RepoChoice } from './ConnectorRepos.js';
import { SIGN_IN_KINDS } from '../connectorAccounts.js';
import { ConnectorGrid, ConnectorRow, type SetupStage, canConnect, firstStage, githubTokenUrl, gitlabTokenUrl, recognizesToken } from './ConnectorGrid.js';

const meta = (kind: ConnectorKind) => CONNECTOR_CATALOG.find((c) => c.kind === kind)!;
const noop = () => {};
const row = (kind: ConnectorKind, stage: SetupStage, extra: Partial<React.ComponentProps<typeof ConnectorRow>> = {}) =>
  renderToStaticMarkup(
    <ConnectorRow
      meta={meta(kind)} compact={false} connected={false} stage={stage} token="" fields={{}} busy={false}
      onStart={noop} onStage={noop} onToken={noop} onField={noop} onConnect={noop} onDisconnect={noop}
      {...extra}
    />,
  );

describe('the Nekko Labs tag', () => {
  it('marks only Floop in the catalog, by an explicit flag', () => {
    expect(CONNECTOR_CATALOG.filter((c) => c.nekkoLabs).map((c) => c.kind)).toEqual(['floop']);
  });

  it('shows "Nekko Labs" with a hover title on Floop and on no other row', () => {
    const floop = row('floop', 'closed');
    expect(floop).toContain('>Nekko Labs<');
    expect(floop).toContain('title="Made by Nekko Labs"');
    expect(row('github', 'closed')).not.toContain('Nekko Labs');
    expect(row('floop', 'closed', { connected: true })).toContain('>Nekko Labs<');
    const grid = renderToStaticMarkup(<ConnectorGrid />);
    expect(grid.match(/>Nekko Labs</g)?.length).toBe(1);
  });
});

describe('connectors Hypergate serves', () => {
  it('connects through Hypergate first, with the key one step aside', () => {
    const closed = row('floop', 'closed');
    expect(closed).toContain('>Connect<');
    expect(closed).toContain('>Use a key<');
    expect(row('linear', 'closed')).not.toContain('>Use a key<');
  });

  it('says a connection comes through Hypergate, and whose it is', () => {
    const html = row('floop', 'closed', { connected: true, config: { kind: 'floop', connected: true, settings: { via: 'hypergate', account: 'Philip' } } });
    expect(html).toContain('data-via="hypergate"');
    expect(html).toContain('Through Hypergate · Philip');
    expect(html).toContain('>Disconnect<');
    expect(row('floop', 'closed', { connected: true, config: { kind: 'floop', connected: true, settings: { via: 'hypergate' } } })).toContain('>Through Hypergate<');
    expect(row('floop', 'closed', { connected: true })).toContain('Connected · On demand');
  });

  it('reads where a saved entry comes from only when it says Hypergate', () => {
    expect(connectorVia({ kind: 'floop', connected: true, settings: { via: 'hypergate', account: 'Philip' } })).toEqual({ via: 'hypergate', account: 'Philip' });
    expect(connectorVia({ kind: 'floop', connected: true, token: 't', settings: { url: 'https://x' } })).toBeUndefined();
    expect(connectorVia(undefined)).toBeUndefined();
  });
});

describe('one-click connector setup (#2492)', () => {
  it('starts every connector as one Connect button with no key field', () => {
    const html = renderToStaticMarkup(<ConnectorGrid />);
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('<input');
    // The six services that sign in show as accounts (one Connect each under Not connected); their key cards moved into the wizard.
    // Off a Mac (no desktop shell here), Apple Notes and Reminders are left out.
    const here = CONNECTOR_CATALOG.filter((m) => m.platform !== 'mac');
    expect(html.match(/>Connect</g)?.length).toBe(here.length - SIGN_IN_KINDS.size + 6);
    expect(html).not.toContain('data-connector="applenotes"');
  });

  it('opens on where to get the key, and asks for it only at the next step', () => {
    const source = row('github', 'source');
    expect(source).toContain('Create a token on GitHub');
    expect(source).toContain('I already have one');
    expect(source).not.toContain('type="password"');

    const paste = row('github', 'paste');
    expect(paste).toContain('Paste it here');
    expect(paste).toContain('type="password"');
    expect(paste).toContain('Open it again');
  });

  it('asks a self-managed GitLab for its address before opening the token page', () => {
    expect(row('gitlab', 'source')).toContain('aria-label="GitLab Your own GitLab (optional)"');
    expect(row('gitlab', 'paste')).toContain('aria-label="GitLab token"');
  });

  it('skips the key step for a connector without one', () => {
    expect(firstStage('tasksfile')).toBe('paste');
    const html = row('tasksfile', 'paste');
    expect(html).toContain('Point it at your file');
    expect(html).not.toContain('type="password"');
  });

  it('offers a manual GitHub token path without requiring sign-in detection', () => {
    expect(row('github', 'closed')).toContain('Use a token');
    expect(row('gitlab', 'closed')).not.toContain('Use a token');
  });

  it('fills in the token pages that take a name and scopes', () => {
    const gh = new URL(githubTokenUrl());
    expect(gh.pathname).toBe('/settings/tokens/new');
    expect(gh.searchParams.get('description')).toBe('Nekko Agent');
    expect(gh.searchParams.get('scopes')).toBe('repo,read:org');
    expect(gitlabTokenUrl()).toBe('https://gitlab.com/-/user_settings/personal_access_tokens?name=Nekko%20Agent&scopes=api');
    expect(gitlabTokenUrl(' https://git.example.com/ ')).toBe('https://git.example.com/-/user_settings/personal_access_tokens?name=Nekko%20Agent&scopes=api');
  });

  it('connects on paste only for an unmistakable key', () => {
    expect(recognizesToken('github', 'ghp_0123456789abcdefABCDEF0123456789abcd')).toBe(true);
    expect(recognizesToken('github', 'github_pat_11ABCDEFG0_abcdefghijklmnopqrstuvwxyz')).toBe(true);
    expect(recognizesToken('github', 'glpat-0123456789abcdefghij')).toBe(false);
    expect(recognizesToken('gitlab', 'glpat-0123456789abcdefghij')).toBe(true);
    expect(recognizesToken('slack', 'xoxb-1234-5678-abcdefghijklmnop')).toBe(true);
    expect(recognizesToken('discord', 'anything-at-all-long-enough-here')).toBe(false);
    // Jira still needs its site and email, so a pasted token alone cannot connect.
    expect(canConnect('jira', 'tok', {})).toBe(false);
  });
});

describe('choosing GitHub repositories (#2562)', () => {
  const list = {
    repos: ['nekko-labs/nekko-agent', 'nekko-labs/floop', 'ermish/notes', 'acme/site'].map((fullName) => ({
      provider: 'github' as const, id: fullName, fullName, cloneUrl: '', webUrl: '', defaultBranch: 'main', private: fullName === 'ermish/notes', description: '', updatedAt: '',
    })),
    providers: [{ kind: 'github' as const }],
  };

  it('starts closed with a count', () => {
    const html = renderToStaticMarkup(<RepoChoice kind="github" list={list} exclusions={{ excludedRepos: [], excludedOwners: [] }} onChange={noop} />);
    expect(html).toContain('Repositories');
    expect(html).toContain('>4<');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Remove org');
  });

  it('groups under each owner with Remove org, and lists what was removed', () => {
    const html = renderToStaticMarkup(
      <RepoChoice kind="github" list={list} exclusions={{ excludedRepos: ['nekko-labs/floop'], excludedOwners: ['acme'] }} onChange={noop} startOpen />,
    );
    expect(html).toContain('2 of 4');
    expect(html).toContain('data-repo-group="ermish"');
    expect(html).toContain('data-repo-group="nekko-labs"');
    expect(html).not.toContain('data-repo-group="acme"');
    expect(html).toContain('aria-label="Remove nekko-labs"');
    expect(html).toContain('data-repo-group="removed"');
  });

  it('shows the provider error instead of an empty list', () => {
    const html = renderToStaticMarkup(
      <RepoChoice kind="github" list={{ repos: [], providers: [{ kind: 'github', error: 'Reconnect GitHub' }] }} exclusions={{ excludedRepos: [], excludedOwners: [] }} onChange={noop} startOpen />,
    );
    expect(html).toContain('Reconnect GitHub');
    expect(html).not.toContain('No repositories reachable');
  });
});

describe('on-demand connector resources', () => {
  it.each(CONNECTOR_CATALOG.map((c) => c.kind))('lets a connected %s browse without preselecting a result', (kind) => {
    const html = row(kind, 'closed', { connected: true });
    expect(html).toContain('On demand');
    expect(html).toContain('Browse resources');
    expect(html).not.toContain('Add to every new chat');
  });

  it('offers Git repository choices separately from snapshot browsing', () => {
    const html = row('github', 'closed', { connected: true, exclusions: { excludedRepos: [], excludedOwners: [] }, onExclude: noop });
    expect(html).toContain('Browse resources');
    expect(html).toContain('Repositories');
    expect(html).not.toContain('No repositories reachable');
  });

  it('keeps resource browsing out of onboarding and disconnected rows', () => {
    expect(row('linear', 'closed', { connected: true, compact: true })).not.toContain('Browse resources');
    expect(row('linear', 'closed')).not.toContain('Browse resources');
  });
});

describe('connector groups', () => {
  it('lists every key connector once, under its group, in the groups order', () => {
    const html = renderToStaticMarkup(<ConnectorGrid />);
    const at = (s: string) => html.indexOf(s);
    // Docs and files holds only services that sign in now, so the group is gone until a key connector joins it.
    const labels = ['Git providers', 'Project management', 'Chat and email'];
    for (const l of labels) expect(html, l).toContain(`>${l}</h3>`);
    expect(html).not.toContain('>Docs and files</h3>');
    expect(labels.map((l) => at(`>${l}<`))).toEqual([...labels.map((l) => at(`>${l}<`))].sort((a, b) => a - b));
    for (const c of CONNECTOR_CATALOG.filter((m) => !SIGN_IN_KINDS.has(m.kind) && m.platform !== 'mac')) expect(html.split(`data-connector="${c.kind}"`).length - 1, c.kind).toBe(1);
    for (const kind of SIGN_IN_KINDS) expect(html, kind).not.toContain(`data-connector="${kind}"`);
    // GitHub sits under Git providers, Asana under Project management, Slack under Chat and email.
    expect(at('data-connector="github"')).toBeLessThan(at('>Project management<'));
    expect(at('data-connector="asana"')).toBeGreaterThan(at('>Project management<'));
    expect(at('data-connector="slack"')).toBeGreaterThan(at('>Chat and email<'));
  });

  it('puts extra groups after the catalog', () => {
    const html = renderToStaticMarkup(<ConnectorGrid><section data-extra>Gateways</section></ConnectorGrid>);
    expect(html.indexOf('data-extra')).toBeGreaterThan(html.indexOf('data-connector="slack"'));
  });

  it('keeps the old key cards in onboarding, without the sign-in only kinds', () => {
    const html = renderToStaticMarkup(<ConnectorGrid compact />);
    expect(html).toContain('data-connector="gmail"');
    expect(html).not.toContain('data-connector="gcal"');
    expect(html).not.toContain('data-connector-accounts');
  });
});
