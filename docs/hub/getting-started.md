# Getting started

Nekko Agent is AI help on your computer, for coding and everyday work. It reads, edits, searches and runs things in your projects, using AI that runs on your own machine, an online service you already pay for, or both. It is free, open source and MIT licensed.

During desktop setup, **Dictation** lets you use an installed speech engine or download a local one. You can skip it and set it up later in **Settings → Dictation**. Audio stays on your computer.

## Starting a chat on your phone

For a local model with a draft, pick the full model. The computer loads its configured draft with it. Draft helpers are not separate chat choices on paired phones.

If your computer refuses or stops a local load for memory, open **Model Server** on the phone. You can unload a resident model, try a smaller context for this load, or **Review apps**. The estimate is not a guarantee. Check the name and memory use before confirming a quit request. Save prompts may need attention on the computer. No app is closed automatically.

On iPhone and Android, the row under your message holds **Configurations**, the model, and how much of the context window is used. Tap **Configurations** to choose the computer and folder the chat runs in and what it may do without asking. Tap the model to change it: the effort slider and your account's usage limits stay at the bottom of the list. The two thin lines under the model's name are its effort and how close that account is to its limit (green, then amber, then red). The chip after **+** switches between Chat, Photo, Video and Voice. Swipe down on the message box to put it away; while a long message is scrolled, the swipe scrolls it first. Connection help appears above the composer when needed.

On desktop, an empty message box offers two voice buttons. The **microphone** dictates into the box. **Talk** (the sound bars) is a conversation: say something and pause, Nekko Agent sends it, reads the reply aloud with one of your computer's own voices, then listens again. Press it again to end it. Talk also ends if you say nothing for 40 seconds, if a reply takes over five minutes, if the chat needs your answer, or if the computer locks. **Send** takes Talk's place once you type or attach something. Talk isn't offered in Photo and Voice chats.

On iPhone, tap the mic in **New chat** or a phone-only chat to dictate. The first tap shows the voice intro; tap **Turn on** to start listening. Tap **Stop** to keep an editable draft. Dictation on those two screens doesn't send your message or run voice commands. Double-tap the mic for **Talk**. In a paired chat, voice commands still use only the final words.

The live preview uses only the iPhone's speech recognizer when on-device recognition is available and allowed. The final words can still come from your configured computer or the iPhone; phone-only chats always transcribe on the iPhone. On all three screens, the glow is brighter at the top while the agent works and at the bottom when it's your turn. The composer gets an accent ring while it listens. Low Power Mode and Reduce Motion turn off the animation.

After ten minutes away, opening the app normally brings up **New chat** without deleting your previous conversation. A notification or chat link still opens its destination.

## Who we are

