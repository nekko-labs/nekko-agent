---
title: "Secure run card: fill in a key and run one command, without the agent seeing it"
area: chat
---

# Secure run card: fill in a key and run one command, without the agent seeing it

`[desktop and Local Web UI: file, secret and text fields built 2026-12-26 (#5914). Tested with stand-in programs, in a hidden window, and against Claude and one local model. Not yet seen in a packaged app or on Windows. Hypergate keys and Move to Trash are planned]` `[iPhone and Android: the notice built 2026-12-27 (#5931, #5932)]`

Design: nekko-brain `nekko-designs/secure-run-card-design.html`. Decision: [0198](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0198-run-one-command-with-keys-from-a-card-in-the-reply.md). Related: [Secrets in chat](secrets-in-chat.md), [Reply choices](reply-choices.md), [Run suggested commands](run-suggested-commands-in-a-terminal.md).

## User intent

Philip, 2026-12-26: "I want a way to securely add keys into a chat without the chat ever seeing it. It's annoying for a user to have to leave the chat and manage files."

Some setup steps need a key file and a couple of IDs passed to one command. Today the agent explains the steps and the person does them in a terminal. With the card, the person drops the file into the chat, checks the command and clicks Run. The agent learns only whether it worked.

It has to work in Claude Code chats, which have no secret box.

## How the agent asks

A fenced block with the language `secure-run`:

````
```secure-run
Set up iPhone push notifications
file APNS_KEY_P8: Push key from Apple (.p8) https://developer.apple.com/account/resources/authkeys/list
text APNS_KEY_ID: Key ID (10 characters) from APNS_KEY_P8 AuthKey_*.p8
text APNS_TEAM_ID: Team ID (10 characters)
run fly secrets import -a nekko-agent-relay
input
APNS_KEY_P8="""{{APNS_KEY_P8}}"""
APNS_KEY_ID={{APNS_KEY_ID}}
APNS_TEAM_ID={{APNS_TEAM_ID}}
```
````

| Line | Meaning |
| --- | --- |
| First line | What the command does, in the agent's words |
| `file NAME: label` | A file to drop or choose |
| `secret NAME: label` | A masked value. Pasting keeps line breaks |
| `text NAME: label` | A value that is fine to show on screen, such as an ID |
| `use credential-id` | `[planned]` A key Hypergate already holds. Refused for now, with that reason |
| `run program arguments` | The one command |
| `input` | Everything after it is the command's standard input |

- A `https://` link at the end of a field's label becomes **Get it**, which opens in the browser.
- `from FIELD pattern` fills a `text` field from the chosen file's name. The `*` is the value. The person can change it.
- Names are environment variable names, each used once. A block has at most 8 fields and 8 KB, and its title at most 200 characters.
- `{{NAME}}` in `input` is replaced by the value. `{{NAME.path}}` in the `run` line is replaced by the path of a temporary file that holds the value.
- `{{NAME}}` in the `run` line works for `text` fields only, such as `--key-id {{KEY_ID}}`. A file or secret there makes the block invalid, because other programs on the computer can read a command's arguments.
- A `secret` that appears in neither place is set as an environment variable for the command. A `file` that appears in neither is refused: in trials it meant the agent forgot to use it.
- A variable that changes what a program loads or runs (`PATH`, `NODE_OPTIONS`, `DYLD_*` and similar) can't be a field's name.

A block that breaks a rule shows as an ordinary code block with the reason under it. Where the card is not drawn, the block still reads as a list of what is needed and the command to run.

## What the person sees

- **Asks:** the title, the fields, the full command and its input with each blank shown by name. Run is off until every field is filled in.
- **File:** drop it on the card, use **Choose file**, or paste its text. The card shows its name and how many lines it has, never its contents.
- **Running:** the elapsed time and **Stop**. The fields lock.
- **Done:** "It worked" and **Show output**. `[planned]` **Move to Trash** for each file that was chosen.
- **Failed:** the exit code, the last lines of output, **Try again**, **Share output** and **Skip**. The values are kept for 15 minutes, so the person can fix one field and run it again.
- **Skipped:** the card locks and says so.

