---
status: accepted
date: 2026-12-10
---

# 0176. Account passkeys run WebAuthn in Nekko Cloud, and stay separate from a computer's security keys

Issue [#4646](https://github.com/nekko-labs/nekko-agent/issues/4646). Spec: [Nekko Cloud passkeys](../../spec/platform/nekko-cloud-passkeys.md). Builds on [0005](0005-supabase-for-identity-only.md) and [0018](0018-the-computer-is-the-relying-party-for-step-up.md).

## Context

The Nekko Cloud account signs in with Supabase Auth (an emailed code, Google, GitHub, Apple), and Nekko Cloud trades that session for its own `nk_` device token (`POST /v1/auth/session`). Philip asked for passkeys on the account, shown to people after their code and used to sign in.

Supabase Auth announced Passkeys on 2026-05-28 as a beta: `registerPasskey()` and `signInWithPasskey()` in supabase-js, switched on in the dashboard with the relying party details, with the docs still calling it experimental and the API open to change. Our web page, iPhone, Android and desktop apps talk to Supabase over plain REST (the desktop from Rust), not through supabase-js.

Separately, a computer already registers FIDO2 keys and passkeys as a second factor for guarded actions ([security keys](../security-keys.md), decision 0018). Its relying party is the computer itself (`nekko-computer:<install id>`), the public halves live in a file on that computer, and nothing about it reaches Nekko Cloud.

## Options considered

1. **Supabase passkeys.** Nothing to maintain on our side. But it is beta, so every API change reaches four clients; it needs a dashboard switch and relying party settings we cannot test here; its sessions would still go through `/v1/auth/session`, so the account gates, rate limits and tests stay ours anyway; and the apps would each need Supabase's request shapes rather than ours. One user report says the Management API refused to turn it on for a Pro project.
2. **WebAuthn in `apps/nekko-agent-api` with SimpleWebAuthn (MIT).** A passkey sign-in ends in the same place as a completed email code: an `nk_` token, behind the same invite-only gate. We own the challenge store, the rate limits and the tests, the API is one small, stable shape for every client, and nothing needs the Supabase dashboard.
3. **Reuse the computer's step-up keys for the account.** One list for everything. But the two do opposite jobs: step-up asks a person at a computer to confirm a guarded action, and its keys are deliberately unknown to Nekko Labs; an account passkey proves who someone is to Nekko Cloud.

## Decision

Option 2, with the two kinds of passkey kept apart.

- **Our own WebAuthn, SimpleWebAuthn v14 (MIT).** Relying party id `nekkoagent.com`, origins `https://nekkoagent.com` and `https://www.nekkoagent.com` (`PASSKEY_RP_ID`, `PASSKEY_ORIGINS`). Challenges are single use and expire after three minutes; origin, RP ID, user presence and user verification are checked on the server; the sign count must not go backwards; only the credential id, public key and count are stored. Sign-in and registration are rate limited per address.
- **A passkey is exactly as strong as a completed email code, and no stronger.** It issues the same `nk_` device token and never a sync device, wrap or key. Sign-in still never grants keyring access ([sync encryption](../SYNC-ENCRYPTION.md)): a new computer still needs approval from another device or the recovery key.
- **The email code always works.** There are no passkey-only accounts, so a lost device never locks anyone out, and removing the last passkey changes nothing else.
- **One passkey list per account, separate from a computer's security keys.** The account list is the relying party `nekkoagent.com` and lives in Nekko Cloud; a computer's step-up methods stay on that computer under its own relying party, as 0018 decided. Merging them would either put step-up keys where Nekko Labs can read their public halves, against 0018's point, or make an account sign-in unlock guarded actions on a computer. The Security settings page and the account page say which is which.
- **Web first.** The desktop, iPhone and Android apps follow in [#4647](https://github.com/nekko-labs/nekko-agent/issues/4647), [#4648](https://github.com/nekko-labs/nekko-agent/issues/4648) and [#4649](https://github.com/nekko-labs/nekko-agent/issues/4649). The same relying party serves them: native apps need the platform's domain association files on nekkoagent.com.

## Product defaults, confirmed

Philip confirmed these on 2026-12-10; they are no longer open questions, and every client follows them.

- The email code always still works.
- The passkey step after the sign-up code is optional and recommended.
- "Later" hides the reminder for 30 days, and it is gone after the second dismissal.
- Removing a passkey asks for confirmation.
- One passkey list per account, separate from the desktop's security-key second factor.
- Provider sign-ins (Apple, Google, GitHub) see the offer once.
- The passkey button shows wherever passkeys are supported, with autofill in the email field.

## The phones (#4648, #4649)

The phones use the same relying party and the same routes, with the platform's own API: AuthenticationServices on iPhone, Credential Manager on Android. Two things follow from the relying party being a web domain. nekkoagent.com serves `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` so each OS lets the app act for it. And the server's allowed origins gain the Android app's `android:apk-key-hash:` origin, derived from the SHA-256 of its signing certificate (`PASSKEY_ANDROID_CERT_SHA256`, a public fingerprint, so config rather than a secret); the iPhone needs nothing extra, because its ceremonies carry `https://nekkoagent.com`.

## Consequences

- We carry the WebAuthn code, with an audited library under it and software-authenticator tests (wrong origin, wrong RP ID, replayed and expired challenges, missing user verification, a regressing counter).
- The RP ID cannot change later without orphaning every passkey, so it is set once in `fly.toml`.
- Passkeys registered on the web are usable from the apps only after those apps ship the platform association, which is why they are separate issues.
- Revisit Supabase's passkeys when they leave beta, only if it would remove our code without touching the gates above.
