---
title: Library on Nekko Cloud (sync, share, versions, multiplayer)
area: platform
status: in-progress
---

# Library on Nekko Cloud

Tracking: [#2752](https://github.com/nekko-labs/nekko-agent/issues/2752) with [#2748](https://github.com/nekko-labs/nekko-agent/issues/2748) (sync), [#2749](https://github.com/nekko-labs/nekko-agent/issues/2749) (share), [#2750](https://github.com/nekko-labs/nekko-agent/issues/2750) (versions and 30-day recovery), [#2751](https://github.com/nekko-labs/nekko-agent/issues/2751) (multiplayer). Decision: [0100](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0100-shared-library-files-are-sealed-with-a-key-in-the-link.md).

## Intent

Requested 2026-11-14: with Nekko Cloud on a paid plan, let people (1) sync Library content, (2) share it with others, hosted on Nekko Cloud, (3) keep versions and recover deletes for 30 days, and (4) work on a document together and see each other's cursors, behind a multiplayer mode that is off by default.

## The promise

- Nekko Labs can't read a synced or shared Library file. Synced files are sealed with the account's sync keys, like chats. A shared file is sealed with a key that exists only in its link, after the `#`, which browsers never send to a server.
- `library-cloud` covers sync, sharing and versions. It starts off on a new service and is on in production for all paid accounts as of 2026-12-14 (#4984). The separate `library-multiplayer` switch for editing together remains off.
- Writing needs Pro or Team, including for staff. Synced files, kept revisions, shared files and their versions count toward the plan's storage. Reading, deleting and restoring a deleted share never depend on the plan or the switch.

## Sync (#2748)

Requested again 2026-11-19: "let's enable syncing the library content to nekko cloud. (we need status indicators for syncing state, and backed up state should have a small cloud connected or disconnected icon on the top right."

Implemented behind `library-cloud`, subject to the device's sync settings:

- **What syncs.** Every file Library lists on a computer (documents, pages, designs and each of their versions, diagrams, data, office files, images), up to 8 MB each, is a sealed record in the `library` sync collection, with the same keys, epochs and revision rules as chats. The app tells the engine which files Library lists (`library:sync`, paths, titles, kinds and the chat each came from); the engine reads, seals and uploads them with the chat sync (at once for a new or changed file, otherwise every minute), a request's worth at a time. A file saved again unchanged is noted, not uploaded. A file Library stops listing (a chat archived, a filter) stays synced; a file gone from disk stays while a chat that showed it keeps a copy ([#5952](https://github.com/nekko-labs/nekko-agent/issues/5952)), and is otherwise deleted from Nekko Cloud, which keeps its last revision for 30 days.
- **Files a reply made** are reported by the engine as its turn ends (`made_files.rs`, 2026-12-25), without Library open: what the reply links or names, on disk, of a kind Library lists. Never from an incognito, offline or sync-off chat, a copy of another computer's chat, or a secret file. The title and thumbnail the app gave a file are kept. They are what a chat [opens while its computer is away](../chat/chat-artifact-cards-and-session-local-documents.md#a-file-opens-while-its-computer-is-away).
- **Other computers.** A file from another computer of the account appears in Library with "From <computer name>" where the chat title would be and a down-arrow cloud. It is a read-only copy in the engine's cloud folder, kept beside the other files from the same folder on that computer, so a design's versions still read as one design. It opens view-only (no Open chat), follows each change made there and leaves when it is deleted there.
- **Each file's cloud.** In the top-right corner of every tile's preview (all three preview layouts) and at the end of every row: a check in the success colour when it is backed up; an up arrow while it waits for the next sync or uploads; a slashed cloud when it isn't backed up (sync is off on this computer, larger than 8 MB, unreadable, or the plan's storage is full, the last in the warning colour). The tooltip and screen-reader label say which. A design's cloud speaks for all its versions.
- **The header** gives Library's state as a dot and a word beside the item count, with the detail on hover: Backing up N files, N files waiting to back up, Nekko Cloud storage full, N files not backed up, Backed up, or Not backed up (sync is off here; turn it on in Settings, Nekko Cloud).
- **No trace when it isn't open.** Without a plan that syncs and the switch on for the account, the status carries no `library` part, the app shows no cloud and tells the engine nothing, and the engine keeps no list.
- **Storage full** stops the Library upload for that pass without failing chat sync.

Verified: engine unit tests (record format, refused records, the 8 MB file fitting the 16 MiB cap once sealed, safe copy names, version folders); `crates/nekko-cloud/tests/library_live.rs` against the local service (two computers: the switch hides everything, files sync and a design's versions share a folder, a relative path and an over-8 MB file are refused, the server's copy has no names, paths, chats or contents, a change follows, an unchanged save uploads nothing, a delete removes the copy, Delete everything synced removes the copies); the existing `live`, `attacks`, `delete_account` and `step_up_stays_local` suites; renderer unit tests; and the hidden, isolated `library-sync` journey (17 checks, dark and light, all layouts, narrow). Not checked: two real computers, packaged builds, the Local Web UI in other browsers, files near 8 MB on a slow link, and the iPhone and Android apps: reading these records there is specified in [Phones: Library lists your artifacts](../phone/phone-library.md) (#4388) and not built yet. Files over 8 MB are not split into parts.

### Files by computer (#3144)

`[implemented 2026-11-21; renderer tests and a hidden full-App journey with synthetic synced files]` User intent (Philip): "the library should work the same" as chats from other computers (#3143). Once Library holds a file from another computer, two controls join *Include archived chats*: **Show computer** (on by default) starts each file's line with its computer (*Laptop · Trip planning notes · Nov 21*, this one as *This Mac*, *This PC* or *This computer*), and **Group by Kind / Computer** lists one group per computer (this one first) instead of one per kind; the kind slider still filters within it, and computer groups show every file with no "See all". Both choices are kept on this computer. With the computer named on the line or as the heading, another computer's file names the chat it came from instead of *From Laptop*. A synced copy of another computer's chat is not read for Library files: its files are on that computer and arrive here through Library sync, so they are never listed (or backed up) as this computer's.

## Share (#2749, #4485)

Implemented in Nekko Cloud, on the website ([the link's page](#the-links-page-4485)) and in the desktop app ([Share](../chat/chat-artifact-cards-and-session-local-documents.md#one-link-and-share-on-every-artifact-4738-4739-4485)):

- The app sends a file sealed with a fresh key; the service gives it a random 22-character id and serves the sealed bytes to anyone who asks for that id (`GET /v1/s/:id`, any site may read it). The link's page will decrypt it in the browser with the key from the link.
- The owner lists their shares (`GET /v1/shares`), changes one by revision (a stale write is told the current revision), and stops sharing (`DELETE`): the link answers "no longer shared" at once. A stopped share can be restored for 30 days; `?forever=1` deletes it now.
- An edit link carries a second secret; the service keeps only its SHA-256, and holding it lets someone change the file (paid for by the owner's plan) and see its versions, never delete it or restore it. It ends for good when the owner limits the share to people or an organization, or stops sharing; restoring the share does not bring it back.
- Files up to 10 MB sealed.
- **Who can open it (#4485, [decision 0174](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0174-shares-gate-on-who-not-just-the-link.md)).** Requested 2026-12-08 (Philip): "show the visibility of who can see it, who it's shared with and permissions for the link. anyone, within org, or only people who have access", with invites emailed and name suggestions from the org. Each share has general access: **Only people added**, **Anyone in <org>** (an org the owner is in) or **Anyone with the link** (every share made before #4485), and a role for it, **Can view** or **Can edit**. For the first two, `GET /v1/s/:id` answers `401 sign-in` without an account and `403 no-access` for an account it does not admit; the owner, the people listed (by email, signed in as that address, which the account must have proven) and, for an org share, the org's members are admitted, and a person's first open is recorded. An editor may save a new version and list versions; only the owner changes access (`PUT /v1/shares/:id/access`), the people (`PUT /v1/shares/:id/people`, the whole list, up to 100) or stops sharing. `GET /v1/shares/:id` gives the owner the access, the org and each person's role, name and first open.
- **Invites.** `PUT /v1/shares/:id/people` with `notify` (`link`, `title`, optional `note`) emails each newly added person "<owner> shared “<title>” with you" with the link, through Resend. Only this share’s /s/<id>#... URL on https://nekkoagent.com or https://app.nekkoagent.com is accepted during migration (#5004). The link, key and title pass through and are not stored. An address gets one email a day per share and none once it opted out of our email, an account sends 50 a day, and a web address in the title or note is refused. Everyone is added either way; `emailed` in the answer counts the emails sent. The service keeps a hash of the address and the time for a day to count them.
- **Suggestions.** `GET /v1/shares/suggest?q=` offers up to 8 people whose email or name starts with what was typed, from the owner's orgs and from people the owner shared with before, and lists the owner's orgs for the Anyone in <org> choice.

### Viewing now and Fleet links (#4998)

The owner sees initial avatars in the open file header for active viewers, not a history of everyone invited. Visible browser previews and shared copies open in desktop Library renew a short lease. Restricted viewers are checked against current access, public visitors are anonymous. Only the owner can read the list. Presence is per API process, not collaborative editing. A missing invite endpoint must not be mistaken for a revoked share. The code field draws one box per digit of the code we send, split in the middle (`codeLength` in `GET /v1/auth/config`, six today: 123-456), and grows if a longer code is pasted. Production rollout and a real Fleet round trip are unverified.

### The link's page (#4485)

`[implemented 2026-12-10; unit tests and a headless Chromium run under the site's real headers, against a stand-in for the API; not yet opened against the live service]` Design: frames 7, 8 and 10 of [artifact-sharing-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/artifact-sharing-design-v2.html).

- `nekkoagent.com/s/<id>#k=<key>` opens the file in the browser. The key stays in the fragment, so it reaches no server, and the page has no analytics and sends no referrer.
- **A shared page is someone else's code on our site.** It runs only in `/share-frame`, which its own response header puts in an origin of its own with no network, forms, popups or access to the tab; the page around it frames only our site, so a shared page can't carry typed text out by navigating itself either. A page that loads fonts, scripts or pictures from elsewhere shows without them. Pictures show as pictures; every other file shows as plain text (Markdown included). **Download** saves the file as it was shared.
- **A restricted file** asks the visitor for the email address it was shared with and sends a code, by email only: a Google, GitHub or Apple round trip would come back without the key. A Nekko Cloud account behind that address is simply signed in.
- **Invited, no account yet** (decision 0177, requested 2026-12-11): after the code, the page asks "You're invited" and offers **Create account and open** first (a free account for that address, past the waitlist, with "By creating an account you agree to the Terms and Privacy policy, and confirm you are 16 or older" under the button and the versions recorded) or **Just open the file** (no account is made and the sign-in the code made is deleted; the browser is remembered, below). An address the file wasn't shared with gets neither. `[implemented 2026-12-11; API tests, page tests and a headless Chromium run against a stand-in for the API and Supabase; not yet tried against the live service or with a real invite email]` Design: frames 11 and 12 of [artifact-sharing-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/artifact-sharing-design-v2.html).
- It says plainly when a link is cut short, the key doesn't fit, the account isn't admitted, the file is no longer shared, or Nekko Cloud can't be reached.
- Planned: the sharer's name on the page.

### Open in Nekko Agent or View on the web (#4719)

`[implemented 2026-12-11; page unit tests and a headless Chromium run (light, dark, 390px) under the site's real headers against a stand-in for the API, with recordings of the motion; not yet opened against the live service or with the app installed]` Design: [share-link-open-or-view-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/share-link-open-or-view-design.html).

User intent (Philip, 2026-12-11): "add in a new ability to be able to view the files on the web version as well. there should be another button to view on the web instead", with animations for checking the link, the security check and opening the app, a smooth move into Library and a loader while the file loads.

- **The page shows its checks.** On arrival a short checklist: *Checking the link* (the id and key are read from the address), *Security check* (the sealed file is fetched and opened in the browser; AES-GCM refuses a changed byte or the wrong key, so a tick means it is the file that was shared, untouched), then *Verified*. Each step shows for at least 350ms, so a fast link still reads as checked.
- **Then the visitor chooses, every time.** A card names the file, its kind and size, says "Verified and encrypted end to end", and offers **Open in Nekko Agent** first, **View on the web** under it, and a quiet **Download**. The page never picks for them.
- **Open in Nekko Agent** hands the app `nekko-agent://library/shared?id=<id>&k=<key>`: the key goes from this browser to the app on this computer, and to no server. The page shows "Opening Nekko Agent…" with waves leaving the mark. When the tab loses focus within 4 seconds it says **Sent to Nekko Agent** (never "Opened": a browser does not say whether the app took the link); otherwise **Didn't open?** offers View on the web, Download Nekko Agent and Try again. View on the web stays one click away in each state.
- **View on the web** fades the card out and the viewer in, with a skeleton and a progress line until the file has drawn (the sandboxed frame says when it has; a picture when it has decoded), then the file fades in. The bar then carries **Download** and **Open in app**.
- **A free link** (`nekkoagent.com/open#path=`) gets the same motion: a moment of checking, then the handoff, Sent or Didn't open. The file is only on the computer that made it, so there is nothing to view on the web; the page says to share it from Nekko Agent for that.
- Reduced motion keeps only the fades: no turning ring, waves or shimmer.
- What the app does with the link is [Opening a shared link in the app](#opening-a-shared-link-in-the-app-4720).

## Versions and 30-day recovery (#2750)

Implemented in Nekko Cloud (not yet in the app):

- **Shares:** every change keeps the replaced version for 30 days. The owner (or an edit link) lists versions and opens one; the owner can go back to one, which becomes the newest version while the current one is kept.
- **Synced Library files:** each replaced revision of a `library` record is kept for 30 days (`GET /v1/sync/history/library/:objectId`, and each revision's sealed bytes). A delete is a sealed tombstone revision, so a deleted file comes back by restoring the revision before it, which a device re-seals as a new revision. Chats keep no history.
- A purge every six hours removes revisions and versions replaced more than 30 days ago and shares stopped more than 30 days ago, and frees their storage. "Delete everything synced" also removes kept revisions; deleting the account removes shares too.

### Link previews and the first screen

`[implemented 2026-12-24; page tests and a headless Chromium run under the site's real headers]` Requested 2026-12-24 (Philip): rich links for share links in Discord, matching code boxes, a spinner in the pressed button, "enter your email to proceed", and a page that can be used in the web view.

- **Every share link has the same card** in Discord, Slack, iMessage and the like: Nekko, "Someone shared a file with you" and "Encrypted end to end" (`apps/website/og/share.jpg`, drawn by `scripts/make-og-cards.mjs`). It never names the file or shows a picture of it: those are sealed, the key is in the fragment, and neither this site nor a chat app can read them. Showing a file's own title and picture would mean the owner publishing them, so it can only be a choice they make per share. `[planned]`
- **The first screen asks only "Enter your email to proceed"**, in the same words whether or not we know the address. Saying "sign in" or "sign up" before the code is typed would tell anyone who has an account.
- **The web view opens in View**, so the page's own buttons, links and scrolling work. Point, Highlight, Draw and Comment take the pointer only once picked.
- The pressed button's label gives way to a Gentleface spinner while it waits.

### Remembering who opened a link (#5645)

`[implemented 2026-12-24; API and page tests and a headless Chromium run against a stand-in for the API; needs the API deployed]` Requested 2026-12-24 (Philip): "when I open the link a second time, it doesn't remember that I logged in previously", and "sign up if we don't have that email, or sign in if it's recognized".

- After the code, the browser keeps a **visitor token** in local storage for 30 days (`share_visitors`, only its SHA-256 on the service). Opening any shared file that address may open then needs no code. The page says "Opened as <email>" with **Use another email**, which drops the token on both sides.
- **It is never an account session.** It reads shared files as a viewer and adds review marks; it can't sync, share, change a file or reach the account, and an account session is never written to the browser. Each open checks again who the file is for, so removing someone or stopping the share takes effect at once.
- It ends after 30 days, on Use another email, when the account uses Sign out everywhere else, and when the account closes. Expired ones are deleted by the six-hourly purge.
- Whether an address is known is said only after its code, never on the first screen.
- A self-hosted service keeps Just open the file as a one-time look.

### Hosted reviews (#5003)

The desktop Share action opens permissions, with Allow feedback off by default. Owners can launch the same review page. Hosted public links ask visitors for their email, then the code. Someone we know (an account, or a guest who has given a name before) goes straight to the file. Someone new signs up on the next step: a name, saved with the email for next time, and one line saying reviewers see the name and not the email. **Sign up and open** never subscribes, nor does Enter; only **Sign up and email me product updates** does (#5294). No guest form for self-hosted public links. Invited and Fleet-only files still check access.

When enabled, authenticated web reviewers see cursors and can highlight, draw and leave comments with a server-assigned author. Only the browser can open the encrypted feedback. Marks belong to the displayed revision and never change the source. Live pointers expire and are not saved. No co-editing. Native review overlays and production rollout are not verified.

## Multiplayer (#2751)

People with Can edit work on one text at the same time and see each other's carets. It is behind `library-multiplayer`, off by default, and follows the share's **owner**: on for the team, a team member can try it with anyone they share with.

- `[implemented; protocol tests; not deployed]` **Nekko Cloud**: a room per shared file over WebSocket that passes on sealed edits and cursor places it can't read. The service decides who may write. Removing someone, making them a viewer or stopping the share takes effect before the owner's change answers. With the switch off nothing connects and no answer mentions it.
- `[implemented; tested with the service]` **The apps' client** (`packages/shared/src/live-share.ts`): Yjs text, sealing, reconnecting, and merging what was typed while away.
- `[implemented; checked with two and three apps against the service on one computer; not checked on the deployed service]` **The desktop editor**: a shared text file open under **Source** shows who is here, everyone's carets and their selections. Undo takes back only your own words. Typing goes on while the connection is down and joins in on return. Your file on disk follows the shared text, and one app at a time stores versions, so a session is not a pile of them. Losing Can edit stops typing at once and keeps the file. Without the switch, or for any other kind of file, editing works as it did.
- `[implemented; checked in a browser against the service on one computer; not checked on the deployed service]` **The shared file's web page** follows a text file as it is written, with names and carets, and has nowhere to type. A file with **Allow feedback** on shows the saved version, because marks belong to one.
- `[implemented; checked on an emulator, and its client with the desktop's against the service on one computer; not checked on the deployed service]` **Android** ([#5722](https://github.com/nekko-labs/nekko-agent/issues/5722)): writing together, carets, and following someone. See [Phones: Writing together](../phone/phone-library.md#writing-together-5721-5722).
- `[implemented; checked on the CI simulator against a stand-in room, and its client with the desktop's against the service on one computer; not checked on the deployed service]` **iPhone** ([#5721](https://github.com/nekko-labs/nekko-agent/issues/5721)): the same as Android.
- Not live: pages under **Preview**, designs, pictures and other files that aren't text. Rooms live in one API process, so a second one would need a shared bus first.

The wire format, sealing, limits and what the service can and can't see are in [Live editing protocol](../../docs/library-live-protocol.md). Phones build from that page and its test vector.

## Privacy and security

- The service stores ciphertext, sizes, revisions and times. It never receives a share's key or an edit link's secret in a form it keeps (the secret is checked against its SHA-256 when presented).
- Share ids are 128-bit random. Anyone holding a link to an Anyone-with-the-link share can read the file until the owner stops sharing; anyone holding an edit link can change it while the share stays open to its link. A restricted share also needs an admitted, signed-in account.
- The service knows the emails a file is shared with and when each first opened it, never its name or content, except the name and link inside an invite while it is sent (decision 0174).
- While people edit together, the service also sees who is connected, their role, and the time, size and kind of each sealed frame. It can't read the text or where anyone's caret is. Rooms are kept in memory only.
- Public reads carry no cookies or account, are not cached, and are rate-limited with the sync routes.

## Independent preview delivery (#6203)

API contract, ahead of the client rollout. A `library-preview` is a separately sealed, replaceable still under the Library file's opaque object id. The service learns the association, not a name, path, picture or key. The file and preview have independent revision counters. A preview-only push uses `fileRevision` for the current parent and the ordinary sync checks, key epoch, quota and change cursor. A successful file rewrite (including deletion) drops its old preview. No preview history or new file revision is created on a preview change. An older inline thumbnail or an oversized file's thumbnail-only record still works.

A device requesting `/v1/sync/pull` with `previews=defer` gets only the id, revision, key id, collection and sequence for each preview. A `POST /v1/sync/previews` with `objectIds` reads up to 32 matching stills in that account, never originals. A sealed preview is at most 16 KiB. Clients that do not opt in still receive ordinary sync records. The service does not generate thumbnails. Live deployment and device interoperability are not verified by the API tests.

## Late and missing previews (#6191)

Desktop sends previews as they become available while Library sync is on. A finished capture must not miss the first report and a cache miss must not erase a previously reported picture for the same revision. Use a small WebP still (at most 240 pixels on the long edge and 12,000 data URL characters), batched inside the existing sealed records. The server sees no image or name. No extra file fetch, account or storage service is required. A new thumbnail can cause a new sealed file revision, not a separate plaintext upload.

On another computer a visible tile without a picture can use the **already synced copy** for supported file types. Never read a remote original, treat a thumbnail-only record as a copy, or report the copy back as local. Keep previews offline. Unsupported files keep their type icon. Verified with isolated Electron and synthetic records: five synced copies gained pictures, and a delayed local image reached the bridge as a compact WebP. Live multi-device delivery remains unverified.

## Original thumbnail delivery in synced Library records (#3044, superseded on desktop by #6191)

Requested 2026-11-19 (depends on #3043).

Each sealed Library record also carries a small thumbnail (PNG or WebP, at most ~200 KB), so another computer's Library shows the file's visual before the full file is opened or even copied.

- **Push side.** Before calling `library:sync`, the desktop renderer looks up the file's thumbnail from the disk cache (`library-thumbs/`) using the same revision token that `LibraryFileThumbnail` uses. If a thumbnail is in the cache it is included in the `librarySync` files payload. The engine appends it to the sealed record plaintext as a `"thumb"` field (base64url). A change in the thumbnail alone triggers a new sealed record (tracked via `thumbnail_digest` in `LibrarySynced`).
- **Files over 8 MB** still get a thumbnail record when one is available. A `thumb-only` record (no `"data"` field, just file metadata and `"thumb"`) is pushed for the same object ID and collection. The server stores ciphertext only.
- **Pull side.** When the engine opens a Library record from another computer, it stores the thumbnail in `RemoteFile.thumbnail_data`. The `library.remote` status includes `thumbnailData` for each file and `thumbOnly: true` for over-8-MB files. Thumb-only files appear in Library with the original path (read-only, no local copy) and the synced thumbnail.
- **Renderer.** `ArtifactsView` builds a `remoteThumbs` map from `library.remote` and passes `thumbnailData` from it to `LibraryFileThumbnail` for every remote row. `LibraryFileThumbnail` accepts an optional `thumbnailData` prop: when provided it is used directly (skipping the disk lookup), so remote files show their thumbnail immediately on status update.

Verified: 3 new Rust unit tests (file record carries thumbnail through, thumb-only record round-trips, non-data-URL thumbnails from app are refused); renderer TypeScript tests pass clean.

## Large files and 25 GB (#4434)

`[Planned 2026-12-08. Designed, not built: nothing below is in the app or the service yet. The limits that apply today are the ones above: 8 MB a file, Pro 5 GB, Enterprise 20 GB]` Design: [the report](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/reports/library-large-files-design-2026-12-08.md), screens in [nekko-designs/library-large-files-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/library-large-files-design.html). Decision: [0162](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0162-large-library-files-are-sealed-in-chunks-and-stored-outside-the-database.md) (proposed).

### User intent

Philip, 2026-12-08: "let's up the storage cap. total library on paid can be 25gb. individual items can be up to 2gb. consider what technical design changes we need for the api to support this and the UX for showing progress bars, caching downloads, and chunking uploads, and processing on the backend thumbnails and previews."

Agents now make video, sound, large images and data files. With an 8 MB limit most of them never leave the computer that made them, and every other device shows a thumbnail and nothing more.

### What changes for people

- **25 GB on a paid plan, 2 GB a file.** A file over 2 GB is listed and stays on its computer, and says so.
- **Videos and Audio** join Library's kinds, and Data takes the large data files agents write.
- **A big file shows up everywhere in seconds**, with its thumbnail and a preview, and says "Uploading from <computer>" until its contents arrive.
- **Uploads show how far they are**, survive a restart, sleep or a dropped connection, and continue from where they stopped. The file's cloud is a ring that fills; the header gives the total and opens a short list with Pause, Resume and Cancel.
- **Other computers stop copying everything.** Files up to 32 MB copy as today. A larger one is **On Nekko Cloud** until it is opened or kept on purpose (**Keep on this computer**); opened large files are a cache with a limit (10 GB), cleared from the Storage page.
- **Phones fetch a large file when it is opened**, with a bar, Pause, and a question first on mobile data above 100 MB. What a phone has downloaded is a cache (2 GB by default) the system may reclaim; **Keep on this phone** holds a file outside it.
- **Storage full** says what stopped. A file's own older versions are dropped before a new version of it is refused, and the Storage page offers **Clear older versions** with the size.

### How it works

- **The record becomes a manifest.** It stays `"v": 1`. A file too big to travel inline leaves `data` out and adds `content` (the sealed file's id, a key made for that one upload, size, chunk size, digest), and optionally `preview`. A build that does not know `content` lists it as the thumbnail-only record it already understands.
- **The file is sealed in 4 MiB chunks**, each checked and opened by itself, so it streams in both directions and resumes anywhere.
- **Sealed files live in object storage**, not the database. They upload in parts and download by range through short-lived links the service signs. No file bytes pass through the API.
- **The owning computer makes the thumbnail and the preview** and uploads them before the file. Nekko Cloud never processes a file's contents: it holds no key that opens one.

### Acceptance criteria

- A 2 GB file made on one computer can be opened on a second computer and on both phones, byte for byte, and neither device nor the service ever holds it whole in memory.
- An upload or download interrupted at any point (quit, sleep, network lost, link expired) continues without sending or fetching a finished part again.
- A chunk that is changed, moved, repeated, taken from another file, or missing from the end is refused, and the file is never shown as complete.
- The service refuses a file over the limit and an upload that would pass the plan's storage before any bytes are sent, and two computers uploading at once cannot pass the limit together.
- A build from before this change lists a large file with its thumbnail and never fails on it.
- Deleting a file, the 30-day purge, "Delete everything synced" and closing the account each remove the sealed files they should, and storage figures follow.
- Progress is announced to screen readers as a value, not only drawn.

### Privacy and security

- The service additionally learns each sealed file's padded size, which opaque record it hangs from, and when its parts arrived. Never a name, kind, path, chat, contents, thumbnail, preview or key.
- A signed link opens one sealed file for minutes and serves ciphertext.
- A storage vendor becomes a subprocessor holding sealed customer data. The subprocessors page, the privacy policy and the DPA change before this is turned on for anyone.
- Sharing by link keeps its 10 MB limit: a large file reaches only the owner's own devices.

### Unfinished

Built so far: only the sealed-file format in `crates/nekko-sync`, pinned by vectors and used by nothing yet (#4435). Everything else is unbuilt. Order of work and the questions still open (storage vendor, the Enterprise number, storage region, smaller copies of videos, the default limits) are in the report.

## Sharing from the app (#4739)

The [Share panel](../chat/chat-artifact-cards-and-session-local-documents.md) checks for a refreshed plan and switch before showing a restriction. Only Free sees plans. Pro and Team can share with named people, their organization or anyone with the link. A new share defaults to named people only. Opening the panel does not publish a new file. Copy link or Send uploads a sealed copy; Stop sharing revokes access.

### Opening a shared link in the app (#4720)

Hosted viewing (#5285) needs no Pro plan. Desktop uses its signed-in identity first. For hosted public files a signed-out visitor verifies email in the browser, sees Terms and Privacy, then returns to Library with a one-use, one-minute read ticket for that file. No account session is transferred. Opening again after expiry needs fresh permission. The viewer offers a Library copy and a way to start creating after opening. Only verified guests who explicitly choose product updates enter the newsletter audience; suppression and unsubscribe still apply. Cross-device sign-in is not covered; the phones accept the ticket (#5711).

`[implemented 2026-12-11; unit tests for the link, the open flow, the kept copy and the card, and a hidden capture of the card in each state plus a recording of the flow against a stand-in Nekko Cloud; not yet tried with a real share, a packaged build, or the link arriving from a browser]` Design: frames 9-11 of [share-link-open-or-view-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/share-link-open-or-view-design.html).

- **The link.** `nekko-agent://library/shared?id=<id>&k=<key>`, from Open in Nekko Agent on [the link's page](#open-in-nekko-agent-or-view-on-the-web-4719). It is checked like the page checks it (a 22-character id, a 43-character key) and anything else is the usual "did not understand that link".
- **The move.** The window comes forward (every app link does) and goes to Library, where a card rises over the list: "Opening “<name>”", *Shared with you · from Nekko Cloud*, a bar that fills, and three steps: *Downloading from Nekko Cloud*, *Unlocking on this computer*, *Opening in Library*, each ticked as it finishes and shown for at least 300ms. The card then fades as the file opens full screen.
- **Your own share** (this computer made it) skips the download: "Your file on this computer", *Opening in Library*, and the original file opens.
- **Anyone else's** is fetched as the account signed in to Nekko Cloud on this computer, so a share for certain people or an organization opens for someone it admits. On self-hosted servers, signed out, the app reads it without an account (#4727): a share anyone with the link may open opens, the same as on the web, and only a restricted one asks to sign in. Without a sign-in the engine sends no Authorization header, and only for `GET /v1/s/<id>`; everything else on the proxy still needs one. It is unlocked in the app with the key from the link (a changed byte or the wrong key is refused), and a copy is kept in the app's data, `shared-with-you/<share id>/<name>`, one copy per share, the newest replacing the last. That copy is what Library opens. Nekko Labs still never sees the key or the contents.
- **When it can't open,** the card stays with one way forward: *Sign in to open this file* (a share for certain people, signed out: "Only certain people can open this one", **Sign in**, **View on the web**), *This account can't open the file* (**View on the web**), *This file is no longer shared*, *This file can't be opened* (the link doesn't match the file), or Nekko Cloud's own words when it can't be reached. The Local Web UI can't keep a copy and says to open the link in the desktop app or on the web.
- Library lists the kept copy as Shared with you, read-only, and checks it for newer versions: see [Shared with you in Library](#shared-with-you-in-library-4728).
- **On the phones** the same link opens in the phone's Library, with the same card and words: see [Phones: Opening a shared link](../phone/phone-library.md#opening-a-shared-link-4729) (#4729; the iPhone and Android since 2026-12-11). On a phone's browser, an invite for certain people offers the app before it asks for an address, with **View on the web** below; both phones join inside the app and share files themselves ([Sharing a file, and joining one](../phone/phone-library.md#sharing-a-file-and-joining-one-5711), #5711).

### Shared with you in Library (#4728)

`[implemented 2026-12-11; unit tests for the kept manifest, the list, the check for a newer version and the entries, and a hidden capture of Library against a stand-in Nekko Cloud; not yet tried with a real share]`

- **Listed.** Each copy kept when a link opened is one of Library's files, under its kind like any other, newest first by when it was kept. Where a chat's name would be it says *Shared with you*. It is never backed up by Library sync (it is not this computer's file) and has no cloud badge.
- **Kept with it.** Beside the copy, `shared-with-you/<share id>/.share.json` holds the link's key and the version the copy is (Nekko Cloud's `revision`). The key opens only that one share, whose unlocked bytes already sit beside it. A copy kept before this has no manifest and is not listed until its link opens again.
- **Read-only, unless you were given [Can edit](#can-edit-in-the-app-4678).** Opened, the header shows a *Shared with you* pill where the path would be, the file pane is view-only, and **Open file**, **Share**, **Copy link** and the right-click menu are gone: the file changes only where it was shared from. In their place: **View on the web** (the share link) and **Remove from Library** (forgets the copy; the link opens it again).
- **Newer versions.** Each time a copy is opened, Library asks Nekko Cloud for the share (at most once a minute per share) and the line beside the pill says what it found: *Checking for a newer version…*, *Up to date*, *Updated to the newest version* (the newer version is unlocked and kept, under its new name if it has one, and the open file follows it), *No longer shared. This is the last version you opened* (the copy stays), *Sign in as someone it was shared with to get newer versions*, or *Couldn't check for a newer version*.
- Not yet: a check that runs without opening the copy. The phones list a kept copy as Shared with you, read-only, but do not check it for a newer version yet (#4729).

### Can edit in the app (#4678)

`[implemented 2026-12-24 on desktop; unit tests with an owner's and an editor's app against one stand-in Nekko Cloud, and a hidden capture of every state; not yet tried with two real accounts]`

- **Who.** Someone given Can edit by name, or signed in on a link or organization share that says Can edit. The app learns it from the `role` in `GET /v1/s/<id>`, which on a share open to anyone with the link now also answers `editor` to the owner and to people added with Can edit. Text only: Markdown, plain text, CSV, JSON, code, web pages. Pictures and designs stay view-only.
- **Saving.** The open file says *Can edit*. What you type is kept in this computer's copy as you pause, then sealed and sent as the share's next version after 10 quiet seconds, on Ctrl+S or when the file closes. The header says *Sending your changes…*, then *Saved. Everyone with access sees it*. An edit made offline or cut short is kept and goes out on the next start, return to the app or reconnect.
- **Two people at once.** Edits are merged by line over the version both started from (Nekko Cloud keeps it 30 days). If both changed the same lines nothing is sent: the file says so and offers **Keep mine** (theirs stays in the versions) or **Use theirs** (with Undo).
- **Losing Can edit** sends nothing more. The last changes stay on that computer and the file says so.
- **The owner's file takes an editor's version**, within a minute while the app is in view, on returning to it, or before the owner's own next save, which used to go on top. A file unchanged here takes it as it is, with Undo; one changed here is merged; where both changed the same lines the owner's stay and the editor's whole version is saved beside it as `<name> (shared edit <time>)`. An open file updates in place, under what is being typed. Line endings follow the owner's file.
- **Privacy** is unchanged: merging happens on the two computers, and Nekko Cloud only ever holds sealed versions.
- **Not covered.** A replaced picture is not written back to the owner's file (it stays as a version). An app from before this still saves on top. [The phones](../phone/phone-library.md#can-edit-5727-5733) can edit them too.

## Status

- Implemented and tested against PGlite (`apps/nekko-agent-api`, `src/shares.ts`, migration `0017`, `shares.test.ts`): both switches, share create, read, list, change, stop, restore, delete for good, versions and going back, edit links, storage limits, Library revision history, the 30-day purge.
- Syncing Library files (#2748): implemented in the engine and the desktop app, see Sync above.
- Thumbnails in synced records (#3044): implemented; see Thumbnails section above.
- Share in Library and the web viewer are implemented. Production invite redemption requires the API from #4709. A live end-to-end invitation remains unverified. The versions and recently deleted lists remain separate work. Editing together has its service and client; see Multiplayer above for what is left.
