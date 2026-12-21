# Nekko Agent Local Web UI

**Run a private AI workspace in your browser.** Start Nekko Agent on your computer, choose a model and chat about your project. Use the same engine from a terminal or an MCP client when you want to automate a task.

![Nekko Agent](https://raw.githubusercontent.com/nekko-labs/nekko-agent/main/docs/brand/nekko-banner-1280x640.png)

[Website](https://nekkoagent.com) · [Documentation](https://nekkoagent.com/docs) · [Desktop app](https://github.com/nekko-labs/nekko-agent/releases/latest) · [Source](https://github.com/nekko-labs/nekko-agent)

Free and open source (MIT). Local models can work offline after setup, without an account. If you choose an online provider, it receives the context you send.

## Open your workspace

Use Node.js 22.12 or newer on Windows x64, Apple silicon or Linux x64 or arm64. Leave optional dependencies enabled so npm installs the engine for your machine.

```bash
npx nekko-agent-local-web-ui
```

Keep the terminal open and visit [localhost:1440](http://localhost:1440). Configure a local model or online provider, then select a project folder. Try asking: **Which files should I read first to understand this project?**

## Connect another tool

From a second terminal, check the running server or expose it over MCP (stdio):

```bash
npx nekko-agent-local-web-ui --url http://127.0.0.1:1440 status --json
npx nekko-agent-local-web-ui --url http://127.0.0.1:1440 mcp
```

If authentication is enabled, set `NEKKO_TOKEN` in your environment. Keep the server on loopback unless you have secured access. Agents can edit files and run commands.

Only need the terminal or MCP? Install [nekko-agent](https://www.npmjs.com/package/nekko-agent) for the CLI and client configuration examples.
