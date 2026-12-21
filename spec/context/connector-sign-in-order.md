---
title: "Connector sign-in order: a pasted key is the last resort"
area: context
---

# Connector sign-in order: a pasted key is the last resort

`[policy settled 2026-12-20; Floop through Hypergate implemented 2026-12-20; the other services are planned, see Status]`

**User intent:** finding, creating and pasting an API key is too much work to ask of anyone. Philip asked for every connector to use whatever sign-in is easiest first, and to ask for a key only when nothing else can work: "any sort of login is easier." A connection that comes from a gateway (Hypergate) should say so on the Connectors page.

## The order

A connector's Connect tries these in turn and stops at the first that works. The key steps stay reachable behind a quiet "Use a key" (or "Use a token") beside Connect, never as the first thing shown when another way exists.

1. **A sign-in already on this computer**, in one click, with nothing to type: the GitHub CLI's (`gh`) for GitHub, or **Hypergate's** for a service Hypergate runs (Floop today). Nothing secret reaches the UI.
2. **Sign in with the service in the browser** (OAuth, [connector accounts](connector-accounts.md)): Google, Microsoft, Jira, Linear, Trello, Discord. A build without the service's registered app falls back to the next step.
3. **The service's own MCP server with its own browser sign-in, through Hypergate**: Hypergate adds the official remote server (Linear, Atlassian, GitHub are in its catalog) and holds the sign-in; Nekko Agent reads through the gateway. No app registration is needed on our side.
4. **A command-line sign-in** the service's CLI keeps (`gh auth login`, `floop login`), read by the daemon.
5. **A pasted key**, only when none of the above exists for the service.

## Connections that come from a gateway

- **Saved as a pointer, not a secret.** A connector served by Hypergate is saved as `{ kind, connected, settings: { via: "hypergate", account } }` with no token. Reads (`connector:fetch`, Next up's `connector:assigned`) and Next up's write-back (`connector:act`) call the service's own MCP tools on the paired gateway entry, through the active profile's MCP client. The service sign-in stays in Hypergate.
- **Shown in place, once.** The connector keeps its row in its own group (Floop stays under Project management). Connected, its second line reads "Through Hypergate · ‹who›" instead of "Connected · On demand", so the person sees where the sign-in lives without a second row. Disconnect removes only Nekko Agent's pointer; Floop stays signed in inside Hypergate.
- **Hypergate's own row** stays in the Gateways group and counts the servers it runs.
- **Errors say what to do:** Hypergate not paired ("Connect Hypergate on the Connectors page first"), not running ("Start it on the Connectors page"), or not serving the service ("Add it in Hypergate, then connect again"). A gateway server that failed because Hypergate was down when the app started is restarted on the next read.
- **Same boundaries as any connector:** the Connections switch's connectors connection gates gateway reads; Next up's write-back is still off until the person turns it on per tool; a Floop link is kept only when the server is https (or http on this computer).

## Status

- **Floop through Hypergate** `[implemented 2026-12-20]`: one-click Connect when the paired Hypergate serves Floop (`floop_whoami` and `floop_list`), "Use a key" for the URL-and-token steps. Verified with a scratch daemon paired with a live Hypergate: detect found the sign-in, Connect saved an entry with no token, reads returned the person's open tasks with links, search narrowed them, and write-back stayed refused until turned on. Unit tests cover the parsing, the row's states and the saved-entry check. Write-back through the gateway (`floop_done`, `floop_note`) is not yet exercised against a live server.
- **Linear, Jira and GitHub through Hypergate's catalog servers** `[planned]`: their official remote MCP servers sign in in the browser; each needs its tools mapped to resources the way Floop's are.
- **Asana, Todoist, ClickUp, Slack** `[planned]`: browser sign-in or their official MCP servers where they exist; key steps until then.
- **Registered OAuth apps for the six account services** `[not done]`: release builds show key steps for Jira, Linear and Trello until the client ids are set (see [connector accounts](connector-accounts.md)).
- **Phone apps** do not show "Through Hypergate" yet.

## Progress and connection details (#5409)

Implemented for the desktop connector grid, not verified with live accounts. People should know whether to wait or act. Announce sign-in discovery, connecting, checking access and waiting for input on the relevant row. Keep the gateway and identity visible after setup. Details starts collapsed and shows the method, safe host and connection time when known, and the latest check this visit. New GitHub CLI imports record their source; don't guess for older tokens. Never display credentials or raw check errors. Opening details does not fetch resources. Check connection explicitly reads, keeping only a count, time and outcome. A failed check is retryable and does not disconnect. Browsing, repository controls and disconnect remain available inside. Account sign-ins keep their own wizard and expandable account rows. Hypergate shows local pairing details, MCP servers distinguish enabled configuration from verified access, and a running Telegram listener folds its settings.
