---
title: "Website comparison pages (Ollama, LM Studio)"
area: brand
---

# Website comparison pages (Ollama, LM Studio)

Two docs pages at nekkoagent.com/docs/nekko-agent-vs-ollama and
nekkoagent.com/docs/nekko-agent-vs-lm-studio, targeting searches such as
"ollama alternative", "lm studio alternative" and "ollama vs lm studio".

## Acceptance criteria

- Each page has a one-paragraph intro for each tool (who it is for, what it does).
- A comparison table covers: local model server, agent/tools, desktop GUI, MCP, cloud
  models, phone remote, platforms, license, price and engine.
- Benchmark numbers are quoted exactly from `docs/benchmarks.md` with their conditions,
  linked back to `/docs/benchmarks`.
- Each page has a "where Nekko Agent is not ahead" section (plain decode, MLX plain decode
  on Apple Silicon, first turn of a fresh long context for Ollama, speculative decoding
  overhead).
- Each page has a "when to choose X instead" section that is honest and fair.
- Each page mentions that Nekko Agent can connect to Ollama and LM Studio, with a link to
  `/docs/local-models`.
- Competitor facts come from their official sites as of December 2026; facts that could
  not be verified are omitted or flagged for Philip.
- Tone is plain and factual; no superlatives without a measured number.

## Status

`[draft; pending Philip's review of competitor claims and sources before publish]`

Pages added to `docs/hub/nav.json` under a new "Compare" section. Sources:
- Ollama: https://ollama.com and https://github.com/ollama/ollama
- LM Studio: https://lmstudio.ai and https://lmstudio.ai/docs
