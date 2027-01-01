# Browser automation

## Dedicated browser

The desktop `browser` tool opens hidden, sandboxed Electron Chromium windows owned by the current chat, never your personal browser. Each chat has a separate in-memory session and up to eight tabs. Every browser action goes through Nekko's existing approval policy, unless a web task covers it (see below). Explicit visibility shows the owned window without activating it.

Navigate HTTP(S), inspect, click/fill the first match, type, press keys/chords, wait for content, scroll, extract text/links, evaluate page JavaScript, screenshot, manage tabs, read logs and take a snapshot.

A **snapshot** lists what the agent can act on: the page's links, buttons, fields and other interactive elements, one per line, each with a short ref such as `@e3`. The agent can then click `@e3` or fill `@e5` instead of guessing a CSS selector or writing a script to find the field. Pass a CSS selector to snapshot only part of the page. Refs belong to the page as it was; after the page changes, the agent takes a new snapshot. Approved screenshots go to the selected model. Evaluation runs in the page, not the app; pages can see text you enter.

Popups, JavaScript dialogs and device permissions are blocked. Downloads are blocked outside a web task (inside one, see Downloads below). Local file navigation/uploads are blocked. Idle hidden sessions close after ten minutes. Requires a local desktop chat, not web/server/CLI or sandboxed execution.

## Native default (2026-10-17, release verification incomplete)

The default now uses pinned native Rust agent-browser 0.39.1 against Electron's existing Chromium. No extra browser download or global driver. Each adopted tab has a native process and a single-client authenticated loopback CDP relay restricted to its Electron debugger. There is no app-wide remote debugging port and no silent Playwright fallback. Missing native resources produce an explicit error.

The unmodified upstream Windows command daemon is unsafe for this boundary: it accepts unauthenticated TCP commands, and MCP stdio delegates to it. The user selected a maintained patch instead. Its only binary entrypoint uses inherited stdin/stdout, authenticates every command using a random capability delivered on inherited stdin, rejects all argv, clears upstream configuration and denies implicit browser launch and extra entrypoints. The CDP relay's distinct capability is also delivered privately on inherited stdin, not environment/argv.

Build the exact patch with `node scripts/build-agent-browser.mjs` (Rust toolchain and native linker required). Dist/release call this builder and package the native binary, license and pin outside asar. Source/dependency pinning is verified, not bit-identical output across toolchains. Windows x64 has been tested; installer/signing and macOS/Linux/arm64 remain unverified.

## Speed (2026-10-18)

A hidden window that has gone idle renders only about one frame a second, so clicks used to wait about a second and screenshots about two. The browser now keeps the hidden window's frames coming for just the duration of a click or screenshot; the window stays hidden. On a sample signup task (open the page, find the form, fill it, submit, check the result, take a screenshot) a new chat's browser finished in about half a second instead of about three and a third, on Windows. Opening the browser itself takes about 60 ms. A chat that keeps its browser open skips that and reuses the page cache. See [performance history](perf-history.md) and the [benchmark report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/flow-benchmark.md).

## Checks and evidence

- `node --test scripts/agent-browser-native.test.mjs`: native framing/auth/argv/no-listener security.
- `node scripts/agent-browser-native-smoke.mjs [outDir]`: isolated hidden Electron native action/security fixture plus 20 cold-chat and 20 warm-inspect samples. Set `NEKKO_SMOKE_ELECTRON` to a matching owned Electron executable when needed.
- `apps/desktop/src/main/agentNativeRelay.test.ts`: wrong/missing auth, Origin, second-client and owned-target negative checks.
- `apps/desktop/src/main/agentCdpTransport.test.ts`, `agentBrowserActions.test.ts`, `agentBrowser.test.ts`: transport/page/bridge behavior.
- `node scripts/agent-browser-flow-benchmark.mjs [out.json] [--rounds 20] [--launches 12] [--drivers native,native-nowake,playwright]`: whole-task benchmark (navigate, locate, fill, submit, verify, screenshot) through the real bridge in hidden Electron, with first-in-process, fresh-chat and warm-session scenarios, tool calls, retries, reply bytes and startup phase timings. A `-nowake` driver runs without the hidden-frame wake.
- `scripts/agent-browser-benchmark.mjs`: explicit Playwright baseline-only helper; not the production default.
- `scripts/perf/lib/browser.mjs`: existing separate renderer-performance helper, not yet migrated by this task.

Full workspace typecheck/build and all 1362 desktop tests pass. Native fixture covers four wait states, duplicate-selector first match, keyboard submission, extraction, logs/page errors, tabs and popup/dialog/permission/file-navigation boundaries. Matching screenshot dimensions are 1359x873; parent actual-pixel review and public evidence publication are pending. All 956 host tests pass with explicit worktree-owned debug daemon (1 skipped); Rust browser/capture golden parity passes. Alternating benchmarks include native-child memory: cold navigation is slower, warm inspect slightly slower, working-set snapshots lower. This is a trade-off, not a speedup. Unpacked Windows native binary/license/pin hashes match staging; full signed installer and unrelated daemon resource staging remain unverified. See [performance history](perf-history.md), [raw baseline](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/playwright-baseline.json), [initial candidate](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/native-candidate-v2.json), [patch documentation](../vendor/agent-browser/README.md) and [original feasibility](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/agent-browser/feasibility.md).

