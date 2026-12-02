---
name: nekko-bench
description: Run the official Nekko benchmark on this machine. Choose an approach (website, chat, code-edit, or one loaded from a file or https URL), a prompt set, the engines to compare and a model, check the GPU is idle, run bench/scripts/bench.py, show the results table and the run folder. Also adds new prompt sets and approaches. Use when asked to benchmark engines, compare tok/s or GPU energy, or add benchmark prompts.
---

# Run the Nekko benchmark

The benchmark is the `bench/` folder; [bench/README.md](../../../bench/README.md) is the official page (what is measured, the rules, the reference table). This skill drives `bench/scripts/bench.py`.

## Run it

1. Look at the options: `python bench/scripts/bench.py --list` shows approaches, prompt sets, engines and models.
2. Choose, asking the user for anything they did not say:
   - approach: `website` (default; three full landing pages plus three chats), `chat`, `code-edit`, or a path or https URL of an approach file;
   - prompt set: the approach's own unless the user names one (shipped name, path or https URL; it replaces the groups it defines);
   - engines: comma separated from the list (for example `nekko,nekko-dflash2,llama-server,basalt`); keep plain `llama-server` in every comparison as the reference;
   - model: a key from the list (for example `qwen3.8-27b`).
3. Print the plan first and read it back to the user: add `--dry-run`. It loads nothing and uses no GPU.
4. Check the GPU is idle: `nvidia-smi --query-gpu=memory.used,utilization.gpu --format=csv`. If another job is measuring or generating, stop and ask; do not start (the runner also waits for 30 s of quiet, but a shared card still spoils the other job's numbers).
5. Run it, long: a website run is several minutes per engine. Run it in the background and wait:
   `python bench/scripts/bench.py --approach website --prompts website-landing --engines nekko,nekko-dflash2,llama-server,basalt --model qwen3.8-27b`
6. Show the results table it prints (tok/s, wall clock, GPU energy, tokens per joule, s and kJ per 10k tokens, replies that passed the check) and say where the run folder is: `bench/runs/<timestamp>-<approach>-<model>/` (`manifest.json`, `raw.jsonl`, `results.md`, `replies-<engine>.json`). Mention any engine that failed (its `error` is in the manifest).

Never send the same prompt twice in a run, never run on a busy GPU, and do not paste numbers into docs that are not in a run folder.

## Add a prompt set or an approach

- Prompt set: copy a file in `bench/prompts/`, change `name`, `author`, `description` and the prompts. A group is `{"kind": "text", "prompts": [...]}`, or a `template` with `{value}` and `values`, or `kind: "rename"` for code edits. Every prompt must be different.
- Approach: copy a file in `bench/approaches/`: which prompt groups to send, the token cap, sampling, and the check (`none`, `html-complete`, `rename`).
- Check it without the GPU: `python bench/scripts/bench.py --approach <file> --prompts <file> --engines nekko --model qwen3.8-27b --dry-run`, and `python -m unittest discover -s bench/scripts -p "test_promptsets.py"`.
- To share it: open a PR adding the file (schema in the README), or publish it at an https URL (a raw GitHub file in a fork, a gist) and pass the URL to `--approach` or `--prompts`; the run manifest records the URL and the file's sha256.
