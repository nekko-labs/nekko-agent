# Agent apps

The **Agent apps** page lists the coding agents people already use: Claude Code, Codex CLI, OpenClaw, OpenCode, Hermes Agent, Droid, Pi, Oh My Pi, Cline, Copilot CLI, DeepSeek Harness and Qwen Code, plus a plain terminal. It finds the ones on this computer, installs the ones you ask for, opens them in a Nekko terminal and can point them at Nekko's models.

Nekko does not bundle, update or sign in to any of these apps. It runs your copy, with your own sign-in, and only when you click.

Open it from **Models**, under **Agent apps** in the side menu, or search for **Go to Agent apps** in the command palette (`Ctrl+K` or `Cmd+K`).

## What each row shows

- **Installed.** The app's mark, its name and its version. A name tagged *Preview* is an app its maker calls a preview.
- **Not installed.** *Not installed*, and an **Install** button.

Each row shows only what applies to it now. An app that is not installed offers installing and nothing else.

## Install an app

1. Choose **Install** on the app's row.
2. Nekko shows the vendor's own install command in full. Read it. **Copy** puts it on your clipboard if you would rather run it yourself.
3. Choose **Install in terminal** to run it in a Nekko terminal that you can watch and type into.

Nothing runs until you click, and Nekko never runs a command that is not shown. When you come back to the page, it looks again and the row changes to *installed*.

When the vendor documents no install command for your system (Droid on Windows, for example), the row links to the vendor's page instead.

## Open an app in a terminal

**Open in terminal** starts the app in a Nekko terminal window, in the folder shown at the top of the page: the project you have open, or one you choose with **Choose a folder**. With no project and no choice it opens in your home folder.

**Terminal** opens a plain shell the same way.

## Point an app at Nekko's models

If you run local models in Nekko, the Model Server can serve them to your agent app. How depends on the app:

- **Apps with a config file** (OpenClaw so far; the others follow as each format is checked against its vendor's docs). Choose **Use Nekko's models**. Nekko shows the exact change to the app's own config file, saves a backup beside it, then writes only its own entries. **Undo** puts the file back. [Use Nekko with OpenClaw](openclaw.md) describes the flow in detail, and it is the same for every app.
- **Apps that read their endpoint from environment variables** (Claude Code, Copilot CLI). Choose **Open on Nekko's models**. Nekko opens a terminal whose environment holds the Model Server's address and key. Nothing is written to a file, a shell profile or the app's settings, and a terminal you open some other way is unchanged.

An app only shows these when the Model Server speaks the API it needs. Where Nekko has not verified an app's config format against the vendor's docs, the row says *not available yet* rather than guess.

Nekko never copies an app's own credentials. If the Model Server has a key, it goes only into that app's config file, or into that one terminal's environment.

## Claude Code

Claude Code's row has **Claude setup**, which opens the same Claude setup as **Add provider** in Models: subscription or API, sign-in and plan details. Nothing is repeated on this page.
