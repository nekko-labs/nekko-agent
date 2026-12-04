---
title: "Opt-in usage and crash reports"
area: platform
---

# Opt-in usage and crash reports (2026-10-24)

`[implemented; unit-tested (engine allow-list, scrubbing, queue, onboarding step, Settings card); sends to the Nekko Agent PostHog project (686111), Discard client IP data on; a hand-sent `app_started` in the engine's batch shape arrived on 2026-10-24 with no IP or location stored; not yet sent from a running app or the packaged app]`

**User intent:** let people who want to help send anonymous reports of which features get used and what breaks. Off unless they say yes, and never personal data, never sold.

## How people choose

- **Onboarding:** a skippable **Help improve Nekko Agent?** step, just before the last one. The switch starts off, and skipping leaves it off. People who finished onboarding before this step existed are not asked again: the choice is in Settings.
- **Settings > General > Help improve Nekko Agent:** the same switch, with the same promises. It is the first card in General (moved from System on 2026-10-28 so it is easy to find).
- **Settings > Connections > Usage and crash reports:** every send appears in its log, and All connections off stops it.

## The promises (shown wherever the choice is offered)

- Off unless you turn it on. Turn it off any time in Settings.
- Anonymous: a random id, your app version, OS and hardware, and which features, models and modes you use. No name, email, IP location or account.
- Never your chats, prompts, files, folder names or model replies.
- Error reports are scrubbed of secrets, personal details and file paths.
- Never sold or shared. Used only to fix bugs and decide what to build.

## What is sent

Each event carries:
- **The install id:** random, and replaced each time the switch is turned on, so turning it off and on again starts a new, unlinked id.
- **The app's facts:** app, version, OS, OS version and CPU type, the same facts Send feedback may share.
- `[added 2026-12-04; unit-tested]` **The install id again, as `anonymous_id`:** PostHog requires the id field to be called `distinct_id`, so it stays, and every event also carries `anonymous_id`, the same id in the form a person can read out: its first ten hex digits, `7F3A9-0C21B` (`support_code_of` in `telemetry.rs`, `supportCode` in `packages/shared/src/telemetry.ts`). Settings > Help improve Nekko Agent shows it as the **Support code**, with Copy, while reports are on; Send feedback includes it with the app info ([send-feedback.md](send-feedback.md)), so a note can be matched to that install's error reports. It changes whenever the install id does.
- **Two flags for PostHog:** no person profile (`$process_person_profile: false`) and no location lookup (`$geoip_disable: true`).
- `[added 2026-11-25, #3303; unit-tested, not yet seen arriving in PostHog]` **The team's own use, marked:** when the engine is signed in to Nekko Cloud with a Nekko team account (`staff`, [decision 0092](../../docs/decisions/0092-unreleased-cloud-features-sit-behind-a-team-switch.md)), every event it sends carries `internal: true`, checked at each send. Philip asked for the team's usage to be hidden from the analytics; it is marked rather than dropped so the team's crashes and errors still arrive. Nobody else's events carry the property, so the promises above are unchanged. Events from a team member's install while signed out of Nekko Cloud are not marked.
- `[updated 2026-11-26, #3362; unit-tested]` **When it happened:** the event envelope's `timestamp` is RFC 3339 UTC set when the engine queues the event, not when the once-a-minute batch is later sent. `local_hour` (0 to 23) and `weekday` (`Mon`…) are derived from that same instant for time-of-day use. Never the time zone or offset.

`[updated 2026-11-12, #2678: hardware, opens and closes, models, modes, voice, CI runners and clicks; engine and renderer unit-tested; not yet seen arriving from a running app]` Philip asked for as much as can help decide what to build, anonymous only.

