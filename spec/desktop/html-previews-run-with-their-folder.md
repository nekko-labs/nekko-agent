---
title: "HTML previews run with their folder (Library and the file pane)"
area: desktop
---

# HTML previews run with their folder

## Intent

Requested 2026-11-11: "when opening a design in the library, it doesn't load since it's html. We need to support a webserver for these." A design an agent writes is a page plus its own stylesheet, scripts, images and fonts. The preview drew only the page's text, with scripts off and nothing else allowed to load, so most designs opened as unstyled text. A preview should show the design as it would look in a browser, without giving the page the app, the user's sign-ins or the network. Decision: [0085](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0085-html-previews-are-served-with-their-folder.md).

## Interactive on open (implemented in the shared desktop and Local Web UI renderer, not released)

A generated HTML page should work when opened, including when its chat runs on another computer. A glance at a card must not run that page.

- A complete connected-computer output or generated board concept runs from its authorized HTML text alone. The host holds at most 5 MB per copy in the existing bounded preview registry. No path is resolved, no sibling is served, and no internet or editing switch is offered. The frame and response restrict scripts to inline code without an app origin. Closing, stopping and reloading release the old address, even when the host answers late.
- Reload starts over offline. Preview options → Static preview removes the running frame, unlike pausing its animation. Open interactive preview starts it again. A missing, refusing or timed-out host explains why the preview is static. Never enable scripts directly on the static document.
- Shared files and recognized attachments start static and require an explicit choice to run the copy. Incomplete remote copies are not run. Inline examples, cards, Library tile frames and hidden HTML thumbnail captures do not run page scripts. This does not change external website links, native phone viewers or the existing WebRTC limitation below.

## Behavior

- Previewing a `.html`/`.htm` file in Library or the file pane serves it from a local web server together with its folder, and frames that address live. Scripts (including module scripts), linked stylesheets, images, fonts, media and fetches of files in the folder work. A saved edit reloads the frame.
- **Load from internet**, a toggle above the preview, is off for every newly opened file. Off: the page loads only from its own folder (plus `data:`/`blob:`). On: it may also load from `https:` and connect to `https:`/`wss:`; never `http:`, so no other service on the computer is reachable either way. Switching it re-serves the page at a new address and releases the old one.
- What is served: only files under the page's real folder (symlinks resolved; a link that leaves the folder is refused), never a hidden file or folder (`.env`, `.git/…`), never a secret-looking file (keys, `credentials`, `.npmrc`; the phone rule `phoneFilesSecret`), and only web types (HTML, CSS, JS/MJS/JSX/TSX, JSON/source maps, text/Markdown/CSV, images, fonts, MP4/WebM/MP3/WAV/OGG, WASM, glTF). Single files over 50 MB are refused. A directory serves its `index.html`.
- A page saved directly in a disk root or the home folder is not served ("move it into a folder of its own") and falls back to the scriptless preview with that note.
- Each served page has its own unguessable path; up to 128 are kept (32 until 2026-11-23), oldest forgotten first, and a preview releases its page when it closes or switches file. Every reload (a save reaching the disk) serves the page again at a new address, so a page the server let go of comes back instead of a blank frame.
- The frame is `sandbox="allow-scripts allow-forms allow-modals"`: an opaque origin, no popups, no top navigation, no app bridge, no access to the app's cookies or storage. Forms can't submit anywhere (`form-action 'none'`). The page gets in-memory `localStorage`/`sessionStorage` that forget on reload, since real storage is unavailable to an opaque origin.
- Fallback: where the host can't serve the page, or the file is an `.svg`, the existing scriptless preview (with **Open interactive preview** on desktop) shows, with the reason when the server refused.

### Where it runs

- **Desktop:** the main process serves on 127.0.0.1, on a free port chosen at first use, and stops on quit. Only the app's own windows' main frames may ask.
- **Local Web UI:** its server answers the same two calls itself (never forwarded to the engine), behind the same token and origin checks as every API call, and serves on the UI's bind address on a second port (`NEKKO_PREVIEW_PORT` fixes it; otherwise a free one). The URL uses the host name the browser used to open the UI. Not offered when the UI runs through the relay or the page is loaded over `https` (the frame would be unreachable or blocked as mixed content); those keep the scriptless preview.
- The chat's HTML rendering cards are unchanged: still a scriptless picture.

