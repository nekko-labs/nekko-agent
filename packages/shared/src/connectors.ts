/** External connector types: GitHub, GitLab, Linear, Slack, Discord, Jira, Microsoft Teams, Gmail, Google Drive. */

export type ConnectorKind =
  | 'github' | 'gitlab' | 'ghe' | 'gitea' | 'forgejo' | 'bitbucket' | 'azure'
  | 'linear' | 'slack' | 'discord' | 'jira' | 'teams' | 'gmail' | 'gdrive' | 'gdocs'
  | 'trello' | 'asana' | 'todoist' | 'clickup' | 'tasksfile' | 'floop'
  | 'gcal' | 'outlook' | 'outlookcal' | 'onedrive' | 'applenotes' | 'applereminders';

export type ConnectorAuthKind = 'token' | 'oauth';

export interface ConnectorMeta {
  kind: ConnectorKind;
  label: string;
  auth: ConnectorAuthKind;
  /** Short description shown in the Connectors UI. */
  description: string;
  /** Where the Connectors page lists it. Project management feeds the Agent Monitor's Tasks section. */
  group: ConnectorGroup;
  /** A Nekko Labs product: the Connectors page marks it "Nekko Labs". Set by hand, never inferred from the name. */
  nekkoLabs?: boolean;
  /**
   * A personal to-do or notes app: Next up shows what it reads in its To-dos or
   * Notes tab, under the person's own list, instead of among assigned tickets.
   */
  personal?: 'todos' | 'notes';
  /** Only on a Mac (it reads an app on the computer): other systems leave it out. */
  platform?: 'mac';
}

/** A heading on the Connectors page (`CONNECTOR_GROUPS` holds the order and labels). */
export type ConnectorGroup = 'git' | 'projects' | 'chat' | 'docs';

export interface ConnectorConfig {
  kind: ConnectorKind;
  connected: boolean;
  /** Token-based connectors store a token; oauth stores tokens elsewhere. */
  token?: string;
  /** Free-form per-connector settings (workspace id, channel, etc.); a git connector's `RepoExclusions` too. */
  settings?: Record<string, string | string[]>;
  connectedAt?: number;
}

/**
 * What a GitHub or GitLab connector leaves out of Add repository and chat
 * context (#2562), as lower-case `owner/name` and owner names. Lists of what
 * is removed, so new repositories show up by default and a removed owner's
 * new ones stay out. The token's own access is unchanged.
 */
export interface RepoExclusions {
  excludedRepos: string[];
  excludedOwners: string[];
}

/** A sign-in found on this computer that a connector can use (`connectors:detect`). */
export interface DetectedSignIn {
  /** Where it came from: the GitHub CLI, or Hypergate, which signs in to the service for us. */
  source: 'gh' | 'hypergate';
  /** The account it belongs to, or "" when the service did not say. */
  account: string;
}

/**
 * Connectors Hypergate can serve: it runs the service's own MCP server and
 * holds its sign-in, so connecting needs no key and reads go through the
 * gateway (`nekko_connectors::gateway::SOURCES`). The entry is saved with
 * `settings.via = 'hypergate'` and `settings.account`, and no token.
 */
export const GATEWAY_KINDS: ReadonlySet<ConnectorKind> = new Set<ConnectorKind>(['floop']);

/**
 * Where a connected entry's sign-in comes from, when it is not a pasted key:
 * Hypergate (no token saved), or the GitHub CLI (`settings.via = 'gh'`, its
 * token saved like a pasted one).
 */
export function connectorVia(config: ConnectorConfig | undefined): { via: 'hypergate' | 'gh'; account: string } | undefined {
  const via = config?.settings?.via;
  if (via !== 'hypergate' && via !== 'gh') return undefined;
  const account = config?.settings?.account;
  return { via, account: typeof account === 'string' ? account : '' };
}

export type DetectedConnectors = Partial<Record<ConnectorKind, DetectedSignIn>>;

