import {
  ACCOUNT_PROVIDERS,
  CONNECTOR_CATALOG,
  type AccountChoice,
  type AccountProvider,
  type AccountProviderAvailability,
  type ConnectorAccount,
  type ConnectorConfig,
  type ConnectorKind,
} from '@nekko-agent/shared';

/**
 * The logic behind the Connectors page's accounts and the connector account
 * wizard (#4973, decision 0183): grouping, which steps a service has, what a
 * product's selection is called, and the words. Kept free of React so it tests
 * without a DOM.
 */

export type ProviderMeta = (typeof ACCOUNT_PROVIDERS)[number];

export const providerMeta = (id: AccountProvider): ProviderMeta => ACCOUNT_PROVIDERS.find((p) => p.id === id)!;

export const kindLabel = (kind: ConnectorKind): string => CONNECTOR_CATALOG.find((c) => c.kind === kind)?.label ?? kind;

/** One line under a service in the lists: what it reaches. */
export const PROVIDER_BLURB: Record<AccountProvider, string> = {
  google: 'Gmail, Drive, Calendar',
  microsoft: 'Outlook, OneDrive, Teams',
  atlassian: 'Issues across your Atlassian sites',
  linear: 'Issues, projects, cycles',
  trello: 'Boards and cards',
  discord: 'Servers and channels',
  slack: 'Channels, search and messages',
};

/** What a product says about itself on the products step. */
export const PRODUCT_BLURB: Partial<Record<ConnectorKind, string>> = {
  gmail: 'Read your mail and threads',
  gcal: 'See events on calendars you choose',
  gdrive: 'Read Docs, Sheets, Slides and files',
  gdocs: "Read your recent Docs, also in Next up's Notes",
  outlook: 'Read your mail',
  outlookcal: 'See your events',
  onedrive: 'Read files in OneDrive and SharePoint',
  teams: "Read channels you're in. Work or school only",
};

/** The word for "add another": a Linear or Slack sign-in is one workspace. */
export const ADD_WORD: Record<AccountProvider, string> = {
  google: 'Add account',
  microsoft: 'Add account',
  atlassian: 'Add account',
  linear: 'Add workspace',
  trello: 'Add account',
  discord: 'Add account',
  slack: 'Add workspace',
};

/** A sign-in that is one workspace: a person in two signs in twice. */
const isWorkspace = (provider: AccountProvider): boolean => provider === 'linear' || provider === 'slack';

