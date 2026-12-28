# Nekko Agent CLI and MCP server

`nekko-agent` is the official npm package for [Nekko Agent](https://nekkoagent.com), by Nekko Labs.

**Give your terminal, Claude Code, Codex or Cursor a local AI teammate.** Ask Nekko Agent to trace a bug across files, propose a fix or run tests in a workspace you choose. Use a model on your computer or connect an online provider.

![Nekko Agent](https://raw.githubusercontent.com/nekko-labs/nekko-agent/main/docs/brand/nekko-banner-1280x640.png)

[Website](https://nekkoagent.com) · [Install guide](https://nekkoagent.com/docs/npm) · [Documentation](https://nekkoagent.com/docs) · [Desktop app](https://github.com/nekko-labs/nekko-agent/releases/latest) · [Source](https://github.com/nekko-labs/nekko-agent)

Free and open source (MIT). Local models can work offline after setup, without an account. If you choose an online provider, it receives the context you send.

## Start in the terminal

Use Node.js 22.12 or newer. The bundled engine supports Windows x64, Apple silicon and Linux x64 or arm64 with glibc 2.35 or newer (Ubuntu 22.04, Debian 12 or later; not Alpine). To run models in a slim Linux container, also install `libgomp1`. Keep npm optional dependencies enabled to install it.

```bash
npm install --global nekko-agent
nekko-agent setup
nekko-agent chat "What can you do?" --new
```

`setup` recommends models that fit your computer, with their download size and expected speed. Press Enter to take the first one. It downloads the model, and the engine that runs it, then makes it the default. If you already have a model, it offers that instead.

- **In a script:** `nekko-agent setup --yes` takes the recommended model. `nekko-agent setup --model owner/repo --quant Q4_K_M` names one from Hugging Face.
- **An online provider instead:** add it in the browser with `npx nekko-agent-local-web-ui`. The CLI uses the same settings.

To let it work on a folder, add the folder and use its ID:

```bash
nekko-agent workspace add /path/to/my-project
nekko-agent chat "Find the test commands" --workspace WORKSPACE_ID --new
```

### Usage reports are off

The CLI sends no usage or crash reports unless you turn them on. `setup` asks once, and pressing Enter means no. Change it with `nekko-agent reports on` or `nekko-agent reports off`. [What a report contains](https://nekkoagent.com/docs/usage-reports).

### Where it connects

- **Local (default)**: talks to the running app if there is one, else starts a
  private `nekkod` on a data dir: `~/.nekko/nekko-agent`
  (shared with the web/Docker edition). Set `NEKKO_DATA_DIR` to the desktop app's
  dir to share that instead (`%APPDATA%/Nekko Agent/nekko-agent` on Windows,
  `~/Library/Application Support/Nekko Agent/nekko-agent` on macOS).
- **Remote**: pass `--url http://host:1440` (or `NEKKO_URL`) to talk to a
  **running** Nekko Agent server over HTTP+WS, your live instance, a Docker
  container, or another machine. Add `--token` (or `NEKKO_TOKEN`) if it's secured.

Add `--json` to `status`/`sessions` for machine-readable output.

## Run a task

Replace `WORKSPACE_ID` and `SESSION_ID` with IDs from the lists below.

```bash
nekko-agent status                          # providers, model, workspaces, sessions, relay
nekko-agent sessions                        # list chats
nekko-agent chat "Summarize README.md and list the test commands" --workspace WORKSPACE_ID --new
nekko-agent chat "and now add tests" --session SESSION_ID
```

New CLI chats on a local runtime or connected Model Server are temporary. Their
IDs are for tracking the running turn, not for resuming it afterward. Use
`--session` with an existing saved chat to keep the conversation.

`chat` defaults to guardrails approval. Use `--approve yolo` only when you
explicitly want unattended tool approval.

## MCP server

Choose a model first with `nekko-agent setup`, or the first task your client sends has nothing to answer it.

```bash
nekko-agent mcp        # JSON-RPC 2.0 over stdio
```

Register it in **Claude Code**:

```bash
claude mcp add nekko-agent -- nekko-agent mcp
```

Or in any MCP client config:

```json
{ "mcpServers": { "nekko-agent": { "command": "nekko-agent", "args": ["mcp"] } } }
```

### Tools exposed

Start with `nekko-agent_status` to check available providers and workspaces. Use `nekko-agent_chat` for a task and pass the returned session ID to continue it.

| Tool | What |
| --- | --- |
| `nekko-agent_chat` | Run an agent turn (reads/edits/runs in your workspace) and wait for it, up to `timeoutSeconds` (default 3600); returns the reply. Omit `sessionId` to start fresh. `approve` defaults to guardrails, and a chat the call creates keeps that policy as its mode. |
| `nekko-agent_list_sessions` | List sessions. |
| `nekko-agent_new_session` | Create a session, returns its id. |
| `nekko-agent_get_session` | Get a transcript. |
| `nekko-agent_status` | Providers, default model, workspaces, session count, relay status. |
| `nekko-agent_train_start` | Start a **training run**: a local data-scientist agent benchmarks candidates, fine-tunes, evaluates, and reports experiments with scores. |
| `nekko-agent_train_status` | Experiment tree + leader for one run (or a summary of all runs). |
| `nekko-agent_train_hint` | Queue guidance the agent folds into its next experiments. |
| `nekko-agent_train_stop` | Stop a run. |
| `nekko-agent_local_status` | Built-in engine and local runtimes: running, loaded models, memory. |
| `nekko-agent_local_models` | Downloaded models, with size, quantization, loaded state and GPU fit. |
| `nekko-agent_model_search` | Find GGUF models on Hugging Face. |
| `nekko-agent_model_download` | Download a model (returns a job id); `nekko-agent_downloads` / `nekko-agent_download_cancel` follow it. |
| `nekko-agent_model_load` / `nekko-agent_model_unload` | Run or free a local model; load starts the engine if needed. |
| `nekko-agent_runtime_start` / `nekko-agent_runtime_stop` | Start or stop the engine (or Ollama/LM Studio via `providerId`). |

So an MCP client can say "run this model": load it (downloading first if
needed), then pass the returned `provider` and `model` to `nekko-agent_chat`.
The same operations are in the CLI as `nekko-agent local status|list|search|download|downloads|cancel|load|unload|start|stop`.

So an MCP client can say "train me a model for X": start a run whose goal is
to benchmark existing models for X (reported as scored experiments, i.e. the
recommendation step) and then fine-tune to beat the best of them.

**Swarms**: call `nekko-agent_new_session` a few times and fan out `nekko-agent_chat`
across the session ids, each is an independent agent driving your local model.
