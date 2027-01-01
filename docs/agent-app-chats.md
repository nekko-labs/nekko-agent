# Chat with other agent apps

Run the coding agent you already use inside a Nekko chat. Nekko drives your installed copy of the app, so you keep its own sign-in, models and settings, and the chat gets Nekko's transcript, approvals, plan sheet, Stop and phone access.

Claude Code has its own setup (**Add provider > Claude subscription**). This page is about every other app that speaks the Agent Client Protocol (ACP).

## Which apps

| App | Starts with | Notes |
| --- | --- | --- |
| OpenCode | `opencode acp` | Checked end to end on a real install |
| OpenClaw | `openclaw acp` | Needs its gateway running |
| Hermes Agent | `hermes acp` | Needs a model provider set up in Hermes |
| Qwen Code | `qwen --acp` | |
| Pi | `npx -y pi-acp` | Through the `pi-acp` adapter; needs Node's `npx` |
| Oh My Pi | `omp acp` | |
| Cline | `cline --acp` | |
| Codex CLI | `npx -y @agentclientprotocol/codex-acp` | Through OpenAI's adapter; needs Node's `npx` |
| Copilot CLI | `copilot --acp` | Preview: the vendor's ACP mode is not final |
| Droid | `droid exec --output-format acp` | Preview |
| DeepSeek Harness | `dsh acp` | Preview |

Nekko does not install, update or sign in to any of these. Install the app the way its vendor says, sign in to it yourself in a terminal, then it shows up in Nekko.

## Start a chat

The model picker lists models only, so it no longer offers agent apps, and a new chat cannot be moved onto one for now. To use an app today, run it in its own terminal.

A chat that already runs on an app keeps running on it, and the picker's chip shows the app's name. Send a message and the app's replies, tool calls and plan appear in the transcript and plan sheet.

Stop cancels the turn and keeps what the app had written. The app stays running between messages and ends after 15 idle minutes. The chat remembers the app's session, so a later message continues it when the app can bring the session back; otherwise it starts a new one.

If an app says it needs you to sign in, open it in a terminal, sign in there, and send your message again.

## Approvals, folders and terminals

- **Approvals.** When the app asks permission to run a command or change a file, the request appears in Nekko's approval bar and follows the chat's mode (Ask, Guardrails, YOLO, Plan), the same as for Claude Code. Nekko only ever allows or refuses that one request; it never grants "always allow" for you. Whether an app asks at all is the app's own setting: some allow their own edits by default and never ask.
- **Folders.** The app can read and write files through Nekko only inside the chat's folders. Changing git configuration is refused, and changing a file other programs run commands from (a shell profile, a folder's hooks) asks first.
- **Terminals.** Commands the app runs through Nekko run in a Nekko terminal listed for the chat, so you can see them. A finished terminal stays in the panel.

## Scheduled and automatic runs

Every message you send is a person's. A turn nobody sent (a scheduled task, a watch, continuing at a limit) goes through admission like it does for Claude Code, and each app has a policy: apps used on a consumer plan, Codex CLI and Copilot CLI today, refuse such turns, because their plans are written for a person using the app. If an app is signed in with an API key instead, set `allowUnattended: true` on that provider's `acpAgent` entry in settings (there is no screen for it yet).

## What you do not get

Nekko shows what ACP carries: replies, thoughts, tool calls, plans and permission requests. It does not show an app's own sub-agents, and Nekko's own tools (watches, pictures, chat naming), MCP servers and context compaction do not apply to these chats: the app keeps its own context. An app's token usage appears only if the app reports it.

## Privacy

Nekko starts the app with your environment as it is and never reads or copies the app's credentials. The app talks to whatever model service it is set up to use: Nekko's Privacy Shield cannot see or change that, so the chat is marked as external. Cloud-only chats can use an agent app; offline chats cannot.
