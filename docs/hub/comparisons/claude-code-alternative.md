# An open-source Claude Code alternative for local models

Nekko Agent is an open-source coding client that can work with a model running on your computer. If you want to keep the Claude Code interface, compare connecting it to Ollama instead. Neither setup runs Anthropic's Claude model offline.

## Switch or stay

<dl class="compare-choices">
<div><dt>Claude Code with hosted Claude</dt><dd>Keep the Claude Code interface and Anthropic's models. Set up provider access and expect model requests to need a network.</dd></div>
<div><dt>Claude Code with Ollama</dt><dd>Keep the client, install Ollama and download a compatible local model. Check the client and tool settings separately before taking the workflow offline.</dd></div>
<div><dt>Nekko Agent with its local engine</dt><dd>Switch clients. After downloading a compatible model and engine, select the local model without signing in to a hosted model provider. Review command approvals before allowing an edit or test.</dd></div>
</dl>

## Try an offline coding task

1. Make a disposable folder with a small function, such as a formatter, and one test using a runner already installed. Open only that folder and load a local model while you still have a connection.
2. Go offline. Ask the agent to explain the function before it edits anything. Ask it to handle one new input, such as blank text, and review the diff before accepting it.
3. Inspect the test command before approving it. Run it without installing dependencies and check the actual result. A passing test is useful for this fixture, not proof that the model can handle your whole repo.

[Set up your first local model](/docs/local-models#your-first-local-model)

## Sources

- [Nekko Agent source and license](https://github.com/nekko-labs/nekko-agent)
- [Running models locally](/docs/local-models)
- [Context, approvals and sandboxing](/docs/context-memory-safety)
- [Claude Code documentation](https://code.claude.com/docs/en/overview)
- [Ollama's Claude Code integration](https://docs.ollama.com/integrations/claude-code)