export interface ConnectorResource {
  id: string;
  title: string;
  subtitle?: string;
  url?: string;
  /** Body that can be pulled into context. */
  body?: string;
  /** When it is due, `YYYY-MM-DD`, for a task tool that has due dates (Next up's read). */
  due?: string;
  /** The task's status as the tool names it (Next up's read). */
  status?: string;
}

/** One app-wide, explicitly saved resource snapshot for future chats. */
export interface ConnectorChatDefault {
  origin: ConnectorKind;
  id: string;
  label: string;
  body: string;
}

export const CONNECTOR_CATALOG: ConnectorMeta[] = [
  { kind: 'github', label: 'GitHub', auth: 'token', group: 'git', description: 'Repositories, issues, and pull requests via a personal access token.' },
  { kind: 'gitlab', label: 'GitLab', auth: 'token', group: 'git', description: 'Projects, merge requests, and commit statuses via a personal access token (gitlab.com or self-managed).' },
  { kind: 'ghe', label: 'GitHub Enterprise Server', auth: 'token', group: 'git', description: 'GitHub Enterprise Server pull requests and checks via a personal access token and your instance URL.' },
  { kind: 'gitea', label: 'Gitea', auth: 'token', group: 'git', description: 'Open pull requests on a self-hosted Gitea instance via an API token and the instance address.' },
  { kind: 'forgejo', label: 'Forgejo', auth: 'token', group: 'git', description: 'Open pull requests on a Forgejo or Codeberg instance via an API token and the instance address.' },
  { kind: 'bitbucket', label: 'Bitbucket Cloud', auth: 'token', group: 'git', description: 'Open pull requests on Bitbucket Cloud via a workspace name and an app password.' },
  { kind: 'azure', label: 'Azure DevOps', auth: 'token', group: 'git', description: 'Open pull requests across Azure Repos via an organization URL and a personal access token.' },
  { kind: 'linear', label: 'Linear', auth: 'token', group: 'projects', description: 'Issues, projects, and cycles via Linear API key.' },
  { kind: 'slack', label: 'Slack', auth: 'token', group: 'chat', description: 'Channels and messages via a bot/user token.' },
  { kind: 'discord', label: 'Discord', auth: 'token', group: 'chat', description: 'Servers and channels via a bot token.' },
  { kind: 'jira', label: 'Jira', auth: 'token', group: 'projects', description: 'Issues and JQL search via Jira Cloud REST (site URL + email + API token).' },
  { kind: 'teams', label: 'Microsoft Teams', auth: 'token', group: 'chat', description: 'Post to a channel via an incoming webhook; read teams with a Microsoft Graph token.' },
  { kind: 'gmail', label: 'Gmail', auth: 'oauth', group: 'chat', description: 'Threads and messages from your Google account.' },
  { kind: 'gdrive', label: 'Google Drive', auth: 'oauth', group: 'docs', description: 'Docs, Sheets, Slides and files from your Google account.' },
  { kind: 'gdocs', label: 'Google Docs', auth: 'oauth', group: 'docs', personal: 'notes', description: 'Your recent Google Docs, newest edit first, with their text.' },
  { kind: 'applenotes', label: 'Apple Notes', auth: 'token', group: 'docs', personal: 'notes', platform: 'mac', description: 'Your recent notes in Notes on this Mac, with their text. No account needed.' },
  { kind: 'gcal', label: 'Google Calendar', auth: 'oauth', group: 'docs', description: 'Events on the calendars you choose.' },
  { kind: 'outlook', label: 'Outlook mail', auth: 'oauth', group: 'chat', description: 'Mail from your Microsoft account.' },
  { kind: 'outlookcal', label: 'Outlook calendar', auth: 'oauth', group: 'docs', description: 'Events from your Microsoft calendars.' },
  { kind: 'onedrive', label: 'OneDrive', auth: 'oauth', group: 'docs', description: 'Files in OneDrive and SharePoint you can open.' },
  { kind: 'trello', label: 'Trello', auth: 'token', group: 'projects', description: 'Your open cards across boards via a Trello API key and token.' },
  { kind: 'asana', label: 'Asana', auth: 'token', group: 'projects', description: 'Your incomplete tasks via an Asana personal access token.' },
  { kind: 'todoist', label: 'Todoist', auth: 'token', group: 'projects', personal: 'todos', description: 'Active tasks via a Todoist API token.' },
  { kind: 'clickup', label: 'ClickUp', auth: 'token', group: 'projects', description: 'Open tasks in a workspace via a ClickUp personal API token.' },
  { kind: 'tasksfile', label: 'Tasks file', auth: 'token', group: 'projects', description: 'A local Markdown checklist (TASKS.md, todo.md): every "- [ ]" line is a task. No account needed.' },
  { kind: 'applereminders', label: 'Apple Reminders', auth: 'token', group: 'projects', personal: 'todos', platform: 'mac', description: 'Open reminders from every list in Reminders on this Mac. No account needed.' },
  { kind: 'floop', label: 'Floop', auth: 'token', group: 'projects', nekkoLabs: true, description: "Your open tasks on your team's Floop server, through Hypergate's Floop sign-in, or a server URL and token." },
];

