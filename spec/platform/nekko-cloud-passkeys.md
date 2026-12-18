---
title: Nekko Cloud passkeys
area: platform
status: in-progress
---

# Nekko Cloud passkeys

Tracking: [#4646](https://github.com/nekko-labs/nekko-agent/issues/4646) (web), [#4647](https://github.com/nekko-labs/nekko-agent/issues/4647) (desktop), [#4648](https://github.com/nekko-labs/nekko-agent/issues/4648) (iPhone), [#4649](https://github.com/nekko-labs/nekko-agent/issues/4649) (Android). Decision: [0176](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0176-passkeys-for-the-account-run-webauthn-in-nekko-cloud.md). Design: `nekko-designs/web-sign-in-design-v3.html`.

## Goal

A person can protect their Nekko account with a passkey and sign in with it: no code to wait for, and nothing to phish. The email code always still works.

## Behaviour

- **Offer.** Right after the email code on a new account, and once on first sign-in with Apple, Google or GitHub, a step reads: "We strongly recommend using a passkey to protect your data against quickly evolving hackers. It's as easy as one button to add, and you can use your Touch ID." (Face ID on iPhone, Windows Hello on Windows, "your fingerprint or face" on Android.) **Create a passkey** is the one primary; **Not now** is a quiet button and moves on. Nothing is drawn where the browser cannot make passkeys.
- **Sign in.** A "Sign in with a passkey" button on the sign-in page wherever the browser supports passkeys, plus passkey autofill (conditional UI) in the email field. A cancelled sheet is not an error: the page says so quietly and the email field is right there.
- **Account > Sign-in.** Lists passkeys by name, when added and when last used, with Add and Remove. **Remove asks for confirmation** (no Undo toast) and says the email code still works. An older account, or one that chose Not now, sees a reminder; **Later** hides it for 30 days and after a second Later it does not return.
- **No icon plates.** Icons stand on the page alone, Gentleface `key` and `check` ([design system](../../docs/design-system.md)).

## Product defaults (confirmed by Philip, 2026-12-10)

Every default below is settled, not pending. The web, iPhone and Android all follow them.

- The email code always still works. There are no passkey-only accounts.
- The passkey step after the sign-up code is optional and recommended: **Create a passkey** is the primary, **Not now** moves on.
- **Later** on the reminder hides it for 30 days, and it is gone after the second dismissal.
- Removing a passkey asks for confirmation first, and says the email code still works.
- There is one passkey list per account, separate from a computer's security-key second factor ([security keys](../../docs/security-keys.md)).
- A sign-in with Apple, Google or GitHub sees the offer once.
- The passkey button shows wherever the device supports passkeys, and the email field offers them as autofill.

## Acceptance criteria

- A passkey sign-in answers with the same device token a completed email code does, behind the same invite-only gate, and never creates a sync device or key. It does not unlock encrypted sync: a new computer still needs approval from another device or the recovery key ([sync encryption](../../docs/SYNC-ENCRYPTION.md)).
- The server checks, on every ceremony, a single-use challenge that expires after three minutes, the origin, the RP ID (`nekkoagent.com`), user presence and user verification, and that the sign count does not go backwards. Only the credential id, public key and count are stored. Both routes are rate limited.
- At most ten passkeys per account. Deleting the account deletes them; the export lists names and dates only.
- The server accepts the iPhone app's ceremonies as the web origin `https://nekkoagent.com` (the app's associated domain makes it the relying party) and the Android app's as `android:apk-key-hash:<unpadded base64url of its signing certificate's SHA-256>`, configured with `PASSKEY_ANDROID_CERT_SHA256` (a public fingerprint, not a secret). Without that value set, Android passkeys are refused.
- nekkoagent.com serves `/.well-known/apple-app-site-association` (`webcredentials` for the app's team and bundle id) and `/.well-known/assetlinks.json` (`get_login_creds` for the Android package and its signing certificate) as `application/json`, directly, with no redirect.
- A computer's step-up security keys ([security keys](../../docs/security-keys.md)) stay separate: a different relying party and a different job.

## Status

- [implemented 2026-12-10, not yet deployed] Server: `apps/nekko-agent-api/src/passkeys.ts`, migration 0036, tests with a software authenticator.
- [implemented 2026-12-10, not yet verified in a real browser with a real authenticator] Web: nekkoagent.com/account.
- [implemented 2026-12-10, not yet deployed] The association files, the Android origin setting and their tests ([#4655](https://github.com/nekko-labs/nekko-agent/issues/4655)). The Android file still holds a named placeholder for the release certificate's SHA-256: see the iPhone and Android entries for what is blocked.
- [implemented 2026-12-10, iPhone: NekkoKit and its unit tests pass (`swift test`), the app target builds for the simulator; no real-device passkey ceremony has been run, so it is not verified on a device] iPhone ([#4648](https://github.com/nekko-labs/nekko-agent/issues/4648)): AuthenticationServices (`ASAuthorizationPlatformPublicKeyCredentialProvider`) for the relying party `nekkoagent.com`, with the `webcredentials:nekkoagent.com` associated domain. The one-time offer after sign-in (Face ID or Touch ID named), **Sign in with a passkey** and the AutoFill-assisted request in the email field on the Nekko Cloud sign-in, Account > Passkeys with Add and an in-place confirmation before Remove, and the account reminder with Later. Request and response mapping is in `NekkoKit/Passkeys.swift`.
- [implemented 2026-12-10, JVM-tested and compiled, no real-device ceremony yet] Android ([#4649](https://github.com/nekko-labs/nekko-agent/issues/4649)): Credential Manager (`androidx.credentials`), the same offer, sign-in button, reminder and list with a confirmed Remove as the web, in Settings > Nekko Cloud and its account page, worded "your fingerprint or face". Sign-in is the button only: the email field does not list passkeys as autofill (Credential Manager's autofill hook is a platform View API Compose does not expose, so it is not built). Release blocker: the release signing certificate's SHA-256 is not in the repo, so `assetlinks.json` holds a placeholder and `PASSKEY_ANDROID_CERT_SHA256` is unset; until Philip supplies it (Play Console > App integrity > App signing key certificate) the system refuses the app's relying party and the app says passkeys are not set up for this version. Debug builds are signed with another certificate and are refused the same way.
- [planned] Desktop ([#4647](https://github.com/nekko-labs/nekko-agent/issues/4647)).
- [planned] The rest of the v3 sign-in page (an email-first flow that also creates accounts); today the page only signs existing accounts in.
