---
title: Nekko Agent admin portal (staff monitors, organization console, fleet management)
area: platform
status: in-progress
---

# Nekko Agent admin portal

Issue: [#4419](https://github.com/nekko-labs/nekko-agent/issues/4419). Decision: [0161](../../docs/decisions/0161-the-admin-portal-and-a-clear-text-fleet-control-plane.md). API contract: [admin-portal-api.md](admin-portal-api.md). Design, with storyboards and an interactive demo: [admin-portal-design.html](../../nekko-designs/admin-portal-design.html). Research: [reports/admin-portal-monitors-and-fleet-2026-12-08.md](../../reports/admin-portal-monitors-and-fleet-2026-12-08.md).

Builds on the [team dashboard](team-dashboard.md), whose sections live on inside it, and on [organizations](organizations.md).

## Intent

One place, `nekkoagent.com/admin`, where the Nekko Labs team runs the business and where each customer's admins run their organization: its people and seats, how it pays, what it may spend, and its fleet of machines. For now only Nekko Labs staff can sign in. They see the organization pages for any customer, exactly as that customer's admins will.

Product analytics (page views, funnels) stay in PostHog. The portal holds what PostHog does not: money, cost, queues that need a person, and the fleet.

## Two scopes

The switcher at the top of the menu moves between:

- **Nekko Labs** (staff only): Overview, Customers, Revenue, Waitlist, Users, Feedback, Social, Outreach, Newsletters, Notifications, Service health, Audit log, Staff, Feature switches.
- **An organization**: Overview, People and seats, Billing, Budgets and limits, Usage, Fleet (Fleet, Machines, Allocation, Routing), Security and sign-in.
- **Personal account**: one page that says which plan the person is on and points to `/account` for billing.

When a staff member opens an organization they do not belong to, a bar across the top says so and that the visit is in the audit log.

## Staff side

### Overview

- Leads with **Needs attention**: a short list, worst first, each line one step from where it is fixed (a failing payment, a privacy request close to its date, a customer who costs more than they pay, feedback nobody has picked up, a failing background job, machines reporting a fault, a spike in mentions, an invoice falling due).
- Below it, monitors in groups: Growth, Revenue, Customers and cost, Support and community, Service health. A monitor is a label, a number, how it changed, and a small line where there is a history.
- A monitor the service cannot measure is not shown. First-task activation, time to first task and email bounce and complaint rates appear in the design and wait for their data (the apps do not report tasks for individuals; no mail webhook is connected).

### Customers

- Every organization with a plan and every paying individual, with seats, what they pay a month, what they cost in models and machines this month, the margin, how the cost moved in 30 days, machines, payment state and health.
- Filters: needs a look, below cost, organizations, individuals. Health is a short list of reasons in words (payment failed, usage halved, a fifth of seats unused, costs more than it pays, too new to tell), not a score.
- Opening an organization goes to its console.
- An admin can set up a customer by hand: create the organization for an existing account, and set its plan, seats, seat price and payment terms. No price is stored in the repo.

### Revenue

- Recurring revenue and what moved it by month (new, upgrades and added seats, came back, downgrades, cancelled), revenue by plan, trials and how many became paid.
- The failed-payment queue: who, how much, which try, when the next one is.
- Disputes and early fraud warnings as a count beside the ratio, against the card networks' threshold, because at low volume one case moves the ratio a long way. Shown only when the payment provider records disputes.

### Social

- **Mentions**: public posts that match the team's keywords, newest first, with the source, how it reads (positive, neutral, negative, a question), relevance, what it matched and its reach. A mention is marked replied, saved to the feedback inbox, or ignored; each can be undone for a few seconds.
- Nothing is posted from the portal. Replies are written on the site itself from a person's own account.
- **Our posts**: posts the team adds, with their numbers.
- **Sources and keywords**: what is watched and where. A common word (our own name is one) counts only beside a word the team lists, and never beside a word it excludes. Each source shows whether it is on, off, needs a key, is failing, or comes through a paid service.
- Polled without a key: Hacker News, GitHub, DEV, Stack Overflow, Mastodon hashtags, App Store reviews. Reddit and X are not polled (no free access); Bluesky and Google Play need credentials.

### Service health

- What customers feel first: availability against a 99.9% target, the error budget left, and how fast it is burning; then each service, each background job with when it last ran, mail sent, certificates and keys that expire, and the providers the service runs on.
- These numbers restart with the service, and the page says since when.

### The earlier sections

Waitlist, Users, Feedback, Outreach, Newsletters, Notifications, Audit log and Staff behave as the [team dashboard spec](team-dashboard.md) says. Notifications gain four events: a payment failed, a spending limit reached, a spike in mentions, a fleet fault.

## Organization console

### People and seats

- Seats in use, free, held by invitations, and not used in 30 days with what they cost a month.
- A person has a role (Owner, Admin, Billing, Member), a seat (Full, or View only, which is free) and a team. Billing sees invoices, payment, limits and spend, not machines.
- Inviting says what it will cost before it is sent: free seats are used first, and an invitation holds a seat for 14 days.
- New people who ask to join wait for an admin to give them a seat, so a seat is never added to an invoice by surprise.
- A seat nobody has used in 30 days can be taken back in one step (the person keeps a view-only seat). Removing someone says when the seat stops being paid for.
- An organization keeps at least one owner.

### Billing

- The plan, the seats, the next invoice line by line, how it is paid (a card, or an invoice with terms and a purchase order number), billing details and tax ID, and every invoice.
- Changing the seat count shows what is charged for the rest of the month before anything is confirmed. Fewer seats take effect on the next invoice.
- A failed payment says what stays on and for how long.

### Budgets and limits

- A monthly limit for the organization, for each team and for each person, with a default for people who have none of their own.
- A cost counts toward its person, their team and the organization. The first limit reached acts.
- **Stop at the limit** and **Alert only** are two different settings, named in those words. Alerts go out at 50, 75, 90 and 100 percent.
- At a stopping limit the organization chooses what happens to work that needs a cloud model: switch to its own machines (the default), ask an admin, or stop.
- The page shows the spend, the limit, the alert marks, where the month is heading at the current pace and on which day the limit would be reached.
- It states what the limit counts (cloud model use, cloud machine hours), what it does not (seats; models on the organization's own machines), how quickly it acts, and who is told.
- A person who reaches their limit can ask for more for this month; an owner, admin or billing contact approves or declines.
- Every change to a limit is listed with who made it, the old value and the new one.

### Usage

Thirty days of what ran where: tasks on the organization's own machines against tasks on cloud models, cloud spend by day, by model, by team, and an estimate of the cloud spend avoided by running locally, labelled as an estimate.

### Security and sign-in

Read-only for now: how people sign in, verified domains, and the rules that apply. Single sign-on and directory sync are not built.

## Fleet

A managed fleet is every machine an organization has enrolled to take agent work: cloud VMs, spot VMs, servers, workstations and laptops.

### Fleet

- Health in six numbers, then capacity in one bar: fleet work, people, free to use, and held back by limits.
- Every machine as a square, grouped by pool and coloured by what it is doing: working for the fleet, free, in use by its person, paused or draining, fault. Offline is drawn as an outline, so a silent machine never looks like a free one.
- A fleet with no machines says that there is nothing to report on. It does not look like a healthy, quiet fleet.
- Where tasks ran over 24 hours, and how often and how fast the fleet stepped aside for people.

### Machines

- A list that stays usable at thousands: a filter in plain words (`pool:tokyo is:person gpu:5090`), where different words narrow and commas widen. The filter is in the address, so a link keeps it.
- Select a page or everything that matches, then pause, resume, drain, move to a pool or remove. A step that cannot be undone says what will happen first.
- One machine shows who is using it now (its person, the fleet, and the limit), its last 24 hours, its hardware, the work on it, what happened to it, and every setting that applies with where each one comes from.

### Allocation

- A policy says how much of the processor, the graphics card and the memory the fleet may use while nobody is at the machine, with a different limit outside work hours if wanted, in the machine's own time.
- When its person is active the fleet steps aside, uses less, or keeps working (for machines nobody sits at). Stepping aside is a ladder: pause the work at the first key press, free the graphics memory within seconds, move the work elsewhere if they stay. The fleet returns only after a quiet period: it leaves fast and returns slowly.
- What counts as "active" is set here: recent input, how hard their own apps are working, a graphics-heavy app being open.
- What the person at the machine may do is part of the policy: snooze the fleet for a capped time, and whether they may take the machine out. They can lower their share, never raise it.
- "Play it" runs one machine through the policy as written.
- A changed policy reaches its machines at their next report, within a minute.

### Routing

- Which tasks run on the organization's own machines and which go to a cloud model, as rules where the first match wins. Work marked private never goes to a cloud model.
- What happens when the machines cannot take a task: how long it waits before going to the cloud, and whether a failed local run is retried there.
- Where tasks went, as bands as wide as their share, and why any task left for the cloud.

### Adding machines

An admin makes a token for a pool. A machine joins by running one line, or the line is baked into an image. The page says what a machine reports and what it never sends.

## Privacy and security boundaries

- Sign-in is the emailed code of `/account`. The staff check is made by the API, never the page. Staff are proven addresses on the team list; anyone else is told the portal is not available.
- No analytics, no third-party script, a strict content security policy, `noindex`.
- Never shown or stored by any of this: chats, files, prompts, model answers, screens, keys.
- A managed machine reports a closed list of facts in the clear (name, kind, hardware, Nekko Agent version, shares in use, whether a person is active, task counts, a fault). This is a separate, opt-in channel; the sealed computer list of [organizations](organizations.md) is unchanged.
- Mentions hold only what someone published: their public handle, the text and the link. Kept 180 days.
- Every staff look into an organization, and every change to a limit, plan, policy or seat count, is recorded with who made it.

## Status

Filled in by the change that lands this: see the pull requests on [#4419](https://github.com/nekko-labs/nekko-agent/issues/4419).

- **Design**: complete. Storyboards, a screen catalogue in both colourways and at phone width, and an interactive demo, all drawn by the portal's own code on sample data.
- **Portal interface** (`apps/website/admin`): built for every section above.
- **Cloud API**: see the status line of the contract.
- **Not built**: the managed-fleet mode in Nekko Agent (enrolling, reporting, carrying out a policy, the snooze button), so a production fleet has no machines yet; reporting usage from the apps and asking before a task that costs money; a billing provider for organizations (invoices, card changes); single sign-on and directory sync; email bounce and complaint numbers; disputes; phones.
- **Sample fleet**: staff can open "Sample: Acme Robotics" from the switcher to see the organization pages at scale. Its data is invented, never reaches the API, and is labelled as sample on every page.
