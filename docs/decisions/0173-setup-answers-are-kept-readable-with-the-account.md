---
status: accepted
date: 2026-12-10
---

# 0173. Setup answers are kept readable with the account

## Context

Signing in during setup should bring back the answers someone gave on another computer and skip the questions (onboarding v8, #4621). Encrypted sync already carries a person's look ([prefs](../SYNC-ENCRYPTION.md)), but it needs a Pro plan, and a new computer can read nothing until it is approved or given the recovery key. Setup asks its questions seconds after sign-in, on any plan.

## Decision

- The answers are one field, `setup`, of the account profile (`GET`/`PUT /v1/account/profile`, `users.setup_answers`): name, uses, what you mostly do, first time using AI, theme, and the internet and usage-report switches. The API stores only those fields, each checked. Never the email for updates, the About you note, models, keys, paths or anything about the computer.
- They are readable by Nekko Cloud, like the account's email and display name. The privacy policy says so, the export includes them, and deleting the account deletes them.
- A save merges: an answer left blank on one computer keeps what another gave; null forgets one.
- **A restore never turns usage and crash reports on.** [0160](0160-usage-reports-are-on-by-default-in-setup.md) has them on by default because the switch is on the page in front of the person; a restore skips that page. A stored off is applied; a stored on leaves the computer without reports until they are turned on in Settings.

## Rejected

- **Encrypted `prefs` sync.** More private, but the answers would arrive after the questions, and only for Pro.
- **Turning reports on when the account says on.** The choice was made for another computer, and the policy promises a visible switch.

## Consequences

Fewer restored computers send reports than computers set up by hand. Showing the switch on Welcome back would change that; it needs a decision.
