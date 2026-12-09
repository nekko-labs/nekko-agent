# Script test ownership

Run `npm run test:scripts -- --list` from a checkout to see the primary owner of every `scripts/**/*.test.mjs`, including new files not yet staged. `npm test` runs the routine lane, desktop Node tests and workspace Vitest. The inventory covers only the first of those test lanes.

| Primary owner | What runs |
| --- | --- |
| `npm run test:scripts` | All script tests by default, including nested files. The perf browser page-selection and occupied-port tests need no browser. Individual POSIX-only fixtures run on Linux CI. |
| `npm run test:browser -w @nekko-agent/desktop` | Desktop's native browser protocol and smoke-entry tests alongside the native build and Electron smoke. |
| `.github/workflows/turn-details-contracts.yml` | The iOS turn diagnostic contract on relevant PRs and main pushes. The workflow also runs the routine shard-contract test. |
| `npm run test:perf-browser` | Manual headless Chromium launch and cleanup. Install Playwright Chromium or set `PERF_BROWSER` to a Chromium binary first. Missing runtime fails this command; the routine suite never launches Chromium for it. |

Add a regular test under `scripts/` without editing `package.json`. If it belongs in another lane, wire the command there, record the exception in `scripts/test-inventory.mjs`, and cover its invocation in `scripts/test-inventory.test.mjs`. An exception is not a reason to silently skip the test.
