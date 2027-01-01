# Build a plugin

A plugin is a folder with a `nekko.json` file. This guide makes one that works, then changes it. To use plugins, see [Plugins](/docs/plugins).

You need the [command line](/docs/cli) and Nekko Agent on the same computer.

## Start from an example

```bash
nekko-agent plugin create my-plugin --template panel
nekko-agent plugin dev my-plugin
```

`create` writes a small plugin that already works, with a README. `dev` installs it and installs it again each time you save. Press Ctrl+C to stop.

| Template | What you get | Level |
| --- | --- | --- |
| `theme` | A theme: colours only | Style |
| `prompt` | A saved prompt the person picks and sends | Style |
| `skills` | A skill the agent can use | Mod |
| `remote` | A connector to an MCP server on the web | Mod |
| `panel` | A panel for the Agents wall | Mod |
| `status` | A status bar item: a stopwatch you click | Mod |
| `layout` | Your own Agents page | Mod |
| `mcp` | A connector that runs a small MCP server on the computer | Full access |

You can also type `/plugin` in a chat and say what the plugin should do. The agent writes the files and checks them. You install it.

## The manifest

```json
{
  "$schema": "https://nekkoagent.com/schemas/package-2.json",
  "format": 2,
  "kind": "plugin",
  "id": "com.example.builds",
  "name": "Builds",
  "version": "0.1.0",
  "description": "Shows running builds in the status bar.",
  "author": { "name": "Your name" },
  "license": "MIT",
  "permissions": ["network"],
  "network": { "hosts": ["ci.example.com"] },
  "contributes": {
    "statusItems": [
      { "id": "main", "label": "Builds", "slots": ["statusbar.end"], "entry": "status/index.html" }
    ]
  }
}
```

The `$schema` line gives you completion and checks in most editors. The `id` is yours: a domain you own, backwards. Ids that start with `nekko.` are Nekko's.

You don't choose the level. Nekko works it out from what `contributes` and `permissions` hold.

| In `contributes` | What it adds | Level |
| --- | --- | --- |
| `themes` | Themes | Style |
| `pieces` | Which parts of the app show | Style |
| `savedPrompts` | Saved prompts, up to 10,000 characters each | Style |
| `languages` | The app in another language: `[{ "id": "it", "label": "Italiano", "file": "it.json" }]` | Style |
| `panels` | Pages in `main`, `board.pane`, `chat.footer` or `settings.section` | Mod |
| `monitors` | Pages in the Monitors panel (`dock.monitors`) | Mod |
| `statusItems` | Status bar items, up to 3 (`statusbar.start`, `statusbar.end`) | Mod |
| `layouts` | A page that replaces the Agents page | Mod |
| `skills` | Folders with a `SKILL.md`; with scripts they are Full access | Mod |
| `connectors` | MCP servers: `url` for one on the web, `command` for a program | Mod, or Full access for a program |
| `hooks` | Commands that run around the agent's tools | Full access |

## Pages and the bridge

A panel, monitor, status bar item or layout is a web page in a sandboxed frame. It has no cookies, no access to files, no WebRTC, and no network except the `network.hosts` you list. Load scripts with a plain `<script src>`: module scripts don't load.

The page talks to Nekko through `nekko-bridge.js`, which the templates include:

```js
const bridge = window.nekkoBridge;
await bridge.ready;
await bridge.call("ui.toast", { text: "Hello" });
```

| Call | What it does | Permission |
| --- | --- | --- |
| `ui.toast { text }` | Shows a short message | None |
| `view.open { view }` | Opens a page of the app | None |
| `storage.get { key }`, `storage.set { key, value }` | Keeps small data on this computer | None |
| `chats.list` | Chat titles | `chats:read` |
| `chats.messages { id }` | What a chat says | `chats:content` |
| `chats.start { text }`, `chats.send { id, text }`, `chats.stop { id }` | Starts, writes to and stops chats | `chats:write` |
| `hardware.read` | Processor, memory and graphics card | `hardware:read` |
| `usage.read` | Usage and costs | `usage:read` |
| `files.pick`, `files.save { name, text }` | A file the person picks | `files:read`, `files:write` |
| `tools.run { tool, input }` | Uses the agent's tools, asking first | `tools:run`, which makes it Full access |

Some calls work only in one place:

- **A panel under the message box** (`chat.footer`) has `bridge.chatId`, `bridge.onChat(listener)` and `bridge.chatStore` for data of its own in each chat.
- **A status bar item** gives its text with `status.set { text }` (one line, 40 characters) and hears clicks with `bridge.onClick(listener)`. Its page is never shown.
- **A layout** calls `layout.ready` once it has drawn. One that doesn't within 10 seconds is replaced by Nekko's own page.

A call that isn't allowed is refused with a reason, so handle errors. Nekko also limits how often a page can show messages, change its status text or write to chats.

Use the app's colours: they arrive as CSS variables such as `--paper`, `--ink` and `--accent`, and follow the theme.

Don't call `focus()` until the person has clicked into your page. Nekko puts the keyboard back where it was, and stops a page that keeps trying.

## Translate Nekko

A language is one JSON file with the English texts of the app and their translation:

```json
{
  "Installed": "Installati",
  "Added {n} days ago": "Aggiunto {n} giorni fa"
}
```

- `id` is the language's two or three letter code. Nekko ships English, Spanish, French, German, Portuguese, Japanese and Chinese, so a plugin brings any other.
- Keep each `{blank}` as it is. The part after a bar, as in `Open|state`, only tells you which meaning is meant: leave it out of the translation.
- A text you leave out shows in English. So do approvals and the sheet that installs a plugin: they are always in Nekko's own words. The buttons that confirm or refuse, such as Cancel and Delete, stay in English too.

To get every text, run this in a checkout of [nekko-agent](https://github.com/nekko-labs/nekko-agent). With your file after it, it lists what is missing:

```bash
node scripts/language-pack-texts.mjs
```

## Check it

```bash
nekko-agent plugin validate my-plugin
```

This installs nothing. It lists every problem, what is worth fixing, and the level with the reason for it.

## Share it

- **As a folder in a Git repository:** people add it with **Add plugin › From a Git URL**. `nekko.json` must be at the top of the repository.
- **As a file:** zip the folder's contents and name it `my-plugin.nekko`.

Raise `version` with each change. If the plugin uses something new, say which Nekko Agent it needs, because an older one refuses it: `"engines": { "nekko-agent": ">=0.12.0" }`.

Never put a token or a password in a plugin: everyone who installs it can read it.

The catalog in the app lists only Nekko's own plugins for now. A community catalog is planned.