The command and its input wrap and are never cut off or hidden behind a scroll. Hiding part of a command would let it send a key somewhere the person did not see.

### What the agent is told

The outcome goes into the chat as the person's next message, on the normal send path:

- `Ran: Set up iPhone push notifications. It worked.`
- `Ran: Set up iPhone push notifications. It failed with exit code 1.`
- `Skipped: Set up iPhone push notifications.`

A run that worked, or was stopped (`Stopped:` and the title), sends its line at once. A failure sends nothing by itself, since the person may fix a field and try again: **Skip** then sends the failure line. The line is sent once, however many windows show the card. **Share output** puts the redacted output in the composer for the person to read and send. File names and `text` values are not sent.

## How it runs

1. The card sends the values, the chat, the message and the block's text to the engine on `chat:secureRun`.
2. The engine looks for that exact block in the saved message and refuses if it isn't there. It never runs a command the renderer sends. It is the only parser: the card draws what the engine read (`chat:secureRunCard`).
3. It splits the `run` line into a program and arguments and starts the program directly in the chat's folder, with no shell.
4. It redacts the output with the same code as [Secrets in chat](secrets-in-chat.md), including each line of a multi-line value, and keeps the last 64 KB.
5. It deletes temporary files when the command ends. Files left by a crash are deleted at the next start.
6. `[planned]` With a `use` line it starts `hypergate run --agent <agent> --with <id> -- program arguments`. Hypergate adds its key and passes the input through.

Code: `crates/nekko-tools/src/secure_run.rs` (block, refusals, run), `crates/nekkod/src/secure_run.rs` (channels), `apps/desktop/src/renderer/components/SecureRunCard.tsx`.

### Commands it refuses

- `|`, `&`, `;`, `<`, `>`, `$(` or a backtick outside quotes.
- Shells, interpreters and programs that run other programs: `sh`, `bash`, `python`, `node`, `env`, `sudo`, `npx` and the rest of the list Hypergate's lockdown uses.
- Tools that copy, print or send what they are given (`tee`, `cp`, `base64`, `ssh`), and the parts of `npm`, `cargo`, `docker`, `xcrun` and `hypergate` that run other programs.
- A program inside the chat's folder or a temporary folder. The agent could have written it. A chat whose folder is the home folder can't use a program installed under it.
- Forms that fail or save the wrong thing: `gh secret set` with `--body` or with no input, and `fly secrets import` with a key file outside three double quotes (it fails and prints a line of the key).

A refused card shows the reason, with no fields and no Run.

`curl` is the only web tool allowed, with one `https` URL and a short list of options: no redirects, proxies, verbose output or saving to a file. The card says which host the values are sent to.

### Keys in Hypergate

`[planned]` Hypergate can now take a request for a key it doesn't have ([hypergate#215](https://github.com/nekko-labs/hypergate/pull/215)). The card does not use Hypergate yet.

- **Allowed for this agent:** the card shows the key's name with a check.
- **Not allowed yet:** the card shows **Allow**, which goes through Hypergate's own approval (Touch ID when lockdown is on).
- **Not in Hypergate:** the card offers **Add it in Hypergate**, once Hypergate can take a request for a new key (planned there).
- **Hypergate is not running:** the card says so, and Run stays off.

**Save to Hypergate** on a `secret` field is off by default. It adds the value to the vault after a run that worked.

## Rules

- **Only a click runs it.** There is no tool, event or setting that presses Run, in any approval mode.
- **One command per card.** A second step is a second card.
- **Values are never saved.** They go to no chat file, event, log, audit entry or model request. The renderer clears its copy once it has sent them. The engine holds them in memory until the command works, the person stops or skips it, 15 minutes pass after a failure, or the chat is deleted or the app closes. The card itself remembers what was typed for 15 minutes, in the window's memory only, so scrolling away loses nothing.
- **The audit log** records the title, the command with its blanks, the field names, the exit code and the time.
- **Size:** 64 KB per value. Text must be UTF-8. A binary file works only through `{{NAME.path}}`.
- **Once per card.** After it works, the card stays locked. The agent writes a new one to run it again.

