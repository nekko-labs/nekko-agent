# Plugins

A plugin adds something to the Nekko Agent desktop app: a theme, a panel, a skill the agent can use, a connection to another app, or a whole new layout. Plugins are for the desktop app; phones have none.

## Where do I find plugins?

Open **Plugins** in the sidebar. The list on the left sorts them by what they add:

| Section | What is there |
| --- | --- |
| **All** | Every plugin from Nekko's catalog, the ones you installed, and **Add plugin** |
| **Skills** | The skills you have, the Marketplace, and your saved prompts |
| **Connectors** | MCP servers, Telegram and Hypergate |
| **Themes** | Colours for the app |
| **Languages** | The app in another language |
| **Panels & commands** | Panels beside your chats, and status bar items |
| **Layouts** | Another way to draw the Agents page |

A plugin that adds two kinds of thing shows in both sections. The section never says how much a plugin can do: its level does.

## How much can a plugin do?

Every plugin shows a level. Nekko works it out from what is inside the plugin, so its author can't make it look safer than it is.

| Level | What it means | What puts a plugin there |
| --- | --- | --- |
| **Style** | Safe, styling only. Nothing in it runs | Themes, languages, which parts of the app show, saved prompts |
| **Mod** | Runs in a sandbox and asks for permissions | Panels, status bar items, layouts, skills that are only text, connections to a server on the web |
| **Full access** | Runs code on your computer, and can be harmful | Hooks, connectors that start a program, skills that come with scripts, permission to use the agent's tools |

The highest one wins: a theme that comes with a hook is Full access. Install a Full access plugin only from someone you trust.

## How do I install one?

- **From the catalog:** open the plugin and choose **Install**, or **Review & install** for Mod and Full access.
- **From somewhere else:** choose **Add plugin**, then a folder, a `.nekko` file or a Git address. Nobody at Nekko has checked these.

Before anything is installed, Nekko shows what the plugin adds, what it asks for, which programs it runs and which servers it talks to. Saved prompts are shown in full.

An update installs quietly unless it asks for more or adds something new that can act; then Nekko asks again. A plugin that runs code asks again whenever its files change.

## Where do its pieces show up?

- **Themes:** in **Plugins › Themes**, under **From your plugins**.
- **Panels:** where the panel says: on the Agents wall (the **+** menu, **From plugins**), under the message box, in the Monitors panel, on the plugin's own page in **Plugins**, or as a page of its own. A panel that can sit in more than one place can be moved in **Settings › Look and layout › Edit layout**.
- **Status bar items:** in the bar along the bottom of the window. The bar is off until you turn it on in **Settings › Look and layout › What shows**.
- **Layouts:** in **Plugins › Layouts**.
- **Languages:** in the list at **Settings › General › Language**. Installing one from **Plugins › Languages** switches to it.
- **Skills and saved prompts:** in the message box's **/** and **+** menus.
- **Connectors:** in **Plugins › Connectors**, on while the plugin is on.

## What keeps me safe?

- **Panels, status bar items and layouts run in a sandbox.** They can't see your files, your saved logins or the rest of the app. They reach your chats, your usage or the internet only with a permission you were shown, and the internet only at the addresses listed.
- **They get the keyboard only when you click into them.** One that keeps taking it is stopped.
- **Approvals always show.** A plugin can't hide the agent's questions.
- **Text a plugin brings counts as outside text.** After a chat has read it, sending data out asks you first.
- **Programs are kept away from your saved logins and Nekko's own data** on macOS, and on Linux with [bubblewrap](/docs#1-install-the-prerequisites). On Windows nothing confines them yet, and Nekko says so before you install.
- **Nekko can stop a harmful plugin.** One on Nekko's safety list stops on every computer that has it.

A sandbox is not a promise: a plugin you allowed to read your chats and reach the internet can send them to the addresses it listed.

## How do I turn one off or remove it?

Open **Plugins › All › Installed**. The switch takes away everything the plugin adds, at once, and keeps its data. **Remove** deletes the plugin and all it saved.

What a plugin saves stays on this computer and never syncs. [What plugins save](/docs/storage#what-plugins-save) has the details.

## Can I share my look or a prompt?

Yes, both become a Style plugin in a `.nekko` file:

- **Your look:** **Settings › Look and layout › Your look › Export your look**.
- **A saved prompt:** **Plugins › Skills › Saved prompts**, then **Share**.

## Can I make my own?

Yes. [Build a plugin](/docs/build-a-plugin) starts from a working example, or type `/plugin` in a chat and describe what you want.