/** Connector kinds that are task-management systems. */
export function isTaskConnector(kind: ConnectorKind): boolean {
  return CONNECTOR_CATALOG.some((c) => c.kind === kind && c.group === 'projects');
}

/** Personal to-do or notes apps Next up shows in its To-dos or Notes tab (`personal`). */
export function personalConnectors(role: 'todos' | 'notes'): ConnectorKind[] {
  return CONNECTOR_CATALOG.filter((c) => c.personal === role).map((c) => c.kind);
}

/** Whether `kind` can be used on `platform` (`process.platform`'s words): Mac-only connectors need `darwin`. */
export function connectorOnPlatform(kind: ConnectorKind, platform: string | undefined): boolean {
  return CONNECTOR_CATALOG.find((c) => c.kind === kind)?.platform !== 'mac' || platform === 'darwin';
}

/** The catalog's groups, in the order the Connectors page shows them. */
export const CONNECTOR_GROUPS: { id: ConnectorGroup; label: string }[] = [
  { id: 'git', label: 'Git providers' },
  { id: 'projects', label: 'Project management' },
  { id: 'chat', label: 'Chat and email' },
  { id: 'docs', label: 'Docs and files' },
];

// ---------------------------------------------------------------------------
// Connector accounts (#4973, decision 0183): sign in with the service, several
// accounts per service. Tokens live in the token store under `connector:<id>`
// (the keystore), never in settings.json or anything sent to the UI.
// ---------------------------------------------------------------------------

/** A service a connector account signs in to. One sign-in can serve several products. */
export type AccountProvider = 'google' | 'microsoft' | 'atlassian' | 'linear' | 'trello' | 'discord' | 'slack';

/** What a provider's sign-in can turn on, in wizard order. */
export const ACCOUNT_PROVIDERS: {
  id: AccountProvider;
  label: string;
  products: ConnectorKind[];
  /** The key-based connectors to fall back to ("Use a key instead"). */
  keyFallback: ConnectorKind[];
}[] = [
  { id: 'google', label: 'Google', products: ['gmail', 'gdrive', 'gdocs', 'gcal'], keyFallback: [] },
  { id: 'microsoft', label: 'Microsoft', products: ['outlook', 'outlookcal', 'onedrive', 'teams'], keyFallback: ['teams'] },
  { id: 'atlassian', label: 'Jira', products: ['jira'], keyFallback: ['jira'] },
  { id: 'linear', label: 'Linear', products: ['linear'], keyFallback: ['linear'] },
  { id: 'trello', label: 'Trello', products: ['trello'], keyFallback: ['trello'] },
  { id: 'discord', label: 'Discord', products: ['discord'], keyFallback: ['discord'] },
  { id: 'slack', label: 'Slack', products: ['slack'], keyFallback: ['slack'] },
];