| Event | Sent by | Properties |
| --- | --- | --- |
| `app_started` | engine, once per run: at start, or when reports are turned on later (onboarding, Settings). With the app's facts, so it is the per-platform install signal (`os`, `arch`) | hardware from `machine:profile`: `cpu` (model), `cpu_cores`, `ram_gb`, `gpu` (first GPU's name), `gpu_count`, `vram_gb` (all GPUs), `unified`, `backends` (`metal,cpu`). Gigabytes are whole numbers; never serial numbers or host names |
| `app_opened` | Electron main, once the engine starts | none |
| `app_closed` | Electron main, on quit | `running_seconds` (how long the app ran). The engine sends it at once; quitting waits at most two seconds |
| `turn_started` | engine, after the turn's concrete route passes admission, for user, automation and subagent turns | `provider` (the admitted provider kind, such as `openai` or `ollama`); `model` (only an authoritative id available at admission: the exact explicit API id, or the exact concrete id passed to Claude Agent after resolving a saved family alias); `model_missing_reason` instead of `model` when safe attribution is unavailable: `provider_default` when Claude Agent receives no `--model` and chooses later, `withheld_path` for path-shaped ids and managed Local Model Server library ids, or `unavailable` for a blank/otherwise unavailable id (including blank ChatGPT, whose current request path does not establish a provider-default promise); `local`; `offline`; `mode` (execution: `worktree`, `sandbox` or `unified`); `sandbox`; `permission` (`ask`, `guardrails`, `yolo`, `plan`); `actor` (`user`, `automation` or `subagent`); the backwards-compatible `subagent` boolean; `chat_pseudonym` for non-incognito chats only (64 lowercase hex characters: SHA-256 over a fixed domain, the current opt-in install id and the internal chat id, stable only inside that install identity); `running_agents` (other chats with a turn running); `connectors` (connected kinds, `github,gitlab`); `mcp_servers` (a count). The raw chat id and chat content never enter the event. Managed Local Model Server `sourceRepo` and library ids are path-derived today, so telemetry does not treat either as authoritative or infer a model from them. |
| `voice_used` | engine, at each dictation | `engine` (`apple` or `whisper`) |
| `runner_job` | engine, when a CI runner job ends | `result` (`finished`, `stopped`, `lost`, `failedToStart`…), `seconds`. Never the repository, workflow or job |
| `screen_viewed` | UI, when the main view changes | the view's name (`models`, `settings`…) |
| `click` | UI, on any click | `screen`, `control`: the nearest control's `data-testid` or `aria-label`, only when it is fixed text in the source (`apps/desktop/src/renderer/clickLabels.json`, made by `apps/desktop/scripts/click-labels.mjs`; a test fails while it is stale). A label built from a file, chat or person's name is never in the list, so that click is not reported. Controls with neither attribute are not reported |
| `feature_used` | UI | `feature` |
| `feedback_opened` `[added 2026-11-25, #3322; unit-tested and checked in a hidden renderer, not yet seen arriving in PostHog]` | UI, each time the Send feedback sheet opens | `source`: `rail`, `palette`, `about`, `menu` (macOS Help), `tray`, or `link` (`nekko-agent://feedback` from outside the app). The menu and tray send the link with `?from=menu` / `?from=tray`. Never the note, its kind or contact details. Philip asked to see how often people reach for feedback; the rail's `click` (`rail-feedback`) covers only one of the six ways in |
| `error` | engine panics, uncaught UI errors and Electron main crashes | source, message (class and first line only), stack (frame names only) |

