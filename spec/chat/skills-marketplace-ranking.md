---
title: "Skills ranking job (stars gained: week, month, year)"
area: chat
---

# Skills ranking job

**Status: planned and implemented in code (`scripts/skills-ranking.mjs`, its tests and `.github/workflows/skills-ranking.yml`); not yet run in production.** The branch `data/skills-index` does not exist until the first scheduled run, and nothing here has been checked against live GitHub. The app side (reading the file in the Marketplace) is a separate change, #5150.

**User intent.** The Marketplace should show the skill collections (GitHub repositories with `SKILL.md` files) that gained the most stars in the last week, the month and the year, and the order should change from day to day. GitHub does not give third parties stars gained over time, and its history endpoint is not verified, so the job takes its own daily snapshot of star counts and works out gains from those snapshots. The year view needs about a year of snapshots before it is a full year; until then each entry says how many days its window really covers.

**How it runs.** A GitHub Actions job runs daily at 04:00 UTC (and on demand). It is concurrency-limited so two runs never overlap, and it is the only job with write access (`contents: write`). It runs `scripts/skills-ranking.mjs`, which:

1. Finds candidates: code search for `filename:SKILL.md` and repository search for `topic:agent-skills`, at most 5 pages each.
2. Reads each candidate's repository metadata and applies the filters below.
3. Checks that the repository is a skill collection with the git trees API (one call, no clone).
4. Writes today's star counts of the repositories that passed into `history.json`, keyed by UTC date. Re-running on the same day replaces that day. Snapshots older than 400 days are dropped.
5. Computes gains and writes the ranking. The job commits only when a file changed; each new day adds a snapshot, so in practice it commits daily.

**Filters** (values in `FILTERS` in `scripts/skills-ranking-lib.mjs`):

| Filter | Value | Why |
| --- | --- | --- |
| Age | created at least 30 days ago | a brand-new repository has no trend yet |
| Stars | at least 20 | a few stars moving is noise |
| Licence | an SPDX licence, not `NOASSERTION` or none | the Marketplace shows and installs the text |
| Archived | excluded | an archived repository no longer changes |
| Exclusions | `EXCLUSIONS` in the lib, empty today | a collection taken down at its author's request |
| Skill collection | a `SKILL.md` inside a folder (not only at the root) | the issue's definition of a collection |

Discovery is capped at 2000 GitHub requests per run (`SKILLS_RANKING_MAX_CALLS` overrides it). A rate-limited response is retried after the reset or `Retry-After`, up to three times, waiting at most 15 minutes each time. If the budget runs out, or no repository passes, the run fails and publishes nothing, so a partial list never replaces a good one.

**Gains.** For each repository in today's snapshot, the base is the latest snapshot on or before (today minus the window) that contains it. If there is none, the base is the oldest snapshot that contains it, and the window is shorter. A repository first seen today gains 0 with `windowDays` 0. Windows: week 7 days, month 30, year 365.

**File contract** (branch `data/skills-index`; the app depends on this exact shape):

- `skills-index.json`: `{"schema": 1, "generatedAt": "<ISO-8601 UTC>", "rankings": {"week": [...], "month": [...], "year": [...]}}`. Each entry is `{"repo", "url", "description", "stars", "gained", "license", "windowDays"}`. `windowDays` is an addition: the real number of days the gain covers, which the app may show when it is shorter than the window. Each ranking is sorted by `gained` desc, then `stars` desc, then `repo` asc, and capped at 50. Keys are sorted, two-space indent, trailing newline.
- `skills-index.json.sha256`: the lowercase hex SHA-256 of the exact bytes of `skills-index.json`, then a newline.
- `skills-shelves.json` (#5255): `{"schema": 1, "generatedAt": ISO, "shelves": [...]}` for the default GitHub shelves listed in `scripts/skill-shelves.json` (the same list as `DEFAULT_SKILL_SOURCES`; a test keeps them in step). Each shelf: `repo`, `label`, `ref` (the branch read), `path`, `stars`, `license` (the repository's SPDX id, when it has one), `stale` (true when the job could not read the shelf this run and kept its previous entry), and `skills`: `id` (the daemon's `gh-<owner>-<repo>-<folder>`, so an installed skill matches), `name`, `description`, `path`, `license` (a folder's own LICENSE file beats the repository's, classified as the daemon does), `blocked` (only when the licence reserves all rights; the daemon's reason text), `files` and `extraFiles`.
- `skills-shelves.json.sha256`: as for `skills-index.json`.
- `history.json`: `{"schema": 1, "snapshots": {"YYYY-MM-DD": {"owner/name": stars}}}`. Not read by the app.

**Default shelves.** The same run reads the default shelves (`skills-shelves.json`) after the ranking, on the same call budget. Per shelf it makes one repository call and one git tree call (API), and raw reads of each SKILL.md and licence file (not API, counted in the same budget). With four shelves that is 8 API calls a day plus the ranking's own. A shelf that fails keeps its previous entry, marked stale, and does not stop the ranking from publishing. The app reads the file on the same terms as the ranking (see the Marketplace spec, Default shelves).

**Privacy and security.** The job reads public repository metadata only. The GitHub token is sent to `api.github.com` only and is used by the job, never by the app. The app reads one public file and no user data goes into the job.

**Not done or unverified**

- The GitHub search and REST limits for a daily run with the Actions token are not measured. The call budget is a guess until a run shows the real number.
- Code search only sees each repository's default branch. Each search stops after 5 pages of 100, so a very large result set is cut short.
- Forks are not filtered out (they are not in the filter list above).
- A repository that becomes eligible late has no history before that day, so its gain covers only the days since then (shown through `windowDays`).
- The `data/skills-index` branch needs a ruleset so only this workflow's bot can write to it. A person has to set that in repository settings.
- Whether the Marketplace shows `windowDays` is for the app change (#5150).
