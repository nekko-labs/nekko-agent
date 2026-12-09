---
status: accepted
date: 2026-12-08
---

# 0166. A link to a missing file opens from git as a read-only copy, not by updating the checkout

## Context

A design a helper agent wrote in a git worktree was merged to `origin/main` and the worktree
was removed. The repo's checkout was behind, so the file was in git and in no folder, and
the link ended at "isn't here anymore" (#4465). Philip asked that any link should always
work, "even if we have to spin up the web server".

## Decision

When the folder listings find nothing, the engine's `repo:locate` looks in the repo's other
worktrees and then in git as last fetched (remote default branch, local default branch,
newest other ref), with no network. A file from git is copied, with the files directly in
its folder, into a bounded cache folder in the data directory, and opened from there,
view only, with one line saying where it came from. The existing preview server serves it.

## Alternatives closed off

- **A new server for files in git.** The preview server already serves a folder; the cache
  gives it a folder. A second server would repeat its path and CSP rules.
- **Fast-forwarding the checkout (a "Get latest" action).** The engine has no pull or merge
  call, and a writing git call in a link click, on a repo the person has not opened in Nekko,
  is a larger risk than the gain. The copy opens the file without touching the repo.
- **Fetching first.** Opening a link never uses the network or credentials.
- **Reading blobs into memory and showing text only.** A page needs its sibling files
  (styles, scripts, images) to render, so the folder is copied.
- **Searching on every render for cards.** Cards check listings only; the full chain runs
  when a pane opens the file, so a long chat stays fast.

## Consequences

The bounds are in the spec: 8 MB a file, 200 files and 16 MB a folder, 16 cached copies,
a 12 second search. Subfolders of a design's folder are not copied.
