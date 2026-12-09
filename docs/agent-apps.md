# Agent apps

The **Agent apps** page lists the coding agents people already use: Claude Code, Codex CLI, OpenClaw, OpenCode, Hermes Agent, Droid, Pi, Oh My Pi, Cline, Copilot CLI, DeepSeek Harness, Qwen Code and Antigravity CLI, plus a plain terminal. It finds the ones on this computer, installs the ones you ask for, opens them in a Nekko terminal and can point them at Nekko's models.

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

- **Apps with a config file** (OpenClaw, Codex CLI, OpenCode, Hermes Agent, Droid, Pi, Oh My Pi and Qwen Code). Choose **Use Nekko's models**. Nekko shows the exact change to the app's own config file, saves a backup beside it, then writes only its own entries. **Undo** puts the file back. [Use Nekko with OpenClaw](openclaw.md) describes the flow in detail, and it is the same for every app.
- **Apps that read their endpoint from environment variables** (Claude Code, Copilot CLI). Choose **Open on Nekko's models**. Nekko opens a terminal whose environment holds the Model Server's address and key. Nothing is written to a file, a shell profile or the app's settings, and a terminal you open some other way is unchanged.

An app only shows these when the Model Server speaks the API it needs. Where Nekko has not verified an app's config format against the vendor's docs, the row says *not available yet* rather than guess.

### What Nekko writes

Nekko reads each vendor's own documentation for these, and only writes a format it could confirm there. The file is the one the app reads, and the dialog shows its exact path.

| App | File | What changes |
| --- | --- | --- |
| Codex CLI | `~/.codex/config.toml` (`CODEX_HOME`) | A `[model_providers.nekko]` table (`base_url` with `/v1`, `wire_api = "responses"`, the server's key as the table's bearer token when it has one). Turn on the default switch to also set `model_provider` and `model`. Codex needs the Model Server to serve the Responses API. |
| OpenCode | `~/.config/opencode/opencode.json` or `.jsonc` (`OPENCODE_CONFIG`) | A `provider.nekko` entry using OpenCode's OpenAI-compatible package, with the models. The default switch sets `model`. Only OpenCode V1's `provider` schema, see below. |
| Hermes Agent | `~/.hermes/config.yaml` (`HERMES_HOME`; `%LOCALAPPDATA%\hermes` on Windows) | The `model:` block becomes `provider: custom` with the first model, the server's address and key. Undo restores the block as it was. |
| Droid | `~/.factory/settings.json` | Entries named `Nekko: <model>` in `customModels`. Your own entries and your default model are left alone. |
| Pi | `~/.pi/agent/models.json` (`PI_CODING_AGENT_DIR`) | A `providers.nekko` entry with the models. Pick one with `/model`. |
| Oh My Pi | `~/.omp/agent/models.yml` (`PI_CODING_AGENT_DIR`) | A `providers.nekko` entry with the models. |
| Qwen Code | `~/.qwen/settings.json` | Entries in `modelProviders.openai`, and the server's key as `env.NEKKO_API_KEY` in the same file. The default switch sets the selected model. |

Your comments, quoting and layout are kept in every format, including TOML and YAML. A file that does not parse, or that Nekko cannot edit safely (YAML written in flow style on the path it needs, for example), is refused with the reason, and nothing is written.

**Not available yet.** DeepSeek Harness keeps its providers in a profile patch file whose shape Nekko could not confirm, and Cline has no documented file for a custom endpoint, so DeepSeek Harness's row says so and Cline's offers nothing, instead of guessing. OpenCode V2 renamed the key to `providers` and reshaped its entries, so a config that already uses it is refused until Nekko can tell the versions apart.

Nekko never copies an app's own credentials. If the Model Server has a key, it goes only into that app's config file, or into that one terminal's environment.

## Claude Code

Claude Code's row has **Claude setup**, which opens the same Claude setup as **Add provider** in Models: subscription or API, sign-in and plan details. Nothing is repeated on this page.
