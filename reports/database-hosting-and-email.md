# How Nekko Cloud's database, hosting and email fit together

Written 2026-12-15 from `main` at `c56f4ded0` plus the email fixes in this change. Nobody opened the Fly, Neon or Resend dashboards for it, so what is set there is marked "check".

## The short version

One Node program, `apps/nekko-agent-api`, runs on one Fly.io machine. It keeps everything in one Postgres database on Neon and sends mail through Resend. Fly and Neon have no special link: the program opens a connection to the address in `DATABASE_URL`.

```mermaid
flowchart LR
  site[nekkoagent.com form] -->|POST /v1/signups| api
  apps[Desktop, phones, web] -->|https| api
  subgraph Fly.io, iad
    api[nekko-agent-api<br/>one 512 MB machine]
  end
  secrets[(Fly secrets)] -.environment variables at start.-> api
  api -->|DATABASE_URL, TLS, pooled| neon[(Neon Postgres<br/>us-east-1)]
  api -->|RESEND_API_KEY| resend[Resend] --> inbox[Inbox]
  inbox -->|confirm / unsubscribe links| api
  api -->|who is signing in| supabase[Supabase Auth]
```

Supabase only proves who someone is. Accounts, plans and consent live in Neon. The relay (`apps/relay-server`, Fly app `nekko-agent-relay`) is a separate program with no database.

## Neon

- **Connection:** `src/index.ts` reads `DATABASE_URL` and exits without it. Use Neon's **pooled** string (its host contains `-pooler`) with `sslmode=require`. `src/db.ts` keeps at most 5 connections.
- **No ORM.** Queries are plain SQL through the `pg` package.
- **Migrations:** `migrations/NNNN_name.sql`, 0001 to 0038. Every start runs the ones not yet listed in `schema_migrations`, in order, in one transaction under a lock (`src/migrate.ts`). To change the schema, add the next numbered file and deploy. Never edit one that has shipped. If a migration fails, nothing is applied and the new version does not start.
- **Tests and local runs** use PGlite, Postgres inside the Node process, so neither needs Neon.

### Tables for people and email

| Table | Holds |
| --- | --- |
| `signups` | One row per address per list (`beta`, `app`, `cloud`). Status `pending`, `confirmed`, `invited`, `joined`. `marketing_opt_in` is the separate marketing tick box |
| `users` | Accounts, made at first sign-in. `marketing_consent` is the same choice for an account |
| `consent_history` | When an account changed its choices |
| `email_suppressions` | Hashes of addresses that asked never to be emailed |
| `lifecycle_email_log` | Which transactional emails went out, so none goes twice |
| `newsletter_sends`, `newsletter_send_items` | Each newsletter and each recipient's result |
| `newsletter_unsubscribe_tokens` | Newsletter unsubscribe links |
| `staff_members` | Who may use the team dashboard |

## Fly.io

- `apps/nekko-agent-api/fly.toml` holds the public settings. Private ones are Fly secrets, which Fly hands to the program as environment variables. `fly secrets set` restarts the machine.
- The machine is always on, because hourly retries, newsletters and clean-up run on timers inside the program.
- **Deploy:** from `apps/nekko-agent-api`, `fly deploy --ha=false`; or Actions > Deploy cloud > `api`. Merging does not deploy. The last two runs of that action (2026-11-25 and 2026-12-04) failed.

## Email: what was there and what changed

Confirmation emails, account and billing emails, and a newsletter sender already existed. This change fixes them and adds a general helper. No new table was needed, so there is no new migration.

