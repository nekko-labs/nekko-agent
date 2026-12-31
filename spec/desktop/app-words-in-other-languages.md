---
title: "Desktop: the app's words in the person's language"
area: desktop
---

# The app's words in other languages (#3464)

**User intent:** the whole desktop app in each language Nekko ships (English, Spanish, French, German, Portuguese, Japanese, Simplified Chinese), not only the names of pages. It is also what a language pack needs before it can be useful (#5467).

**Status `[partly implemented, unit-tested]`**

## How a text is written

- Where it is used, in English: `tx('Nothing new.')` (`apps/desktop/src/renderer/texts.ts`). The English is the key; `locales/<language>.json` maps it to the translation. One that is missing shows in English.
- Blanks are named: `tx('Added {n} days ago', { n })`. A sentence is one text, never glued from parts, and one and many are two texts.
- A text kept in a constant is marked with `msg('…')` there, and passed to `tx` where it is shown.
- The page that shows texts calls `useTexts()`, so it follows a change of language at once. Only the language in use is read.
- `texts.test.ts` reads every `tx` and `msg` in the source. It fails when a language lacks a text, has one nobody uses, or has other blanks. A new text comes with its six translations.
- What people, plugins, models or the engine write is never translated. Names of products and levels (Style, Mod, Full access) stay.
- Click reports carry the English label or nothing (`scripts/click-labels.mjs`).
- A text written in `packages/shared`, for the phones too, is shown with `tx(x.label)` and listed in `sharedTexts.ts`, so the test asks for its translations.

Texts are looked up as a page is drawn, never while a file loads, and the language in use is worked out once per change, not per text (`currentLang`).

A plugin can bring another language with the same map ([Languages](../platform/plugins.md), #5467).

The older `i18n.ts` (names of pages, a few settings) and `onboardingMessages.ts` (setup) keep their own lists for now.

## Covered

- **Plugins:** the page, its groups, a plugin's page, Add plugin, removing one.
- **Agents:** the wall, its zones, the panel's view menu, Create new, Add a window.
- **Chats:** the message box, the queue, notices when a reply stops, starting and continuing a chat (including the Lightweight continue and Compact & Continue labels, help, and status messages), picture actions, the tools and MCP menus, Environment (folders, repositories) and Run on.
- **Settings:** the list of pages, the search, and the sections of General, Look and layout, Agents, Git, Tools and System that `SettingsView.tsx` draws itself; Your look, Layout, Message box, Edit layout, Dictation, Voice downloads, Desktop behavior, Animations, Reduce motion, Fun, Sidebar and Fonts and text.
- **Models:** the page, adding a provider, Claude, ChatGPT and Google sign-in, the model picker, and local models: engines, downloads, load settings, memory and recommendations.
- **Library:** the page, a file's window, its menus, preview and sharing.
- **Automations:** the page, the editor, runs, templates and the first-automation steps.
- **Settings, sections of their own:** Storage, chat history, Remote access and pairing, Account, plans and billing, Sync, organizations and Model Server.
- **Settings › Connections and Customize:** what each connection is for, Working steps, Tone and What shows, with its sample chat.
- **Configurations:** a chat's panel, its guide, sub-agent models, Fusion, prompt sizes, and what fills the context.
- **Guides:** the first-visit guides of Plugins, Skills, Design, Connectors, Memory and Library, zones, Photo and Video, the first chat and always-on dictation. The voice commands themselves are English.
- **Menus, notices and errors:** the right-click menus of chats, messages, files, panes and terminals; the short notices; the app's own error sentences.
- **Outside the page:** the tray, the macOS menu bar, notifications and the goodbye card. They have a short list of their own (`shellTexts.ts`, `shellLocales/`), so the main process never reads the page's. The page tells main its language (`chrome:language`); until then main reads the saved setting. The items macOS adds inside Edit and Window stay English.

## Not yet

- A chat's title and the rest of its cards, the pages of Skills, Memory, Connectors and Design, the Configurations of voice and photo chats, the low-memory card and the texts shared with the engine and the phones that `sharedTexts.ts` does not list.
- In chats: what a permission mode does, and what blocking the internet or a sandbox doesn't protect. In Settings: Safety, hooks, MCP servers, Claude plan features, automatic resuming and deleting everything. With them the install sheet, the levels' explanations and approvals: they decide what people agree to, so a native speaker reads those translations first.
- For the same reason, in the parts above: consent, encryption and recovery keys, what a paired phone may do, opening the server to the network, prices and legal terms, and warnings before something is deleted; what each connection sends, what the approval modes and the plugin levels allow, incognito, reading other chats, and the promise about your voice.
- A native speaker's review of the texts above.
