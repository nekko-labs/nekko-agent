# Install Nekko Agent from npm

Nekko Agent is on npm as [`nekko-agent`](https://www.npmjs.com/package/nekko-agent). It is the command line tool and MCP server, with the engine included, so you can use it without the desktop app.

```bash
npm install --global nekko-agent
nekko-agent setup
nekko-agent chat "What can you do?" --new
```

To try it without installing, put `npx` in front: `npx nekko-agent setup`.

## Choose a model

`nekko-agent setup` recommends models that fit your computer, with their download size and expected speed. Press Enter to take the first one. It downloads the model and the engine that runs it, then makes it the default. If you already have a model, it offers that instead.

In a script, `nekko-agent setup --yes` takes the recommended model, and `--model owner/repo --quant Q4_K_M` names one from Hugging Face.

To use an online provider instead, run `npx nekko-agent-local-web-ui` and add it in the browser. The command line uses the same settings.

## Which package to use

| You want | npm package | Run |
| --- | --- | --- |
| The terminal, or an MCP server for Claude Code, Codex or Cursor | [`nekko-agent`](https://www.npmjs.com/package/nekko-agent) | `nekko-agent` |
| The full app in your browser | [`nekko-agent-local-web-ui`](https://www.npmjs.com/package/nekko-agent-local-web-ui) | `npx nekko-agent-local-web-ui` |

For the desktop app, use the [installer](/docs#install-the-app) instead. The packages named `@nekko-labs/nekkod-*` hold the engine for each kind of computer. npm picks the right one, so you never install them yourself.

## What you need

- Node.js 22.12 or newer.
- Windows x64, macOS on Apple silicon, or Linux on x64 or arm64.
- On Linux, glibc 2.35 or newer: Ubuntu 22.04, Debian 12 or later. Alpine is not supported.
- To run models in a slim Linux container such as `node:22-slim`, the `libgomp1` package.
- npm's optional dependencies left on, which is the default. The engine arrives as one.

## Add it to Claude Code, Codex or Cursor

Choose a model first, as above.

Claude Code:

```bash
claude mcp add nekko-agent -- npx -y nekko-agent mcp
```

Codex:

```bash
codex mcp add nekko-agent -- npx -y nekko-agent mcp
```

Cursor, and any other client that reads `mcpServers`:

```json
{
  "mcpServers": {
    "nekko-agent": {
      "command": "npx",
      "args": ["-y", "nekko-agent", "mcp"]
    }
  }
}
```

The tools it offers, the approval policy and every command are in [CLI and MCP](/docs/cli).

## Usage reports

The command line sends no usage or crash reports unless you turn them on. `setup` asks once, and pressing Enter means no. Change it with `nekko-agent reports on` or `nekko-agent reports off`. [What a report contains](/docs/usage-reports).

## Update or remove it

```bash
npm install --global nekko-agent@latest
npm uninstall --global nekko-agent
```

Removing the package leaves your chats and settings in place.
