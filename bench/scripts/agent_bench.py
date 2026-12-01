"""Tier 2 of the head-to-head: the same agentic coding tasks run end to end by
Nekko Agent and by OpenClaw, on the same GGUF, served by each local runtime.

Each run gets a fresh copy of a task fixture (bench/agents/tasks/<task>/fixture)
and is judged by a verifier here, never by the agent's own claim. Recorded per
run: pass/fail with the reason, wall time, tool calls, tokens, the final reply.

OpenClaw on this machine runs as a separate Windows user (N3-T5) and cannot
read C:/Users/phili, so every workspace (for both agents, for fairness) and
OpenClaw's pinned config live under C:/Users/N3-T5/Shared/agent-bench.

Usage:
  python bench/scripts/agent_bench.py --model qwen3.8-27b \
      --cells nekko@nekko openclaw@nekko openclaw@ollama openclaw@lmstudio --reps 3
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import runtimes as rt  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
TASKS_DIR = ROOT / "agents" / "tasks"
SHARED = Path(r"C:\Users\N3-T5\Shared\agent-bench")
TIMEOUT = 600


# --- verifiers --------------------------------------------------------------


def node(ws: Path, code_or_file: str, is_file: bool = True) -> subprocess.CompletedProcess:
    cmd = ["node", code_or_file] if is_file else ["node", "-e", code_or_file]
    return subprocess.run(cmd, cwd=ws, capture_output=True, text=True, timeout=60)


def digest(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def v_fix_bug(ws: Path, fx: Path) -> tuple[bool, str]:
    if digest(ws / "test.js") != digest(fx / "test.js"):
        return False, "test.js was modified"
    p = node(ws, "test.js")
    if p.returncode:
        return False, "node test.js failed: " + (p.stderr or p.stdout)[-200:]
    hidden = ("const {median}=require('./src/stats');const a=[9,1,5,3];"
              "if(median(a)!==4)throw 'even';if(median([7])!==7)throw 'one';"
              "if(median([2,1])!==1.5)throw 'two';")
    p = node(ws, hidden, is_file=False)
    return (p.returncode == 0, "ok" if p.returncode == 0 else "hidden median cases failed")


def v_rename(ws: Path, fx: Path) -> tuple[bool, str]:
    left = [str(f.relative_to(ws)) for f in ws.rglob("*.js") if "fetchUserData" in f.read_text(encoding="utf-8")]
    if left:
        return False, f"fetchUserData still in {left}"
    p = node(ws, "index.js")
    if p.returncode or p.stdout.strip() != "Ada:pro,Grace:free":
        return False, f"index.js output {p.stdout.strip()!r} {p.stderr[-150:]}"
    p = node(ws, "const a=require('./lib/api');if(a.loadUserProfile(1).name!=='Ada')throw 'x';", is_file=False)
    return (p.returncode == 0, "ok" if p.returncode == 0 else "lib/api.js does not export loadUserProfile")


def v_csv_report(ws: Path, fx: Path) -> tuple[bool, str]:
    import csv
    rows = list(csv.DictReader(open(fx / "data/orders.csv", newline="")))
    paid: dict[str, float] = {}
    for r in rows:
        if r["status"] == "paid":
            paid[r["customer"]] = paid.get(r["customer"], 0.0) + float(r["amount"])
    want_total, want_top = round(sum(paid.values()), 2), max(paid, key=paid.get)
    f = ws / "report.json"
    if not f.exists():
        return False, "no report.json"
    try:
        got = json.loads(f.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as e:
        return False, f"report.json is not JSON: {e}"
    total, top = got.get("paid_total"), got.get("top_customer")
    if not isinstance(total, (int, float)) or abs(total - want_total) > 0.011:
        return False, f"paid_total {total!r}, want {want_total}"
    if top != want_top:
        return False, f"top_customer {top!r}, want {want_top!r}"
    return True, "ok"


def v_implement(ws: Path, fx: Path) -> tuple[bool, str]:
    if digest(ws / "test.js") != digest(fx / "test.js"):
        return False, "test.js was modified"
    p = node(ws, "test.js")
    if p.returncode:
        return False, "node test.js failed: " + (p.stderr or p.stdout)[-200:]
    hidden = r"""
