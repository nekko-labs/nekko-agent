# Nekko Agent

**[nekkoagent.com](https://nekkoagent.com)** · The personal, local AI agent you can trust: private local AI and a built-in model server in one free, open-source app.

![Nekko Agent](docs/brand/nekko-banner-1280x640.png)

Run powerful AI models on your own computer, or bring in supported online providers when you want them. Chat, cowork and code in one app, or use the same engine from the Local Web UI, CLI or MCP.

Free and open source. MIT licensed. No account needed for local AI. Local work can run offline after setup.

[**Download**](https://github.com/nekko-labs/nekko-agent/releases/latest) · [npm](https://www.npmjs.com/package/nekko-agent) · [Website](https://nekkoagent.com) · [Documentation](https://nekkoagent.com/docs) · [Features and limitations](https://nekkoagent.com/docs/features)

[![Nekko Agent MCP server](https://glama.ai/mcp/servers/nekko-labs/nekko-agent/badges/score.svg)](https://glama.ai/mcp/servers/nekko-labs/nekko-agent)

## Highlights

- **Fast local models.** Search, download and run models from Hugging Face with the built-in Local Model Server, or connect Ollama, LM Studio or vLLM. Measurably faster than Ollama on the same weights ([benchmarks](docs/benchmarks.md)).
- **Local or online, per chat.** Use ChatGPT subscription sign-in, Anthropic or OpenAI API keys, OpenRouter or any compatible endpoint. Claude subscriptions run through your installed Claude Code.
- **Code, review, approve.** Read, search and edit across the project folders you pick. Inspect changes line by line and keep or undo native text-tool edits ([what file recovery covers](docs/file-recovery.md)).
- **See every request.** The Context Inspector shows the files, instructions, memory and token counts in each request. [Privacy Shield](docs/privacy-shield.md) can replace supported sensitive values with placeholders before text goes to a cloud model.
- **Automate repeat work.** Schedule tasks or run them on supported triggers, with run history and output.
- **Delegate and follow progress.** Split independent jobs into sub-agents. Connect GitHub, Linear, Slack, Discord, Gmail and Drive.
- **Create more than code.** Produce reports, Mermaid diagrams and editable HTML prototypes from the workbench.
- **CLI and MCP.** Drive the same engine from Claude Code, Codex, Cursor or any MCP client. Install it from [npm](https://www.npmjs.com/package/nekko-agent); see [CLI and MCP](docs/CLI.md).
- **Continue from your phone (beta).** Pair a native iOS or Android app to follow chats, answer questions and approve commands on your computer.

![Two agent chats side by side: one on a local model, one on an online model](docs/media/side-by-side.png)

## Install

Download the latest build for Windows, Apple-silicon macOS or Linux from the [GitHub releases page](https://github.com/nekko-labs/nekko-agent/releases/latest). macOS builds are signed and notarized when release signing is configured. Windows builds are currently unsigned. See [signing and verification](docs/signing.md) before trusting a build.

### Install from npm

For the terminal, or an MCP server inside Claude Code, Codex or Cursor, install [`nekko-agent`](https://www.npmjs.com/package/nekko-agent) from npm. The engine is included. It needs Node.js 22.12 or newer.

```bash
npm install --global nekko-agent
nekko-agent status
```

For the full app in your browser, run [`nekko-agent-local-web-ui`](https://www.npmjs.com/package/nekko-agent-local-web-ui):

```bash
npx nekko-agent-local-web-ui
```

More in [Install from npm](https://nekkoagent.com/docs/npm).

## Run from source

### Prerequisites

- [Node.js 22.12.0 or newer](https://nodejs.org/en/download) with npm
- [Rust through rustup](https://rustup.rs) (includes Cargo)

Close and reopen your terminal after installing either tool so PATH refreshes, then confirm:

```bash
node --version       # 22.12.0 or newer
npm --version
rustc --version
cargo --version
```

### Build and launch

```bash
git clone https://github.com/nekko-labs/nekko-agent
cd nekko-agent
npm install
npm run local        # build the desktop app and launch it
```

Or run the Local Web UI at `http://localhost:1440`:

```bash
npm run build:nekkod # build the engine on a fresh checkout
npm run web
```

Or with Docker:

```bash
docker compose up    # same, in a container
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full development workflow, project layout and how to land a change.

## License

MIT (c) [Nekko Labs](https://nekkolabs.com). Contributions welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

The MIT license covers the code, not our names and marks. Nekko Agent, Nekko Labs, the cat logo, the app icon and Nekko the mascot are trademarks of Nekko Labs: you may use them to write about Nekko Agent (logos in the [brand and press kit](https://nekkoagent.com/docs/brand)), and a fork you share needs its own name and icon. See [TRADEMARKS.md](TRADEMARKS.md).
