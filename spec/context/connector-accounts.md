---
title: "Connector accounts: sign in with the service, several accounts each"
area: context
---

# Connector accounts: sign in with the service, several accounts each

`[implemented 2026-12-14, #4973: engine and desktop wizard, unit-tested and captured against stub services; not yet checked against any live service, and no OAuth apps are registered yet, so release builds show each service's key steps]`

**User intent:** connect Google, Microsoft, Jira, Linear, Trello, Discord and Slack the way apps connect: sign in with the service in the browser, choose which of its products to connect, choose what inside each one, and add a second or third account (personal and work) the same way. No API keys to find and paste for these seven.

Design: [connector-accounts-wizard-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/connector-accounts-wizard-design.html). Technical approach per service: [decision 0183](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0183-connectors-sign-in-with-several-accounts.md).

## What the person sees

- **Accounts in Settings › Connectors** (under Privacy and devices; they were at the top of the Connectors page until 2026-12-23, #5464, a choice to try that Philip has still to confirm), with the key-based connectors below them. Every Connect GitHub or Connect Linear in the app opens this page, and Plugins › Connectors has **Manage accounts**. Grouped under their service: one row per account (avatar, email or workspace, the marks of the products it serves, a dot and a word for its state). A service's heading has Add account. Services with no account sit together under Not connected. Key-based connectors keep their groups below.
- **The wizard** (Connect an account, or a service's Connect or Add account) has up to five steps, one decision each:
  1. Which service (skipped when opened from a service).
  2. Which products (Gmail, Drive, Docs, Calendar; Outlook mail, Outlook calendar, OneDrive, Teams). Skipped for single-product services (Jira, Linear, Trello, Discord, Slack). Slack shows what Nekko can do there instead.
  3. Which account: an existing one (adds the products to it) or another one. Skipped when the service has none yet. Then **Sign in with ‹service›** opens the browser, and the wizard waits with Cancel, Copy link and Open again. The browser lands on a page served by the app on this computer that says the sign-in is done.
  4. What inside each product, one tab per product: calendars; all of Drive or some folders; Gmail labels; Microsoft teams; Jira sites, then projects; Linear teams; Trello boards; Discord servers. Slack has nothing to choose. Everything starts ticked; Skip keeps it.
  5. Done: the account, its products, and two suggested prompts that start a chat.
- **An opened account** shows a switch per product, what each reads (Choose changes it), Sign in again and Remove account (with Undo).
- **Read only, with two exceptions.** Every other scope a sign-in asks for reads; nothing sends, edits or deletes. Slack is one exception (below). The other is **Save drafts and send email** on a Google account's Gmail row `[implemented 2026-12-30, #6107; unit-tested against stubbed Google, never run against live Google]`: a switch of its own, off for every account and never part of a default sign-in. Turning it on starts a sign-in for just `gmail.compose` (restricted; covers drafts and sending) on the same account (`login_hint`, `include_granted_scopes`), and the account is the one signed in as or nothing changes. Turning it off stops Nekko using it at once (the grant stays on Google until the person removes it there, and the row says so), and turning it on again then needs no sign-in. Accounts that existed before stay read-only with no new consent. If the permission is unticked on Google's page the account keeps reading and the row says Google didn't allow it. It is used only by automation steps ([Gmail drafts and sending](../automation/workflows-procedural-automation.md)); no chat tool gets it, and phones cannot begin the sign-in or change the switch (`connectorAccount:begin` and `:update` are never phone channels). Decision: [0202](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0202-gmail-drafts-and-sending-are-a-permission-of-their-own.md), amending 0183.
- **Slack** `[implemented 2026-12-30, #6123; tested against stubbed Slack, never run against live Slack]`. Sign-in is the first choice and the bot token is the folded fallback under it. The person signs in as themselves, and the screen says so before the browser opens: posts appear under their name, not as an app. Decision: [0203](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0203-slack-signs-in-as-the-person-with-pkce.md), amending 0183.
  - One sign-in asks for `channels:read`, `groups:read`, `channels:history`, `groups:history`, `search:read` and `chat:write`, and no bot scopes. Slack's `search:read` covers everything the person can see, direct messages included, and the screen says that too.
  - Only an automation's **Post a Slack message** step posts. No chat tool does, and phones cannot begin the sign-in.
  - One account per workspace. With several signed in, the post step has to name one in its **Workspace** field; a trigger reads every signed-in workspace that has the channel, and a channel ID pins one.
  - A bot token that is already connected keeps working and is used first, so nothing changes for existing automations. Slack does not notify people about their own posts, so someone who wants to be pinged needs the bot token; the screen says so.
  - A workspace whose sign-in ended says so and offers Sign in again. Triggers skip it and keep reading the others; a passing failure moves no cursor, so nothing is missed.

## Rules

- Signing in as an account that is already connected adds the products to it; it never creates a second row for the same account.
- A product unticked on the service's consent page is saved off with "Access wasn't allowed" and an Ask again button; the others connect.
- Teams messages need an organization admin's approval in most tenants. Teams and channels list without it; the wizard says so and offers the admin-consent link.
- Discord gives a user's sign-in no message access. Signing in lists the person's servers; reading messages needs a bot in the server (their own bot token today, a Nekko bot later).
- An account whose sign-in expired or was revoked says so and offers Reconnect; nothing else on the page changes.
- Removing an account forgets it and its token and, once Undo has passed, revokes the sign-in where the service allows it (Google). Chats keep what they already read.
- When this build has no sign-in for a service, or sign-in is off (the Local Web UI), the service shows its key steps instead, and every service offers Use a key instead.
- Adding, changing and removing accounts happen on the computer; phones get none of those channels. Phones listing accounts and their state is planned with their screens (#4983); until then the two read channels stay closed to phones too.

## Privacy and security

- Tokens live in the OS keystore through the token store, never in `settings.json`, logs, error messages or anything sent to the UI or a phone.
- Reads go from this computer straight to the service. Nekko Cloud only adds Atlassian's client secret to Jira's token requests and keeps nothing.
- The sign-in uses PKCE and a `state` check; the listener is on 127.0.0.1, takes one callback and closes. Sessions expire after 10 minutes. Slack accepts only registered addresses, so its listener uses the first free port of 28473, 28474 and 28475; the others use any free port.
- Slack needs no client secret: none ships in the app and Nekko Cloud takes no part.
- All connections off and the Connectors switch in Settings > Connections block these calls like any other connector; the Connections log lists each service's host.

## Acceptance

- Two Google accounts connect side by side, each with its own products, and a Gmail read in chat labels which account each thread came from.
- Adding Calendar to an existing Google account asks Google only for Calendar, with that account preselected, and merges into the existing row.
- A Jira account with two sites reads only the projects chosen.
- No token appears in `settings.json`, a log line or an IPC response.

## Not yet

- OAuth apps registered with each service and their client ids in release builds.
- Google app verification for the restricted Gmail and Drive scopes (until then: up to 100 test users, and Google ends refresh tokens after 7 days).
- A registered Slack app (`NEKKO_SLACK_CLIENT_ID`; release builds already read it from the repository variable of that name) and a live check of it. Until it is a Marketplace app, Slack limits workspaces other than its own to one channel read a minute and 15 messages each, which slows Slack triggers.
- A Nekko-run Discord bot. Confluence, SharePoint sites as their own product, and write actions other than Gmail drafts and sending and Slack posts. A live check of the Gmail permission needs a registered Google OAuth client (`NEKKO_GOOGLE_CLIENT_ID`), which does not exist yet.
