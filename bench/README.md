# The Nekko benchmark

How fast local engines run the same model on the same machine, and what it costs in
time and energy. This is the official set of Nekko benchmark prompts and
approaches. It is a separate piece on purpose: anyone can read it, rerun it, and
add their own prompts or a whole way of measuring by pull request or by URL.

It measures speed and GPU energy. It does not measure answer quality, except that
a reply must be complete (a website must end in `</html>`, a code edit must be
the right file).

## What it measures, and why

Each request is streamed and timed by the client the same way for every engine:

- **tok/s**: completion tokens over first-to-last token (decode speed).
- **wall clock**: the whole request, first byte to last. The number a person waits.
- **GPU energy**: joules from the board power `nvidia-smi` reports every 100 ms
  (CPU and the rest of the system are not measured), the average watts, and
  joules above the idle baseline taken before the engine loads.
- **tokens per joule**, and **seconds and kilojoules per 10,000 tokens**, so a
  short and a long reply compare.

Why a website: a full landing page is 12,000 to 17,000 tokens, long enough for
speculative decoding, power and heat to show up, and a task people recognise.

## Run it

Standard-library Python 3 and an NVIDIA GPU with `nvidia-smi`. The engines have to be
installed (see `scripts/runtimes.py` for what each loader expects).

```
python bench/scripts/bench.py --list
python bench/scripts/bench.py --approach website --prompts website-landing \
    --engines nekko,nekko-dflash2,llama-server,basalt --model qwen3.8-27b
python bench/scripts/bench.py ... --dry-run     # print the plan, load nothing, use no GPU
```

