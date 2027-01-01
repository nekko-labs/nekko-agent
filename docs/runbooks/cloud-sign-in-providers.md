# Nekko Cloud sign-in: Google, GitHub, Apple and our own sign-in emails

Issue [#3938](https://github.com/nekko-labs/nekko-agent/issues/3938). Do this once, in order. Everything here is done by a person in a browser (you create the apps and keys, and add them to Hypergate yourself); the last step is one script that applies the settings to Supabase.

Why: the apps offer Google, GitHub and Apple, but those providers are off in Supabase, and Supabase's built-in mailer only emails members of the Supabase organization, so outside people may never get their sign-in code. After this, the sign-in screen shows only the providers that are on (the apps read that from Supabase through Nekko Cloud, so nothing in the apps needs changing when you turn one on or off), and the emailed code comes from a nekkoagent.com address through Resend.

## What you need to know first

- **Supabase project ref: `cyuvpvosqksjyyvioupx`** (project URL `https://cyuvpvosqksjyyvioupx.supabase.co`). It is not written in the repo, which only shows `SUPABASE_URL='https://<project>.supabase.co'` ([apps/nekko-agent-api/README.md](../../apps/nekko-agent-api/README.md), "Sign-in"). It was read on 2026-12-02 from Nekko Cloud's public sign-in config, which any browser can fetch: `https://nekko-agent-api.fly.dev/v1/auth/config` (`PUBLIC_URL` in [apps/nekko-agent-api/fly.toml](../../apps/nekko-agent-api/fly.toml)) answers `supabaseUrl`. Check it against your Supabase dashboard address (`supabase.com/dashboard/project/<ref>`).
- **The callback URL every provider must redirect to:** `https://cyuvpvosqksjyyvioupx.supabase.co/auth/v1/callback`. Supabase receives the provider's answer there, then sends the browser on to the app.
- **How the apps come back from the browser** (the script allows these in Supabase, you do nothing): the phones use `nekko-agent://cloud-callback` (`oauthRedirect` in `apps/ios/Protocol/Sources/NekkoKit/CloudSync.swift`, `OAUTH_REDIRECT` in `apps/android/protocol/.../CloudSync.kt`); the desktop and the Local Web UI engine listens on `http://127.0.0.1:<random port>/callback` (`begin_oauth` in `crates/nekko-cloud/src/lib.rs`).
- **Sending domain:** `mail.nekkoagent.com`. Beta signups already send from `hello@mail.nekkoagent.com` through Resend (`CONFIRM_FROM` in `apps/nekko-agent-api/src/confirmations.ts`), so that domain may already be verified. Step 4 says how to check.
- **Invite-only gate.** `NEKKO_ACCOUNTS_ALLOWED_DOMAINS=nekkolabs.com` ([invite-only spec](../../spec/platform/nekko-cloud-invite-only.md)) still refuses any other address after a successful provider sign-in. To test with an outside address, add it first: `fly secrets set NEKKO_ACCOUNTS_ALLOWED_EMAILS=you@example.com -a nekko-agent-api`.
- A provider the script has no values for is left alone, so you can do the providers one at a time and run the script after each.

## App origin rollout (#5004)

Keep production links on the current domain until the new host actually works. No object copy or key rotation: the same encrypted API objects back both hosts.

1. Attach app.nekkoagent.com to the existing Vercel website. Use the exact project CNAME and verification records in Namecheap. Deploy dual-origin API support first. If ALLOWED_ORIGINS or PASSKEY_ORIGINS is set, add https://app.nekkoagent.com to it without dropping existing entries. Keep PASSKEY_RP_ID=nekkoagent.com. Check /account, /status, /open and /s/<synthetic id> with a test key, including the frame CSP, on both origins.
2. Provision auth.nekkoagent.com as a Supabase custom domain on this project, using its verification TXT and CNAME. Register https://auth.nekkoagent.com/auth/v1/callback with each enabled provider, preserving old callbacks where possible. Keep SUPABASE_URL pointed at this project for signing keys and administrative calls. Run the URL-only dry run below with NEKKO_SITE_URL=https://app.nekkoagent.com/account; review all mobile, loopback and both account redirects before applying. Activate the custom domain and enable NEKKO_BRANDED_AUTH=1 on the API only after certificate and provider checks. Do not change the separate connector redirect URI without updating its provider registration.
3. Verify mail.nekkoagent.com with the existing mail operator first. Never replace an existing return-path MX blindly. Confirm SPF, DKIM and DMARC alignment. Apply the SMTP and templates sections only with the scoped sender credential. Test first and returning sign-in, invitations and passkeys with test users. Verify the From address and delivery headers.
4. Only then switch generated links and temporary root-to-app redirects. Never move the fragment to a query, middleware log or analytics. Check forwarded trial parameters and old links. Roll back by reverting the canonical switch, leaving both domains bound; turn off NEKKO_BRANDED_AUTH and restore provider callbacks together if required.

## 1. Google

1. Open <https://console.cloud.google.com> signed in as the Nekko Labs Google account. Pick the project for Nekko (or **Select a project > New project**, name `Nekko Cloud`, **Create**).
2. Menu **APIs & Services > OAuth consent screen** (newer consoles call it **Google Auth Platform**). Press **Get started** if it asks.
3. **App information**: app name `Nekko Agent`, user support email `hello@nekkoagent.com`. **Audience**: **External**. **Contact information**: `hello@nekkoagent.com`. Agree to the policy, **Create**.
4. **Branding** (or the app information page): app logo optional, **Authorized domains**: add `nekkoagent.com`. Also add `supabase.co` (Google shows the redirect host on the consent page). App home page `https://nekkoagent.com`, privacy policy `https://nekkoagent.com/privacy`. **Save**.
5. **Data Access** (older consoles: **Scopes**) > **Add or remove scopes**: tick exactly `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`, **Update**, **Save**. These are the non-sensitive scopes, so Google does not need to review the app.
6. **Audience > Publish app** (status **In production**). While it says **Testing**, only listed test users can sign in and Google expires their sign-ins after 7 days.
7. **Clients** (older: **Credentials > Create credentials > OAuth client ID**) > **Create client**. Application type **Web application**, name `Nekko Cloud sign-in`.
8. **Authorized redirect URIs > Add URI**: `https://cyuvpvosqksjyyvioupx.supabase.co/auth/v1/callback`. Leave JavaScript origins empty. **Create**.
9. Copy the **Client ID** (ends `.apps.googleusercontent.com`) and the **Client secret**. Keep the window open until they are in Hypergate (step 6).

## 2. GitHub (under nekko-labs)

1. Open <https://github.com/organizations/nekko-labs/settings/applications> (you must be an owner of the org). **OAuth Apps > New OAuth App**. If the org page shows **Register an application** instead, use that.
2. **Application name** `Nekko Agent`. **Homepage URL** `https://nekkoagent.com`. **Application description** `Sign in to Nekko Cloud`. **Authorization callback URL** `https://cyuvpvosqksjyyvioupx.supabase.co/auth/v1/callback`. Leave **Enable Device Flow** off. **Register application**.
3. On the app page: upload the Nekko logo (optional), then **Generate a new client secret**. Copy the **Client ID** and the new **Client secret** (shown once).
4. Make sure the app is owned by the org, not a person: the page header says `nekko-labs`. Outside people can sign in with it without being org members (that is the point); GitHub asks them to approve it once.

## 3. Apple

You need the Apple Developer Program membership ([developer.apple.com/account](https://developer.apple.com/account)). The iPhone and Android apps open Apple's page in a browser sheet, exactly like the desktop (`oauth("apple")` in `apps/ios/App/Views/CloudViews.swift`), so a **Services ID** and a key are enough. Native "Sign in with Apple" (the system sheet, `ASAuthorizationAppleIDProvider`) is not used; if it is built later it needs the iOS app's bundle id `dev.nekkolabs.nekkoagent` in Supabase's client ID list (the script already puts it there) and the Sign in with Apple capability on the app (below).

1. **Team ID**: developer.apple.com/account > **Membership details** > **Team ID** (10 characters). Write it down.
2. **Certificates, Identifiers & Profiles > Identifiers**. Open the App ID `dev.nekkolabs.nekkoagent`, tick **Sign In with Apple**, **Save** (confirm the prompt). If it is missing, **+ > App IDs > App > Continue**, description `Nekko Agent`, bundle ID **Explicit** `dev.nekkolabs.nekkoagent`, tick **Sign In with Apple**, **Continue > Register**.
3. **Identifiers > +** > **Services IDs** > **Continue**. Description `Nekko Agent sign-in`, identifier `dev.nekkolabs.nekkoagent.signin` (this is the value Supabase calls the client ID). **Continue > Register**.
4. Open that Services ID, tick **Sign In with Apple**, press **Configure**. **Primary App ID**: `Nekko Agent` (`dev.nekkolabs.nekkoagent`). **Domains and Subdomains**: `cyuvpvosqksjyyvioupx.supabase.co`. **Return URLs**: `https://cyuvpvosqksjyyvioupx.supabase.co/auth/v1/callback`. **Next > Done > Continue > Save**.
5. **Keys > +**. Key name `Nekko sign in`, tick **Sign in with Apple**, **Configure**, pick the primary App ID `dev.nekkolabs.nekkoagent`, **Save > Continue > Register**. Copy the **Key ID** (10 characters) and **Download** the `AuthKey_<KeyID>.p8` file. Apple lets you download it once. Keep the file out of the repo and out of Downloads folders that sync (put it in Hypergate in step 6, then delete it or store it in your password manager).
6. People who hide their email get an `@privaterelay.appleid.com` address. It is a proven address, but it never matches `nekkolabs.com`, so while Nekko Cloud is invite-only these people see the invite-only message.

The script turns the key into the "client secret" Supabase needs (a token signed with the `.p8`). Apple caps its life at 6 months: **run the script again before 6 months pass** (put it in your calendar for 2027-05-25) or Apple sign-in stops working.

## 4. Resend (sign-in emails)

1. <https://resend.com/domains>. If `mail.nekkoagent.com` is listed as **Verified**, skip to step 6. Otherwise **Add Domain**, name `mail.nekkoagent.com`, region the same one the beta signup mail uses (US East if unsure), **Add**.
2. Resend shows a table of DNS records for the domain. Add every one exactly as shown, in the DNS for `nekkoagent.com` (whoever hosts the zone; Vercel Domains, Cloudflare, Namecheap, etc.). Typically: a **TXT** for DKIM at `resend._domainkey.mail` (long `p=` value), an **MX** at `send.mail` (priority 10, `feedback-smtp.<region>.amazonses.com`) and a **TXT** SPF at `send.mail` (`v=spf1 include:amazonses.com ~all`). Copy the host, type and value from Resend itself; do not retype them. Where your DNS host auto-appends `nekkoagent.com`, enter the host without it.
3. Optional but recommended: a **TXT** at `_dmarc.mail` with `v=DMARC1; p=none; rua=mailto:hello@nekkoagent.com`.
4. Back in Resend press **Verify DNS Records**. It can take a few minutes up to a day. Wait for **Verified**.
5. Leave **Click tracking** and **Open tracking** off for this domain (sign-in codes must stay plain).
6. **API Keys > Create API Key**. Name `supabase-auth-smtp`, permission **Sending access**, domain **mail.nekkoagent.com**, **Add**. Copy the key (starts `re_`, shown once). This key is the SMTP password. Do not reuse the full-access key the beta signup service uses.

The sender the script sets is `Nekko Agent <no-reply@mail.nekkoagent.com>`, SMTP `smtp.resend.com`, port `465`, user `resend`.

## 5. Supabase access token

1. <https://supabase.com/dashboard/account/tokens> > **Generate new token**, name `nekko-auth-config`, expiry 30 days, **Generate**. Copy it (shown once; starts `sbp_`). You must be an owner or admin of the Supabase organization that owns the project.
2. Delete the token after the script has run (same page). The script is safe to run again later with a new one.

## 6. Put the values in Hypergate (you add them yourself)

Hypergate asks for each value with hidden input. Nothing is typed on a command line, written to a file or sent to an agent. `hypergate cred set <id> --env <VAR>` makes a custom credential; `hypergate cred programs <id> node` lets `hypergate run` inject it into `node` (a custom credential has no default program). If `hypergate run` is "unknown", your `hypergate` on PATH is old; use `%LOCALAPPDATA%\Programs\Hypergate\hypergate.exe`.

| Credential id | Env var the script reads | Value from | Needed for |
| --- | --- | --- | --- |
| `supabase` (Hypergate's own guide id) | `SUPABASE_ACCESS_TOKEN` | Step 5 | Always |
| `google-oauth-client-id` | `GOOGLE_CLIENT_ID` | Step 1.9 | Google |
| `google-oauth-client-secret` | `GOOGLE_CLIENT_SECRET` | Step 1.9 | Google |
| `github-oauth-client-id` | `GITHUB_OAUTH_CLIENT_ID` | Step 2.3 | GitHub |
| `github-oauth-client-secret` | `GITHUB_OAUTH_CLIENT_SECRET` | Step 2.3 | GitHub |
| `apple-services-id` | `APPLE_SERVICES_ID` | `dev.nekkolabs.nekkoagent.signin` (3.3) | Apple |
| `apple-team-id` | `APPLE_TEAM_ID` | 3.1 | Apple |
| `apple-key-id` | `APPLE_KEY_ID` | 3.5 | Apple |
| `apple-private-key` | `APPLE_PRIVATE_KEY` | The whole `.p8` file, including the BEGIN and END lines (3.5) | Apple |
| `resend-smtp-api-key` | `RESEND_SMTP_API_KEY` | 4.6 | Emails |

Do not use `GH_TOKEN` for the GitHub OAuth values: that is the `gh` login, and the OAuth client id and secret are different things.

```powershell
hypergate cred set supabase
hypergate cred set google-oauth-client-id --env GOOGLE_CLIENT_ID
hypergate cred set google-oauth-client-secret --env GOOGLE_CLIENT_SECRET
hypergate cred set github-oauth-client-id --env GITHUB_OAUTH_CLIENT_ID
hypergate cred set github-oauth-client-secret --env GITHUB_OAUTH_CLIENT_SECRET
hypergate cred set apple-services-id --env APPLE_SERVICES_ID
hypergate cred set apple-team-id --env APPLE_TEAM_ID
hypergate cred set apple-key-id --env APPLE_KEY_ID
Get-Content "$HOME\AuthKey_XXXXXXXXXX.p8" -Raw | hypergate cred set apple-private-key --env APPLE_PRIVATE_KEY
hypergate cred set resend-smtp-api-key --env RESEND_SMTP_API_KEY
# let node receive the custom ones (supabase is bound by its guide; check with `hypergate cred programs supabase`)
foreach ($id in 'google-oauth-client-id','google-oauth-client-secret','github-oauth-client-id','github-oauth-client-secret','apple-services-id','apple-team-id','apple-key-id','apple-private-key','resend-smtp-api-key') { hypergate cred programs $id node }
hypergate cred programs supabase node   # only if it did not already include node
```

## 7. Run the script

`scripts/supabase-auth-config.mjs` reads the project's current auth settings, works out the settings below, and prints the difference. It is a **dry run unless you pass `--apply`**. It never prints a secret (they show as `will be set (value hidden)`), only changes keys that differ, and keeps any redirect URLs the project already allows.

What it sets:

- **Google, GitHub, Apple**: enabled, with the client ids and secrets from Hypergate. A provider with a missing variable is skipped and reported.
- **Custom SMTP**: `smtp.resend.com`, port 465, user `resend`, password the Resend key, sender `Nekko Agent <no-reply@mail.nekkoagent.com>`.
- **Emails**: the branded code emails in [scripts/supabase-auth-templates](../../scripts/supabase-auth-templates): `confirmation.html` (first sign-in, the Confirm signup email) and `magic-link.html` (every later sign-in), both showing the 6-digit code, subject `Your Nekko Agent sign-in code`. They use the night look of our other emails with one 8 KB picture. Code length 6, valid 10 minutes (what the released apps expect: they send the first six digits as soon as they are typed, so a longer code would never work in them). When it changes, set `EMAIL_CODE_LENGTH` in `apps/nekko-agent-api/fly.toml` to the same number, so nekkoagent.com draws that many boxes.
- **URLs**: Site URL `https://nekkoagent.com`; redirect allow list adds `nekko-agent://cloud-callback` and `http://127.0.0.1:*/callback`.

```powershell
# 1. look first (changes nothing)
hypergate run -- node scripts/supabase-auth-config.mjs --project-ref cyuvpvosqksjyyvioupx
# 2. apply
hypergate run -- node scripts/supabase-auth-config.mjs --project-ref cyuvpvosqksjyyvioupx --apply
# one part at a time: --only urls,google,github,apple,smtp,templates
```

`hypergate run` with no `--with` injects every credential the program is allowed to receive; add `--with <id>` for each to pick. The email templates are edited in the repo and applied by running the script again.

Optional in the Supabase dashboard (**Authentication > Rate Limits**): with custom SMTP, Supabase starts at 30 emails an hour for the whole project. Raise **Rate limit for sending emails** if you expect more sign-ins than that.

## 8. Check it

1. `https://cyuvpvosqksjyyvioupx.supabase.co/auth/v1/settings` needs the public key header, so use Nekko Cloud instead: `https://nekko-agent-api.fly.dev/v1/auth/config` lists `providers` once this change is deployed and Supabase has the providers on (it caches for 5 minutes). Today (2026-12-02) Supabase reports only `email`.
2. Open the desktop app or the Local Web UI > Nekko Cloud > Sign in. Only the buttons for the providers you turned on show; with none on, only the email box.
3. Add your outside test address to `NEKKO_ACCOUNTS_ALLOWED_EMAILS` (see the top), then sign in with it by email code (check the email arrives from `no-reply@mail.nekkoagent.com`, not `supabase.io`), and with each provider, on desktop, the Local Web UI, iPhone and Android.
4. The iPhone and Android apps show all three buttons until [#3951](https://github.com/nekko-labs/nekko-agent/issues/3951) and [#3952](https://github.com/nekko-labs/nekko-agent/issues/3952) land; a provider that is off still fails there.

## Turning a provider off, or rotating a secret

Rotate in the provider, `hypergate cred update <id>`, and run the script again with `--apply`. To turn a provider off, switch it off under **Authentication > Sign In / Providers** in Supabase; the apps stop showing it within about 5 minutes. Apple's secret needs the script run again every 6 months.