/** The provider a product belongs to, when it signs in through one. */
export function providerOf(kind: ConnectorKind): AccountProvider | undefined {
  return ACCOUNT_PROVIDERS.find((p) => p.products.includes(kind))?.id;
}

/** One thing inside a product a person can choose: a calendar, folder, site, project, team, board or server. */
export interface AccountChoice {
  id: string;
  name: string;
  /** One faint line: "Primary", "acme.atlassian.net", "12 members". */
  detail?: string;
  /** The parent it sits under (a Jira project's site), for grouping. */
  parent?: string;
}

/** A product on an account: whether it is on, and what inside it. An empty selection means everything the sign-in reaches. */
export interface AccountProduct {
  on: boolean;
  /** Chosen ids, keyed by what they are: `{ calendars: [...] }`, `{ sites: [...], projects: [...] }`. */
  selection?: Record<string, string[]>;
  /** Set when the sign-in did not grant this product's scopes (unticked on the consent screen, or an admin must approve). */
  missing?: 'declined' | 'needs-admin';
  /** Gmail only: the person turned on "Save drafts and send email" (needs `composeGranted`). Absent means off. */
  compose?: boolean;
  /** Gmail only: Google has allowed drafts and sending for this sign-in. It stays when the switch is turned off. */
  composeGranted?: boolean;
  /** Gmail only: the last sign-in for it came back without the permission (unticked on Google's page). */
  composeMissing?: 'declined';
}

/** Where an account's sign-in stands. */
export type AccountStatus = 'ok' | 'expired' | 'revoked' | 'error';

/** One sign-in with one provider, as the UI sees it (no token). */
export interface ConnectorAccount {
  id: string;
  provider: AccountProvider;
  /** What the person knows it as: an email, a username, a workspace. */
  account: string;
  /** Display name, when the service gives one. */
  name?: string;
  /** Linear workspace, Microsoft tenant name, Discord username. */
  workspace?: string;
  /** Avatar URL from the service, when it gives one. */
  avatar?: string;
  products: Partial<Record<ConnectorKind, AccountProduct>>;
  status: AccountStatus;
  /** Words for a status other than ok. */
  message?: string;
  connectedAt: number;
}

/** Whether this build can sign in to a provider (`connectorAccounts:providers`). */
export interface AccountProviderAvailability {
  provider: AccountProvider;
  signIn: boolean;
  /** Why not: "Sign-in with Google is not set up in this build." */
  reason?: string;
}

/** `connectorAccount:begin`'s options. */
export interface AccountBeginOptions {
  /** Add products to this account: the sign-in asks only for the new scopes, with the account preselected. */
  accountId?: string;
  /** An email to preselect on the provider's account chooser. */
  loginHint?: string;
  /**
   * `compose` adds "Save drafts and send email" to the Google account in `accountId`: the sign-in asks for
   * that one scope. Never part of a default sign-in; `read` (the default) asks only for reads.
   */
  access?: 'read' | 'compose';
}

/** `connectorAccount:begin`'s answer: open `authUrl` in the browser. */
export interface AccountSignInSession {
  sessionId: string;
  provider: AccountProvider;
  authUrl: string;
  expiresAt: number;
}

/** Published on `connectorAccount:status` while a sign-in runs. */
export interface AccountSignInStatus {
  sessionId: string;
  state: 'pending' | 'success' | 'error' | 'cancelled';
  /** The account saved or merged into, on success. */
  accountId?: string;
  /** Set when the account already existed and the products were merged into it. */
  merged?: boolean;
  message?: string;
}

/** `connectorAccount:update`'s patch: products to turn on or off and their selections. */
export interface AccountPatch {
  products?: Partial<Record<ConnectorKind, Partial<AccountProduct>>>;
}
