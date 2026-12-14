---
status: proposed
date: 2026-12-14
---

# 0183. Connectors sign in with the service, and hold several accounts

## Context

Connectors for the services people use most ask for a pasted key: a Linear API
key, a Jira site, email and API token, a Trello key and token, a Discord bot
token, a Teams webhook, and for Gmail and Drive an access token copied out of
Google's OAuth Playground that dies within the hour (#4973). Each connector is
one entry keyed by its kind in `settings.json`, so it holds one account: a
personal and a work Google cannot sit side by side. The design is
[connector-accounts-wizard-design.html](../../nekko-designs/connector-accounts-wizard-design.html).

## Options considered

1. **Keep keys, polish the steps.** Cheap, but every service still needs a
   developer page, Google stays broken, and one account each.
2. **A hosted connector service** (Nango, Composio, or our own on Nekko Cloud)
   that holds every token and proxies every read. One client secret per
   service in one place, but every read of a user's mail and files would pass
   through our servers, which breaks the local-first promise.
3. **Sign-in on this computer, tokens on this computer.** The desktop runs
   OAuth 2.0 authorization code with PKCE and a loopback redirect (RFC 8252),
   keeps the tokens in the keystore, and calls each service directly. Nekko
   Cloud only steps in for the token request of a service that will not issue
   tokens without a client secret, and sees no reads.

## Decision

Option 3.

### Accounts, not one entry per kind

- A **connector account** is one sign-in with one provider:
  `connectorAccounts[]` in settings, `{ id, provider, account, name?, products, connectedAt, tokenKey, status }`.
  The token (access, refresh, expiry, granted scopes) lives in the token store
  under `connector:<id>`, which the keystore holds ([0046](0046-secrets-live-in-the-os-keystore.md)).
  `settings.json` never carries it.
- An account turns **products** on or off (`gmail`, `gdrive`, `gcal` for one
  Google account) and keeps a **selection** per product: which calendars,
  Drive folders, Jira sites and projects, Linear teams, Trello boards, Discord
  servers, Teams teams. Empty means everything the sign-in reaches.
- Signing in again as an account already present merges the new products into
  it instead of adding a twin. A second account is a second entry.
- Readers keyed by kind keep working: `connector:fetch`, the chat snippets and
  chat defaults read every account with that product on, plus any key-based
  entry for the kind, and label each result with its account. `connectors:list`
  reports such a kind as connected without writing it back.
- Key-based connectors stay as they are and stay a fallback on every one of
  the six services ("Use a key instead").

### One flow for every service

`connectorAccount:begin(provider, products, { accountId?, loginHint? })`
starts a session: PKCE pair, `state`, a loopback listener on 127.0.0.1 on a
free port, and the authorize URL with the union of the products' scopes
(adding a product to an account asks only for the new scopes, with the
account preselected). The UI opens the URL in the browser. The listener takes
the code, checks `state`, exchanges it, reads who signed in, saves the account
and publishes `connectorAccount:status`. Sessions end after 10 minutes or on
`connectorAccount:cancel`. Renewal follows `oauth:fresh`: one renewal at a
time per token, since some services rotate the refresh token.

Services that only accept a fixed, registered redirect go through
`https://nekkoagent.com/auth/connect`: the page reads the port from `state`
(`<port>.<random>`) and sends the browser on to
`http://127.0.0.1:<port>/callback`, as `/auth/openrouter` already does. The
code is useless without the verifier, which never leaves the computer.

### Per service

