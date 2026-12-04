# 0141. Phones read Privacy Shield's marks for their draft

Date: 2026-12-03. Status: accepted. Issue: #2600. Follows [0028](0028-phones-read-the-monitors-and-unload-models.md) (narrow read views for phones).

## Context

With Privacy Shield on for a cloud model, the desktop composer marks each value the shield will replace, with the placeholder the model reads instead (#2599). The engine decides what is private (`privacy:preview(chatId, draft)`); the composer only finds those exact values in its draft. The iPhone and Android apps could not show the marks: `privacy:preview` was not a phone channel, and a phone's draft never left the phone before Send. Davide approved opening it on 2026-12-03.

## Decision

- **`privacy:preview` is a read-class phone channel**, in `PHONE_CHAT_READ_CHANNELS`: it changes nothing on the computer, so it needs the device's Read switch and no proof.
- **The phone sends a chat id and its draft, up to 20,000 UTF-16 units** (`PHONE_PRIVACY_PREVIEW.draftChars`). Anything else is refused before the computer is called; extra arguments are dropped.
- **The phone reads back only `enabled`, `reach` and the draft's own findings**, each `{ value, token, kind }`. The chat's other findings, the allowed values, the custom terms, the disabled kinds and the rewritten draft stay on the computer (`phonePrivacyPreviewView`, its Rust twin `privacy_preview_view`).
- **A draft leaves the phone only when it would be shielded.** The phone first asks with an empty draft whether the shield covers the chat (`enabled` and `reach == "cloud"`), again only when the chat's model or shield setting changes, and sends the draft, half a second after typing pauses, only when it does. A refusal (an older computer) is remembered the same way: no marks and no draft sent.
- **The marks are drawn like the desktop's**: a Petrol tint behind each value in the draft, and a line under the text with each value, an arrow and its placeholder. What is typed and sent is unchanged.

## Alternatives not taken

- **Detect private values on the phone.** Three detectors (TypeScript/Rust, Swift, Kotlin) kept identical, and any drift would mark values the computer does not replace, or miss ones it does.
- **Send every draft.** Drafts would leave the phone even with the shield off or a local model, where no mark can show.
- **The full preview.** It carries values from the whole chat and the user's own private terms, which the composer does not need.

## Consequences

- With the shield on for a cloud model, drafts not yet sent reach the user's own computer while typing, end-to-end encrypted through the relay, as sent prompts already do.
- No marks while the phone is offline; the computer still shields the prompt when it arrives.
- A computer older than this change refuses the channel; the phone shows no marks.