**flyx** ([enwove/flyx](https://github.com/enwove/flyx), Apache-2.0) is a what-if engine like
Basalt: the one engine that runs Tencent's **DSpine** block drafter on Windows (llama.cpp has it
only as an open PR, ggml-org/llama.cpp#31941). It serves the same GGUF as the llama.cpp runtimes.
`flyx` is its own default (the GGUF's MTP layer plus prompt lookup), `flyx-dflash2` uses the same
z-lab DFlash 2 file as `nekko-dflash2`, and `flyx-dspine` uses `tencent/Qwen3.8-27B-DSpine-b16`
(Apache-2.0). Put the release exe in `FLYX_DIR/app` and the drafter folder in `FLYX_DIR/drafters`
(`hf download tencent/Qwen3.8-27B-DSpine-b16 --local-dir ...`); nothing of it ships in Nekko.

It prints a table per workload and writes `bench/runs/<timestamp>-<approach>-<model>/`:
`manifest.json` (the machine, each engine's load state, the approach and prompt sets
with their source and sha256, every prompt, the summary), `raw.jsonl` (every
request), `results.md` and `replies-<engine>.json` (the replies).

Agents can use the [`nekko-bench` skill](../.agents/skills/nekko-bench/SKILL.md),
which asks for the choices, checks the GPU, runs it and shows the table.

## Rules that cost time

The runner enforces the first two and sets the third and fourth itself.

- **Never send the same prompt twice in a measured run.** llama.cpp's `ngram-mod`
  remembers earlier replies across requests (Qwen chat went from 104 to 301 tok/s
  on repeats). Prompts must be distinct; reload the model between agent repetitions.
- **Check the GPU is idle first.** The runner waits for low memory use and under 10%
  load for 30 s before each engine. Do not run beside another job.
- **Thinking off, fixed sampling.** Qwen-style switches go in `chat_template_kwargs`;
  Ollama and LM Studio ignore those and take `reasoning_effort: "none"`, which the
  runner adds for them.
- **Cap a website at 20,000 tokens.** A full site is 12,000 to 17,000; 8,192 cut every one short.
- `nekko-agent local load` ignores the saved preset; load through the daemon API
  `engine:load` (the `nekko*` loaders do).
- One engine loaded at a time, everything else unloaded.

## Prompt sets and approaches

Plain JSON. Add one by PR (a file in `bench/prompts/` or `bench/approaches/`), or
keep it anywhere and pass a path or an https URL (a raw GitHub file in your fork, a
gist): `--approach <name|path|URL>`, `--prompts <name|path|URL>`. Files are
validated first; a URL file is data only (it cannot read local files), https only,
1 MB at most. The manifest records the source and sha256 of each file.

Shipped:

| Prompt set | Groups | Notes |
| --- | --- | --- |
| `website-landing` | `website` (3) | Nekko's own prompts: a landing page for a coffee roaster, a habit app, a coding bootcamp. Not Alex Ziskind's: his exact website prompt is not public. |
| `chat-throughput` | `chat` (3) | The first is Alex Ziskind's llama-throughput-lab prompt; the other two are Nekko's, same shape. |
| `code-edit-rust` | `code-edit` (3) | Rename a function in a 12.5 KB Rust file, return the whole file. |

| Approach | Sends | Cap | Check |
| --- | --- | --- | --- |
| `website` | `website` then `chat` | 20,000 / 128 | `html-complete` |
| `chat` | `chat` at temperature 0.2 | 128 | none |
| `code-edit` | `code-edit` | 8,192 | `rename` |

`--prompts` replaces the groups the given sets define; the approach's own sets fill in the rest.

### Prompt set schema (`nekko-bench/prompts/1`)

Comments below are explanation; real JSON has none.

```json
{
  "schema": "nekko-bench/prompts/1",
  "name": "my-set",
  "author": "you",
  "description": "what it is, and credit for anything not yours",
  "groups": {
    "website": {
      "kind": "text",
      "template": "Build a site for {value}.",
      "values": ["a bakery", "a gym"]
    },
    "code-edit": {
      "kind": "rename",
      "template": "Rename `{from}` to `{to}`:\n\n{source}",
      "items": [{"source": "fn a() {}", "from": "a", "to": "b"}]
    }
  }
}
```

- `name`: lowercase letters, digits, dots, hyphens.
- A `text` group has `prompts` (a list), or a `template` with `{value}` and `values`.
- A `rename` group's template has `{from}`, `{to}` and `{source}`; an item gives `source`
  inline, or `file` (a file in `bench/scripts/sweep`, only in shipped or local sets).
- 1 to 50 prompts per group, every prompt different.

### Approach schema (`nekko-bench/approach/1`)

```json
{
  "schema": "nekko-bench/approach/1",
  "name": "my-approach",
  "author": "you",
  "description": "...",
  "prompt_sets": ["website-landing", "chat-throughput"],
  "sampling": {"temperature": 0, "seed": 1, "thinking": false},
  "warmup": "Say hi.",
  "steps": [
    {"workload": "website", "group": "website", "max_tokens": 20000, "check": "html-complete"},
    {"workload": "chat", "group": "chat", "max_tokens": 128, "temperature": 0}
  ],
  "headline": "website",
  "rules": {"distinct_prompts": true, "gpu_idle": true}
}
```

- `prompt_sets`: names, paths or URLs. `warmup` is sent first, is not measured, and must differ from every prompt.
- `check` is `none`, `html-complete` (starts with a code fence, contains `</html>`) or
  `rename` (the reply is the input file with the rename applied). A step may set its own `temperature`.
- `headline`: the workload the report leads with.

Tests, with no GPU: `python -m unittest discover -s bench/scripts -p "test_promptsets.py"`.

## Reference result

RTX 5090, Windows, 2026-12-03, Qwen3.8-27B (Q4_K_M GGUF; Basalt serves its own NVFP4 pack),
the `website` approach, three landing pages, every site finished with `</html>`. Nekko is
nekkod from `main` at 34b0cd2 on its pinned llama.cpp b12722 (Nekko optimized runs the b12658
build its flags were swept on). Run folder:
[runs/20261202T162203Z-website-dspine-qwen3.8-27b](runs/20261202T162203Z-website-dspine-qwen3.8-27b).
tok/s and watts are medians per site; time and energy are sums over the three.

| Engine | tok/s | 3 sites | GPU energy | s / 10k tok | kJ / 10k tok | avg W |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| llama.cpp plain | 73 | 573 s | 285 kJ | 137 | 68.3 | 497 |
| Nekko default | 182 | 219 s | 93 kJ | 55 | 23.4 | 425 |
| Nekko + DFlash2 | 251 | 148 s | 60 kJ | 40 | 16.2 | 409 |
| Nekko optimized (DFlash2 + ngram, n12) | 245 | 170 s | 69 kJ | 41 | 16.8 | 408 |
| Basalt (NVFP4 pack) | 353 | 130 s | 67 kJ | 29 | 14.9 | 519 |
| flyx (its MTP default) | 319 | 132 s | 66 kJ | 31 | 15.7 | 500 |
| flyx + DFlash2 | 308 | 136 s | 76 kJ | 32 | 18.1 | 556 |
| flyx + DSpine | 397 | 105 s | 57 kJ | 25 | 13.6 | 545 |

DSpine is the fastest and the most frugal engine here on long code generation: 29% more tok/s
than DFlash 2 on the same engine and the same GGUF (397 against 308), and 58% more than Nekko
with DFlash 2. On the three 128-token chats in the same run it is the slowest of the flyx
drafters (124 tok/s against 182 for flyx's default), so it is a drafter for long, structured
replies. The engines measured on 2026-12-02 ([runs/20261202T070247Z-website-qwen3.8-27b](runs/20261202T070247Z-website-qwen3.8-27b))
moved by 3% or less in tok/s, so the machine held still between the nights (wall time and
energy also follow reply length, which differs between engine builds).

One machine, one run: not a promise about yours. Run it and compare.

## Other runners in this folder

`scripts/engine_sweep.py` and `pick_opt.py` sweep llama-server flags and pick the best
(`runs/opt.json`), `runtime_bench.py` measures the way Alex Ziskind does (llama-benchy,
pinned), `agent_bench.py` runs agent tasks, and `website_bench.py` is the website workload
that `bench.py` generalises. The chat and code-edit prompts they send now come from `prompts/`.

---

# Apple Silicon runs: `stream_bench.py`

How fast local runtimes run the same model on the same Mac: Nekko Agent, plain
llama.cpp (`llama-bench`, `llama-server`), Ollama, LM Studio (GGUF and MLX) and
mlx-lm. It measures speed, not model quality. Results: [REPORT.md](REPORT.md)
(M5 Max, Qwen3-8B), summarised on [the docs page](../docs/benchmarks.md), and
[REPORT-m1-max-qwen38-inkling2.md](REPORT-m1-max-qwen38-inkling2.md) (M1 Max,
Qwen3.8-27B and Inkling 2 Mini, DFlash2 against classic). One report per machine.

[agents/README.md](agents/README.md) describes a wider head-to-head:

- **Runtimes:** the Nekko engine against Ollama, LM Studio and plain
  llama-server on the same GGUF, measured with Alex Ziskind's llama-benchy.
- **Agents:** Nekko Agent against OpenClaw on verified coding tasks.

Everything here is meant to be rerun, checked and improved: every number in the
report comes from a run folder below, and every run folder records how it was
measured.

## Layout

- `scripts/`: the runner. Standard-library Python 3, nothing to install.
  - `stream_bench.py`: time to first token, decode and prefill through each
    server's OpenAI-compatible streaming API, measured by the client the same
    way for every server. Several servers alternate request by request.
  - `llama_bench.py`: llama.cpp's own `llama-bench`, the engine with nothing in
    front, as a ceiling.
  - `conditions.py`: records the machine's state and decides whether a run can
    count.
  - `report.py`: rewrites a report's results section from the run folders,
    re-checking every run against the current rules. `--report` picks the file
    and `--only` the runs (`--only qwen3-8b calibrate` for `REPORT.md`).
  - `code_edit_source.py`: the file the code-edit workload asks the model to edit.
- `runs/`: valid runs, one folder each: `raw.jsonl` (every request, with every
  token's arrival time and the reply's text) and `manifest.json` (server command
  lines and versions, the weights' sha256, the machine, power and process state
  before, during and after, the settings, the checks and the summary). Two runs
  also hold a `powermetrics.txt` record and a `NOTES.md` about it.
- `exploratory/`: runs that fail a check land here, with the reasons. Ignored
  by git.
- `exploratory-kept/`: exploratory runs a report quotes, committed so the
  numbers can be checked; the report says why each one is not valid.

## Running it

Start the servers you want to compare, each with the same weights, then:

```
python3 bench/scripts/stream_bench.py --name burst-chat-a-vs-b \
  --scenario burst --pause 20 \
  --target a=http://127.0.0.1:8080/v1 --target b=http://127.0.0.1:8090/v1 \
  --model <model name> --model-file <the .gguf, or an MLX model folder> --runs 8
python3 bench/scripts/report.py
```

- `--workload`: `chat` (a ~455-token prompt, 512 tokens generated), `chat-short`
  (a one-sentence question) or `code-edit` (rename a function in a 156-line file
  and return the whole file).
- `--scenario burst --pause 20` measures a cool chip; `--scenario sustained
  --preheat 420` measures after seven minutes of nonstop work.
- `--no-think` turns the model's thinking off through the chat template, the
  same request body for every server (`chat_template_kwargs` for llama-server,
  `reasoning_effort` for LM Studio). Use it for code edits on models that ignore
  `/no_think` (Qwen3.8), or reply lengths vary from request to request.
- `--speculative` allows speculative decoding drafts; without it, a server that
  drafts fails the run.
- `--target-model` and `--target-model-file` give one server a different model
  name or weights (Ollama, LM Studio and mlx-lm name models differently).
- Keep plain `llama-server` in every comparison: it is the shared reference and
  shows whether the machine held still.

The exact command line of every server measured is in its run's
`manifest.json`.

## When a run is valid

The scripts check these and refuse to start, or file the run as exploratory:

- on AC power and not charging, Low Power Mode off, no thermal warning;
- no model process running except the servers measured (llama-server, Ollama's
  runner, mlx-lm, and LM Studio's workers, which hold models inside LM Studio);
- no other process above 50% CPU before or during the run;
- the scripts committed to git, so the code that ran is known;
- the weights named and hashed;
- a warmup request and at least 5 measured ones per server; at least 16 for a
  speculative decoding server on chat;
- every chat reply uses the full token budget; every code edit finishes on its
  own, and servers on the same edit generate the same length within 2%;
- decode moves less than 3% from the first requests to the last. A speculative
  decoding server on chat is exempt, since its speed follows each reply, and
  the servers without drafts must hold still instead;
- no speculative decoding drafts unless the run is about them.

## About the recorded data

- Before these files were added here, `~` replaced the home directory in every
  path, and processes that were not part of a measurement keep only their
  executable's name and CPU figure: their arguments could hold anything. The
  measured servers' command lines are complete.
- The runs were measured from 2026-10-27 to 2026-10-30, while the runner was
  developed in a separate repository; the `scripts.commit` in their manifests
  names commits there. The checks those runs passed are the ones `report.py`
  applies today, and it lists apart any run that fails the current rules.