| Service | Products | Sign-in | Secret | Redirect | Accounts |
| --- | --- | --- | --- | --- | --- |
| **Google** | Gmail, Drive (Docs, Sheets, Slides through Drive), Calendar | OAuth, Desktop app client, PKCE, `access_type=offline`, `include_granted_scopes=true`, `prompt=select_account consent` | The desktop client's secret ships in the app (Google treats it as not secret for installed apps) | Loopback, any port | One grant per Google account; `login_hint` when adding a product to one |
| **Microsoft** | Outlook mail, Outlook calendar, OneDrive, Teams | OAuth, public client, PKCE, tenant `common`, `offline_access` | None | Loopback, `http://localhost` any port | Work, school and personal accounts; `prompt=select_account`; Teams needs a work or school account |
| **Atlassian** | Jira (Confluence later) | OAuth 2.0 (3LO), `offline_access`, `audience=api.atlassian.com` | Required by Atlassian even with PKCE: Nekko Cloud's `/v1/connector-oauth/atlassian/token` adds it to the code exchange and to each renewal, and keeps nothing | Fixed: `nekkoagent.com/auth/connect` | One Atlassian account reaches several sites (`accessible-resources`); the wizard picks sites, then projects |
| **Linear** | Linear | OAuth, PKCE without a secret, `actor=user`, `prompt=consent` | None | Fixed: `nekkoagent.com/auth/connect` | One grant per workspace; a second workspace is a second account |
| **Trello** | Trello | Trello's own authorize page (`response_type=token`, `expiration=never`, `scope=read,write`, `callback_method=fragment`) with the app's public API key | None (the API key is public by design) | Fixed: `nekkoagent.com/auth/connect`; the token arrives in the fragment, which the listener's page posts back to itself | One per Trello member; boards are picked after |
| **Discord** | Discord | OAuth with `identify guilds`, public client, PKCE | None | Fixed: `nekkoagent.com/auth/connect` | One per Discord user; the wizard lists their servers |

Reading messages needs a bot in the server: Discord gives a user's sign-in no
message access. Until a Nekko bot runs on Nekko Cloud (with the Nekko App
chat surfaces), the wizard's Discord step signs in to list servers and then
asks for the user's own bot token, which it already supports.

### Scopes, read-only first

| Product | Scopes |
| --- | --- |
| Gmail | `gmail.readonly` |
| Drive | `drive.readonly` |
| Google Calendar | `calendar.readonly` |
| Outlook mail | `Mail.Read` |
| Outlook calendar | `Calendars.Read` |
| OneDrive | `Files.Read.All` |
| Teams | `Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All` (the last needs an admin's approval in most organizations; the wizard says so and keeps the rest) |
| Jira | `read:jira-work read:jira-user offline_access` |
| Linear | `read` (`write` when actions arrive) |
| Trello | `read` (`write` when actions arrive) |
| Discord | `identify guilds` |

Every Google and Microsoft sign-in adds `openid email profile` to know the
account. When a person unticks a scope on Google's consent screen, the account
is saved with the products it did get and the wizard names the rest.

### Client ids

Each service needs an app registered under Nekko Labs. The client ids, the
Google desktop secret and the Trello key are compiled in from
`NEKKO_<SERVICE>_CLIENT_ID` (and `_CLIENT_SECRET`, `NEKKO_TRELLO_APP_KEY`) at
release build time; the same names in the environment override them for
development. A build without one offers that service's key steps only and the
wizard says sign-in is not set up in this build.

## Consequences

- The connector keeps working with the network on this computer only; All
  connections off and the per-connection switches cover it, and the
  Connections log shows each service's host ([connections](../../spec/platform/connections-switch-and-activity-log.md)).
- **Google review.** `gmail.readonly` and `drive.readonly` are restricted
  scopes: past 100 users the Google app needs verification and a yearly
  security assessment, and while it is in Testing, Google ends its refresh
  tokens after 7 days (Reconnect covers it). `calendar.readonly` needs
  verification only.
- **Microsoft** needs publisher verification to show a verified name on the
  consent screen; organizations that block user consent need an admin to
  approve Nekko Agent once.
- **Atlassian** renewals depend on Nekko Cloud being reachable. If it is down,
  Jira reads work until the access token ends (an hour), then the account
  reads Reconnect.
- **The Local Web UI** has no loopback sign-in today (`signIn: false`); it
  shows key steps only, as model sign-in does.
- Phones cannot start a sign-in or read a token. Seeing accounts and their
  status opens to them with their screens (#4983).
