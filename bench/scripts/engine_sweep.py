"""Engine flag sweep: one model, one llama.cpp build, many launch settings,
each measured straight against llama-server (no Nekko daemon in between).

For each setting it measures:

1. llama-benchy (the pinned commit runtime_bench.py uses): prompt 2048,
   generating 128, prose from a book. Prompt (pp) and generation (tg) tok/s.
2. Code edits: three frozen Rust files of about 12.5 KB (sweep/edit-*.rs), each
   "rename X to Y and return the whole file", temperature 0, thinking off. The
   reply copies most of the prompt, which is where n-gram drafting pays.
3. Chat replies: Alex Ziskind's fixed prompt and two like it, 128 tokens,
   temperature 0, thinking off. Little to copy, so they show what a drafter
   model adds alone.

Each run sends a different request (workloads.py): a repeated request lets the
n-gram drafter recall the earlier identical reply.

Decode speed for 2 and 3 comes from llama-server's own `timings` (predicted
tokens over predicted time), with its draft counts. Every reply's text is
hashed: at temperature 0 drafting must not change the output, so a setting
whose code-edit text differs from the plain setting's is flagged.

Usage:
  python bench/scripts/engine_sweep.py --model qwen3.8-27b --build b12658 \
      --configs plain shipped mtp-n2 mtp-n4
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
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
from runtime_bench import BENCHY, BOOK_URL  # noqa: E402
from workloads import CHATS, EDITS, edit_correct, edit_prompt  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
PORT = 18555
BUILDS = {
    "b12658": rt.HOME / ".nekko/nekko-agent/engine/win-x64-cuda",
    "b12900": rt.HOME / "code/nekko-agent/.scratch/llama-b12900/bin",
}
DRAFTERS = rt.HOME / "code/nekko-agent/.scratch/bench-overnight/drafters"
# What Nekko adds to every CUDA load today (crates/nekko-engine/src/launch.rs).
NEKKO_BASE = ["--cache-reuse", "256", "--no-cache-idle-slots"]
B2048 = ["--batch-size", "2048", "--ubatch-size", "2048"]


def mtp(n: int) -> list[str]:
    return ["--spec-type", "draft-mtp", "--spec-draft-n-max", str(n)]


def drafter(model: str) -> list[str]:
    f = rt.MODELS[model].get("draft_file")
    return ["--spec-draft-model", str(DRAFTERS / f), "--spec-draft-ngl", "all"] if f else []


def configs(model: str) -> dict[str, list[str]]:
    """Every setting, by name. `plain` is llama-server's defaults (what the
    plain llama-server, Ollama and LM Studio rows effectively run: f16 cache,
    512-token micro-batches, no drafting). `shipped` is what Nekko launches on
    CUDA today for this model."""
    d = drafter(model)
    has_mtp = rt.MODELS[model].get("mtp_in_gguf", False)
    shipped_spec = ["--spec-type", "draft-mtp,ngram-mod"] if has_mtp else ["--spec-default"]
    c = {
        "plain": [],
        "nekko-matched": NEKKO_BASE,
        "b2048": NEKKO_BASE + B2048,
        "shipped": NEKKO_BASE + B2048 + shipped_spec,
        "shipped-ub512": NEKKO_BASE + shipped_spec,
        "shipped-q8": NEKKO_BASE + B2048 + ["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"] + shipped_spec,
        "ngram-mod": NEKKO_BASE + B2048 + ["--spec-type", "ngram-mod"],
    }
    if has_mtp:
        for n in (2, 3, 4, 6):
            c[f"mtp-n{n}"] = NEKKO_BASE + B2048 + mtp(n)
        for n in (4, 6):
            c[f"mtp-ng-n{n}"] = NEKKO_BASE + B2048 + ["--spec-type", "draft-mtp,ngram-mod", "--spec-draft-n-max", str(n)]
    # A separate drafter file: every kind llama.cpp might read it as, at a few window sizes.
    for kind in rt.MODELS[model].get("draft_kinds", []) if d else []:
        short = kind.removeprefix("draft-")
        for n in rt.MODELS[model].get("draft_ns", (3, 7)):
            c[f"{short}-n{n}"] = NEKKO_BASE + B2048 + d + ["--spec-type", kind, "--spec-draft-n-max", str(n)]
        for n in rt.MODELS[model].get("draft_ns", (3, 7)):
            c[f"{short}-ng-n{n}"] = NEKKO_BASE + B2048 + d + ["--spec-type", f"{kind},ngram-mod", "--spec-draft-n-max", str(n)]
    return c


def post(path: str, body: dict, timeout: float = 900) -> dict:
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def one_request(alias: str, prompt: str, max_tokens: int) -> dict:
    body = {"model": alias, "messages": [{"role": "user", "content": prompt}], "max_tokens": max_tokens,
            "temperature": 0, "seed": 1, "chat_template_kwargs": {"enable_thinking": False}}
    t0 = time.perf_counter()
    r = post("/v1/chat/completions", body)
    wall = time.perf_counter() - t0
    t = r.get("timings") or {}
    text = (r["choices"][0]["message"].get("content") or "")
    return {
        "wall_s": round(wall, 3),
        "prompt_n": t.get("prompt_n"), "pp_tps": t.get("prompt_per_second"),
        "predicted_n": t.get("predicted_n"), "tg_tps": t.get("predicted_per_second"),
        "draft_n": t.get("draft_n"), "draft_accepted": t.get("draft_n_accepted"),
        "sha": hashlib.sha256(text.encode()).hexdigest()[:16], "chars": len(text), "text": text,
    }


def start(build: str, model: str, flags: list[str], log: Path) -> subprocess.Popen:
    m = rt.MODELS[model]
    exe = BUILDS[build] / "llama-server.exe"
    cmd = [str(exe), "--model", str(m["file"]), "--alias", m["ollama"], "--host", "127.0.0.1", "--port", str(PORT),
           "--ctx-size", str(rt.CTX), "--n-gpu-layers", "999", "--parallel", "1", "--jinja", *flags]
    f = open(log, "w", encoding="utf-8")
    f.write("$ " + " ".join(cmd) + "\n")
    f.flush()
    env = {**os.environ, "PATH": str(BUILDS[build]) + os.pathsep + os.environ.get("PATH", "")}
    p = subprocess.Popen(cmd, stdout=f, stderr=subprocess.STDOUT, env=env,
                         creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    deadline = time.time() + 600
    while not rt.up(f"http://127.0.0.1:{PORT}/health"):
        if p.poll() is not None:
            raise RuntimeError(f"llama-server exited ({p.returncode}); see {log}")
        if time.time() > deadline:
            stop(p)
            raise RuntimeError("llama-server did not become healthy")
        time.sleep(1)
    return p


def stop(p: subprocess.Popen) -> None:
    subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
    try:
        p.wait(timeout=30)
    except subprocess.TimeoutExpired:
        pass
    time.sleep(3)


def med(rows: list[dict], key: str):
    vals = [r[key] for r in rows if r.get(key) is not None]
    return round(statistics.median(vals), 2) if vals else None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, choices=list(rt.MODELS))
    ap.add_argument("--build", default="b12658", choices=list(BUILDS))
    ap.add_argument("--configs", nargs="+", default=None)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--name", default="")
    args = ap.parse_args()

    all_cfg = configs(args.model)
    names = args.configs or list(all_cfg)
    unknown = [n for n in names if n not in all_cfg]
    if unknown:
        raise SystemExit(f"unknown configs {unknown}; known: {list(all_cfg)}")
    rt.wait_for_gpu()

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = ROOT / "runs" / f"{stamp}-sweep{('-' + args.name) if args.name else ''}-{args.build}-{args.model}"
    out.mkdir(parents=True)
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    dirty = bool(subprocess.run(["git", "-C", str(ROOT), "status", "--porcelain", "--", "scripts"],
                                capture_output=True, text=True).stdout.strip())
    manifest = {"kind": "engine-sweep", "started": stamp, "model": args.model, "build": args.build,
                "weights": str(rt.MODELS[args.model]["file"]), "ctx": rt.CTX, "runs": args.runs,
                "machine": {"platform": platform.platform(),
                            "gpu": subprocess.run(["nvidia-smi", "--query-gpu=name,driver_version,memory.total",
                                                   "--format=csv,noheader"], capture_output=True,
                                                  text=True).stdout.strip()},
                "scripts": {"commit": commit, "dirty": dirty}, "configs": {}}
    alias = rt.MODELS[args.model]["ollama"]
    for name in names:
        flags = all_cfg[name]
        print(f"== {name}: {' '.join(flags) or '(defaults)'}", flush=True)
        rec: dict = {"flags": flags}
        rt.wait_for_gpu()
        try:
            p = start(args.build, args.model, flags, out / f"server-{name}.log")
        except RuntimeError as e:
            rec["error"] = str(e)
            print(f"   failed: {e}", flush=True)
            manifest["configs"][name] = rec
            (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            continue
        try:
            rec["vram_mib"] = rt.gpu_used_mib()
            one_request(alias, "Say hi.", 8)  # warmup
            # A different request each run, so no run drafts from an earlier identical reply (workloads.py).
            edits = [one_request(alias, edit_prompt(i), 8192) for i in range(len(EDITS))]
            for i, e in enumerate(edits):
                e["correct"] = edit_correct(i, e["text"])
            chats = [one_request(alias, CHATS[i], 128) for i in range(len(CHATS))]
            benchy_json = out / f"benchy-{name}.json"
            cmd = ["uvx", "--from", BENCHY, "llama-benchy", "--base-url", f"http://127.0.0.1:{PORT}/v1",
                   "--model", alias, "--tokenizer", rt.MODELS[args.model]["tokenizer"], "--book-url", BOOK_URL,
                   "--pp", "2048", "--tg", "128", "--runs", str(args.runs), "--latency-mode", "generation",
                   "--save-result", str(benchy_json), "--format", "json"]
            b = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
            (out / f"benchy-{name}.log").write_text(b.stdout + "\n--- stderr ---\n" + b.stderr, encoding="utf-8")
            if benchy_json.exists():
                x = json.loads(benchy_json.read_text())["benchmarks"][0]
                rec["benchy"] = {"pp_tps": round(x["pp_throughput"]["mean"], 1),
                                 "tg_tps": round(x["tg_throughput"]["mean"], 1),
                                 "tg_std": round(x["tg_throughput"]["std"], 1),
                                 "ttft_ms": round(x["e2e_ttft"]["mean"], 1)}
            rec["code_edit"] = {"runs": edits, "tg_tps": med(edits, "tg_tps"), "wall_s": med(edits, "wall_s"),
                                "pp_tps": med(edits, "pp_tps"), "shas": [e["sha"] for e in edits],
                                "correct": [e["correct"] for e in edits]}
            texts = {"edits": [e.pop("text") for e in edits], "chats": [c.pop("text") for c in chats]}
            (out / f"replies-{name}.json").write_text(json.dumps(texts, indent=1), encoding="utf-8")
            rec["chat"] = {"runs": chats, "tg_tps": med(chats, "tg_tps"), "shas": [c["sha"] for c in chats]}
        except Exception as e:  # noqa: BLE001 - record and go on to the next setting
            rec["error"] = f"{type(e).__name__}: {e}"
        finally:
            stop(p)
        manifest["configs"][name] = rec
        (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        print("   " + json.dumps({k: rec.get(k) for k in ("benchy",)} | {
            "edit_tg": (rec.get("code_edit") or {}).get("tg_tps"), "edit_s": (rec.get("code_edit") or {}).get("wall_s"),
            "chat_tg": (rec.get("chat") or {}).get("tg_tps"), "error": rec.get("error")}), flush=True)

    base = (manifest["configs"].get("plain") or {}).get("code_edit", {}).get("shas")
    for name, rec in manifest["configs"].items():
        shas = (rec.get("code_edit") or {}).get("shas")
        if base and shas and shas != base:
            rec["output_differs_from_plain"] = True
    manifest["finished"] = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