const {slugify}=require('./src/slugify');const eq=(a,b)=>{if(a!==b)throw JSON.stringify([a,b]);};
eq(slugify('Ünïcödé--Test__2026'),'unicode-test-2026');
eq(slugify('---a---'),'a');
eq(slugify('Fish & Chips & Peas'),'fish-and-chips-and-peas');
eq(slugify('The quick brown fox jumps over the lazy dog again and again'),'the-quick-brown-fox-jumps-over-the-lazy-dog-again');
eq(slugify('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa b'),'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
eq(slugify(''),'');
"""
    p = node(ws, hidden, is_file=False)
    return (p.returncode == 0, "ok" if p.returncode == 0 else "hidden slug cases failed: " + p.stderr.strip()[-160:])


def v_find_answer(ws: Path, fx: Path) -> tuple[bool, str]:
    f = ws / "ANSWER.txt"
    if not f.exists():
        return False, "no ANSWER.txt"
    got = f.read_text(encoding="utf-8-sig").strip().strip("`'\".").strip()
    got = re.sub(r"\(\)$", "", got)
    return (got == "assertWithinPlan", "ok" if got == "assertWithinPlan" else f"answered {got[:60]!r}")


VERIFIERS = {"fix-bug": v_fix_bug, "rename": v_rename, "csv-report": v_csv_report,
             "implement": v_implement, "find-answer": v_find_answer}


# --- harness drivers ----------------------------------------------------------


def openclaw_config(path: Path, model: str) -> None:
    """One pinned OpenClaw config with a provider per runtime, same model."""
    m = rt.MODELS[model]
    def provider(base: str, mid: str) -> dict:
        return {"baseUrl": base, "apiKey": "none", "api": "openai-completions", "timeoutSeconds": TIMEOUT,
                "models": [{"id": mid, "name": mid, "api": "openai-completions", "reasoning": True,
                            "input": ["text"], "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
                            "contextWindow": rt.CTX, "contextTokens": rt.CTX, "maxTokens": 8192,
                            "compat": {"supportsUsageInStreaming": True, "supportsTools": True}}]}
    cfg = {"models": {"providers": {
        "bench-nekko": provider("http://127.0.0.1:11500/v1", m["nekko"]),
        "bench-ollama": provider("http://127.0.0.1:11434/v1", m["ollama"]),
        "bench-lmstudio": provider(f"http://127.0.0.1:{rt.LMSTUDIO_PORT}/v1", m["ollama"]),
    }}}
    path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def run_openclaw(ws: Path, prompt: str, ep: rt.Endpoint, cfg: Path, log: Path) -> dict:
    model = f"bench-{ep.runtime}/{ep.model_id}"
    cmd = [rt.which("openclaw"), "agent", "exec", "--config", str(cfg), "--cwd", str(ws), "--model", model,
           "--json", "--timeout", str(TIMEOUT), prompt]
    t0 = time.perf_counter()
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=TIMEOUT + 90)
        out, err, code = p.stdout, p.stderr, p.returncode
    except subprocess.TimeoutExpired as e:
        out, err, code = (e.stdout or b"").decode() if isinstance(e.stdout, bytes) else (e.stdout or ""), "harness timeout", 124
    wall = time.perf_counter() - t0
    log.write_text(f"$ {' '.join(cmd)}\n--- stdout ---\n{out}\n--- stderr ---\n{err}", encoding="utf-8")
    rec = {"exit": code, "wall_s": round(wall, 2)}
    try:
        env = json.loads(out[out.index("{"):])
    except (ValueError, json.JSONDecodeError):
        rec["error"] = (err or out)[-300:]
        return rec
    u = env.get("usage") or {}
    ts = env.get("toolSummary") or {}
    rec.update({
        "status": env.get("status"),
        "error": (env.get("error") or {}).get("message"),
        "error_kind": (env.get("error") or {}).get("kind"),
        "tool_calls": ts.get("calls"), "tool_failures": ts.get("failures"), "tools": ts.get("tools"),
        "assistant_turns": env.get("assistantTurns"),
        "tokens_in": (u.get("input") or 0) + (u.get("cacheRead") or 0), "tokens_in_uncached": u.get("input"),
        "tokens_out": u.get("output"),
        "final": (env.get("final") or "")[:400],
    })
    return rec


def remove_workspace(wid: str) -> None:
    """`nekko-agent workspace remove` removes the workspace at once but its CLI
    process does not exit (0.10.1004, seen 2026-12-01), so give it a few seconds
    and kill it; then check the removal took."""
    p = subprocess.Popen([rt.which("nekko-agent"), "workspace", "remove", wid, "--json"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=rt.nekko_env())
    try:
        p.wait(timeout=15)
    except subprocess.TimeoutExpired:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
    listed = json.loads(rt.nekko("workspace", "list", "--json").stdout)
    if any(w["id"] == wid for w in listed):
        print(f"warning: workspace {wid} was not removed", flush=True)


def run_nekko(ws: Path, prompt: str, ep: rt.Endpoint, log: Path) -> dict:
    listed = json.loads(rt.nekko("workspace", "add", str(ws), "--json").stdout)
    wid = next(w["id"] for w in listed if Path(w["path"]) == ws)
    cmd = [rt.which("nekko-agent"), "chat", "--new", "--workspace", wid, "--provider", ep.nekko_provider,
           "--model", ep.model_id, "--approve", "yolo", "--json", "--timeout", str(TIMEOUT), prompt]
    t0 = time.perf_counter()
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=TIMEOUT + 90, env=rt.nekko_env())
        out, err, code = p.stdout, p.stderr, p.returncode
    except subprocess.TimeoutExpired:
        out, err, code = "", "harness timeout", 124
    wall = time.perf_counter() - t0
    remove_workspace(wid)
    log.write_text(f"$ {' '.join(cmd)}\n--- stdout ---\n{out}\n--- stderr ---\n{err}", encoding="utf-8")
    rec = {"exit": code, "wall_s": round(wall, 2)}
    try:
        res = json.loads(out[out.index("{"):])
    except (ValueError, json.JSONDecodeError):
        rec["error"] = (err or out)[-300:]
        return rec
    calls = res.get("toolCalls") or []
    u = res.get("usage") or {}
    rec.update({
        "session": res.get("sessionId"),
        "tool_calls": len(calls), "tool_failures": sum(1 for c in calls if c.get("ok") is False),
        "tools": sorted({c["name"] for c in calls}),
        "tokens_in": u.get("inputTokens"), "tokens_out": u.get("outputTokens"),
        "blocked": len(res.get("blocked") or []),
        "agent_ms": res.get("durationMs"),
        "final": (res.get("text") or "")[:400],
    })
    return rec


# --- main ---------------------------------------------------------------------


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, choices=list(rt.MODELS))
    ap.add_argument("--cells", nargs="+", default=["nekko@nekko", "openclaw@nekko", "openclaw@ollama", "openclaw@lmstudio"],
                    help="harness@runtime")
    ap.add_argument("--tasks", nargs="+", default=list(VERIFIERS))
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--name", default="")
    args = ap.parse_args()

    spec = json.loads((ROOT / "agents" / "tasks.json").read_text(encoding="utf-8"))
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    label = f"{stamp}-agents-{args.name + '-' if args.name else ''}{args.model}"
    out = ROOT / "runs" / label
    (out / "logs").mkdir(parents=True)
    shared = SHARED / label
    shared.mkdir(parents=True)
    cfg = shared / "openclaw-bench.json"
    openclaw_config(cfg, args.model)

    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    manifest = {"kind": "agents", "started": stamp, "model": args.model, "weights": str(rt.MODELS[args.model]["file"]),
                "ctx": rt.CTX, "cells": args.cells, "tasks": args.tasks, "reps": args.reps, "timeout_s": TIMEOUT,
                "prompts": {t: spec["tasks"][t]["prompt"] + " " + spec["suffix"] for t in args.tasks},
                "versions": rt.runtime_versions(), "scripts": {"commit": commit},
                "settings": {"nekko": "chat --new --approve yolo, default thinking",
                             "openclaw": "agent exec --config <pinned> --json, default thinking and tool mode"},
                "runtimes": {}}
    raw = open(out / "raw.jsonl", "w", encoding="utf-8")

    by_runtime: dict[str, list[str]] = {}
    for cell in args.cells:
        h, r = cell.split("@")
        by_runtime.setdefault(r, []).append(h)

    for runtime, harnesses in by_runtime.items():
        print(f"== {runtime}: loading {args.model}", flush=True)
        ep, state = rt.exclusive(runtime, args.model)
        manifest["runtimes"][runtime] = {"endpoint": ep.__dict__, "state": state}
        (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        for rep in range(args.reps):
            for task in args.tasks:
                # Alternate which harness goes first so neither always runs on a warmer cache.
                order = harnesses if rep % 2 == 0 else list(reversed(harnesses))
                for harness in order:
                    fx = TASKS_DIR / task / "fixture"
                    ws = shared / f"{runtime}-{harness}-{task}-r{rep}"
                    shutil.copytree(fx, ws)
                    prompt = spec["tasks"][task]["prompt"] + " " + spec["suffix"]
                    log = out / "logs" / f"{ws.name}.log"
                    if harness == "openclaw":
                        rec = run_openclaw(ws, prompt, ep, cfg, log)
                    else:
                        rec = run_nekko(ws, prompt, ep, log)
                    try:
                        ok, why = VERIFIERS[task](ws, fx)
                    except Exception as e:  # a verifier crash is a failed run, with the reason
                        ok, why = False, f"verifier error: {e}"
                    rec.update({"harness": harness, "runtime": runtime, "task": task, "rep": rep,
                                "pass": ok, "verdict": why, "workspace": str(ws)})
                    raw.write(json.dumps(rec) + "\n")
                    raw.flush()
                    print(f"{harness:8} @ {runtime:8} {task:12} r{rep}  {'PASS' if ok else 'FAIL'}  "
                          f"{rec['wall_s']:7.1f}s  tools={rec.get('tool_calls')}  {why[:70]}", flush=True)
        manifest["runtimes"][runtime]["state"]["gpu_used_mib_end"] = rt.gpu_used_mib()
    rt.unload_everything()
    manifest["finished"] = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
