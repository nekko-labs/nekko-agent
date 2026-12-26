---
title: "Monitors: actual vs. theoretical Budget, provider logos, monitor icons, no Insights (2026-11-09)"
area: agents
---

# Monitors: actual vs. theoretical Budget, provider logos, monitor icons, no Insights (2026-11-09)

User intent (Philip): the icons on the monitor headers should have the colour and hover of the minimized restore buttons; Utilization and Automations get new Gentleface icons; the Insights monitor goes; Budget splits into **actual spend** (only real spend from APIs or cloud usage, nothing based on subscriptions) and **theoretical spend** (what free/local models and subscriptions saved), with a cleaner card; Utilization shows each provider's logo.

## Monitor header icons `[implemented; unit-tested; renderer-verified in an isolated fixture]`

- A monitor's header icon uses the accent colour, the same as its restore button in the minimized row.
- Hovering (or focusing) the header lights the icon the way hovering a restore button does: a `surface-2` tile appears behind it and Gentleface glyphs switch to their solid weight (or play their motion). The header carries `data-icon-hover`; it is already the drag handle, so the hover is not a false affordance.
- **Utilization** uses Gentleface 0.6.0 `bar-chart-horizontal` (one bar per quota window). **Automations** uses Gentleface 0.6.0 `bolt` (the catalog's "automation" glyph). Both are embedded line-round/solid-round 16px paths in `gentleface-icons.tsx` (`GfBarChartHorizontalIcon`, `GfBoltIcon`). Budget, Hardware and Local models keep their icons.

## Insights monitor removed `[implemented; unit-tested]`

- The Insights monitor (vitals strip, optimize tips, cost, tokens over time, by model, replies, services) is gone: `MonitorKey` no longer has `insights`, Configure lists five monitors, and the `InsightsBox` component and the shared `optimizationTips` module are deleted, as is the vitals computation that only fed it.
- Saved docks that still name `insights` load without it (unknown keys are dropped, as the Vitals panel was on 2026-10-13). An old wall's `insights` window is dropped on load; an old `automations` window still turns on the Automations monitor. A saved wall's `insights` panel choices are ignored and no longer written back.
- The split compass no longer offers an Insights window.

## Budget: metered spend and estimated savings

- **API & cloud spend** counts metered API and cloud usage: a recorded provider cost when available, otherwise a token-price estimate. It does not read invoices or include subscription fees. Local-model and subscription tokens add no spend. New Claude Code records use the billing route known at turn time; unknown auth does not get a list-price charge. For older untagged records, the saved Claude Code route is the best available proxy (a CLI login defaults to plan usage; configured API and cloud routes remain metered). The ledger is not rewritten.
- **Estimated savings** compares local and subscription tokens to API prices. **Local model savings** shows the local estimate and token count separately. Local models without a paid catalog price use the configured fallback or are left unpriced if there is none. Hosted free models do not get a paid equivalent. These are not net savings after plan fees, hardware or electricity; the panel no longer prints a footnote saying so (the spend hint already says "no plan fees"). Claude Code usage recorded under a bare alias (`opus`, `sonnet[1m]`) prices as that Claude family rather than going unpriced. The bundled OpenRouter snapshot was refreshed on 2026-12-04, which publishes `gpt-6.2-sol`, `gpt-6.2-astra` and `gpt-6.1-terra`; the refresh leaves out routers (listed at -1, priced as whatever they route to) and time-of-day discount windows, which daily totals cannot apply. A row whose value and token count do not fit beside the label wraps the count under the value instead of overlapping the label; the local token count is compact (183.9M), with the exact count on hover `[updated 2026-12-05]`.
- **Top paid agent** uses the highest metered session total in the selected time range. Its name opens the matching chat by ID, read-only if archived. If the chat no longer exists, the row keeps the cost but has no link.
- All totals follow the selected UTC range; the split bar shows the metered share of the API-price comparison, not a percentage of an invoice. The panel reads local usage data without querying provider billing or exposing chat contents.
- Status (#3597): implementation and isolated desktop fixture verification; not verified against a provider invoice or deployed desktop build.

## Utilization provider logos `[implemented; unit-tested; renderer-verified in an isolated fixture]`

- Each provider row leads with the provider's own logo at 16px, drawn in the text colour with no brand-coloured tile behind it (`ProviderMark inline`, the same logo the Models page uses). A custom endpoint without a logo shows just its name.
- User intent (Philip, 2026-12-02): "let's have these icons be the actual provider icons without the colored background square."

### Compact subscription labels (#3929)

Implemented in the shared renderer: shorten the subscription billing descriptor to `(sub)` in Utilization, for example `Claude (sub) · personal`. Keep account names and email suffixes intact; do not rename saved providers or change quota, sign-in, or network behavior. Native mobile is outside this change.

## OpenRouter chat charges (#5854)

Implemented locally in the daemon; live billing verification pending. Each OpenRouter call with a nonnegative numeric usage.cost records that USD amount against its chat instead of estimating from tokens. Zero is a reported charge. Missing or invalid charges retain the existing estimate. Other compatible servers cannot override the estimate. Only the amount is copied, not the raw billing response or key. Local and subscription usage remain outside paid API spending.

## Monthly comparisons and local power (#5854)

Implemented locally in the daemon and exposed on desktop, iOS and Android. UI interaction verification pending. Current UTC month totals separate reported and estimated charges. Cache comparisons use the difference between ordinary input and cache reads and writes, including write premiums. Code mode logs the signed net token difference once per non-incognito reply, after search overhead. Only priced paid API or cloud replies contribute to the code mode USD estimate. These comparisons do not reduce spending a second time.

On Windows and Linux, loopback local providers share a single NVIDIA board power sampler during overlapping chat streams. Two valid samples at most five seconds apart contribute trapezoidal kWh. This includes other work on the same GPUs and excludes the rest of the computer. Only interval energy and timestamps are saved. No reading means not counted, not zero. Cost uses the configured USD/kWh rate; absent rate means unknown cost. Physical hardware and end-to-end settings remain unverified. Whole-computer metering is not implemented.

Desktop settings expose monthly and provider limits, 80% and 100% notices and optional OpenAI and Claude admin billing. The local daemon checks new paid turns, not in-flight calls. Default: pause paid background work. No admin secret may enter usage records, phone projections or synced preferences.

Local progress: the daemon has separate OpenAI and Anthropic organization cost readers with fixed endpoints, no redirects, and profile keystore storage only. The Anthropic report excludes the current UTC day. Provider totals are not added to the local ledger. Parser fixtures passed; live API access and client interactions are unverified. The shared budget calculator takes the newest cumulative reading per source ledger and credential, then groups by credential and provider. It selects the highest newly crossed threshold (80% or 100%). The calculator is not yet connected to a synchronized ledger. Desktop remembers the highest announced threshold per profile, month and provider (or overall) in local storage. When storage is unavailable the mark lasts for the session. Shared alert suppression and live enforcement tests remain pending.

OpenRouter (#5854): for enabled ordinary keys at the official endpoint, the monthly summary compares each distinct key report against recorded spend across its configured aliases. It keeps local spending for keys that did not report. This includes other clients using the same keys without adding the local replies twice. This is a lower bound if only some keys report. A missing report falls back to local records. Live provider calls, other providers’ shared ledgers, and policy synchronization remain unverified or pending.


### Usage and limits in other languages (#5941)

Every text on the desktop Usage and limits page is translated into Spanish, French, German, Portuguese, Japanese and Chinese: headings, details, options, errors, accessible labels, placeholders, the 80% and 100% notices (the page line and the notification) and the settings index entry. Amounts, names and percentages are blanks in whole sentences, never joined fragments. Providers appear by their display name ("OpenAI"), not their id. Dollar amounts and the UTC month are written in the language in use. The monthly limit and electricity rate fields are wide enough for the longest "not set" text.

### Sync spending limits (#5854)

The desktop switch opts this profile into the existing encrypted preferences sync. Both computers must enroll and sync preferences. The document includes only the monthly cap, supported provider caps and action. No keys, reports, electricity rates or usage logs are included. A conflicting first join keeps the local policy and disables participation. Clearing the monthly limit or electricity rate explicitly writes null. Local tests cover enrollment, rejection of unexpected fields, clearing and opt-out. Two-device convergence and combining incremental spend from separate ledgers remain unverified or pending. Matching policies alone do not enforce a shared balance.

### Optional monthly spending contributions (#5854)

A separate desktop switch opts into encrypted monthly provider amount sharing through preferences sync. Contributions include only supported non-OpenRouter paid provider subtotals for the UTC month. Reading local logs, never peer totals, prevents forwarding another device’s spending. The latest contribution per source replaces older readings; the current device and other months are excluded. Local and subscription usage are excluded. The desktop shows peer spend separately and uses it in global and provider thresholds. Turning sharing off stops publishing and counting peers locally; already shared snapshots can remain on peers until rollover. Not a strict cap: offline changes and in-flight calls can overshoot. Two isolated clients verified policy and spending sync against the local API. Opt-out stops new peer writes and hides stored peer amounts without purging existing data. Physical device testing and key-specific separation within a provider remain pending.

### Per-credential accounting (#5854)

When sharing is enabled, new paid chat usage for supported non-OpenRouter API keys has an opaque, account-scoped identifier from the existing sync keyring. Contributions include subtotals under those identifiers. The daemon maps known aliases to a single local provider ID before returning the breakdown, without exposing the identifiers. Subtotals never increase the bill. Untagged historical charges remain in provider totals. A local two-client test verified matching and distinct keys. Desktop shows matched API key subtotals by local provider label. The original provider totals record retains its exact two-field format; optional detail travels separately and must match the month and provider totals. The legacy payload test and two current local clients passed. Paid turns bind the identifier to the provider snapshot at admission. A regression test verifies that changing a key does not reassign an existing turn. Local testing verified mixed-version provider totals and a restart with overlapping keys: the previous peer reading remains available before sync, then the new reading replaces it even after repeated sync. Two isolated daemons on one host verified that a synced $5 charge at a $5 cap prevents a provider request, and clearing the cap remotely restores access after sync. This does not establish simultaneous enforcement while disconnected. Per-key controls remain unverified. Monthly and provider caps continue to use full totals.
