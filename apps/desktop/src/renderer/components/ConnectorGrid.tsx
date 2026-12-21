import React, { useEffect, useState } from 'react';
import { NekkoLabsTag } from './NekkoLabsTag.js';
import type { ConnectorConfig, ConnectorKind, ConnectorMeta, RepoExclusions } from '@nekko-agent/shared';
import { CONNECTOR_CATALOG, CONNECTOR_GROUPS, GATEWAY_KINDS, connectorVia, connectorOnPlatform } from '@nekko-agent/shared';
import { hostPlatform } from '../hostPlatform.js';
import { ConnectorIcon } from '../connectorIcons.js';
import { CheckIcon, ChevronIcon } from '../icons.js';
import { STATUS_TEXT } from '../tokens.js';
import { type ConnectPhase, type ConnectorHealth, type StatusLine, connectedLine, connectingLine, connectorFacts } from '../connectorStatus.js';
import { Group, StatusDot } from './primitives/index.js';
import { ConnectorRepos } from './ConnectorRepos.js';
import { ConnectorChatDefaults } from './ConnectorChatDefaults.js';
import { exclusionsOf } from '../connectorRepos.js';
import { useStore } from '../store.js';
import { ConnectorAccountsSection, useConnectorAccounts } from './ConnectorAccounts.js';
import { SIGN_IN_ONLY_KINDS, keyCardKinds } from '../connectorAccounts.js';

/** Step one of a setup: where the key comes from, as one button. */
interface KeySource {
  /** The button: "Create a token on GitHub". */
  action: string;
  /** One line under it. */
  hint: string;
  /** The page to open; `fields` lets a self-managed instance point at itself. */
  url: (fields: Record<string, string>) => string;
}

const at = (url: string) => () => url;

/** The token pages that take the name and scopes in the URL open with them filled in. */
export function githubTokenUrl(): string {
  return 'https://github.com/settings/tokens/new?description=Nekko%20Agent&scopes=repo,read:org';
}

export function gitlabTokenUrl(site?: string): string {
  const base = (site?.trim() || 'https://gitlab.com').replace(/\/+$/, '');
  return `${base}/-/user_settings/personal_access_tokens?name=Nekko%20Agent&scopes=api`;
}

export function gheTokenUrl(site?: string): string {
  const base = (site?.trim() || 'https://github.example.com').replace(/\/+$/, '');
  return `${base}/settings/tokens/new?description=Nekko%20Agent&scopes=repo,read:org`;
}

export function giteaTokenUrl(site?: string): string {
  const base = (site?.trim() || 'https://your-gitea.example.com').replace(/\/+$/, '');
  return `${base}/user/settings/applications`;
}

export function bitbucketAppPasswordUrl(): string {
  return 'https://bitbucket.org/account/settings/app-passwords/new';
}

export function azurePatUrl(org?: string): string {
  const base = org?.trim() ? `https://dev.azure.com/${org.trim().replace(/^https?:\/\/dev\.azure\.com\//, '').split('/')[0]}` : 'https://dev.azure.com';
  return `${base}/_usersSettings/tokens`;
}

