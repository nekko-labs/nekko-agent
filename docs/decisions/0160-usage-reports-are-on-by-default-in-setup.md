---
status: accepted
date: 2026-12-07
---

# 0160. Usage and crash reports are on by default in setup

Supersedes the "off by default" part of [0021](0021-opt-in-reports-sent-by-the-engine.md) and its rejected alternative "on by default with an opt-out". Everything else in 0021 (the engine sends, the allow-list, scrubbing, no SDK) stands, as do [0145](0145-usage-reports-include-approximate-location-and-an-optional-account-link.md)'s limits on what a report holds.

## Context

Onboarding v8 ends on a quiet "Make it yours" page with two switches. Philip decided on 2026-12-07 that **Help out the Nekko team** (usage and crash reports) is on there by default: too few people turned the old opt-in step on for the reports to show what breaks or what to build. 0021, the spec and nekkoagent.com/privacy all promised "off unless you turn it on".

## Decision

- In setup, reports are on unless the person switches them off on the last page; the choice is written with `telemetryChoice` (current terms version, fresh install id), so it is recorded like any other choice. Someone who already chose off keeps off on a replayed setup.
- Nothing about what is sent changes: never chats, prompts, files, folder names or replies, scrubbed errors, no tie to a name or email unless the account link is switched on. One switch in Settings turns it off at any time.
- Installs that never went through this setup keep what they chose (off).
- The words change everywhere they are shown: `TELEMETRY_PROMISES` ("On by default in setup. One switch turns it off, any time, in Settings."), the spec, `docs/usage-reports.md` and the privacy policy ("on by default in setup; one switch turns it off; never chats or files").

## Consequences

- **Needs lawyer review** (Floop #4595). GDPR and UK GDPR, with the ePrivacy rules, may require opt-in consent for people in the EU and UK, and a pre-ticked or default-on switch may not count as consent. Floop #4754 tracks the likely fix (opt-in, or off by default, for those regions). Until it is settled the privacy policy no longer calls reports consent-based for new setups.
- A switch that is on by default is not an informed choice for people who click through; the last page says what it is in one line, and the policy says it plainly.
