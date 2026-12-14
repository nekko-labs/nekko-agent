# Nekko's official plugins

Nekko Agent reads this folder to show the plugins you can install (#4338). It is read from
`https://raw.githubusercontent.com/nekko-labs/nekko-agent/main/plugins/`.

| Path | What it is |
| --- | --- |
| `index.json` | The catalog: every official plugin and its releases. Each release pins the commit its files are read at, every file's SHA-256 and size, and a hash of them all. Nekko Agent refuses any other bytes. |
| `kill-list.json` | The plugin safety list. A plugin listed here stops on every computer that has it, and can't be installed. |
| `<name>/` | One official plugin each, with its `nekko.json`. Only this folder is installed, so changing one plugin never changes another. |

Only Nekko's own catalog may list `nekko.` plugins, and only from a `nekko-labs` repository.
Community plugins will have their own catalog, in another repository.

## Adding or updating a plugin

A release pins a commit on `main`, and pull requests are squashed when they merge, so a
release takes two pull requests:

1. **The plugin.** Add or change `plugins/<name>/`. Raise `version` in its `nekko.json` for
   any change to a plugin that is already listed: a listed version never gets other bytes.
2. **Its release**, once the first one is on `main`. Print the entry and put it **first** in
   the plugin's `releases` in `index.json` (a new plugin also needs `id`, `source`,
   `description` and `categories`):

   ```sh
   commit=$(git log -1 --format=%H origin/main -- plugins/<name>)
   cargo run -q -p nekko-plugins --example catalog_release -- plugins/<name> "$commit"
   ```

   ```json
   { "id": "nekko.<name>", "source": { "repo": "nekko-labs/nekko-agent", "path": "plugins/<name>" },
     "description": "…", "categories": ["themes"], "releases": [ … ] }
   ```

   Add `"minimumNekko": "<version>"` to a release that needs a newer Nekko Agent, and keep the
   previous release listed below it for older ones.

## Theme colours must be readable

Every theme in `plugins/*/nekko.json` must set all of `paper`, `surface`, `surface2`, `ink`,
`inkSoft`, `inkFaint`, `line` and `accent`, and pass a contrast check (WCAG ratios):

| Colour | On | At least |
| --- | --- | --- |
| `ink`, `inkSoft` | `paper`, `surface`, `surface2` | 4.5:1 |
| `inkFaint` | `paper` | 3:1 |
| `accent` | `paper` | 3:1 |

`cargo test -p nekko-plugins --test official_catalog` runs it on every folder, listed in
`index.json` or not, and says which colour to change. The same code is
`nekko_plugins::contrast`.

Pictures for a theme plugin are made from the real desktop renderer, headless and off-screen:
`node scripts/plugin-theme-shots.cjs plugins/<name>` writes `images/preview.png` and
`images/screenshot-<theme>.png`. Commit them with the plugin.

## What the browse page reads

Beside `id`, `source`, `description`, `categories` and `releases`, an entry may carry these (all
optional; a field Nekko Agent can't read is left out, and the plugin is still listed):

| Field | What it does |
| --- | --- |
| `featured` | `true` puts it in the Featured row of Settings › Plugins (one per category). Only this catalog is honoured; any other catalog's is ignored. |
| `added` | The date it was first listed, ISO 8601 (`2026-12-01`). The Newly added row is sorted by it. |
| `preview` | The picture shown for it in lists: a path inside the plugin's folder. |
| `screenshots` | Up to 8 pictures for the plugin's page, in the same way. |
| `license` | A short licence name, like `MIT`. |
| `homepage` | An `https://` link to the plugin's own page. |

`categories` uses these ids: `themes`, `languages`, `panels`, `skills`, `connectors`, `layouts`.
Another id is kept but isn't shown as a tab.

Pictures are files of the plugin like any other: a png, jpeg or webp of at most 2 MB, listed in
the **newest release's** `files` (so the catalog pins their bytes), and read at the pinned commit.
A picture that isn't listed there is left out. There are no install counts: nothing counts installs.

On every pull request, CI runs `node scripts/check-plugin-catalog.mjs`: each release's files must be
the bytes at its commit, and the safety list must read. `cargo test -p nekko-plugins --test
official_catalog` also reads both with the engine's own reader and checks that a listed plugin's
folder still matches its newest release, so a change without a new version and release fails.

## Taking a plugin down

Add it to `kill-list.json` with a short `reason` (and an `advisoryUrl` if there is one), and set
`generatedAt` to now. Nekko Agent reads the list at start and every 6 hours. A list older than
the one a computer already has is refused, so always move `generatedAt` forward. Removing the
plugin from `index.json` stops new installs; only the safety list stops copies already installed.
Report a harmful plugin privately to the Nekko team rather than in a public issue.
