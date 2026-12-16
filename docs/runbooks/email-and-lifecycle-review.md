# Email and lifecycle review

QA guide for Travis (and anyone reviewing the email and UX flows). How to render every email, run the full sign-up and billing flow locally, and what to check on each email and each screen. Floop: #4627.

Related: [spec/product/user-lifecycle.md](../../spec/product/user-lifecycle.md) (the lifecycle map), [spec/platform/nekko-cloud-emails.md](../../spec/platform/nekko-cloud-emails.md) (email system detail).

## 1. Render all lifecycle emails locally

The preview script renders every template to HTML and text files in a temp folder. Run from the repo root (the worktree or the main checkout).

**Step 1: build the API**

```bash
cd apps/nekko-agent-api
npm run build
cd ../..
```

**Step 2: run the preview script**

```bash
node apps/nekko-agent-api/scripts/email-preview.mjs
```

Output: `Rendered 15 templates to C:\Users\<you>\AppData\Local\Temp\nekko-email-preview-<timestamp>` (or `/tmp/...` on Mac/Linux).

To choose the output folder:

```bash
node apps/nekko-agent-api/scripts/email-preview.mjs --out C:\nekko-email-preview
```

**Step 3: open the files**

Each template produces `<kind>.html` and `<kind>.txt`. Open the HTML files in a browser to see the email as it will render. The subject line is at the top of the `.txt` file.

Templates rendered:
- `account_created.html` (welcome letter)
- `trial_started.html`
- `trial_ending.html` (sample data: `hasPaymentMethod: false`, shows the no-card variant)
- `trial_converted.html`
- `trial_expired.html`
- `payment_method_added.html`
- `invoice_paid.html`
- `payment_failed.html`
- `plan_changed.html`
- `subscription_canceled.html`
- `subscription_resumed.html`
- `renewal_reminder.html`
- `account_closing.html`
- `account_reopened.html`
- `account_deleted.html`

**To preview the with-card variant of `trial_ending`:** edit `sampleData.hasPaymentMethod` to `true` in `apps/nekko-agent-api/scripts/email-preview.mjs` temporarily, re-run, and check that the charge date and amount appear.

**Waitlist confirmation email:** the template lives in `apps/nekko-agent-api/src/confirmations.ts` (the `confirmationBody` function). The preview script above renders it as `confirm-beta.html` and `confirm-app.html`. Its design is in [customer email design](../../spec/platform/customer-email-design.md). To try the whole flow, POST to your local API's `/v1/signups` with a test address:

```bash
curl -X POST http://localhost:3000/v1/signups \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","list":"beta","marketing":false,"policyVersion":"1"}'
```

If `RESEND_API_KEY` is not set, the row is saved and the email is skipped (check the API log for "confirmation email skipped").

---

## 2. Run the full flow in simulated billing mode (Local Web UI)

This runs the Local Web UI against a local API in simulated billing mode so you can walk every screen without a real Stripe account or Resend key.

### Prerequisites

- Node.js 18+.
- The repo checked out (a worktree is fine).
- Postgres running locally (or Docker): `DATABASE_URL` must point to it.
- Run migrations once: `node apps/nekko-agent-api/scripts/migrate.mjs`.

### Start the API in simulated billing mode

```bash
NEKKO_BILLING_PROVIDER=simulated \
NODE_ENV=development \
DATABASE_URL=postgresql://localhost/nekko_agent_dev \
node apps/nekko-agent-api/dist/index.js
```

Or if you want to skip the build step and use ts-node:

```bash
NEKKO_BILLING_PROVIDER=simulated \
NODE_ENV=development \
DATABASE_URL=postgresql://localhost/nekko_agent_dev \
npx tsx apps/nekko-agent-api/src/index.ts
```

The API listens on port 3000 by default. You should see "Nekko Cloud API listening on 0.0.0.0:3000".

A "Test mode" banner appears on all billing-related screens while in simulated mode.

**Billing feature switch:** billing screens are hidden until a staff account turns the billing switch on. Sign in with a team email (philip/davide/travis/matt @nekkolabs.com or any address in `NEKKO_STAFF_EMAILS`), then:

```bash
curl -X PUT http://localhost:3000/v1/staff/features/billing \
  -H "Authorization: Bearer <staff-token>" \
  -H "Content-Type: application/json" \
  -d '{"state":"on"}'
```

**`NEKKO_BILLING_SIM_CATALOG`:** optional. Without it, placeholder amounts are shown (no price is committed to source). Set it to a private catalog JSON file to see real amounts.

### Start the Local Web UI

In a second terminal:

```bash
npm run dev:local-web-ui
```

The Local Web UI opens at `http://localhost:4200` (or the port shown).

### Sign-in walkthrough

