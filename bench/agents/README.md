# Head-to-head: Nekko Agent, OpenClaw, Ollama, LM Studio

Two tiers, one GGUF file per model, served by one runtime at a time.

**Tier 1, runtimes** (`scripts/runtime_bench.py`). Raw inference speed of the
Nekko engine, Ollama, LM Studio and plain `llama-server` (the llama.cpp build
the Nekko engine ships, as a reference), measured the way Alex Ziskind
([alexziskind1](https://github.com/alexziskind1)) measures:

- [llama-benchy](https://github.com/alexziskind1/llama-benchy) at commit
  `ba30cee`, run unchanged through `uvx`: Sherlock Holmes passages through
  `/v1/chat/completions`, a 2048-token prompt, generating 32 and 128 tokens,
  5 runs, `--latency-mode generation`. It reports prompt processing (pp t/s),
  generation (tg t/s) and time to first token.
- His fixed prompt from
  [llama-throughput-lab](https://github.com/alexziskind1/llama-throughput-lab)
  (`tests/test_llama_server_single.py`): "Write a short paragraph about why
  concurrency helps throughput.", 128 tokens, temperature 0.2. His harness
  sends it to llama.cpp's native `/completion`, which only llama.cpp has, so
  here it goes through `/v1/chat/completions` for every runtime, 1 warmup and 5
  runs, streamed and timed by the client.

OpenClaw has no inference engine of its own, so it is not in tier 1.

**Tier 2, agents** (`scripts/agent_bench.py`). The same five coding tasks, run
end to end by each agent harness on each runtime. Each run starts from a fresh
copy of a fixture in `tasks/`. A verifier in `agent_bench.py` judges it, never
the agent's own claim, and some verifiers include hidden cases the agent cannot
see:

| Task | What the agent must do | Verifier |
|---|---|---|
| `fix-bug` | Fix `median()` (unsorted input, off-by-one on even lengths) | `node test.js` passes, `test.js` unchanged, hidden cases |
| `rename` | Rename a function across three files | No old name left, same output, new export works |
| `csv-report` | Sum paid orders from a CSV, name the top customer | Exact total; the top two customers are 1.5% apart |
| `implement` | Write `slugify()` from a seven-rule spec | Visible tests and six hidden ones |
| `find-answer` | Find which function throws "quota exceeded" | `ANSWER.txt` says `assertWithinPlan` (decoys: same words elsewhere) |

The cells are `harness@runtime`:

- `nekko@nekko`: Nekko Agent on its own engine, as a user runs it.
- `openclaw@nekko`: OpenClaw on the same engine and server. Against the row
  above, only the harness differs.
- `openclaw@ollama` and `openclaw@lmstudio`: OpenClaw on the other runtimes.
  Against `openclaw@nekko`, only the runtime differs.

Nekko Agent on Ollama or LM Studio is possible (it has providers for both) but
both providers are disabled on the benchmark machine, so those cells are not run.

## Setup that matters

- **Same weights everywhere.** LM Studio and the Nekko engine read the same
  file. Ollama gets it through `ollama create` with `FROM <the .gguf>`. Ollama
  stores the GGUF as a blob named by its sha256, so the import makes no
  difference to the weights.
- **One runtime at a time.** `runtimes.exclusive()` unloads every model from
  every runtime, then loads one and records GPU memory before and after.
- **Same context everywhere:** 65,536 tokens. Every other setting is each
  runtime's default, recorded in the run's `manifest.json`. The Nekko engine
  ships a q8_0 KV cache, prompt-cache reuse and `--spec-default`. Ollama and LM
  Studio choose their own defaults.
- **Thinking is each agent's default.** Neither run turns thinking off.
- **OpenClaw runs as another Windows user.** On the benchmark machine OpenClaw
  runs as a sandbox user (`N3-T5`) that cannot read `C:\Users\phili`. So every
  workspace for both agents, plus OpenClaw's pinned config (`--config`, which
  never touches the user's own OpenClaw config), lives under
  `C:\Users\N3-T5\Shared\agent-bench`.
- **Approvals.** Nekko Agent runs with `--approve yolo`. OpenClaw `agent exec` is
  headless and runs its tools without prompting.

## Running it

```
python bench/scripts/runtime_bench.py --model qwen3.8-27b
python bench/scripts/runtime_bench.py --model gemma-4-e4b
python bench/scripts/agent_bench.py --model qwen3.8-27b --reps 3 \n    --cells nekko@nekko openclaw@nekko dsh@nekko openclaw@ollama dsh@ollama openclaw@lmstudio dsh@lmstudio openclaw@vllm dsh@vllm
python bench/scripts/agent_bench.py --model gemma-4-e4b --reps 3

# what-if: the engine's llama-server with the model's MTP draft head (Qwen3.8 only)
python bench/scripts/runtime_bench.py --model qwen3.8-27b --runtimes llama-server-mtp --skip-hash

# the report tables, from any run folders
python bench/scripts/head_to_head_report.py bench/runs/<run> [bench/runs/<run> ...]
```

`agent_bench.py` pins every `nekko-agent` call to the running app through
`NEKKO_URL`/`NEKKO_TOKEN`, read from `cli-link.json` and checked once at start.
If the app has not published a working link, it stops and says so.

Prerequisites:

- `ollama serve` is running.
- The two Ollama models were created from the Modelfiles described in
  `runtimes.py` (`FROM <gguf>`, `PARAMETER num_ctx 65536`).
- `lms` is on PATH. The script starts LM Studio's server on port 1338.
- **vLLM** (`--runtimes ... vllm`, cells `...@vllm`): Docker Desktop with the
  NVIDIA runtime, the `vllm/vllm-openai:v0.34.0` image (`VLLM_IMAGE` to change
  it), and the weights already downloaded under `~/.cache/vllm-bench/hf`
  (`VLLM_HF_HOME`), for example
  `HF_HOME=~/.cache/vllm-bench/hf uvx --from huggingface_hub hf download <repo>`.
  vLLM cannot serve these GGUFs, so it runs the closest 4-bit safetensors build
  named in `runtimes.py` (`vllm`): not the same bytes as the other runtimes.
  Everything else is vLLM's default except the context, its tool-call and
  reasoning parsers, and `--max-num-seqs 16` for Qwen3.8. Stopping it also drops
  Docker's WSL page cache, which otherwise holds about 10 GB of RAM.
- **DeepSeek Harness** (cells `dsh@...`): the desktop app installed (its `dsh`
  CLI, `DSH_EXE` to point elsewhere). Runs `dsh headless` from its own home
  (`DSH_BENCH_HOME`, a temp folder by default, never the user's), with its
  session telemetry off (`DSH_TELEMETRY_MODE=DISABLED`), through the overlay
  `bench/agents/dsh-bench-patch.yml`, which adds one OpenAI-compatible provider
  pointed at the runtime under test. Token totals come from its session
  projection, since its events carry none.
- **Measuring a build other than the running app:** set `NEKKO_BENCH_ENDPOINT`
  (a JSON file with that daemon's `url` and `token`), `NEKKO_BENCH_DATA_DIR`
  (its data directory) and `NEKKO_ENGINE_PORT` (its engine port).

Article charts (inline SVG for MDX, built from run folders):
`python bench/scripts/article_charts.py tier1 <run> tg128|pp2048 "<caption>"` and
`python bench/scripts/article_charts.py tier2 <run> [<run> ...] median|pass "<caption>"`.

Results go to `bench/runs/<stamp>-alex-runtimes-<model>/` and
`bench/runs/<stamp>-agents-<model>/`:

- `manifest.json` and `raw.jsonl`, which hold every run's verdict, final reply,
  tools and tokens.
- `logs/` and llama-benchy's console logs: each agent run's full transcript.
  These stay on the machine that ran them, because the repo ignores `*.log`.

## Results, 2026-12-03

RTX 5090, Windows. Nekko Agent is nekkod from `main` at 34b0cd2 on an isolated bench daemon,
its engine on llama.cpp b12722 (the optimized flags on b12658, the build they were swept on).
Five tasks, three reps each, a fresh workspace per run. Each cell is passes, then the median
wall time per task. Full tables: `python bench/scripts/head_to_head_report.py <run>`.

**Qwen3.8-27B** ([runs/20261202T171018Z-agents-harnesses-qwen3.8-27b](../runs/20261202T171018Z-agents-harnesses-qwen3.8-27b)):

| Runtime | Nekko Agent | DeepSeek Harness | OpenClaw |
| --- | ---: | ---: | ---: |
| Nekko engine | 15/15, 13.6 s | 15/15, 17.9 s | 15/15, 40.9 s |
| Nekko engine, optimized flags | 15/15, 10.6 s | 15/15, 13.7 s | 15/15, 42.0 s |
| Ollama | 15/15, 25.0 s | 15/15, 24.0 s | 15/15, 42.5 s (native API) |
| LM Studio | 15/15, 14.8 s | 15/15, 19.3 s | 15/15, 44.3 s |
| vLLM (4-bit safetensors) | 15/15, 20.4 s | 15/15, 18.6 s | 15/15, 54.8 s |
| flyx + DSpine (what-if) | 15/15, 9.0 s | 15/15, 11.7 s | 15/15, 41.3 s |

Nekko Agent also ran on the Nekko engine with the others' settings (15/15, 26.0 s) and on plain
llama-server (14/15, 28.9 s). Every harness passes everything on this model. Nekko Agent is the
quickest on its own engine, LM Studio and flyx; DeepSeek Harness is a little quicker on Ollama
and vLLM; OpenClaw takes about 40 s whatever runs under it. The quickest cell is Nekko Agent on
flyx + DSpine.

**Gemma 4 E4B QAT** ([runs/20261202T194839Z-agents-harnesses-gemma-4-e4b-qat](../runs/20261202T194839Z-agents-harnesses-gemma-4-e4b-qat)):

| Runtime | Nekko Agent | DeepSeek Harness | OpenClaw |
| --- | ---: | ---: | ---: |
| Nekko engine | 9/15, 11.1 s | 14/15, 16.4 s | 14/15, 35.9 s |
| Nekko engine, optimized flags | 7/15, 7.4 s | 13/15, 9.2 s | 12/15, 28.1 s |
| Ollama | 9/15, 9.9 s | 14/15, 17.4 s | 6/15, 26.4 s (native API) |
| LM Studio | 6/15, 28.3 s | 8/15, 50.7 s | 10/15, 41.0 s |
| vLLM (4-bit safetensors) | 10/15, 22.9 s | 9/15, 33.1 s | 12/15, 38.0 s |

On the small model Nekko Agent is still the quickest but finishes the fewest tasks: it often
stops early (a rename left in some files, no `report.json`). Tracked in #3981.

**Runtimes, 2026-12-03** (llama-benchy tg128, and the fixed prompt's decode, tok/s):

| Runtime | Qwen3.8-27B tg128 | Qwen fixed prompt | Gemma 4 E4B QAT tg128 | Gemma fixed prompt |
| --- | ---: | ---: | ---: | ---: |
| Nekko engine | 118.7 | 149.0 | 230.2 | 327.6 |
| Nekko engine + DFlash 2 | 123.6 | 271.2 | | |
| Nekko engine, optimized flags | 131.6 | 188.7 | 319.1 | 508.4 |
| Ollama | 74.1 | 75.2 | 239.6 | 257.2 |
| LM Studio | 110.3 | 129.0 | 208.1 | 216.4 |
| llama-server (ref) | 73.9 | 74.7 | 240.2 | 258.9 |
| vLLM (4-bit safetensors) | 71.7 | 72.6 | 186.5 | 193.6 |
| Basalt (what-if) | 180.0 | 212.3 | | |
| flyx (what-if) | 155.6 | 189.7 | | |
| flyx + DFlash 2 (what-if) | 168.9 | 182.4 | | |
| flyx + DSpine (what-if) | 129.4 | 187.7 | | |

Runs: [Qwen](../runs/20261202T220346Z-alex-runtimes-dspine-qwen3.8-27b) (stopped after vLLM, see below),
[Qwen, the rest](../runs/20261202T224257Z-alex-runtimes-dspine-rest-qwen3.8-27b) (llama-server again as
the reference: 74.5 against 73.9) and [Gemma](../runs/20261202T222938Z-alex-runtimes-harnesses-gemma-4-e4b-qat).
llama-benchy's prompt-processing figures for Basalt and flyx are not comparable (hundreds of
thousands to millions of tok/s): both reuse the repeated prompt from their cache. The first Qwen
run stopped at Basalt, which left a llama-benchy figure empty; `runtime_bench.py` now records that
as missing instead of crashing.