## Where it works

| Chat | Card |
| --- | --- |
| Nekko's own agents, Claude Code, agent apps over ACP, on the desktop and Local Web UI | Yes |
| A computer you are controlling from another one | Shows the block and says to fill it in on the computer the chat runs on |
| iPhone and Android | The same notice, then how it ended ([On a phone](#on-a-phone)) |
| Sandbox chats | No. The command would run outside the sandbox |
| Shared, archived, imported and sub-agent chats | A code block |

The rule that teaches the block goes where the `choices` rule goes (see [How each provider learns the block](reply-choices.md#how-each-provider-learns-the-block)). It must fit on one line with no `"` or `%`, because Claude Code's note is passed as a command argument on Windows. It is `SECURE_RUN_RULE` in `crates/nekko-context/src/prompt.rs`, about 400 tokens, in the large and medium prompts and left out of the small one.

## On a phone

A finished block shows its title, the label of each file, secret and ID it asks for, the command, and "Fill this in on the computer this chat runs on." A `use` line shows as "credential-id from Hypergate". There is nothing to type, run or skip, so no value is ever entered on the phone. The lines after `input` are not shown.

- **How it ended:** a later message from the person that reads `Ran:`, `Skipped:` or `Stopped:` with the same title replaces the request with "It worked", "It failed with exit code 1", "It was skipped" or "It was stopped". A failure gives way to what a later try says. An earlier message never marks a later block with the same title.
- **A code block instead:** while the reply is still arriving, when the block has no title, `run` line or anything to ask for, and in sandbox, archived and sub-agent chats.
- The phone reads the block only to show it. It does not repeat the engine's checks, so a block the computer refuses can still show as a card on the phone. The computer gives the reason.

## Tried with real models

2026-12-26, with the rule as shipped. Four setup tasks (an Apple push key into Fly, a notary key into `notarytool`, a GitHub secret, a Stripe check) and two questions that need no key.

| Model | Setup replies that gave a card that runs | Right command | Card where none was needed |
| --- | --- | --- | --- |
| Claude Opus, Sonnet and Haiku, 3 runs each | 35 of 36 | 34 of 36 | 0 of 18 |
| Qwen3.8 27B (Q4), local, thinking off, 2 runs, on a slightly earlier wording | 3 of 8 | 1 of 8 | 0 of 4 |

- The two Claude misses: Sonnet gave `gh secret set` no input, which the card refuses with that reason, and Haiku added a flag `gh` rejects.
- The first wording gave a runnable card in 4 of 9 replies. Allowing IDs as arguments, longer titles and more of curl's options fixed most of that.
- With no usable card, the local model asked for the file's path or showed a command, as before the card existed.
- With thinking on, the local model used its whole 3,500 token limit without answering. No hosted model outside Claude was tried.

## Limits

- The person is the check on where a value goes. A command that looks right can still send a key to the wrong account or host.
- Redaction catches a value as written, URL-encoded or JSON-escaped, and line by line. A program that prints it another way, such as base64, gets past it.
- A file dropped beside the card, not on it, is attached to the message like any other file.
- An agent that runs as your user can read any file you can, including a key in Downloads. The card keeps values out of the chat; it does not wall off the computer.

## Acceptance

- The example above, with a made-up key and a stand-in for `fly`, passes the exact file contents to the program's input, with line breaks intact.
- In a daemon test, no value appears in any event, the saved chat, the audit log, the temporary folder afterwards or a model request.
- Changing the command in the renderer's message to the engine has no effect on what runs.
- Every refused form shows no Run button, and the engine refuses it too when called directly.
- After a failure, Try again works without entering anything twice. After a restart the fields are empty.
- A Claude Code chat on a Claude plan shows the card from text alone, with no tool call.
- Real models (Claude Code, one hosted, one local) write a valid block for three setup tasks, and do not use it for commands that need no key. The results go in the PR.

## Next

1. `use` and Allow through Hypergate, and **Save to Hypergate**.
2. Move to Trash.
