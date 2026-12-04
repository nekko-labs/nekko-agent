---
title: "Website comparison pages (Ollama, LM Studio)"
area: brand
---

# Website comparison pages (Ollama, LM Studio)

Two docs pages at nekkoagent.com/docs/nekko-agent-vs-ollama and
nekkoagent.com/docs/nekko-agent-vs-lm-studio, targeting searches such as
"ollama alternative", "lm studio alternative" and "ollama vs lm studio".

## Acceptance criteria

- Lead with a distinct reader decision: adding an agent to Ollama, or choosing a project workflow alongside LM Studio. Show what the reader can do and when to keep the other tool.
- Link to the existing-server setup and describe concrete differences rather than scoring feature checklists.
- Use workload-specific results from `docs/benchmarks.md`, with conditions and a relevant limitation or competitor win. Distinguish model serving from agent quality.
- Name and link Nekko Bench on each page. Give the workload, endpoints, run settings and reporting step needed to repeat the Mac edit.
- Competitor facts come from their official sites as of December 2026; facts that could
  not be verified are omitted or flagged for Philip.
- Tone is plain and factual; no superlatives without a measured number.

## Status

`[draft; pending Philip's review of competitor claims and sources before publish]`

Pages added to `docs/hub/nav.json` under a new "Compare" section. Sources:
- Ollama: https://ollama.com and https://github.com/ollama/ollama
- LM Studio: https://lmstudio.ai and https://lmstudio.ai/docs
