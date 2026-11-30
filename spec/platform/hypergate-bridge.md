---
title: Hypergate bridge in Nekko Cloud
area: platform
status: in-progress
---

# Hypergate bridge in Nekko Cloud

Opt-in staff preview, beside [Hypergate setup in Nekko Cloud](hypergate-cloud-setup.md). It lets Claude, ChatGPT and the Nekko Agent iPhone app use the connectors of a Mac's Hypergate through `https://mcp.hypergate.app/mcp`. Hypergate stays fully usable without an account; only the bridge needs one. The same staff check as the setup preview gates it; other accounts see Coming soon.

## What passes through

While the bridge is on, Nekko Cloud passes each MCP request body from the app to the Mac and the reply back, and can read them in plaintext. Keys never reach Nekko Cloud: the vault stays on the Mac, and the Mac only offers connectors to remote callers (no vault, installs, server requests or audit log). Tools run on the Mac, so it must be awake and online. Version 1 holds one Mac per account; a newer connection replaces the older one.

## What is stored

No request or reply body is stored or logged. Logs hold metadata only: app, status and byte counts. The database holds:

- OAuth clients registered by apps (name, redirect URIs, app key) and grants per account and app (created, last used, revoked).
- Authorization codes, access tokens (1 hour) and refresh tokens (60 days, rotated), only as SHA-256 hashes.
- The Mac's bridge token, an ordinary `nk_` token with purpose `hypergate-bridge`.

An app is keyed by the origin of its redirect URI, so Claude or ChatGPT registering again lands on the same grant. Revoking a grant invalidates its tokens at once. In v1 that happens from the Mac: deleting the app's agent in Hypergate sends a `revoke` frame. There is no revoke on the account page yet.

## The gate on `/mcp`

`POST /mcp` accepts an OAuth access token, or an `nk_` token with purpose `hypergate-mcp` (the iPhone app). Ordinary device tokens and the bridge token are refused. Without a valid token it returns `401` with a `WWW-Authenticate` header pointing at the protected-resource metadata. Accounts must pass the deployment's account gate and the staff check. Requests are limited per token, 4 MB per body, with a call timeout. `initialize` and `ping` are answered by the cloud with static content, so adding the connector works while the Mac sleeps; every other method goes to the Mac, and an offline Mac gets a JSON-RPC error.

## Routes

All answer only on the `mcp.hypergate.app` Host; other hosts get 404.

- `GET /` a small Hypergate page, `/favicon.svg`, `/favicon.ico` and `/icon-512.png`, so Google indexes Hypergate's icon for the host (Claude shows that as the connector icon).
- `POST /mcp` as above; `GET` and `DELETE` return 405.
- `GET /v1/hypergate/bridge` WebSocket the Mac dials out to; its first frame authenticates, pings every 25 s, dropped after 55 s of silence.
- `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
- `POST /oauth/register` (dynamic client registration, PKCE `S256` required; no client ID metadata documents yet).
- `GET /oauth/authorize` and its email, code and consent steps: email-code sign-in on a server-rendered page with a signed short-lived state, then an Allow or Deny screen. No cookie session.
- `POST /oauth/token` for authorization code and refresh token grants.

Deployment and environment variables are in the API's README.