## Continuing a PR after a reply

A settled chat with an open PR offers **Watch CI and merge when passing** below
reply status. Choose it to request a normal agent continuation that verifies the
PR and arms a durable watch while waiting. **Skip** dismisses the offer without
starting background work. Either answer is remembered for that PR in that chat,
so later replies and watcher wake-ups don't ask again. A registered watcher shows its PR and wake
deadline in chat; detailed watcher history remains in the transcript. This does
not bypass review requirements, approvals, draft blockers or merge protections.

## Web tasks

For work that takes several steps, the agent can declare a web task: what it will do and which sites it will use. You approve the task once, and steps on those sites then run without asking each time.

The app still stops and asks you before a step that:

- **pays** or types a card number, in every mode including YOLO
- **types a password**, in every mode including YOLO
- sends or posts something
- deletes or cancels something
- runs a script in the page
- acts on a site that is not part of the task (agreeing adds the site)

The app decides what a stop is by looking at the page, not the model. If you say no, nothing is done and the agent is told not to try another way. The checks read button labels, field types and the address, in English and Japanese; they catch ordinary cases and cannot promise to catch a page built to disguise a button, so name only sites you trust for a task.

A task ends when the agent closes the browser or after 30 minutes without a browser action.

### Signing in

A web task works in a browser of its own that keeps your sign-ins on this computer, so you sign in to a site once. They are never synced.

- When a site needs you to sign in, the agent asks, then shows you the browser window. **The agent cannot see the window while you have it.** Sign in, then close the window.
- The agent never types your password. If it tries, the app stops and asks you.
- Sites you are signed in to are only reachable from a task. A site outside the task that you are signed in to always asks first, in every mode.
- To sign out, ask the agent: "sign out of fly.io in your browser", or "sign out of everything".

Sites that sign in through a pop-up, and some providers that refuse embedded browsers, do not work yet.

### Downloads

In a web task, `will-download` on the kept profile does not refuse the file. `onKeptDownload` (`agentBrowser.ts`) gives it a path in a private holding folder (made with `mkdtemp`, removed when the bridge closes) and remembers it on the chat. The next reply carries `downloads: [{ id, name, host, bytes }]`, once. A click waits 250 ms for a download to start; an address that is a file fails to open as a page and answers with the download instead of the error.

The engine (`settle_downloads` in `crates/nekko-web/src/browser.rs`) asks through `Approver::approve_download`, then posts `{ tool: 'webTask', op: 'downloadSave', id, dir, name }` until `done` (each request waits up to 20 s), or `downloadDrop`. Only `downloadSave` writes into the chat's folder, to a path that does not exist yet. The daemon's approver reads the `webTaskDownloads` setting and answers for a safe file from a site of the task; everything else asks in every mode.

File names come from the site. Both sides reduce them to a plain name (`download_name` in Rust, `plainFileName` in the bridge), and the engine decides what is safe from the last extension (`safe_download`).

### Prompts as cards

Pause and take over are the person's controls, not tool requests: the chat's `WebTaskStrip` calls `webTask:state` and `webTask:control` on the window shell (`apps/desktop/src/main/index.ts`), which call `taskState` and `taskControl` on the bridge. The HTTP tool bridge has no such request, so the model cannot reach them. A paused or taken-over chat refuses every step with a sentence telling the model to wait.

Every web task prompt goes through `Approver::approve_detailed` (or `approve_download`) with a `detail` value: `{ kind: 'task' | 'stop' | 'download' | 'sign_in', ... }`. The daemon parks it with the approval and sends it as `webTask` on `tool_approval_required` and in `chat:pending`. The renderer checks it with `parseWebTaskAsk` (`packages/shared/src/web-task.ts`); a shape it does not know is ignored and the plain `ApprovalBar` shows. `ApprovalBar` draws `WebTaskCard` when the prompt has a checked `webTask` and the surface passes `onChooseWebTask`.

A no with a reason is `tool:approve` with `{ via: 'this computer', reason }` as its fourth argument. The route drops a reason that is not one of `DECLINE_REASONS` (`crates/nekko-web/src/web_task.rs`), the audit trail keeps it in `by`, and the tool reads it once with `Approver::decline_reason` to tell the model in fixed words.

Evidence: `node scripts/web-task-cards-evidence.cjs` (hidden window, before and after, both themes).

### Settings > Browser

The kept profile lives in the Electron main process, so the panel talks to the window shell, not the engine: `webTask:signedInSites` and `webTask:signOut` (`apps/desktop/src/webTaskBrowser.ts`), handled in `main/index.ts` for the app's own windows only and answered by `signedInSites` and `signOut` on the browser bridge. They are not engine channels and a phone cannot call them.

The never-use list is the `webTaskBlockedSites` setting. The daemon copies it into `ToolContext::web_task_blocked` when a turn starts; `start_task` and the site stop check it with `web_task::blocked_site`.

Evidence: `node scripts/browser-settings-evidence.cjs` (hidden window, both themes; the panel is new, so no before).