export const KEY_SOURCE: Record<ConnectorKind, KeySource> = {
  github: { action: 'Create a token on GitHub', hint: 'The name and access are filled in. Press Generate token at the bottom, then copy it.', url: githubTokenUrl },
  gitlab: { action: 'Create a token on GitLab', hint: 'The name and the api scope are filled in. Press Create token, then copy it.', url: (f) => gitlabTokenUrl(f.site) },
  ghe: { action: 'Create a token on your GHE instance', hint: 'Enter your instance address first. The name and access are filled in; press Generate token and copy it.', url: (f) => gheTokenUrl(f.site) },
  gitea: { action: 'Create an API token in Gitea', hint: 'Enter the instance address first. In Gitea: Settings, Applications, Manage Access Tokens.', url: (f) => giteaTokenUrl(f.site) },
  forgejo: { action: 'Create an API token in Forgejo', hint: 'Enter the instance address first. In Forgejo: Settings, Applications, Manage Access Tokens.', url: (f) => giteaTokenUrl(f.site) },
  bitbucket: { action: 'Create an app password on Bitbucket', hint: 'Bitbucket: Personal settings, App passwords. Enable Repositories:Read and Pull requests:Read and Write.', url: bitbucketAppPasswordUrl },
  azure: { action: 'Create a PAT in Azure DevOps', hint: 'Enter the organization URL first. In Azure DevOps: User settings, Personal access tokens, New Token. Scopes: Code (read), Pull Requests (read & write).', url: (f) => azurePatUrl(f.orgUrl) },
  linear: { action: 'Create an API key in Linear', hint: 'Settings, Security & access, New API key.', url: at('https://linear.app/settings/api') },
  slack: { action: 'Get a token from your Slack app', hint: 'A bot or user token (xoxb- or xoxp-) with channels:read and search:read.', url: at('https://api.slack.com/apps') },
  discord: { action: 'Get a bot token from Discord', hint: 'Developer Portal, your app, Bot, Reset Token.', url: at('https://discord.com/developers/applications') },
  jira: { action: 'Create a Jira API token', hint: 'id.atlassian.com, Security, Create and manage API tokens.', url: at('https://id.atlassian.com/manage-profile/security/api-tokens') },
  teams: { action: 'Add an incoming webhook in Teams', hint: 'Channel, Manage channel, Connectors, Incoming Webhook. A Graph token is optional and enables reads.', url: at('https://learn.microsoft.com/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook') },
  gmail: { action: 'Get an access token', hint: 'An OAuth token with gmail.readonly, from the OAuth Playground for now.', url: at('https://developers.google.com/oauthplayground') },
  gdrive: { action: 'Get an access token', hint: 'An OAuth token with drive.readonly, from the OAuth Playground for now.', url: at('https://developers.google.com/oauthplayground') },
  trello: { action: 'Get a Trello key and token', hint: 'Create a Power-Up for the API key, then generate a token on its page.', url: at('https://trello.com/power-ups/admin') },
  asana: { action: 'Create an Asana token', hint: 'Settings, Apps, Developer apps, Create new token.', url: at('https://app.asana.com/0/my-apps') },
  todoist: { action: 'Copy your Todoist token', hint: 'Settings, Integrations, Developer.', url: at('https://app.todoist.com/app/settings/integrations/developer') },
  clickup: { action: 'Copy your ClickUp token', hint: 'Settings, Apps, API Token (starts with pk_).', url: at('https://app.clickup.com/settings/apps') },
  applenotes: { action: 'How it works', hint: 'Reads Notes on this Mac. macOS asks once whether Nekko Agent may control Notes.', url: at('https://support.apple.com/guide/notes/welcome/mac') },
  applereminders: { action: 'How it works', hint: 'Reads Reminders on this Mac. macOS asks once whether Nekko Agent may control Reminders.', url: at('https://support.apple.com/guide/reminders/welcome/mac') },
  tasksfile: { action: 'How task lists work', hint: 'Each "- [ ]" line shows as a task; "- [x]" lines are done.', url: at('https://docs.github.com/get-started/writing-on-github/working-with-advanced-formatting/about-task-lists') },
  // Sign-in only (connector accounts): there is no key step for these, the entries only complete the table.
  gdocs: { action: 'Sign in with Google', hint: 'Google Docs connects through a Google account.', url: at('https://docs.google.com') },
  gcal: { action: 'Sign in with Google', hint: 'Google Calendar connects through a Google account.', url: at('https://calendar.google.com') },
  outlook: { action: 'Sign in with Microsoft', hint: 'Outlook mail connects through a Microsoft account.', url: at('https://outlook.office.com') },
  outlookcal: { action: 'Sign in with Microsoft', hint: 'Outlook calendar connects through a Microsoft account.', url: at('https://outlook.office.com/calendar') },
  onedrive: { action: 'Sign in with Microsoft', hint: 'OneDrive connects through a Microsoft account.', url: at('https://onedrive.live.com') },
  floop: { action: 'Create a Floop API token', hint: 'Your Floop server, Settings, API tokens. An agent token shows Nekko Agent as itself.', url: at('https://github.com/nekko-labs/floop') },
};