## Privacy and boundaries

An offline preview can't leave its own folder's pages, whether a script or a clicked link asks, since an address can carry data. On desktop the main process stops the navigation (`guardPreviewFrames`); in the Local Web UI the server frames the page inside one whose policy allows only the preview server's own address. A page allowed the internet may leave. `scripts/window-guards-evidence.cjs` checks this in Electron.

The page reads nothing outside its folder and reaches no network until the user allows it for that preview. Its origin is opaque, so even on the Local Web UI's host it can't read the UI's cookies or session token. A Content-Security-Policy does not govern WebRTC, so a script could still open a peer connection while offline; what it could send is limited to its own folder. On a Local Web UI bound beyond loopback, the preview port is reachable on that network too, protected by the unguessable path.

## The design canvas's control script (2026-11-13)

`[implemented, not yet released]` A page served for Library's design canvas (`serveHtmlPreview(path, { controls: true })`) gets one more inline script after the storage stand-in. It answers the frame directly above it, and nothing else, over `postMessage`: asked `probe`, `pause` or `play`, it replies with seven values (running or paused animations, media elements, `requestAnimationFrame` calls so far, whether it is paused, and the page's scroll width and height). Pausing pauses the document's animations and playing media and holds `requestAnimationFrame` callbacks; playing releases them. It reads no cookie, storage, location or content. A page served without `controls` (the file pane, chat cards) is unchanged. Details and the trust reasoning: [Library](library-and-first-visit-guide.md#designs-open-on-a-canvas-with-their-versions), [decision 0091](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0091-the-design-canvas-controls-a-served-design-over-postmessage.md).

## Edit text in a running page (2026-11-14, #2755)

Requested 2026-11-14: every Library file except designs should be editable, HTML pages included, in the code or by selecting an element.

Implemented, not yet released:

- **Edit text** sits beside **Load from internet** on a served page in the file pane, when the file can be edited (not a design opened from Library, not truncated, not an SVG). Switching it on serves the page again, offline, with the editor script, and a line says what to do: "Click text to change it · Enter saves · Esc cancels".
- Hovering a piece of text (an element with no elements inside: a heading, paragraph, list item, button or link label) outlines it with a dashed line. Clicking it makes it editable in place, with a solid outline; the click does nothing else (a link does not follow, a button does not press). Enter or clicking elsewhere saves; Shift+Enter is a new line; Escape puts the old text back.
- The change goes into the file's source as plain text in that element only (escaped, so typed `<` stays text), saved at once and kept as one undo step in **Source**. Formatting, attributes, scripts and the rest of the file are unchanged byte for byte. The page reloads once the save is on disk and stays in Edit text.
- Text the file does not hold as plain text (written by the page's script, inside an element with other tags, or in an element written without its closing tag) is not changed: a note says to change it in Source.
- The served page in the file pane now reloads when a save reaches the disk, not when the editor's text changes, so it never reloads an unsaved or half-written file.
- How and why, and what it does not do: [decision 0099](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0101-library-edits-a-page-by-its-text-and-keeps-designs-view-only.md).

Boundaries: the editor script is a separate `edit` serve option (the canvas's control script is unchanged and never edits). It reads and writes text only and posts only to its own viewer; the app takes a change only from that frame and only while Edit text is on, as four bounded fields (tag, old text, which one, new text; up to 20,000 characters each). The hover and editing outlines are drawn inside the page with a fixed colour, since the page cannot see the app's theme.

Verified in the hidden, isolated `library-html-preview-sandbox.cjs` journey against the real preview server (32 checks: offered for a web page, served offline with the script, hover outline, click to edit, the file gets only that change, the page keeps the edit until the save lands and then reloads with it, still editable, script-written text refused with nothing written, the change in Source with undo) and unit tests for the source patch and the script. Not checked: a real click and typing in a visible window (the journey drives the page's own events), Windows, the Local Web UI in other browsers.

## A design that isn't where its link says (2026-11-23, #3210)

Requested 2026-11-23: "let's fix this for designs to always show." A design opened from a reply's chip by its bare name (`cloud-welcome-walkthrough-design-v3.html`) resolved to the chat folder, where it wasn't; the file pane showed an empty file and the preview "That page no longer exists". The preview server was fine.

- When the file pane's read fails or comes back empty and the file's folder doesn't list it, it looks for the file, folder listings only: first the same place in the repo's main checkout when the path is inside a git worktree (removed after merging); then, for a page, picture or document, a file of the same name in the `nekko-designs/` folder (and one level of its subfolders) of the file's folder and of each project one level inside it (a chat folder is often the parent of many repos). The first hit opens, and a window on the Agent board is pointed at it for good.
- When nothing is found, the pane says "<name> isn't here anymore", why in one line, and the path, instead of an empty editor that could save a new blank file.
- A file that is listed but can't be read (too big, locked) keeps the pane's own behavior; nothing is looked for.

Verified with `locateFile.test.ts` (bare name under a parent of repos, nested designs folder, removed worktree to main checkout and to its designs folder, nothing found, source files never looked up by name). The first hidden-Chromium check (#3211) used a stand-in disk whose read of a missing file threw; the engine (`crates/nekko-workspace/src/files.rs`) answers it with empty content instead, so the pane never looked in the real app. Fixed 2026-11-23 (#3212): an empty read is checked too, and the check was redone against a stand-in that answers like the engine (a missing file reads empty, a missing folder lists empty): on `main` the pane stayed blank; with the change it opens the design from `nekko-agent/nekko-designs/` and repoints the window. Not verified: the packaged app, the Local Web UI.

## Status and verification

Implemented 2026-11-11, not yet released.

- Server: `packages/profile/src/html-preview.test.ts` (real HTTP: folder files, policy with and without internet, hidden/secret/type/escape refusals including raw `..` paths and symlinks, release and the cap, home-folder refusal, doctype-safe storage stand-in).
- Desktop main: `apps/desktop/src/main/htmlPreview.test.ts` (main-frame only, loopback URL, internet only for literal `true`, release, refusals in words).
- Local Web UI: `apps/local-web-ui/src/html-preview.test.ts` (browser host name, IPv6 brackets, own port, release).
- Renderer: `ArtifactPreview.test.tsx` (served frame and toggle when the host can serve, scriptless otherwise; sandbox never has same-origin, popups or top navigation).
- Full-App hidden, isolated Electron journey `apps/desktop/scripts/library-html-preview-sandbox.cjs` (19 checks): a design opened from Library loads its linked stylesheet, external and module scripts, folder image and storage; a remote image is blocked and no request leaves the machine; the origin is opaque and the app document unreachable; `.env` and another local port are refused; **Load from internet** re-serves, releases the old page and lets the `https` image request out; narrow window. The baseline run on the previous code reproduced the bug (stylesheet and image refused, scripts blocked).
- Not verified: the packaged desktop app on macOS/Linux, a real Local Web UI session in a browser, light theme.

## Always served (2026-12-07, Floop #4740)

- The preview server marks a page as newest each time one of its files is fetched, so only pages nobody asks for fall off the 128-page end of the set.
- Two host channels, answered by the desktop main process and the Local Web UI server and never by the engine: `htmlPreview:alive` (is this served page still served) and `htmlPreview:probe` (does a loopback address accept connections; loopback http(s) only, no credentials in the address, nothing sent). The renderer re-serves a page that is gone (chat card, design canvas, file pane preview) and shows a stopped dev server's state; see [live link previews](../chat/live-link-previews.md).
- Tests: `packages/profile/src/html-preview.test.ts` (newest-first, probe refuses non-loopback), `apps/desktop/src/main/htmlPreview.test.ts` and `apps/local-web-ui/src/html-preview.test.ts` (the two channels), `ChatArtifacts.test.tsx` and `previewLiveness.test.ts` (fallback, phases, progress, the restart request).
