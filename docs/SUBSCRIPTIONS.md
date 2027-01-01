# Subscription sign-in

Nekko Agent can run chat turns on your existing ChatGPT (Plus/Pro/Business) subscription instead of a metered API key, and can mint an OpenRouter API key for you through OpenRouter's own sign-in. Both are optional: API keys remain available for Anthropic, OpenAI and OpenRouter, and local model servers (Ollama, LM Studio, vLLM) still cost $0.

## Reconnect ChatGPT on desktop

If ChatGPT rejects your sign-in, open **Models → OpenAI**, expand the affected account, and choose **Reconnect ChatGPT**. A new chat using that account also offers **Reconnect ChatGPT** above the message box when its models cannot load. If the first send is what fails, choose **Sign in again** in the failed reply notice, then **Retry**. Reconnecting keeps the chat's provider and model and doesn't send your message for you. A network outage, usage limit, or account you turned off isn't a reason to reconnect.

## Claude

Nekko Agent does not sign in to Claude plans (Free, Pro or Max). Anthropic's terms do not let third-party apps offer Claude.ai login, send requests on Claude plan credentials, or collect Claude credentials, so Nekko Agent does none of these. Earlier builds did; on its first start after the update, Nekko Agent deletes any saved Claude sign-in from this computer, turns off the providers that used one, and shows a one-time notice. Your chats are kept.

To use Claude in Nekko Agent, choose **Add provider → Claude**. One table compares the two ways to connect, and you pick by clicking a column:

- **Subscription** - Nekko Agent runs the Claude Code you already have installed, on your Pro, Max or Team plan. You sign in inside Claude Code itself; Nekko Agent never sees that sign-in and never reads Claude Code's credentials. Chat, code edits, approvals, the phone remote and your plan's usage limits work. Scheduled tasks and Nekko's own tools inside the chat are off for now, because Anthropic's terms don't clearly cover them for third-party apps. If Anthropic has approved your own use of them in writing, you can turn them on (see below).
- **API** - An Anthropic API key, or Claude through Amazon Bedrock, Google Vertex AI or Microsoft Foundry. Every Nekko Agent feature works, billed per token to that account.

Below the table, **How Nekko works with Claude** draws the option you picked: with API, everything runs inside Nekko on your computer and only the API call goes out; with Subscription, Nekko hands each turn to Claude Code, which runs beside it and calls Claude on your plan. Claude subscription models appear as the Opus, Sonnet and Haiku family aliases. Claude Code chooses the exact version; after a turn, the selected model's picker row shows the version Claude Code reported.

Nekko adds a short note after Claude Code's own system prompt, using Claude Code's documented `--append-system-prompt` option; it never replaces Claude Code's prompt or changes Claude Code itself. The note tells Claude Code that its replies are shown as Claude Code's (so it speaks as Claude Code, never as Nekko), how the chat shows designs, diagrams and choices, and that only the chat's folders are open. Your project's own instructions win on designs, diagrams and folders. The note is added on API keys, cloud accounts and Claude plans, but not while Nekko hasn't read how Claude Code is signed in.

A project can bring its own Claude Code settings: hooks, MCP servers, permissions and skills. In a terminal, Claude Code asks whether you trust the folder before it uses them. Nekko follows that answer: until you have given it, the chat runs without the project's settings when they could run commands, and says so. To use them, run `claude` in the folder once and accept its question. The project's `CLAUDE.md` always applies.

In a chat that runs on Claude Code, each finished reply starts with a left-aligned **Claude Code** header and a circular **CC** avatar: the text below it is what your own Claude Code wrote, shown as it wrote it. A reply from any other provider in the same chat (after you switch models, or one a local model answered) has no header. When turn statistics are visible, they still show the model and provider that ran each turn. The desktop app and the Local Web UI show the header; the iPhone and Android apps do not yet. Commits and pull requests Claude Code makes for you carry no AI attribution.

