---
title: "Key form: fill in a key and run one command, without the agent seeing it"
area: chat
---

# Key form: fill in a key and run one command, without the agent seeing it

`[desktop and Local Web UI: file, secret and text fields built 2026-12-26 (#5914). Keys in Hypergate and saving built 2026-12-27 (#5964). Move to Trash and sending a refused card back built 2026-12-27 (#5969). Tested in a hidden window, against Claude and one local model, and in a packaged Mac build with a real GitHub key from Hypergate. Move to Trash tested on macOS, Windows and Linux 2026-12-28 (#6011), and the marks around a block are put right (#6011). The rest of the form is not tested on Windows yet]` `[iPhone and Android: the notice built 2026-12-27 (#5931, #5932)]`

Design: nekko-brain `nekko-designs/secure-run-card-design.html`. Decision: [0198](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0198-run-one-command-with-keys-from-a-card-in-the-reply.md). Related: [Secrets in chat](secrets-in-chat.md), [Reply choices](reply-choices.md), [Run suggested commands](run-suggested-commands-in-a-terminal.md).

## User intent

Philip, 2026-12-26: "I want a way to securely add keys into a chat without the chat ever seeing it. It's annoying for a user to have to leave the chat and manage files."

Some setup steps need a key file and a couple of IDs passed to one command. Today the agent explains the steps and the person does them in a terminal. With the form, the person drops the file into the chat, checks the command and clicks Run. The agent learns only whether it worked.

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
| `use github` | A key Hypergate already holds, by service or by id. See [Keys in Hypergate](#keys-in-hypergate) |
| `run program arguments` | The one command |
| `input` | Everything after it is the command's standard input |

- A `https://` link at the end of a field's label becomes **Get it**, which opens in the browser.
- `from FIELD pattern` fills a `text` field from the chosen file's name. The `*` is the value. The person can change it.
- Names are environment variable names, each used once. A block has at most 8 fields and 8 KB, and its title at most 200 characters.
- `{{NAME}}` in `input` is replaced by the value. `{{NAME.path}}` in the `run` line is replaced by the path of a temporary file that holds the value.
- `{{NAME}}` in the `run` line works for `text` fields only, such as `--key-id {{KEY_ID}}`. A file or secret there makes the block invalid, because other programs on the computer can read a command's arguments.
- A `secret` that appears in neither place is set as an environment variable for the command. A `file` that appears in neither is refused: in trials it meant the agent forgot to use it.
- A block needs at least one `file`, `secret` or `use` line. A command that needs nothing secret belongs in an ordinary code block.
- A variable that changes what a program loads or runs (`PATH`, `NODE_OPTIONS`, `DYLD_*` and similar) can't be a field's name.

Five slips have only one possible meaning, so the engine reads them as meant. The form always shows the command and input it will really use:

- A command with no `run` in front, when no line starts with `run`.
- `gh secret set` with one value and no input: the value becomes its input.
- `NAME={{NAME}}` as the input of `gh secret set NAME` or `wrangler secret put NAME`: the `NAME=` is left out, since it would be saved with the value.
- `input {{NAME}}` on one line: the input starts there.
- `fly secrets import` with a key file outside three double quotes: the quotes are added. Without them the import fails and prints a line of the key.

Local models sometimes put the wrong marks around the block: one, two or four backticks, `~~~` or `'''`, or `/secure-run` to close it. When the turn ends, the engine puts the marks right in the saved reply (`secure_run::mend`), so the desktop, the Local Web UI and both phones draw the form from the same text. Until then the text shows as the model wrote it. Only the marks change, and only when the block has an end and a line that asks for something. A block with no end is left alone, since its input could take in the text after it.

A block that breaks a rule shows as an ordinary code block with the reason under it, and the agent is told why ([When a form is refused](#when-a-form-is-refused)). Where the form is not drawn, the block still reads as a list of what is needed and the command to run.

## What the person sees

- **Asks:** the title, the fields, the full command and its input with each blank shown by name. Run is off until every field is filled in.
- **File:** drop it on the form, use **Choose file**, or paste its text. The form shows its name and how many lines it has, never its contents.
- **Running:** the elapsed time and **Stop**. The fields lock.
- **Done:** "It worked", **Show output**, and **Move to Trash** for each file that was chosen ([Move to Trash](#move-to-trash)).
- **Failed:** the exit code, the last lines of output, **Try again**, **Share output** and **Skip**. The values are kept for 15 minutes, so the person can fix one field and run it again.
- **Skipped:** the form locks and says so.

The command and its input wrap and are never cut off or hidden behind a scroll. Hiding part of a command would let it send a key somewhere the person did not see.

### What the agent is told

The outcome goes into the chat as the person's next message, on the normal send path:

- `Ran: Set up iPhone push notifications. It worked.`
- `Ran: Set up iPhone push notifications. It failed with exit code 1.`
- `Skipped: Set up iPhone push notifications.`

A run that worked, or was stopped (`Stopped:` and the title), sends its line at once. A failure sends nothing by itself, since the person may fix a field and try again: **Skip** then sends the failure line. The line is sent once, however many windows show the form. **Share output** puts the redacted output in the composer for the person to read and send. File names and `text` values are not sent.

## How it runs

1. The form sends the values, the chat, the message and the block's text to the engine on `chat:secureRun`.
2. The engine looks for that exact block in the saved message and refuses if it isn't there. It never runs a command the renderer sends. It is the only parser: the form draws what the engine read (`chat:secureRunCard`).
3. It splits the `run` line into a program and arguments and starts the program directly in the chat's folder, with no shell.
4. It redacts the output with the same code as [Secrets in chat](secrets-in-chat.md), including each line of a multi-line value, and keeps the last 64 KB.
5. It deletes temporary files when the command ends. Files left by a crash are deleted at the next start.
6. With a `use` line it asks Hypergate for the key at the moment Run is pressed, for that program and those arguments, and sets it as the environment variable Hypergate names. The value is redacted from the output like anything typed.

Code: `crates/nekko-tools/src/secure_run.rs` (block, refusals, run), `crates/nekkod/src/secure_run.rs` (channels, `fix_by_itself`), `crates/nekko-native/src/trash.rs` (Trash), `crates/nekkod/src/hypergate.rs` (`Vault`), `apps/desktop/src/renderer/components/SecureRunCard.tsx`.

### Commands it refuses

- `|`, `&`, `;`, `<`, `>`, `$(` or a backtick outside quotes.
- Shells, interpreters and programs that run other programs: `sh`, `bash`, `python`, `node`, `env`, `sudo`, `npx` and the rest of the list Hypergate's lockdown uses.
- Tools that copy, print or send what they are given (`tee`, `cp`, `base64`, `ssh`), and the parts of `npm`, `cargo`, `docker`, `xcrun` and `hypergate` that run other programs.
- A program inside the chat's folder or a temporary folder. The agent could have written it. A chat whose folder is the home folder can't use a program installed under it.
- `gh secret set` with `--body`, which would put the value in the command's arguments.

A refused form shows the reason, with no fields and no Run.

### When a form is refused

The agent can't see that its form was refused, so the engine tells it. When a reply ends with a form that can't run, the engine sends the reasons as the next message, with a request to write the whole form again, or to give the command without a form if it needs no key. The message shows in the chat like any other and counts as background usage.

- **Once.** If the next form is refused too, it stops there. The trial below shows why once is enough.
- **Not sent** when the person stopped the reply, when another form in the same reply works, or when the refusal isn't the agent's to fix (a sandbox, archived or shared chat).
- **Claude chats on a Claude plan** get no automatic messages (see `unattended_runs` in `claude:capability`).
- **Ask for a fix** sends the same message by hand. It shows beside the reason after 3 seconds, when nothing has been said since the refused reply. That covers a second refusal and Claude chats on a Claude plan.

`curl` is the only web tool allowed, with one `https` URL and a short list of options: no redirects, proxies, verbose output or saving to a file (`-o /dev/null` is fine). It can't be combined with `use`, because Hypergate's keys arrive as environment variables and curl doesn't read them. The form says which host the values are sent to.

### Keys in Hypergate

A `use` line names a key the person already keeps in Hypergate, so nothing has to be typed. `use github` works when Hypergate holds one GitHub key; otherwise the line needs the key's id. Each key has its own row on the form, and Run stays off until all of them are ready. The form looks again every 3 seconds while one is not.

| Row | When | Button |
| --- | --- | --- |
| Uses … from Hypergate | This agent may use it | None |
| Needs … from Hypergate | Hypergate holds it and this agent may not use it yet | **Allow** |
| Hypergate doesn't have a key for … | | **Add it** |
| Hypergate has several keys for … | More than one fits, and this agent may use none or more than one of them | **Choose** |
| Needs … from Hypergate, which isn't running | | **Start Hypergate** |
| Needs … from Hypergate, which isn't connected | Nekko was never connected to it | **Connect** |

- **Allow, Add it and Choose** open Hypergate's own window. The person approves or types the key there, with Touch ID when lockdown is on. Nekko can't approve for them.
- **Who is asking:** Nekko's own Hypergate agent (`nekko-agent`), in every chat, because Nekko runs the command. An approval therefore covers any form, not one chat. The person still reads and presses Run each time.
- **Add it** opens a filled-in request in Hypergate 1.38.21 or later ([hypergate#215](https://github.com/nekko-labs/hypergate/pull/215)). Older versions open the list of keys.
- A field that asks for the same thing a ready key already fills is dropped from the form.

**Save to Hypergate if it works** is a checkbox on a `secret` field, off by default. After a run that worked, the engine sends the value to Hypergate, which may ask for Touch ID. The form then says it was saved, or why not. It is offered only while Hypergate answers and holds no key for that variable, so it never replaces one. Hypergate keeps one-line values only, so key files are not offered, and a value with line breaks is reported as not saved. A failed save doesn't change the run's result.

### Move to Trash

A downloaded key often stays in Downloads after it is used. Once the command has worked, the form has a row for each file that was chosen from disk, with **Move to Trash** (**Move to Recycle Bin** on Windows).

- Nothing moves without a click, and the file can be put back from the Trash.
- Only a file the run used, and only while it is still the same: the engine compares it with what the command was given and leaves a changed, replaced or linked file where it is, with the reason.
- A pasted key, or a file chosen in the Local Web UI, has no row, because its place on disk isn't known.
- The offer ends when the app closes. The path is held in memory only and is not in the chat, the log or the audit entry.
- It never deletes. Windows deletes for good, and reports success, where there is no Recycle Bin: a network share, a drive letter that stands for a folder, or a bin that is turned off. So the engine is told of each delete before it happens and refuses those. The form then says the file would be deleted for good, and it stays.
- Linux uses `gio trash`. Without it the form says the file was not moved.

## Rules

- **Only a click runs it.** There is no tool, event or setting that presses Run, in any approval mode.
- **One command per form.** A second step is a second form.
- **Values are never saved,** unless the person ticks **Save to Hypergate**. They go to no chat file, event, log, audit entry or model request. The renderer clears its copy once it has sent them. The engine holds them in memory until the command works, the person stops or skips it, 15 minutes pass after a failure, or the chat is deleted or the app closes. The form itself remembers what was typed for 15 minutes, in the window's memory only, so scrolling away loses nothing.
- **The audit log** records the title, the command with its blanks, the field names, the ids of Hypergate keys used, the exit code and the time.
- **Size:** 64 KB per value. Text must be UTF-8. A binary file works only through `{{NAME.path}}`.
- **Once per form.** After it works, the form stays locked. The agent writes a new one to run it again.

## Where it works

| Chat | Form |
| --- | --- |
| Nekko's own agents, Claude Code, agent apps over ACP, on the desktop and Local Web UI | Yes |
| A computer you are controlling from another one | Shows the block and says to fill it in on the computer the chat runs on |
| iPhone and Android | The same notice, then how it ended ([On a phone](#on-a-phone)) |
| Sandbox chats | No. The command would run outside the sandbox |
| Shared, archived, imported and sub-agent chats | A code block |

The rule that teaches the block goes where the `choices` rule goes (see [How each provider learns the block](reply-choices.md#how-each-provider-learns-the-block)). It must fit on one line with no `"` or `%`, because Claude Code's note is passed as a command argument on Windows. It is `SECURE_RUN_RULE` in `crates/nekko-context/src/prompt.rs`, about 295 tokens (about 395 before 2026-12-27), in the large and medium prompts and left out of the small one.

## On a phone

A finished block shows its title, the label of each file, secret and ID it asks for, the command, and "Fill this in on the computer this chat runs on." A `use` line shows as "github from Hypergate". There is nothing to type, run or skip, so no value is ever entered on the phone. The lines after `input` are not shown.

- **How it ended:** a later message from the person that reads `Ran:`, `Skipped:` or `Stopped:` with the same title replaces the request with "It worked", "It failed with exit code 1", "It was skipped" or "It was stopped". A failure gives way to what a later try says. An earlier message never marks a later block with the same title.
- **A code block instead:** while the reply is still arriving, when the block has no title, `run` line or anything to ask for, and in sandbox, archived and sub-agent chats.
- The phone reads the block only to show it. It does not repeat the engine's checks, so a block the computer refuses can still show as a form on the phone. The computer gives the reason.

## Tried in a packaged app

2026-12-27, an ad-hoc signed Mac build run hidden with its own profile, a stand-in model and the real Hypergate. The key was `use github`, plus a freshly made Ed25519 key file.

- `gh api user` worked and named the account. `gh auth token`, which prints the key, showed `[secret GH_TOKEN]`. `openssl pkey`, which prints the key file, showed `[secret KEY]`.
- Neither value was in the 92 files the run left (chats, audit log, app log, model requests), and the temporary folder was empty. The model was sent only the `Ran:` lines.
- Not covered: Touch ID, saving to the vault, a signed release build.
- Saving was tried the same day from the engine against a separate copy of Hypergate 1.38.21 with lockdown on and a stand-in for the Touch ID prompt. Approved, the key was stored with a note that it came from a chat. Declined, the form said it was not confirmed and nothing was stored.

## Tried with real models

2026-12-27, with the short rule as shipped. Eight setup tasks (an Apple push key into Fly, a notary key into `notarytool`, a GitHub secret, a Stripe check, two that use a key in Hypergate, a Cloudflare secret, an App Store upload) and three questions that need no key. Three runs each.

| Model | Setup replies that gave a form that runs | Form where none was needed |
| --- | --- | --- |
| Claude Opus | 24 of 24 | 0 of 9 |
| Claude Sonnet | 24 of 24 | 0 of 9 |
| Claude Haiku | 24 of 24 | 0 of 9 |
| Qwen3.8 27B (Q4), local, thinking off, 2 runs each | 8 of 16 | 0 of 6 |

- Every Claude form had the right command.
- The local model often puts a key in the command, which the form refuses, or shows no form. It writes a slightly wrong command in about half of the forms that run. The long rule gave it 7 of 16 on the same tasks.
- Two shorter wordings did worse and were dropped. 990 characters: 63 of 72 on Claude, with keys in the command more often. 1,121 characters: 66 of 72 on Claude and 3 of 16 on the local model. The shipped one is 1,179 characters.
- No hosted model outside Claude was tried.

**Telling the agent why, 2026-12-27.** The same eight tasks, three runs each, on the local model with the refusal sent back as built:

| Corrections allowed | Setup replies that gave a form that runs |
| --- | --- |
| None | 9 of 24 |
| One (as built) | 16 of 24 |
| Two | 17 of 24 |

- Of the seven forms the first correction gained, four had the right command. Three ran something else, such as `fly auth login` for a restart. The person reading the command is still the check.
- The other seven replies had no form at all, so there was nothing to refuse. In three of them the model wrote the block with single backticks.

**Putting the marks right, 2026-12-28.** The same tasks and model again, one correction allowed: 18 of 24 replies gave a form that runs, two of them only because the marks were put right. Runs differ by a few either way, so this is not a measured gain over the day before.

## Limits

- The person is the check on where a value goes. A command that looks right can still send a key to the wrong account or host.
- Redaction catches a value as written, URL-encoded or JSON-escaped, and line by line. A program that prints it another way, such as base64, gets past it.
- A file dropped beside the form, not on it, is attached to the message like any other file.
- An agent that runs as your user can read any file you can, including a key in Downloads. The form keeps values out of the chat; it does not wall off the computer.

## Acceptance

- The example above, with a made-up key and a stand-in for `fly`, passes the exact file contents to the program's input, with line breaks intact.
- In a daemon test, no value appears in any event, the saved chat, the audit log, the temporary folder afterwards or a model request.
- Changing the command in the renderer's message to the engine has no effect on what runs.
- Every refused form shows no Run button, and the engine refuses it too when called directly.
- A refused form is sent back to the agent once, and a good one never is.
- Move to Trash moves the file the run used, and leaves a changed file, a link and any other path alone.
- After a failure, Try again works without entering anything twice. After a restart the fields are empty.
- A Claude Code chat on a Claude plan shows the form from text alone, with no tool call.
- Real models (Claude Code, one hosted, one local) write a valid block for three setup tasks, and do not use it for commands that need no key. The results go in the PR.