interface ConnectorField {
  key: string;
  label: string;
  placeholder: string;
  /** Needed before the key can be fetched (a self-managed GitLab's address). */
  early?: boolean;
}

/**
 * Extra per-kind inputs a token alone can't cover. Jira's Basic auth needs the
 * site URL and the account email alongside the API token; a Teams incoming
 * webhook is a posting target rather than a read credential, so it lives in
 * settings while `token` stays the optional Graph token.
 */
const EXTRA_FIELDS: Partial<Record<ConnectorKind, ConnectorField[]>> = {
  jira: [
    { key: 'site', label: 'Site URL', placeholder: 'https://your-team.atlassian.net' },
    { key: 'email', label: 'Account email', placeholder: 'you@company.com' },
  ],
  gitlab: [{ key: 'site', label: 'Your own GitLab (optional)', placeholder: 'https://gitlab.com', early: true }],
  ghe: [{ key: 'site', label: 'Instance URL', placeholder: 'https://github.example.com', early: true }],
  gitea: [{ key: 'site', label: 'Instance URL', placeholder: 'https://your-gitea.example.com', early: true }],
  forgejo: [{ key: 'site', label: 'Instance URL', placeholder: 'https://codeberg.org', early: true }],
  bitbucket: [{ key: 'workspace', label: 'Workspace name', placeholder: 'your-workspace' }],
  azure: [{ key: 'orgUrl', label: 'Organization URL', placeholder: 'https://dev.azure.com/your-org', early: true }],
  teams: [{ key: 'webhookUrl', label: 'Incoming webhook URL', placeholder: 'https://….webhook.office.com/…' }],
  trello: [{ key: 'key', label: 'API key', placeholder: 'your Power-Up API key' }],
  asana: [{ key: 'workspace', label: 'Workspace id (optional)', placeholder: 'first workspace' }],
  clickup: [{ key: 'team', label: 'Workspace id (optional)', placeholder: 'first workspace' }],
  tasksfile: [{ key: 'path', label: 'File path', placeholder: '/Users/you/project/TASKS.md' }],
  floop: [{ key: 'url', label: 'Server URL', placeholder: 'https://your-team.fly.dev' }],
};

/** Connectors whose repositories the user can choose (#2562). */
const GIT_KINDS: ReadonlySet<ConnectorKind> = new Set(['github', 'gitlab']);

/** Connectors that need no secret at all: there is no key step. */
const NO_TOKEN: ReadonlySet<ConnectorKind> = new Set(['tasksfile', 'applenotes', 'applereminders']);

const TOKEN_LABEL: Partial<Record<ConnectorKind, string>> = {
  github: 'GitHub token',
  gitlab: 'GitLab token',
  ghe: 'GitHub Enterprise token',
  gitea: 'Gitea API token',
  forgejo: 'Forgejo API token',
  bitbucket: 'App password',
  azure: 'Azure DevOps PAT',
  linear: 'Linear API key',
  slack: 'Slack token',
  discord: 'Discord bot token',
  jira: 'Jira API token',
  teams: 'Microsoft Graph token (optional)',
  trello: 'Trello token',
  floop: 'Floop API token',
};

/** How each service's keys start, so a pasted one can connect without another click. */
const TOKEN_SHAPE: Partial<Record<ConnectorKind, RegExp>> = {
  github: /^(ghp_|github_pat_|gho_|ghu_)[A-Za-z0-9_]{20,}$/,
  gitlab: /^glpat-[A-Za-z0-9_.-]{20,}$/,
  linear: /^lin_api_[A-Za-z0-9]{20,}$/,
  slack: /^xox[bp]-[A-Za-z0-9-]{20,}$/,
  clickup: /^pk_[A-Za-z0-9_]{20,}$/,
  floop: /^flp_[A-Za-z0-9_]{16,}$/,
};

/** Whether `text` is unmistakably a key for `kind`, so pasting it can connect at once. */
export function recognizesToken(kind: ConnectorKind, text: string): boolean {
  return TOKEN_SHAPE[kind]?.test(text.trim()) ?? false;
}

