---
status: accepted
date: 2026-12-07
---

# 0150. Closing an account has a 14-day grace period and invoices survive

## Context

Decision 0043 introduced hard deletion via `DELETE /v1/account`: one route,
no warning, no undo. That was fine for a free beta. Nekko Cloud now has paying
subscribers, so two things changed:

1. A person who wants to leave expects to cancel their subscription first and
   should have time to change their mind before all their data is gone.
2. Tax law (GDPR Art. 17(3)(b), and equivalent national rules) requires
   invoices to be kept even after the account is deleted.

This decision covers what "close an account" means now that billing is live.
Spec: [Nekko Cloud data rights](../../spec/platform/nekko-cloud-data-rights.md).

## Options considered

### Option 1: Immediate delete, no grace period

Same as before. The request deletes everything at once after cancelling the
subscription and destroying machines. Simple. But a customer who fat-fingers
it, or who closes and immediately regrets it, loses everything.

### Option 2: Soft-delete with a flag

Mark the row `closed = true`. Gate every query on the flag. Run a cleanup job
later. The main drawback is that "close" and "delete" become two separate
concepts that every route and every test must distinguish; experience says
that surface area quietly grows and breaks.

### Option 3: Scheduled hard delete after a grace period (chosen)

`POST /v1/account/closure` starts the process: cancel billing, revoke all
tokens, set `delete_at = now() + 14 days`, fire the `account_closing` event.
The row is otherwise unchanged. An hourly job (`sweepClosedAccounts`) hard-
deletes any user whose `delete_at <= now()`, using the same logic as
`DELETE /v1/account` (destroy machines, cascade-delete the user row, suppress
the email, retry Supabase auth). `POST /v1/account/closure/cancel` clears
`delete_at` and issues a new token so the person can keep using their account.

The grace period lives entirely in one column (`delete_at timestamptz`) and
one job. No new flag, no gated queries, no second concept.

## Decision

Option 3. `POST /v1/account/closure` starts a 14-day countdown. The original
`DELETE /v1/account` route is unchanged and still works (immediate delete, used
in tests and admin tooling).

**Invoice retention.** Invoices belong to tax records, not to the user's
personal data, and may need to be kept for seven years depending on
jurisdiction (GDPR Art. 17(3)(b)). Migration 0025 (task A of the Nekko Cloud
launch) defines invoices with `user_id uuid references users ON DELETE SET NULL`.
When the user row is deleted, `user_id` becomes NULL; the invoice row stays.
Any table that must survive deletion uses `ON DELETE SET NULL`; every other
reference to `users` cascades.

## Consequences

- The UI for closing an account (tasks F, G, H) must call
  `POST /v1/account/closure` and show a countdown, not `DELETE /v1/account`.
- The app must offer to reopen on the next sign-in if `closing.deleteAt` is
  present in `/v1/auth/me`.
- The hourly sweep adds a small amount of work per tick, bounded by the number
  of accounts in grace; it is cheap when that set is small.
- Invoice queries that join on `user_id` must handle NULL (LEFT JOIN or a
  display like "deleted account"). This is the only query-level consequence.
- `DELETE /v1/account` is kept for immediate deletes (tests, admin use).
  The two routes coexist permanently.
