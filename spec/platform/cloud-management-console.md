---
title: Nekko Cloud management console
area: platform
status: active
---

# Nekko Cloud management console

Tracking: [#3222](https://github.com/nekko-labs/nekko-agent/issues/3222). [Screen designs](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/cloud-console-design.html).

The hosted browser console has three scopes. A signed-in person sees their account, Stripe-hosted billing when enabled, and their own privacy cases. They select an organization before seeing its roster or changing its name, invites or membership. Only an owner can delete it, after confirming its name. A separate staff queue requires explicit compliance authorization; neither an org role nor ordinary team membership grants it.

Export and erasure are separate requests. Submitting either starts review, not fulfillment. The request history shows when the case changed. Staff verify identity and scope and fulfill outside this console; a status change never delivers an export or destroys data. Do not collect attachments or identity documents here.

The browser is not an unlocked Nekko device. Fleet descriptors, pairing secrets, CI logs and automation content stay on trusted hosts. Operations views must distinguish missing telemetry from an empty or healthy fleet. Planned: consented org-level operational summaries, audited pairing changes on a trusted device, broader org audit review, and approved delivery or erasure receipts. No platform-wide customer directory or cross-org impersonation. (Note: decision [0153](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0153-an-internal-team-dashboard-with-a-staff-only-user-directory.md) supersedes the customer-directory restriction for the staff-only internal dashboard at `/admin`; see [team-dashboard.md](team-dashboard.md).)

Navigation wraps on narrow and folded screens, with the same scope and destructive confirmations. Pilot verification uses synthetic accounts; production Supabase, Stripe and legal fulfillment require separate operational verification.

Hypergate has a separate [employee setup preview](hypergate-cloud-setup.md) within the console.

## Web account pages (nekkoagent.com/account)

The full account experience moved to `/account` as part of the Nekko Cloud launch. The old `/console` path redirects there. Tracking: Floop #4589 (private tracker). Design: [web-account-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/web-account-design.html).

The `/account` page is noindex and not in the sitemap; it is an app page, not a marketing page.

**Sections:**
- Overview: plan status block, quick actions, signed-in devices list.
- Plan and billing: all subscription states (free, trial with/without card, active monthly/yearly, cancels at period end, past due, resume); trial start with legal disclosure; test payment method picker in simulated mode (no real card fields); plan change with proration preview; cancel in two steps with one optional reason.
- Invoices: list with number, date, amount and status; signed view link; PDF download.
- Billing details: invoice name, email, company name, tax ID, billing address.
- Data and consent: account data export (self-serve JSON download), email preference toggles, signed-in devices with per-device sign-out.
- Close account: 14-day grace period close or immediate delete; reopen banner while in grace period.

**Legal UX:** Trial start and plan upgrades show the renewal price and interval from the API, the trial end date, a required age-confirmation checkbox, an un-ticked withdrawal waiver checkbox for EU/EEA/GB consumers (sent as `withdrawalWaiver: true`), and links to /terms, /subscription-terms and /privacy. Cancel is two steps with no retention maze.

**Mobile:** 390px-wide layout tested; sidebar nav collapses to horizontal scrollable tabs. Phone users land here for billing management from the in-app Manage billing link (`?from=app` shows a brief header).

**Play Store data safety:** Account deletion is reachable at `nekkoagent.com/account/delete` (redirects to `/account?to=close`, which navigates directly to the Close account section after sign-in).
