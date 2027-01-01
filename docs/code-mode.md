# Code mode

Code mode changes how a chat's tools reach the model. Normally the model is handed every tool as a separate definition (its name, what it does, and a JSON Schema of its inputs) on every request, and it calls tools one at a time, reading each result before deciding what to do next. In code mode the model gets two tools instead: one to look tools up, and one to run JavaScript that calls them. The model writes a short script, the script calls your tools in a sandbox, and only what the script returns goes back to the model.

The idea comes from Cloudflare's [Code Mode](https://blog.cloudflare.com/code-mode/) and Anthropic's [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp). Both found that models write calls against typed code more reliably than they make tool calls, and that most of the tokens an agent spends go on tool definitions and intermediate results the model never needed to read.

```
Tool list                                   Code mode
─────────                                   ─────────
Every request: 40 tool definitions          Every request: search_tools + run_code
model → grep            → 30 KB result      model → run_code:
model → read_file(a.ts) → 8 KB result         const hits = await tools.grep({ pattern: 'TODO', output_mode: 'content' });
model → read_file(b.ts) → 9 KB result         const files = [...new Set(hits.split('\n').map(l => l.split(':')[0]))];
model → (reads all of it, then answers)       return files.length;
                                            ← "12"
```

## Turning it on

Open the composer's **Mode** panel and turn on **Code mode** in the *Approach* column. It applies to that chat, and its sub-agents inherit it. Save the chat as a mode to keep it.

Code mode is separate from which tools are on. The **Tools** row still decides that: a tool you switch off there is left out of code mode too, and the script cannot call it.

If you haven't chosen an approach, the daemon gives known small local models, such as Gemma 4 E4B, the direct tool list. They can call a tool without first writing JavaScript. This also applies to small models on a connected computer's Model Server. Larger local models, unrecognized model IDs, and hosted models still default to code mode.

If you turn code mode on for one of those small models, it can still call the everyday file, search and shell tools directly. Everything else, such as your connected MCP tools, stays behind `search_tools` and `run_code`, so a long list of connectors does not fill a small context window.

In code mode, a small local model also gets help with a request for work: it receives the files you name along with your message and starts working before it thinks at length. If you name a test command in backticks and your approval settings already let it run, Nekko Agent runs it after each change. With or without code mode, a small local model cannot save an edit that would break a JavaScript or JSON file. See [the spec](../spec/context/small-local-models.md).

The default follows the model that actually answers each turn, even when Auto chooses a different one. If you explicitly turn code mode on or off, that choice sticks, including when it comes from a saved mode or your new-chat defaults. Sub-agents inherit an explicit choice; otherwise their own model determines the default. Claude Code and other agent apps run their own tools, so code mode does not apply to them.

The **Local only** starter leaves the tool approach alone, so an explicit choice stays in effect and a chat without one follows its model. A previously saved **Local only** preset that includes Code mode still applies it.

Sandbox chats always use the tool list. Their few tools already run in the container.

## What the model sees

- **`search_tools`** returns the tools that match a query as TypeScript signatures, for example:

  ```ts
  /** Search file contents with ripgrep. ... */
  tools.grep(input: {
    /** A Rust regular expression (ripgrep syntax), case-sensitive unless -i is set. ... */
    pattern: string;
    /** Optional file or directory to search. Defaults to the chat project. */
    path?: string;
    /** Only files matching this glob, e.g. "*.ts", "*.{ts,tsx}", "src/**\/*.rs"; ... */
    glob?: string;
    output_mode?: "files_with_matches" | "content" | "count";
    "-i"?: boolean;
    /* ... type, -n, -A, -B, -C, multiline, head_limit, offset */
  }): Promise<string>;
  ```

- **`run_code`** runs JavaScript as the body of an async function. `await tools.<name>(input)` calls a tool and returns its output as a string, and a failed tool throws a `ToolError` the script can catch. `return` sets what the model sees, alongside anything sent to `console.log`. Its description lists the available tools, one line each. The file, search and shell tools always show their field names there; when many MCP servers are connected, the other tools are listed by name only and `search_tools` gives their fields.

The model is asked to pass one JSON-serializable object with named fields. For example:

```js
const text = await tools.read_file({ path: 'notes.txt' });
await tools.write_file({ path: 'copy.txt', content: text });
return await tools.bash({ command: 'echo done' });
```

Small models often write plain arguments instead, as in `tools.read_file('notes.txt')`, `tools.write_file('copy.txt', text)` or `tools.grep('TODO', { path: 'src' })`. Those work too: each plain argument fills the tool's next required field, in order, when its type matches. Your chat checks and approves the resulting named call, exactly as if the model had written it that way. An argument that does not fit is refused with the right call shown, never dropped.