Nekko Agent is made by [Nekko Labs](https://nekkolabs.com), and its name comes from neko, Japanese for cat. We develop it in the open on [GitHub](https://github.com/nekko-labs/nekko-agent): the code, the plan and the task list are all public.

We care about three things:

- **Your computer, your choice.** You pick which AI runs, what it can touch and when it needs your approval. Work that uses only local models stays on your machine.
- **Honest software.** The app tells you what a model will cost, whether it will fit in memory and what it is about to do. These docs mark what is planned as planned.
- **Fast and calm.** The interface never waits on the agent, and responsiveness is measured on every change.

## What Nekko Agent does

- **Use AI on your computer or online.** Run models with the built-in engine, connect Ollama, LM Studio or vLLM, or sign in with a ChatGPT subscription. Mix them in one workspace.
- **Pick the right AI for each job.** Use a capable model for hard work and a small local one for simple tasks. Local models have no per-token bill.
- **Forgot a folder?** Between replies on desktop, choose **+ → Folder** beside your message. You can also click the folder in the status bar and choose **Add folder…**. Your conversation and existing main folder stay in place. In a chat on another computer, **Add folder…** takes a full path on that computer, and **Add repository…** clones there with the GitHub or GitLab account connected on it. Both computers need this version.
- **Work in your real projects.** The agent reads, edits and runs code in the folders you add, with diffs to review, guardrails and an optional sandbox.
- **Automate repeat work.** Schedule tasks and save workflows, with retry limits and a visible history.
- **Take it with you.** Pair your phone to drive the agent on your computer from anywhere, end-to-end encrypted.
- **Plug it into your tools.** Use it from the terminal, or as an MCP server inside Claude Code, Codex, Cursor and other agents.

**Find a feature by what you want to do:** the [feature guide](/docs/features) maps local models, file recovery, memory, approvals, automation and MCP to setup instructions and honest limits.

## Install the app

The quickest way to start is the installer.

1. Download the installer for your computer from [nekkoagent.com](https://nekkoagent.com/#download) or the [latest GitHub release](https://github.com/nekko-labs/nekko-agent/releases/latest):
   - **Windows:** the `.exe` installer
   - **macOS (Apple silicon):** the `.dmg`
   - **Linux:** the `.AppImage`, or the `.deb` for Debian and Ubuntu
2. Run it. On macOS, open the `.dmg` and double-click **Install Nekko Agent**.
3. Open Nekko Agent, add a project folder and choose a model on the **Models** tab (the violet brain-and-gear icon in the left navigation). Click a model's name there to make it the default for new chats.

The first time it opens, Nekko says hi. Clicking **Let’s go** agrees to the Terms of service and Privacy policy (linked right above it). Then, in order: **You** (a name, what you will use Nekko for, and whether you are familiar with AI, all optional; **Sign in**, at the end of that page, uses Nekko Cloud: if your account has your answers from another computer, they come back and setup only asks about models; picking Software starts replies at **Detailed** with the **Monitors** panel open, anything else at **Regular**), **Models** (models already on this computer, and the ones recommended for it, ticked to download), **Cloud models** (optional: a Claude or ChatGPT plan you pay for, or an API key; at least one model across the two), **Setting up** (downloads with real progress and each cloud sign-in, side by side; **Keep going** lets downloads finish in the background, then **Ready** names every model and explains failures. If the engine fails to install, its models won’t be selected for new chats, even if they finished downloading), **Your old chats** (optional: pick a data export from ChatGPT, Claude or Grok and its chats come in as read-only history) and **Make it yours** (pick a look, and two switches that start on: **Connect to the internet**, which when off makes new chats start in the Local only mode, and **Help out the Nekko team**, anonymous usage and crash reports, never your chats or files). Then you land in your first chat, where an optional pop-up offers an email for major updates and discounts (no more than once a week; close it with the X) and Nekko asks whether to check for app updates automatically. There is no skip-everything button; **Back** is on every page after the first, and quitting part way picks up on the same page. Setup opens in Dark; switch to Light on the last page. Dictation and apps are set up when you first use them, or in Settings. Setup never asks your computer for permissions: it never looks through your folders, so you pick the export file yourself, and you can bring more chats in later from **Settings → System → Import chats**. Change any answer later in **Settings → Account → Profiles**, or reopen the whole thing with **Replay setup**. **Settings → Developer** replays setup from any page, or resets it so the next launch starts fresh (with Undo). Its **First visits** section shows each page's introduction again. An email you save joins the update list once and gets one confirmation email. If you haven’t saved an address, **About you** and **Send feedback** show your signed-in Nekko Cloud email. Signing in doesn’t subscribe you to updates, and you can edit or exclude your email before sending feedback.

macOS builds are signed and notarized, so they open normally. Windows installers are signed by Nekko Labs LLC. If SmartScreen still shows "Windows protected your PC", choose **More info**, check that the publisher says Nekko Labs LLC, then choose **Run anyway**.

### Only need the terminal?

Install the command line tool and MCP server from npm, without the desktop app:

```bash
npm install --global nekko-agent
```

[Install from npm](/docs/npm) has the supported computers and the setup for Claude Code, Codex and Cursor.

## A new ChatGPT model is missing

The ChatGPT connection lists models returned by your signed-in account's Codex catalog, not every model announced for the OpenAI API. OpenAI can filter that catalog by your plan, rollout and the client version Nekko reports. Keep Nekko updated; installing a newer Codex CLI separately does not update Nekko's catalog request. After updating and restarting Nekko, reopen the model picker. During normal use, successful catalogs can be cached for up to five minutes.

OpenAI now documents [GPT-6.3 Astra](https://developers.openai.com/api/docs/guides/latest-model), model ID `gpt-6.3-astra`. Updated Nekko builds report Codex `0.177.3`, but the model appears only if your account’s catalog includes it. Nekko does not automatically switch existing chats to a new model.

## Returning to Agents

New chats created through the API server, including benchmark runs, stay out of Agents. You can still list and resume them through the API. When one needs your answer, it asks at the top of **Automations**. Older runs without a recorded origin may still appear.

On desktop and the Local Web UI, the top of the Settings page shows an **← Agents / Settings** breadcrumb. Click **Agents** to return directly to your agents. Other pages keep their existing navigation.

## Typing in a new agent window

On desktop and in the Local Web UI, **Run on** carries your first prompt, photos and videos to the computer you choose. Remove local file attachments first. If the transfer fails, the original stays open. Switching computers does not send the message to a model.

Before you press Send, the computer hosting the chat saves your draft. Reopen or focus the chat on another connected desktop to resume it. Computers with read access can read the draft. Incognito and Sync-off chats stay local. Draft sync supports up to 256 KiB of text and 16 photos or videos totaling 16 MiB after encoding. Larger drafts and conflicting edits may only be available in the original composer. Keep it open until you send or copy them.

A new chat greets you with a welcome phrase, such as “What’s next?” or “It’s building time.”, and a small pixel Nekko peeking beside it, looking toward the heading. Each chat keeps its own greeting rather than rotating while you work. Morning and late-night chats can also get a time-appropriate hello, and on holidays Nekko has a greeting for the day. Type your request in the composer below. The very first time, the greeting says “What should we work on, <your name>?” and three starters sit under the box, picked from what you said you would use Nekko for in setup. Clicking one types it into the box without sending. Under them a short line, “Your turn”, says you can type anything, drop files on the box any time, and that Nekko asks before changing anything. Close it with the ✕, or just send your first message; it does not come back. Turning off contextual tips hides that line but keeps the starters until your first message. On iPhone and Android, Agents ends in a slim bar (**+** and **Ask anything**): tap it and it grows into the composer, with Nekko popping up beside the greeting. On iPhone, returning to Agents after ten minutes away opens the same composer. Tap the down arrow to see your chats without losing your draft. The pencil at the top opens it too. Swipe down, tap the arrow at the top left, or press Back to shrink it again; an unsent message waits in the bar and no chat is made until you send. The iPhone and iPad app shows its own version the first time you start a chat on a computer: the same three steps, shown on the phone's new-chat screen (type or say it, add photos and a folder, tap Start). Tap **Skip**, **Get started**, or swipe the sheet down to close it. The Android app shows the same three steps over your first New chat, drawn on Android's screens: type or say it, pick a folder and add photos, then tap Send. The new-chat surface slowly fades through teal/gold, violet/rose, blue/mint and rose/amber palettes over two minutes. In Nekko and Indigo, the selected window instead keeps a soft plum gradient into the full conversation, with a gentle violet/rose color crossfade; in Dynamic View only the active agent has that gradient, even while other agents are working. Reduced motion holds the colors still. Themes with moving dots show them only here, not behind existing conversations. When you queue a follow-up from your phone, look under **Building** in the desktop Agents panel, even before the first reply token. Agent chat rows in the left panel stay flat, without a tile background or border; the title, status and keyboard focus outline identify the relevant chat. The composer starts with one line and grows as you type. On desktop and in the Local Web UI, the first send from New chat moves the composer to the bottom and your prompt into the conversation as the controls fade in. With reduced motion, the controls fade in without the slide. With **Prompt suggestions** turned on in What shows, open **Suggestions** below the action row to add context, set boundaries, or ask the agent to verify the result. Picking a suggestion adds editable text to your draft without sending it. Context menus use a neutral light or dark background with accent-colored highlighted rows. Switching to a chat reveals its row in the Agents panel. On desktop and in the Local Web UI, the highlight slides between visible chats unless you prefer reduced motion. To rename a chat, right-click its card and choose **Rename**, or hover the card and click the pencil beside the X; type the new name and press Enter (Escape cancels). A name you type stays: Nekko no longer replaces it with an automatic title.

On desktop and in the Local Web UI, you can start a chat and write your first message even if the model is unavailable. If the model can't take the message, it stays in that chat's message box. Pick a working model or wait for your model to recover, then press **Send** again in the same chat. While **Starting chat…** appears, your prompt appears as plain text. Markdown formatting and image loading wait until the host accepts the message. If it returns to the message box, you can send it again. If the message stays in the conversation and the reply fails, use **Retry** instead.

In desktop and the Local Web UI, click Nekko above an existing chat’s message box to make him smile. It doesn’t interrupt the agent or change your draft.

To reuse saved prompts, saved modes and skills you created in Nekko on another computer, sign in to the same Nekko Cloud account on both computers. **Saved prompts, modes and skills** under **Settings → Account → Sync → What syncs** is on by default; turn it off on a computer that should keep its own. The mode you star for new chats follows too. Installed and workspace skills stay local. Next up to-dos and notes use the same switch.

Use **+ > File** or drop files anywhere in an editable Agent chat. Mix photos, videos, documents and other files. Any file can be attached, and its chip says what the selected model gets: the model reads text, code and the text of a PDF (the chip shows its pages). **Scan, no text** means a PDF of pictures with no text in it. Nekko can read those, and the text in photos a model can't view, with a small model that runs on this computer: click **Install** under the files (a 1 GB download), and the chips turn to **Reading…** and then their pages. Recognized text can be wrong, so check names, numbers and dates that matter. It stays until you remove it under **Models → System models**. **Not read** means the model gets only the file's location, for example for Office documents, PDS/PSD projects or media it can't view; hover the chip to see why. A `.gdoc` is a shortcut: export the Google Doc as text to include its contents. Keep browser uploads under 18 MiB each. Large local media attaches as a file instead of a preview.

On a Mac or Windows host, Nekko converts iPhone HEIC photos to JPEG for previews and vision models, including on **Retry**. Your original stays untouched. Windows needs HEIF and HEVC support. If the host can't open the photo, export it as JPEG or PNG.

In desktop and Local Web UI, type `/` in the composer to open **Skills** and **Saved prompts**. **Save prompt** sits at the bottom of the Saved prompts column, and **Save as skill** sits at the bottom of Skills. Both stay visible as the lists scroll. Press Right to move from Skills to Saved prompts, Left to return to Skills, and Left again to resume editing at the same caret. Empty columns are skipped. Saving names the current draft for reuse without sending it.

You can attach more than one skill to a prompt. The first three show as pills above the box; any more fold into a **+N** pill, and hovering it lists the rest with an X to remove each. Every attached skill runs when you send.

To give a chat its own skills and saved prompts, open **Mode > Approach**. **Skills** and **Saved prompt** each open a searchable list: click to add, the X to remove, and **Open Skills** or **Open saved prompts** to manage them on the Skills page. Saved prompts are added to that chat's system prompt; saved skills are added to the chat's system prompt too, so they apply to every message, including ones sent from your phone.

Opening an agent composer puts the caret after any restored draft once a usable model provider is available. If you are already typing in another visible text field, that field keeps focus. Normal background agent and provider updates do not pull you back into the composer.

In the desktop chat composer, right-click an underlined misspelling and choose a suggestion under **Spelling**. It replaces just that word. Use Cmd+Z on Mac or Ctrl+Z on Windows and Linux to undo. Suggestions come from the local spelling dictionary.

## Returning to the latest message

When you scroll up in a chat, a floating **↓ Scroll to latest** pill appears at the bottom of the conversation, above the message box. Click or tap it to return to the newest message and follow new output again. It also works in archived chats, without waiting for another reply. The pill disappears when you reach the bottom.

## Refreshing a chat

At the end of a chat, scroll down once more and keep going: the page lifts off the message box and a spinner pops up beside Nekko. Let go and he watches it while the chat is read again, then pulls the page shut behind him. Reaching the end with a quick flick does not refresh. Scroll back up to call it off.

You can also choose **Refresh this chat** in the command palette (Ctrl/Cmd+K).

## Recovering file edits

Use the chat's **Changes** view to compare native text-tool edits, keep them or revert them. New source builds can retain the saved chat's original text across restart and validate up to 100 ordered replacements before writing. Incognito originals remain memory-only; accepting a change discards its baseline.

See [File recovery and batch edits](/docs/file-recovery) for availability, the exact tool-call example, privacy and storage limits. This is not whole-workspace backup, binary-perfect restoration or protection from concurrent external writers. Keep version control and backups for important work.

## Reviewing visual changes

For UI work, Nekko is instructed to show the actual before/after screenshots in the agent reply, rather than leaving evidence only in a PR. Matching images labeled **Before: screen name** and **After: screen name** appear as a comparison; the reply's **Next step** section also shows a **Verify the visual changes** panel with those same screenshots. Wide conversations show the pair side by side, while narrow conversations stack it. Evidence stays with the reply and chat where the work happened.

Web searches default to a short answer with sources. Ask for a detailed comparison when you need one. On desktop, expand search activity to see intermediate steps. Photos from results load automatically as you scroll. Open a photo to browse its group at full size.

**Videos play in the chat.** Press play on a recording an agent links and it plays in its reply; **Expand** fills the window with it. A YouTube, TikTok or Instagram link has a play button that opens the video under the message. Nothing is loaded from those sites until you press it, and turning off **In-app browser** in **Settings → Connections** keeps them off. Videos don't play in the phone apps yet.

Displaying a screenshot does not mean it has been inspected or approved. The agent reports what it checked and what still needs review. New surfaces may have only an after image. On iPhone and iPad, tap **Load image** for each remote image in the reply gallery, including GitHub PR screenshots. On desktop, local screenshots retain Sandbox restrictions, and verified images, GitHub attachments and GitHub PR screenshots published through pr-media load as you scroll near them. **Load image** loads just one image. Below it, “Automatically load images from this source?” groups **Always load** and **Ignore**. Both choices remember the exact HTTPS host and port across desktop chats on this device. Ignore also blocks verified images. Use **Reset** on a card to restore the default behavior. If an image cannot load, its card shows the existing fallback rather than hiding the verification gap.

## Make it yours

In **Settings → Look and layout**, choose a palette by its icon (a cat for Nekko, a blueberry for Blueberry, a wizard hat for Spooky, a knitted beanie for Winter, and so on), each drawn in that palette's color, then use the **Light** and **Dark** switch on the banner above them. Every offered palette has both modes, including the seasonal Spooky and Winter. Switching mode keeps the palette and any custom colors; choosing another palette applies its own colors without changing the mode. Choose **Nekko** to return to the default palette.

On desktop and the Local Web UI, light **Nekko** and **Indigo** use pale rose and indigo surfaces, tinted selections, and the same plum/violet/rose gradient colors as their dark counterparts. The selected chat keeps its color field from the greeting into the conversation; other panes stay quiet. Dark themes are unchanged, and reduced motion keeps a static field.

The desktop opening splash uses deep plum for Nekko (including the default System look), rather than the lighter accent used for text. Indigo uses its own deep main color; other chosen palettes keep their colors. Older cached splash colors are refreshed automatically.

Open **Custom colors** to adjust the accent and secondary color with the wheel or an exact color value. **Reset to this theme's colors** restores the defaults for the current palette and mode. The same controls appear during first-run setup. Theme icons respond gently to hover and press, and the one you picked fills in; the system's reduced-motion preference turns that motion off.

## Following tool activity

The agent's plan sits just above the message box. Each step shows its task title without a subtext line. Related task, sub-agent, PR, CI, file and preview chips sit to the right of the title when they fit. A **+N** chip counts the remaining chips; click it, or focus it and press Enter or Space, to expand only that row. Click the count again to fold it back. The leading status mark keeps reported check details in its tooltip and opens safe evidence links when available. Folded, the plan is a timeline: one dot per step on a line, each showing its status, with the step being worked written out underneath. Hover or focus a dot to see that step's detail, or click it to open the plan there. Click the Plan bar, or focus it and press Enter or Space, to open the whole plan. The line turns to run down the left with every step beside it. Click the bar again to fold it: the timeline turns flat before the card shrinks. Use the sliders just before the progress count to choose **Show full plan**, **Timeline and current step**, **Timeline only**, or **Hide entirely**. To bring back a hidden plan, change **Plan display** in Settings (under Appearance). To change the plan, tell the agent in chat.

Chat tool calls use icons for what the agent is doing: reading files, searching, editing, running checks, Git, web access or planning. Shell execution, including Python, uses the same terminal artwork as the current-work indicator. Transcript icons stay still; expand a tool row to read its output. Unknown tools keep the generic tool icon.

## Read this site in Japanese

The Nekko Agent website, including these docs, is available in English and Japanese. Open the menu and pick a language, or leave it on Automatic to follow your browser. More languages are planned; until then they show in English.

## Run it from source

Running from source gives you the newest code and is how you work on Nekko Agent itself. It takes four steps: install the prerequisites, clone the repo, install the dependencies, and run `npm run dev`.

### 1. Install the prerequisites

You need three tools. Check what you already have:

```bash
git --version
node --version
cargo --version
```

**Git.** Any recent version. Get it from [git-scm.com](https://git-scm.com/downloads), or on macOS run `xcode-select --install`.

**Node.js 22.12 or newer**, which includes npm. Install the LTS release from [nodejs.org](https://nodejs.org), or use a version manager such as [nvm](https://github.com/nvm-sh/nvm) or [fnm](https://github.com/Schniz/fnm). The project uses npm workspaces, not pnpm or yarn.

**Rust**, through [rustup](https://rustup.rs). The engine daemon (`nekkod`) is written in Rust and `npm run dev` compiles it. You do not need to choose a version: the repo pins one in `rust-toolchain.toml` and rustup installs it on the first build.

```bash
# macOS and Linux
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

On Windows, download and run `rustup-init.exe` from [rustup.rs](https://rustup.rs).

Rust also needs a C and C++ toolchain on each platform:

| Platform | Install |
| --- | --- |
| Windows | Visual Studio Build Tools with the **Desktop development with C++** workload (rustup offers to install it) |
| macOS | Xcode Command Line Tools: `xcode-select --install` |
| Debian, Ubuntu | `sudo apt install build-essential pkg-config libssl-dev` |
| Fedora | `sudo dnf install gcc gcc-c++ make pkgconf-pkg-config openssl-devel` |

Building the engine from source on Linux needs the GCC 13 C++ runtime or newer (Ubuntu 24.04, Debian 13 or later). The [npm packages](/docs/npm) run on older systems.

On Linux, install **bubblewrap** (`sudo apt install bubblewrap` or `sudo dnf install bubblewrap`) to keep the programs plugins bring out of your saved logins and Nekko's own data. The `.deb` recommends it, so apt usually installs it with Nekko. Without it plugins still run, and Nekko says before you install one that nothing confines it. Some systems, Ubuntu 24.04 among them, can keep bubblewrap from starting; Nekko says that too.

### 2. Clone the repo

```bash
git clone https://github.com/nekko-labs/nekko-agent
cd nekko-agent
```

### 3. Install the dependencies

```bash
npm install
```

### 4. Start the app

```bash
npm run dev
```

This builds the Rust engine daemon and the app, then opens the desktop app. The first run compiles the daemon in release mode and takes several minutes; later runs only rebuild what changed.

While Nekko Agent is running, click **Reopen Nekko Agent** in the terminal status box to bring back its desktop window. If your terminal does not open app links, press **o**. This also works in the Model Server Monitor opened from the tray and does not restart the app.

To stop it, press **Enter** or **q** (or Ctrl+C) in the terminal. The app quits normally and stops the engine and any model servers it started.

On Windows, if Cargo reports `Access is denied` while replacing `nekkod.exe`, quit the previous development app from the tray before retrying. Closing its window is not enough. Current source builds run the daemon from a private copy so the running app no longer locks Cargo's build output, but two engines still cannot share the same data folder.

### Other ways to run it

| Command | What it does |
| --- | --- |
| `npm run web` | The same app in your browser at `http://localhost:1440` |
| `docker compose up` | The Local Web UI inside Docker, with your workspaces mounted as volumes |
| `npm run build` | Build everything without launching |
| `npm test` | Run the tests in every workspace |

## Next steps

- Take the [walkthrough](/docs/walkthrough) for a tour of the app.
- Set up [local models](/docs/local-models) or [sign in with a subscription](/docs/subscriptions).
- [Pair your phone](/docs/remote) to use the agent away from your desk. On iPhone, Nekko sits beside an open chat’s title. Pull **up** past the latest message to refresh without returning to the top; lists still refresh by pulling down. Pull far enough and the page lifts off the message box: Nekko pops up under it, waits beside the spinner, and once the chat is reloaded pulls the page back down over himself. Android has both too: Nekko beside the title (tap it to say hello) and the same pull **up** to refresh.
- Want to help build it? Read [Contributing](/docs/contributing) and the [architecture](/docs/architecture).

### Closing the desktop UI and notifications

Closing the desktop window hides it to the tray; the engine and running work remain alive. This is not Quit. **Quit Nekko Agent** stops the service and managed processes; **Stop Nekko service** stops the service while leaving the UI available. This does not promise execution during OS sleep, shutdown or logout.

**Settings > Notifications > Desktop notifications** is on by default. The desktop's main process listens independently of the page for completed replies, failures, questions and approvals. A user Stop is not a failure. Clicking a native notification, on screen or later from the Windows notification centre, brings the window forward and opens that chat. Choose **When I’m needed** to hear only about approvals, questions and failures, or **Off** for none; the example above the switch shows what you would get. Notices can include the chat title and question, error or approval text. Browser editions use browser notification permissions instead.

**Full-screen games (Windows).** While a game runs in exclusive fullscreen, Nekko Agent holds its notices and shows them together when you leave the game, one per chat and kind. Windows you open yourself (launching the app, a link, the tray) still open at once.

The 2026-10-13 batch is implemented and unit/fixture interaction tested, not yet landed. Image inspection and native toast delivery/click/permission testing remain pending. Known issue under review: the native listener currently also posts for a focused visible chat.

### Create an agent, media session or terminal

Hover over the left navigation panel, including its curved top and bottom wings, to open it and see each destination's name. Keyboard focus opens the same panel; reduced motion disables its width and label transitions. On macOS, **Nekko Agent → Settings…** (⌘,) opens Settings and **About Nekko Agent** shows the About page.

Hover over the sidebar **+** to choose **Agent**, **Create or Edit Photos and Videos** or **Terminal**. Moving away closes the menu after a short grace period. Terminal uses your default shell; choose its type in **Settings → Terminal → Default shell**, or leave **Auto-detect** selected. Create or Edit Photos and Videos opens a Photo chat.

**Make or change a picture.** In a Photo chat, the frame in the message box is your picture's shape. Pick a **Shape**, a **Detail** (Quick, Standard or Fine) and a model, describe the picture and press Send. To change a photo, drop it in the box: it takes the frame's place, and the result keeps its shape. If the chosen model can't change photos, Nekko uses one on your computer that can, or offers to download one. Under each picture are **Edit**, **Animate**, **Again** and **Save**, and an edit has **Compare**. In a wide window the picture opens large beside the chat. In **Video**, a **Length** of 1 to 5 seconds sets clips made on your computer.

Each terminal has its own Agents-panel row, including terminals opened beside a chat and shells that have exited. It shows the terminal-reported title and activity when available. The strip above terminal output shows working/ready/attention status, reported directory, and an observed GitHub PR link. **Refresh** fetches that PR's current state and checks; until then, the link is explicitly unverified. No terminal output is sent to a model for summaries.

Claude Code users can opt into explicit tool/permission/completion signals using the [terminal hook setup](https://github.com/nekko-labs/nekko-agent/blob/main/docs/terminal-claude-hooks.md). Nekko never installs hooks or approves tools silently. Without integration signals a terminal says **Shell open**, not Working.

### Watch a command the agent runs

A running shell command opens a compact terminal card in the chat's working steps. Long commands scroll after three lines. The live terminal stays hidden until the command prints something, then shows up to five rows at a time. Scroll back for earlier output, or choose **Open in a panel** for the chat's full command log.

### Run a command the agent suggests

Long code blocks in desktop and the Local Web UI show ten lines by default. Scroll inside the block to read more, or select **Expand** at the bottom to see it all inline. **Copy** always copies the full snippet. Plain text blocks, such as a prompt an agent wrote for you, wrap to fit; code scrolls sideways.

When a reply suggests commands for you to run, its shell code blocks (`bash`, `sh`, `zsh`, `powershell`, `console` and the like) show **Run** beside **Copy**. Run opens the chat's own terminal, in the chat's folder, and types the commands there; the terminal appears under the block, live, so you can answer a password prompt or a `y/N`. Run on another block reuses the same terminal and moves it under that block. **Share output** puts the terminal's recent output in your message so the agent can read it once you send; **Open in a panel** shows the terminal in its own window, and **Hide** (×) closes the view while the shell keeps running.

Only your click runs anything: the agent cannot press Run. In a `console` block only the lines that start with a prompt (`$ `, `PS> `) run, without the prompt; output and `#` notes never do. Run is not offered in Sandbox chats, whose work never runs on this computer's shell. The terminal uses your default shell, whatever language the block names.

### Approvals and delegated work

When a tool needs permission, its approval card appears in that agent's own window, above its composer. An unrelated tool finishing does not dismiss that request. Read the exact input before choosing Approve or Deny.

For an identified subagent, **Open ↗** beside its activity row opens the child chat using the existing workspace navigation. The chevron still expands task details separately. If the app cannot safely associate a delegation with one child (including older activity after a restart), use the sub-agent cards along the bottom of the plan sheet above the composer (or the Agent Monitor in the Agent tab) instead; the row does not guess which chat to open.

**The iPhone's message box.** Your message is on top. Under it are **+** (photos, videos and files up to 50 MB each), the mode (**Chat**, **Photo**, **Video** or **Voice**), the mic, and Send, which turns into Stop while the agent works. Below the box are the chat's configuration, its model, and how much context it has used. The model has two thin lines under its name: the stepped one is its effort, and the solid one is how much of your provider's limit is used (green, then amber from 75%, and red at the limit). In New chat, the computer and folder are at the top of **Configurations**. Tap the configuration to open **Configurations**. The slider at its top left picks **Simple** or **Advanced**, for the whole app. **Simple** shows Incognito, the chat's folders, its approvals and where it runs. **Advanced** adds your saved configurations, the run settings, the tools, what is allowed without asking, and small icons for what sets a configuration apart. In Advanced, tap a configuration to put the chat in it, touch and hold one to star it for new chats, rename, duplicate or delete it, and tap **New configuration** to save the chat's settings as one. After you change a setting, **Revert** goes back, **Update** saves the change and **Save as new** makes another. Edits to the list ask for Face ID and sync to your other computers. You can change settings while a reply runs; your next message uses them. Tap the model to change it or its effort; the limits of the model's account, and when they reset, are under the effort. Swiping down on a long message scrolls it first, and minimizes the composer once you are at the top. When the notes above New chat scroll, swiping within them in either direction keeps the composer open. If the next message will use Claude usage credits, the notice stays by Send even when the draft is tall. While you type, the row below the box holds the formatting keys: **Aa** swaps them for the chips, and the button at the end hides the keyboard. The chat's folder is under its title; tap it to open its files.

**A suggested next message.** After a reply, the empty box on iPhone and Android may show the message you are likely to send next, under a faint **Suggested** line. Tap **Use** to put it in the box (it is not sent until you tap Send), or tap the box to write your own.

**Follow a plan on your phone.** On iPhone and Android, the plan is the last line of the chat, after what the agent is doing and its reply. Folded, it shows the word **Plan** and one short line per step, green for each step that is done. While the agent works, the line of the step it is on pulses and the step's title is written underneath. When the reply finishes, **Done** shows beside the lines. Tap the plan to unfold every step beneath it, with a check for done steps, a dot for the one being worked and a ring for the rest; tap again to fold it. In Settings, **Plan display** lets you start with it unfolded, start folded (the default) or hide it.

Pick what subagents run on in Settings › Agents › **Subagent model**. **Lighter model**, the default, runs them on a lighter model than the chat's (Opus to Sonnet) so fanning out costs less; **Prefer cloud** never leaves the chat's provider; **Prefer local** uses a local model when one is strong enough. You can also search and pick any cloud or local model. It applies to every chat, Claude chats included. In a Fusion chat, the model selector's Fusion column has the same Cloud or Local choice under **Subagents**.

The Agent Monitor and child-chat banner show the child's provider and model when available. The banner's parent-chat name opens the chat that delegated the work; for nested agents this is the immediate parent. Transcript model chips also include the provider when known. Hover the route label to read the full model ID. Missing provider configurations fall back to their saved ID rather than hiding the source.

### Model and effort controls

Changing the model or effort in an existing chat shows **Resend chat history?** with an approximate input-token count. **Got it** keeps you in the chat. **Move to new chat** takes your unsent prompt text to a fresh chat with the selected model; history and attachments stay behind. Neither button sends a prompt. Actual usage and cost depend on context trimming and provider caching and billing.

Turn on **Don’t show me again** before choosing either button to hide the notice. Bring it back in **Settings → Developer → Show model-switch token notice**. Closing the notice without choosing either button does not save the preference.

The composer shows the model title without a subscription suffix. Open its menu for provider and account details. Cloud providers appear first under **Cloud**, followed by **Local**; when both exist they occupy independently scrolling columns. Your default model is marked inside its provider group instead of repeated at the top.

The gauge on the composer’s model button shows its current reasoning effort. Open the model menu to find the compact **Effort** slider below the list. It steps through the levels reported by the provider and shows the current level on the right, coloured from cool (lowest) to hot (highest). If the model has no reported choices, the row shows **Unavailable**. Older saved **Normal** settings are still supported, but are not added as a slider stop. On a Claude subscription, Claude Code applies the closest level the model supports.

In an Agent window, the context meter sits at the far right of the composer footer, after **Suggestions**. It shows the tokens in use and the model's window (*42k / 200k*) above a thin bar; hover or focus it for the breakdown. The message box is not customizable (there is no Message box group in What shows): its pieces are fixed, and the Agents panel keeps its own view options. Subagents appear in the chat itself, rather than behind a floating button.

On desktop, the **Configurations** chip is always under the message box in Chat and Video, and holds the chat's approvals, tools and rules. Its label is the name of the configuration in use.

The panel opens on what most chats change: **Incognito**, **Run on**, **Folders** and **Approvals**. **Workspace**, **Access** and **Approach** open beside it, and so do your saved configurations when you click the name at the top. Turn on **Always show** at the top right of a side panel to have it open every time. Changes apply as you make them; **Save for next time** keeps them in the configuration, and the arrow beside it undoes them. An info button next to a setting explains it.

Under **Run on**, drag computers into the order you want. Right-click one to unpin or manage it, and choose **All computers** to pin another. **Fleet** is there when you have a fleet. If you choose it, reopening Configurations keeps Fleet selected for your first prompt even if the plan check fails. Under **Access**, **Tools** and **Apps** list what the agent can use: open one to see what it does, when it asks you first and where it came from. Something you added can be removed there too.

On iPhone and Android, the slider at the top left of Configurations still switches between **Simple** and **Advanced**.

In new and ongoing chats, prompt-writing **Suggestions** appear on the far right of the **Mode** row (off by default: turn on **Prompt suggestions** in What shows). **Configurations > Folders** lists the chat's folders and repositories, and with many of them it has a search and groups them by where they are. Open it to choose or add a folder, set defaults, or remove a folder or repository from this chat without revoking its saved access. **No main folder** leaves the chat without a working folder but keeps its folders as supporting ones the agent can still read. To take a folder out of the chat, use its ✕. **Add repository** lists the repositories your connected GitHub or GitLab account can reach; pick one and Nekko uses the copy already on your computer when it finds one (in your saved folders or the usual code folders such as `~/code` or `~/Developer`). Otherwise it clones it into your repositories folder: the first time, it asks where repositories should sync (the folder that already holds your repositories when Nekko knows one, otherwise `~/nekko-repos`, or a folder you choose), and **Settings > General > Repositories folder** changes it later. Before that, the first time you add a folder that sits in (or is) a folder holding several repositories, such as `~/code`, the chat asks once whether to keep your repositories there: **Use this folder** or **No thanks**. In a **sandbox** chat, a repository that is not on your computer goes into the sandbox instead: it shows as **In the sandbox** and is cloned straight into the sandbox when you set it up, never into your folders. With no git provider connected, **Connect repositories** opens Connectors. **+ → Repository** opens the same list. The clone uses the connector's token only for that download; later pulls and pushes use your own git sign-in. While a reply runs, the list stays visible and becomes editable again when the reply finishes.

When you ask the agent to change a project or repository that is not in the chat's environment, it asks before guessing: it can search this computer for it (and then offer **Use this folder** for what it found), let you **choose the folder**, or **add it from GitHub or GitLab** right in the question. The request appears in the question card. On desktop and Local Web UI, the picker only opens when you activate **Choose folder…**. You can choose a different answer or **Skip** and continue without adding anything. Whatever you add joins the environment and the agent carries on there. Ordinary clarification answers are not folder choices, and the chat’s managed worktree is not added as a separate folder. Model selection and reasoning effort stay in their dedicated composer controls, not in the **Mode** panel. Saved modes remain compatible with their existing model and effort preferences.

**Shared Nekko folder.** Chats running on this computer, including their subagents, can read and write `~/.nekko` without adding it as a project folder. Nekko Agent keeps its data in `~/.nekko/nekko-agent` by default. Normal approvals and read-only rules still apply; this does not grant the rest of your home folder, change the chat's working directory, or expose the host folder to Sandbox containers. The shared folder may contain sensitive local data.

When upgrading from `~/.nekko-agent` or an older data folder, close other Nekko instances and choose the profile to move in the desktop prompt. Nekko Agent restarts once the move is done; if another program has a file open, it says which, and the move carries on the next time you open the app. Profiles are not merged by the move; the source checkout, borrowed model folders, and files belonging to other Nekko products stay where they are. `NEKKO_DATA_DIR` continues to override the app data location.

### Group repositories into a project

Open **Settings > Git > Repository projects > New project**. Choose **Group repositories**, name the project and select one or more folders already saved in your active profile. To save a folder first, use a chat’s **Environment** picker. Grouping does not change file permissions, your profile, sign-ins or existing checkouts. New chats in the group currently need a local macOS worktree and built-in tools. If you still need an external agent or interactive terminal, cancel and leave those folders ungrouped; groups cannot be edited or removed in Settings yet.

**Separate security domain** is shown for comparison but cannot be created. Keeping code, credentials and activity apart would require a compatible computer and tool setup, use more storage and could make setup and builds slower. No current route enforces that project-wide boundary.

Leave **Private to each worktree** selected unless you trust every selected repository and its package registries. **Reuse within this project** records a preference for eligible experimental paths; it does not grant permissions or change current checkouts. See [Projects and dependencies](projects-and-dependencies.md) for what each choice does.

### Let Nekko pick the model: Fusion

Not sure which model to use? Open the model picker and turn on the switch in the
**Fusion** column (first in the list on a narrow window). Nekko reads each prompt and
sends it to the best agents and models for the job, with lighter work going to
subagents. Picking a model while Fusion is on sets it as your primary; Fusion
stays on and can fall back to other models if the primary is unavailable.
Clear the primary to let Nekko choose every turn.

- **Approach**: Balanced (fit the model to the task, then value), Economical, Quality
  first, or Capacity fallback (stay on your provider while it has room to work).
  Fusion considers remaining subscription usage and other chats already running
  on the same sign-in. It can move a turn before the limit is reached when a
  suitable alternative is available. A model you pick yourself stays pinned.
- **Lead** and **Subagents**: prefer **Cloud** or **Local**. Local only applies when a
  local model is strong enough: Medium or above to lead a chat, Small or above for
  subagents. The line under each says what that means on your computer right now,
  for example that your local model is too small to lead, so cloud leads.
- **Models Fusion can use**: tick which models may lead and which may run subagents.
  Each column's top box ticks or clears the whole column. The first time you enable
  Fusion, unset roles start with capable recent releases, favorites and recent choices.

A chat that was on **Auto** before now reads **Fusion · ChatGPT only** (or its own
provider): it keeps routing on that provider until you choose **Use every provider**.

### Quickly filter the model picker

Type in the search field at the top of the model picker to find a model. While you
search, **All**, **Cloud** and **Local** appear inside the field to narrow the matches.
Filtering does not select a model or change the chat's mode. Older versions and less
common models are under **Show more** and are always searchable. On desktop, the
current model and models in **Recent** or **Starred** also stay in their provider's
list. Scroll inside the picker in a short window; the model list scrolls without
moving the search and Effort controls when there is room.
The iPhone and Android model lists show the same three while you search.

### See what's new in this version

**What's new** lists the few changes in your version worth knowing about, each with the pull request that made it. **Show more** lists the rest, which scroll inside the sheet, and **See every change** opens your version's section of the [What's new](https://nekkoagent.com/whatsnew) page on this site. The list ships with the app, so it opens without a connection.

Open it from **Settings → Updates → What's new**, from **About Nekko Agent**, by typing "what's new" in the command palette (Ctrl/Cmd+K), or from the **What's new** pill in the title bar right after an update. The ✕ on that pill dismisses it without opening the list.

The first time you open a new release line (0.10 to 0.11; not a nightly or patch build within a line), Nekko says you're all caught up, once. **What's new** there lists what changed since the version you came from. If an agent is working, it waits until none is. To stop that, turn off **Show after updates** beside that list, or **Settings → Updates → Show what's new after updates**; both are the same switch.

### Update Nekko Agent

With **Settings → Updates → App updates** on, Nekko looks for a new version when it starts and every 6 hours. When there is one, the title bar shows **What's new**, which lists what you are missing, and **Update**, which downloads it while you keep working. Press **Restart to update** when you are ready. If an agent is working, the restart waits for it; **Cancel** calls it off.

If you are two weeks or more behind, or two release lines, Nekko shows you what you are missing as it starts, at most once a week. **Not now** closes it. It never opens while you or an agent are working. Your chats and settings stay as they are after an update.

### Search everything (Ctrl/Cmd+K)

Press **Ctrl+K** (**⌘K** on macOS) to search the whole app from one box: commands, Settings pages, individual settings, chats, the messages inside them and the files your chats made. The best matches come first, and message matches always come after the rest. The chips under the box show how many results each type has; click one, or press **Tab** (Shift+Tab to go back), to show only Commands, Settings, Chats, Messages or Artifacts.

Each result has two lines: where it lives (for example *Messages › Release notes* or *Settings › Customize › Text size*), then the text it was found in, with the matching words highlighted. Common synonyms count, so *prefs*, *preferences*, *options* or *config* find Settings, and *appearance* finds the theme. Settings show their switch or choice at the right: change it there, or press Enter to flip it. Enter on a message opens its chat and finds the word in it.

### How the Agents panel groups your agents

On desktop and in the Local Web UI, the panel lists your chats by default. Subagents appear only under their parent, even when a connected computer sends the child first. To include automation and workflow runs, open **View options → Show → Automations**. If you used to show these runs, turn this option on again after updating.

The selected agent has a tinted background across its row, so you can spot the chat you are viewing without hovering. Hovering a chat row adds a soft tinted glow with a quick fade, without switching chats. Keyboard focus gets the same glow and a visible outline; reduced motion removes the fade. Other rows stay flat at rest; their status icons still show whether they are working, waiting or finished.

By default the panel follows each working agent around its loop: **Draft** (nothing sent yet, shown only when there is one), **Exploring** (reading the code and the web), **Building** (editing files) and **Verifying** (tests, builds and checks, and committing, pushing and opening pull requests). An agent can move back: an edit after a failed test puts it in Building again. Reading only moves it back to Exploring when you send something new. An agent that has stopped goes to **Watching** while it has a watch armed or is watching something you asked it to, and to **Done** otherwise. The icon on each card shows what it is doing right now, including an orange **?** when it is waiting on you. A card whose agent opened a pull request shows it as a chip at its bottom right, with the PR icon in the colour of its state: green when open, gray for a draft, purple when merged, red when closed. With several PRs it shows the most current one and **+N**; hover the count to see them all, and click a PR to open it. Use the sliders button to group by project, date or computer instead.

The group heading stays at the top of the list while you scroll its agents, then yields to the next group.

When a chat is only **Watching**, right-click it and choose **Cancel watchers…** to cancel one watch, or **Mark as done** to cancel its active Nekko watches at once without archiving the chat. A chat with Claude background work still running stays in Watching. **Cancel watchers…** can also stop a watcher that Claude Code runs in the background.

On iPhone and Android, a line above the message box says what the chat is watching. Tap it for details and **Cancel watcher**. Touch and hold a watching chat in the list for **Cancel watchers…** and **Mark as done**.

Right-click an active chat and choose **Pin chat** to keep it in **Pinned**, above the regular agent groups. Right-click it again and choose **Unpin chat** to return it to its usual group. The Pinned section disappears when there are no pins to show.

### Project avatars and profile marks

A chat with a detected repository shows its avatar even when the request uses no coding terms. To identify a project inside a shared folder, put its name on the first line by itself, for example “Nekko Agent” for `nekko-agent`. A broad folder like `code` or `projects` is not a project badge. Without repository evidence you see a chat bubble or code symbol. When the project's repository has an icon (`icon.svg` or `icon.png` at its root, `.github/icon.png`, `public/favicon.svg`, `app/icon.png`, a monorepo's `apps/web/public/favicon.svg` and similar places), the avatar is that icon. When it has none, the avatar is a simple pattern in one of the zone colours with the project's first letter, and the same project always gets the same one. If a local chat runs commands in a Git checkout under a parent folder like `code` (including Claude Code and Codex chats that `cd` into it), Nekko can show the repository instead of the parent. Before it has run any, a title that starts with a repository's folder name ("hypergate add n8n …") picks that repository. The chat keeps what was found, so its avatar draws at once and follows it to your other computers. Otherwise, Nekko works out the project from the chat's folder, its supporting folders, the repository its sandbox clones, the checkout its worktree came from, or its parent chat. Hover the avatar to see which project was detected and why. Click it, or focus it and press Enter, to use its actions. The repository icon is the default; a saved personal icon takes precedence for you. **Create a prompt to add one** (or **to change it**) opens a new chat in that project with a ready-made request in the message box, for you to read and send. When the panel is grouped by project, the avatar moves to the group heading. A chat in a detected nested checkout still shows its own avatar when the group heading names the parent folder.

Sign in to Nekko Cloud and select **Choose PNG…** to pick a personal icon (PNG, up to 2 MiB and 2048 pixels per side). It follows your account when sync is enabled and does not change the repository. **Reset to default** brings back the repository icon or initial.

To share it, use **Publish to repository…** and check the preview for the exact checkout, including a nested repository. **Add icon.png** creates a new local file. If a root icon already exists, use **Download PNG** to review a replacement separately; nothing is overwritten. To push the icon on its own branch and open a PR, select **Copy unsent PR draft**, then paste it into a chat you can review before sending. The app does not send it or stage, commit, push, or open a PR for you.

Your profile has a cat. Open **Settings → Account → Your profile** (**Profiles** if enabled) to pick one of twelve, each with its own character and something to wear in your profile's colour, or select **+** to use a picture. It is the same on every computer and phone where you sign in to Nekko Cloud.

With **Settings → Developer → Experimental → Profiles** on, the second line of every chat row starts with the chat's profile mark (its cat or picture in its colour), then the computer it runs on, then the model.

### Chat groups and tags

Give chats a group of your own, such as "Frontend fixes", and tags such as #bug or #review, to keep related chats together. A group has a colour and, if you like, a name; a chat has at most one group and as many tags as you like.

To make a group, hover the **+** button at the top of the Agents panel and choose **New group**. Type a name if you want one (it is optional), then pick a colour: one of six presets from the row of swatches, or the rainbow swatch at the end of the row for a colour wheel with a brightness bar and a hex code field (like `#3a86ff`). **Create group** stays disabled until you pick a colour. A custom colour is kept as a swatch in that row (up to ten) once you create a group with it or save it in a group's **Edit group** form; hover one and click the **x** to forget it. A group with no name shows as its colour dot alone, with the colour as its name ("Untitled group (Teal)") for screen readers. A group with no chats yet shows at the top of the panel as **Drag chats here**; drag a chat card onto it (or onto any group's heading) to put the chat there, or the whole selection if the chat is part of one.

On a chat's card, up to three of its tags sit at the right end of the branch line; hover **+N** to see the rest. To group and tag a chat, right-click its card (select several first to change them all) and choose **Groups and Tags**. A search field sits at the top. The first option, **Create group / tag…**, opens a small form where you choose **Group** or **Tag**; a tag needs a name, a group needs a colour. Below it are your **Groups** (a colour dot and the name) and your **Tags** (#name), each in alphabetical order. Pick a group to put the chat in it, and pick it again, or choose **No group**, to take the chat out; pick tags to switch them on or off, as many as you like. With several chats selected, a tag you choose is added to all of them, or removed from all of them when each one already has it. Use the arrow keys and Enter to pick, and Escape to close. To delete a group or tag, hover it and click the **×** at the end of its row (on a group or tag the chat already has, the × takes the check's place), or move to it with the arrow keys and press Delete while the search field is empty. Deleting a group leaves its chats where they are, outside any group; deleting a tag takes it off every chat. If any chat uses it, you are asked first. Archived chats have the same **Groups and Tags** in their right-click menu. A new chat gets its group and tags the same way once you have sent its first message and its card shows in the Agents panel. Once a chat has a group or tags, its window's title bar reads `group / #tags / title` next to the Nekko icon; hover the group or the tags to see their full names.

A group's chats are marked by a bar in its colour down their left edge, in every status and in the archive. A chat's tags show as small grey chips on its card, above the line with its pull request, and "+N" when there are more than three. In the Done group the cards leave out the check mark, since the heading already says it. Right-click a group's heading and choose **Edit group** (change the name, which you can leave empty for an unnamed group, and the colour, then press **Save**) or **Delete**; deleting keeps its chats where they are and asks first when the group has any. A chat still moves through Building, Verifying, Watching and Done as it works, and can still be archived; wherever it ends up, chats of the same group sit together under a small collapsible heading with the group's name (or just its dot) and a count, inside every group of the panel and in the archived lists. To turn the headings off, open the sliders menu, then **Show**, and switch off **Cluster by chat group**. Whenever the headings are off, each grouped card shows a small dot in its group's colour instead. Groups made before groups had colours or names keep working: chats that store a group's name stay in it.

The panel lists the chat that finished most recently first, by the time its card shows. To change that, open the panel's view options (the sliders button) and pick **Sort by** **Last updated**, **Date created** or **Name**, then **Descending** or **Ascending**. Within each section, a chat-group box sits where its first chat ranks under the chosen sort. When sorting newest first, a newer ungrouped chat can sit above an older box. If you group by Profile, the profile sections stay in their settings order and each section uses the chosen sort. Cards and groups are not dragged into an order of their own. Grouped by project, drag a card onto another project to move the chat there.

A **Done** agent with a new reply you haven’t seen has a warning-colored dashed check-circle (**Needs review**) and a bold title on desktop and in the Local Web UI. Open the chat and bring the latest reply into view to switch to the regular Done check-circle and restore regular text. Both status icons sit before the chat icon. A later reply can flag the chat again. When both computers are updated and connected with changes allowed, viewing the reply on either one clears the flag on both after refresh.

### Switching what the Agents panel lists

A row of icons at the top of the Agents panel picks which kind of window it lists: **Agents**, **Terminals**, **Photos and videos** and **Files**. Click an icon, or use the arrow keys once it has focus; hover an icon for its name. Agents shows the agent cards described above. Terminals and Photos and videos show just those. Files is a file browser: under **Open** are the files already open in your agent windows, and under **Folders** your connected folders and repositories, which unfold in place. Choose **Add folder…** below the list to connect another folder, or click the **×** beside a folder to disconnect it from Nekko and its chats without deleting anything on disk. Pick a file to open it in a window on the wall, where you can edit and save it (Ctrl/Cmd+S). The panel remembers your choice.

While agents are working, a group's heading shows a small Nekko animation and a green count at the far right. To hold Nekko still, turn off **Settings > Animations > Agent activity animation**. This setting decides on its own, whatever your system's reduce motion preference says.

Each group initially shows up to **20 agent rows**. Choose **Show more (N)** below a group to show its full list in one click; other groups stay limited. Archived lists also start at 20 when opened. Hidden cards are not loaded into the panel until needed, while group counts and search still cover all your chats. Opening an agent outside the first 20 brings its row into the last visible slot. Changing the grouping resets these expanded lists.

To act on several archived chats at once, Ctrl/Cmd-click them one by one, or click one and Shift-click another to select every archived row between them. Then right-click any selected row: **Restore all** puts them back in your agent list, and **Delete all forever** deletes them for good after asking once.

### Delegated agents in the Agents panel

Delegated subagents appear as compact rows beneath their parent, joined to its card by a tree line, each led by its status (a rocket while it works, a check when done). This works in Claude chats too, where a subagent's chat is a live copy you can read but not write to. The plan above the composer also shows each subagent as a live card along its bottom: a status icon, task title and short model name on one line. Hover for the full title and current activity, or click to open the subagent. A subagent's chat opens under a banner naming the chat that spawned it; click the name to go back to it. In the desktop and Local Web UI Agents panel, Done chats show just the **N sub-agents** count by default unless the parent or one of its subagents is selected. Click the count to show or hide that chat's subagent rows; Nekko remembers your choice for that chat. To show the rows on Done chats by default, turn off **Collapse Done subagents** in the Agents panel's **View options → Show** menu. A chat stays in Building while its subagents work, even after its own reply has finished (a Claude chat ends its turn while background subagents run on), and under that reply it says **Waiting on N sub-agents** with one row per working subagent and what it is doing; click a row to open it. On desktop and Local Web UI, suggested actions below the reply have a **This chat / Subagent** sliding selector. Typed follow-ups use the normal composer Send/Enter path; the old duplicate routing-button row is removed. You can also ask for delegation in your own message. Native phone controls are unchanged. Opening a child transcript does not add a duplicate full agent card. Closing the parent's windows keeps the saved parent and its nested children accessible.

**Smart** working steps show live steps for coding requests and start folded for other conversations. Nekko uses the chat's opening request, not the attached folder. The Agents list also uses that request to show a conversation or coding icon. You can override the working steps in **Settings > Appearance > Working steps**.

A turn's working steps fold into one work group whose header says what the agent did, by purpose: for example *Read guidance, looked through the code, edited 3 files*. Hover or keyboard-focus the header to read the complete summary and each purpose group with its number of calls. Click the header to open the steps. Inside it, adjacent calls with one purpose are one row that states the goal, such as *Read the project's guidance · AGENTS.md, CLAUDE.md* or *Ran the tests · passed*. When a call gave its own description (Claude Code's commands do), that description is the goal. Click a group to see its individual calls. A call waiting for your approval, a question for you, and a lone call stay rows of their own. A group with a failed call says *1 failed* and stays open.

### Continuing an interrupted reply

**Continue** picks up from saved work. In an eligible desktop chat with a fixed model, **Lightweight continue** limits saved history sent with each request to 32,000 bytes, including message fields. Some history may be left out, but your transcript stays intact. If your last request was only an image and it is too large, use **Continue** to keep it or send a smaller image. If the model cannot see images, choose one that can or send a text description. This is not a limit on total input or provider charges. **Compact & Continue** summarizes older messages first, then continues in the same chat. Earlier messages remain readable, but future replies use the summary in place of those messages. Summarizing makes separate model requests and may incur charges. If the unfinished request and its work cannot be kept as-is, Nekko leaves the chat unchanged and skips the summary. Once a continued reply starts, you can queue follow-up messages while it runs.

Claude Agent and other agent apps handle their own history and keep their normal Continue action. Incognito chats do not offer Compact & Continue. If a check or compaction fails, Nekko does not try another recovery method for you.

### Reading a compaction summary

When older conversation is summarized, the chat is cut in two like a sheet of paper, and a **Conversation compacted** notice in the gap shows how many earlier messages were summarized. It starts collapsed, including the newest summary. Click **Show summary** to read it and **Hide summary** to fold it again. Earlier messages remain readable above the cut. Expanding or collapsing the summary does not change what the model receives.

In a Claude Agent chat, Claude Code compacts the conversation itself: on its own when the context nears its limit, or when you type `/compact`. The notice then reads **Claude Code compacted the conversation** and says which of the two it was, how far the context fell (for example `968k → 41k tokens`), and how many messages the summary replaces. That is why the context gauge drops sharply after a compaction: Claude Code carries on from the summary, not from the full history.

### Answering agent questions

When an agent needs a choice, its question opens at the bottom of the conversation without moving your typing focus, even when another agent asks while you are writing. Scroll the conversation to read the reply and question together; the question has no separate scrollbar. Click or Tab into the question to answer it: use the options, arrow and number keys, or type something else, then send your answer. Multiple questions show one step at a time, with Back and Next. Moving between steps keeps the keyboard in the question only while you are interacting with it. On desktop and the Local Web UI, look for the rounded card with a soft amber shadow and the pixel question-mark icon.

### Links and files in replies

A pull request link in a reply shows as a small chip with GitHub's state icon: open (green), draft (grey), merged (purple) or closed (red). Click it to open the pull request in your browser.

In agent chats, confirmed PR command results also leave inline cards where the interaction happened: created (including draft creation), set to draft, ready for review, auto-merge enabled, queued, merged, closed, reopened, updated, reviewed or viewed. They appear while the agent is working and remain in saved history. **Merge requested** means the command was accepted, not that the PR merged; **PR queued** and **PR merged** require their own confirmation. The first card for an open PR keeps its live status and review actions, while older event labels stay historical. Ambiguous scripts and failed commands do not create success cards. Other web links have a **Preview** button that loads the page inside the message.

Click a file link to open the file in a window beside the chat. Code is coloured by language, and the toolbar shows which language was detected. You can edit the file there: it saves itself a moment after you stop typing (turn **Auto-save** off in the toolbar if you prefer), and **Ctrl+S** (**Cmd+S** on macOS) saves at once. The toolbar tells you when a save happens: *Auto-saved at 9:41* or *Saved at 9:41*.

### Agent panel shortcuts

Click the plus button in the Agents panel to open a new agent window. Hover over it for the Agent, Photos and Videos, and Terminal choices. Terminals and photo/video chats are listed under their own icons at the top of the panel.

The Agent Board header also has a single **+**: hover or click it for the same three choices. Both menus use a neutral light/dark background and highlight the hovered or keyboard-focused row in your primary color. The shortcut appears beside every choice:

Immediately to its right, **View** brings together **Single agent** (one focused chat, where a new install starts), **Multi-agent** (tiled chats), **Snap to grid**, desktop screen/desktop controls, and a **What shows** link to the switch for each piece of a chat. The colorful **Customize** button opens **Settings > Customize**. On desktop, screen details stay tucked away behind **Use more than one screen**. Selecting it opens connected secondary screens and reveals their individual controls; clearing it closes those secondary windows, never the main window. Cmd/Ctrl+Shift+1 and +2 still switch the two views. Snap to grid is available in free-form Multi-agent view; it keeps windows evenly spaced and attracts dividers only when they are within 3% of a grid boundary. The menu scrolls on smaller windows. The two illustrated layout cards preview one chat or chats side by side; the toolbar icon reflects your selection. Under **Screens**, select an additional display to open or close its Nekko window. Where new agents open is in **Settings > Customize > Open new agents**: **Prioritize main screen first** or **Balanced** (the screen with the fewest agents first), and, once you have turned on another desktop, whether Nekko **Switches you there** or **Opens when you get there**. These desktop-only controls are not shown in the Local Web UI.

**Open chats as tabs.** In **Settings > Look and layout > Open chats**, choose **Tabs** to show the Agents page like an editor: your open chats are tabs across the top, each with its status glyph (working, needs you, done, watching), and the chat you pick fills the page. **×** closes a tab (the chat stays in the Agents panel and keeps running), **+** starts a new chat, you can drag a tab to reorder, and Cmd+1 to Cmd+9 switch to the first nine. **View** then offers **Show as a board** to go back. The choice stays on this computer, and a layout from a plugin still replaces it.

**Anything you open beside an agent gets the screen.** Opening a file beside an agent (a design, a document, an image or a code file, from its card in a reply, a link or a plan), or the agent's **Files**, **Changes** or **Browser**, switches the board to **Single agent** with that agent and its window in front, and slides the Agents and Monitors panels out of the way. Close it and everything comes back as it was: Multi-agent or Single agent, each panel open or closed, and every window and panel at the size you left it. With two windows open beside the agent, the board waits until you close the last one. Nothing about your layout is saved while one is open. If you open a panel or pick a layout yourself in the meantime, that choice stays. A file opened from the Agents panel onto the board itself gets the screen when it is a design, document or image; a code file there opens as a window among the others. A design or page shown as a preview has no line numbers; switch to **Source** to see them and comment on a line.


| Action | macOS | Windows/Linux |
| --- | --- | --- |
| New agent | Cmd+T | Ctrl+T |
| New photo/video session (image tools available; video planned) | Cmd+Shift+I | Ctrl+Shift+I |
| New terminal | Cmd+Shift+T | Ctrl+Shift+T |
| Search chats | Cmd+Shift+F | Ctrl+Shift+F |

Hover or focus the search icon to see its shortcut; opening search shows it beside the input too. The search shortcut returns to the Agent Board and reveals its panel when necessary. Cmd/Ctrl+F still searches within the focused chat. In Dynamic view, click an agent window's transcript, title bar, or composer first to search that window.


### Next up: what is waiting on you

The icons beside **View** at the top of the Agents page open and close panels. The compass opens **Next up**; the gauge opens **Monitors** (it used to be a button on the edge of the board). While Next up is closed, the compass shows how many agents are waiting on you.

Next up has five tabs along its top:

- **Your brief** (the sun) opens first: a few sentences on what is waiting, with a count for each kind. Click a count to see the full list. **Refresh brief** checks chats, your to-dos and tickets again. If you’ve turned on model writing, it can also request new wording. For the agent that has waited longest you can often answer right there: pick one of its options, or **Approve** or **Deny** a step for this time only. Otherwise **Answer in chat** opens it.
- **Next up** (the compass) lists agents that need you (questions, approvals, secrets), unfinished chats, tickets assigned to you, and your to-dos. Click a row to open its chat or ticket. A simple question shows its options and a low-risk step shows Approve and Deny under its row; anything more opens the chat. **Hand off** starts a new agent with the ticket in its message box; nothing is sent until you press Send.
- **What I did** (the page) shows a summary of your work for today, the last week, month or year: what you worked on, what agents did for you, and what is still open. Pick a period and choose **Set it up**; Nekko Agent then writes that summary on a schedule on this computer, from your chats (never incognito ones), with your default model. **Refresh** writes a new one now. **Open chat**, **Copy** and **Save to computer** (a Markdown file) work on the latest one.
- **To-dos** (the check) and **Notes** (the pencil) are yours, kept on this computer. Deleting one offers Undo.
  - Put them in any order: drag a row by the dots that appear on its left, or focus it and press **Alt+Up** or **Alt+Down**. Drop a to-do on the middle of another to put it underneath as a step, or press **Alt+Right** and **Alt+Left** to move it in and out. Steps can go three levels deep.
  - Click a to-do to give it a **Due** day, a **Remind me** time and a **Repeat**, or to add a step under it. At the reminder time your computer shows a notification, even with the panel closed; click it to open your to-dos. Checking off a repeating to-do moves it to its next time.
  - Ask any agent to remind you: "remind me to call Sam at 3pm", "remind me every Monday at 9 to send the report". It adds the to-do with its reminder, and you can ask it to list, change or tick off your to-dos too. Agents can see your to-dos but never your notes, and incognito chats can see neither.

Under each tab, **Like this feature?** takes a thumb up or down and, if you like, a few words for the Nekko team.

### System automations

Automations the app sets up for you, such as the What I did summaries, are on the Automations map under **Built in**, so you can always see what runs on your behalf. Open one to see what it does, when it last ran and when it runs next. **Run now**, **Pause** and **Remove** work as they do for your own; removing one keeps the summaries it already wrote.

**Review unfinished work.** Next up counts the chats that stopped part-way, still have open steps or ended with a suggestion. Choose **Review with an agent** to have one agent go through them: it opens a new chat with `/unfinished` attached, where you can pick the model and press Send. The agent checks what is really left, merges chats about the same work, and answers with one list of to-dos. Tick the ones you want and it does only those. You can also type `/unfinished` in any chat on your computer.

The message includes those chats' titles, first requests, open steps, latest replies and pull request links, so with a cloud model they go to that provider. Incognito chats are left out, and a chat with **Read other chats** off gets no list. **Show chats** lists them one by one; click a title to open the chat.

Choose **Mark done** when you’re finished with a thread, even if the agent offered more help. This completes and archives the chat, so it stays out of the brief and Next up after a refresh. You can restore it from **Show archived**. Your tickets and to-dos are unchanged.

Tickets come from the task tools you connected on the Connectors page (Linear, Jira, Trello, Asana, Todoist, ClickUp, a tasks file or Floop). The **⋯** menu picks which of them Next up shows and which side of the board the panel sits on: left, right, top or bottom. It also has **Write it with your model**, off by default: your default model then writes the brief's sentences from what is waiting, what stopped and your ticket titles. Your to-dos and notes are not sent in the brief. An agent in your own chat can access to-dos when you ask, but not notes. Drag the panel's inner edge to resize it; double-click it to reset.

For Linear and Floop, Next up lists the open tickets assigned to the account you connected, and the **⋯** menu shows that account's name. Tickets with a due date come first, marked **Overdue**, **Due today** or with the day. To mark a ticket done or comment on it from the panel, turn on **Mark done and comment from here** under that tool in the **⋯** menu; it is off until you do. Then hover a ticket for the tick (done) and the pencil (comment).

Your own to-dos and notes are the default. To see another app's too, press **Add a to-do app** under your to-dos or **Add a notes app** under your notes. Todoist's open tasks then show under your to-dos, and your recent Google Docs (a product of the Google sign-in) under your notes. On a Mac, **Apple Reminders** and **Apple Notes** connect with one click and no account: macOS asks once whether Nekko Agent may control Reminders or Notes, and if you said no, turn it on in System Settings, Privacy & Security, Automation. Click one to open it in its app. Switch an app off in the **⋯** menu to hide it from Next up without disconnecting it.

Your to-dos and notes are kept by Nekko Agent on this computer, so every window shows the same list. A paired phone can read and change them for free while the computer is on. It also includes them in end-to-end encrypted sync through the existing **Saved prompts, modes and skills** switch under **Settings → Account → Sync** on eligible paid plans. Live paired-phone access and two-computer sync are not yet verified on this integration.

On iPhone and Android, swipe left from the right edge of the chat list or a conversation, or tap **Open Next up**. Your paired computer’s to-dos and notes float over the current screen. Swipe right on the panel, tap outside it, or use **Close Next up** to return.

**On your iPhone**, switch between **To-dos** and **Notes** at the top. Type in **Add a to-do** and press Done to add one; tap the circle to tick it off and tap its words to change them. Swipe a to-do or note left to delete it, and tap **Undo** right after to bring it back. Write a note in **Write a note** and tap **Save**; tap a note to edit it, and the change is saved when you leave it. Changes go straight to the computer and show in its Next up panel; changes made there or on another device show on the phone as they happen. The computer has to be on and connected, and changes from phones must be allowed on it (**Remote access → What phones can do**); no Face ID is asked per change. Nothing is saved on the phone to send later.

### Compact agent row and monitor controls

In the horizontal Agents row, the controls sit in a compact two-column strip beside the cards, leaving no unused band below them. Configure monitors stays within the window even when the dock is at either edge. Press Escape or click outside to close it. Dragging monitor headers keeps the scroll surface steady while the landing outline opens.

### Stopping agents and their watchers

Archiving or closing an agent stops its active work and cancels pending durable
watches, including watches owned by delegated descendants. The chat is retained
when archived. Minimize only hides a window and deliberately lets work continue.
In Dynamic View the board is laid out in zones: places that each hold one agent.
It starts with two side by side. New agents wait in the Agents list instead of
opening on the board. Click a zone to make it the active one (it gets a heavier
outline), then click an agent in the Agents list to show it there, or drag the
agent from the list straight into a zone. Clicking an agent that is already on
the board just switches to its zone. Each zone has a colour, shown as a small
square before its name and as a thin bar on the cards of the agents it holds. One plus on the right, aligned with the zone headers, adds an empty full-height column. Hover or focus it to see existing zones reflow around the new column preview; move away to cancel. Click to add it, then drag its header to move it elsewhere. There are no bottom plus strips. You can also choose **+ > Add agent zone** in the board toolbar to add and select an empty right-hand column without creating an agent or switching views.
Press a zone's name bar and move the pointer to start dragging it; a click without movement only selects the zone and does not lift it. Hold Shift at a board edge to span the
whole side, and right-click the name bar to change its colour, rename it or close it. Minimizing or archiving
an agent leaves its zone in place, dotted, until you fill it.
**Stop** stays available while a reply runs, even with a draft in the box. **Add to queue** saves the draft as a follow-up without interrupting. Choose **Interrupt and send now** on a queued message to stop the reply and start that message (the chat notes where the reply was interrupted), or **Send now** to start a saved message in an idle chat. To schedule work, open **+ > Automate**; Automate no longer takes up a separate place on the composer.
In Dynamic View (including Fixed grid), a window also minimizes automatically
when its agent finishes a successful reply. Errors and requests for input stay
visible, and Focused View keeps finished replies open. Select the chat in the
Agents list to restore a minimized window; this does not archive it.
Stop cannot undo tokens already consumed. A later intentional run can arm new
watches; a failed delegation should explain its failure and continue directly
when safe, never silently switch provider or model.

On desktop, active watches appear as compact rows after the last message in the
scrolling chat, not above the draft. Expand a row to see what will wake the agent,
open the PR if there is one, or cancel that watch without stopping the chat.
Subagent watches show who owns them. Clip watches show **Making a clip** and
the current stage; expand the row to find **Cancel clip**.

When an agent opens a pull request, Nekko watches it for you: at the end of the
turn it arms a watcher on every open PR the chat opened, whichever model or
harness the chat runs on (Claude Code included). The exception is Claude on a
Claude plan: Nekko can't start a turn there on its own, so it doesn't watch
those PRs; Claude with an API key or a cloud account is watched, and there
Claude Code can also set watches of its own. The agent wakes when checks
finish, a review arrives or a few hours pass, fixes what it can, and lands the
PR if you or the repository allow it; otherwise it tells you the PR is
merge-ready or what is blocking it. The row reads **Watching until
merge-ready**. While checks run, the row says so (**checks running**) without
waking the agent, so waiting costs no tokens. Nekko keeps re-arming it until
the PR is merged or closed.
Cancelling the watch stops it for that PR. To turn it off for every PR, go to
Settings › Git › **Issues and pull requests**, then turn off
**Watch each PR until it is merge-ready** under Pull requests.

Suggested response buttons are gone;
the gray draft placeholder and Right Arrow acceptance remain.

### Reading expanded tool details

Click a tool activity row's chevron to see its full inputs or task. Expanded
details wrap long paths, URLs and unbroken text to the chat width, while keeping
indentation and line breaks. Longer details scroll vertically inside a bounded
area. Tool inputs shown as JSON keep JSON escaping (for example, `\n` inside a
string); the display does not rewrite the original input. Watch prompts, results
and wake-up details wrap the same way on desktop and the Local Web UI.

### Resizing the side panels

**Live monitor updates.** Meter bars glide to new readings while the numbers update immediately. Rows in **Running**, such as agents starting and stopping, ease in and out. With reduced motion enabled, bars update immediately and rows only fade.

Hover the edge between the agent list and chat wall, or the edge beside Monitors, to reveal a bright vertical resize line. Drag it to change the panel width, or focus the separator and use the left/right arrow keys. The line disappears when you leave the edge; there is no permanent divider beside the agent list. Monitors starts at 248px wide and can be narrowed to 220px. Under its totals, Budget shows where the tokens went for the range: **Sent by you** versus **Background** (watch wake-ups, automations, automatic continues), **Main chats** versus **Subagents**, and **Cache reads** versus **New input**. Resize near that width to snap back, or double-click its separator (Home on the keyboard) to reset. In Focus, untouched new chats use a quiet, borderless frosted surface; reduced-transparency preferences restore a solid background.

### Customize your experience

Open **Settings > Look and layout** for the theme, fonts, motion, what the sidebar shows, mascot options, agent-wall layout, and What shows (a switch for each piece of a chat, beside a sample chat). Existing preferences are kept when controls move. Search in the settings rail finds controls across every section. Look and layout shows a small drawing of the app that changes as you choose, and opens the rest as pages of their own, with a way back at the top. Under **Density**, **Compact** fits more chats in the Agents panel by folding away the line that names each chat’s model; point at a chat to see it. Most other Settings pages are a short list of panels: click one to open it. Your own instructions to agents are under **Settings > Agents**.

**Customization**, in the account menu at the foot of the sidebar, gathers the most personal choices on one page: your theme, the **tone** of replies (Default, Friendly, Professional, Concise or Explanatory, each with a sample answer), what shows in a chat, and how working steps look while a reply is being written.

### The sidebar

The desktop sidebar holds **Agents**, **Automations**, **Library**, **Models**, **Code**, **Plugins** and **Settings**. **Code** is a group: click it to show **Git** directly below it, and click it again or press Escape within it to collapse it. **Fleet** appears below **Plugins** once your account has a fleet. **Training**, **Design** and **Memory** appear once you switch them on under **Settings > Developer > Experimental**. When the current page is tucked away, its heading stays highlighted. Drag an item, or press Alt+Up / Alt+Down, to move it among its neighbours.

Right-click any item (or a group) and choose **Hide** to take it off the sidebar. **Undo** on the notice brings it straight back; later, turn it on again under **Settings > Look and layout > Sidebar and places**, which lists every item in sidebar order. Agents and Settings are always shown. Hiding an item never turns the feature off: the command palette (Cmd/Ctrl+K) still goes there.

**Plugins** adds themes, panels, skills, connectors and layouts to the desktop app, and shows how much each one can do before you install it. See [Plugins](/docs/plugins).

**Fleet** shows which of your computers take work and the chats Fleet placed. It appears when you create or join a fleet under **Settings > Account > Fleet**. Its **Team** tab holds the fleet you share with people: computers, members and invitations. Sending work through Fleet needs a Nekko Cloud plan or a server of your own.

The first visit shows what Fleet does and walks you through it: connect your other computer, choose whether each one works **Always on**, **When free**, **Set hours** or **Never**, and send a first job. **Set up** at the top opens those steps again. **Set hours** takes days and times, such as 18:00 to 08:00 for nights.

**Computers** lists your connected computers and the ones your organizations list, each once, with the organizations it is in. If you are in two or more organizations, choose **All**, one organization or **Just me** at the top to narrow the list. A code-paired computer you share can still appear once with its allocation controls when code-free account access is off. Fleet hides an organization's computer details when you lose access to them. Organizations never see which others a computer is in.

**Map** draws every computer as a laptop, desktop, server or VM. A lit screen is working, a green light is free, and a faded one is asleep or not taking work. Drag to move, pinch or hold Ctrl (Command on a Mac) and scroll to zoom, or use the arrow keys. Choose a computer to see its work, its automations and when it takes work.

From your phone, open **Computers** and tap **Set up now on my computer** to open these steps on a computer you pick. If someone is using it, it shows a notification instead.

### Connecting a service

**Google, Microsoft, Jira, Linear, Trello and Discord** connect by signing in. Press **Connect an account** (or **Connect** or **Add account** on a service), choose the products (Gmail, Drive, Docs and Calendar; Outlook mail, Outlook calendar, OneDrive and Teams), sign in with the service in your browser, then choose what inside each one Nekko can read: calendars, Drive folders, Jira sites and projects, Linear teams, Trello boards, Discord servers. Everything starts ticked, and **Skip** keeps it. Add a second account the same way: each service lists its accounts on the Connectors page under its name, and an account row opens to a switch per product, **Choose**, **Sign in again** and **Remove account** (with Undo). Signing in as an account already there adds products to it. Everything is read only, with one switch you can add: on a Google account's Gmail row, **Save drafts and send email** is off until you turn it on. Turning it on opens Google for just that one permission on the same account. It lets your automations save a draft and, only after a step in the automation asks you first, send it. It cannot read, move or delete your mail, and chats never use it. Turning it off stops Nekko using it at once; Google keeps listing the permission until you remove it at myaccount.google.com/permissions. A phone cannot turn it on. A service shows **Reconnect** when its sign-in expires. If this build has no sign-in for a service, or you prefer a key, **Use a key instead** opens the key steps below. Teams messages need an organization admin's approval, and Discord needs a bot in the server to read messages.

Every other service in **Connectors** starts as one **Connect** button. Press it and the steps open one at a time: first a button that opens the page where you get a key, then a field to paste it into. Pasting a GitHub, GitLab, Linear, Slack, ClickUp or Floop key connects straight away; for the others, press **Connect**. Nekko checks every key with a real request before keeping it, and it stays on this computer.

- **GitHub**: if the GitHub CLI (`gh`) is signed in on this computer, the row says so and **Connect** uses that sign-in, with nothing to copy. Choose **Use a token** to paste one instead. Otherwise **Open** goes to GitHub's new-token page with the name and access already filled in: press **Generate token**, copy it and paste it.
- **GitLab**: **Open** goes to the token page with the name and the `api` scope filled in. For your own GitLab, enter its address first.

### Choosing repositories

A connected GitHub or GitLab row has a **Repositories** line with how many repositories it reaches. Open it to see them grouped under their owner (your account, each org, or each top GitLab group); open a group to see its repositories. Hover a repository and press **Remove**, or press **Remove org** beside a group, and Nekko leaves it out of **Add repository** and out of what the connector reads into a chat. A removed org's new repositories stay out too. Everything removed is listed under **Removed**, with **Add back**. This only changes what Nekko uses: the token's own access on GitHub or GitLab stays the same. Disconnecting forgets the choice.

A connected service's sample (from **Fetch sample**, or the check made when it connected) sits behind a **Sample** line with its count; open it to see the items. GitHub and GitLab show their **Repositories** line instead.

### Download progress in Model Server

When you download a model or install a managed runtime, its button immediately
changes to **Downloading…** and cannot be clicked again while the transfer is
queued, downloading or verifying. A progress bar appears beside the action;
it shows a percentage once all file sizes are known, and stays indeterminate
until then. **Verifying…** means the files are still being checked or installed.
Use **Downloads** to cancel a transfer. A failure or cancellation lets you retry;
other models and runtimes remain available while one downloads.

### Suggested follow-ups

On iPhone, a **Suggested follow-up** appears below the reply while your draft is empty. Tap **Use** to edit it before sending or dismiss it with **×**. In Simple mode, tap the configuration name to see the settings hidden from the compact row.

On desktop, **Suggested follow-ups** can offer relevant next messages such as **Inspect the saved PNGs directly** or **Try another image viewer**. Each raised button sends the words it displays; nothing is sent until you choose one. These suggestions are not questions from you or approval requests from the agent.

When delegation is available, use the small sliding toggle to choose **This chat** (the default) or **Subagent** before choosing a response. If you type your own message instead, send it with the normal composer controls; there is no duplicate routing-button row. Ask for a subagent in your message when that is what you want. Suggestions are optional and may not appear after every reply.

Starred models stay listed under their provider as well as in the model picker shortcuts. Either entry selects the same model. To reorder a monitor card, press its header and move the pointer; clicking without movement does not lift it or show a landing preview.

Automated watch follow-ups report what changed instead of repeating earlier verification details. The original evidence stays in chat.

### Link cards in chat

Ordinary web links in desktop chat and the Local Web UI appear as compact cards within the message. The card shows where the link goes without contacting the website. Click the label to open the link, or select the globe to load a live preview in chat. If the site blocks embedding, choose **Open in browser pane**. GitHub pull requests and issues still use status chips. A link to a preview server on your own computer (`localhost`) checks that the server is still running: a dev server an agent started stops with its chat, so if it has stopped the card says so and offers **Ask Nekko to start it again**, or shows the page itself when the chat made it as an HTML file.

On iPhone and Android, agent replies show pull requests, issues, websites, images, and designs as compact chips in the text. Tap a computer file or design to open its in-app preview, or tap an external link or image to open it in your browser. Small images already embedded in the reply can display inline. The phone does not load external sites or read files from your computer just to show the chips.

### Text formatting toolbar

Selecting text in the desktop or Local Web UI message editor opens a compact, single-row Markdown formatting toolbar beside the selection. Its pointer identifies the text being edited. The toolbar can extend over a neighboring agent pane, but stays inside the app viewport. Right-click still offers the formatting controls and clipboard actions.

On iOS, tap the keyboard-down button above the active chat’s message box to hide the keyboard without sending or clearing your draft. It stays available while the message box is focused, even when **Aa** collapses the formatting controls. Tap the message box to continue typing.

Development builds show the latest reachable release tag plus a `dev` suffix, commit distance and source hash, rather than the checked-in package version. Installed apps show their stamped release version. Restart development mode after pulling a version-identity fix or fetching new release tags.

Nekko Agent’s app icon uses a white cat on deep plum across desktop, browser and phone launchers. The desktop tray and notification icon use the same artwork. An already running or installed app keeps its bundled icon until you update and restart it; a development launch rebuilds its branded runtime when the icon changes.

On iPhone, **Settings > Simple mode > Working steps** works as on the desktop: Smart (the default) folds a conversation's steps behind one status line, which reads the agent's latest progress note while it works, and shows the steps when the opening request is about coding, with or without an attached folder. Tap the status or its caret to expand or collapse the steps and notes. A checkmark and **Completed 3 tasks**, for example, mean the turn finished successfully. In the chat list, a finished chat's sub-agents fold behind **N sub-agents**; tap it to show them. On Android the same choice is in **Settings > Customize > Working steps**, over two sample chats, and progress notes start folded as **Progress note**. On both, compacted context starts folded as **Conversation summary**. Tap to read the full text; tap again to fold it. Closing replies and messages asking for your attention stay visible. A new prompt appended after a context summary stays visible too. This behavior is pending native verification on the development branch (#2452).

## Managed dependency preparation (internal pilot)

Managed worktree chats do not run optional saved setup just because a chat opens or a checkout is restored. [How managed worktrees are prepared](projects-and-dependencies.md#how-managed-worktrees-are-prepared) explains when setup can run, what stays private and how the experimental controls work. Existing legacy checkouts keep their setup behavior.

The pilot is for daemon-managed macOS worktrees with built-in shell tools. npm, pnpm, uv, pip and Cargo start with private caches. They do not reuse your everyday caches, registry credentials, or compiler server. An offline cache miss is a stop, not permission to download. For an explicitly trusted group with **Reuse within this project**, clean checkouts at the saved source branch tip can reuse verified public-registry tarballs from a compatible npm lockfile. Setup and installed modules stay local to each worktree. Cache cleanup applies only to idle copies owned by the daemon, not your checkout files. Custom registries and project reuse for pnpm, Python and Cargo are not supported. A repository group is not a security domain. If an approved setup fails or is canceled, inspect the Agent commands output and any partial files before retrying. A successful run means the reviewed command finished, not that every dependency was verified.