/** How an account is counted on the service step: "2 accounts", "1 workspace". */
export function countWord(provider: AccountProvider, n: number): string {
  const noun = isWorkspace(provider) ? 'workspace' : 'account';
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * The key-based connectors to fall back to ("Use a key instead"). The shared
 * table leaves Google empty because Google had no key steps of its own, but
 * Gmail and Drive did take a pasted access token, so they stay reachable.
 */
export function keyKindsOf(provider: AccountProvider): ConnectorKind[] {
  return provider === 'google' ? ['gmail', 'gdrive'] : providerMeta(provider).keyFallback;
}

/** Whether `connectors:list` reports this kind connected because an account serves it, not because a key was saved. */
export const servedByAccount = (config: ConnectorConfig | undefined): boolean => (config as { via?: string } | undefined)?.via === 'accounts';

/** Every kind that signs in through an account: the old key cards for these leave the page. */
export const SIGN_IN_KINDS: ReadonlySet<ConnectorKind> = new Set(ACCOUNT_PROVIDERS.flatMap((p) => p.products));

/** Kinds that exist only through sign-in: they never had a key card. */
export const SIGN_IN_ONLY_KINDS: ReadonlySet<ConnectorKind> = new Set<ConnectorKind>(['gcal', 'gdocs', 'outlook', 'outlookcal', 'onedrive']);

/** Whether this build can sign in to `provider`. Until the answer arrives it is assumed yes. */
export function canSignIn(provider: AccountProvider, availability: AccountProviderAvailability[] | null): boolean {
  if (!availability) return true;
  return availability.find((a) => a.provider === provider)?.signIn ?? false;
}

/** Why a provider has no sign-in here, in the engine's words when it gave them. */
export function noSignInReason(provider: AccountProvider, availability: AccountProviderAvailability[] | null): string {
  return availability?.find((a) => a.provider === provider)?.reason ?? `Sign-in with ${providerMeta(provider).label} isn't set up in this build.`;
}

/**
 * The old key cards that still show in their own groups: everything except the
 * kinds a sign-in now covers. A provider this build cannot sign in to keeps its
 * key cards in place, which is the in-place fallback of design frame 4c.
 */
export function keyCardKinds(availability: AccountProviderAvailability[] | null): ConnectorKind[] {
  return CONNECTOR_CATALOG.map((c) => c.kind).filter((kind) => {
    if (SIGN_IN_ONLY_KINDS.has(kind)) return false;
    const provider = ACCOUNT_PROVIDERS.find((p) => p.products.includes(kind));
    return !provider || !canSignIn(provider.id, availability);
  });
}

export interface ProviderGroup {
  provider: AccountProvider;
  accounts: ConnectorAccount[];
  /** Kinds of this provider connected by a key, shown as rows labelled as a key. */
  keyKinds: ConnectorKind[];
}

/**
 * Accounts grouped under their service, in the service order. A service with an
 * account or a key connection is a group; one with neither goes to `notConnected`.
 * A service this build cannot sign in to is left out of `notConnected`: its key
 * cards are on the page already.
 */
export function groupAccounts(
  accounts: ConnectorAccount[],
  connectedKinds: ReadonlySet<ConnectorKind>,
  availability: AccountProviderAvailability[] | null,
): { groups: ProviderGroup[]; notConnected: AccountProvider[] } {
  const groups: ProviderGroup[] = [];
  const notConnected: AccountProvider[] = [];
  for (const p of ACCOUNT_PROVIDERS) {
    const own = accounts.filter((a) => a.provider === p.id);
    // Key connections show here only when the sign-in has taken over the page; otherwise their card does.
    const keyKinds = canSignIn(p.id, availability) ? keyKindsOf(p.id).filter((k) => connectedKinds.has(k)) : [];
    if (own.length || keyKinds.length) groups.push({ provider: p.id, accounts: own, keyKinds });
    else if (canSignIn(p.id, availability)) notConnected.push(p.id);
  }
  return { groups, notConnected };
}

/** The products an account has switched on, in the provider's order. */
export function onProducts(account: ConnectorAccount): ConnectorKind[] {
  return providerMeta(account.provider).products.filter((k) => account.products[k]?.on);
}

/** The letter in an avatar with no picture. */
export function initialOf(account: ConnectorAccount): string {
  return ((account.name ?? account.account).trim()[0] ?? '?').toUpperCase();
}

/** The second line of an account row: the workspace or sites, or what went wrong. */
export function accountDetail(account: ConnectorAccount): string | undefined {
  if (account.status !== 'ok' && account.message) return account.message;
  return account.workspace ?? account.name;
}

/** The state's word, and whether it needs attention. */
export function statusWord(account: ConnectorAccount): { word: string; tone: 'success' | 'warning' | 'danger'; reconnect: boolean } {
  switch (account.status) {
    case 'ok': return { word: 'Connected', tone: 'success', reconnect: false };
    case 'expired': return { word: 'Sign in again', tone: 'warning', reconnect: true };
    case 'revoked': return { word: 'Access removed', tone: 'danger', reconnect: true };
    default: return { word: 'Problem', tone: 'danger', reconnect: true };
  }
}

/**
 * What a product's selection is called in `AccountProduct.selection`, keyed by
 * what it is. A product not listed has nothing to choose inside it.
 */
export const SELECTION_KEY: Partial<Record<ConnectorKind, string>> = {
  gmail: 'labels',
  gdrive: 'folders',
  gcal: 'calendars',
  outlookcal: 'calendars',
  onedrive: 'folders',
  teams: 'teams',
  jira: 'sites',
  linear: 'teams',
  trello: 'boards',
  discord: 'servers',
};

/** Products that get a tab on the choose step. */
export const CHOOSABLE: ReadonlySet<ConnectorKind> = new Set(Object.keys(SELECTION_KEY) as ConnectorKind[]);

/** What the choose step calls the things in a product, singular and plural. */
export const THING: Partial<Record<ConnectorKind, [string, string]>> = {
  gmail: ['label', 'labels'],
  gdrive: ['folder', 'folders'],
  gcal: ['calendar', 'calendars'],
  outlookcal: ['calendar', 'calendars'],
  onedrive: ['folder', 'folders'],
  teams: ['team', 'teams'],
  jira: ['site', 'sites'],
  linear: ['team', 'teams'],
  trello: ['board', 'boards'],
  discord: ['server', 'servers'],
};

/** The ids chosen for a product, or an empty list for "everything". */
export function selectedIds(account: ConnectorAccount | undefined, product: ConnectorKind): string[] {
  const key = SELECTION_KEY[product];
  return (key && account?.products[product]?.selection?.[key]) || [];
}

/** "All", "2 folders": the hint on a tab and the detail on a product row. */
export function selectionSummary(product: ConnectorKind, ids: string[]): string {
  if (ids.length === 0) return 'All';
  const [one, many] = THING[product] ?? ['item', 'items'];
  return `${ids.length} ${ids.length === 1 ? one : many}`;
}

/**
 * The selection to save for a product given what is ticked out of everything
 * listed: everything ticked is saved as nothing chosen (which means all), so
 * a new calendar later is included too.
 */
export function selectionToSave(ticked: ReadonlySet<string>, all: AccountChoice[]): string[] {
  const ids = all.filter((c) => ticked.has(c.id)).map((c) => c.id);
  return ids.length === all.length ? [] : ids;
}

/** Jira: the sites and projects to save, given what is ticked. Projects are listed only when a site is partly chosen. */
export function jiraSelection(
  sites: AccountChoice[],
  projectsBySite: Record<string, AccountChoice[]>,
  siteOn: ReadonlySet<string>,
  projectOn: ReadonlySet<string>,
): { sites: string[]; projects: string[] } {
  const chosen = sites.filter((s) => {
    const projects = projectsBySite[s.id];
    return projects ? projects.some((p) => projectOn.has(p.id)) : siteOn.has(s.id);
  });
  const everythingKnown = chosen.every((s) => {
    const projects = projectsBySite[s.id];
    return !projects || projects.every((p) => projectOn.has(p.id));
  });
  const allSites = chosen.length === sites.length;
  if (everythingKnown) return { sites: allSites ? [] : chosen.map((s) => s.id), projects: [] };
  return { sites: chosen.map((s) => s.id), projects: chosen.flatMap((s) => (projectsBySite[s.id] ?? []).filter((p) => projectOn.has(p.id)).map((p) => p.id)) };
}

/** Which of `products` a sign-in must ask for: the ones this account does not already have on. */
export function newProductsFor(account: ConnectorAccount | undefined, products: ConnectorKind[]): ConnectorKind[] {
  return account ? products.filter((p) => !account.products[p]?.on) : products;
}

/** Products the sign-in did not grant. */
export function declinedOf(account: ConnectorAccount, requested: ConnectorKind[]): ConnectorKind[] {
  return requested.filter((p) => account.products[p]?.missing === 'declined');
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/** "Your third Google account": where this account sits among its service's. */
export function ordinalLine(account: ConnectorAccount, accounts: ConnectorAccount[]): string | undefined {
  const own = accounts.filter((a) => a.provider === account.provider);
  if (own.length < 2) return undefined;
  const at = own.findIndex((a) => a.id === account.id);
  const noun = isWorkspace(account.provider) ? 'workspace' : `${providerMeta(account.provider).label} account`;
  return `Your ${ORDINALS[at] ?? `${at + 1}th`} ${noun}`;
}

/** Two suggested prompts for the done step, from the products that are on. */
export function suggestedPrompts(products: ConnectorKind[]): string[] {
  const table: Partial<Record<ConnectorKind, string>> = {
    gcal: "What's on my calendar tomorrow?",
    gmail: 'Summarise unread mail from this week',
    gdrive: 'Find the latest doc I edited in Drive',
    gdocs: 'Summarise the Google Doc I edited last',
    outlook: 'Summarise unread mail from this week',
    outlookcal: "What's on my calendar tomorrow?",
    onedrive: 'Find the latest file I edited in OneDrive',
    teams: 'What did my teams talk about today?',
    jira: 'Which Jira issues are assigned to me?',
    linear: 'Which Linear issues are assigned to me?',
    trello: 'What cards are due this week on my boards?',
    discord: 'Summarise the last day in my servers',
    slack: 'Find the Slack messages about our next launch',
  };
  return products.map((p) => table[p]).filter((t): t is string => !!t).slice(0, 2);
}
