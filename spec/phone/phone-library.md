---
title: "Phones: Library lists your artifacts, synced through Nekko Cloud (2026-12-07)"
area: phone
status: in-progress
---

# Phones: Library lists your artifacts

`[Specified 2026-12-07 (#4388). iPhone and Android: in progress, see each app's status at the end. Nothing here is released until the status lines say so]` Design: [nekko-designs/phone-library-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-library-design.html). The side panel that opens it: [iPhone](iphone-glass-side-panel.md), [Android](android-glass-side-panel.md). Where the files come from: [Library on Nekko Cloud](../platform/library-on-nekko-cloud.md).

## User intent

Philip, 2026-12-07, reviewing the phones' side panel: "Right now there is a bug where library is showing files, not our artifacts. When a user goes to the artifacts page, it should show synced artifacts through Nekko Cloud. If they don't have Nekko Cloud, we should tell them they either need Nekko Cloud or to set up their own server for artifacts for free."

Library on the desktop is where the things agents make live: documents, pages, designs, diagrams, data, office files and images. On the phones the Library row opened the computer's file browser instead. The file browser is still useful, so it moves to **Files** under Code; Library becomes the artifacts.

## What the user sees

### The list

Library lists every artifact the account's computers have synced through Nekko Cloud, newest change first.