/** What a card needs before Connect lights up. */
export function canConnect(kind: ConnectorKind, token: string, fields: Record<string, string>): boolean {
  if (kind === 'jira') return Boolean(token && fields.site?.trim() && fields.email?.trim());
  // Either half of Teams is useful on its own: the webhook posts, the token reads.
  if (kind === 'teams') return Boolean(token || fields.webhookUrl?.trim());
  if (kind === 'trello') return Boolean(token && fields.key?.trim());
  if (kind === 'tasksfile') return Boolean(fields.path?.trim());
  if (kind === 'applenotes' || kind === 'applereminders') return true;
  if (kind === 'floop') return Boolean(token && fields.url?.trim());
  // New git hosts all require a token; instance-address hosts also need the address.
  if (kind === 'ghe') return Boolean(token && fields.site?.trim());
  if (kind === 'gitea') return Boolean(token && fields.site?.trim());
  if (kind === 'forgejo') return Boolean(token && fields.site?.trim());
  if (kind === 'bitbucket') return Boolean(token && fields.workspace?.trim());
  if (kind === 'azure') return Boolean(token && fields.orgUrl?.trim());
  return Boolean(token);
}

/**
 * How far a card's setup has got: closed (just a Connect button), showing
 * where to get the key, or also asking for it. A connector without a key
 * skips straight to its fields.
 */
export type SetupStage = 'closed' | 'source' | 'paste';

export function firstStage(kind: ConnectorKind): SetupStage {
  return NO_TOKEN.has(kind) ? 'paste' : 'source';
}

/**
 * The connectors shared by the Connectors view and the onboarding
 * integrations step. Each starts as one row with one Connect button; pressing
 * it opens the steps one at a time (get the key, paste it), and the key field
 * appears only at the step that needs it. A GitHub CLI already signed in on
 * this computer connects GitHub in that one click. Connect stores the
 * credentials, then a real fetch decides whether they stay, so a bad token
 * surfaces immediately instead of silently "connecting".
 *
 * `compact` drops browsing and saved snapshots so the wizard stays skimmable;
 * everything still works from here or from the full Connectors tab later.
 *
 * Connectors are grouped by kind (`CONNECTOR_GROUPS`: git providers, project
 * management, chat and email, docs and files). `children` are more groups
 * after them (the Connectors page adds Gateways, MCP servers and Messaging
 * channels), as siblings so the group gap applies to them too.
 */
export function ConnectorGrid({ compact = false, children }: { compact?: boolean; children?: React.ReactNode }) {
  const setup = useConnectorSetup();
  const accounts = useConnectorAccounts();
  // The page shows sign-in accounts for the six services; their old key cards move behind "Use a key
  // instead" in the wizard. A service this build cannot sign in to keeps its key cards here, in place.
  const cards = new Set(compact ? CONNECTOR_CATALOG.map((c) => c.kind).filter((k) => !SIGN_IN_ONLY_KINDS.has(k)) : keyCardKinds(accounts.providers));
  const groups = CONNECTOR_GROUPS.map((group) => ({ group, metas: CONNECTOR_CATALOG.filter((meta) => meta.group === group.id && cards.has(meta.kind) && connectorOnPlatform(meta.kind, hostPlatform)) })).filter((g) => g.metas.length > 0);
  return (
    <div className="flex min-w-0 flex-col">
      {!compact && <ConnectorAccountsSection state={accounts} setup={setup} />}
      {groups.map(({ group, metas }) => (
        <Group key={group.id} title={group.label} data-connector-group={group.id}>
          <div className={connectorGridClass(compact)}>
            {metas.map((meta) => (
              <ConnectorRow key={meta.kind} meta={meta} compact={compact} {...setup.rowProps(meta.kind)} />
            ))}
          </div>
        </Group>
      ))}
      {children}
    </div>
  );
}

/**
 * A connector's setup state and actions: the token or CLI sign-in steps, the
 * check that a new connection really reads, and disconnecting. The Connectors
 * page and the Git page's connect step share it, so both connect the same way.
 */
