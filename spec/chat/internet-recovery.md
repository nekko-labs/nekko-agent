---
title: "Internet reachability and restoration recovery"
area: chat
---

# Internet reachability and restoration recovery

## Automatic recovery (implemented; Windows isolated daemon restart and temporary failure tested with a loopback provider, live providers unverified)

Continue once leaves preferences unchanged. On an interrupted reply, enable automatic recovery for this agent (chat) or the whole app (current profile, including new chats). Enabling also continues this reply. Settings > Agents can turn it off. The wider preference includes internet restoration and a single delayed unattended continuation after a mid-turn restart or temporary provider failure. Provider charges may apply. Do not retry a manual stop, dismissed error, sign-in failure or an unattended retry. The provider's unattended policy still applies. Existing reconnect-only settings remain independent.

Status: implemented in the Rust daemon and shared renderer. Deterministic Rust/rendered tests and hidden isolated desktop/narrow fixtures pass. Physical Wi-Fi loss, native phone, Windows/Linux desktop and actual PNG visual signoff remain unverified.
Tracking: [NR-1 #1163](https://github.com/nekko-labs/nekko-agent/issues/1163), [NR-2 #1164](https://github.com/nekko-labs/nekko-agent/issues/1164), [NR-3 #1179](https://github.com/nekko-labs/nekko-agent/issues/1179) (Claude Agent and agent app chats, online tools).

## Execution-machine detection

The daemon, not a paired browser's `navigator.onLine`, monitors public internet reachability while eligible remote-model turns exist. It is separate from the chat's Offline privacy mode. A single provider's HTTP errors, auth failures, rate limits and timeouts cannot declare internet loss.

Every five seconds after the previous sample, two concurrent, credential-free HTTPS GETs request `https://www.gstatic.com/generate_204` and `https://cp.cloudflare.com/generate_204`. Each times out after four seconds, follows no redirect and accepts only HTTP 204. Three consecutive samples where neither destination responds establish loss; two consecutive samples with either reachable establish restoration. Captive portals and simultaneous blocking of both destinations can look offline: the UI says **reachability**, not an infallible diagnosis of the entire internet.

Probes use the existing `model-providers` connection permission and activity log. All connections off or disabling Model providers prevents probes. No prompt, session id, account token, cookie or user data is sent. The destinations necessarily see the execution machine's source IP. No probe occurs solely for idle chats or local-only inference. Loopback, private/link-local literal addresses, local provider kinds, single-label hosts and `.localhost`, `.local`, `.lan`, `.internal`, `.home.arpa` endpoints are excluded. Arbitrary DNS names that resolve to private addresses are not resolved/classified by this monitor.

## Interruption and cost

On confirmed loss the model-call wrapper interrupts only the provider request. It does not cancel tool execution, pending approvals/questions, native processes or the turn's user-Stop token. Finished tools remain checkpointed. The next model call is gated even if loss happened during a tool. Existing provider-specific retry recovery (#720, 65 network attempts) is unchanged when these independent probes have not confirmed loss.

`autoResumeOnInternetRestore?: boolean` is strict opt-in: absent, false, null, strings and numbers mean off. Explicit malformed saved values normalize to false. Default off ends an affected reply as interrupted with saved progress and manual Continue. It suppresses queued prompt draining and hidden post-turn title/spec model calls for that connectivity outcome.

Opt-in retries only the same model call from the last completed step, through the existing loop yield mechanism; it never creates a second turn, switches route or reruns a completed tool. A wait is bounded to 30 minutes. Stop interrupts it immediately. Settings/provider enablement, model-provider connection permission, chat existence/archive/privacy and unchanged session provider/model selections are checked before recovery and while waiting. Turning the setting off ends the wait. Enabling it after a default-off turn already ended never restarts that chat.

The scope is native daemon model calls, including such calls inside delegated, workflow and training turns. Their owners are never independently restarted. Claude Agent and agent app (ACP) chats and the agent's online tools are covered differently (next sections). Other background integrations (connectors, MCP servers, sync) do not use this model wrapper and are not covered.

## Claude Agent and agent app chats

Claude Code makes its own requests to Anthropic and owns their retries, so Nekko never cuts its request or restarts its process: either could run a tool twice. Measured with Claude Code 2.1.334 behind a dead proxy (connection refused and DNS failure alike): it emits `system/api_retry` ten times over about three minutes (`error: "unknown"`, delays 0.5 s to 40 s), then an assistant message with `is_api_error_message` (`API Error: Connection refused ... (ECONNREFUSED)` or `Can't reach the API server ... (ENOTFOUND)`) and a `result` with `is_error: true`, `terminal_reason: "api_error"`. With the internet cut after a tool had run, the tool ran once, the same retries followed, and the long-lived child stayed alive; a "Continue" message on the same child then finished the task without running the tool again.

- A Claude Agent turn registers with the same monitor (unless the chat is Offline), so the chat gets the `lost` and `restored` notices. If the internet returns while Claude Code is still retrying, it carries on by itself.
- When Claude Code gives up while the probes confirm the loss, its error becomes the connectivity interruption (`stop: "connectivity"`): no queued prompt drains, no title/spec call, and the notice offers Continue. A Claude Code error while the probes see the internet stays an ordinary failure: its text never declares a loss.
- Continue on that interruption does not send the prompt again (Claude Code's session already holds it and every finished tool). It sends a short message asking Claude to carry on without re-running finished tool calls, which is a new request to the provider. Retry after any other failure is unchanged.
- With Automatically resume after internet restoration on when the reply was cut off, the failure is marked `autoContinue` and the chat is continued once when the monitor sees the internet back (within 30 minutes), with a `resuming` notice. It is an unattended turn: on a Claude plan it needs the unattended-runs policy row (Anthropic's approval), else only Continue is offered. Dismiss, a new turn, Stop, archiving, Offline, incognito and turning the setting off all retire it. Settings says that Claude Agent and agent app chats get a new message.

Agent apps over ACP (Codex CLI, OpenCode, Qwen Code and the rest of the catalog) are handled the same way: the turn registers with the monitor, an `error` the app ends the turn with while the probes confirm the loss becomes the connectivity interruption, Continue sends the same carry-on message instead of the prompt, and automatic resume needs the app's unattended rule (`gate_turn`: an app on a consumer plan is refused unless its provider allows unattended runs). Each app has its own retry behaviour, which was not measured: no agent app was installed where this was built. Nekko cannot see which model an app uses, so the Agent apps page has a **Local model** switch on each installed app that can run a chat: on, the app's provider is saved with `acpAgent.localModel: true` and its chats are left out of the monitor (no probes, no notices, no renamed failure), as a Nekko chat on a local model is. Off by default; only a literal `true` counts.

## Online tools

A tool's own request is not a model call, so it is never paused or held. When it fails without a reply (no connection, a timeout, a cut-off reply), the daemon asks whether this computer is offline: the monitor's confirmed state while it runs, otherwise one fresh probe of both endpoints. Only a confirmed loss changes the tool's answer, to "This computer lost its internet connection, so … did not complete. It was not retried; try again once the connection is back." Any other failure, or one with connections switched off in Settings, keeps the tool's own error.

- `fetch_url`: no reply is said as the lost connection; an HTTP error or a page that is not text keeps its own message.
- Cloud pictures and clip starts (OpenRouter, paid): never retried on their own, because the request may have arrived. The lost-connection answer adds that it may still be charged.
- A finished cloud clip's download is already paid for, so a download lost to the connection waits for the internet (probing every five seconds) and runs again, within the hour the clip is waited for. Polling a clip's state already carries on through failures.
- Voice transcription runs on this computer (Apple speech or the local server) and needs no internet.

## Notices and persistence

Affected chats receive one `lost` and one `restored` notice per observed outage, plus `resuming` only immediately before a paid request actually continues. Notices carry unique ids, epoch milliseconds, kind and plain text. Non-incognito command logs receive ISO-timestamped lines; appending a status line never resurrects an idle terminal.

The last 100 notices are stored in `Session.connectivityNotices`, not `messages`. Session-store merge locking retains them across daemon checkpoints. They are not prompts, summaries, compaction input or last-message/stalled-state signals. `session_meta` carries the live notice and does not start a run. The shared renderer shows an accessible, collapsible timestamped history and deduplicates persisted/live copies. Incognito notices are emitted live only; the UI retains them in bounded renderer memory. They are neither transcript nor command-log writes.

After default-off interruption, a bounded observer can report restoration for up to 30 minutes. Stop, archive/delete or a newer turn invalidate it. Observers/waits are process-local, do not survive daemon restart and never authorize a fresh run after restart. Monitoring stops when there are no active turns or pending restoration observers.

## Verification

- Deterministic injected reachability probes/state transitions; debounce/flapping and one loss/restoration pair.
- Remote/local endpoint classification, no probe registration for local inference, and no provider-error-driven state transition.
- Strict settings persistence/default-off behavior, cancellation and setting changes during a wait.
- Real Rust loop with completed tool output, induced loss and restoration: exactly one tool execution and one continued model call.
- Metadata deduplication and checkpoint merge; no transcript pollution or incognito persistence; idle log status preserved.
- Shared-renderer component/event tests and hidden isolated 1280/640px before/after captures with stub bridge, no real provider calls or user data.
- Claude Agent and agent apps: a fake Claude Code and a fake ACP app in the daemon tests check that Continue on a connectivity interruption sends the carry-on message and any other Retry sends the prompt; unit tests cover the restoration hook and the auto-continue conditions. The ten-retry behaviour was observed against the real Claude Code with a local proxy that was stopped, never by disconnecting this computer.
- Online tools: injected probes check that a failed request is said as a lost connection only when a probe confirms it, a confirmed outage needs no extra probe, and a paid-for download waits for the internet within its limit; `nekko-web` tests check that no reply is `Unreachable` and an unusable reply is `Failed`.
- Not yet verified: physical network disconnect, Claude Agent recovery in the packaged app, packaged desktop/native device behavior and actual visual inspection of captured PNGs. No screenshots or logs from user sessions are used.