The terminal commands Claude Code runs in such a chat (its Bash and PowerShell tools) show in the transcript as terminal cards. While a command runs, its card is raised and its output streams in about once a second; you can **Stop task**, send it to the **Background** (it carries on, and the reply with it), **Share** its output into your message, or open the chat's command log. When it ends, the card settles with a done or error mark and keeps the output. The commands also appear in the chat window's **Logs**, each as `$ <command>` followed by its output.

When you pick Claude, Nekko first checks whether Claude Code is installed (it runs `claude --version` and `claude auth status`). If it isn't, **Install Claude Code** opens a terminal inside Nekko and runs Anthropic's own installer (`curl -fsSL https://claude.ai/install.sh | bash`, or `irm https://claude.ai/install.ps1 | iex` on Windows). If it isn't signed in, **Connect** opens Claude Code in that terminal so you can type `/login`. Once it's connected, the panel says so in green, with the account and plan it uses.

If you already saved a Claude account and Claude Code is missing when you add another, choose **Install** or **Already installed? Check again**. Once Nekko finds Claude Code, it looks for an unused, signed-out folder before offering **Sign in with Claude**. Installing alone does not start another sign-in.

If Claude Code gets signed out later, or its login expires, the chat's reply stops with **Sign-in expired** and a **Sign in again** button. It opens a terminal under the notice that runs `claude auth login` for that chat's Claude account, which opens Anthropic's sign-in page in your browser; the sign-in happens in Claude Code, and Nekko never sees it. Once Claude Code says it is signed in, the notice turns green with the account, and **Retry** sends your message again.

### Fable on a Claude plan

Anthropic doesn't sell Fable like the other models: what you get depends on your plan. The model picker says which case is yours beside each Fable model, using the plan Claude Code reports (`claude auth status`). Hover the row for one more sentence.

- **Pro**: Fable runs on usage credits, not on the plan's included usage ("Uses usage credits"). During a launch offer the row says until when it is included instead. The Fable 5.2 offer ends 16 November 2026 at 23:59 Pacific time, and the label changes by itself when it ends.
- **Max and Ultra**: included for up to 50% of your weekly usage, then usage credits ("Up to 50% of weekly usage").
- **Team and Enterprise**: depends on your seat. Premium seats work like Max, standard seats like Pro. Claude Code doesn't say which seat you have.
- **Free**: not included.

In a chat on Fable, a line above the message box tells you when Claude Code reports that you are **close to your Fable limit** for the week, and when **from here Fable uses your usage credits**. On Pro the second line is there from the start. What Claude Code reports always wins over the picker's label.