- **A row** is the artifact's thumbnail (the one its computer made; a kind glyph when it has none), its title, and one quiet line: the computer it came from, the chat it came from when there is one, and when it changed. A design's versions read as one design, showing the newest, as on the desktop.
- **Kinds** filter the list from one control at the top (All, Documents, Pages, Designs, Diagrams, Data, Office, Images). Only kinds the list holds are offered, and the control is not shown for a single kind. `[Changed 2026-12-24 (#5709 iPhone, #5710 Android): replaced by Library v2's groups and chips, below.]`
- **Search** matches the title, the chat and the computer.
- **Pull to refresh** asks Nekko Cloud for changes now. The list also follows each sync the phone already runs.
- **Opening one** shows it read-only, full screen, with its title, the computer it came from and Share ([Sharing a file](#sharing-a-file-and-joining-one-5711)):
  - an image opens in the image viewer the chat uses;
  - a document (Markdown or text) opens in the chat's Markdown renderer;
  - a page or a design (HTML) opens in the app's sandboxed preview, the same one agent-linked previews use: its own files only, no network, no access to the app;
  - a diagram opens in the Mermaid viewer;
  - data (CSV, JSON) opens as text, a table where the app already draws tables;
  - an office file opens in the system's own preview (Quick Look on iPhone, the system's open-with on Android).
- **A file over 8 MB** is listed with its thumbnail but its contents are not synced. Opening it says so and names the computer it is on.
- **iPhone loading (#5165, implemented, live account unverified):** Only an unfinished initial sync with no local files shows placeholders. After ten seconds, show sync status access without cancelling the pull. Failed sync with no files offers Try again. Keep local files available and show search only with files. A page promising more without cursor progress fails rather than repeating.
- **Nothing synced yet** (sync is on, the list is empty): "Nothing here yet. What your agents make on a computer with Nekko Cloud sync on shows up here."
- The phone never changes or deletes a synced Library file (a file someone shared with **Can edit** is changed in Nekko Cloud, [Can edit](#can-edit-5727-5733)), uploads one only when the person shares it, and has no Open chat for another device's file in this version.

### Library v2: cards in groups, the welcome and the tour (iPhone #5709, Android #5710)

`[Both phones implemented 2026-12-24; iPhone checked on the CI simulator only, Android on an emulator only]` Design: [nekko-designs/phone-library-tour-and-cards-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-library-tour-and-cards-design-v2.html) (v1 beside it is superseded).

Philip, 2026-12-24, after looking at the iPhone: "I do not see the new library design in iOS yet."

- **Cards in groups.** Files sit as cards (a 160 x 120 picture, the title, and one faint line: when it changed and the computer it came from) in one group per kind: Shared with you first when there is one, then Designs, Documents, Pages, Diagrams, Data, Office, Images, each newest first. Images sit three to a row with their title only. A group's heading shows its count and folds it away.
- **Chips** under the search, one per group, follow the scroll (the group at the top is lit) and a tap brings that group to the top. They replace the kind filter.
- **iPhone header and late pictures (#5971, implemented, not yet released).** The large Library title stays readable above the chips. As cards scroll under the chips they fade into the page, like chat text above the composer. A missing picture can fill in when the computer sends it, without leaving Library. An empty WebKit snapshot gets the same bounded retries as a blank page and a later visit can try again. Preview isolation and file limits are unchanged.
- **Twelve, then a hundred.** Each group builds its first 12 cards. **Show N more** under it says how many come next and how many of the group are built (*12 of 148*), and builds up to 100 more. Search matches the title, the chat and the computer across every file, then groups what it found the same way.
- **What loads, and when.** A card is only text until it is nearly on screen: the lazy grid builds a card's picture as it comes near. The picture is read from storage and decoded off the main thread, at the size the card shows it (just enough pixels to fill it, never the full image), into a cache capped at 40 MB that lets go of the least recently used and empties on a memory warning. Before, each row read its picture on the main thread on every redraw and decoded it at full size.
- **Every card shows its file (iPhone #5926; Android planned, #5927).** A computer only has thumbnails of files someone scrolled past in its own Library, so most files arrive with none, and their cards showed only the kind's icon. A card without a thumbnail now makes its picture from the file already on the phone: a page, design or SVG in the isolated web view (laid out 1440 wide like the desktop's thumbnails; no network, no files, nothing of the app), a document or data as its first page of text, an image as itself, Mermaid by the app's renderer, office files and PDFs by the system. Only a card on screen asks, two pages or diagrams and two of the quicker kinds are made at a time, and one that leaves the screen before its turn gives it up. The picture is kept as a small JPEG in the file's own folder, so it is made once per version and goes with the file, on a new version, a deletion, signing out and forgetting everything. A page that draws nothing, or hasn't loaded in 20 seconds, keeps the icon, as do files over 8 MB that sent no thumbnail and kinds nothing here can draw (Excalidraw, draw.io).
- **The first visit.** The first time Library lists files, a welcome covers it: Nekko puts files away on a bookcase, Kitt turns up and picks one, it opens on a table and they finish it together (about 7.6 s, played once). **Show me around** starts the tour, **Skip** leaves.
- **The tour.** Library is drawn smaller on a tinted page, and Nekko does each step with his paw, then waits. A tap anywhere or **Next** goes on, **Back** goes back, **Skip** (Done on the last step) leaves. Until writing together, cursors and following are on in Nekko Cloud, the tour is steps 1 to 6 and 10: *Your files, grouped by kind* (it scrolls the groups), *Each kind starts with twelve* (it taps Show more), *Tap a card to open it* (the example, *Kyoto weekend*), *Share it from the top corner*, *Add someone, and choose what they can do* (Kitt plays the other person, Can edit), *Send it* (*Not this time, though. It's only an example.*), *That's your Library* (the More menu opens on Watch the tour). The example joins Designs for the tour and leaves with it. Nothing real is opened, shared or sent: the tour's copy of the Library takes no taps, the example is drawn, and the share sheet in it is the example's only.
- **Once, and again on request.** The welcome comes once per install (not over the needs page, an empty list, or a shared link opening). Skip says *The tour is under ••• whenever you want it.*; **Watch the tour** in the page's More menu (•••, beside Nekko Cloud sync) plays it again.
- **Reduce Motion:** the welcome starts finished, and the tour cuts between places (no scrolling animation, the paw does not travel, the example opens with a fade).
- **VoiceOver:** each step's instruction is read out as it starts, and Back, Next and Skip are the only stops (Next carries the instruction as its hint and *3 of 7* as its value).
- **On Android** the same groups, words, order and tour, in Material shapes: Watch the tour sits beside Nekko Cloud sync in the page's overflow menu (•••), *Remove animations* stands in for Reduce Motion (the welcome starts finished, the tour cuts), and TalkBack reads each step as it starts and stops only on Back, Next and Skip. The picture cache is the same 40 MB, least recently used first out, and empties when Android asks for memory back or the synced files are cleared.
- **Not in this change:** tour steps 7 to 9, which came with [writing together](#writing-together-5721-5722). Inviting people and joining came next: [Sharing a file](#sharing-a-file-and-joining-one-5711).

### When Library has nothing to read from

The page says what Library needs, in the words the desktop's Share panel uses (#4739): **Nekko Cloud, or a server of your own.** `[Changed 2026-12-09, iPhone. Android still shows the earlier page, the two ways as equal cards.]` Nekko Cloud leads and your own server follows as a quiet row (design: `nekko-designs/library-cloud-welcome-design.html`):

1. **What Library does, drawn.** An illustration: what agents make (a document, a page, a diagram, an image) leaves a computer, passes over Nekko Cloud, sealed with a small lock, with Nekko peeking over the cloud, and settles on the phone. It plays once on arrival (about 1.8 s, one ease-out curve, Nekko blinks once at the end) and then rests; it never loops. Tapping Nekko makes it smile for a moment. With Reduce Motion everything is in its rested place and only fades in.
2. **Why, in three short points.** "Everything your agents make, on your iPhone", "Documents, pages, designs, diagrams, data and images from every computer.", then: from each computer, as it is made; sealed with keys only your devices hold; kept on this iPhone, to open anywhere.
3. **The one action this account needs**, a full-width button, with at most one faint line under it saying what the state is waiting on:
   - Signed out: **Sign in to Nekko Cloud** opens the app's sign-in (which shows Coming soon and the waitlist to anyone who is not yet invited, [invite-only](../platform/nekko-cloud-invite-only.md)).
   - Signed in, this phone not yet added to sync, waiting for approval, or sync not turned on at a computer: **Open Nekko Cloud sync** opens the app's Nekko Cloud sync page, which already says what to do; the line under names which of the three it is.
   - Signed in on a plan that does not sync, or an account Library sync is not switched on for: see Store rules below.
4. **Run your own server**, "Free and open source", a row under a hairline that opens the Nekko Artifacts server's readme in the browser. `[The phone cannot list artifacts from your own server yet: planned, see Unfinished]`

### Store rules for anything that leads to a paid plan

The phone apps sell nothing and show no price, ever. What they may say about getting a plan depends on the store, and follows the rule each app's Account screen already uses:

- **iPhone, United States storefront:** the page may offer the plan: when the Cloud API answers a free trial (`GET /v1/billing/plans`, `trialDays` above zero) the button reads **Try Nekko Cloud free for N days**, with "Continues at nekkoagent.com" under it, and opens `https://nekkoagent.com/account` in the browser. With no trial answered it reads **See plans at nekkoagent.com**. N is always the API's number, never one written in the app.
- **iPhone, every other storefront, or the storefront unknown:** no offer and no call to buy. The line reads "Library sync is part of a Nekko Cloud plan." with the Account screen's neutral **Manage your account at nekkoagent.com**, drawn as a secondary (wash) button rather than the plum primary.
- **Android:** the same neutral line and **Manage billing** link as its Account screen, with no offer, until Google Play's rules for linking out are settled for the app (the reason is recorded in `AccountScreen.kt`).
- Where the trial itself is taken (email, monthly or yearly, a wallet or a card) is the website's account page, not the phone app. See [plans and billing](../platform/plans-and-billing.md).

## Android pictures without a synced still (#5927)

A visible card in Library or chat can make a still from its offline copy. Android samples raster images, sets a bounded excerpt of text and data on a page, draws static HTML and SVG without page scripts or outside resources, and uses the bundled diagram renderer for Mermaid. The still stays beside the file in private no-backup storage, not in the chat diagram cache or the sync feed. A synced still wins. Replacing or removing the file discards the old picture. Files without a local copy, unreadable files, unsupported binary documents (including Office and PDF) and pages that need scripts may keep the kind icon. Physical-device performance is unverified.

## Separately delivered stills (#6206)

Android and iPhone keep using the existing paged offline sync feed. A `library-preview` can update a thumbnail without writing the file again. It must open under the current key and match a known file and its exact revision. A stale preview cannot replace the current one. File changes reset the preview counter, and old inline thumbnails still work. Unlike the desktop's deferred fetch, the phones keep the small preview bytes offline when they sync. Physical-device performance remains unverified.

### Replaying a phone index (#6232)

Cold restores and ordinary changes still include the pictures on each page, without another round trip. While Library is off, the phone requests only markers for separate previews and backfills from the start when enabled. During a replay from the beginning with saved pictures, a compatible server sends markers. The phone keeps matching pictures and fetches the rest in groups of at most 32 before advancing the cursor. A missing or changed response causes a normal page read from the same position. An interrupted batch leaves this page for the next sync. Old servers can still send inline records. Real-device costs remain unmeasured.

## How it works

- **The records are already on their way to the phone.** Computers upload each Library file as a sealed record in the `library` sync collection. The phone's sync already pulls every collection and, until now, skipped this one.
- **Reading a record.** The phone opens `library` records with the account's sync keys, like chats. Three shapes (`crates/nekko-cloud/src/library.rs` is the source of truth, including how a record's object id is made, which the phone checks so the server cannot swap one file for another):
  - a file: `{ "v": 1, "file": { deviceId, device, path, title, kind, chat, modifiedAt, size }, "data": <base64url>, "thumb": <data URL, optional> }`
  - a file over 8 MB: the same without `data` (thumbnail only)
  - gone from its computer: `{ "v": 1, "deleted": true, "deletedAt", "deviceId", "path" }`
  - Kinds are `doc`, `web`, `design`, `diagram`, `data`, `office`, `image`. Anything else, a version other than 1, a path that is not absolute, or a thumbnail that is not a `data:image/` URL of bounded size is refused, as the engine refuses it.
- **Keeping them.** The phone keeps a small index (what a row shows, and the thumbnail) and each file's bytes as a file in the app's private storage, in a folder the system does not back up. A record's bytes are written to disk as it is read and are never held in memory for the list. A tombstone removes the file and its row. Signing out, forgetting everything synced, and removing the phone from sync remove all of them.
- **First run after the update.** A phone that synced before this version has already passed the `library` records in its pull. Once, it pulls again from the start for this collection only (the same way chat groups and computer reach were backfilled), then never again.
- **When the list shows.** Signed in, this phone holds the sync keys, the account can sync, and the account's `library-cloud` feature is on (`account.features` from `/v1/auth/me`). Anything else shows the page above. With the feature off for an account the phone keeps no Library files and reads none: no trace, as on the desktop.
- **Limits.** A record is at most 16 MiB sealed; larger is refused. `[Changed 2026-12-08 (#4434)]` The 500 MB limit first written here is withdrawn before either phone built it: it could not hold one large file. In this version a phone keeps what it synced. What replaces it is designed in [Large files and 25 GB](../platform/library-on-nekko-cloud.md#large-files-and-25-gb-4434) and not built: contents of large files download when opened, into a cache of 2 GB by default that the system may reclaim, with **Keep on this phone** for files to hold on to.

## Acceptance criteria

- The side panel's Library opens this page, and Files under Code opens the computer's file browser, on both phones.
- With sync on and the feature on, a file synced from a computer appears with its title, kind, computer and thumbnail; a changed file updates in place; a deleted file leaves.
- A record the phone cannot open, of another version, of an unknown kind, with a relative path, or filed under the wrong object id is ignored and never listed.
- A thumbnail-only record lists and says on opening that its contents are on the computer.
- Each of the states without sync shows its own action, and both ways (Nekko Cloud, your own server) are named in every one.
- An iPhone outside the United States storefront, and an Android phone, show no price, no trial offer and no call to buy. A United States iPhone shows the trial line only when the API answers one, with the API's number.
- Signing out removes the Library files and the index from the phone.
- VoiceOver and TalkBack read a row as its title, kind, computer and date; every action is at least 44 pt / 48 dp.

## Privacy and security

- Library files are sealed on the computer and opened only on the phone. Nekko Cloud stores ciphertext; nothing about a file (name, path, chat, contents) is sent anywhere by the phone.
- A page or design is untrusted HTML that an agent wrote. It opens only in the sandboxed preview: no network, no cookies or storage shared with the app, no access to other Library files, no navigation away, and links open only after the app's usual confirmation.
- Files live in app-private storage excluded from device backups, and leave with the account.
- A file leaves the app only when the person chooses it: through the system share sheet, or sealed on the phone with a fresh key for a Nekko Cloud share. The key is kept in the phone's secure storage (the Keychain, or a Keystore-sealed store on Android) and in the link, and is never sent to Nekko Labs in a share request. As on the desktop, sending an invite email hands Nekko Cloud the whole link to put in the email.

## Sharing a file, and joining one (#5711)

`[Both phones implemented 2026-12-24; iPhone checked by NekkoKit tests and the CI simulator only, Android by JVM tests and an emulator only]` Design: [nekko-designs/phone-library-tour-and-cards-design-v2.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-library-tour-and-cards-design-v2.html).

### Sharing

A file's **Share** opens one sheet. It makes the same shares the desktop makes ([Sharing from the app](../platform/library-on-nekko-cloud.md#sharing-from-the-app-4739)), through the same Nekko Cloud calls.

- **The people on it.** Type a name or an email: people from your organizations and people you shared with before are offered, or the address itself once it is whole (*Keep typing the whole address.* and *Nobody by that name yet. Type their email to invite them.* before that). Each person is added as **Can view** and gets access and the invite email together, on **Send invite** (or **Send N invites**). Their row says *Gets an invite by email*, *Not opened yet* or *Opened it*; the role's menu has **Remove**, with **Undo**. It also has **Can view** and **Can edit** for text files ([Can edit](#can-edit-5727-5733)).
- **Who can open it.** *Only people you add* (where every share starts), anyone in one of your organizations, or anyone with the link, who still confirms an email first.
- **Copy link** shares the file if it isn't yet, and gives the same link every time. Opening Share alone uploads nothing.
- **Stop sharing** is the one thing that asks first. The link stops at once, and **Undo** brings it back (Nekko Cloud keeps it 30 days).
- **What it shares** follows the desktop's limits: text up to 1 MB and pictures up to 8 MB, of the kinds the share page can show. Another file says why it can't be shared, and **Send a copy** still hands the file itself to the system share sheet.
- **It follows the file.** When a shared file changes on its computer and syncs to the phone, opening Library or Share sends the new version to the same link.
- **Faces** of up to three people show on the file's card and beside Share, faint until that person opens the file.
- **Signed out,** the sheet is the app's sign-in (*Sign in to share. So people know it's from you.*), and signing in goes straight on to the same file.
- **A plan without sharing:** *Inviting people is part of a Nekko Cloud plan.*, **Manage your account at nekkoagent.com** and **Send a copy instead**. No price and no offer, in every storefront.
- **A send that did not go through** keeps everyone where they were: *Couldn't reach Nekko Cloud. Nothing was sent.* and **Try again** sends the same invite. With no answer it says that instead, and trying again first looks at whether the invite had gone through, so nobody is emailed twice. When the share worked and the email did not, it says to copy the link and send it yourself.

- **On Android** the same sheet, words and rules, as a Material bottom sheet. An image's Share is in the photo viewer's bar. A copied link is marked sensitive, so Android's clipboard preview keeps its key covered.

### Joining

- **On the phone's browser,** an invite's page offers the app before it asks for an address: *Someone shared a file with you*, **Open in Nekko Agent**, and **View on the web** below.
- **Inside the app,** the card over Library asks for the invited address and its emailed code. An address with an account is signed in and the file opens. One without sees *You're invited*: **Create account and open** (with the Terms, the Privacy policy and the age line, as on the web), or **Just open the file**, which remembers the address on this phone for 30 days and makes no account.
- **Already signed in to another account,** joining with a different address never replaces that account, its keys or its chats: only the address is remembered.
- **A file already opened in the browser** arrives with the page's one-use ticket, and needs no second code.
- **Wrong address:** *That address isn't on the list*, **Use another address**. **Signed in as someone it wasn't shared with:** *This account can't open the file*, with the same way on. **Sharing stopped:** *This file is no longer shared*, **Back to Library**.
- **What they get** is a copy to read, kept as Shared with you, which they can change if they were given Can edit.

### Can edit (#5727, #5733)

`[Both phones implemented 2026-12-24; Android by JVM tests and an emulator only, iPhone by NekkoKit tests and the CI simulator only]`

The desktop's [Can edit](../platform/library-on-nekko-cloud.md#can-edit-in-the-app-4678), with the same rules, over the same calls.

- **Giving it.** A person's role menu has **Can view** and **Can edit**; someone not invited yet gets it with their invite, anyone else at once. For an organization or anyone with the link, **Who can open it** has *They can* **View** or **Edit**. Text files only: a picture or a design offers neither.
- **Changing a file.** A shared file you may edit has **Edit** (the pencil) once you are signed in. The file's own text opens in place, Markdown lightly styled. A pause in typing keeps it on the phone; ten quiet seconds, **Done**, Back or leaving the app seal it and send it as the next version. The line under the name says *Sending your changes…*, then *Saved. Everyone with access sees it*. Text over 100,000 bytes is for a computer to edit, and Edit says so.
- **Others' changes** are looked for on opening the file and every 30 seconds while it is open, and go in under the caret. A copy you can only view is looked at once on opening, at most once a minute.
- **The same lines changed twice.** Nothing is sent. The file says so and offers **Keep mine** (theirs stays in the versions for 30 days) or **Use theirs** (with **Undo**).
- **Can edit taken away, or sharing stopped.** Nothing more is sent, the editor closes, and what was typed stays on the phone with **Send a copy**. Removing a file with changes not sent asks first. Opening its link again opens the kept copy, never writes over it.
- **Offline or cut short,** an edit is kept and goes out on the next start or return to the app.
- **Whoever shared it from this phone.** The phone cannot write to the computer the file came from. So once someone saves an edit, the phone keeps the shared version as a copy of its own and shows that, saying that the computer's file hasn't changed. Later changes on the computer are merged into it, and neither is put on top of the other. **Use the computer's file** goes back to it for everyone, with **Undo**. An edit that arrives says so on the page, also with **Undo**, which keeps whatever changed elsewhere since. When both changed the same lines, the phone asks. It looks every minute while Library is on screen, every 30 seconds with that file open.
- **Privacy** is unchanged: merging happens on the phone, and Nekko Cloud holds only sealed versions.
- **One merge.** Phones and desktop are held to the same answers by `scripts/fixtures/text-merge-vectors.json`, written by `scripts/text-merge-vectors.mjs` from the desktop's own code.

### Writing together (#5721, #5722)

People with Can edit write in one shared text file at the same time and see each other's carets: the desktop's [Multiplayer](../platform/library-on-nekko-cloud.md#multiplayer-2751), over the same [protocol](../../docs/library-live-protocol.md). It is behind `library-multiplayer`, off by default. While it is off for the file's owner, Nekko Cloud answers that there is nothing to join, and the page is the ordinary one: no line, no faces, no connection.

- **Joining.** Opening a shared text file joins its room. The line under the name says *Live*, or *Live with Mika, Ren*, and a row of faces shows who else is here. VoiceOver and TalkBack read that line as people come and go, never for each letter.
- **Reading.** The page draws the text as it changes, a few times a second at most. An HTML page is loaded again for each stored version instead.
- **Writing.** **Edit** opens the text as it is written. Others' words come in under your caret without moving it, and not into a word the keyboard is still composing. Each person has one colour on every screen: a line where they are, their selection, and their name for a few seconds after they move. **Undo** and **Redo** take back only your own words.
- **Following.** Tap the face of someone who can edit: the text opens where they are and the page goes where they go, with their colour around it and *Following Mika*, **Stop**. Scrolling by hand or typing stops it. Someone who only views has a faint face and no caret to follow.
- **Saving.** One app in the room stores versions for everyone, 10 seconds after a pause. The ordinary sending of [Can edit](#can-edit-5727-5733) waits meanwhile and takes over when the room ends.
- **Away.** Without a connection typing goes on (*Reconnecting. Your changes are kept here*) and joins in on return. After 30 seconds in the background the phone gives up its seat, and joins again on return. iOS may stop the app sooner; the iPhone then makes a new connection when it comes back. After a minute without a connection the file goes back to ordinary editing and tries the room again each minute.
- **Can edit taken away** stops typing at once. Words already in the room stay; the phone then reads along.
- **A version saved outside the room** is merged in. When it changed the same lines, the room's text is kept and the page says so; the other version is kept for 30 days.
- **Whoever shared the file watches from this phone.** The file belongs to the computer it came from, which the phone can't write to, so its owner reads along here and writes at the computer.
- **Limits.** Text up to 100,000 bytes, as for Can edit. On Android, in a file of more than about 2,000 lines on the phone's screen, words are live but carets and following are not drawn.
- **Privacy.** Words and carets are sealed on the phone with the link's key. Nekko Cloud passes them on and can read neither.
- **The tour** gains steps 7 to 9 for an account that has `library-multiplayer`: *When they open it, you see them here*, *You can both write at once*, *Tap someone to follow along*. Without it the tour is steps 1 to 6 and 10, as before.
- **The text** is Yjs's, rewritten in Kotlin (`LiveText.kt`) and Swift (`LiveText.swift`), because Yjs has no build for either that needs no native code. Tests hold both to updates made by Yjs, and the desktop's Yjs to updates made by each.

### Not yet

- The sharer's name on the card and **Ask for access**: Nekko Cloud tells neither to someone who has not joined. The invited address is not filled in for them either.
- A file shared from the desktop does not know its link on the phone (the key never leaves the computer that made it), so sharing it from the phone makes a second link.
- Reviews on a shared file, which the desktop's panel has.
- An edit made on the phone's shared version does not reach the file on the computer that made it; it is in the share, its versions and the phone.

## Opening a shared link (#4729)

A Nekko Cloud share link opens in the phone's Library, as it does on the desktop ([Opening a shared link in the app](../platform/library-on-nekko-cloud.md#opening-a-shared-link-in-the-app-4720)).

- **The link.** `nekko-agent://library/shared?id=<id>&k=<key>`, from Open in Nekko Agent on the link's page. It is checked as the page checks it (a 22-character id, a 43-character key, both URL-safe base64); anything else is not understood and opens nothing.
- **The move.** The app goes to Library, where a card rises over the page: "Opening “<name>”" (a shared file's name is known once it is unlocked), *Shared with you · from Nekko Cloud*, a bar that fills, and three steps, *Downloading from Nekko Cloud*, *Unlocking on this phone*, *Opening in Library*, each ticked as it finishes and shown for at least 300 ms. The card then fades as the file opens full screen.
- **The fetch.** `GET /v1/s/<id>` as the account signed in to Nekko Cloud on the phone, so a share for certain people opens for someone it admits. Signed out, the request carries no Authorization header: a share anyone with the link may open opens, and only a restricted one asks to sign in. The phone waits for its saved sign-in to be read (after the app lock) before it asks.
- **Unlocking.** On the phone, with the key from the link (format v1, `scripts/fixtures/share-v1-vector.json`). A wrong key or a changed byte is refused. Nekko Labs never sees the key or the contents.
- **Kept.** One copy per share in the app's private storage, in a folder the system does not back up, named only by the share's id; the newest replacing the last. Beside it the app keeps what a row shows and the link's key, which opens only that one share. A copy stays when the phone signs out (it is not the account's file) and goes with **Remove from Library**; opening the link again brings it back.
- **Listed.** A kept copy is one of Library's files, under its kind, newest first by when it was kept, with *Shared with you* where a chat's name would be. Without sync (signed out, or Library not on for the account) the kept copies list under a *Shared with you* heading above what Library needs.
- **Read-only,** unless you were given [Can edit](#can-edit-5727-5733). It opens in the viewer Library already uses for its kind. In place of Share the viewer offers **View on the web** (the link's page) and **Remove from Library**.
- **When it can't open,** the card stays with one way forward: *Sign in to open this file* (the card asks for the address itself, [Joining](#joining), or **View on the web**), *This account can't open the file* (**Use another address**, **View on the web**), *This file is no longer shared*, *This file can't be opened* (the link doesn't match the file), or *Couldn't open the shared file* with Nekko Cloud's own words (**View on the web**). Each has **Close**.
- **Only the newest link counts:** a second link replaces the first one's card. A refusal from the fetch is only that share's answer: it never signs the phone out or drops its other Nekko Cloud connections.
- **Nothing paired yet** (iPhone): Library opens full screen over the welcome screen, with **Done**.
- Both phones check a kept copy for a newer version when it is opened (the desktop's #4728), since Can edit. Not yet on either phone: a share link arriving as an https Universal Link / App Link instead of through the page's button.
- Android: `[implemented 2026-12-11 (PR for #4729); JVM tests for the link, format v1 against the pinned vector and tampered blobs, the fetch with and without a sign-in, each refusal, the flow and the kept-copy index; Compose UI tests on an emulator for the card in each stage and problem, the whole flow against a stand-in Nekko Cloud answering the vector, and the Shared with you list; not yet tried with a real share, a link arriving from a browser, or on a physical phone]` Not built: an image shared with you still opens in the chat's image viewer, whose menu can save or share it.
- iPhone: `[implemented 2026-12-11 (PR #4734); NekkoKit unit tests on Linux (the link, the vector both ways, a changed byte, a wrong key, keeping and listing, every refusal, signed in and signed out requests) and the Library UI tests on the CI simulator against a stand-in Nekko Cloud (the card, the opened page, the Shared with you row, the sign-in and damaged cards); not yet tried with a real share, on a device, or with the link arriving from Safari]` A shared copy opens with no Share; its menu has **View on the web** and **Remove from Library**.

## Unfinished

- Listing artifacts from **your own artifact server** on the phone (today the phone only explains it): needs the server's address and a read token on the phone, and a list call the server does not have yet ([publishing artifacts](../chat/publishing-artifacts.md)).
- Versions and recently deleted (the 30-day history Nekko Cloud keeps), and Open chat for another device's file.
- Android offering the plan in the United States under Google's external links program.

## Status

- iPhone: built, in review (#4388, PR #4444). Checked by CI only: the NekkoKit and NekkoProtocol unit tests (records, every refusal, gate and store rules, sync, backfill, sign-out) and the Library UI tests on the CI simulator (list, kind filter, three viewers, both needs pages, dark, the side panel row) passed on Native iOS run 48032365163. Not run on a device or by a person on a Mac. Not built: the 500 MB cache cap and fetch-on-open (redesigned in #4434), listing from your own artifact server, versions and recently deleted, sharing, Open chat. Data opens as monospaced text, not a table. Design versions list as separate rows. Links in an opened page do nothing instead of asking first.
- iPhone, Library v2 (#5709): `[implemented 2026-12-24; NekkoKit unit tests (groups, Show more, search, the example, the tour's steps and Back/Next, when the welcome comes, the decode size, the capped cache) and the Library UI tests on the CI simulator (cards and chips, Show more, the welcome and every tour step, dark, Skip, Reduce Motion); not tried on a device, by VoiceOver, or with a real account's thumbnails]`
- iPhone, cards that make their own pictures (#5926): `[implemented 2026-12-26; NekkoKit unit tests (which files are drawn and how, a document's first page) and a Library UI test on the simulator over files with no thumbnail; not tried on a device or with a real account's files]`
- Android, Library v2 (#5710): `[implemented 2026-12-24; JVM tests (groups, Show more, search, the example, the tour's steps and Back/Next, when the welcome comes, the decode size, the capped cache) and Compose UI tests on an API 36 emulator (cards and chips, folding, Show more, search, light and dark, the welcome and every tour step, Skip, replay, animations off); not tried on a physical phone, by a person using TalkBack, or with a real account's thumbnails]`
- iPhone, sharing and joining (#5711): `[implemented 2026-12-24; NekkoKit unit tests against an in-memory Nekko Cloud (inviting, removing, who can open it, stopping, each failure, joining with every answer) and the Library UI tests on the CI simulator against a stand-in; no real invite email sent, and not tried on a device, by VoiceOver, or with a real share]`
- Android, sharing and joining (#5711): `[implemented 2026-12-24; JVM tests against an in-memory Nekko Cloud (the iPhone's cases) and Compose UI tests on an API 36 emulator against a stand-in (inviting one and several, who can open it, removing and stopping with Undo, signing in from Share, another kind of file, a plan without sharing, a send that failed, an email that did not go out, a picture, joining as a guest and with an account, the wrong address, a stopped share); no real invite email sent, and not tried on a physical phone, by a person using TalkBack, or with a real share]`
- iPhone, Can edit (#5733): `[implemented 2026-12-24; NekkoKit unit tests against an in-memory Nekko Cloud (Android's cases: an editor and the iPhone that shared the file, both changing it, offline, signed out, a role taken away, a word still being composed, line merging against the desktop's vectors) and the Library UI tests on the CI simulator against a stand-in; not tried on a real iPhone, by a person using VoiceOver, or with a real share]`
- Android, Can edit (#5727): `[implemented 2026-12-24; JVM tests against an in-memory Nekko Cloud (an editor and the phone that shared the file, both changing it, offline, a role taken away, line merging against vectors made by the desktop's own code) and Compose UI tests on an API 36 emulator against a stand-in (typing and Done, an edit arriving while typing, both conflict choices, a role taken away, offline, the owner's Undo and conflict, roles in the Share sheet); not tried on a physical phone, by a person using TalkBack, or with a real share]`
- iPhone, writing together (#5721): `[implemented 2026-12-24, off by default; NekkoKit unit tests (the text against updates Yjs made, the client, the open file and its page against a stand-in room), the client in one room with the desktop's own against the Nekko Cloud service on one computer, and the Library UI tests on the CI simulator with other people's clients in a stand-in room (writing at once, undo, following, viewing, the owner watching, Can edit taken away, a lost connection, tour steps 7 to 10); not tried on the deployed service, on a real iPhone, or by a person using VoiceOver]`
- Android, writing together (#5722): `[implemented 2026-12-24, off by default; JVM tests (the text against updates Yjs made, the client and the open file against a stand-in room), the client in one room with the desktop's own against the Nekko Cloud service on one computer, and Compose UI tests on an API 36 emulator with other people's clients in a stand-in room (writing at once, undo, following, viewing, the owner watching, Can edit taken away, a lost connection, tour steps 7 to 10, and the switch off); not tried on the deployed service, on a physical phone, or by a person using TalkBack]`
- Android: layer built, in review (#4388). Library screen with kind filter (replaced by Library v2's groups), search, pull to refresh, and five viewers (Markdown, sandboxed HTML, Mermaid, CSV table, system open-with). pdf/svg/excalidraw/drawio go to the system viewer. Design versions collapse to one row. TalkBack semantics and 48 dp touch targets. Files in app-private no-backup storage; sign-out clears them. Not built: 500 MB cache cap and fetch-on-open (redesigned in #4434), listing from own artifact server, versions and recently deleted, sharing thumb-only files, Open chat.
- iPhone, Open in Library from a chat (#5181): `[implemented 2026-12-17; simulator tests only]` A chat reply's card for a file Library holds (matched by path, case-insensitive, preferring the chat's computer) offers **Open in Library**, which opens the same viewer as a Library row, and uses the synced thumbnail instead of reading the file. See [rich replies](iphone-markdown-composer-and-rich-replies.md).
- Android, Open in Library from a chat (#5181): `[implemented 2026-12-17, see the phone chat spec]` a card under a chat reply offers **Open in Library** when this phone holds the file (matched by path, case-insensitive, preferring the record of the chat's computer) and shows its synced thumbnail without a relay read; it opens Library's viewer on that record.
