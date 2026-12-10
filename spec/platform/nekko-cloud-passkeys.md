---
title: Nekko Cloud passkeys
area: platform
status: in-progress
---

# Nekko Cloud passkeys

Tracking: [#4646](https://github.com/nekko-labs/nekko-agent/issues/4646) (web), [#4647](https://github.com/nekko-labs/nekko-agent/issues/4647) (desktop), [#4648](https://github.com/nekko-labs/nekko-agent/issues/4648) (iPhone), [#4649](https://github.com/nekko-labs/nekko-agent/issues/4649) (Android). Decision: [0176](../../docs/decisions/0176-passkeys-for-the-account-run-webauthn-in-nekko-cloud.md). Design: `nekko-designs/web-sign-in-design-v3.html`.

## Goal

A person can protect their Nekko account with a passkey and sign in with it: no code to wait for, and nothing to phish. The email code always still works.

## Behaviour

- **Offer.** Right after the email code on a new account, and once on first sign-in with Apple, Google or GitHub, a step reads: "We strongly recommend using a passkey to protect your data against quickly evolving hackers. It's as easy as one button to add, and you can use your Touch ID." (Face ID on iPhone, Windows Hello on Windows, "your fingerprint or face" on Android.) **Create a passkey** is the one primary; **Not now** is a quiet button and moves on. Nothing is drawn where the browser cannot make passkeys.
- **Sign in.** A "Sign in with a passkey" button on the sign-in page wherever the browser supports passkeys, plus passkey autofill (conditional UI) in the email field. A cancelled sheet is not an error: the page says so quietly and the email field is right there.
- **Account > Sign-in.** Lists passkeys by name, when added and when last used, with Add and Remove. **Remove asks for confirmation** (no Undo toast) and says the email code still works. An older account, or one that chose Not now, sees a reminder; **Later** hides it for 30 days and after a second Later it does not return.
- **No icon plates.** Icons stand on the page alone, Gentleface `key` and `check` ([design system](../../docs/design-system.md)).

## Acceptance criteria

- A passkey sign-in answers with the same device token a completed email code does, behind the same invite-only gate, and never creates a sync device or key. It does not unlock encrypted sync: a new computer still needs approval from another device or the recovery key ([sync encryption](../../docs/SYNC-ENCRYPTION.md)).
- The server checks, on every ceremony, a single-use challenge that expires after three minutes, the origin, the RP ID (`nekkoagent.com`), user presence and user verification, and that the sign count does not go backwards. Only the credential id, public key and count are stored. Both routes are rate limited.
- At most ten passkeys per account. Deleting the account deletes them; the export lists names and dates only.
- A computer's step-up security keys ([security keys](../../docs/security-keys.md)) stay separate: a different relying party and a different job.

## Status

- [implemented 2026-12-10, not yet deployed] Server: `apps/nekko-agent-api/src/passkeys.ts`, migration 0036, tests with a software authenticator.
- [implemented 2026-12-10, not yet verified in a real browser with a real authenticator] Web: nekkoagent.com/account.
- [planned] Desktop, iPhone and Android, which need the platform's association with nekkoagent.com (see the follow-up issues).
- [planned] The rest of the v3 sign-in page (an email-first flow that also creates accounts); today the page only signs existing accounts in.
