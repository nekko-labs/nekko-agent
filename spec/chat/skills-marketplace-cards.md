---
title: "Skills Marketplace: cards, collections, skill pages and install"
area: chat
---

# Skills Marketplace: cards, collections, skill pages and install

**Status: implemented on desktop (#5151, #5152, #5153, #5154). Phones do not show the Marketplace and are unchanged. Visual evidence is not in this PR (see the PR's Unfinished work).**

**User intent.** The Marketplace should read like the plugin catalog: a grid of cards, each one a skill or a collection (a GitHub repository with several `SKILL.md` folders). A person sees what a skill does and what it installs or runs before installing anything, and can install in one click from the card or the page. "Install from GitHub link" stays, so any repository can still be tried.

**What the grid shows**

- The Marketplace has three sides (2026-12-25, #5876): **Nekko Labs**, our own skills and nothing else, a card for each; **GitHub**, everyone else's; and **Link**. It opens on Nekko Labs.
- One card per skill (the built-in Nekko Labs catalog, skills from a shelf that holds only one, skills installed from a link). The card shows the name, a short description, the author, a trust label (`Nekko Labs`, `Third-party`, or `Link only` when the licence reserves all rights), the stars and the stars gained in the chosen period, and a small workflow graph.
- Under GitHub, **Trending on GitHub** comes first, so there is something to try before searching. Below it, **Yours from GitHub** has the repositories the person added and the skills installed from GitHub: one card per repository with more than one skill (a collection), and for a shelf the person added that is not loaded yet. A collection card names its first skills and the count. An empty loaded shelf is left out; one that could not be read still shows, with a line saying so.
- Trending repositories are cards (2026-12-25, #5879), up to 12: name, owner, description, stars, stars gained and licence. While the history is shorter than the period, the gain says the days it covers ("in 6 days"). A click reads the repository from GitHub and opens its page in the app, with its skills to pick and install; the card says so while it reads, and only the last card clicked opens. "GitHub ↗" on the card opens the browser. If it cannot be read, the cards stay and a message says why. A repository that is already a shelf opens as that shelf.
- A repository's skills are read 12 at a time and listed in its own order. Copies of one skill (the same folder name, as in `.claude/skills/x` and `.agents/skills/x`) are listed once, from a folder that is not hidden when there is one. At most 200 are listed, and the page says when the repository has more.
- **Trending on GitHub** has one period switch (Week, Month, Year) that also sets the gained stars on the cards, and Hide, which stops the ranking download. It is not shown while searching.
- The Marketplace is a page of Plugins › Skills (#5461). A skill or a collection opens in place of the grid and its search. A link with one skill opens that skill; a link with several lists them to pick from.
- The search box filters cards by name, description, author, and a collection's skill names.
- Empty, offline and error states: with nothing to show the grid says so; a shelf that cannot be refreshed keeps its saved copy and says so.

**Card size and click.** Every card in the grid has the same width and height, so a grid of cards stays even whatever the description, workflow or shelf note holds (those are cut to fit). The whole card opens its skill page or collection page; the install and remove buttons in its footer do not. There is no expanded "Details" view on a card: the files and tools are on the skill page.

**Skill page** (opened from a card or from a collection row). Description, trust label, author, licence, stars and gained stars, the install buttons (Nekko Agent, Claude Code, Codex, where detected), the workflow graph with its step labels, the tools the SKILL.md names, the files in its folder with scripts marked, what it runs and whether it refers to the network, and what it tells the agent (the SKILL.md text, cut to a few lines with "Show all"). Installed skills show their saved copy, so the page works offline.

**Collection page.** Its skills with a filter and checkboxes. Pick one, some or all and install them into Nekko Agent, or also to Claude Code or Codex. Opening a row opens that skill's page. Shelf controls (Load for a shelf the person added, Refresh, open on GitHub, remove the shelf) are on the page. A default shelf has no Load: its skills come from the daily skills index, and Refresh re-reads that index.

**What an install does.** Unchanged from before: nothing is overwritten, the copy is saved on the computer, removal is one click, and installed skills keep running offline from their snapshot. A GitHub skill's SKILL.md is read from its repository when it is installed; its text files and scripts are installed with it, and one with scripts is Full access and asks first (#5473).

**Skills whose text is gone** `[implemented 2026-12-23]`. An install from the catalog the app once bundled kept only an id. Where no copy was saved before the catalog went (#5170, #5258), Plugins › Skills › Installed lists it under **Needs installing again**: one of ours comes back in a click from nekko-labs/vaizer, a summary of someone else's skill links to the original, and either can be removed. The empty record goes only once the skill is back.

**Facts come from reading, not running.** The file list and script flags come from the folder listing the daemon already reads (no extra request). The tools and the network hint come from the SKILL.md text: `allowed-tools` in its frontmatter, and any URL or download command in its body. They are shown as facts with no verdict.

**Network and privacy.** Opening the Marketplace makes only the calls it already made (the ranking file and the default shelves' index file, each at most every 6 hours, and a shelf the person added from its cache). A trending repository is read only when the person opens it. A GitHub skill's SKILL.md is read only when the person asks ("Read SKILL.md from GitHub") or installs it. Nothing about the person goes to GitHub.

**Rules and removals** `[rules line and removal process implemented 2026-12-18, decision 0188; legal review open; the "by X" from SKILL.md is not built yet]`: the Marketplace tab shows one muted line saying skills are written by their authors, Nekko does not review them beyond the trust tier, and a skill can run commands and read files with the person's permissions, with a "Rules and removals" link to `docs/skills-rules.md`. A repository owner asks for removal with the "Skill removal request" issue template (`.github/ISSUE_TEMPLATE/skill-removal.yml`); the repository is added to `EXCLUSIONS` within 5 working days (it leaves the daily Trending ranking; GitHub shelves are not yet covered, and the Installed-list note is not built) and installed copies stay on users' machines. Authors are shown as text only (no GitHub avatars); the card shows the repository owner, with "by X" only when the SKILL.md names an author. Lawyer review of the GDPR parts and of the line's wording is still open.

**Acceptance criteria**

- Cards show the three periods; the grid works at desktop widths.
- A collection card expands to its skill list on its page with a filter and checkboxes; one, some or all can be installed together.
- The skill page shows the workflow graph, the instructions cut with "Show all", and the file list with scripts flagged.
- Install works from the card, the page and the link; removal works; the no-overwrite rule still applies.
- Tests cover a folder with scripts and one without (`packages/shared/src/skill-cards.test.ts`).

**Not done or unverified**

- The mockups for the skill page and the card (a.png and d.png in the design set) were not available, so the layout follows the issue text and the collection mockup only. A person should review the look.
- Screenshots and a recording are not attached to this PR (see the PR description).
- Collection cards install through their page, not from the card, so a 50-skill collection is never installed with one click.
- A folder's file list appears only after a shelf has been read again with this version; older saved copies show "Refresh the shelf". A default shelf gets its file lists from the daily skills index.
- The network hint is a text match in the SKILL.md (a URL or a download command), so it can flag a link that is only documentation.
