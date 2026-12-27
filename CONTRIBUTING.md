# Contributing to Nekko Agent

Thanks for your interest! Nekko Agent is an open-source, local-first AI coding & cowork desktop app. Contributions of all sizes are welcome.

## Development setup

Requires Node 22.12+ and a Rust toolchain ([rustup.rs](https://rustup.rs)): `npm run dev` and `npm run build` compile the engine daemon (`nekkod`). The project uses **npm workspaces** (not pnpm/yarn). Some dependencies ask for a newer Node patch line than that; when yours is older, `npm run dev` prints a yellow banner after npm's `EBADENGINE` warnings naming the version to update to. The build still runs.

```bash
git clone https://github.com/nekko-labs/nekko-agent
cd nekko-agent
npm install
npm run dev          # build the Rust daemon and the app, then launch the desktop app
```

On Windows, the dev app runs the Nekko service from one stable path per checkout, so rebuilding does not look like a new program to Windows Firewall. By default nothing listens beyond this computer, so Windows only asks once you turn on a feature that accepts connections from other devices (Relay on this computer, or the API server or Model Server set to the local network). The app says why before Windows asks. If it asks, leave Public networks unchecked and allow Private networks only on a trusted network.

To stop a dev run, press **Enter** or **q** (or Ctrl+C) in its terminal. The app quits the normal way, stopping the engine and any model servers it started; press again to force it, which ends the whole process tree. A run that hasn't exited after 10 seconds is forced too.

While it runs, the terminal's bottom row stays pinned under the logs: what the agents are doing (**Building 2 · Verifying 1**, or **Idle**), a stop in progress, or **No word from the app** if its main process stops answering for 3 seconds (the indicator only moves while the app keeps reporting, so a frozen app shows as frozen). `NEKKO_DEV_STATUS=off npm run dev` turns the line off for a terminal that handles scroll regions badly.

For a separate task worktree, follow the [isolated typecheck bootstrap](docs/runbooks/worktree-typecheck.md). It installs that worktree's dependencies and builds its declarations without borrowing another running checkout's packages. The typecheck-only install does not prepare Electron or native binaries for runtime tests.

## Project layout

| Path | What |
| --- | --- |
| `crates/` | The engine, in Rust: `nekkod` (the daemon every edition starts) and the crates it is built from (providers, the agent loop, tools, context, chats, automation, the model server, the phone relay agent). Tested with `cargo test`. |
| `packages/shared` | Types + IPC contracts (pure, no runtime deps) |
| `packages/profile` | The user's data folder on this machine: where it lives, moving it, older installs' profiles |
| `apps/desktop` | Electron app: `src/main` (Node), `src/preload` (bridge), `src/renderer` (React) |
| `apps/cli` | The `nekko-agent` CLI and MCP server, on a private nekkod or a running app |
| `apps/local-web-ui` | The Local Web UI server: the same React UI over HTTP, in front of nekkod |
| `apps/website` | Static marketing site |

**Rule of thumb:** engine behaviour goes in `crates/` (testable with no app at all); the apps are the UI and the transport in front of nekkod.

## The npm packages

The release workflow publishes these from a stable tag. [npm publishing](docs/signing.md#npm-publishing)
covers it, and the one-time first publish of a new package.

| Package | What | Source |
| --- | --- | --- |
| [`nekko-agent`](https://www.npmjs.com/package/nekko-agent) | The CLI and MCP server | `apps/cli` |
| [`nekko-agent-local-web-ui`](https://www.npmjs.com/package/nekko-agent-local-web-ui) | The Local Web UI server | `apps/local-web-ui` |
| `@nekko-labs/nekkod-*` | The engine for each platform, an optional dependency of both | `crates/nekkod` |

A package's description, keywords and README reach npmjs.com only with the next release.
To inspect the Local Web UI package without publishing it, run `npm run bundle:web` and look in
`apps/local-web-ui/cli-dist/`.

## Before you open a PR

Keep the build green and the suite passing:

```bash
npm run build       # Rust daemon (nekkod), then shared → profile → cli → desktop
npm test            # tests in every workspace (one Vitest run over all of them)
npm run typecheck   # every TypeScript workspace
```

`npm test` runs the root `node --test` scripts, desktop's `test:node`, then a single
`vitest run` whose projects (root `vitest.config.ts`) are the six workspaces. Narrow it
with `npx vitest run --project apps/desktop`, or run one package as before with
`npm test -w @nekko-agent/desktop`. The engine's tests are `cargo test --workspace`.

The CLI's MCP stdio integration also starts a real local `nekkod` in a temporary
profile. `npm run build:web` and the typecheck-only bootstrap do **not** build it.
For a focused CLI test run without launching the app:

```bash
cargo build -p nekkod
npm run build:core
npm run build -w nekko-agent
npm test -w nekko-agent
```

A shared/custom Cargo target is not discovered automatically from a worktree:
set `NEKKOD_PATH` to that target's built `nekkod` (`nekkod.exe` on Windows).
A missing binary fails the integration with these prerequisites, not a skipped
status assertion or a mock engine.

On native Windows Node, the macOS entitlement and Linux/macOS runner-image **execution
fixtures** report explicit POSIX-only skips. They require Bash plus POSIX paths,
permissions and symlinks; a Windows `bash.exe` or WSL launcher is not sufficient.
Portable runner-image source/security assertions and CLI tests still run on Windows.
All execution fixtures remain enabled on Linux/macOS, including the required Linux
CI `npm test` stage. Missing Bash there is a failure, not an automatic skip. To run
these cases locally from Windows, use a separate Linux checkout with Linux Node
inside a configured WSL distribution; do not mix Windows Node with Linux fixtures.
ShellCheck remains an optional local check and runs when installed.

- Add tests in `crates/` for new engine behavior (providers, guardrails, agent loop, context); real-binary tests of the daemon go in `crates/nekkod/tests/daemon`.
- Desktop UI flows: add a step to a journey in `apps/desktop/e2e/` (`npm run test:e2e -w @nekko-agent/desktop`, hidden windows only; see its README) rather than a new one-off script.
- Match the surrounding code style; keep changes focused.
- For provider changes, verify against a real local server: point a provider at it and run a chat through the CLI on this checkout's nekkod (`NEKKOD_PATH=target/debug/nekkod node apps/cli/dist/index.js chat "hi" --new`). A local server may not be on its default port (LM Studio's is 1234, but it can be moved): `lms server status` reports where LM Studio is listening, and `lms ls --json` is the only place it publishes a model's `sizeBytes` (its HTTP API has no size or layer geometry).

## Documentation

The docs at [nekkoagent.com/docs](https://nekkoagent.com/docs) are rendered from Markdown in this repo. `docs/hub/nav.json` lists the pages and the file each comes from. The generated pages are not committed: Vercel builds them on every deploy, so a docs change is just the Markdown edit. When a pull request changes what users see or do, update the page that describes it in the same PR.

To look at the result before it ships, `npm run website` builds the docs and serves the site on `http://127.0.0.1:8080` (set `PORT` to change it), with the same clean URLs as production.

```bash
npm run website
```

Adding, removing or renaming a page in `nav.json` also changes the docs list in `apps/website/llms.txt` and the docs URLs in `apps/website/sitemap.xml`, which are committed. `npm run docs` updates them; if you forget, the **Docs site** workflow does it on your pull request and pushes the result to its branch.

## Commit messages

Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).

## Reporting bugs / requesting features

Use the issue templates. For local-model issues, please include your provider
kind (Ollama / LM Studio / vLLM / cloud), the base URL shape, and the model id.

## Third-party code and assets

Before adding a package, icon, font, model or anything else you did not make, read [the third-party runbook](docs/runbooks/third-party.md).

## License

By contributing, you agree your contributions are licensed under the [MIT License](LICENSE).
