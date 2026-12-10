---
status: accepted
date: 2026-12-08
---

# 0174. Shared Library files are gated by who opens them, and invites carry the link

Requested by Philip on 2026-12-08 (#4485). Amends [0100](0100-shared-library-files-are-sealed-with-a-key-in-the-link.md). Spec: [Library on Nekko Cloud](../../spec/platform/library-on-nekko-cloud.md#share-2749-4485).

## Context

0100 made a share readable by anyone holding its link: the file is sealed with a key in the link's `#fragment`, and the service hands the sealed bytes to anyone with the id. Philip asked for a Share panel showing who can see a file, with **Only people added**, **Anyone in <org>** or **Anyone with the link**, per-person and link roles (view or edit), emails to the people added, and name suggestions from the org.

## Decision

- **General access is enforced by the service, on top of the key.** Each share has `access` (`people`, `org` or `link`), `link_role` and, for `org`, an `org_id` the owner belongs to. For `people` and `org` the service hands the sealed bytes only to a signed-in account that is the owner, is on the share's people list (by email), or (for `org`) is a member of the org. A restricted link that leaks is still not enough on its own: the holder also needs an admitted account. The key never reaches the service through reads.
- **Roles.** A person's role and the link's role are `viewer` or `editor`. An editor (signed in) may save a new version and see versions, as an edit link could; only the owner changes access, people, or stops sharing.
- **People are addressed by email**, whether or not they have an account yet, and open the file by signing in as that address. The address counts only once the account has proven it (`email_verified`).
- **Invites carry the link.** Send passes the share's own link (and so its key) and the file's name through Nekko Cloud to the mail provider (Resend), which deliver it and store neither. The service refuses any link that is not `https://nekkoagent.com/s/<this share's id>#...`, so it can't be used to mail arbitrary links.
- **Suggestions** come only from the owner's own orgs' members and the people the owner has shared with before.

## Alternatives not taken

- **Wrap the key for each person's sync keys.** Keeps the key from ever passing through the service, but needs every invitee to have an account and registered devices before the email can go, and the website viewer would need their keys. Kept for later if invites should be end to end.
- **mailto: from the app.** Keeps the key off the service, but Philip asked for the app to email people itself.
- **Access by link only (0100 as it was).** Leaked links can't be contained.

## Consequences

- An invite email is as sensitive as the link: whoever reads the mailbox holds the key. For restricted shares they still need the invited account to open it.
- The service now knows who a file is shared with (emails) and when each opened it, but still not its name or content, except the name typed into an invite while it is sent.
- Existing shares keep `access = 'link'`, so their links behave as before.
