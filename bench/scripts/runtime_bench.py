"""Tier 1 of the head-to-head: raw inference speed of the same GGUF on each
local runtime (Nekko engine, Ollama, LM Studio, plain llama-server), measured
the way Alex Ziskind (github.com/alexziskind1) measures:

1. llama-benchy (his fork, pinned commit) through /v1/chat/completions:
   Sherlock Holmes passages, prompt 2048 tokens, generating 32 and 128, 5 runs,
   latency mode `generation`. Reports pp t/s, tg t/s, TTFT.
2. His fixed llama-throughput-lab prompt, "Write a short paragraph about why
   concurrency helps throughput." (n_predict 128, temperature 0.2), sent through
   /v1/chat/completions so every runtime gets the same request, 1 warmup + 5
   runs, streamed and timed by this client.

Usage:
  python bench/scripts/runtime_bench.py --model qwen3.8-27b \
      --runtimes nekko ollama lmstudio llama-server
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import statistics
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import runtimes as rt  # noqa: E402

BENCHY = "git+https://github.com/alexziskind1/llama-benchy@ba30ceebde4a51be48020f6aaa28f245c558376a"
# gutenberg.org answered 503 on 2026-12-01; this mirror serves the same file (1661-0.txt).
BOOK_URL = "https://gutenberg.pglaf.org/1/6/6/1661/1661-0.txt"
FIXED_PROMPT = "Write a short paragraph about why concurrency helps throughput."
ROOT = Path(__file__).resolve().parents[1]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 24), b""):
            h.update(chunk)
    return h.hexdigest()


from workloads import CHATS, EDITS, NO_THINK, edit_prompt  # noqa: E402


def fixed_prompt_once(ep: rt.Endpoint, prompt: str = FIXED_PROMPT, max_tokens: int = 128,
                      temperature: float = 0.2, extra: dict | None = None) -> dict:
    body = {
        "model": ep.model_id,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": temperature,
        "stream": True,
        "stream_options": {"include_usage": True},
        **(extra or {}),
    }
    req = urllib.request.Request(f"{ep.base_url}/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    t0 = time.perf_counter()
    first = last = None
    chunks = 0
    usage = None
    text = ""
    with urllib.request.urlopen(req, timeout=600) as r:
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            ev = json.loads(payload)
            if ev.get("usage"):
                usage = ev["usage"]
            for ch in ev.get("choices") or []:
                d = ch.get("delta") or {}
                piece = d.get("content") or d.get("reasoning_content") or d.get("reasoning") or ""
                if piece:
                    now = time.perf_counter()
                    first = first or now
                    last = now
                    chunks += 1
                    text += piece
    end = time.perf_counter()
    tokens = (usage or {}).get("completion_tokens") or chunks
    text_hash = hashlib.sha256(text.encode()).hexdigest()[:16]
    decode = (tokens - 1) / (last - first) if first and last and last > first and tokens > 1 else None
    return {
        "ttft_ms": round((first - t0) * 1000, 1) if first else None,
        "e2e_s": round(end - t0, 3),
        "completion_tokens": tokens,
        "tokens_from_usage": bool(usage),
        "stream_chunks": chunks,
        "decode_tps": round(decode, 2) if decode else None,
        "prompt_tokens": (usage or {}).get("prompt_tokens"),
        "text_head": text[:300],
        "chars": len(text),
        "sha": text_hash,
    }


def summarise(vals: list[float]) -> dict:
    vals = [v for v in vals if v is not None]
    if not vals:
        return {"mean": None}
    return {"mean": round(statistics.mean(vals), 2), "std": round(statistics.pstdev(vals), 2),
            "min": round(min(vals), 2), "max": round(max(vals), 2), "n": len(vals)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, choices=list(rt.MODELS))
    ap.add_argument("--runtimes", nargs="+", default=["nekko", "ollama", "lmstudio", "llama-server"])
    ap.add_argument("--runs", type=int, default=5)
    ap.add_argument("--skip-hash", action="store_true")
    ap.add_argument("--name", default="")
    ap.add_argument("--edit-extra", default="{}",
                    help="JSON merged into the code-edit request, e.g. {\"reasoning_effort\": \"none\"} for Ollama")
    args = ap.parse_args()

    m = rt.MODELS[args.model]
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = ROOT / "runs" / f"{stamp}-alex-runtimes-{args.name + '-' if args.name else ''}{args.model}"
    out.mkdir(parents=True)
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    dirty = bool(subprocess.run(["git", "-C", str(ROOT), "status", "--porcelain", "--", "scripts"],
                                capture_output=True, text=True).stdout.strip())
    manifest = {
        "kind": "alex-runtimes",
        "started": stamp,
        "model": args.model,
        "weights": {"file": str(m["file"]), "sha256": None if args.skip_hash else sha256(m["file"])},
        "ctx": rt.CTX,
        "machine": {"platform": platform.platform(), "cpu": platform.processor(),
                    "gpu": subprocess.run(["nvidia-smi", "--query-gpu=name,driver_version,memory.total",
                                           "--format=csv,noheader"], capture_output=True, text=True).stdout.strip()},
        "versions": rt.runtime_versions(),
        "scripts": {"commit": commit, "dirty": dirty},
        "llama_benchy": {"source": BENCHY, "book_url": BOOK_URL, "pp": [2048], "tg": [32, 128],
                         "runs": args.runs, "latency_mode": "generation"},
        "fixed_prompt": {"prompt": FIXED_PROMPT, "max_tokens": 128, "temperature": 0.2, "runs": args.runs, "warmup": 1},
        "runtimes": {},
    }
    raw = open(out / "raw.jsonl", "w", encoding="utf-8")
    for name in args.runtimes:
        print(f"== {name}: loading {args.model}", flush=True)
        ep, state = rt.exclusive(name, args.model)
        rec = {"endpoint": ep.__dict__, "state": state}
        # llama-benchy
        benchy_json = out / f"llama-benchy-{name}.json"
        cmd = ["uvx", "--from", BENCHY, "llama-benchy", "--base-url", ep.base_url, "--model", ep.model_id,
               "--tokenizer", m["tokenizer"], "--book-url", BOOK_URL, "--pp", "2048", "--tg", "32", "128",
               "--runs", str(args.runs), "--latency-mode", "generation",
               "--save-result", str(benchy_json), "--format", "json"]
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        (out / f"llama-benchy-{name}.log").write_text(p.stdout + "\n--- stderr ---\n" + p.stderr, encoding="utf-8")
        rec["llama_benchy_exit"] = p.returncode
        if benchy_json.exists():
            b = json.loads(benchy_json.read_text())
            # llama-benchy leaves a figure null when the server does not report what it needs
            # (Basalt gave no prompt-processing time): record that as missing, not a crash.
            stat = lambda x, k, f: (x.get(k) or {}).get(f)  # noqa: E731
            rec["llama_benchy"] = [
                {"pp": x["prompt_size"], "tg": x["response_size"],
                 "pp_tps": stat(x, "pp_throughput", "mean"), "pp_tps_std": stat(x, "pp_throughput", "std"),
                 "tg_tps": stat(x, "tg_throughput", "mean"), "tg_tps_std": stat(x, "tg_throughput", "std"),
                 "ttft_ms": stat(x, "e2e_ttft", "mean")}
                for x in b["benchmarks"]]
        # Three different chat prompts, once each: no run can draft from an earlier
        # identical reply (workloads.py). These are the chat numbers to quote.
        fixed_prompt_once(ep, "Say hi.", 8)  # warmup, unlike any measured prompt
        chats = []
        for i, prompt in enumerate(CHATS):
            r = fixed_prompt_once(ep, prompt)
            r.update({"runtime": name, "workload": "chat", "i": i})
            raw.write(json.dumps(r) + "\n")
            raw.flush()
            chats.append(r)
        rec["chat"] = {"ttft_ms": summarise([r["ttft_ms"] for r in chats]),
                       "decode_tps": summarise([r["decode_tps"] for r in chats]),
                       "e2e_s": summarise([r["e2e_s"] for r in chats])}
        # Alex's fixed prompt, his way (the same prompt each run). Run 0 is cold; the
        # rest can draft from run 0's reply on a server with n-gram drafting.
        runs = []
        for i in range(args.runs):
            r = fixed_prompt_once(ep)
            r.update({"runtime": name, "workload": "alex-fixed-prompt", "i": i})
            raw.write(json.dumps(r) + "\n")
            raw.flush()
            runs.append(r)
        rec["fixed_prompt"] = {"ttft_ms": summarise([r["ttft_ms"] for r in runs]),
                               "decode_tps": summarise([r["decode_tps"] for r in runs]),
                               "e2e_s": summarise([r["e2e_s"] for r in runs]),
                               "decode_tps_cold": runs[0]["decode_tps"] if runs else None}
        # A whole-file code edit: the reply copies the prompt (where n-gram drafting pays), thinking off.
        edits = []
        for i in range(len(EDITS)):
            r = fixed_prompt_once(ep, edit_prompt(i), 8192, 0, {**NO_THINK, **json.loads(args.edit_extra)})
            r.update({"runtime": name, "workload": "code-edit", "i": i})
            raw.write(json.dumps(r) + "\n")
            raw.flush()
            edits.append(r)
        rec["code_edit"] = {"ttft_ms": summarise([r["ttft_ms"] for r in edits]),
                            "decode_tps": summarise([r["decode_tps"] for r in edits]),
                            "e2e_s": summarise([r["e2e_s"] for r in edits]),
                            "completion_tokens": summarise([r["completion_tokens"] for r in edits]),
                            "shas": [r["sha"] for r in edits]}
        rec["state"]["gpu_used_mib_end"] = rt.gpu_used_mib()
        manifest["runtimes"][name] = rec
        (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        print(json.dumps({name: {k: rec.get(k) for k in ("llama_benchy", "chat", "fixed_prompt", "code_edit")}}, indent=1),
              flush=True)
    rt.unload_everything()
    manifest["finished"] = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
