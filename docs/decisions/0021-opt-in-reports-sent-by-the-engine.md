# 0021: Opt-in usage and crash reports, sent by the engine

Date: 2026-10-24. Status: accepted; the "off by default" part is superseded by [0160](0160-usage-reports-are-on-by-default-in-setup.md).

## Context

People who want to help should be able to send anonymous usage and crash reports to PostHog. Nekko Agent promises local-first privacy, so reports must be opt-in, anonymous, scrubbed, and visible in Settings > Connections.

## Decision

- **Off by default.** Asked once in onboarding (skippable) and in Settings. The install id is random and replaced every time reports are turned on.
- **The engine sends everything.** The UI hands events to `telemetry:capture`. The engine keeps an allow-list of events and properties, scrubs every string, batches, and posts to PostHog's `/batch/` through `nekko_net::send("telemetry")`. So the Connections switch, All connections off and the activity log all cover it.
- **No PostHog SDK** in the renderer or main. The renderer's CSP stays closed to outside hosts, and session recording, autocapture, feature flags and surveys never ship.
- **No person profiles, no location lookup**, and the project discards client IPs.

## Alternatives considered

- **posthog-js in the renderer.** Rejected: it needs the CSP opened to PostHog and brings autocapture and recording by default. It would also bypass the engine's switch, log and scrubber.
- **On by default with an opt-out.** Rejected: against the product's privacy promise.

## Consequences

A new event needs an entry in `EVENTS` in `crates/nekkod/src/telemetry.rs` and a row in the spec's table. A crash that kills the process before the next minute's flush is lost; reports are best-effort.

## Update 2026-11-12 (#2678)

Reports now carry the model id, hardware, permission and execution modes, agent counts, connector kinds, voice and CI runner use, local hour and weekday, and clicks. Philip asked for as much as helps decide what to build, anonymous only. The model id was left out at first; it names a public model, not a person, and is scrubbed like every string (a local model's path keeps only its last part). Clicks report only labels that are fixed text in the source (`clickLabels.json`), never one built at runtime, so autocapture stays rejected.

## Update 2026-12-05 (#4191)

Reports now carry a daily snapshot of local model speeds (`local_speed_snapshot`): per model build and configuration (engine, drafter, context, sessions, KV cache, layers), how fast replies wrote and read, the drafter's acceptance, and the speed the app estimated, only for configurations with new replies and at most 20 a day. Philip chose to cover it under the existing switch with one more clause in the promises ("which features, models, modes and settings you use, and how fast local models run on your computer") rather than a new terms version or a switch of its own: it is performance data of the same kind as the hardware already sent, and it is what the speed estimates' calibration needs. A model is named only when it is a public build in the bundled model list; any other goes as its shape, since a local file's name can be private (the same reason `turn_started` withholds path-derived ids). `turn_started` also gained the chat's Fusion and orchestration strategies.