| Problem on `main` | Now |
| --- | --- |
| Unsubscribing from a newsletter left beta signups opted in, so they would be mailed again | Both the signup and the account are opted out; the beta place is kept |
| Turning marketing off in the account left the same address's signup opted in | Opted out in both |
| Scheduled newsletters never started | They start when due |
| A batch slower than 15 seconds could mail people twice | One batch at a time, and Resend gets the idempotency key as the request header it reads |
| A rate limit or outage marked recipients failed for good | They stay pending and go out later |
| Opting out after a send was prepared had no effect | Checked again at each email |
| One address with a backslash broke the whole send | Handled |
| A newsletter with no recipients stayed "sending" and blocked the next | Finishes |
| Test send said "sent" when it wasn't | Answers with an error |
| A failed account email could never be sent again | Can be retried when the event is raised again |
| Mail was sent from `mail.nekkoagent.com`, which has no Resend DKIM key | Sent from `nekkoagent.com` |
| The Cloud waitlist confirmation talked about the beta | Has its own wording |

For a new one-off email call `sendTransactional` (`src/emails/index.ts`; example in the API README).

## Secrets and settings

| Name | Needed for | Where the value comes from |
| --- | --- | --- |
| `DATABASE_URL` | Everything | Neon, pooled string. Already set: the live service is running |
| `RESEND_API_KEY` | Any email | Resend > API Keys, sending access for `nekkoagent.com`. **Check** |
| `NEKKO_POSTAL_ADDRESS` | Newsletter and account email footers; US law requires one on marketing mail | Your business address. **Check**; unset, account emails say "[ADDRESS PENDING]" |
| `ALERT_EMAIL` | Being told when sending breaks | Your address |
| `NEKKO_ADMIN_EMAILS` | Optional: treats listed staff as admins | Comma-separated. They still need a `staff_members` row |
| `PUBLIC_URL` | Links in emails | Already in `fly.toml` |

From `apps/nekko-agent-api`, see which names are set (values are never shown):

```bash
fly secrets list
```

Set the missing ones:

```bash
fly secrets set RESEND_API_KEY='...' NEKKO_POSTAL_ADDRESS='...' ALERT_EMAIL='...'
```

## Before the first real send

1. **Resend > Domains:** `nekkoagent.com` must say Verified. Its DKIM key is in public DNS at `resend._domainkey.nekkoagent.com`; `mail.nekkoagent.com` has none. The code used to send from `hello@mail.nekkoagent.com`, which Resend refuses unless that subdomain is verified separately, so it now sends from `hello@nekkoagent.com`.
2. **First newsletter admin:** sign in to Nekko Cloud once, then run in Neon's SQL editor:
   `insert into staff_members (user_id, role) select id, 'admin' from users where lower(email) = lower('you@…') and email_verified;`
3. **Plan limit:** Resend's free plan sends 100 emails a day and 3,000 a month. A bigger newsletter pauses and continues the next day.
4. Deploy, then sign up with your own address and send yourself a test newsletter.

## Try it locally

```bash
cd apps/nekko-agent-api && npm ci && NEKKO_ADMIN_EMAILS=you@example.com npm run dev:local
```

Emails are printed in the terminal. In a second terminal:

```bash
curl -X POST http://127.0.0.1:4330/v1/signups -H 'content-type: application/json' -d '{"email":"delivered@resend.dev","marketing":true}'
```

With `RESEND_API_KEY` set in the first terminal, the same request sends through Resend; `delivered@resend.dev` is its test inbox.

## Tested

- The API's whole test suite, including new tests that failed on the old code for each newsletter problem above.
- Signup, confirm, welcome email, newsletter, one-click unsubscribe, and a second newsletter that correctly reached nobody, over HTTP against the local server.
- **Not tested:** a real send through Resend (no key was used), and anything in production.

## Still open

- Sign-in code emails (`scripts/supabase-auth-config.mjs` and `docs/runbooks/cloud-sign-in-providers.md`) still use `no-reply@mail.nekkoagent.com` and need the same change.
- Replies to feedback are recorded as sent even when the email fails.
- The welcome email is raised once, so nothing retries it by itself after a failure.
- `docs/runbooks/email-and-lifecycle-review.md` gives port 3000 and a migration script that don't exist; `npm run dev:local` on port 4330 is the working way.

Sources: the files named above; Resend's docs on [idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys), [limits](https://resend.com/docs/knowledge-base/account-quotas-and-limits) and [test addresses](https://resend.com/docs/dashboard/emails/send-test-emails).
