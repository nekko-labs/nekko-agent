# Nekko Agent for Android

A native Kotlin / Jetpack Compose app that drives your own computer from the
phone: pair with the QR code from **Settings → Remote access** on the computer,
then run chats there, on the computer's models, files and tools. Everything goes
through the end-to-end encrypted relay; the relay only ever sees ciphertext.

This is the supported Android implementation. The former Expo app and its dedicated
CI have been removed. Remaining native feature gaps below stay tracked separately.

## What works

- **Pairing:** Google code scanner (no camera permission needed), pasted link,
  or a `nekko-agent-pair:` link from the system camera (with confirmation).
  Several computers; one connected at a time; rename / switch / forget.
- **Chats on the computer:** list with *Running* / *Needs you* badges and
  pull-to-refresh; new chat on any of the computer's models (every enabled
  provider's list in one picker, opening on its default or latest-used model)
  and folder; live streamed
  replies; Stop; prompts sent during a run are queued; **Allow / Deny** cards
  that show the exact command, plus **Always allow this tool** on an MCP call
  (saves the tool in the chat's `allowedMcpTools`, signed, before allowing); the agent's questions as choices with a free-text
  answer. Transcripts are re-read after each turn and after reconnecting.

- **Chat link and image previews:** GitHub PRs and issues, websites, and files
  linked in chat paragraphs or list items appear as compact inline chips. Tap a
  website or remote image to open it in the browser. Tap a linked file or
  loopback page to open the existing preview for that chat. Small embedded
  raster images render on their own rows in the reply without covering text
  or chips. Rendering never fetches remote content or reads files from the computer.
  Files a reply names in a code span or relative link resolve against the chat's folder and
  open the same way; once the reply has finished, a card follows the paragraph that first
  names each file (a page or image shows its picture, read only when the card is on screen,
  or taken from the synced Library thumbnail), with **Open in Library** when this phone's
  Library holds the file (#5181).

- **Nekko Cloud:** *Settings → Nekko Cloud* (also the welcome's *Connect with Nekko Cloud*) signs in with
  Apple, GitHub or Google in the browser or an emailed code, joins the account's end-to-end encrypted sync
  with the recovery key or by approval on a computer, approves a new computer, and reads synced chats
  offline. Once joined, every computer on the account shows up with no pairing (decision 0128): synced on
  launch, on foreground and every 3 minutes while open.

- **App lock:** fingerprint, face or the phone's screen lock every time the app
  opens or comes back (on by default, *Settings → Security*). Locked means nothing
  is shown or approvable, recents stay blank (`FLAG_SECURE`), and after a restart
  the relay doesn't connect until the first unlock.

- **Account passkeys (unverified on a device):** sign in to Nekko Cloud with a
  passkey (*Sign in with a passkey* on the sign-in screen), the one-time offer
  after sign-in, and the passkey list with Add and a confirmed Remove on the
  account page (Credential Manager, relying party `nekkoagent.com`, decision
  0176). It works only in a build signed with the certificate named in
  `apps/website/.well-known/assetlinks.json` and the server's
  `PASSKEY_ANDROID_CERT_SHA256`; a debug build is refused and says so.

- **Step-up (unverified on hardware):** when the computer answers a mode raise
  with `step-up-required`, a sheet asks for a security key or passkey
  (Credential Manager) or a one-time code and sends the call again with
  `stepUp`. Android is expected to refuse the computer's `nekko-computer:`
  relying-party id (no Digital Asset Links), so in practice the code is the
  way in today; the sheet says so. Raises also need the Change proof, which
  this app can't sign yet (AN-30). *Settings → Security* lists the computer's
  methods by kind.
- **Safety exits:** *Settings → This computer* and the connection row's ⋮:
  *Sign out this phone* (forgets the computer now, tells it now or at the next
  start), *Stop remote access on the computer*, and *Quit Nekko Agent on the
  computer* (confirmed, only when the computer allows it).

- **New chat defaults:** *Settings → New chats* sets the computer to connect
  to at start and a model per computer, on the phone only; a model the
  computer no longer offers falls back to its default with a notice.
- **Share to Nekko:** text or a link from another app's share menu opens New
  chat with it, editable; it lands in the new chat's message box and is never
  sent automatically. Memory only, text only (≤ 20,000 characters).
- **Vibration:** a distinct buzz while the app is open when the agent needs an
  approval or asks a question (on by default), and optionally when a reply
  finishes or fails; never in silent mode or Do Not Disturb.

- **The computer's settings:** *Settings → On <computer>* sets its default chat
  mode (YOLO after the YOLO warning, as for a chat's own mode; *Settings →
  Security → Warn before YOLO* turns it back on), the long-press action (Archive or
  Delete) and delete confirmation; a long-press on a chat runs that action.

- **The + menu:** left of the message box, Send on the right. First the
  desktop's create rows: **Agent**, **Photo** and **Video** (in New chat they set
  what the chat is, replacing the old Chat / Image toggle; in a chat they open a
  new chat of that kind) and, in a chat, **Terminal**. Then the formatting
  toggle (*Aa*), **Dictate**,
  **Image from files** (system photo picker, no storage permission) and **Take
  photo** (the camera app, no camera permission). Up to 4 photos, scaled to
  1600 px JPEG in memory, go with the next message as `images`.
- **Dictation:** **+ → Dictate**; the text goes in the box and
  you press Send. Whisper on the computer (encrypted, up to 30 s) when its Nekko
  Voice is on, else the phone's recognizer; *Settings → Dictation*.

- **Skills and saved prompts (#4546):** on an online paired computer, use **+ → Skills**,
  **+ → Saved prompts**, or type `/` in New Chat or an existing agent chat. Picking
  a saved prompt inserts editable text into the draft. Picking a skill adds a
  removable chip; the phone keeps only the skill's summary, and the computer
  expands its instructions on Send. The skill stays with that computer's draft
  rather than following Automatic to another computer. Image, video, and
  on-phone chats don't offer the paired computer's catalog.
- **New Chat greeting:** when the signed-in Nekko Cloud profile has a display
  name, Nekko uses the first name in some bundled greetings. Without a name the
  questions stay generic. The name is not added to the draft or sent to the
  model. Physical-device and live-account verification are pending.

- **Folding phones and tablets** (written, not yet run on a foldable): open
  (600 dp or wider) shows two panes from `FoldingFeature` and the window size
  class (`ui/panes/`): *Chats + Chat* first, also *Chat + Chat*, *Chat +
  Monitors* and *Monitors + Chats*, with Swap, Focus and Replace with… in each
  pane's header. Side by side when wide, stacked when tall (the list never
  below a chat), the divider on the hinge or dragged 35–65; tabletop puts the
  transcript above the hinge and the message box below it. Remembered per
  computer on the phone. A message dragged to the other pane lands in its
  message box, unsent.
- **Monitors:** the computer's hardware load and temperatures, running chats and
  what needs you (Allow / Deny / answer; each group only while it holds something)
  and the next automations, from `monitor:summary` every 10 s while on screen; a
  pane when open, the last row of the chat list on any phone. Flat rows with
  hairline dividers under accented headings, as in the chat list.
- **Next up (#5550, implemented, device verification pending):** swipe left from
  the right gutter of the chat list or transcript, or use **Open Next up** in the
  toolbar. The inset panel keeps the current list or conversation in place. Swipe
  right, tap outside, press Back, or use **Close Next up** to dismiss. With system
  animations disabled the panel does not slide. The notebook shows the computer's
  own to-dos and notes (`notebook:get`): add, tick off, edit and delete,
  with Undo after a delete. Each change goes up as the items it touched
  (`notebook:update`, agent class, so the computer's Change switch applies);
  `notebook:changed` keeps it in step with the desktop.
- **The computer menu:** the button at the top left of Chats (three lines and the
  computers' dot) opens the side panel, which switches computers and holds
  *Search chats* (a field in place of the slim row), *Computers* (pairing lives
  there) and *Sign out or disconnect* (the safety exits).
- **Simple and Expert:** a two-segment switch in the slim row under the header, which
  slides down from behind it. Model, effort and the context ring (`12.3k / 128k`, tap for
  the breakdown) sit under the message box; model and effort open a short sheet with the
  model list and an effort slider that snaps to the model's levels. The minimal gauges (CPU,
  memory, GPU, loaded models) show in Expert, and in Simple while a local model is loaded;
  tap for the agent panel, long-press or hover for a reading in full (`system:stats`,
  `gpu:stats`, `engine:status`, `context:preview`, `model:unload`).
- **Logs:** *On this phone* (the connection log), then each paired computer: the
  connected one's logs, or *Connect to read its logs* for the others.
- **Send feedback:** *Settings → Feedback* copies a prompt for your own coding
  agent to file a GitHub issue, sends a quick note to Nekko Labs through Nekko
  Cloud (app, version, OS and CPU type only when *Include app info* is on), or
  opens GitHub issues.

**Not yet:** models on the phone, push notifications, Markdown rendering,
files other than photos, thumbnails of sent photos, Play Store release. See `TASKS.md` → *Native Android app*.

## Layout

```
apps/android/
  protocol/   pure Kotlin/JVM: E2E crypto, pairing links, relay v2 client,
              wire decoders, transcript model. No Android dependency.
  app/        Compose UI, ComputersRepository, ChatController, Keystore storage
  scripts/    e2e-vector.mjs (cross-language crypto check), fake-model.mjs (itest)
```

| Piece | Kotlin | Mirrors |
|---|---|---|
| Crypto | `protocol/.../E2E.kt` | `packages/shared/src/e2e.ts` |
| Relay client | `protocol/.../RelayClient.kt` | The computer's side in `crates/nekko-remote` |
| Pairing links | `protocol/.../Pairing.kt` | Shared pairing fixtures and native protocol tests |
| Transcript | `protocol/.../Transcript.kt` | Native transcript tests |
| Chat logic | `app/.../chat/ChatController.kt` | Native chat controller tests |
| Computers | `app/.../data/ComputersRepository.kt` | Native computer repository tests |
| Posture and panes | `protocol/.../Posture.kt`, `protocol/.../Panes.kt` | `apps/ios/Protocol/Sources/NekkoKit/Posture.swift` |
| Monitors | `protocol/.../MonitorSummary.kt` | `phoneMonitorView` in `packages/shared/src/phone-views.ts` |
| Expert monitor, context, effort | `protocol/.../HardwareMonitor.kt` | `apps/ios/Protocol/Sources/NekkoProtocol/HardwareMonitor.swift` |

## Security notes

- The app lock (`app/.../lock/`) is UI-only: it gates what the phone shows and
  sends, it does not encrypt anything with the user's credential. A rooted or
  compromised phone is out of scope; revoke the phone on the computer instead.

- Pairing material (room, secret, PBKDF2-derived key, device id) is sealed with
  AES-256-GCM under a non-exportable **Android Keystore** key before it touches
  disk, and the app opts out of backup and device transfer.
- `providers:list` and `settings:get` replies carry API keys; they are reduced
  to ids, labels and the default model on arrival and never stored or logged.
- `wss://` anywhere; plain `ws://` only to the tailnet or the LAN, never the
  open internet, as on the iPhone. The network security config permits
  cleartext app-wide (it can't name IP ranges), so the app refuses public
  `ws://` before dialing (`RelayRoute.publicCleartext`). Debug builds also
  dial a loopback relay, for `adb reverse`.
- The one-time pairing code is dropped from storage once the computer welcomes
  the phone, and is never sent again.
- The computer proves itself on every connection: its challenge is signed with
  the host key pinned from the pairing link, and each connection has its own
  key (decision 0041). A link with no host key can't pair.

## Build and test

Requirements: JDK 17 and the Android SDK (platform `android-37.2`, build-tools
36). Android Studio is optional for building; it is the easiest way to run an
emulator.

```sh
cd apps/android
export JAVA_HOME=$(/usr/libexec/java_home -v 17)    # or the Homebrew openjdk@17 path
echo "sdk.dir=$ANDROID_HOME" > local.properties     # if ANDROID_HOME isn't set globally

./gradlew :protocol:test :app:testDebugUnitTest      # JVM tests
./gradlew :app:lintDebug :app:assembleDebug          # → app/build/outputs/apk/debug/app-debug.apk
```

Cross-language crypto check (Kotlin seals, the agent's implementation opens):

```sh
NEKKO_E2E_OUT=/tmp/frames.json ./gradlew :protocol:test --tests '*E2ETest*' --rerun
node scripts/e2e-vector.mjs open /tmp/frames.json
```

Live integration test against the real relay and a headless agent with a fake
model (build the TS side first, from the repo root):

```sh
npm ci && npm run build:core \
  && npm run build --workspace=apps/cli && npm run build -w @nekko-agent/local-web-ui \
  && npm run build -w @nekko-agent/relay-server
cd apps/android && NEKKO_ITEST=1 ./gradlew :protocol:test --tests '*RelayIntegrationTest*'
```

## Native image chats (#2162)

Implemented Android source contract (native execution still unverified in this Windows handoff):

- **New chat → Image** uses only the explicitly advertised
  `app:info.capabilities.imageGeneration: true` capability and the phone-safe
  `engine:models` array, retaining only image model `id/name/kind/format/state`.
  There is no install, removal, file/path import or cloud fallback.
- Create with existing `session:create`, then `session:setOptions(id,
  {chatType:"image", imageParams})`. A failed second operation reports failure;
  creation is not atomic and may leave an empty session on the host. No automatic
  delete or repeated create is attempted.
- Generation is `chat:generateImage({sessionId,prompt,params})` via the existing
  signed Change authorization (`ChangeCalls` / registered device key), never an
  unsigned fallback. No image prompt enters the text outbox. Ambiguous disconnects
  are not retried automatically; check the transcript before manually retrying.
- New defaults are 1024×1024, 28 steps, **CFG 4**, random seed -1. Width/height are
  256–2048 in multiples of 64; steps 1–100, CFG 0–30, seed -1–2147483647. The
  existing proof format supports integers only: fractional saved settings remain
  visible but are explicitly rejected, **never rounded**. A saved session missing
  CFG retains the desktop's fractional 4.5 default and must be edited explicitly.
- Image settings edit the same options. Skills/photos are rejected for generation;
  restored photo trays remain removable. Offline/older-host creation and generation
  are explicitly blocked. Text-outbox replay refuses chats converted to image and
  returns the prompt to its draft rather than delivering it as text.
- Session and offline transcript metadata preserve image kind/settings; list copies
  preserve the Image badge. Attachment-only assistant replies survive projection.
  Full-size images are read only through existing authorized
  `session:photo(sessionId,messageId,index)`; no path or file permission is added.
- Fields use a scrollable, width-adaptive layout, including folded/unfolded phone
  widths. Actual fold/posture behavior and localization beyond English fallback
  still need native verification; no device behavior is inferred from JVM tests.

### Focused verification / parent handoff

`powershell -NoProfile -ExecutionPolicy Bypass -File apps/android/scripts/image-core-check.ps1`
(from repository root) compiles all protocol sources plus the image/controller/
repository/outbox/Change logic using cached JVM dependencies pinned to the version
catalog. It makes temporary JVM-only projections of existing storage declarations
and text helpers, excluding Android-backed storage and Compose helpers. It does
**not** compile the APK, ViewModel or Compose UI. Final result here: **65 tests
passed**, including existing controller/outbox/Change regressions and the image
payload's actual ECDSA proof verification. Compiler deprecation/baseline warnings
remain; no budget or check was weakened.

For the parent's `.github/workflows/native-mode-evidence.yml` dispatch, use:

| Input | Value |
| --- | --- |
| `beforeRef` | `defd6001524a0419dbc404cec909f7cf95aa121a` |
| `afterRef` | Parent's pushed implementation ref |
| `targetIos` / `targetAndroid` | `false` / `true` |
| `androidEvidenceSource` | `apps/android/app/src/androidTest/java/com/nekko/android/ImageChatEvidenceTest.kt` |
| `instrumentationClass` | `com.nekko.android.ImageChatEvidenceTest` |
| `expectedScreenshot` | `image-new-chat` |

The one-source test uses existing APIs on both revisions and raw synthetic host
responses; baseline branches intentionally show the old same-route surfaces (there
is no implemented before-state image editor/viewer). It checks creation/options,
summary badge, attachment-only reply + authorized photo read, UI-driven signed send,
and offline refusal with an empty outbox. Screenshots are saved to the workflow's
existing external `files/evidence` location. No screenshot has been captured or
inspected here, and the instrumentation source has not yet been natively compiled.

**Remaining parent work:** expose the host capability and safe image-model
projection, project generated attachments into message `images` + authorized
`session:photo`, complete Rust/voice integration, run native Gradle and evidence CI,
inspect matching screenshots (plus foldable/posture coverage), and update canonical
`spec/phone/native-android-app.md` within the parent's broader ownership. This
Android-only handoff deliberately does not edit that out-of-scope specification.
No commits, branches, workflow dispatches or PRs were created by this task.

## Trying it on an emulator or phone

1. Start a local relay and agent from the repo root (the agent prints a pairing
   link and a one-time code):
   ```sh
   NEKKO_RELAY_PORT=4400 NEKKO_RELAY_ALLOW_UNAUTHENTICATED=1 node apps/relay-server/dist/index.js
   NEKKO_RELAY_URL=ws://127.0.0.1:4400 NEKKO_ROOM=<16 hex> NEKKO_PAIR_KEY=<32 hex> node apps/local-web-ui/dist/index.js
   ```
   Or use the desktop app's **Settings → Remote access** with the managed relay.
2. Install the debug APK: `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
3. For a local relay on a USB phone run `adb reverse tcp:4400 tcp:4400` and pair
   with `ws://localhost:4400`; on the emulator use `ws://10.0.2.2:4400`. Paste the
   pairing link (`nekko-agent-pair:?relay=…&room=…&key=…&host=…&pair=…`) on the Pair screen.

## Direct cloud chats on this phone (#2414)

The native **This phone** destination works without a paired computer. Add an HTTPS cloud-provider API, keep its key sealed on this device, select a model and start a standalone streamed text chat. Setup/test, key replacement, disable/remove, stop/retry and local history/forget are supported. No tools, photos or sync; Claude/ChatGPT subscriptions and local model servers still need a computer.

See [Android direct-cloud specification](../../spec/phone/android-direct-cloud-chats.md) and the [verification handoff](docs/phone-cloud-2414-handoff.md) for the implementation boundary, SDK paths, exact checks and evidence limitations. No new dependencies were added.