1. Open the Local Web UI in a browser.
2. Go to Settings > Nekko Cloud > Sign in to Nekko Cloud.
3. The animated walkthrough opens.
4. At step 2 (Account), enter an email. With no RESEND_API_KEY, the OTP code is printed to the API console instead of emailed. Copy it from the console and enter it.
5. If NEKKO_ACCOUNTS_ALLOWED_DOMAINS or NEKKO_ACCOUNTS_ALLOWED_EMAILS is set to your email domain, sign-in proceeds. If the invite gate is active and your email is not on the list, you see the "invite-only" message.
6. At step 4 (Choose a plan), the test checkout runs: a Stripe test card animation plays, nothing is charged.
7. All set screen shows the account and plan.

**Note on email OTP:** To receive the sign-in code by email, Supabase custom SMTP must be configured (see `docs/runbooks/cloud-sign-in-providers.md`). Until then, copy the code from the API console log.

### Walk the billing screens (simulated)

After signing in, go to Settings > Account > Billing. With `NEKKO_BILLING_PROVIDER=simulated`:

**Start a trial:**

```bash
curl -X POST http://localhost:3000/v1/billing/trial \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -d '{"interval":"month","ageConfirmed":true}'
```

(`ageConfirmed: true` is required; the endpoint returns 400 without it.)

(Get your token from the sign-in flow by checking `localStorage.nekko.cloud.token` in the browser dev tools, or by watching the API log.)

**Add a test payment method:**

```bash
curl -X POST http://localhost:3000/v1/billing/payment-method \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -d '{"testMethodId":"test_visa"}'
```

Available test methods: `test_visa`, `test_mastercard`, `test_amex`, `test_declined`.

**Cancel:**

```bash
curl -X POST http://localhost:3000/v1/billing/cancel \
  -H "Authorization: Bearer <your-token>"
```

**Close account:**

```bash
curl -X POST http://localhost:3000/v1/account/closure \
  -H "Authorization: Bearer <your-token>"
```

**Reopen (cancel closure):**

```bash
curl -X POST http://localhost:3000/v1/account/closure/cancel \
  -H "Authorization: Bearer <your-token>"
```

**Export data:**

```bash
curl http://localhost:3000/v1/account/export \
  -H "Authorization: Bearer <your-token>"
```

### Account used for billing screens

To see the billing section of Settings, the account must have the billing switch set to `team` or `on`. Use a team account (email ending in @nekkolabs.com or in `NEKKO_STAFF_EMAILS`) for the full billing view. With `NEKKO_BILLING_PROVIDER=simulated` and no staff emails set, all accounts see the billing section (the simulated provider does not enforce the team-only gate).

---

## 3. Run the desktop app against the local API

For desktop evidence (screenshots and recordings as defined in `docs/runbooks/visual-evidence.md`):

```bash
# In a hidden window, isolated profile, non-focusable:
# See docs/runbooks/visual-evidence.md for the cloud-welcome-evidence.cjs approach.
node apps/desktop/scripts/cloud-welcome-evidence.cjs
```

This runs every walkthrough step (Welcome, Account, Plan, Sync, All set) in both Light and Dusk themes, in a hidden Chromium window. The screenshots land in `apps/desktop/evidence/`.

---

## 4. Email checklist

For each email in the preview output, check the following. Mark each item before signing off.

### Every email

- [ ] **Subject line** is specific: says what happened, not generic. No em dash character. No all-caps.
- [ ] **Preview text** (the first line of the email body, shown in inbox lists): clear, no "Hi," orphan line showing.
- [ ] **Greeting** is "Hi," (no name, as designed; avoids injecting user-submitted names into emails from our domain).
- [ ] **Body copy** says: what happened, what it means for the user, the one action to take.
- [ ] **CTA button** is present where an action is needed. Button text matches the action (not "Click here").
- [ ] **Links work** (manual check with preview URLs; real URLs follow `baseUrl` from `DEFAULT_EMAIL_SETTINGS`).
- [ ] **No em dash** character anywhere.
- [ ] **No hard-coded prices or offer codes** in the template (they come from event data, not the template).
- [ ] **Sign-off** matches the table in the [customer email design](../../spec/platform/customer-email-design.md); emails in the older look end "Philip, Founder, Nekko Labs".
- [ ] **Postal address placeholder** in footer: check that it shows the address in `COMPANY_ADDRESS` (`emails/layout.ts`), or `NEKKO_POSTAL_ADDRESS` when that is set.
- [ ] **No tracking pixels or external stylesheets.** Emails in the night design carry one picture from nekkoagent.com; the rest carry none. (All colors are hard-coded hex values.)
- [ ] **Plain text version** present and readable; no HTML tags bleeding through.
- [ ] **Renders in dark mode** (email clients that support `prefers-color-scheme`; check in a dark-mode email client or by setting `prefers-color-scheme: dark` in browser dev tools).

### Transactional emails that must have an unsubscribe option

