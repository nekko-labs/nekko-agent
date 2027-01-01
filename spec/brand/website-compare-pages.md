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

Approved for publication.

Pages added to `docs/hub/nav.json` under a new "Compare" section. Sources:
- Ollama: https://ollama.com and https://github.com/ollama/ollama
- LM Studio: https://lmstudio.ai and https://lmstudio.ai/docs

## Assistant discovery pages

Readers comparing assistants should be able to decide whether to switch their
client, change where a model runs, or keep the workflow they already use. The
website adds eight distinct docs routes under **Compare**:

- `claude-code-alternative`: local open-source coding client vs keeping Claude Code.
- `claude-alternative`: move selected Claude history without confusing import with inference.
- `private-chatgpt-alternative`: try local text chat offline after setup.
- `private-ai-for-business`: check a synthetic memo and review the separate data paths.
- `grok-alternative`: use local documents or keep Grok for current information.
- `grok-imagine-alternative`: test local still images without promising video parity.
- `cursor-alternative`: review an agent edit or keep an editor-first workflow.
- `github-copilot-alternative`: explain a test locally or keep editor suggestions.

Each route opens with a direct answer, presents switch-or-stay options that
stack on small screens, and links a concrete trial and public sources. Each
gets one canonical URL, a readable Markdown copy and entries in docs search,
the sitemap and `llms.txt`.

The pages do not collect trial input or contain a live demo. Use synthetic or
public fixtures only. Publish observed results with their setup and limits;
never imply a hosted model runs offline or that local inference covers sync,
backups, online providers or tool permissions. Comparisons do not certify
compliance or claim feature parity.

Status: implemented in source; production deployment and indexing are not verified.