A script that calls tools but forgets to `return` or log anything gets back what those tools returned, cut at 8,000 characters.

A tool without required fields can be called without an argument. The signatures from `search_tools` are a reference, not TypeScript to paste into the script. `run_code` takes plain JavaScript without Markdown fences or imports. It does not support Node.js APIs like `require('fs')`. A bare command is not a script and is never run as one; the error shows how to pass it to the shell tool. Invalid argument shapes are rejected before the call reaches the host.

If the script cannot be parsed, no part of it runs. The failed `run_code` result tells the model where the parser got stuck when a line is available, gives targeted hints for unexpected `)` and `:`, and asks the model to send a corrected call on its next normal step. The sandbox does not edit or rerun the script itself. Runtime errors do not get that retry instruction: earlier tool calls might already have run.

A few tools stay as direct calls because they are about the conversation itself: asking you a question, the plan, the chat's title, finishing the chat, and sub-agents.

## Safety

Code mode adds no new permissions:

- The script runs in an embedded QuickJS engine with no direct network, filesystem, modules, or environment access. Scripts can use `setTimeout` and `clearTimeout` within the run's time limit. The only way out is a tool your chat already has.
- Every call a script makes goes through the same checks as a direct call: the chat's tool switches, guardrails, hooks and approvals. In **Ask** mode you approve each call the script makes, one by one.
- Successful `tools.exec` calls give the script separate stdout and stderr. Any hook notes are shown to the model alongside the script output, not mixed into the command streams.
- A script stops after 5 minutes (time spent in tool calls counts), when you press **Stop**, if it uses more than 64 MB of memory, or after 100 tool calls. Output over 40,000 characters is cut.

## How much it saves

Each reply made in code mode shows an estimate on its stats line, for example *≈14k saved by code mode*. Hover the line to see where the estimate comes from:

- **Tool definitions not sent**: the definitions code mode stood in for, less its own two tools, times the number of model calls in the reply.
- **Results kept out of context**: what the script's tool calls returned and were sent, less what the script returned to the model.
- **Tool lookups**: what `search_tools` added. This is code mode's own cost, and it is subtracted.

For a sense of scale: with no MCP servers, Nekko Agent's own tools take about 2,660 tokens of definitions on every model call as a list, and about 1,860 in code mode, so a 10-call reply saves about 8,000 tokens on definitions alone. Each MCP server adds its whole schema to the list but only one index line to code mode, so the gap grows with every server you connect. The bigger saving is often results: a script that reads twenty files and returns a count sends the model a number, not twenty files.

For the whole chat, hover the cost chip under the message box: **Saved by code mode · this chat** adds up every code-mode reply's estimate (net, so a reply where code mode cost more counts against the total) and says how many replies it covers. If the total comes out behind, it reads **Code mode cost · this chat** instead.

The figures are estimates at about 4 characters a token, the same rule the Context Inspector uses. They are not your provider's billed counts. If code mode costs more than a tool list on a reply (a very short tool list, or a single small call), the line shows nothing and the hover says by how much.

## Where code mode does not apply

- **Claude Agent chats.** Claude Code runs its own tools (Bash, Read, Edit and the rest), so Nekko Agent has nothing to wrap. The Code mode switch is off and disabled, with the line *Claude Code doesn't allow this. It has its own, internal approach.*, and these replies show no savings. A chat that was in code mode goes back to the tool list when it is on, or switches to, Claude Code. Pick a model other than Claude Code to use code mode.
- **Sandbox chats** keep the tool list: their few tools run in the container.

## When to use the tool list instead

- You want to watch each tool call appear in the transcript as it happens. In code mode a script's calls show up as approvals and in the script's output, not as separate rows.
- The chat has only a handful of small tools, and replies make one or two calls.
- The model keeps writing TypeScript annotations. Scripts must be JavaScript. After the same syntax error twice in a row, even at different lines, Nekko asks the model to look up the tool and start with one minimal JavaScript call. Different errors can each get one recovery prompt, with at most three recovery prompts per turn. If the model keeps repeating a failure after its prompt, it wraps up without tools. You can turn off Code mode and try again with the tool list.

## Coming next

- **Hypergate code mode**: the same `search_tools` and `run_code` served by [Hypergate](https://github.com/nekko-labs/hypergate), so any agent that connects to your MCP servers through it (Claude Code, Cursor, Codex) gets code mode too.
- Parallel tool calls from one script, code mode in sandbox chats, and a script's calls as their own transcript rows.