Lifecycle emails (`account_created` through `account_deleted`) are transactional and can't be turned off. `account_created`, `payment_failed` and `account_closing` carry "Unsubscribe from updates", which stops newsletters only. Signup confirmations, the beta welcome and newsletters include the RFC 8058 `List-Unsubscribe` header.

If any lifecycle email template were to be turned into a marketing send, it would need a one-click unsubscribe header and a postal address.

### Specific per-email checks

| Email | Additional checks |
|---|---|
| account_created | Philip's personal wording is in place (not the agent-written draft). Opening line is warm, in first person. Three things to try are concrete and accurate. |
| trial_started | Trial end date appears. Features listed match what Pro actually includes. |
| trial_ending (no card) | Early-card bonus line appears only when `bonusDays > 0` in event data. |
| trial_ending (with card) | Charge date, charge amount, and cancel URL all appear. This is required by California ARL. |
| invoice_paid | Invoice number and total appear. Download link goes to `/account/invoices/<id>`. |
| payment_failed | Next retry date appears if `nextRetryAt` is in event data. Update-card link is correct. |
| renewal_reminder | Renewal date and amount both appear. Cancel URL is present. Legal footnote appears ("This renewal reminder is sent 30 days before your annual charge, as required by law."). |
| account_closing | Delete date appears. Sign-in link correct. "Delete now" note at bottom. |
| account_deleted | "We won't send any more email" is accurate (suppression is applied after this send). Invoice retention note present. |

---

## 5. Screen checklist

For each screen in the lifecycle, check the following during a manual walk of the flow.

### Sign-in walkthrough

- [ ] Welcome step: headline reads "Your way, on every device". "New here? Create an account" link present.
- [ ] Account step: sign-in methods shown match what Supabase has enabled. OTP input is present. Invite-only error shown correctly for a blocked email.
- [ ] You're in step: shows the signed-in email. No Back button from here.
- [ ] Choose a plan step: Free, Pro, Enterprise shown. "Test mode" or simulated tag visible in test mode. No real price shown in test mode (placeholder only).
- [ ] All set step (Today): shows "Free plan, Pro checkout was a test". Sync not shown.
- [ ] All set step (At launch): shows real plan name, sync status.

### Account and billing (desktop / Local Web UI)

- [ ] Plan name shown correctly.
- [ ] Trial: days remaining, trial-end date visible.
- [ ] Billing details section: legal name, tax ID, billing address fields present.
- [ ] Invoices list: invoice number, date, amount, download button.
- [ ] Cancel subscription: single step, reason question optional, no extra confirmations.
- [ ] "Test mode" banner visible when `NEKKO_BILLING_PROVIDER=simulated`.

### Account and billing (web console: nekkoagent.com/account)

- [ ] All the same checks as desktop.
- [ ] Reachable without the desktop app (for phone users and lost-computer scenarios).

### Close and delete

- [ ] Close account: 14-day grace period shown clearly. "Delete now" button present for immediate deletion.
- [ ] Data export link present.
- [ ] Signing in during grace period: account restored, account_reopened email sent.

### Website / marketing pages

- [ ] Pricing page: Coming soon message shown for cloud purchase (Today). Real CTAs at launch.
- [ ] /go/CODE page: valid offer shown. Invalid or expired code: "this link is not active" message.
- [ ] beta.html: waitlist form has name, email, marketing opt-in checkbox with explicit copy, privacy policy link.
- [ ] Privacy policy: accurate for what is built today. Terms and DPA pages exist and are accessible.

---

## 6. Known gaps (blockers before launch)

These are gaps found during the lifecycle mapping (also in `spec/product/user-lifecycle.md`):

1. **`payment_failed` event not raised in simulated provider.** The template exists but `simulated-billing.ts` never calls `sink({ kind: "payment_failed", ... })`. You cannot QA this email locally with the simulated provider; only a real Stripe payment failure would fire it.

2. **Supabase OTP via built-in mailer only.** Until `scripts/supabase-auth-config.mjs` is applied to production, sign-in codes go to Supabase's own mailer (only Supabase org members receive them in test mode). Real users cannot sign in until custom SMTP is configured.

3. **Postal address missing from email footer.** `DEFAULT_EMAIL_SETTINGS.postalAddress` in `emails/layout.ts` is marked EDIT. CAN-SPAM requires a valid postal address on commercial email. Supply before launch.

4. **Welcome letter is a placeholder draft.** `tplAccountCreated` sends agent-written copy. Philip's personalized wording must be in place (Floop #4593) before the first real user signs up.

5. **`NEKKO_ACCOUNTS_ALLOWED_DOMAINS` not set in production.** Without it, the invite gate is not active and any email can create an account today. Set `NEKKO_ACCOUNTS_ALLOWED_DOMAINS=nekkolabs.com` on the Fly app before switching on Supabase secrets.
