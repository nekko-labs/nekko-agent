---
title: "iPhone: floating usage and hardware panel (2026-11-29)"
area: phone
---

# iPhone: floating usage and hardware panel (2026-11-29)

**Status:** `[implemented in source for #3682; native app and test bundles compile; 2 focused native tests, 30 underlying NekkoKit usage/hardware tests, and 5 isolated UI journeys pass on iPhone 18 Pro / iOS 27.0, including accessibility audits, accessibility-XL, offline state and collapse motion. Expanded, collapsed-left, offline and large-text screenshots were inspected by eye on 2026-11-30; the first large-text capture truncated, so at accessibility sizes the panel now wraps, scrolls its readings and pins the two actions. Collapse motion playback is not yet inspected. Not released.]`

## User intent

Keep the amounts people regularly check close to the Chats list without adding another general-menu control: fleet usage together with the active computer's hardware. The panel floats at the bottom and can collapse to a quiet left-edge tab. Values must come from Nekko Agent's existing reads, and stale or unavailable data must never look live.

Design source: [`nekko-designs/iphone-floating-usage-monitor-design.html`](../../nekko-designs/iphone-floating-usage-monitor-design.html).

## What the person sees

- **Chats has one bottom floating panel.** It replaces the Chats screen's old top hardware pill. An open chat keeps its existing movable hardware pill and agent-details card.
- **Usage** is the same fleet-wide total as **Usage and limits**: tokens across paired computers and this iPhone, split into subscription and API tokens, with estimated API spend where computers reported prices. **Usage details** opens the existing full screen.
- **Hardware** is live for the active computer: CPU, memory, the busiest GPU and loaded-model count. **Hardware details** opens the existing Monitors screen.
- The left chevron collapses the panel into a 48 by 92 point tab flush with the left edge. The tab keeps the compact usage amount and opens the panel again. This presentation choice is stored only on this iPhone.
- Search hides the panel so it never covers results. The expanded panel reserves scroll room so the last chat can move above it.
- The general computer and view menus are unchanged. Release and distribution are outside #3682.

## Data and refresh

- `FleetUsageModel` is the only usage source. It reads `usage:summary`, `providers:list` and provider limits over each online computer's existing link, and includes `PhoneUsageLedger` for chats that run on this iPhone. Chats loads it when its set of places changes and on pull to refresh.
- `HardwareMonitorModel` is the only hardware source. While Chats is visible and has a computer, it reads the existing narrow phone projections for `system:stats`, `gpu:stats` and `engine:status` every three seconds. It never invents a device reading from the iPhone or from a model name.
- The panel is a summary only. Detailed usage grouping, limit reset times, temperatures, running work, automations and model controls remain on their existing screens.

## Loading, offline and unavailable states

- Until usage loads, the amount says **Reading…** rather than zero.
- An offline computer's last usage is labelled **last usage received**. If another place is stale, the active computer stays labelled live and the panel says some usage is last known.
- CPU, memory and GPU show an en dash when the computer did not send that reading. Hardware details is disabled when every hardware reading is unavailable.
- A monitor error is shown as the status only when no hardware reading survived it. A transient error never turns a last reading into a fabricated current value.

## Accessibility and motion

- Expand/collapse and both detail actions have at least 44 point targets.
- The collapsed tab announces the usage amount, available hardware percentages and offline state. Each hardware gauge has a name and percentage; memory also announces used of total when known.
- VoiceOver reads the panel as contained controls, not one undifferentiated card. Disabled hardware details explains that live readings are unavailable.
- Text uses Dynamic Type styles and the metric group can stack when it no longer fits horizontally.
- Reduce Motion uses a short fade/ease instead of the normal smooth collapse transition. No information relies on colour alone.

## Privacy and boundaries

- This adds no channel, permission or telemetry. The phone receives the same narrow usage and hardware projections as the existing detail screens.
- The phone's usage ledger stays on the phone. No provider key, raw prompt, hardware serial/model identifier or private monitor log is added to the panel.
- Usage totals are provider-reported accounting and estimates, not invoices. Offline numbers are explicitly last known.

## Acceptance

- [x] Production view is driven by `FleetUsageModel` and `HardwareMonitorModel`, with no production fixture values.
- [x] Collapse-to-left persists locally and restores through an accessible 44 point-or-larger target.
- [x] Loading, offline/last-known and hardware-unavailable states are explicit.
- [x] General menus are unchanged; existing Usage and Monitors routes are the drill-downs.
- [x] Pure state/persistence tests and an isolated expanded/collapsed/offline/large-text UI journey are present.
- [x] Focused native unit and UI tests pass on an isolated simulator.
- [x] Expanded, collapsed-left, offline and large-text screenshots inspected (2026-11-30); large text wraps and scrolls with the actions pinned.
- [ ] Collapse motion is recorded and tested but its playback has not been inspected, with Reduce Motion considered.
- [ ] Tested with a live computer and provider usage, or clearly left as a device/live-data verification gap.

## Android parity

Android's existing usage-by-place and hardware controllers can provide the same data, but the surface is not implemented there yet. Follow-up: [#3688](https://github.com/nekko-labs/nekko-agent/issues/3688). This is a tracked parity gap, not an OS-exclusive decision.