Nekko only tells you: it never stops you from picking Fable and never moves a chat to another account or model to get around a limit. Claude Code decides what runs. Anthropic changes these terms from time to time, so a label not checked in 60 days says **Check your plan** instead. The plan pages are [Claude Fable models on your plan](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan) and [Claude Fable 5.2 launch offers](https://support.claude.com/en/articles/17506494-claude-fable-5-2-launch-offers).

### Automatic chat titles with Claude Code

Claude Code does not automatically name a chat through its print-mode integration ([session naming in Claude Code](https://code.claude.com/docs/en/sessions#name-your-sessions)). By default, a Claude subscription chat keeps Nekko's prompt-prefix title unless you rename it yourself.

When the existing **Nekko tools** and **context note** capabilities both permit it for your sign-in, Nekko can ask Claude to name a new chat during the ordinary turn using `set_chat_title`. This names the Nekko chat, not Claude Code's own session. It uses the selected Claude Code only: no other provider, no title-only request, and no hidden extra turn. Nekko does not enable any capability or change your settings for naming.

Your chosen title is never replaced, even if you rename while Claude is working. Incognito, offline, delegated child and training-run chats are excluded. Claude may not call the tool, and existing permissions still apply; in that case the placeholder remains and manual rename is available. An unread sign-in or a subscription without the existing capability approval does not support this automatic path. Live subscription behavior has not been verified by the local fake-Claude tests.

### If Anthropic has approved your use

Some people have Anthropic's permission of their own, for example through an agreement with Anthropic. They can turn the plan's off-for-now features on in **Settings > Agents > Claude plan features** with **Anthropic has approved my use**. It is off by default and changes nothing for API keys or cloud accounts.

Only turn it on if Anthropic has approved it for you in writing. Anthropic's terms don't allow third-party apps to use these features on a Claude plan without approval, and Anthropic can limit or suspend an account that breaks them, without notice. Nekko can't check whether you have approval, so it is your decision and your responsibility.

What it turns on: scheduled tasks, workflows and auto-continue, and Nekko's own tools inside a Claude chat. Your plan's usage limits, as Claude Code reports them, and Nekko's note on Claude Code's system prompt are on for every plan without it. What it never turns on: cost estimates and model routing, which a plan can't support, and anything while Nekko hasn't yet read how Claude Code is signed in.

You can add more than one Claude account, subscription or API. See [Accounts and switching](accounts.md) for how, and for what Anthropic's terms allow with several Claude accounts.

## Subscriptions that run through an app

A Claude plan runs through Claude Code and a Google AI plan through Google's Antigravity app, both on your computer. Before you connect one, Nekko shows what that means: the app can read and change files in the folders you chat in and run commands there, and what you send goes to Anthropic or Google under your plan's terms, which on a personal plan can include training and human review. That comes with the subscription, not with Nekko. **What Nekko does to protect you** lists what Nekko does about it: it never reads your sign-in or the app's saved chats, starts only the vendor's own app and never with its option to skip approvals, asks you before the changes and commands the app asks about, and runs it only when you send a message. **What Nekko can’t do for you** says what is left to you: Nekko can't control what the vendor keeps or trains on, can't ask you about what the app's own settings already allow, can't undo a command once it has run, and can't run scheduled tasks or Nekko tools on a Claude plan without Anthropic's approval. API keys don't get this note: Nekko's own engine runs those.

## Google AI plan (Gemini)

A Google AI Pro or Ultra plan (Google One, including the 5 TB plan that comes with AI Pro) runs in Nekko Agent through Google's own **Antigravity CLI** (`agy`), the way a Claude plan runs through Claude Code. Gemini CLI no longer serves these plans, and Google's terms do not let other apps use the CLI's Google login, so Nekko never signs in to Google and never reads that login. A Google Workspace account is not covered by these plans.

1. Open **Models › Add provider › Google Gemini** and pick **Google AI plan**.
2. Read the note about what the plan's app can do, then press the button. Nekko installs Google's app if it isn't there, opens Google's sign-in in your browser, and connects when you have signed in. You only act in the browser.
3. Pick **Google AI plan** in the model picker. The chat runs in Google's app on your computer, with Nekko's transcript and approvals.

Limits: one Google account at a time (sign in as someone else inside `agy` with `/logout`); scheduled tasks and other turns nobody sends are refused, as for a ChatGPT plan; it cannot use Nekko's local models.

### Privacy with Antigravity

Read this before you use it on code you would not share.

- **Google may use your chats.** For personal accounts, Antigravity's terms say Google uses your prompts, code and replies to improve its products and models, and that people at Google may review them. Nekko starts Google's app with usage sharing turned off for its chats. To turn it off for your own use of `agy` too, open `/config` in it and turn off **Enable Telemetry**. Google says it still uses your data to run the service and keep it safe.
- **`agy` can act on its own.** Its default mode, `auto`, reads and edits files in your project and runs commands in its own sandbox without asking, and may read files outside the project. For Nekko's approvals to see every change, switch `agy` to the `default` mode (it asks first) in `/config`, or with Shift+Tab in the terminal.
- **What Nekko does.** Nekko starts only the official `agy`, with usage sharing off and never with its skip-permissions flag. Anything `agy` asks permission for, or asks Nekko to read, write or run, follows your chat's mode and stays inside the chat's folders. Nekko never reads your Google sign-in (it stays in your system keychain), Antigravity's settings or its saved conversations. Work `agy` does inside its own sandbox without asking does not pass through Nekko.

## ChatGPT on your phone

The iPhone and Android apps can run their own chats (**This iPhone** or **This phone**, no computer needed) on your ChatGPT plan too.

1. On iPhone, open **Settings → Models on This iPhone** and tap **ChatGPT**. On Android, open phone chats, **Add provider**, then **ChatGPT**.
2. Tap **Sign in with ChatGPT** and approve in the browser. The page says *Signed in to ChatGPT* and sends you back to the app.
3. Start a chat and pick one of your plan's models.

Each phone signs in on its own and keeps its sign-in in its Keychain or Keystore. It never shares a sign-in with your computers, so signing out on one doesn't sign out the other. While the sign-in page is open, the app listens on the phone's own loopback address (port 1455), where OpenAI sends the sign-in back. Nothing else on your network can reach it. If another app is using that port, close it and try again.

When the sign-in expires, the chat says so: open ChatGPT again and sign in, and your chats stay. Chats on the phone have no tools, the same as with an API key.

## How it works

The OAuth service in the engine daemon (`crates/nekkod/src/oauth.rs`) runs the sign-in flow:

1. **ChatGPT / Codex** - We use the public OAuth client that the Codex CLI uses. The app opens `https://auth.openai.com/oauth/authorize` and tries to listen on `http://localhost:1455/auth/callback` (the registered redirect for that client). After authorization, OpenAI returns an access token, a refresh token, and an `id_token`. The daemon decodes the `id_token` to extract your ChatGPT account id, which the backend requires.

2. **OpenRouter** - OpenRouter's PKCE flow listens on any free local port. After you approve, OpenRouter hands back an API key created for this app, billed to your OpenRouter balance.

The daemon keeps the actual tokens in `tokens.json` inside the data directory. At chat time, it resolves a fresh access token and injects it into the request. The renderer only ever sees a sanitized status object: connected, account id, token key, and expiry. It never sees or stores the token itself.

## More than one account

The model picker switches a chat between your accounts in one click; see [Accounts and switching](accounts.md). You can sign in more than one ChatGPT plan, for example a personal plan and a work one. Each gets its own provider, its own token and its own usage limits. To tell them apart, the app shows the email each one is signed in as next to its name, as in `ChatGPT · you@example.com`, in the model picker, the Utilization panel and the Capacity list.

The email comes from the ChatGPT `id_token`, stays in `tokens.json` next to the token, and is not part of a settings export. A plan signed in before this was added shows no email until you sign it in again. API keys and OpenRouter keys carry no email, so they show just the provider name.

## Caveats

ChatGPT lists the models its signed-in account's API catalog reports, cached for up to five minutes for that provider configuration. Nekko does not insert a guessed model when the catalog omits it. If the API cannot be reached and there is no fresh cached result, the model list reports an error instead of showing a compiled-in list; retry after reconnecting. The provider card's optional custom model id is a user-supplied override, not a claim that the account can run it.

The ChatGPT OAuth client is the same first-party client the Codex CLI uses. OpenAI's consumer terms are written around its own apps, so the flow may stop working at any time if OpenAI rotates the client id, changes a scope, or blocks the client. The API-key options are unaffected.

## Fallbacks

If port 1455 is busy, the ChatGPT sign-in switches to manual mode: after you authorize, copy the address the browser lands on and paste it into the app.

You can also import a sign-in you already did with the Codex CLI: `codex login` writes `~/.codex/auth.json`, and the app can read it and import the same token shape.

If a subscription session expires, the provider card shows the expiry and a **Sign in again** button. A reply that fails because the sign-in expired says **Sign-in expired** and has **Sign in again** right in the notice, so you can sign in without leaving the chat and then press **Retry**. A refused API key gets **Fix in Models** there instead.

## Security

- Tokens are stored in `tokens.json` under the Nekko Agent data directory. The file is created with mode `0600` and the permission is re-applied on startup.
- `tokens.json` is never included in a settings export. The export contains only provider configuration (base URL, label, and the opaque `tokenKey`), not the access or refresh tokens.
- The renderer never receives token values. It can only request status, sign out, or re-auth.
- Removing a subscription provider also deletes its stored token.
- A CI check (`scripts/check-claude-compliance.mjs`) fails the build if Claude sign-in, Claude credential reading or Claude plan limits come back.
