---
status: accepted
date: 2026-12-07
---

# 0153. An internal team dashboard with a staff-only user directory

## Context

The Nekko Agent cloud spec ([cloud-management-console.md](../../spec/platform/cloud-management-console.md))
includes the line "No platform-wide customer directory or cross-org impersonation."
That constraint is correct for the product's customer-facing console. This decision
concerns a separate, staff-only administrative section.

The team needs to:
- Track and invite beta waitlist signups.
- View minimal user account data to handle support and privacy requests.
- Manage the feedback inbox (triage, reply, close).
- Track outreach contacts (press, creators, partners).
- Send email newsletters to opted-in users.
- Receive push notifications on phone and desktop when new events arrive.

No third-party CRM or admin tool was used previously. The team is small (four people at
launch: philip, davide, travis, matt); a focused internal tool is more practical than
integrating and paying for an external service.

## Options considered

### Option 1: Use a third-party admin tool (Retool, Metabase, Forest Admin)

Pros: fast to wire up, no code. Cons: another vendor with access to production data;
per-seat pricing; can't add push notifications; limited CSP control; a third party sees
EU personal data without an EU adequacy decision (some are US-only).

### Option 2: A minimal staff section in the existing cloud console

Add staff-only routes to the API (`/v1/staff/...`) and a matching section of the website
(`nekkoagent.com/admin`). Same auth pattern as the account console (bearer token, Supabase
OTP, `isStaff()` check). No new vendor. Push notifications via the standard Web Push API.

### Option 3: A separate internal tool on a different domain

Separate deploy, separate auth, fully isolated. Pros: blast radius is contained. Cons:
second set of infrastructure to maintain; login friction for the same people who already
use the cloud console.

## Decision

Option 2. A staff-only section at `nekkoagent.com/admin`.

The "no platform-wide customer directory" line in cloud-management-console.md remains
correct for the customer-facing console. This decision supersedes it for the
staff-only admin section only, with the following privacy boundaries:

1. The user directory shows only: email, plan, created, last seen, devices count, country
   if known. No chat transcripts, synced content, Library files, machine content, private
   keys or support codes are ever accessible via any staff route.
2. No impersonation. Staff may not sign in as another account.
3. Every view of a person's record is audit-logged and kept 1 year.
4. Staff in Japan accessing EU personal data: Japan holds an EU adequacy decision
   (European Commission decision of 23 January 2019, re-assessed 2024). The transfer
   is lawful without additional safeguards under GDPR Art. 45. The privacy policy
   should name this.
5. No analytics or tracking on `/admin`. Strict CSP (no external script sources).

Roles: `staff` (all verified team accounts) and `admin` (a subset allowed to send
newsletters and change global notification defaults). Philip's account is seeded as admin.

Spec: [spec/platform/team-dashboard.md](../../spec/platform/team-dashboard.md).
API contract: [spec/platform/team-dashboard-api.md](../../spec/platform/team-dashboard-api.md).

## Consequences

- The API grows a set of `/v1/staff/...` routes that answer 404 to non-staff.
- Migration 0030 adds the new tables: `staff_members`, `invite_allow_list`,
  `staff_push_subscriptions`, `staff_notification_prefs`, `outreach_contacts`,
  `newsletter_sends`, `newsletter_send_items`, `newsletter_unsubscribe_tokens`,
  `feedback_triage`, `feedback_replies`, `staff_audit_log`, plus columns on `users`.
- The `/admin` section of the website is `noindex` and carries a strict CSP.
- Philip must set `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` before
  push notifications work in production.
- The privacy policy needs an update to name: (a) the EU-Japan adequacy decision covering
  staff access, (b) the staff-only user directory and what it holds, (c) newsletter
  consent and unsubscribe.
