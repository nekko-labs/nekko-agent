# 0188: Skills rules of use, removal requests and author data

Status: Accepted by Davide on Philip's behalf, 2026-12-18 — Philip to confirm.
Issue: nekko-labs/nekko-agent#5155.
Spec: [skills-marketplace-cards.md](../../spec/chat/skills-marketplace-cards.md).

## Context

- The Marketplace lists skills from GitHub repositories (Agent Skills: a folder with `SKILL.md`). We do not copy third-party text into the app. A skill is fetched when the person asks and installed as a snapshot (`packages/shared/src/skill-sources.ts`).
- A skill from a repository whose licence reserves all rights is shown as a link only and cannot be installed (Anthropic's document skills: pdf, docx, xlsx).
- Nekko Labs skills are written by us and credited to Nekko Labs (`nekko-labs/vaizer`, `plugins/vaizer/skills/`).
- The daily ranking job (`scripts/skills-ranking.mjs`) has an exclusion list, `EXCLUSIONS` in `scripts/skills-ranking-lib.mjs`, empty until a removal is needed. It is the mechanism for removal requests.
- The Popular online shelf, which held our rewrites of third-party skills, has been removed. The app holds no rewrites of others' work now.

## Decision

1. **Rules of use.** The Marketplace shows one short plain-language line, linked to the full rules page `docs/skills-rules.md` in this repository. The line says that skills are written by their authors, that Nekko does not review them beyond the trust tier, and that a skill can run commands and read files with the person's permissions. It is not a terms-of-use screen. Its wording is reviewed by Philip before release, and by a lawyer if it becomes terms (see open items).
2. **Removal requests.** The repository owner opens an issue in nekko-labs/nekko-agent using the "Skill removal request" template (repository, skill name, reason, proof of ownership, contact). We acknowledge within 2 working days and add the repository to `EXCLUSIONS` within 5 working days. The next daily run then drops it from the Trending ranking. The exclusion does not reach GitHub shelves (a shelf the user added, or a default one); that is a separate question. Installed copies stay on users' machines. The user decides whether to uninstall. Nothing is removed remotely. A note in the Installed list saying the author asked us to stop listing the skill is part of this decision but is not built in this PR.
3. **Author names.** The Marketplace shows the GitHub owner name as plain text. It never loads avatars from GitHub.
4. **Attribution.** The card shows the repository owner. "by X" is added only when the SKILL.md itself names an author, shown as plain text as the author wrote it. Nekko Labs skills keep "Nekko Labs" (`remoteAuthor` in `skill-sources.ts`).
5. **No rewrites of third-party skills.** The app links the original and installs it as its author wrote it. A future change to rewrites needs a new decision.

## Consequences

- The Marketplace gets a rules line and a link (point 1). It is a UI string change, so the click-label list is regenerated and committed.
- The exclusion list has a documented process (point 2): who adds an entry, from which issue, and within 5 working days. No repository is added to it by this decision.
- The removal request template is `.github/ISSUE_TEMPLATE/skill-removal.yml`.
- No change to the install path or to installed skills' snapshots. A removal does not touch installed copies.
- Avatars are not loaded, so the app makes no extra request to fetch them.
- Not built in this PR: the Installed-list note for copies whose author asked for removal; removal from user-added or default GitHub shelves; the "by X" from a SKILL.md's own author (point 4). The card shows the repository owner only. No avatars are loaded anywhere in the Marketplace.

## Open items (not resolved)

- **[LAWYER, OPEN] GDPR, point 2.** Whether keeping the contact and proof-of-ownership details from a removal request, and the note on installed copies, is lawful, and how long they are kept.
- **[LAWYER, OPEN] GDPR, point 3.** Whether a GitHub owner name, when it is a person's name, may be shown and kept in the ranking file (`skills-index.json`).
- **[LAWYER, OPEN] Point 1 wording.** Whether the rules line becomes terms if it is shown to users as terms.
- **[OPEN] Philip to confirm this record.** It was accepted on his behalf by Davide, 2026-12-18.
- None of the lawyer items is marked resolved by this record.

## Notes

- The earlier draft placed `EXCLUSIONS` in `scripts/skills-ranking.mjs`. It lives in `scripts/skills-ranking-lib.mjs`, and the job reads it from there.
