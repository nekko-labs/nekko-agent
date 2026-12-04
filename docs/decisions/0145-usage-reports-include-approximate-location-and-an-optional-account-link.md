# 0145: Usage reports include approximate location, and can be linked to an account

Date: 2026-12-04. Status: accepted.

## Context

[Decision 0021](0021-opt-in-reports-sent-by-the-engine.md) made usage and crash reports anonymous: a random id, no location lookup, no account. That made it impossible to help a person who hits an error, and to see where and when the app is used. Philip asked for the city and country behind each install, when people use the app, and, for people who agree, who they are, while keeping the line the product is built on: we never see what people do in the app (chats, prompts, files, replies).

## Decision

- **The line moves from "anonymous" to "never your content".** The promise no longer says reports are anonymous. It says what they include and that they never include chats, prompts, files, folder names or model replies.
- **Approximate location and time zone, under new terms.** Reports accepted under terms version 2 (`TELEMETRY_TERMS`, `settings.telemetry.terms`) let PostHog's GeoIP look up the city and country (the engine stops sending `$geoip_disable`), and carry the system time zone (`timezone`). The PostHog project keeps **Discard client IP data** on, so the IP is used for the lookup and never stored. Person profiles stay off.
- **People who agreed to the first terms are asked again, not switched over.** Reports turned on before version 2 keep sending what version 1 allowed (no location, no time zone) until the person accepts the updated reports in Settings, where the card says what changed. Turning reports on accepts the current terms.
- **A readable id, and an account only by choice.** `distinct_id` stays the random install id (PostHog requires the field name). Every event also carries it as `anonymous_id` in a readable form, shown in Settings as the support code and included with Send feedback's app info. A second switch, off by default, links reports to the signed-in Nekko Cloud account: events then carry `account_id`. The account's name and email stay in Nekko Cloud, where the person gave them; the team looks them up by `account_id` and does not copy them into PostHog.
- **The privacy policy covers the app's reports** (it covered only the website's analytics before), from version 2026-12-04.

## Alternatives considered

- **Keep reports anonymous, add only an opt-in support code.** Rejected: no location or usage-time picture, which Philip wanted for deciding what to build.
- **Apply the new terms to everyone already opted in.** Rejected: those people agreed to "no IP location". Changing what an existing yes covers needs a new yes.
- **A hardware or OS machine id.** Rejected: it survives reinstalls, other apps can read it, and the person cannot reset it. The random install id already identifies an install.
- **Send the email to PostHog when linked (`identify`).** Rejected: it copies personal data to another processor for no gain; the account id finds the same person.
- **Country only, from the OS region setting.** Rejected for now: Philip wants the city; GeoIP with the IP discarded gives it without keeping the IP.

## Consequences

PostHog's GeoIP may add more than the city and country (coordinates, postal code). If those should not be kept, a custom transformation in the PostHog project has to drop them; the promise says "approximate location (city and country)". A future change to what reports include bumps `TELEMETRY_TERMS` and asks again.
