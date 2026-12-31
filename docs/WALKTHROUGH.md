# Nekko Agent walkthrough

A guided tour of Nekko Agent, from install to your first agentic edit. Screenshots
are from the running app.

- [1. Install](#1-install)
- [2. Connect a model](#2-connect-a-model)
- [3. The unified chat](#3-the-unified-chat)
- [4. The Context Inspector](#4-the-context-inspector)
- [5. Guardrails & sandbox](#5-guardrails--sandbox)
- [6. Projects & the codebase index](#6-projects--the-codebase-index)
- [7. Memory](#7-memory)
- [8. Connectors](#8-connectors)
- [9. The mascot](#9-the-mascot)

---

## 1. Install

**Download a build** for your platform from the
[Releases page](https://github.com/nekko-labs/nekko-agent/releases/latest):

| Platform | Artifact |
| --- | --- |
| Windows | `NekkoAgent-<version>-x64.exe` (NSIS installer) |
| macOS | `NekkoAgent-<version>-arm64.dmg` (Apple Silicon) |
| Linux | `.AppImage` or `.deb` |

**Or run from source:**

```bash
git clone https://github.com/nekko-labs/nekko-agent
cd nekko-agent
npm install
npm run dev          # launches the desktop app
```

Nekko Agent stores everything locally (under your OS app-data dir): settings,
sessions, memory, and a usage log. No account, no telemetry.

---

## 2. Connect a model

Open the **Models** tab. This is where Nekko Agent differs from most tools, local
model servers are first-class, not an afterthought.

![Models tab](screenshots/models.png)

- **Auto-discover local** probes `localhost:11434` (Ollama), `:1234` (LM Studio),
  and `:8000` (vLLM). Anything running is added with one click.
- Connected local servers and cloud providers are grouped, and the groups sit side
  by side when the window has room. The provider groups use the full window width,
  and each sits in a container with a faint border and tint in its colour (green
  for local, blue for cloud). A group is never split: when it has more cards than
  fit on a line, they wrap inside its own container.
- The row of providers above the list adds one: pick a provider by its name and
  its setup opens in place. **ChatGPT** and **OpenRouter** connect with one sign-in
  in your browser. Providers that only offer API keys walk you through three steps:
  open the provider's key page, bring the key back, and Nekko Agent checks it and
  connects by itself.
- For **Google Gemini**, choose Google Gemini and press **Open Google AI Studio**.
  Sign in with Google, create a key and copy it. On the desktop app the key is
  picked up when you come back to the window (only a key shaped like a Gemini key is
  read from the clipboard); in a browser, paste it. This is API billing, not a Google
  AI subscription sign-in: Google offers no sign-in that lets another app use your
  Google AI plan or create a key for you.
- **OpenAI API**, an **Anthropic API key** and **Ollama Cloud** use the same three
  steps. Any other OpenAI-compatible endpoint takes its address and key under
  **More**.
- For **Claude on Vertex AI**, choose the separate Vertex option, enter your Google Cloud project and location, and follow the Google Application Default Credentials instructions on the computer running Nekko Agent. No Claude subscription sign-in is needed.
- For **Ollama Cloud**, use an [Ollama Cloud API key](https://ollama.com/settings/keys). Requests go directly to Ollama's hosted service; no desktop app or model download is needed.
- For local **Ollama**, use **Local servers**. You can **pull** new models and **load / unload** them into memory right from the card. Existing local connections are not converted to cloud connections.
- The **Token usage** panel charts input/output tokens over time and breaks them
  down per model and per provider.

> Tip: set a default provider + model in Settings so new chats start ready to go.

> Can't find a setting? Click the search icon at the right of the **Look and layout** heading in Settings and type a word such as "prompt". A second after you stop typing (or straight away when you press Enter) the page scrolls to the first match and highlights it. Use the up/down arrows (or the arrow keys) to step through the rest, and the X or Esc to close the search.

### Example: connect an LM Studio server

1. In LM Studio, load a model and start its server (Developer → Start Server).
2. In Nekko Agent: **Add provider → LM Studio**, set the **Base URL** to your server,
   e.g. `http://10.5.0.2:1338` (you can paste just `host:port`, Nekko Agent appends
   `/v1` automatically). No API key needed.
3. **Test connection** → the model dropdown fills with whatever LM Studio is serving.
4. Pick the model in the chat header and go.

**Reasoning models** (Gemma, DeepSeek-R1, Qwen-thinking, etc.) are first-class.
When a provider exposes public reasoning text or a reasoning summary, the current
text appears in a **Thinking** preview above the answer, even with the working
steps folded. Private or encrypted reasoning is never shown. If no public text
is available after a tool finishes, **Tools finished. Waiting for the model…**
distinguishes the ongoing turn from the completed tool. Each tool's timer stops
at its own result; other unfinished calls and the overall reply clock keep going.
Thinking stays on for cloud models, even in chats saved with an old off preference.
The composer no longer has a thinking switch. Built-in local models default on and
can be configured under **More controls > Expert > Thinking** in the model settings.


---

## 3. The unified chat

### Defaults for new agent windows

The new-chat screen uses a full diagonal colour gradient with a subtle static grain layer to reduce banding, behind the glass composer. The background never animates or intercepts typing.

Choosing a model in a chat or in **Add window** remembers that model and its provider for the next agent window. Choosing **Auto** remembers Auto, not whichever model it resolves to. Browsing a provider or opening an existing chat does not change this default; existing chats keep their own model choices.

Successful changes to **Mode** settings, including **Effort**, **Permissions**, **Execution** and **Offline**, are remembered for new chats and windows, including windows opened on another screen. New chats keep their own snapshot; changing a default afterwards does not change their choices. Older chats that never saved an effort or approvals choice keep their existing app-default fallback. Folders and task content are never part of these defaults. **Incognito** and **Orchestrate** apply only to the current chat and start off in new chats. Incognito shows in the warning colour while it is on. It keeps the chat out of Nekko's and Claude Code's saved history, but a cloud model's provider still keeps what you send under its own rules; pick a local model to avoid that. Changing folders or the Claude account in an incognito Claude Agent chat can make Claude forget the conversation so far.

The **Mode** button opens the Mode panel. Saved modes run down its left side; the settings sit in three columns: **Environment** (run on your machine or in a Sandbox, whether edits go to a separate worktree, the chat's folders, its memory, and under **Run with every chat** the skills and saved prompts it always carries), **Privacy** (Incognito, Read other chats, internet access, approvals, tools, MCP servers and connectors) and **Approach** (orchestration and code mode). **Tools**, **MCP servers**, **Connectors** and **Skills** open a list out the panel's side.

The **MCP servers** and **Connectors** lists switch each one on or off for this chat and remember the selection for new chats. A server switched off here keeps running for your other chats, and a connector switched off here is simply not read for this chat's context. Neither list can turn on a server that is off in Settings or a service that is not connected; links at the bottom go to those pages. Sub-agents a chat starts inherit its effort, servers and connectors.

Click a saved mode to apply all of its settings to the chat at once. Change a saved-mode setting afterwards and the panel offers **Revert** or **Update** for that mode, or **Save mode** to keep the combination under a new name. Click the star beside a mode to start every new chat in it; click it again to return to the baseline app defaults. Starring or unstarring clears remembered manual Mode overrides; later changes are remembered again. A mode also remembers the chat's effort, MCP servers, connectors, project rules and memory. You start with four modes:

- **Cloud only**: the chat runs on cloud providers only. Its model menu lists only cloud providers, and the engine refuses a model on this computer.
- **Fusion**: Auto picks the model for each turn and may move a turn between your local and cloud models. It moves only to a model that is as capable or better, either because it is cheaper (a local model counts as free) or because the current provider's usage limit is spent. The turn says why it moved.
- **Local only**: models on this computer only, with the internet off: no web tools, connectors or MCP. Nothing leaves your computer.
- **Risky business**: for code you don't trust. The chat runs in a Sandbox container with no network, and asks before every action. With a local model the whole chat stays on this computer; with a cloud model, only the conversation with that model goes out.

Each setting now shows only its name and control; the explanation sits behind a small (i) icon beside the name and reveals itself on hover or keyboard focus, so a long panel stays scannable.

Under **Nekko router**, **Models run** sets the same thing by hand as the saved modes: click *Cloud only*, *Fusion* or *Local only*, and click the highlighted one again to stop pinning. *Local only* needs a local model and *Cloud only* a cloud one; when the chat's model doesn't fit, the panel says so and leaves the setting as it was, so pick the model first. A mode never includes your folders, and applying one that runs in a Sandbox opens the Sandbox setup first.

Type `/` in the desktop or local web composer to see **Skills** and **Saved prompts** side by side. You can also open **Saved prompts** or **Skills** from the composer’s `+` menu. Picking a saved prompt from `+` adds editable text after your draft without sending it; picking a skill attaches it as a chip. Choose **Save prompt** or **Save as skill** in `/` or `+` to name and edit what you want to reuse without sending the draft. After three similar plain-text sends in the same window, Suggestions offers to save the prompt or let you decline. Incognito chats don't contribute to the count or offer saving.

Under **Environment**, **Run with every chat**, **Skills** opens a searchable list of your saved skills. Add the ones this chat should always have (they go into its system prompt), and remove them with the X. With nothing typed it shows the five you use most; typing searches all of them. **Open Skills** goes to the Skills page. **Saved prompt** does the same for your saved prompts, adding them to the chat's system prompt. The old work modes (Better review, Design, Best output) are gone: a chat that used one now has the skills it named, and a saved mode that used one simply no longer has it.

**Orchestrate** under **Approach** opts this chat into coordinating work across agents and reviewing their results where delegation is available. It does not change approvals, routing permissions or whether the model uses a tool list or Code mode. Saved modes don’t store or reset it. On iPhone and Android, look in the chat’s model menu under **Run settings → Approach** in Detailed view.

**Project rules** decide how much of a repository's own agent instructions the chat reads. The Mode panel no longer has a control for them: every chat reads *Rules*, unless a saved mode you made earlier set *Root files* or *Off*, which it still applies.

- *Rules* (the default): the root `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.windsurfrules` and `GEMINI.md`, plus the rule folders other agent tools use: `.agents/rules`, `.claude/rules`, `.cursor/rules`, `.kiro/steering`, `.windsurf/rules`, `.github/instructions` and `.github/copilot-instructions.md`. A rule that applies everywhere goes into every turn. A rule scoped to some files (Claude's `paths:`, Cursor's `globs:`, Copilot's `applyTo:`, Kiro's `fileMatchPattern:`, Windsurf's `glob` trigger), a rule with only a description, and an `AGENTS.md` in a subfolder are listed in a short **Project rules index** instead; the agent reads one when it works on matching files, and its full text goes in when you attach a matching file. Manual rules are left out until you attach them.
- *Root files*: only the root files, as before rules folders were read.
- *Off*: no project guidance at all, for a repository whose instructions you do not trust.

**Memory**, under **Environment**, decides which of your memory notes the chat reads: *Everything* (global and this chat's folders), *Project* (only the folders') or *Off*. An incognito chat reads no memory notes whatever this says. Sub-agents inherit both settings. **Folders**, beside it, is the same folder picker as the composer's.

**Read other chats**, under **Privacy**, lets the agent search your other saved chats on this computer and read one, for something you discussed or decided before. It is on unless you switch it off for a chat. It reads only what you and the assistant wrote (no tool output or pictures), never an incognito chat, and never a sub-agent's or an automation's. Turning **Incognito** on switches it off for as long as incognito is on; turn incognito off and your choice is back. It is also off in a Sandbox.


A successfully completed reply should not retain a stale **Reply interrupted** warning. When the final transcript records successful completion, that terminal record takes precedence over missing older tool bookkeeping. Explicit interruption markers, provider failures, and intentional stops remain visible; the app does not rewrite your transcript to dismiss them.

The left navigation panel curves into its tails about 10px beyond the icon rows, with matching curves at both ends. Opening a wall window reveals the incoming window and slides existing windows aside, without a separate corner-resize animation. Reduced motion disables the wall transitions.

On the Agents wall, the agent, image, and terminal icons with small bottom-right **+** indicators create new windows. A subtle divider separates them from the **Focused** and **Dynamic** view modes. Dynamic uses a lightning bolt icon. For an even grid, turn on **Fixed grid** in **Settings > Look and layout > Agents wall**; it picks its own rows and columns to fit how many windows are open. Single agent and Multi-agent are picked in the **View** menu. The existing **Ctrl/Cmd+Shift+1**, **2**, and **3** shortcuts still select Focused, Dynamic, and Grid respectively; saved Grid layouts reopen unchanged. In Focused view, **New agent** fades straight into the new chat's prompt; once you send your first message, the composer expands into the full chat. When the wall has no windows left, it switches to Focused and shows that same new-chat prompt (reusing an unused chat if you have one) on a glass composer, so there is always somewhere to type. Focused mode hides the individual window title strip and outer border; Dynamic and Grid retain their window controls. Agents and Monitors use short reversible transitions, disabled with reduced motion. The right-hand dock is headed **Monitors**. Inside a window header, the larger accent-colored **Focus** icon sits immediately beside Minimize and opens that window in Focused view. Minimize removes only the wall window, keeping the chat in the Agent panel. The left navigation keeps its position and tint, with broad curved wings above and below the destinations.

The **Chat** tab is the heart of the app. There are no separate "chat", "cowork",
and "code" modes, it's one thread. Ask a question, or hand off a task and let
Nekko Agent act on your machine through tools (read / write / edit files, glob, grep,
list dirs, run shell commands).

![Unified chat](screenshots/chat.png)

- Pick the **provider and model** from the header dropdowns at any time.
- Assistant messages render **markdown and code**; every **tool call** the model
  makes shows up as a card so you can see exactly what it did.
- Streaming is live; hit **Stop** to abort a turn.
- **Tools** shows a friendly action label, the literal tool name and a full wrapping description. Search matches labels, names and descriptions. Use the checkboxes to enable tools; keyboard focus and Space activation are supported. The menu (in the agent window's footer) lists the agent's tools by category: File system, Shell & processes, Desktop, Online, Agent and MCP servers. Turn single tools or a whole group on or off for this chat.
- The **globe** beside it blocks the internet for this chat (local models only). Online tools (fetching pages, the browser), MCP servers, connectors and sub-agents are turned off; file, shell and desktop tools keep working. Shell commands are not network-sandboxed, so a command can still reach the network.
- In the model picker, a local model shows its short name with the file it lives in beneath.
- Answers to the agent's clarification questions stay visible in the chat as Q/A replies, including when reopening an existing conversation. Selected choices and your typed note remain visible; skipped questions say they were not answered. These reply rows do not create another prompt or offer edit/rewind actions.

**Keyboard shortcuts**: Nekko Agent has a command palette (think Cmd-K everywhere):

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + K` | Open the command palette |
| `Ctrl/Cmd + N` | New chat |
| `Ctrl/Cmd + F` | Find in this chat |
| `Ctrl/Cmd + \` | Toggle the context panel |
| `Ctrl/Cmd + Shift + E` | Archive the focused agent chat |
| `Ctrl/Cmd + Shift + M` | Minimize the focused agent or terminal board window |
| `Ctrl/Cmd + Shift + Delete` | Delete the focused chat or close its terminal, with confirmation |

Typing in the palette also finds settings, including partial words (`notif`, `git base`). A switch or choice shows its control right in the row, so you can change it without opening Settings: click it, or highlight the row and press **Enter** to flip a switch or step to the next choice (**Shift+Enter** steps back). The palette stays open after a change. A matching Settings group (for example **Settings: Safety** for `guardrail`) opens Settings at that group.

![Command palette](screenshots/command-palette.png)

**Find in this chat**: click the magnifier in the chat window's header (the first icon, left of Changes and Files), or press `Ctrl/Cmd + F`. A small bar opens at the top right of the conversation. Type a word or phrase and every place it appears is highlighted, with the one you are on in solid yellow and a count that always starts at **1 of 29** (the first match from the top). Matching is by whole word and ignores case, so `scroll` finds *Scroll* and *SCROLL* but not *scroller* or *autoscroll*. Use the up and down arrows (or **Enter** / **Shift+Enter**, or the arrow keys) to step through matches; they wrap around at the ends, and a match far up the conversation is brought into view. **Esc** or the **X** closes the bar and clears the highlights. It searches the message text you see, not tool steps, reasoning or link addresses. On the Agents wall each window has its own magnifier in its title bar, and the shortcut from the shared composer searches the window it is talking to.

**Copy and paste in a terminal.** Right-click a terminal for **Copy**, **Paste**, **Select all** and **Clear terminal**. On Windows and Linux the keys work the same way as in Windows Terminal and VS Code:

| Shortcut | Action |
| --- | --- |
| `Ctrl + C` | Copy the selection; with nothing selected it interrupts the running program, as always |
| `Ctrl + Shift + C`, `Ctrl + Insert` | Copy the selection |
| `Ctrl + V`, `Ctrl + Shift + V`, `Shift + Insert` | Paste |

On macOS, `Cmd + C` and `Cmd + V` copy and paste, and `Ctrl + C` always interrupts. The read-only Agent commands log can be copied but not pasted into. **Clear terminal** clears the screen and scrollback in the window only; the shell keeps running.

---

### Add windows and read the dock

The Agents toolbar provides direct **New agent**, **New image session** and **New terminal** actions, with no ellipsis or overflow button. The empty wall can still open the full window picker. Its Chat, Media and Terminal categories remain horizontal; opening it does not change the wall layout.

Each repository heading in the Agent panel also has a **plus** button for a new agent chat and a **terminal** button for a new shell in that repository. These actions use the repository you clicked, not another selected or default folder. In Focused view, the new window becomes visible; other layout modes stay unchanged. On narrow screens, the agent list closes after successful creation so it does not cover the result. If a wall filter would hide the window, it switches to All. The controls wait for creation to finish before accepting another click for the same repository, and failures show an error you can act on and retry.

Utilization lists each enabled cloud provider on its own row, with its logo. In Budget, choose today, 1wk, 1m, 6m, 1y or all-time; the active range is tinted. Budget splits **Actual spend** (metered API and cloud usage only) from **Theoretical spend** (what local models and subscriptions saved at API prices). Both, plus tokens, the top paid agent, local tokens and compared model membership, follow that UTC range, not lifetime totals. See [usage limits and prices](/docs/usage-limits).

These 2026-10-13 changes are implemented and unit/fixture interaction tested. Matching captures exist, but image/motion inspection remains pending; earlier walkthrough pictures are not visual proof of this batch.

### Read subagents in the Agents panel

Agent titles are semibold so they stand out from their metadata. Each subagent beneath a parent shows its own saved model first, followed by its provider; hover for the full model ID. Clicking a child still opens that child's chat.

The panel shows two children per parent by default. **Show more (N)** reveals the rest with an accordion; **Show less** returns to two. Under **Settings → Look and layout → Agents page**, turn on **Always expand subagents** to start lists fully expanded. Turn it off for the two-row default. The setting is saved; individual Show more/Show less choices are temporary and do not change it.

### Find a chat

The magnifier beside **+** at the top of the Agents panel opens a chat finder. It starts with your latest chats, newest first, each with how long ago it was used (days up to 30, then months). Type to filter by title, first prompt or latest reply; the search runs once you pause typing, or straight away with Enter or the Nekko button. Click a chat (or press Enter) to open it. **X** or Esc closes the finder. Incognito chats are never listed.

### Archive, minimize, and delete

Hover a window's lifecycle buttons to see the action and hotkey. Shortcuts target the window you are using, not every chat. The **archive** button (a box) in a chat window's top-right corner and on its card is **Archive**: it closes the window and keeps the chat under its group's **Show archived** control in the left Agent panel until you delete it, where you can read or restore it. The **X** after it is **Close**: it stops the agent and takes the window off the board, but the chat stays in the Agent panel, not archived. **Minimize** also keeps the chat there and lets the agent keep working. A long archived list shows 50 chats at a time, with **Show more** for the next 50. Right-click an archived chat there for **Restore chat** or **Delete forever** without opening it. Archiving never deletes; **Delete** is a separate trash action. Agents you have not touched for a month are archived for you the same way; change or turn this off under Settings → **Archive idle agents after** (1 week, 2 weeks, 1 month, 3 months or Never). Pinned, running, waiting and sub-agent chats are never archived automatically. **Minimize** removes only the board window: the item remains in the Agent panel, and a terminal keeps running. Terminals do not have an archive; **Close** ends their process.

Settings has **Show tips**, enabled by default. Your first archived chat highlights Show archived with a dismissible explanation. On a narrow screen, the existing agent list drawer opens automatically to reveal Show archived without taking focus. If you close it, the highlighted Agents button lets you return to the destination. Opening or closing the drawer does not dismiss the tip. Turning tips off does not disable deletion warnings. The in-app delete dialog offers **Skip future deletion confirmations**; only choose it if you want permanent deletions without another prompt. Re-enable **Confirm deletions** in Settings at any time. General chats no longer display a redundant missing-project label.

### Manage local chat history

Settings → Account → **Storage** shows local conversation and command-log storage, plus the number of archived chats. Archived chats are never automatically deleted. At 1 GB or more, a banner suggests clearing old history or opening **Nekko Cloud sync**. Sync is separately opt-in and does not automatically free local space. The measurement excludes models, caches, project files and other app data.

Choose **Today**, **Last week (past 7 days)**, **Older than 2 weeks**, **Older than 1 month**, or **Older than 6 months**, then **Clear history…**. Review the selected range and confirm **Delete permanently**, or cancel without changing anything. This confirmation is always required, even if individual deletion confirmations are disabled. Only archived chats in that last-activity range are removed, together with their command logs. Active and running chats, project files and settings are kept. Today starts at the computer/server's local midnight; month ranges use calendar months. **Refresh storage** updates the measurement after other activity.

### A composer that follows your draft

In the Agent board, one docked composer targets the selected agent window.
Click another agent window to write in that chat's context, or use the dock picker
to move the composer above or below the wall.

The reply editor grows with new lines and wrapped text, then shrinks when you
delete them. In the bottom dock it grows upward, leaving the agent board above
it in its own scroll area. Once the draft reaches the height cap, only the editor
scrolls; the header, send controls, queued prompts, images and skill rows stay
inside the composer ring. A saved manual height remains a preferred minimum,
not a ceiling that prevents a longer draft from growing.

Drag the line above the composer to resize it. It snaps to two points: its
default size and full size. Release near either one and it lands exactly there.
Snapping back to the default clears the saved height. Double-click the line to
reset it any time.

### Continue after an interrupted tool

After Stop or an interrupted delegation, either type a follow-up or use Resume.
Both paths repair incomplete tool-result history before the next model request.
Saved real results are retained; missing results are marked interrupted rather
than silently rerunning the tool. A typed follow-up stays your own saved message.
While a reply is running, queue your follow-up or interrupt the current reply;
a second direct send is rejected without discarding the queue.

Delegation still waits synchronously for the child. Parent-callable child status
and cancellation while waiting are planned, not available through this repair.

### Follow delegated work without opening every detail

Delegation cards start collapsed, including while a child is working or returning
a large result. Their compact, plain-text activity sentence shares its status
with the plan's sub-agent list and the working-subagent indicator:

- **Working**: the child is thinking, writing or using a tool.
- **Waiting**: it needs an answer or approval, or is waiting to retry.
- **Completed**, **Failed** or **Stopped**: recorded terminal events, not guesses
  based on the presence of a stored reply.

Expand a card to read the full task and result in bounded scroll areas. This does
not resize the entire agent window. Summaries use existing local events, without
an extra model request or additional transmission.

Live card-to-child matching is best effort, using the parent, title and creation
time. There is no authoritative spawn-call child ID yet. Ambiguous matches and
historical calls without observed events do not borrow another child's status;
they retain a task summary or report that no current run status is recorded.

### Attach photos, videos and any file

The **+** button beside the message box opens a menu with an icon per row:
**Photo / Video**, **File**, **Folder** and **Skill**. Photo / Video follows the
model you picked: a model that takes images (Claude, GPT-4o and later, Gemini,
Llama vision, LLaVA, Qwen-VL and friends) gets the row enabled; a text-only model
greys it out and the menu says why, so a picture is never attached to a model that
cannot see it. Video input is rarer (Gemini, and OpenRouter models that list it);
when only photos are accepted the row says *photos only*. For a local model the
app cannot classify, the row stays enabled and the first send tells you.

You can also **paste** (Ctrl/⌘+V or right-click → Paste) or **drop** anything
onto the message box: a screenshot, a clip, a PDF, a Markdown file, a
spreadsheet, a file copied from Explorer or Finder. Photos and videos the model
can see travel with your message. Everything else becomes a file attachment: a
file copied from disk is attached in place, a pasted blob with no home (an image
copied from a browser, a PDF from an email) is saved under the app's data folder
first. Files whose bytes the model will not read (PDFs, Office documents,
archives, or a photo for a text-only model) still appear in the strip above the
message box, marked **name only**, so nothing disappears silently. Videos are
capped at 40 MB in the message; larger ones can still be attached as files.

### Code in your draft

In the desktop and Local Web UI message box, multiline code can use a single backtick on a line of its own before and after the code, or the usual triple-backtick fences. The editor highlights code without changing its source: delimiters, whitespace and line endings stay in your draft and the message you send. Inline backticks still work as before. Highlighting never runs code or treats it as HTML. This does not change Markdown rendering in replies.

### Diagrams, tables and code in replies

Replies render Markdown: tables, code blocks with a copy button, images, and
fenced ```` ```mermaid ```` diagrams drawn directly on the chat background.
Each diagram starts in **Smart**. Hover or tab to the palette beside Copy and Expand, or tap the palette on iPhone or Android. Choose **Fun** for plum and sunset gradients, **Colorful** to distinguish roles, or **Flat** for solid blocks without shadows. The choice applies to this diagram and its expanded view without changing the source or requesting another reply.
Hover anywhere over a diagram or tab to its controls for **Copy**
(the Mermaid source) and **Expand**, which opens it in a full window where the
mouse wheel zooms, dragging pans, and a double-click resets; Escape or Close
returns to the chat. The assistant is asked to reach for a diagram when it
explains a flow or a structure, a table when it compares, and a code block for
anything you might copy.

### Pick from a reply's suggestions

When a reply offers several independent suggestions (cleanups, follow-ups, a
plan's optional steps), the agent can list them as choices: a checkbox for each,
with any it recommends already ticked. Tick the ones you want, add a note if you
like, and press **Send** (or Enter in the note). Your next message is your picks
in words, for example "Do these: 1. Remove the unused flag 2. Rename fetchAll",
then your note. The list then locks and shows what you picked. If you answer in
your own words instead, it locks with nothing ticked. Ordinary task lists
(`- [ ]`) in a reply stay plain. This works on desktop and in the Local Web UI;
the iPhone and Android apps show the choices as a plain list for now. Nekko's own
agents, Claude Code chats and agent apps such as Codex are all told about it.

### Photos from the web

When the agent finds a picture while searching or browsing ("what does the
HAMILeX MH-853 look like?"), it can show it in the reply. Several photos in a row
appear as a gallery. Photos load as you scroll to them, a few at a time.

Click a photo (or any image in the chat) to open the **photo viewer**: the
picture as large as the window, with **Copy**, **Save…** and **Close**, and for a
gallery the **‹ ›** buttons or the arrow keys to step through. Right-click a
photo for **Copy image**, **Save image…**, **Copy image address** and **Open
original in browser**.

How it stays safe: the chat never loads a web address itself. Nekko fetches the
picture for it, only from public websites (never this computer or your home
network), only real image files (PNG, JPEG, GIF, WebP, AVIF) up to 10 MB, and
without your cookies or logins. As you scroll or reopen a chat, nearby photos load automatically
if their address came from a search, a page or your own message. GitHub attachment
images and PR screenshots published through pr-media also load this way. Other
unverified addresses show the site they would contact. **Load image** loads just one image. Below it, “Automatically load images from this source?” groups **Always load** and **Ignore**. Both choices remember the exact HTTPS host and port across desktop chats on this device. Ignore also blocks verified images. Use **Reset** on a card to restore the default behavior.

### Plan and capacity at a glance

The plan icon in an agent window opens or closes only that chat's plan, sub-agents and queue panel. Each chat remembers its own choice locally. Narrow windows fold the panel automatically without changing that choice.

The context-window gauge is a ring beside the count (`125k / 200k`): green below 60% full, yellow from 60% to below 85%, and red at 85% or higher. Hover or focus it for what fills the window. Counts remain estimated; an unknown window limit stays neutral.

The chat's **effort** sits beside the model as a small dial, one notch per level the model takes. Click it for a larger dial and a button per level, or step it with the arrow keys.

**What shows.** Settings > Look and layout > In a chat > What shows has a switch for each piece of a chat (the phones still have Simple and Advanced). The **Hardware strip** adds a strip of dials under the title for CPU, memory, each GPU and VRAM (with temperatures where the machine reports them, and only the monitors switched on in Settings) and how many models the Model Server holds. Click the strip for larger dials and the loaded models, each with where it runs, its context and memory, and a jump to its settings. It shows while a local model runs, and the choice is kept on this computer for every chat.

In Agents, the Hardware panel names each detected GPU and shows its own utilization. Missing readings say Unavailable rather than zero; switching monitoring off says Monitor off. VRAM remains the aggregate memory reading across devices. Where your machine reports them, CPU, Memory and each GPU row also show a temperature at the right of the label, orange from 80°C and red from 90°C. NVIDIA cards report theirs through their driver; Linux reads its hardware sensors; on Windows the CPU reading comes from the ACPI thermal zone, which many desktops do not publish, so it can be missing there.

**Using more than one screen.** In Dynamic view, the screens button at the right end of the wall toolbar shows how many screens are in use. Hover it to see your screens in a row: click one to open a full Nekko window on it (it swipes in from the left edge), click again to close it (it shrinks into the right edge). The main window's screen is always on. Each screen's window has its own left navigation, toolbar and wall, so one screen can show agents while another shows Settings. Under **View options**, choose **Prioritize empty windows** to send new agents to an empty screen first, or **Prioritize the main window** to keep new agents on the main screen. A window always keeps the agents you start from it, and your screens are reopened the next time you launch.

## 4. The Context Inspector

The right-hand panel (toggle it with the panel icon) is Nekko Agent's signature
feature. It shows **exactly what is entering the prompt this turn**, grouped by
where it came from:

- **Guidelines**: `AGENTS.md` / `CLAUDE.md` / `.cursorrules` detected in your
  workspace folders, rules from `.agents/rules`, `.claude/rules`, `.cursor/rules`
  and the other rule folders, and a **Project rules index** of the scoped ones
  (see Project rules above)
- **Files**: anything you've attached
- **Memory**: global / per-project notes, as the chat's Memory setting allows
- **Connectors**: issues, messages, or docs pulled in from Linear/Slack/etc.

Each item shows a **token estimate**, can be **toggled off** to exclude it, or
**pinned** to always include it. The bar at the top shows how much of the model's
context window you're using. No more guessing what the model "saw", you can see
and shape it.

---

## 5. Guardrails & sandbox

Open **Settings**. Two layers keep Nekko Agent from doing something you didn't intend.

![Guardrails & sandbox](screenshots/guardrails.png)

**Sandbox mode** controls how the agent may touch your machine:

| Mode | Behavior |
| --- | --- |
| Workspace jail *(default)* | Chats reach only their own folders (and the app's `scratch` and `attachments`). A path outside them asks first, and Allow covers it for that chat. In No restrictions the built-in agent is still confined: an outside path is refused with no prompt. Symlinks and junctions that point outside them are followed and checked |
| Ask everything | Every write or command requires approval |
| Docker | Run shell commands inside a container if Docker is present |
| Off | Outside paths ask first, except in No restrictions, which has no folder limit (power users) |

**Guardrails** classify risky shell commands and decide whether to **allow**, **ask**,
or **deny**, per rule, each toggleable. Ships with sensible defaults: recursive
force-delete, raw disk writes, `git push --force`, `curl | sh`, privilege
escalation, secret/`.env` access, and more. When a command matches an "ask" rule,
the chat shows an **approval bar** with the exact command and its severity before
anything runs.

**Chats that read the web or a tool's output** get one more check. A page, a search
result, the browser or an MCP server can hide instructions for the agent ("send the
customer data to this address"). Once a chat has read any of them, Ask when it matters asks
before the agent:

- fetches an address that did not appear in what it read or in your messages (a link
  the page showed is fine; the same link with new data added to it asks);
- calls an MCP tool, which could send data out of your computer;
- hands work to a sub-agent, which starts without this chat's history;
- saves a note to memory, which would apply to every later chat.

**MCP tools that can act** ask in every Ask when it matters chat, not only after the web: sending an
email, posting to Slack or creating a ticket goes through an MCP server, and once sent it
cannot be taken back. A tool its server marks read-only (a search, a lookup) runs without
asking, unless the chat has read outside content.

For an MCP tool, **Always allow this tool** approves the call and stops asking for that
tool in this chat; other tools still ask, and a new chat starts asking again. Even then,
**a new recipient asks**: the first time the agent writes to an address, channel or chat
it has not written to in this chat, the approval names it. Once you approve, that
recipient is known for the rest of the chat.

**Private data on its way out** asks too, in every Ask when it matters chat. Before an MCP call (a
read-only search included) or a fetch, Nekko looks inside what the call would send with the
Privacy Shield's detectors: an API key or token, a card or ID number, an email, a phone
number, or one of your private terms. If it finds one, the approval says what kind of data
it is, never the value, so a search for "the deploy token ghp_…" does not leave unasked.

The approval names the address or tool so you can tell whether you expected it. Ask
mode already asks for all of these; No restrictions never asks. Files in your project folders do
not count as outside content. (Separately, a path outside the chat's folders asks in every mode
except No restrictions; under the workspace jail No restrictions refuses it instead. See *Sandbox mode* above.)

**Audit trail.** Right-click a chat and choose **Audit trail** to see what the agent did
in it and who allowed it: each turn, each tool it ran and what that touched (a file, a
host, a program, an MCP server), each approval and whether it was given on this computer,
on a phone, in Telegram or skipped by No restrictions, when the chat first read outside content, and
what the Privacy Shield hid. **Approvals** shows only the decisions. The trail never holds
what the agent read or sent, an incognito chat keeps none, and it is deleted with the
chat.

---

## 6. Projects & the codebase index

The **Projects** tab manages your workspace folders, and yes, **multiple roots**
are supported. Each folder is indexed for files and code symbols (functions,
classes, interfaces, types) so the agent and search have a fast map of your code.

![Projects & index](screenshots/projects.png)

- **Add** a folder and it indexes in the background.
- See **file + symbol counts** and index status per project.
- **Search** across the indexed files instantly, or browse the file list with
  per-file symbol counts.

**See what a chat can work in.** Configurations lists the chat's folders and repositories, the main one first.
Point at one and click × to take it out, or choose **Add or change** to connect more.

**Start every new chat with the same folders.** In that list, click the star beside a
folder or repository. New chats connect every starred one; the first you starred is the main folder,
where the agent works. With none starred, a new chat uses the last folder you worked in. A folder this
computer no longer has is skipped, and a chat with no folder still opens, so you can add one there.

**Continue here**, on a chat that belongs to another computer, copies the conversation into a new chat
on this computer. It uses this computer's default model, starred folders and saved mode, not the other
computer's.

---

## 7. Memory

The **Memory** tab is a simple, durable knowledge base stored as plain markdown.
Keep **global** memories (preferences, conventions) and **per-project** memories.
Entries are surfaced in the Context Inspector and injected automatically, so Nekko
Agent remembers how you like to work across sessions. The Mode panel's **Memory**
setting limits a chat to its project's notes or to none, and an incognito chat
reads none.

---

## 8. Connectors

The **Connectors** tab links external sources so their content can be pulled into
context. Watch the status under the service name during setup. **Waiting for you**
means the next step needs your input. For a connected service, open **Details**
to see the connection method and any recent check. **Check connection** tries a
read without saving the results. A failed check keeps your settings so you can
retry. **Browse resources** lets you choose what to save. The page is grouped by
kind:

- **Git providers**: GitHub and GitLab.
- **Project management**: Linear, Jira, Asana, Trello, ClickUp, Todoist, Floop
  and a local tasks file.
- **Chat and email**: Slack, Discord, Microsoft Teams and Gmail. Where Slack sign-in is
  available you sign in in the browser and Nekko acts as you there: an automation's posts
  appear under your name. A bot token still works, and posts as the app instead.
- **Docs and files**: Google Drive.
- **Gateways**: [Hypergate](https://hypergate.app), which runs your MCP servers
  behind one endpoint and keeps your API keys in a local vault. **Connect** first
  looks for it on this computer. If it is running, Nekko Agent connects at once
  and the row shows its version and how many servers it manages. If it is
  installed but stopped, **Start Hypergate** starts it and then connects. If it
  is not installed, **Get Hypergate** opens its site.
- **MCP servers**: the servers set up in **Settings → MCP servers**. **Manage**
  opens that section to add or change one.
- **Messaging channels**: Telegram, to message your agent from your phone.

---

## 9. The mascot

**Nekko Agent** is the 8-bit cat that lives at the edge of the window. It waves to say
hello, peeks in from the side, and **"makes cat biscuits"** (kneads its paws) while
the model is thinking. Don't want it? Toggle it off in Settings → Look and layout.

---

## 10. Appearance and page recovery

Nekko Agent starts in your system's light or dark mode. Leave the theme on
**System** in **Settings → Look and layout** to follow system changes, or choose a
light or dark preset to keep that look. The pixel Nekko in the desktop's top
bar stays the same as you move between pages; the heading names the page.

If Settings or Model Server cannot load, the page shows the problem and a
**Try again** button. On desktop, start a stopped service from the tray menu,
then retry. In the Local Web UI, check that the Nekko service is running.
Existing content stays visible when a refresh fails.

Agent shell commands are noninteractive: stdin closes immediately, so prompts
receive end-of-file rather than waiting for an answer. The shell tool has a
120-second execution limit and up to five seconds of stop cleanup; use
`start_process` for long-running jobs. On Windows, `date /t` displays the date;
bare `date` asks to change it. If a command appears stuck, Stop cancels its turn
and requests process-tree termination. An unresponsive OS process may still
need separate inspection even after the tool reports cancellation.

When you stop a reply, **Continue** picks it up from the saved work, and **Edit
message** opens your message to change and send again. Change the model, effort or
another composer option first and the button reads **Continue with changes**.

A failed chat reply preserves completed steps. **Retry** continues from saved
history, and you can send a new message instead. For Anthropic requests, Nekko
bounds supported outgoing image copies to 1568 pixels per side, including old
attachments and screenshot evidence. This prevents the stricter image-dimension
limit in requests with more than 20 images from trapping subsequent replies.
Saved originals are not resized or removed. Oversized animated images may be
sent as a static PNG. Corrupt or unsupported files, image-count limits, payload
size and context limits can still cause rejection; retrying those unchanged
inputs is not a guaranteed recovery. If such an error persists, use a new chat
with valid, smaller attachments and include the exact error in a bug report.

If a page or section cannot be displayed, use its **Try again** button to
reopen it. Navigation stays available so you can move to another page. If the
problem persists, include the displayed error and your app version and OS in
a GitHub issue.

---

Questions or ideas? Open an issue on
[GitHub](https://github.com/nekko-labs/nekko-agent/issues).

### Reordering project groups

Drag a project group header in the agent panel onto another group to place it before that group. A quick gap opens above the hovered group (beside it in the horizontal panel) and closes when you move away. You can drop on either the header or an agent card in that group. The project order is saved. Dragging an individual agent card still reorders or moves that agent, rather than the whole group.

### Agent window controls

Changes is the leftmost header control. When the agent edits files it uses a muted background without an outer glow and shows added/deleted line totals plus the changed-file count. Click it to review the diff. Zen focuses that window; a small divider separates this action from the Files, Browser and Logs panel buttons. The activity icon is at the top left before the numbered agent icon.

**Agent Monitor** opens the plan, sub-agents and queued prompts rail. Its control-panel button has a visible label and shows only while the rail is minimized; the conversation starts below it so it never covers your first message. With the rail open, the minimize button at the far right of its header puts it away again. Its **Project** group lists the work your project tracks: open items from a connected Linear, Jira, Asana, Trello, Todoist or ClickUp (one tab each), or, if none is connected, the unchecked items in the chat folder's `TASKS.md` (or `TODO.md`, `BACKLOG.md`, `ROADMAP.md`). Click an item to put it in the message box; nothing is sent until you send. The old header context button is removed; use Ctrl/Cmd+\ or the command palette's Toggle context panel command instead.

## Reports and artifacts in chat

Nekko asks every model for self-contained HTML instead of text wireframes, even for a single example dialog. Saved designs open from their file links. If the model cannot save a file, a complete HTML document in a closed html code block can appear as a static preview in a finished assistant reply. Use **HTML source** to inspect or copy it. Fragments and Sandbox chats stay code-only. Inline Mermaid diagrams follow their proportions and available space. Use **Expand** and zoom for dense charts in narrow panes.

On desktop and in the Local Web UI, table links stay compact so headers and values have room. Scroll a wide table sideways within the reply. Agents are encouraged to show inline Mermaid diagrams when they help explain an architecture or technical feature, not for every answer.

In a Markdown file preview, remote images load as you scroll near them. Turn off **Auto-load images** in the preview toolbar to contact a source only when you click **Load image**. If an image fails, the same button tries again. The source host appears below the button.

**Library** in the left rail collects reports, pages, designs and other output files across your recent chats. Its first-visit guide explains how files get there; reopen it any time with **Library guide**. The slider at the top shows **All** or one kind (Web pages, Documents, Designs and so on). Under All each kind is a group you can fold away from its heading. **Designs** always comes first, then the kind that matches your answer to "What do you mostly do?" in setup. The slider in the top right picks the layout: **List** spreads the list across the page, while **Small icons**, **Large icons** and **Full cards** keep the list on the left and show the newest files of each kind as previews beside it (**See all** opens the whole kind). A page or image shows as itself: an HTML page runs, laid out at a desktop width, shrunk to its tile and held still, offline and unclickable, and only once its tile scrolls near the screen; an image shows as a small still picture. Markdown and plain-text documents show their actual first-page content. Document and image thumbnails load only near the viewport and share a bounded in-memory cache, so changing layouts or returning to Library can reuse them without rereading the file. Images are reduced to at most 640 pixels on their longest edge; the cache is cleared when the app reloads. List rows use compact file-type icons. PDFs, Office files and unreadable files keep a drawing of their kind rather than a content preview; unsupported files aren't read until you pick one. A file a chat named that isn't on disk any more (deleted, or never actually written) drops out of Library once its folder has been checked. Before your agents have made anything, Library shows an illustration and a request to try instead. Filter by name, file or chat, pick a file to preview it, then use **Open file** to use its usual app or **Share** to copy its link. The link is an ordinary https address that opens the file in Nekko Agent on your computers; right-click any file for Copy link, Share, Open file and Download a copy. On Nekko Cloud Pro and Team, **Share** also lets other people view the file in a browser. It defaults to **Only people added**. Add people by name or email and press **Send**, or choose your organization or **Anyone with the link** and press **Copy link**. If you just upgraded, reopen **Share** to refresh your access. If Cloud sharing is unavailable, you can still copy a link for your own computers. The link checks itself in the browser first (the file is unlocked there, and the key never reaches a server), then offers **Open in Nekko Agent** or **View on the web**. Open in Nekko Agent brings the app forward and opens the file in Library, with a card that shows it downloading and unlocking; a file someone else shared opens as a copy kept in the app. A file anyone with the link may open needs no sign-in; one shared with certain people asks you to sign in to Nekko Cloud. Library lists the copies as **Shared with you**: they open with **View on the web** and **Remove from Library** in place of Open file and Share, and each time you open one Library checks for a newer version and swaps it in. They are read-only unless you were given **Can edit**: then change a text file under **Source**, and your changes go to everyone with access when you pause for a few seconds or press Ctrl+S. In **Share**, choose **Can view** or **Can edit** for each person and for the link. An editor's changes come back to your file by themselves; if you both changed the same lines yours stay, and theirs is saved beside it. The shared copy follows the file as you save it, until **Stop sharing**. Narrow windows show the list and preview one at a time, with **Back to Library** returning to the list. Files stay in their original folders, not in a separate copy or backup, and nothing is published automatically. The index checks the 60 most recent eligible chats, not every file on your computer. It counts files written by Nekko's own agents and by Claude Code chats. A page or image whose name says it is a design (`checkout-design.html`, `pricing-mockup.png`, `prototype.html`) is filed under **Designs**. Library also lists the designs in each project's `nekko-designs/` folder, whoever put them there; those show the project's name instead of a chat and open with **Open file**. A design saved in a branch's git worktree (`.worktrees/<name>/` or `.claude/worktrees/<name>/`) shows too while the branch is open, named "<repo> · <worktree>": only the files the branch adds are listed, and its `-v2` joins the design's earlier versions. Nekko's own agents are told to look in that folder before designing or building an interface and to save new designs there, so a design made in one chat can be found and used in the next.

File links in assistant replies appear as artifact cards near the text that names them. A page or design shows its picture, and a Markdown or text file shows the start of the document. The title and filename have their own space above the actions. Hover an abbreviated filename to see it in full. Select **Open** to open the file in the originating chat, not another chat that happens to have it open. Use the **Download a copy** icon on a file card to save the original file without opening it or changing it. If the file is unavailable or too large (8 MB on this computer, 1 MiB from a connected computer), the card does not save a partial copy. A connected computer must allow read access to the file in that chat’s folder. Sandbox and live-server links do not offer a file download.

Local SVG, PNG, JPEG, GIF and WebP image markdown and image links also count as artifacts. Image markdown previews in the message; ordinary image links get a preview card below it. The same image does not get a second response card if it is already shown in image markdown. Cards fill the available width up to 768 px, contain images within 640 px height, and retain **Open source** to open the file in the originating chat. Local images load automatically outside Sandbox; unreadable, oversized or unsupported images show a fallback. SVG runs only as an inert image, with no scripts or external subresource requests. Web photos are shown through Nekko's safe fetch (see *Photos from the web*) and are not listed as artifacts; network shares and unsafe URL schemes are not previewed.

A link to an HTML page (`.html` or `.htm`) gets a rendering card: the page itself above its title and filename, running. It is laid out at a desktop size (1280 by 800) and scaled down to the card, and it starts only when the card scrolls near the screen. You can click, type and scroll in it straight away, as in the page; it runs the same way as a page in the file pane or Library, with its own folder, offline, and with no access to the app. **Open** opens the page in the originating chat, where the file pane offers a larger preview and the source. Where a page can't be run (in the Local Web UI opened over the relay, say), the card shows a still picture of it instead, drawn with scripts off, and selecting the picture opens it; pages over about 1 MB and unreadable pages keep the card without a picture. In Sandbox nothing on your computer is read, so the card stays plain and its actions are off.

A design's card (a page or image under **Designs** in Library, such as `checkout-design.html`) offers two ways to open it. **Open in chat** opens it in the file pane beside the conversation, as **Open** does for any page. **Open in Library** goes to **Library** with the design open full screen: an HTML design on its canvas, with its other versions in the **v1 v2 v3** slider and the version the chat named picked, and Library's list and sliders put away. **Show list** brings the list back beside the design and **Full screen** puts it away again; **Back to Library** (or Escape) returns to browsing. Any file open in Library can go full screen the same way.

A design in **Library** opens on a canvas: the whole page at its full size on a dotted surface, so a row of screens is seen at once. Drag or scroll to move around; pinch, or hold Ctrl/Cmd and scroll, to zoom; **−** and **+** zoom in steps, and the percentage fits the design to the window again. When the design moves (an animation, a video, a scripted loop), **Pause** holds it and **Play** resumes it. If the design was saved more than once (`checkout-design.html`, `checkout-design-v2.html`, `-v3`), Library lists it once and the **v1 v2 v3** slider switches between versions, newest first. The design takes clicks and hover straight away, so a prototype responds. Drag the space around the design to move the canvas, or hold Space or the middle mouse button and drag anywhere, including over the design. Scrolling and pinching over the design move and zoom the canvas, unless the spot under the pointer has its own scrolling list or panel. **Download** saves a copy of the selected HTML version without leaving the canvas. **Source** opens the file itself, with its source and the options below, and **Canvas** returns.

When you preview an HTML page in **Library** or the file pane, it runs live: Nekko serves the page from a small web server on your computer, together with the files in its folder, so its own stylesheets, scripts, images and fonts load as they would in a browser. Saving an edit reloads it. Only that folder is served, at a private address only the preview knows; hidden files (`.env`, `.git`), key and credential files, and anything that isn't a web file stay out. The page can't reach the app, your sign-ins or other services on your computer. It can't reach the internet either until you switch on **Load from internet** above the preview, which lets that page load from `https` sites (a CSS framework or web font from a CDN, say) until you open another file. A page saved directly in your home folder or at the top of a drive isn't served; move it into a folder of its own. In the Local Web UI the page is served on a second port beside the UI's (set `NEKKO_PREVIEW_PORT` to fix it, for example to publish it from a container); when the UI is opened through the relay or over `https`, the preview falls back to the page's text with scripts off.

When a link to a file or design in a chat points at a file that is no longer in its folder, Nekko looks for it before saying it is gone. It checks the folders nearby, the other git worktrees of the same repo, and then the repo's git history (the branch as you last fetched it, then your local main branch, then your newest other branches), without using the network. A file found in another worktree opens where it is, with a line saying which worktree. A file found in git opens as a read-only copy kept in Nekko's own data folder, with a line such as "From origin/main, not in this folder yet", and a page is run the same way as any other page. The copy includes the other files directly in the same folder, up to 200 files and 16 MB, and a single file up to 8 MB; Nekko keeps the most recent 16 copies and never changes your repo. Your checkout is not updated: pull it yourself when you want the file on disk. When nothing has the file, the pane says what was checked and offers **Copy path**. A stopped preview server's card has **Open the saved page** for the same search. Library's copied links (`nekko-agent://library/open?...`) use it too.

A reply doesn't have to make a proper link. When it names a page, image or PDF it made in code formatting (`` `reports/strip-design.html` ``) or as a path in a sentence (`Saved to reports/strip-design.html.`), that path is a link you can select, and the file gets the same card beneath the reply as a link would: the rendered picture for a page, the image for a picture. Source files and other names in code formatting (`` `src/App.tsx` ``, `` `package.json` ``) stay plain text, a filename with no folder in a sentence ("edit index.html") is left alone, and nothing inside a code block becomes a card.

Code files and PRs a reply cites become chips. A file reference such as `RootView.swift:164-166` or `src/App.tsx` shows its file type, name and lines; select it to open the file in that chat. A bare filename opens the file the agent read or edited with that name, and stays plain text if the agent never touched one, so a chip never points at a guess. A PR or issue number such as `#2480`, `PR #2636` or `issue #12` shows GitHub's live state (open, draft, merged or closed) and opens on GitHub. A bare number uses the GitHub repo your chat's folder pushes to; without one it stays text. In Sandbox, file references stay text.

`file://` links count as local files too: `file:///C:/Users/me/report.md` and `file:///home/me/report.md` open like the plain paths, and percent-encoded names such as `My%20Designs` are decoded. A `file://` link to another machine (`file://server/share/...`) is not opened.

When a reply points at a preview server on your computer (`http://localhost:5173/`, `127.0.0.1`, `[::1]` or `0.0.0.0`, as a link or a bare address), a **Live preview** card shows the link's label, the host and port, and the path, and **Open in browser** opens it in your browser. The app never loads the page itself, so these cards have no picture. Live previews appear in the chat and in Agent Monitor's Artifacts list, but not in the **Artifacts** tab, which lists files.

The desktop navigation rail stays 52px wide at rest. Hover a destination or Tab into it to reveal the labels in a 198px body; the extra 10px is right-side breathing room, not narrower buttons. Its subtle background extends equally above and below the menu along the left edge. At full available height, each straight shoulder runs from 40px wide at 95px beyond the nearest button to the 198px-wide body at that button, with slowly narrowing tails rather than curved, outward-flaring wings. Header clearance lets the upper tip extend beside the mascot. Short windows shorten both tails equally and keep the destinations scrollable. The decorative tails do not intercept clicks, and phones continue to use bottom navigation. Implementation is geometry-tested; matched visual and interaction verification is pending with the parent task.

The **Artifacts** tab on the left rail collects what agents made across all your chats: documents, web pages, designs, diagrams, images, data and office files, grouped by kind. Pick one to preview it, or **Open file** to hand it to its usual app. Source code the agent edits is not listed.

At the top of **Agent Monitor**, expand **Artifacts** to see the session’s linked documents. It starts collapsed and always displays a count, including 0. A newly discovered artifact path expands just this section and highlights it with an accent border/background and a visible, screen-reader-announced **New artifact** status for ten seconds. Another new path restarts that deadline, including when one path replaces another without changing the count. The whole monitor never opens automatically. Initial history, switching chats and history loaded after a missing session do not trigger the highlight. Repeated links and previously seen paths do not retrigger it. You can collapse the section during the highlight; it stays collapsed until another new path arrives. When the highlight expires, the section keeps its current open or closed state. Documents are not read until you open them; image cards load automatically when rendered, and HTML rendering cards read their page once the section is open and the card is near the screen. Host previews remain unavailable in Sandbox.

### Plan step status icons

In Agent Monitor, each active plan step has a static **Working** glyph and tooltip. Multiple steps can be working at once, even between streamed replies. If a reply was explicitly interrupted and no turn is running, active entries show pause bars labeled **Paused** until work resumes. Completed steps show a check, pending steps a hollow circle, and skipped steps a slashed circle with a struck-through title.

### Focused workspace and navigation

Focused view keeps one conversation prominent on a subtle, translucent
rounded surface. Agents and Monitors slide from their edge and make room for
that conversation, rather than covering it. The left navigation uses a darker,
mostly opaque theme-matched surface with rounded corners, inset about 5% at the
top and bottom. Hover, keyboard focus or pin expands the navigation and reveals
its labels together. Reduced motion disables these transitions.

Mermaid diagrams blend into chat on a dotted, borderless canvas with a subtle shadow and theme-matched colors. Hover or focus the diagram for Copy and Expand; the expanded view supports zoom, pan, and Escape to close.


### Choose agent-card details

Open **View options → Card details** to show or hide the model, context window, pull requests, and last reply/update time independently. Desktop and Local Web UI also offer git branch, sub-agent count, and window count. Your choices stay on that device. Titles and essential activity/attention indicators stay visible.

On desktop, **Show → Metadata** is still the master switch for detail rows. Turn it on to see the individual model/context/git/count choices. PR and reply time have their own switches. **Reset to defaults** shows all details and hides empty groups; previously saved explicit choices are retained until reset.

The phones show reported summary context usage where available, not a guessed model limit: a count without a denominator means the host did not report a matching context-window capacity. iOS group headings match desktop colours, count capsules and activity motifs, without list separator lines.
