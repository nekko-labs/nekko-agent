---
status: accepted
date: 2026-12-11
---

# 0177. An invite opens without an account, and offers one first

Requested by Philip on 2026-12-11, answering whether someone without a Nekko Cloud account can open a file shared with them: "yes, they can, but they need to enter their email and confirm. we can ask if they want to create the account with 1 click. (maybe open the link or create the account and open the link) with the create encouraged first (make sure the policy agreements are listed if needed for legal purposes)". Amends [0174](0174-shares-gate-on-who-not-just-the-link.md). Spec: [Library on Nekko Cloud](../../spec/platform/library-on-nekko-cloud.md#the-links-page-4485).

## Context

0174 addressed people by email "whether or not they have an account yet", but the link's page could only sign in an existing account: it asked Supabase for a code with `create_user: false`, and waitlist mode (decision 0154) refused a new address at `POST /v1/auth/session`. Someone invited without an account had no way in.

## Decision

- **The address is proven first, always.** The page sends a code to any address (`create_user: true` there only) and verifies it. Nothing else changes for an address the file was not shared with: `POST /v1/s/:id/open` answers 403 and its new Supabase user is queued for deletion.
- **An existing account just signs in**, with no question asked.
- **Without an account, the invited address chooses.** **Create account and open** comes first and is the filled button. Under it, before the click: "By creating an account you agree to the Terms and Privacy policy, and confirm you are 16 or older", both linked. **Just open the file** is the quiet second choice.
- **Creating the account is the invitation.** Being on a share's people list admits the address past the waitlist, on the Free plan. The Terms and Privacy policy versions shown are recorded in `consent_history` (kind `terms`, `<terms>_<privacy>` dates) with the time, so we can show what was accepted. A test fails if the versions the page sends drift from the published pages.
- **Just opening keeps nothing.** The file is handed over once, the people list records when it was first opened (as for anyone), and the Supabase user the code made is deleted at once. Opening it again needs a new code.
- An env allow-list (`NEKKO_ACCOUNTS_ALLOWED_*`) still wins: an address outside it can just open, but not make an account it could not use.

## Alternatives not taken

- **Always make an account on sign-in.** One step fewer, but it signs people up to Terms they never saw, and Philip wanted the choice.
- **A guest session token.** Would let a guest reopen without a code, but means a second kind of account to secure and expire. A new code is cheap, and the friction is the nudge toward an account.
- **A checkbox for the Terms.** The agreement sits directly under the only button that makes the account, so the click is the assent (clickwrap); a checkbox adds a step to the one-click ask without adding consent we don't already record.

## Consequences

- Waitlist mode has a second way in: an owner on a paid plan sharing a file with someone. That is a deliberate invite, rate-limited, and only for the addresses on a share.
- The share page can create a Supabase user for any address typed into it; the ones that are not invited are deleted right away, the ones that never enter the code are left unconfirmed in Supabase.
