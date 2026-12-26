---
title: "Secure run card: fill in a key and run one command, without the agent seeing it"
area: chat
---

# Secure run card: fill in a key and run one command, without the agent seeing it

`[planned; nothing here is built]`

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
use fly-io-api-token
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
| `use credential-id` | A key Hypergate already holds. Repeatable |
| `run program arguments` | The one command |
| `input` | Everything after it is the command's standard input |

- A `https://` link at the end of a field's label becomes **Get it**, which opens in the browser.
- `from FIELD pattern` fills a `text` field from the chosen file's name. The `*` is the value. The person can change it.
- Names are environment variable names, each used once. A block has at most 8 fields.
- `{{NAME}}` in `input` is replaced by the value. `{{NAME.path}}` in the `run` line is replaced by the path of a temporary file that holds the value.
- A field that appears in neither place is set as an environment variable for the command.
- `{{NAME}}` in the `run` line makes the block invalid, because other programs on the computer can read a command's arguments.

A block that breaks a rule shows as an ordinary code block with the reason under it. Where the card is not drawn, the block still reads as a list of what is needed and the command to run.

## What the person sees

- **Asks:** the title, the fields, the full command and its input with each blank shown by name. Run is off until every field is filled in.
- **File:** drop it on the card, or use **Choose file**. The card shows its name and size, never its contents.
- **Running:** the elapsed time and **Stop**. The fields lock.
- **Done:** "It worked", **Show output**, and **Move to Trash** for each file that was chosen. Nothing is moved unless the person clicks.
- **Failed:** the exit code, the last lines of output, **Try again**, **Share output** and **Skip**. The values are kept, so the person can fix one field and run it again.
- **Skipped:** the card locks and says so.

The command and its input wrap and are never cut off or hidden behind a scroll. Hiding part of a command would let it send a key somewhere the person did not see.

### What the agent is told

The outcome goes into the chat as the person's next message, on the normal send path:

- `Ran: Set up iPhone push notifications. It worked.`
- `Ran: Set up iPhone push notifications. It failed with exit code 1.`
- `Skipped: Set up iPhone push notifications.`

Stop sends `Stopped:` and the title. **Share output** puts the redacted output in the composer for the person to read and send. File names and `text` values are not sent.

## How it runs

1. The card sends the values and the block's place in the chat (chat, message, block) to the engine on a new channel, `chat:secureRun`.
2. The engine reads the block from the saved message and parses it again. It never runs a command the renderer sends.
3. It splits the `run` line into a program and arguments and starts the program directly in the chat's folder, with no shell.
4. With a `use` line it starts `hypergate run --agent <agent> --with <id> -- program arguments`. Hypergate adds its key and passes the input through.
5. It redacts the output with the same code as [Secrets in chat](secrets-in-chat.md), including each line of a multi-line value.
6. It deletes temporary files when the command ends. Files left by a crash are deleted at the next start.

### Commands it refuses

- `|`, `&`, `;`, `<`, `>`, `$(` or a backtick outside quotes.
- Shells, interpreters and programs that run other programs: `sh`, `bash`, `python`, `node`, `env`, `sudo`, `npx` and the rest of the list Hypergate's lockdown uses.
- A program inside the chat's folder or a temporary folder. The agent could have written it.

A refused card shows the reason, with no fields and no Run.

A web tool (`curl`, `wget`, `http`) is allowed. The card then says which host the values are sent to. If the host cannot be read from the command, the card is refused.

### Keys in Hypergate

- **Allowed for this agent:** the card shows the key's name with a check.
- **Not allowed yet:** the card shows **Allow**, which goes through Hypergate's own approval (Touch ID when lockdown is on).
- **Not in Hypergate:** the card offers **Add it in Hypergate**, once Hypergate can take a request for a new key (planned there).
- **Hypergate is not running:** the card says so, and Run stays off.

**Save to Hypergate** on a `secret` field is off by default. It adds the value to the vault after a run that worked.

## Rules

- **Only a click runs it.** There is no tool, event or setting that presses Run, in any approval mode.
- **One command per card.** A second step is a second card.
- **Values are never saved.** They go to no chat file, event, log, audit entry or model request. The renderer clears its copy once it has sent them. The engine holds them in memory until the command works, the person skips, or the chat or app closes.
- **The audit log** records the title, the command with its blanks, the field names, the exit code and the time.
- **Size:** 64 KB per value. Text must be UTF-8. A binary file works only through `{{NAME.path}}`.
- **Once per card.** After it works, the card stays locked. The agent writes a new one to run it again.

## Where it works

| Chat | Card |
| --- | --- |
| Nekko's own agents, Claude Code, agent apps over ACP, on the desktop and Local Web UI | Yes |
| Phones, and a computer you are controlling from another one | Shows the request and says to fill it in on the computer that runs it |
| Sandbox chats | No. The command would run outside the sandbox |
| Shared, archived, imported and sub-agent chats, and automations | A code block |

The rule that teaches the block goes where the `choices` rule goes (see [How each provider learns the block](reply-choices.md#how-each-provider-learns-the-block)). It must fit on one line with no `"` or `%`, because Claude Code's note is passed as a command argument on Windows.

## Limits

- The person is the check on where a value goes. A command that looks right can still send a key to the wrong account or host.
- Redaction catches a value as written, URL-encoded or JSON-escaped, and line by line. A program that prints it another way, such as base64, gets past it.
- An agent that runs as your user can read any file you can, including a key in Downloads. The card keeps values out of the chat; it does not wall off the computer.

## Acceptance

- The example above, with a made-up key and a stand-in for `fly`, passes the exact file contents to the program's input, with line breaks intact.
- In a daemon test, no value appears in any event, the saved chat, the audit log, the temporary folder afterwards or a model request.
- Changing the command in the renderer's message to the engine has no effect on what runs.
- Every refused form shows no Run button, and the engine refuses it too when called directly.
- After a failure, Try again works without entering anything twice. After a restart the fields are empty.
- A Claude Code chat on a Claude plan shows the card from text alone, with no tool call.
- Real models (Claude Code, one hosted, one local) write a valid block for three setup tasks, and do not use it for commands that need no key. The results go in the PR.

## Build order

1. The parser, the card and the engine channel for `file`, `secret` and `text`, with stand-in programs in tests.
2. The taught rule, tried against real models.
3. `use` and Allow through Hypergate.
4. Move to Trash and Save to Hypergate.
5. The iPhone and Android notice.