- The engine accepts only these events and properties; anything else is dropped. The UI cannot send `app_started`, `turn_started`, `voice_used` or `runner_job` (`ENGINE_ONLY`). `turn_started` attribution changes apply to new events only: historical model values are not rewritten or inferred. An incognito turn can still contribute an opted-in aggregate event, but never receives `chat_pseudonym`. An Offline turn can still be queued under the same explicit reporting choice; All connections off continues to stop telemetry transport.
- `[fixed 2026-11-25, #3301; unit-tested, and seen arriving from a running engine at a local stand-in for PostHog]` **`app_started` was never sent before this fix.** The engine read the settings as empty at start, so reports looked off and the event was dropped; other events only went out after the next settings save. PostHog had no `app_started` in the 30 days to 2026-11-25. `arch` uses Rust's names (`aarch64`, `x86_64`), not the website's (`arm64`, `x64`).
- `[updated 2026-11-25; unit-tested]` **Browser notices that are not faults are not reported.** Chromium's "ResizeObserver loop completed with undelivered notifications" (and the older "limit exceeded") was 1,618 of the error reports in the 30 days to 2026-11-25, from 8 installs, almost all on the Agents screen: over 98% of every error. It means a resize was delivered a frame late, so the UI no longer sends it (`ignoredError` in `renderer/telemetry.ts`). A message sent while the engine restarts ("the engine restarted before it answered") is no longer an uncaught error either: the chat already ends that turn and reads the interrupted reply back once the engine returns. Any other failure to send (such as "A reply is already being prepared or running in this chat.") ends the turn and says why in a toast instead of failing silently.
- `[updated 2026-12-04; unit-tested]` **An engine restart is one report, not one per call it cut short.** When the engine socket closes, every call in flight fails with "`<channel>`: the engine restarted before it answered" (or "stopped responding"), and the ones nothing caught were each reported: "sessions:summaries: ..." alone was about 68 reports, since the chat list is read again after nearly every turn event and from about 20 places that do not catch. The UI no longer reports those (`engineLostReason` in `renderer/telemetry.ts`). Instead main reports the engine exiting on its own once, after it is back: `source: engine-exit`, "EngineExit: nekkod exited (0xC0000409)", the Windows status code in hex (`exitName` in `main/engine-process.ts`). A requested stop or restart (Quit, the tray's Restart) is not reported, and neither is a socket the engine dropped itself (a client 30 s behind on a send, or 64 MB of replies queued), which also reads "restarted" in the UI.
- `[added 2026-12-04; unit-tested, not yet seen after a real engine crash]` **The app offers to send a report after an engine crash, with or without reports on.** When the engine exits on its own and comes back, main tells every window (`engine:recovered`, with the exit), and the main window shows a toast: "Nekko's engine stopped unexpectedly and restarted. Tell us what happened?" Its **Send report** opens Send feedback (`feedback_opened` source `crash`) on Needs improvement, with the summary filled in ("Nekko's engine stopped unexpectedly (0xC0000409)") and Include app info on, so the note carries the support code when reports are on. At most one offer an hour across all windows (`renderer/crashHelp.ts`). It needs no report and no id: the app knows about its own crash.
- **Desktop only so far.** The iPhone and Android apps send no reports of their own; turns, voice and runner jobs they start on a computer are reported by that computer's engine.
- Every source string is scrubbed in the engine. The engine-derived `chat_pseudonym` contains only validated lowercase hexadecimal characters and no source text:
  - secrets (the log redactor);
  - emails, phone and card numbers, IP addresses and the user's name (the Privacy Shield detectors);
  - folder paths, cut to their last part (`…/main.rs:12`).
- `[updated 2026-11-03, GD12; unit-tested]` **An error never carries free text beyond its first line.** The message is the error's class and the first non-empty line of its message (`TypeError: x is undefined`), scrubbed, then cut to 200 characters; the rest of a message, which could echo a prompt, is dropped. The stack keeps only its frames, each as the function and the file's last part (`Object.send (send.ts:12:5)`), at most 30, with the message lines a JavaScript stack starts with removed. An engine panic sends `panic: <its first line>` and where it happened (`at …/x.rs:4:9`). The engine applies this to every `error` event, whoever sends it, so the UI (`errorReport` in `renderer/telemetry.ts`) and Electron main only add the class in front of the message.
- Events wait in memory (at most 500) and go to PostHog's batch endpoint once a minute through Settings > Connections (`telemetry`). A failed send is retried at the next minute. Turning reports off forgets anything queued.
- Nothing is written to disk.

## PostHog project

Project 686111, **Nekko Agent**, in the Nekko Labs org (US cloud). **Discard client IP data** is on (turned on 2026-10-24). Its public ingest key is `PROJECT_KEY` in `crates/nekkod/src/telemetry.rs`. `NEKKO_POSTHOG_KEY` overrides it for development; set it empty to send nothing, and Settings then says nothing is sent.

`[not yet set, #3303]` **Filter out internal and test users** (project settings, Product analytics) holds one filter: event property `internal` **is not set**. Insights and dashboards then hide the team's use with their "Filter out internal and test users" toggle, on by default for new insights.

Decision: [0021](../../docs/decisions/0021-opt-in-reports-sent-by-the-engine.md). User docs: [docs/usage-reports.md](../../docs/usage-reports.md).
