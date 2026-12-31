---
title: "Chat suggestions, progress and code access"
area: chat
split-from: SPEC.md (2026-10-22)
---

# Chat suggestions, progress and code access

Updated 2026-10-25. There is no suggested-response button row: the hard-coded Continue work/Retry shortcut and its eligibility/send logic are removed. Only the single ghost placeholder suggestion remains, with Right Arrow acceptance. Old response options are ignored rather than rendered. Explicit interruption/error recovery controls remain in their dedicated warning banner. Image chats do not show placeholder suggestions.

Nekko gives a concise progress message before starting tool work and between meaningful action batches. Live updates remain visible in their original order between tool groups; tools and private reasoning stay in their own disclosures. Active status labels describe current work (Reading, Searching, Editing, Thinking, Writing reply), without appending "done" to an ongoing activity.

File tools work within the chat's project by default. Searches can target a single file or directory, missing paths produce an explicit error, and large source files can be read by inclusive line ranges instead of becoming inaccessible after a character cutoff. Shell guidance names the platform's actual shell. ChatGPT conversations preserve assistant commentary/final-answer phases so a progress-only response continues the task rather than prematurely ending it.

## Compact code blocks

Implemented in the shared desktop and Local Web UI chat renderer (#3818). Fenced snippets show only as many rows as they need, ignoring blank lines at their edges. Longer snippets start at ten visible lines, with a scrollbar inside the block and a bottom-center **Expand** button. **Collapse** returns to the preview. The scroll region and button are keyboard accessible. Blocks marked `text`, `txt`, `plain` or `plaintext`, and blocks with no language, wrap long lines, and the ten visible lines count wrapped rows; every other language keeps its lines and scrolls sideways. Internal blank lines and indentation stay visible; Copy and Run still use the original snippet. Document previews wrap the same way but are never shortened; finished Mermaid diagrams are unchanged. No new host calls, permissions, or persisted state.

## User-started PR continuation (implemented)

After a settled assistant reply, a chat with a known open PR offers **Watch CI and
merge when passing** and a secondary **Skip**, immediately below reply status.
The primary action sends an explicit user continuation request through the normal
agent flow. It is not a direct GitHub merge operation and grants no permission to
bypass reviews, protections, required visual evidence, or draft release blockers.
The agent registers the existing durable PR watcher when waiting, with a bounded
deadline, and continues the normal workflow on wake. Watch registration remains
subject to existing engine/tool availability and approval policy.

Rendering the offer never starts a watch. On desktop, active scheduler records
appear as [compact expandable rows](../agents/watch-rows-and-subagent-models.md#active-watches-in-desktop-chat-5452)
at the end of the scrolling chat, even if the arming call is not loaded. The
row keeps the live countdown and waiting/retry/overdue state; expanding it
reveals the safe PR link and **Cancel watcher** action. Cancellation uses an
owned-watch host mutation; failure remains explicit. Immediate child-agent
watches still show their owner title in the parent chat. Existing tool
transcript watcher rows retain detailed history.
Active watches suppress duplicate offers for the same URL. Skip dismisses only
the current reply's offer in this mounted chat; it does not cancel an existing
watch or alter the PR. A later reply may offer continuation again. Merged and
closed PRs, interrupted replies, and busy/blocked turns do not offer this action.
Multiple open PRs get distinct labeled offers. No new credentials, external
services, scheduler, or background activity are introduced before user action.

Verification: focused eligibility/render tests and desktop typecheck; a hidden
Electron fixture for the click payloads and watcher row; and a real-daemon test
(`a_user_started_pr_watch_registers_and_wakes_the_chat_when_ci_changes`) in which
the request registers a PR watch against a loopback GitHub, a PR the host cannot
read arms nothing, and a CI change wakes the chat through a normal continuation
turn. Not verified: a merge against real GitHub (the merge itself is the agent's
normal workflow, not part of this feature).

Verification (2026-10-25): focused renderer tests and hidden, isolated full-ChatPane fixtures cover a watch without a watch tool transcript, expand, pending state, cancel, preserved ghost suggestion, response-row absence, 960px/390px containment, and releasing bridge subscriptions on unmount. Native packaged windows/paired-phone mutations and provider billing are not verified.

## Swipe for times

User intent (Philip, 2026-10-24, extended 2026-10-25): pulling a chat left on the macOS desktop app shows each entry's time at the right, as standard chat apps do, and that includes tool calls.

A leftward horizontal trackpad swipe slides the whole transcript row up to 112px left and fades in a time beside each message, each run of working steps, and, when a run is opened, each tool call and each group of calls in it (the call's start time). A rightward swipe never opens the times; it pulls an existing reveal back toward rest. The pull stops at 112px without accumulating overshoot, so reversing direction moves back immediately, for both wheel input and pointer drags. Times are local `h:mm` in the same small sans text everywhere. The gutter fits a complete localized time, including AM/PM, inside the viewport.

A primary mouse or touch drag left holds the reveal even while stationary and starts returning immediately on pointer release, cancellation or window blur. A mouse drag only starts from empty space: pressing on message text, or within 12px of it, selects it instead, while touch still swipes from text. Vertical drags, buttons, links, editors and code blocks retain their usual interaction. Trackpad wheel events have no finger-up signal in the renderer: the return starts after 80ms without horizontal input, not the previous 450ms hold. This is a brief inactivity fallback, not exact physical finger-release detection; stationary fingers and momentum cannot be distinguished from renderer wheel events. The existing 220ms return transition remains, with no transition under reduced motion. User intent (2026-11-07, #2243): reveal only on a leftward swipe, stop pulling at the limit, and let go promptly when input ends.

The gesture writes the transform straight onto the transcript column (React never sets that property, so rendering new content cannot overwrite it) and shows the times with one class at half the reveal. No horizontal scroll is introduced. Renderer-only: no new data, settings, native permissions or host calls. `[implemented in the shared desktop/Local Web UI renderer; 13 focused gesture tests and desktop typecheck pass; 19 isolated macOS Electron interaction checks pass at 1100px and 430px, with matching right-swipe, left-pull, release screenshots and recorded motion frames captured and inspected; physical trackpad momentum, touch hardware and packaged apps unverified]`

User intent (Philip, 2026-12-11): the turn still running shows its times too. The column slides as one, so the notes and working steps of a reply still being written (drawn after the finished history) move with it, and each note shows the time its first words arrived and each run of steps its first call's time, the same as once the turn is saved. `[implemented on the desktop; a focused live-run test, desktop typecheck and a hidden Electron run that swipes over a running turn pass, with the same run failing on main; physical trackpad and packaged app unverified]`

User intent (2026-11-04): text in a chat can be highlighted and copied without the swipe getting in the way. Right-clicking in a chat with text selected in it adds **Copy** above Copy chat and Export as Markdown, which copies exactly the selected text; with nothing selected the menu is unchanged. Right-clicking a link keeps the link menu. `[implemented on the desktop; 3 focused gesture tests and a hidden Electron run with real mouse input pass at 1100px and at 100%, 125% and 150% text scale, with the same run failing on the previous build; touch hardware unverified]`

## Save and reuse prompts in the composer

User intent (#3716): make a draft easy to reuse, and offer to save plain text the user keeps sending.

- In desktop and Local Web UI, `/` lists skills and saved prompts in separate columns. Picking a saved prompt replaces only the slash query with editable text. A skill uses the existing skill chip. **Save prompt** and **Save as skill** in `/` and `+` open a form to name and edit the current draft, without sending it. In `/`, each action stays at the foot of its own column while the results scroll: **Save prompt** under Saved prompts and **Save as skill** under Skills (#3883). Arrow keys follow that column order. Press Right to move from Skills to Saved prompts, Left to return to Skills, and Left again to resume editing at the same caret. Empty columns are skipped. The layout changes no storage or sync behavior.
- In desktop and Local Web UI, `+` also lists **Saved prompts** and **Skills**. The sections open as side flyouts where there is room and expand inline in narrower windows. Picking a saved prompt appends editable text, preserves the existing draft, and does not send. The Skills flyout shows about 25% more rows at full height (320px instead of 256px) and scrolls when space is limited. This reuses the existing saved-prompt list and does not write settings or change Incognito’s save restrictions.
- After the third admitted send of similar plain text in one renderer, the composer offers **No thanks** or **Save prompt**. Matching ignores case, spacing, terminal punctuation, and a small typo in longer text. It uses bounded in-memory history and no model call. It excludes Incognito, already saved prompts, skills, and sends with attachments. Declining suppresses further offers for that prompt while its entry remains in recent history. Nothing new is persisted until the user confirms a save.

Implemented in the shared renderer. Verified with focused tests and an isolated macOS Electron fixture at 960px and 390px. Saving and reusing both types was checked with a stub bridge; live-host persistence and native mobile are not verified.
