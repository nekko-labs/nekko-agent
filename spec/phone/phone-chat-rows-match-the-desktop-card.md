---
title: "Phone chat rows read like the desktop's agent card (2026-11-09)"
area: phone
---

# Phone chat rows read like the desktop's agent card (2026-11-09)

`[Implemented 2026-11-09 on iOS and Android, in source. The rules (model name, provider mark, context window and tone, which PR leads the chip) are unit-tested on both: ChatCardTests (Swift) and ChatCardTest (Kotlin), plus Android's RowPrsTest for the PR lookup. The Kotlin tests were run; the Swift tests and both apps' builds await macOS and Android CI, and native screenshots are pending]`

## User intent

Philip asked (2026-11-09) that the phone apps' chat rows match the desktop's agent cards more closely: the provider icon and model, the context window for chats in progress, and PR chips with their quantity and status. The same request asked for the brand logos on the Connectors page ([connectors](iphone-connectors-and-pull-requests.md)).

## What a row shows

The desktop's card is the reference ([agent panel view options](../agents/agent-panel-view-options.md), `WorkspaceCard.tsx`, `SessionPrChip.tsx`). Under the title, in this order:

- **Provider mark and model.** The provider's logo, tinted like the model's words (the accent), then the model as the desktop names it: *Opus 5.5*, *Sonnet 4.5*, *Fable 5.1* for a Claude id (past a gateway's `vendor/` and Bedrock's `anthropic.` prefixes); other ids lose their vendor, `:latest` and date (*qwen3-coder*). The mark comes from the provider's kind in the computer's `providers:list` (the phone's own providers for a chat on this iPhone): Anthropic for Claude API, Claude Agent, Bedrock and Foundry; OpenAI for OpenAI, ChatGPT and Codex; Google for Gemini and Vertex; OpenRouter, Ollama (local and cloud), LM Studio and vLLM. An OpenAI-compatible endpoint or llama.cpp shows no mark, as on the desktop. When the phone doesn't hold that computer's provider list (an iPhone chat on a computer not in view), a model id that can only be one vendor's names it (`claude-*`, `gpt-*`, `o1`/`o3`/`o4`, `gemini-*`); a gateway id (`anthropic/claude-…`) shows no mark, since it says nothing of the provider.
- **Context window, while in progress.** `45k/1M`: the computer's own figures for a Claude Agent chat, else the transcript estimate against the model's window (the computer's figure, else the desktop's `guessContextWindow`). Green below 60%, amber from 60%, red from 85% (`fillTone`). Shown only while the chat is in progress: working, waiting on you, stopped on an error (iPhone), or idle with a watch armed. A finished or archived chat leaves it off, as the desktop's Done cards do. Screen readers hear "Context window 45 percent full".
- **PR chip, bottom right.** One chip for all the chat's PRs: the one that matters most (open, then draft, then merged, then closed; then the newest in the same repository), with GitHub's glyph for its state (Gentleface, as the desktop's chip) in its hue (open green, draft faint, merged in the accent, closed in danger), `#123`, and `+N` in faint ink for the others. The row opens the chat, whose PR chip opens each PR; screen readers hear every PR and its state.

**View → Card details** turns Model, Context window, Pull requests and Last updated off independently. On iOS it expands inline inside the View-options popover, just like Show: native switches stay in the same Form instead of opening a nested popup. Changing one field leaves the others unchanged; all four choices persist across relaunch. [Implemented in source for #2380; native all-switch/persistence acceptance remains unverified. Older matched screenshots were inspected and show the nested-menu defect versus the inline switches, not a full interaction pass. Automatic run42578121066 on PR merge ref33669d3e compiled the corrected spoken-label and bounded-Form driver, but every switch remained on after the parent-row center tap. Its AX tree records each wide labeled Switch row containing the actual smaller switch. The driver now targets that native child with existence, frame-containment and hittability preconditions, preserving all field-independence, hidden-field and relaunch assertions. This driver correction still requires fresh native execution; previous failing runs remain failures.]

## Quiet rows and sub-agents on the iPhone (2026-11-10)

`[Implemented 2026-11-10 on iOS, in source. SessionSummary.subagents and the retired Previews choice are covered by CardDetailsTests; the Swift build, the native fixture screenshots and a device pass await macOS CI. Android: implemented 2026-11-16, #2509, see below]`

Philip asked (2026-11-10) that the iPhone's chat rows drop the chat preview and the divider lines and take the updated quiet style, with PR chips and sub-agents shown just like the desktop, and the model each sub-agent runs on especially.

- **The title, then one line of facts** ([design system](../../docs/design-system.md): space before lines, say it once). The status glyph and the title (medium weight), over the full width and wrapping to two lines rather than cutting a long task title short ([readable titles](native-ios-app.md), #2413). Then one line: where it runs (when the list shows several places), an image chat's mark, the provider mark and model, the context window while in progress, prompts waiting on the phone, and at its end the PR chip and when the chat last moved.
- **No preview.** The last reply or first prompt under the title is gone, and so is View → Show → *Previews*. A saved choice for it is ignored.
- **No Working / Needs you / Error chips.** The status glyph already says it (and VoiceOver reads it); a chat that needs you keeps its warning edge.
- **No divider lines,** on iPhone and in the iPad split view: rows are kept apart by space (6 pt above and below each chat), groups by their headings.
- **PR chip as on the desktop** (`SessionPrChip`): one chip at the end of the facts line, its bottom right, just before the time. The facts line stays while any card detail is shown, so hiding one never hides another.
- **Sub-agents under their chat,** as the desktop sidebar's `SubAgentRow`: one row for each sub-agent the chat spawned and has not completed, oldest first, hanging from the chat's glyph on a tree line (a tee, the last one a rounded corner, the ink at a third as on the desktop). Each shows its own status glyph, its title, and at the end **the model it runs on, with its provider's mark** (*Haiku 5.5*), named and marked by the same rules as the chat's own model; VoiceOver reads "Sub-agent *title*, on *model*". Tapping one opens the sub-agent's chat. Shown only under an active chat, and only for chats on a computer (the iPhone's own chats have no sub-agents). The phone reads them from the same `sessions:summaries` list it already fetches (no new channel, permission or storage); they never become rows of their own.
- `[updated 2026-12-09, iPhone]` **A Done chat's sub-agents start folded,** as the desktop's (`collapseDoneSubagents`). Philip: "Some agents still show the expanded subagents in done agents. On ios, let's make them toggleable as well like desktop." Under any chat with sub-agents a **2 sub-agents** line (44 points, a chevron) shows or hides them; a working chat's start open. A tap that differs from the default is kept while the app runs. Captured in the simulator (AgentsListFixesEvidenceTests). Android lists them open (the gaps table).
- `[fixed 2026-12-09, iPhone]` **Each chat once.** With every computer in view, a chat two computers both listed (one computer reached two ways, or one listing another's) showed twice; the merged list keeps the first listing (FleetTests).
- **View → Card details → Sub-agents** turns the sub-agent rows off, as the desktop's view menu does; on by default and kept across relaunches.

The desktop card's "N sub-agents" count line is not repeated on the phone: the rows below say it.

### Android (2026-11-16, #2509)

`[implemented; JVM tests (ChatListLayoutTest: sub-agents under their parent, oldest first, completed ones left out; CardDetailsTest: a saved Previews choice ignored, Sub-agents on by default; AllChatsTest: a sub-agent opens on its parent's computer) and on an API 37 emulator (ChatListViewTest.quietRowsWithSubagents: no preview, two sub-agents with their models, a completed one left out, a tap opens the sub-agent's chat; groupByDateAndHideSubagents: no Previews in Show, Card details → Sub-agents hides them; ChatStatusTest: no Working / Needs you chip, the glyph says it); not on a physical phone or against a live computer with real sub-agents]`

The same rows as the iPhone's. No preview and no View → Show → *Previews* (a saved choice is ignored); no divider lines, rows kept apart by space. The status glyph and the title (medium weight, up to two lines); then one line of facts: place, an image chat's mark, the provider's mark and the model, context while it works, prompts waiting, and at its end the PR chip and the time. No Working / Needs you chip. Sub-agents come from the same `sessions:summaries` answer (`SessionSummary.subagents`, kept per computer on `ComputersState` and each fleet `Peer`, merged by `AllChats`, whose owners map sends a sub-agent to its parent's computer): one row each under an active chat, oldest first, with the tree line from the chat's glyph (a tee, a rounded corner for the last), the sub-agent's status glyph, its title and the model with its provider's mark; a tap opens its chat. **View → Card details → Sub-agents** hides them, saved on the phone. Chats on this phone have no sub-agents.

## PR state on Android

Android now asks the computer for the state of each PR a row names (`pr:sessionList`, read only), as the iPhone does: chats that name a PR, 8 at a time, again when the chat moves on or names another PR, and every five minutes; a failed lookup is asked again next time (`RowPrs`). Until the computer answers (or while it can't be reached), the chip shows the chat's newest link and count untinted, so a row never loses its PRs offline. The iPhone shows the chip once the state is known, as before.

## Acceptance criteria

- Both phones name models, choose marks, guess windows, tone the gauge and pick the leading PR by the same rules, held to the same cases (ChatCardTests / ChatCardTest).
- No context gauge on a finished or archived chat; one on a working, waiting, watching (and, on the iPhone, failed) chat with tokens used.
- A chat with several PRs shows one chip with `+N`, never a list of numbers.
- No new permission, storage or network use beyond Android's read-only `pr:sessionList`, which the iPhone already makes.

## Assets

Provider marks: the desktop's Lobe Icons (MIT) as iOS template SVGs (`ProviderMarks`) and Android vector drawables (`provider_*.xml`). PR glyphs: Gentleface 0.3.0 (MIT) line glyphs (`PrIcons`, `pr_*.xml`), the same as the desktop's chip. Listed in [ASSETS.md](../../ASSETS.md).

## Not yet

- Native screenshots of the new rows on both phones.
- The desktop also uses the model catalog's own context length; the phones use the computer's reported window or the desktop's guess.

## Lazy Show disclosure driver (2026-11-09)

The native Form can expose the first Show row (Previews; Archived chats since Previews left on 2026-11-10) while lower rows, including Always show groups, are not yet in its accessibility tree. The PhoneParity driver recognizes that expanded content before scrolling the same Form to Always show groups; it does not mistake an unmaterialized inline row for the baseline menu. It still asserts reachability, the enabled switch value and visibility of the empty Building group. No timeout or product behavior changes.

Evidence: older full-native run `42578046165`, app/harness `577f35db1f40545e7aa92feea2442660c9539b9d`, iPhone 18 Pro/iOS 27.2, exported Show screenshot and AX tree. Local source-contract checks cover the driver sequence; Swift compilation and native execution of this repair remain **unverified**. This is not matched current-head all-switch or persistence acceptance.
