---
title: "iPhone New chat: model on device, the connect checklist, limits and picker detail (2026-11-17)"
area: phone
---

# iPhone New chat: model on device, the connect checklist, limits and picker detail (2026-11-17)

Design: [nekko-designs/iphone-new-chat-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/iphone-new-chat-design.html). Issues: [#2921](https://github.com/nekko-labs/nekko-agent/issues/2921), [#2922](https://github.com/nekko-labs/nekko-agent/issues/2922), [#2923](https://github.com/nekko-labs/nekko-agent/issues/2923), [#2925](https://github.com/nekko-labs/nekko-agent/issues/2925). Android: [#2950](https://github.com/nekko-labs/nekko-agent/issues/2950).

**User intent:** Philip (2026-11-17), on a New chat that runs on This iPhone: remove the "Runs on This iPhone with your own key. No tools: it can't see your computers or files." line. When there are no tools, folders or git provider, tell the user they may want to add them, in a note they can close; on their first message make it a tutorial with a checklist of things to connect. Put the device and the model on one line with a small connector. Usage limits should always show when they're known. Show each model's size in the model picker, with the usage limits.

## Model on device (#2922)

`[implemented 2026-11-17 on iPhone; not yet run on a simulator or device]`

- New chat's model and the place it runs share one line: **model ⟶ device**, joined by a small faint dot and arrow. Each half opens its own picker (the model picker, and Run on with Automatic, the computers and This iPhone). Effort's gauge and word follow the device, then Expert's tool policy.
- When the line is too long, it gives way in order: the provider name after the model goes first, then effort keeps only its gauge, then both names shorten in the middle, the device last.
- VoiceOver reads the halves in order: the model and provider, then "Runs on <device>". The connector is decorative.
- In Run on, This iPhone's subtitle is "Its own models".

## The connect checklist and note (#2921)

`[implemented 2026-11-17 on iPhone; rules unit-tested in NekkoProtocol on Linux; a simulator UI test is written (PhoneDirectCloudTests) and runs on macOS CI]`

- The "no tools" line under New chat's composer and the banner above an open phone chat's first message are gone. The open phone chat's title has one subtitle line: **model ⟶ This iPhone**.
- **Checklist.** Until someone has sent a first message, New chat shows "Nekko can do more with these" under the composer, led by the Nekko face, with a count ("1 of 4") and a close (×). Four rows, each a tap target that opens its setup:
  - **Pair a computer** ("Let Nekko use tools and your files"): opens pairing.
  - **Add a folder** ("A project for Nekko to work in"): opens the computer's folders; before a computer is paired it says "After you pair a computer" and opens pairing.
  - **Connect a git provider** ("GitHub, GitLab or Bitbucket") and **Connect a task tool** ("Linear, Jira, Floop and more"): open this phone's Connectors.
  A done row ticks and names what got connected (the computer, the first folder, the git provider, the task tool). The checklist goes away when all four are done.
- **Note.** After the first message, while no computer, folder or git provider is connected, one line: "Nekko can't use your files or tools yet. Connect", with a close. Connect opens the same rows in a sheet. A task tool alone doesn't count, as it gives Nekko no files or tools.
- **Closing.** The × hides the checklist and the note on this phone for good; "Checklist hidden. Undo" stays where it was for six seconds.
- **First message.** "Sent before" means any chat on a paired computer or this phone with an exchange (an older computer's chat with no count counts as used, as the first-prompt intro does). Once seen, it is remembered, so deleting every chat doesn't bring the checklist back. Until the chat list is read, neither shows, so someone who already chatted never sees the checklist flash.
- Both show on phone and computer chats, not on image chats. Saved on this device only (`firstMessageSent`, `connectChecklistClosed`); UI test runs start with them closed unless a test opts in.

## The limit line (#2923)

`[implemented 2026-11-17 on iPhone; the window rules and the phone-key mapping are unit-tested in NekkoProtocol and NekkoKit on Linux; not yet run on a simulator or device]`

- One quiet line shows the chosen provider's tightest limit whenever it is known: as a text line just below the message box in New chat, outside it, and above the message box in an open chat (computer and phone chats; not image chats or a saved copy read offline). The window's name, a 3pt meter, then the percent and reset: *Session limit ▬ 54% · resets 13:30* ("Current session" is shortened to "Session"); at the limit, *reached · resets 13:30*. `[changed 2026-12-09, Philip: moved out of the New chat box and trimmed to name, meter, percent, reset]`
- It is faint below 75%, the warning colour from 75% (or when the provider warns), and danger at 100% or when the provider says the key is limited, with **Switch model** opening the model picker. The tightest window wins; a limited window beats a fuller one.
- **Computer chats:** the computer's `limits:get` for that provider (plans, Claude, OpenRouter, Anthropic keys), asked again every 30 seconds while the line shows and only while the computer is online.
- **First pick and switching models (#4554, iPhone and Android):** read the selected computer and provider immediately when the model is first picked or changes, even within the same provider. Do not carry the previous selection's result into the new one. The tightest shared window or window explicitly scoped to the selected model family wins; without a concrete model, show only shared windows. Keep the existing read-only, provider-scoped request and the computer's cache/throttle. An account-wide window still applies; never infer a model quota from a label or duration. Implemented with focused regression coverage; live provider and physical devices not verified.
- **Phone chats:** the per-minute token and request budget from the rate-limit headers of the provider's last answer (OpenAI `x-ratelimit-*`, Anthropic `anthropic-ratelimit-*`, #2920), kept in memory only. A budget past its reset reads as unused. Nothing shows before the first answer.
- No line, never a guess, while nothing is known.
- Over Agents the line sits at the top of New chat, and only while there is room for it above Nekko `[2027-01-01]`.

## Model picker: size, context, folded snapshots and limits (#2925)

`[implemented 2026-11-17 on iPhone; the meta and folding rules and the wire parsing are unit-tested in NekkoProtocol and NekkoKit on Linux; not yet run on a simulator or device]`

- Each row says on its right what the provider reported, and nothing it didn't: a local model's parameters and size on disk (*8B · 4.9 GB*; parameters only where the server or the Nekko engine sends them, so Ollama rows show the size alone today), a cloud model's context window (*400K context*) where the model list gives one (OpenRouter, Gemini, Anthropic and a computer's providers that report `contextLength`). OpenAI's list gives none, so its rows show no context.
- Dated snapshots fold under the model they pin: `o3-2025-04-16` under `o3`, `claude-sonnet-4-20250514` under `claude-sonnet-4`. Under the main row, *1 dated version* opens them; without the plain id in the list, the newest snapshot leads. A search lists every id, unfolded, and a chosen snapshot keeps its fold open so its tick shows.
- **Limits under the provider's name.** A computer's picker shows each window as the same quiet line as New chat's (replacing the larger bars); This iPhone's picker shows the key's tightest per-minute budget under the provider's name once an answer has reported it. Reload moves into the provider's header.
- The computer's wire `ModelInfo` now carries `sizeBytes`, `contextLength` and `details` (parameters, family, quantization); the iPhone's `PhoneModel` carries `contextLength`.

## Android (#2950)

`[implemented 2026-11-25 on Android; the rules are ported to the protocol module with the iPhone's test cases and JVM-tested; not yet run on an emulator or device]`

- The same four parts. New chat's device half opens Run on as a menu (Automatic when offered, each paired computer with its state, This phone); This phone opens the phone's own chats screen, where phone chats start on Android. The Run on card under the box is gone; Automatic's note stays under the line.
- The checklist's rows open pairing, Files (the computer's folders) and Connectors. Saved as `firstMessageSent` and `connectChecklistClosed` in the phone's settings; screens without them (device tests) keep both closed.
- The phone chats' per-minute budget is read from every answer's headers, refusals included, kept in memory and dropped with a new key or a removed provider.

## Not yet

- OpenAI API keys on a computer report no limits yet (`limitsKeyFor` in `packages/shared/src/limits.ts` covers Claude, subscription logins, OpenRouter and Anthropic keys); tracked in #2923.
- Screenshots from a simulator or device: the views were written on Windows and are compiled and tested by macOS CI.
