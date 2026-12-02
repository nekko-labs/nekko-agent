"""Print the results tables of the head-to-head report from run folders.

  python bench/scripts/head_to_head_report.py bench/runs/<alex-runtimes run> ... bench/runs/<agents run> ...

Every number comes from the named run folders' manifest.json / raw.jsonl.
"""

from __future__ import annotations

import json
import os
import statistics
import sys
from collections import defaultdict
from pathlib import Path

RUNTIME_LABEL = {"nekko": "Nekko engine", "ollama": "Ollama", "lmstudio": "LM Studio", "llama-server": "llama-server (ref)",
                 "llama-server-mtp": "llama-server + MTP draft (what-if)", "vllm": "vLLM (4-bit safetensors)",
                 "vllm-mtp": "vLLM + MTP (4-bit safetensors)", "nekko-opt": "Nekko engine, optimized flags",
                 "nekko-matched": "Nekko engine, others' settings", "nekko-dflash2": "Nekko engine + DFlash 2",
                 "basalt": "Basalt (NVFP4 pack, what-if)", "flyx": "flyx (what-if)",
                 "flyx-dflash2": "flyx + DFlash 2 (what-if)", "flyx-dspine": "flyx + DSpine (what-if)"}
HARNESS_LABEL = {"nekko": "Nekko Agent", "openclaw": "OpenClaw", "openclaw-native": "OpenClaw (native Ollama API)",
                 "dsh": "DeepSeek Harness"}


def f(x, nd=1):
    return "n/a" if x is None else f"{x:,.{nd}f}"


def tier1(run: Path) -> str:
    m = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
    lines = [f"#### {m['model']} (run `{run.name}`)", "",
             "| Runtime | pp2048 t/s | tg32 t/s | tg128 t/s | TTFT @2048 (ms) | Fixed prompt: TTFT (ms) | Fixed prompt: decode t/s | VRAM used (GiB) |",
             "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for name, r in m["runtimes"].items():
        b = {(x["pp"], x["tg"]): x for x in r.get("llama_benchy") or []}
        b32, b128 = b.get((2048, 32), {}), b.get((2048, 128), {})
        fp = r.get("fixed_prompt") or {}
        vram = (r["state"].get("gpu_used_mib_after_load") or 0) / 1024
        lines.append(
            f"| {RUNTIME_LABEL.get(name, name)} | {f(b32.get('pp_tps'), 0)} ± {f(b32.get('pp_tps_std'), 0)} "
            f"| {f(b32.get('tg_tps'))} ± {f(b32.get('tg_tps_std'))} | {f(b128.get('tg_tps'))} ± {f(b128.get('tg_tps_std'))} "
            f"| {f(b32.get('ttft_ms'), 0)} | {f((fp.get('ttft_ms') or {}).get('mean'), 0)} "
            f"| {f((fp.get('decode_tps') or {}).get('mean'))} ± {f((fp.get('decode_tps') or {}).get('std'))} | {vram:.1f} |")
    return "\n".join(lines)


NEKKO_USAGE = Path(os.environ.get("NEKKO_BENCH_DATA_DIR", Path.home() / ".nekko/nekko-agent")) / "usage.jsonl"


def nekko_session_usage(sessions: set[str]) -> dict[str, dict]:
    """`nekko-agent chat --json` reports only the last step's usage, so total
    each session from the app's per-call usage log instead."""
    tot: dict[str, dict] = {}
    if not NEKKO_USAGE.exists():
        return tot
    with open(NEKKO_USAGE, encoding="utf-8") as fh:
        for line in fh:
            if '"sessionId"' not in line:
                continue
            try:
                u = json.loads(line)
            except json.JSONDecodeError:
                continue
            sid = u.get("sessionId")
            if sid in sessions:
                t = tot.setdefault(sid, {"calls": 0, "in": 0, "out": 0})
                t["calls"] += 1
                t["in"] += (u.get("inputTokens") or 0) + (u.get("cacheReadTokens") or 0)
                t["out"] += u.get("outputTokens") or 0
    return tot


def tier2(run: Path) -> str:
    m = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
    rows = [json.loads(l) for l in (run / "raw.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    usage = nekko_session_usage({r["session"] for r in rows if r.get("session")})
    for r in rows:
        if r["harness"] == "nekko":
            u = usage.get(r.get("session") or "")
            r["model_calls"], r["tokens_in"], r["tokens_out"] = (u["calls"], u["in"], u["out"]) if u else (None, None, None)
        else:
            r["model_calls"] = r.get("assistant_turns") or r.get("model_calls")
    cells: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for r in rows:
        cells[(r["harness"], r["runtime"])].append(r)
    tasks = m["tasks"]
    head = ["| Harness @ runtime | Pass | Median wall (s) | Total wall (s) | Median tool calls | Median model calls "
            "| Median tokens out | Median prompt tokens |" + "".join(f" {t} |" for t in tasks),
            "|---|---:|---:|---:|---:|---:|---:|---:|" + "---:|" * len(tasks)]
    body = []
    for cell in m["cells"]:
        h, rtm = cell.split("@")
        rs = cells.get((h, rtm), [])
        if not rs:
            continue
        passed = sum(r["pass"] for r in rs)
        walls = [r["wall_s"] for r in rs]
        tools = [r["tool_calls"] for r in rs if r.get("tool_calls") is not None]
        tout = [r["tokens_out"] for r in rs if r.get("tokens_out")]
        tin = [r["tokens_in"] for r in rs if r.get("tokens_in")]
        calls = [r["model_calls"] for r in rs if r.get("model_calls")]
        med = lambda xs: f(statistics.median(xs), 0) if xs else "n/a"  # noqa: E731
        per_task = []
        for t in tasks:
            tr = [r for r in rs if r["task"] == t]
            per_task.append(f"{sum(r['pass'] for r in tr)}/{len(tr)} · {f(statistics.median([r['wall_s'] for r in tr]), 0)}s" if tr else "")
        body.append(f"| {HARNESS_LABEL[h]} @ {RUNTIME_LABEL[rtm]} | {passed}/{len(rs)} | {f(statistics.median(walls))} "
                    f"| {f(sum(walls), 0)} | {med(tools)} | {med(calls)} | {med(tout)} | {med(tin)} |"
                    + "".join(f" {x} |" for x in per_task))
    fails = [f"- {HARNESS_LABEL[r['harness']]} @ {RUNTIME_LABEL[r['runtime']]}, {r['task']} r{r['rep']}: {r['verdict']}"
             + (f" ({r.get('error_kind') or ''} {str(r.get('error') or '')[:120]})" if r.get("error") and r.get("error_kind") != "cleanup" else "")
             for r in rows if not r["pass"]]
    out = [f"#### {m['model']} (run `{run.name}`, {m['reps']} reps × {len(tasks)} tasks per cell)", "", *head, *body]
    if fails:
        out += ["", "Failed runs:", "", *fails]
    return "\n".join(out)


def main() -> None:
    for arg in sys.argv[1:]:
        run = Path(arg)
        kind = json.loads((run / "manifest.json").read_text(encoding="utf-8"))["kind"]
        print(tier1(run) if kind == "alex-runtimes" else tier2(run))
        print()


if __name__ == "__main__":
    main()
