---
title: "Send feedback from every app (2026-10-24)"
area: platform
---

# Send feedback from every app

Issues: [#1004](https://github.com/nekko-labs/nekko-agent/issues/1004), [#1725](https://github.com/nekko-labs/nekko-agent/issues/1725) (the desktop form below).

## Intent

Anyone using Nekko Agent, on any device, can tell Nekko Labs something is broken or missing in a few seconds, the way that suits them. One **Send feedback** button opens one sheet with three routes:

1. **Copy for an agent.** One button copies a ready-made prompt for the person's own coding agent (Claude Code, Codex, Nekko Agent itself). The prompt asks the agent to interview them, search existing issues for a duplicate, draft a title and description, and file the issue on `nekko-labs/nekko-agent` only after they approve, leaving out anything personal. The sheet shows the text before it is copied.
2. **Quick note.** A text box (up to 4,000 characters) that sends straight to Nekko Labs through Nekko Cloud. An **Include app info** switch, off by default, adds what the sheet lists: app, version, OS and its version, and CPU type.
3. **Open GitHub issues.** A link to <https://github.com/nekko-labs/nekko-agent/issues/new/choose>, which offers the bug report and feature request forms.

## The desktop and Local Web UI form (2026-11-05)

The sheet on desktop, the Local Web UI and Docker is one form that opens up as it is used, styled like the Scheduled Tasks editor. iPhone, iPad and Android keep the three-section sheet above.

- **Always there:** the choice of **Good** or **Needs improvement** (nothing preselected) and the contributing line linking to `CONTRIBUTING.md`. Nothing else shows until a choice is made.
- **After choosing Needs improvement:** Summary, Description, optional contact details, Include app info (its switch at the far right), **Other ways** (collapsed, with the agent prompt, the GitHub issue forms and the email line as separate options inside one border) and Send.
- **After choosing Good:** Summary, Description, optional contact details, **Give us a GitHub star!** (**Thanks for the Star!** once GitHub shows the connected account starring, here and in Settings, with no star button), the email line and Send. Both kinds offer optional contact details.
- **The email line:** plain text, "Email us at feedback@nekkoagent.com". A Copy button appears on hovering the address, or on keyboard focus.
- **Good and app info:** Praise rarely needs app info, so it is not offered, and a switch left on before changing to Good sends nothing. Text typed before changing the choice stays.
- **Screenshots: hidden (2026-11, #2287).** `SCREENSHOTS_ENABLED = false` in `FeedbackSheet.tsx` removes the section from the form, and pasting or dropping an image attaches nothing, so every note is sent without screenshots. The code (`FeedbackScreenshots.tsx`) is kept, and setting the flag to `true` brings back the behaviour below, offered under Needs improvement only.
- **Screenshots, when enabled:** optional, by drop, paste or the file picker. Up to 3, each up to 5 MB, so at most 15 MB a note. PNG, JPG and JPEG only, proven by the file's first bytes as well as its extension (`feedbackScreenshotProblem`). A refused file says why, in view, and the rest are kept. Each added screenshot shows a thumbnail; one that can't be drawn shows a picture icon instead of a broken image, and stays on the note. The sheet warns that screenshots can show names, chats or file paths.
- **Required:** the choice, Summary (up to 120 characters) and Description. Send names the first thing missing, and pressing it with something missing shows each problem and moves focus to the first.
- **The note's text is unchanged on the wire.** The form joins everything into `message`, as `Needs improvement: <summary>`, a blank line, then the description (`feedbackNote` in `packages/shared/src/feedback.ts`). The 4,000 limit therefore covers the whole note, and the count under the description shows the whole note from the start.
- **Wording stays positive:** "Needs improvement" and "needs work", never "broken" or a thumbs down. Good has a star-eyed Nekko and Needs improvement a wrench.
- **Sent:** the form gives way to "Your feedback was sent successfully" with a check beside it, a line that depends on the choice, and the contributing line. It has no buttons of its own: the X or Escape closes it.
- **Keyboard:** focus starts on the first choice and arrow keys change it. Enter in Summary moves to Description. Ctrl+Enter (⌘+Enter on a Mac) sends, and the sheet does not advertise it. Tab stays inside the sheet.
- **Closing:** there is no Cancel. Escape, the X and clicking outside ask before discarding anything typed; a choice on its own is not a draft.

## Where the button is

- **Desktop, Local Web UI and Docker** (one renderer, `FeedbackSheet.tsx`): a Send feedback button at the bottom of the left rail, a **Send feedback** command in the command palette, a button on the About page, Help → Send Feedback… on macOS, Send feedback… in the tray menu (the way in on Windows and Linux without the rail), and the `nekko-agent://feedback` link. It works whether or not anyone is signed in to Nekko Cloud. In the Local Web UI and Docker, `nekkod` runs on the server, so the OS fields describe the server, not the browser's machine.
- **iPhone and iPad** (native SwiftUI, `apps/ios`): **Send feedback** at the bottom of the computer menu on the Chats screen (the same menu in the iPad sidebar), and Settings → About → Send feedback.
- **Android** (native Compose, `apps/android`): Settings → Feedback → Send feedback, a bottom sheet.
- The Expo app has been removed; the native apps are the supported phone clients.

## The copied prompt

The same text on every app (`packages/shared/src/feedback.ts` is the reference; the Swift and Kotlin copies match it), ending with one line of app info, for example `App: Nekko Agent 1.4.0 (desktop, macOS 15.1, arm64)`. That line carries the same non-identifying fields as the quick note's app info.

## The quick note's wire contract

`POST https://nekko-agent-api.fly.dev/v1/feedback` (desktop: through `nekkod`, `cloud:feedback`, which honours `NEKKO_CLOUD_URL`; phones: direct).

```json
{ "message": "The model picker forgets my choice", "app": { "app": "ios", "version": "1.4.0", "os": "iOS", "osVersion": "18.1", "arch": "arm64" } }
```

- `message`: trimmed, 1-4,000 characters (code points).
- `app`: present only when the switch is on. `app` is one of `desktop`, `web`, `ios`, `android`; `version` and `os` are required, `osVersion` and `arch` optional; every value is 1-32 characters (`arch` 16) of letters, digits, space and `._+-`. Any other key is dropped; a value outside these rules fails the whole note.
- `[added 2026-12-04; unit-tested, not yet seen against the deployed endpoint]` `app.supportCode`: the install's support code (`7F3A9-0C21B`, five hex digits, a dash, five more), present only while that install's usage and crash reports are on ([opt-in-usage-and-crash-reports.md](opt-in-usage-and-crash-reports.md)). It is the same random id those reports carry as `anonymous_id`, so the team can find the errors behind a note. `nekkod` adds it to `feedback:info` itself; the sheet shows it under the app info line when the switch is on, and says the code is included. A malformed code is dropped, not refused. Never in the copied agent prompt or `appInfoLine`, which can end up in a public GitHub issue. A Nekko Cloud from before this drops it like any unknown key.
- `[added 2026-12-20; API-tested against PGlite, not yet seen against the deployed endpoint]` `source` and `feature`: where the note came from, each a fixed word from the app's source (`^[a-z][a-z0-9_]{0,39}$`): `source` is the place in the app (`feedback_sheet`, `next_up`, `automations`, `connectors`), `feature` the feature it is about (`todos`, `connector_request`; absent from the general sheet). Desktop passes them as `feedback:send`'s fourth argument (`FeedbackOrigin`); `nekkod` forwards only well-formed words and Nekko Cloud checks again, dropping (not refusing) anything else. Stored in `feedback.source` and `feedback.feature` (migration `0039`), shown on the team dashboard's feedback list and detail.
- `[added 2026-12-20; API-tested against PGlite]` `details`: `{ kind?, rating?, reasons? }`, part of the same `FeedbackOrigin` argument. `kind` is `good` or `improve`, `rating` `up` or `down`, `reasons` up to 10 words of the same shape as `source`. `nekkod` and Nekko Cloud keep only those keys and well-formed values, dropping the rest; nothing left stores null. Stored as `feedback.details` (jsonb, migration `0039`) and returned by the team dashboard's feedback list and detail. A Nekko Cloud from before this ignores them like any unknown key.
- Answers: `202 {"ok":true}`; `400 {"error":"bad-feedback"}` (also when the body has a `screenshots` key, so images are never dropped silently); `429 {"error":"rate-limited"}` after 10 notes per IP per hour.

### With screenshots

Unused while the desktop form hides screenshots (see above); the route and `nekkod`'s forwarding stay in place for when they return.

`POST /v1/feedback/screenshots`, the same body plus `screenshots`. `nekkod` sends here only when a note has screenshots. A separate route means a Nekko Cloud from before screenshots answers 404, and `nekkod` turns that into an error ("Nekko Cloud can't take screenshots yet") rather than a note that arrives without its images.

```json
{ "message": "Needs improvement: …", "screenshots": [{ "type": "image/png", "data": "<base64>" }] }
```

- The renderer passes `{ name, type, data }` to `feedback:send` as its third argument. `nekkod` forwards only `type` and `data` (the file name never leaves the machine), refuses more than 3, a type other than `image/png` or `image/jpeg`, and `data` that isn't base64 of at most 5 MB, and gives the upload 5 minutes instead of the usual 60 seconds.
- Nekko Cloud checks again (`apps/nekko-agent-api/src/screenshots.ts`), since the app's checks run on the sender's machine. The file must be a whole image of the type it claims: a PNG with every chunk's CRC right, IHDR first, IEND last with nothing after it, and image data that inflates to exactly the size IHDR gives; a JPEG with SOI, segments that fit, a frame header, at least one scan with data, and EOI. A file with a valid header but corrupt contents is refused. JPEG pixel data is not decoded, so a JPEG whose scan bytes are garbage but well-formed still passes. At most 40 megapixels.
- **Metadata is stripped before storing.** A PNG keeps only the chunks that draw it (IHDR, PLTE, IDAT, IEND, tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, pHYs, cICP): text, `eXIf`, `tIME` and private chunks go. A JPEG loses EXIF, XMP, IPTC, comments and every APPn segment except JFIF, the ICC profile and Adobe's colour transform, and anything after EOI (a phone's extra images). EXIF orientation goes with EXIF, so a rotated phone photo may arrive sideways.
- Abuse limits: the body may be about 20 MB; the note counts against the same 10 per IP per hour, plus at most 3 notes with screenshots per IP per hour, and at most 2 uploads at once (the machine has 256 MB). These run before the body is read, so a refused upload costs no memory.
- Answers: `202 {"ok":true,"screenshots":<n>}`; `400 {"error":"bad-feedback"}` for a malformed note or list; `400 {"error":"bad-screenshot","index":<i>}` for a file that isn't a real image (nothing is stored); `413` over the body limit; `429 {"error":"rate-limited"}`; `503 {"error":"busy"}` when 2 uploads are already running.
- Storage: `feedback_screenshots` (migration `0013`): `feedback_id`, `position`, `type` and the cleaned bytes, in the same Postgres as the note and in the same transaction. No file name. Deleted with the note, and on their own 90 days after the note arrived (`purgeFeedbackScreenshots`, every 6 hours); the note itself stays.

## Privacy boundary

- No account, token, device id, device name or model, locale, IP, chat content or file path is automatically sent or stored (the support code is not a device id: it is the random usage-reports id, which changes each time reports are turned on, and goes only inside the app info a person switched on), apart from what a person includes in their note or chosen screenshots. Optional name and email are sent only when typed into those fields, as part of the note, for feedback follow-up only (no marketing/signup). The request is unauthenticated even when someone is signed in.
- Notes, optional contact details, and screenshots may identify their sender. When screenshots are enabled, the sheet says so beside the picker. Nekko Cloud strips image metadata, such as location in a phone photo, before storing a screenshot, never stores its file name, and deletes it after 90 days.
- The server does not request-log the route, keeps rate-limit counts in memory only, and stores each note with only the day it arrived (`feedback` table: `message`, `app_info`, `received_on`; screenshots hang off the note and add no time or sender), so a note can't be lined up with account activity by time.
- People are told what app info contains before they switch it on.

## Acceptance

- The button is reachable on every app listed above without signing in.
- Copy for an agent puts the exact prompt on the clipboard and confirms it.
- Send is disabled for an empty note, keeps the text on failure, and shows a thank-you on success; a 429 says to try later.
- With the switch off, the request has no `app` key.
- On desktop and the Local Web UI, the fields and Send appear only after a choice, Good never sends app info, and a note over 4,000 characters can't be sent and says by how much.

## Status

- Nekko Cloud `POST /v1/feedback` and the `feedback` table: implemented 2026-10-24, tested against PGlite; not yet deployed to Fly.
- Desktop and Local Web UI sheet: implemented 2026-10-24. `nekkod` serves `feedback:info` and `feedback:send` (`crates/nekkod/src/feedback.rs`) and builds the app info itself, so the renderer can't add a field. Unit tested (Rust: field allow-list, body, a 429 against a local server; renderer: the three routes, app info off by default, Send disabled when empty) and captured in headless Chromium with a synthetic bridge. Not yet run in a packaged app or against the deployed endpoint.

- Desktop and Local Web UI form: implemented 2026-11-05 (#1725). Unit tested, and the real component driven by keyboard and mouse in headless Edge with a synthetic bridge. Not yet run in a packaged app or against the deployed endpoint.

- iPhone and iPad sheet: in progress (see #1004).

- Android sheet: in progress (see #1004).

- Screenshots on desktop and the Local Web UI: implemented 2026-11-06 (#1860) end to end: the form, `nekkod` forwarding them to `POST /v1/feedback/screenshots`, and Nekko Cloud checking, stripping and storing them. Tested: the API against PGlite with real PNG and JPEG bytes (metadata removed, a corrupt file refused with nothing stored, the per-IP limit, 90-day retention); Rust unit tests for the forwarding and the 404 and bad-screenshot errors. Not run against the deployed API, which needs a `fly deploy` before the app ships (until then the app shows "Nekko Cloud can't take screenshots yet" and stores nothing). The privacy policy page does not mention screenshots or their 90 days yet.

- Screenshots hidden on desktop and the Local Web UI (#2287): the form no longer offers them and every note goes to `POST /v1/feedback` without images. The `nekkod` and Nekko Cloud sides above are unchanged.

- Not built: reading the notes anywhere but the database, an integrated reply inbox (optional typed email now permits manual follow-up), log attachments, screenshots on the phone apps.

## "Like this feature?" (2026-12-19)

`[implemented 2026-12-19: Next up's tabs and System automations; renderer-tested and checked in a hidden renderer]`

**User intent (Philip):** "our first feedback option on the bottom right of each for 'like this feature?' with a thumbs up or down. when pressed a nice animation, and then a follow up of easy checkboxes for why they might like it (easy to use, looks nice, optional text box feedback). they can close it or send. give a thanks for your feedback! response."

- `FeatureFeedback` (`components/FeatureFeedback.tsx`): a quiet line in a feature's bottom-right corner, "Like this feature?" with a thumb up and a thumb down (pressed state in `--accent`). Shown under each Next up tab (brief, list, What I did, to-dos, notes) and at the foot of Automations > System automations.
- **Pressed:** the thumb pops (scale and a small tilt, 420 ms spring); a thumb up also throws six `--accent` dots out. Then a card rises in below the line (220 ms, `--ease-out`): a thumb up asks "Glad you like it. What works for you?" with Easy to use, Looks nice, Saves me time; a thumb down asks "Sorry about that. What isn't working?" with Hard to use, Doesn't look right, Not useful to me. Then "Anything else? (optional)", **Close** and **Send**. Reduced motion keeps only fades.
- **Close** keeps the thumb; **Send** also sends a quick note through `feedback:send` (kind Good or Needs improvement, summary "<feature>: <ticked reasons>", the note as the description, no app info). Either way the line says "Thanks for your feedback!" with a tick drawn in, for 2.6 s, then goes back to the question with the thumb still pressed, so it can be changed.
- The thumb is kept per feature on this computer (`nekko.featureFeedback.v1`). Usage reports get `feature_rated` (spec/platform/opt-in-usage-and-crash-reports.md): the feature, where it was rated (`source`), the thumb, the ticked reasons' ids and whether a note was written, never the note.

### Gone once sent, and Send needs usage reports (2026-12-20)

`[implemented 2026-12-20; renderer-tested]`

**User intent (Philip):** "when feedback around a specific feature is sent, let's hide this. when a user gives feedback, but doesn't have analytics turned on, we should ask them if we enable it to send in their feedback (or ... note that sending needs to enable analytics as tiny subtext before the send button). also make sure that our analytics and feedback table data can specify which feature and source the feedback is from."

- **Hidden after Send:** once a note is sent, "Thanks for your feedback!" shows for 2.6 s, then the line fades out (240 ms) and is not shown again for that feature on this computer (`nekko.featureFeedback.sent.v1`). Close sends no note, so after Close the line comes back as before and the thumb can still be changed.
- **Send turns on usage reports:** while usage reports are off, the card shows one small line above Close and Send: "Sending turns on usage reports. What's in them", the link opening Settings > Help improve Nekko Agent. Send then turns reports on (`telemetryChoice(true)`: a new install id and the current terms, as the Settings switch does) before sending the note, so the thumb and reasons are counted. With reports on, the line is not shown. Close never turns them on, and with reports off it records nothing.
- **Which feature and where:** every quick note says where it came from (see `source` and `feature` in the wire contract below): `next_up` or `automations` with the feature id (`todos`, `what_i_did`, `system_automations`...) from this widget, `connectors` / `connector_request` from Connectors > Don't see yours?, and `feedback_sheet` from the Send feedback sheet. `feature_rated` carries the same `source`.
- **The answers in their own column (Philip, 2026-12-20: "give the feedback details into a separate column"):** each note also carries `details`, the structured answers that were otherwise only inside the message text: the sheet's choice (`kind`: `good`, `improve`), the widget's thumb (`rating`: `up`, `down`) and the ids of the boxes ticked (`reasons`: `easy`, `looks`, `not_useful`; a connector request's needs, `tasks`, `write`). The message itself is unchanged.
- **Phones:** iOS and Android have no "Like this feature?" yet and send no `source` or `feature`; their notes are stored with both empty.

## Optional contact and GitHub support (#2342)

Implemented for desktop/shared Local Web UI renderer; native iOS/Android unchanged. Name (up to 200 characters) and email (up to 320) are independent and optional, and stay in the draft on failure. (They started blank and were never prefilled until #3322, below.) Entered email must be valid or cleared. The disclosure says “We don’t spam” and no mailing-list signup. Contact-only edits participate in discard confirmation. Contact labels and text append to the existing message and count toward the same 4,000 code-point limit; blank fields add nothing. The wire/schema/cloud deployment is unchanged.

Good feedback (including its success state) and the new first Settings group, **Help out the Nekko Team**, share one GitHub support control. Settings also moves the existing usage-report opt-in into that group, without changing its value or behavior.

The Rust daemon owns `support:starStatus` / `support:star`. It uses only an explicitly connected GitHub connector token, not environment variables, gh credentials or a cloud login. It calls GET /user then GET /user/starred/nekko-labs/nekko-agent; only an explicit star click can PUT that fixed path. Status reads never write; existing stars return without writing. Errors/permissions/network failure remain unverified, with an Open GitHub fallback. No credentials enter the renderer. Requests obey Settings → Connections → GitHub. Account login is shown before writing; an external browser star is not assumed successful and is rechecked on window focus or Check status.

A confirmed star appears selected with happy Nekko on both surfaces. Newly confirmed API stars, or a verified transition from not-starred to starred on the same account after starring in the browser, animate once per account/browser profile; existing stars do not animate, and reduced motion disables the animation. A local thank-you marker is not proof of star status: remote status is always read again. No unstar action is provided.

Verification status: 4,212 shared/desktop tests pass, plus the full web/desktop production build and all-workspace TypeScript check. A hidden, nonfocusable, network-blocked Electron journey passed 13 assertions covering explicit writes, shared state/no replay, optional email validation/focus, failed-send draft retention, contact payload, browser fallback and reduced motion. Desktop/narrow before/after pixels and a first-star GIF are captured and published in PR #2349, but inspection tools failed (browser screenshot timeout, native UnknownVizError), so visual approval remains blocked. Rust mock-server tests await CI; local cargo is unavailable. Live GitHub writes are intentionally not exercised on the developer’s account.

## Contact filled in from Profile or Nekko Cloud, behind a switch (#3322, #3357)

`[implemented 2026-11-25 for desktop and the Local Web UI; unit-tested and driven in a hidden renderer with a synthetic bridge; not yet run in a packaged app]`

Philip asked (2026-11-25) that someone who already gave their name and email not type them again, and that the sheet ask, already checked, before sending them. This replaces "never prefilled from account/settings" above.

- **Filled in:** Name and Email start from `settings.userName` and `settings.userEmail`, what the person gave in setup or Settings > About you (trimmed). When no email is saved, use the signed-in Nekko Cloud account email. An untouched email follows sign-in, account changes, and sign-out even if the sheet is open, and the privacy line identifies the source. Never use a connector address. Both stay editable and clearable for this note; editing them here does not change About you.
- **Settings > Profile:** About you shows the same fallback in **Email for updates**. The Cloud address is shown, not saved or submitted to the update list. An explicitly saved address takes priority; removing it restores the signed-in fallback.
- **The switch:** **Include my name and email** (worded **Include my name** or **Include my email** when only one is filled in) sits beside Send, on by default, whenever a name or email is in the form. Off, the note carries neither: they are left out of `message`, the character count drops them, and an invalid email no longer blocks Send. The switch resets to on each time the sheet opens.
- **Not a draft:** prefilled values don't make closing ask "Discard this feedback?"; an edit to them does.
- **Analytics:** opening the sheet queues `feedback_opened` with its way in, only while usage reports are on ([opt-in usage reports](opt-in-usage-and-crash-reports.md)). Nothing about the note or the contact details is reported.
- **Phones:** the iPhone, iPad and Android sheets still have no contact fields; [#3323](https://github.com/nekko-labs/nekko-agent/issues/3323).
- **Unverified:** a packaged app; the wire and Nekko Cloud are unchanged.

## A crash report written up and ready to send (#4354)

`[implemented 2026-12-07 for desktop; unit-tested and captured in a hidden renderer with a synthetic bridge; not yet seen after a real engine crash in a packaged app]`

Philip asked (2026-12-07) that the engine-crash offer ([opt-in-usage-and-crash-reports.md](opt-in-usage-and-crash-reports.md)) fill in the description with what went wrong and any steps to reproduce, and that a small animated hint say it is good to go, with an arrow that points up at Send three times and stops.

- **What main knows:** the desktop keeps the daemon's last 80 stderr lines (each still passed on to the app's own stderr). When the engine is back, `engine:recovered` carries an `EngineCrash`: the exit (`exitName`), how long that daemon ran, and its last error. The last error is a Rust panic's place and message, an abort (`fatal runtime error`, a stack overflow, a failed allocation), or else its last `ERROR` log line; colour codes are dropped, the home folder reads as `~`, and it is cut at 600 characters.
- **The description:** "What went wrong" (it stopped on its own after running for N minutes and restarted; how it stopped, with what the common exits mean in words: `0xC0000409`, `0xC0000005`, `0xC00000FD`, `101`, `SIGSEGV`, `SIGABRT`, `SIGKILL`, `SIGBUS`, `SIGILL`; its last error), then "Steps to reproduce": the screen the window showed, with the model in use on the Agents screen, and a last line, "Right before it stopped, I: ", for the person. Anything the app doesn't know is left out. The box opens taller (13rem) so the whole write-up can be read before sending.
- **The ready hint:** under Send, a small popover: "**Good to go!** Click here to send, or make any edits first." The link sends, the same as Send. An up arrow over it nudges 6px up at Send three times (420ms each, after the 200ms popover entrance), then rests. It stays while the person edits and gives way to "Discard this feedback?". Reduced motion keeps only the fade in. Only a sheet opened with a written description shows it; the other ways in are unchanged. The design system says arrows never repeat; this one is the asked-for exception, three times and never a loop.
- **Not a draft:** the written-up summary and description don't make closing ask "Discard this feedback?"; an edit to them does.
- **Privacy:** the last error only ever reaches the note the person reads before sending. The opt-in crash report main files (`engine-exit`) still carries the exit code alone.
- **Phones:** no engine daemon there; the app's own crash has its offer below.

## After an iPhone or Android app crash (#6254)

`[implemented 2026-12-31; unit-tested on both; on an Android emulator seen after a real crash; on the iPhone simulator seen with a written crash, because MetricKit delivers none there; not yet seen after a real crash on an iPhone]`

On the next open after a crash, once the app is unlocked and the opening animation is over, an alert says **Nekko Agent stopped unexpectedly**, with **Send report** and **Not now**. Send report opens Send feedback with only the quick note, filled in, and Include app info on. The person can read, change or drop it; nothing leaves the phone before Send.

- **Asked once per crash.** Either button answers it. Closing the app without answering keeps the question for the next open, and a newer crash replaces an older one.
- **What the note says:** a first line for the person ("Right before it stopped, I: "), the kind of crash, and where in the code. Never the error's message, which can quote a chat. It leaves at least 1,000 characters of the note free.
- **iPhone and iPad:** iOS hands the crash over at the next launch (MetricKit), native crashes included. Frames are a binary's name and offset, read with that build's dSYM; the note carries the build number and the app's own binary ids for that.
- **Android:** the app's uncaught-exception handler writes the exception types and code frames to a file no backup copies, then lets the system's own handler carry on. Native crashes and freezes (ANRs) are not covered.
- **Not a usage report:** it works the same with no setting and no consent switch, because the person sends it themselves.