export function useConnectorSetup() {
  const [configs, setLocalConfigs] = useState<ConnectorConfig[]>([]);
  // Mirror into the store so surfaces keyed on connectors (the Agent Monitor's
  // Tasks section) appear or disappear as soon as one is connected.
  const setConfigs = (next: ConnectorConfig[]) => {
    setLocalConfigs(next);
    useStore.setState((s) => (s.settings ? { settings: { ...s.settings, connectors: next } } : {}));
  };
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [fields, setFields] = useState<Record<string, Record<string, string>>>({});
  const [stages, setStages] = useState<Partial<Record<ConnectorKind, SetupStage>>>({});
  const [busy, setBusy] = useState<ConnectorKind | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // What a running Connect is doing, so the row can say it (busy alone only says "Connecting…").
  const [phases, setPhases] = useState<Partial<Record<ConnectorKind, ConnectPhase>>>({});
  const setPhase = (k: ConnectorKind, p: ConnectPhase | undefined) => setPhases((all) => ({ ...all, [k]: p }));
  const [health, setHealthState] = useState<Partial<Record<ConnectorKind, ConnectorHealth>>>({});
  const setHealth = (k: ConnectorKind, h?: ConnectorHealth) => setHealthState((all) => ({ ...all, [k]: h }));

  useEffect(() => {
    void window.nekko.listConnectors().then(setConfigs);
  }, []);

  /** Reads the connector once, as Browse does, and keeps only whether it worked and how much came back. */
  const check = async (k: ConnectorKind) => {
    setHealth(k, { state: 'checking' });
    try {
      const items = await window.nekko.fetchConnector(k);
      setHealth(k, { state: 'ok', at: Date.now(), count: Array.isArray(items) ? items.length : 0 });
    } catch {
      setHealth(k, { state: 'problem', at: Date.now() });
    }
  };

  const isConnected = (k: ConnectorKind) => configs.find((c) => c.kind === k)?.connected;
  const stageOf = (k: ConnectorKind): SetupStage => stages[k] ?? 'closed';
  const setStage = (k: ConnectorKind, s: SetupStage) => setStages((p) => ({ ...p, [k]: s }));

  /** Stores the credentials (or the CLI sign-in), then keeps them only if a real fetch works. */
  const finish = async (k: ConnectorKind, store: () => Promise<unknown>) => {
    setBusy(k);
    setPhase(k, 'connecting');
    setErrors((e) => ({ ...e, [k]: '' }));
    try {
      await store();
      setPhase(k, 'checking');
      // Validate this explicitly requested connection; only how much it read is kept, as its first check.
      const items = await window.nekko.fetchConnector(k);
      setHealth(k, { state: 'ok', at: Date.now(), count: Array.isArray(items) ? items.length : 0 });
      setConfigs(await window.nekko.listConnectors());
      setTokens((t) => ({ ...t, [k]: '' }));
      setFields((f) => ({ ...f, [k]: {} }));
      setStage(k, 'closed');
      return true;
    } catch (e) {
      await window.nekko.disconnectConnector(k);
      setHealth(k);
      setConfigs(await window.nekko.listConnectors());
      setErrors((er) => ({ ...er, [k]: (e as Error).message || 'Could not connect, check the credentials.' }));
      return false;
    } finally {
      setBusy(null);
      setPhase(k, undefined);
    }
  };

  const connect = async (k: ConnectorKind, pasted?: string) => {
    const token = (pasted ?? tokens[k] ?? '').trim();
    const settings = fields[k];
    if (!canConnect(k, token, settings ?? {}) || busy) return;
    await finish(k, () => window.nekko.connectConnector(k, token, settings));
  };

  /**
   * The row's Connect: one click with a sign-in already on this computer (the
   * GitHub CLI's, or Hypergate's for a service it serves), otherwise open the
   * key steps. A key is the last resort.
   */
  const start = async (k: ConnectorKind) => {
    if (busy) return;
    setErrors((e) => ({ ...e, [k]: '' }));
    if (k === 'github' || GATEWAY_KINDS.has(k)) {
      // Detection can contact the service, so only check after Connect is pressed.
      setBusy(k);
      setPhase(k, 'looking');
      const detected = await window.nekko.detectConnectors?.().catch(() => undefined);
      if (detected?.[k] && await finish(k, () => window.nekko.importConnectorCli(k))) return;
      setBusy(null);
      setPhase(k, undefined);
    }
    setStage(k, firstStage(k));
  };

  const disconnect = async (k: ConnectorKind) => {
    setConfigs(await window.nekko.disconnectConnector(k));
    setHealth(k, undefined);
  };

  /** Saves which repositories the app leaves out, showing the change at once. */
  const exclude = async (k: ConnectorKind, next: RepoExclusions) => {
    setConfigs(configs.map((c) => (c.kind === k ? { ...c, settings: { ...c.settings, ...next } } : c)));
    try {
      setConfigs(await window.nekko.excludeConnectorRepos(k, next));
    } catch (e) {
      setErrors((er) => ({ ...er, [k]: (e as Error).message || 'Could not save the repositories.' }));
      setConfigs(await window.nekko.listConnectors());
    }
  };

  /** Everything a `ConnectorRow` needs for one connector, besides its meta and size. */
  const rowProps = (kind: ConnectorKind) => ({
    connected: Boolean(isConnected(kind)),
    config: configs.find((c) => c.kind === kind),
    phase: phases[kind],
    blocked: busy !== null && busy !== kind,
    health: health[kind],
    onCheck: () => void check(kind),
    stage: stageOf(kind),
    token: tokens[kind] ?? '',
    fields: fields[kind] ?? {},
    exclusions: GIT_KINDS.has(kind) ? exclusionsOf(configs.find((c) => c.kind === kind)) : undefined,
    onExclude: (next: RepoExclusions) => void exclude(kind, next),
    busy: busy === kind,
    error: errors[kind],
    onStart: () => void start(kind),
    onStage: (s: SetupStage) => setStage(kind, s),
    onToken: (v: string) => setTokens((t) => ({ ...t, [kind]: v })),
    onField: (key: string, v: string) => setFields((f) => ({ ...f, [kind]: { ...f[kind], [key]: v } })),
    onConnect: (pasted?: string) => void connect(kind, pasted),
    onDisconnect: () => void disconnect(kind),
  });

  return { configs, isConnected, stageOf, busy, rowProps };
}

/** The connector rows' columns: two in the onboarding step, up to three on the page. */
export function connectorGridClass(compact = false): string {
  return compact ? 'grid grid-cols-1 gap-x-5 sm:grid-cols-2' : 'grid grid-cols-1 gap-x-5 @3xl:grid-cols-2 @6xl:grid-cols-3';
}

export function ConnectorRow({
  meta,
  compact,
  connected,
  config, phase, health, onCheck, blocked,
  stage,
  token,
  fields,
  busy,
  error,
  onStart,
  onStage,
  onToken,
  onField,
  onConnect,
  onDisconnect,
  exclusions,
  onExclude,
}: {
  meta: ConnectorMeta;
  compact: boolean;
  connected: boolean;
  config?: ConnectorConfig;
  phase?: ConnectPhase;
  health?: ConnectorHealth;
  onCheck?: () => void;
  blocked?: boolean;
  stage: SetupStage;
  token: string;
  fields: Record<string, string>;
  busy: boolean;
  error?: string;
  onStart: () => void;
  onStage: (s: SetupStage) => void;
  onToken: (v: string) => void;
  onField: (key: string, v: string) => void;
  onConnect: (pasted?: string) => void;
  onDisconnect: () => void;
  /** A git connector's removed repositories; the row then lists its repositories. */
  exclusions?: RepoExclusions;
  onExclude?: (next: RepoExclusions) => void;
}) {
  const kind = meta.kind;
  const open = !connected && stage !== 'closed';

  const [expanded, setExpanded] = useState(false);
  const panel = React.useId();
  const entry = config ?? { kind, connected };
  const via = connectorVia(entry);
  const line: StatusLine = busy ? connectingLine(kind, phase ?? 'connecting')
    : connected ? connectedLine(entry, health)
    : open ? { tone: 'warning', word: 'Waiting for you' }
    : { tone: 'neutral', word: 'Not connected' };
  const color = line.tone === 'warning' ? STATUS_TEXT.warning : line.tone === 'danger' ? STATUS_TEXT.danger : undefined;

  return (
    <div className="min-w-0 py-1" data-connector={kind} data-stage={connected ? 'connected' : stage}>
      <div className="flex min-w-0 items-center gap-3 py-2">
        <span className="grid h-9 w-9 shrink-0 place-items-center">
          <ConnectorIcon kind={kind} size={20} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col" style={{ gap: 'var(--q-tight)' }}>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm font-medium">{meta.label}</span>
            {meta.nekkoLabs && <NekkoLabsTag />}
          </span>
          <span role="status" aria-atomic="true" className="flex min-w-0 items-center gap-1 text-xs text-ink-soft" style={{ color }} data-via={via?.via}>
            <StatusDot tone={line.tone} pulse={line.pulse} size={6} />
            <span key={line.word} className="fade-in truncate" title={line.word}>{line.word}</span>
          </span>
          {!connected && !busy && !open && <span className="truncate text-xs text-ink-faint" title={meta.description}>{meta.description}</span>}
        </span>
        {connected ? (
          <button type="button" className="btn btn-ghost shrink-0 gap-1 py-1 text-xs" aria-label={`${meta.label} details`}
            aria-controls={panel} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            Details <ChevronIcon className={`fold-panel-chevron ${expanded ? 'rotate-90' : ''}`} />
          </button>
        ) : open ? (
          <button className="btn btn-ghost shrink-0 py-1 text-xs" onClick={() => onStage('closed')} disabled={busy || blocked}>
            Cancel
          </button>
        ) : (
          <span className="flex shrink-0 items-center gap-1">
            {!busy && kind === 'github' && <button className="btn btn-ghost py-1 text-xs" onClick={() => onStage('source')} disabled={busy || blocked}>Use a token</button>}
            {!busy && GATEWAY_KINDS.has(kind) && <button className="btn btn-ghost py-1 text-xs" onClick={() => onStage(firstStage(kind))} disabled={busy || blocked}>Use a key</button>}
            <button className="btn py-1 text-xs" onClick={onStart} disabled={busy || blocked}>
              {busy ? 'Please wait…' : 'Connect'}
            </button>
          </span>
        )}
      </div>

      <div className={`collapse-wrap ${open ? '' : 'collapsed'}`} aria-hidden={!open}>
        <div className="min-h-0 overflow-hidden">
          {open && (
            <KeySteps
              kind={kind} label={meta.label} stage={stage} token={token} fields={fields} busy={busy || !!blocked}
              onStage={onStage} onToken={onToken} onField={onField} onConnect={onConnect}
            />
          )}
        </div>
      </div>

      {error && (
        <p className="pb-2 text-2xs" style={{ color: 'var(--danger-text)', paddingLeft: 48 }} role="alert">
          {error}
        </p>
      )}

      {connected ? (
        <div id={panel} className={`collapse-wrap ${expanded ? '' : 'collapsed'}`} inert={!expanded} aria-hidden={!expanded}>
          <div className="min-h-0 overflow-hidden">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 pb-2 pl-12 text-xs">
              {connectorFacts(entry, health).map(({ label, value }) => (
                <React.Fragment key={label}><dt className="text-ink-faint">{label}</dt><dd className="min-w-0 break-words text-ink-soft">{value}</dd></React.Fragment>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2 pb-2 pl-12">
              {onCheck && <button className="btn py-1 text-xs" disabled={health?.state === 'checking'} onClick={onCheck}>Check connection</button>}
              <button className="btn btn-ghost py-1 text-xs" disabled={health?.state === 'checking'} onClick={() => { setExpanded(false); onDisconnect(); }}>Disconnect</button>
            </div>
            {!compact && <ConnectorChatDefaults kind={kind} label={meta.label} connected />}
            {!compact && exclusions && onExclude && <ConnectorRepos kind={kind} exclusions={exclusions} onChange={onExclude} />}
          </div>
        </div>
      ) : !compact && <ConnectorChatDefaults kind={kind} label={meta.label} connected={false} />}
    </div>
  );
}

/**
 * The key steps for one connector: where the key comes from, then where to paste
 * it. The connector's row opens them in place; the connector account wizard
 * shows the same steps under "Use a key instead".
 */
export function KeySteps({
  kind, label, stage, token, fields, busy, onStage, onToken, onField, onConnect, indent = 48,
}: {
  kind: ConnectorKind;
  label: string;
  stage: SetupStage;
  token: string;
  fields: Record<string, string>;
  busy: boolean;
  onStage: (s: SetupStage) => void;
  onToken: (v: string) => void;
  onField: (key: string, v: string) => void;
  onConnect: (pasted?: string) => void;
  /** Left padding in px: under a row's text on the page, none in the wizard. */
  indent?: number;
}) {
  const extra = EXTRA_FIELDS[kind] ?? [];
  const source = KEY_SOURCE[kind];
  const needsToken = !NO_TOKEN.has(kind);
  const pasteStep = stage === 'paste';
  const ready = canConnect(kind, token.trim(), fields);
  const field = (f: ConnectorField, autoFocus = false) => (
    <input
      key={f.key}
      className="input py-1 text-xs"
      aria-label={`${label} ${f.label}`}
      placeholder={`${f.label}: ${f.placeholder}`}
      value={fields[f.key] ?? ''}
      onChange={(e) => onField(f.key, e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onConnect();
      }}
      disabled={busy}
      autoFocus={autoFocus}
    />
  );
  return (
    <ol className="flex flex-col gap-4 pb-3 pt-1" style={{ paddingLeft: indent }}>
      {needsToken && (
        <Step n={1} done={pasteStep} title={source.action} hint={source.hint}>
          {extra.filter((f) => f.early).map((f) => field(f))}
          <div className="flex flex-wrap items-center gap-2">
            <button
              className={`btn py-1 text-xs ${pasteStep ? 'btn-ghost' : 'btn-primary'}`}
              onClick={() => {
                window.nekko.openPath(source.url(fields));
                onStage('paste');
              }}
            >
              {pasteStep ? 'Open it again' : 'Open'}
            </button>
            {!pasteStep && (
              <button className="btn btn-ghost py-1 text-xs" onClick={() => onStage('paste')}>
                I already have one
              </button>
            )}
          </div>
        </Step>
      )}
      {pasteStep && (
        <Step
          n={needsToken ? 2 : 1}
          title={needsToken ? 'Paste it here' : 'Point it at your file'}
          hint={needsToken ? 'Pasting a key connects right away. It stays on this computer.' : source.hint}
        >
          {extra.filter((f) => !f.early).map((f, i) => field(f, !needsToken && i === 0))}
          <div className="flex items-center gap-2">
            {needsToken && (
              <input
                className="input py-1 text-xs"
                type="password"
                aria-label={TOKEN_LABEL[kind] ?? `${label} token`}
                placeholder={TOKEN_LABEL[kind] ?? (CONNECTOR_CATALOG.find((c) => c.kind === kind)?.auth === 'oauth' ? 'OAuth access token' : 'API token')}
                value={token}
                autoFocus
                onChange={(e) => onToken(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text').trim();
                  if (recognizesToken(kind, pasted) && canConnect(kind, pasted, fields)) {
                    e.preventDefault();
                    onToken(pasted);
                    onConnect(pasted);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onConnect();
                }}
                disabled={busy}
              />
            )}
            <button className="btn btn-primary shrink-0 py-1 text-xs" disabled={busy || !ready} onClick={() => onConnect()}>
              {busy ? 'Checking…' : 'Connect'}
            </button>
          </div>
        </Step>
      )}
    </ol>
  );
}

/** One numbered step; a finished one shows a check instead of its number. */
function Step({ n, done = false, title, hint, children }: { n: number; done?: boolean; title: string; hint: string; children: React.ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 fade-in">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="w-4 shrink-0 text-xs tabular-nums text-ink-faint" aria-hidden>
          {done ? <CheckIcon className="h-3 w-3" /> : `${n}.`}
        </span>
        <span className="flex min-w-0 flex-col" style={{ gap: 'var(--q-tight)' }}>
          <span className={`text-xs font-medium ${done ? 'text-ink-soft' : ''}`}>{title}</span>
          {!done && <span className="text-2xs text-ink-faint">{hint}</span>}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-2" style={{ paddingLeft: 24 }}>
        {children}
      </div>
    </li>
  );
}
