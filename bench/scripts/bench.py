"""The official Nekko benchmark: one entry point.

Pick an approach (what to send and how to measure it), a prompt set (the
requests), engines and a model:

  python bench/scripts/bench.py --approach website --engines nekko,nekko-dflash2,llama-server,basalt \
      --model qwen3.8-27b
  python bench/scripts/bench.py --list
  python bench/scripts/bench.py --approach website --engines nekko --model qwen3.8-27b --dry-run

`--approach` and `--prompts` take a shipped name (bench/approaches, bench/prompts),
a local path, or an https URL. The run folder's manifest records where each file
came from and its sha256. Details: bench/README.md.

Per request: time to first token, decode tok/s (client-timed), wall clock,
completion tokens, and GPU board power sampled every 100 ms (nvidia-smi): average
watts, joules, joules above idle, tokens per joule. CPU and the rest of the
system are not measured.
"""

from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import promptsets as ps  # noqa: E402
import runtimes as rt  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
NO_THINK_EXTRA = {"chat_template_kwargs": {"enable_thinking": False}, "think": False}
# Ollama and LM Studio ignore the switches above; both take reasoning_effort.
NO_THINK_EFFORT = {"reasoning_effort": "none"}


class PlanError(ValueError):
    pass


def split(values: list[str] | None) -> list[str]:
    return [x for v in values or [] for x in v.split(",") if x]


def build_plan(args: argparse.Namespace) -> dict:
    """Resolve the approach and prompt sets and check every rule that does not need the GPU."""
    ap = ps.load_approach(args.approach)
    given = [ps.load_prompts(s) for s in split(args.prompts)]
    given_groups = {g for s in given for g in s.data["groups"]}
    # Prompt sets given on the command line replace the approach's own for the groups they hold;
    # the approach's sets fill in every group the given ones do not have.
    sets = list(given)
    for src in ap.data["prompt_sets"]:
        d = ps.load_prompts(src)
        if set(d.data["groups"]) - given_groups:
            sets.append(d)
    groups: dict[str, tuple[list[ps.Prompt], str]] = {}
    for s in sets:
        for gname, g in s.data["groups"].items():
            if gname in given_groups and s not in given:
                continue
            if gname in groups:
                raise PlanError(f'group "{gname}" is in two prompt sets ({groups[gname][1]} and {s.data["name"]})')
            groups[gname] = (ps.expand_group(g, s.remote), s.data["name"])
    sampling = {"temperature": 0, "seed": 1, "thinking": False} | ap.data.get("sampling", {})
    steps = []
    for st in ap.data["steps"]:
        if st["group"] not in groups:
            raise PlanError(f'approach "{ap.data["name"]}" needs a prompt group "{st["group"]}"; '
                            f'the prompt sets given have: {", ".join(groups)}')
        steps.append({"workload": st["workload"], "group": st["group"], "prompts": groups[st["group"]][0],
                      "max_tokens": st["max_tokens"], "check": st.get("check", "none"),
                      "temperature": st.get("temperature", sampling["temperature"])})
    rules = ap.data.get("rules", {})
    warmup = ap.data.get("warmup", "Say hi.")
    if rules.get("distinct_prompts", True):
        texts = [p.text for st in steps for p in st["prompts"]] + [warmup]
        dup = {t for t in texts if texts.count(t) > 1}
        if dup:
            raise PlanError("a measured run must not send the same prompt twice (an n-gram drafter remembers "
                            f"earlier replies); repeated: {sorted(dup)[0][:80]!r}")
    engines = split(args.engines)
    bad = [e for e in engines if e not in rt.LOADERS]
    if bad:
        raise PlanError(f'unknown engine(s) {", ".join(bad)}; known: {", ".join(rt.LOADERS)}')
    if args.model not in rt.MODELS:
        raise PlanError(f'unknown model "{args.model}"; known: {", ".join(rt.MODELS)}')
    return {"approach": ap, "sets": sets, "steps": steps, "sampling": sampling, "warmup": warmup,
            "engines": engines, "model": args.model, "headline": ap.data["headline"], "rules": rules}


def describe(plan: dict) -> str:
    ap = plan["approach"]
    lines = [f'approach   {ap.data["name"]}  [{ap.origin}] sha256 {ap.sha256[:12]}', f'           {ap.data["description"]}']
    for s in plan["sets"]:
        lines.append(f'prompts    {s.data["name"]}  [{s.origin}] sha256 {s.sha256[:12]}  by {s.data["author"]}')
    w = rt.MODELS[plan["model"]]["file"]
    lines.append(f'model      {plan["model"]}  ({w}{"" if Path(w).exists() else "  MISSING"})')
    lines.append(f'engines    {", ".join(plan["engines"]) or "(none)"}')
    sp = plan["sampling"]
    lines.append(f'sampling   temperature {sp["temperature"]}, seed {sp["seed"]}, thinking {"on" if sp["thinking"] else "off"}')
    lines.append(f'warmup     {plan["warmup"]!r} (8 tokens, not measured)')
    for st in plan["steps"]:
        head = "  <- headline" if st["workload"] == plan["headline"] else ""
        lines.append(f'step       {st["workload"]}: {len(st["prompts"])} distinct prompts from group "{st["group"]}", '
                     f'cap {st["max_tokens"]} tokens, temperature {st["temperature"]}, check {st["check"]}{head}')
        for p in st["prompts"]:
            lines.append("             - " + p.text.replace("\n", " ")[:90] + ("..." if len(p.text) > 90 else ""))
    lines.append("measures   per request: ttft, decode tok/s, wall clock, tokens, GPU avg W, joules, joules above idle, tokens per joule")
    lines.append("rules      " + (", ".join(k.replace("_", " ") for k, v in plan["rules"].items() if v) or "none")
                 + "; each engine is unloaded, loaded alone and given the GPU idle for 30 s first")
    return "\n".join(lines)


def do_list() -> None:
    print("approaches (bench/approaches/):")
    for n in ps.builtin("approaches"):
        a = ps.load_approach(n)
        print(f'  {n:<12} sets: {", ".join(a.data["prompt_sets"])}\n               {a.data["description"]}')
    print("\nprompt sets (bench/prompts/):")
    for n in ps.builtin("prompts"):
        s = ps.load_prompts(n)
        g = ", ".join(f'{k} ({len(ps.expand_group(v, False))})' for k, v in s.data["groups"].items())
        print(f'  {n:<18} groups: {g}\n                     {s.data["description"]}')
    print(f'\nengines: {", ".join(rt.LOADERS)}')
    print(f'models:  {", ".join(rt.MODELS)}')
    print("\nA name, a local path or an https URL works for --approach and --prompts.")


def summarize(rows: list[dict], idle_w: float | None) -> dict:
    """One engine, one step: medians for speed, sums for the whole step, per 10k tokens."""
    med = lambda k: (statistics.median([r[k] for r in rows if r.get(k) is not None])  # noqa: E731
                     if any(r.get(k) is not None for r in rows) else None)
    tokens = sum(r["tokens"] for r in rows)
    wall = sum(r["wall_s"] for r in rows)
    joules = sum(r["joules"] for r in rows) if all(r.get("joules") is not None for r in rows) else None
    out = {"decode_tps": med("decode_tps"), "ttft_s": med("ttft_s"), "tokens": tokens, "wall_s": round(wall, 1),
           "joules": round(joules, 1) if joules is not None else None,
           "avg_w": round(joules / wall, 1) if joules is not None and wall else None,
           "tokens_per_joule": round(tokens / joules, 3) if joules else None,
           "s_per_10k_tokens": round(wall / tokens * 10000, 1) if tokens else None,
           "kj_per_10k_tokens": round(joules / tokens * 10 , 1) if joules and tokens else None,
           "checked": [r["ok"] for r in rows if r.get("ok") is not None]}
    out["ok"] = (f'{sum(out["checked"])}/{len(out["checked"])}' if out["checked"] else "n/a")
    out.pop("checked")
    return out


def table(plan: dict, results: dict) -> str:
    out = []
    for st in plan["steps"]:
        n = len(st["prompts"])
        out.append(f'\n{st["workload"]} ({n} prompts, cap {st["max_tokens"]} tokens)\n')
        out.append(f"| Engine | tok/s | {n} prompts wall | GPU energy | tokens/J | s / 10k tok | kJ / 10k tok | avg W | ok |")
        out.append("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |")
        for eng, rec in results.items():
            s = (rec.get("summary") or {}).get(st["workload"])
            if not s:
                out.append(f'| {eng} | failed: {rec.get("error", "no result")} |||||||| ')
                continue
            f = lambda v, fmt="{}": "n/a" if v is None else fmt.format(v)  # noqa: E731
            out.append(f'| {eng} | {f(s["decode_tps"], "{:.0f}")} | {s["wall_s"]:.0f} s | '
                       f'{f(s["joules"] and s["joules"] / 1000, "{:.0f}")} kJ | {f(s["tokens_per_joule"])} | '
                       f'{f(s["s_per_10k_tokens"], "{:.0f}")} | {f(s["kj_per_10k_tokens"])} | {f(s["avg_w"], "{:.0f}")} | {s["ok"]} |')
    return "\n".join(out)


def run(plan: dict, name: str) -> Path:
    import website_bench as wb  # the streaming client and the power sampler

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    approach = plan["approach"].data["name"]
    out = ROOT / "runs" / f"{stamp}-{approach}{('-' + name) if name else ''}-{plan['model']}"
    out.mkdir(parents=True)
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    sampling = plan["sampling"]
    manifest = {
        "kind": approach, "started": stamp, "model": plan["model"], "weights": str(rt.MODELS[plan["model"]]["file"]),
        "ctx": rt.CTX, "approach": plan["approach"].info(), "prompt_sets": [s.info() for s in plan["sets"]],
        "sampling": sampling, "warmup": plan["warmup"], "rules": plan["rules"],
        "steps": [{"workload": s["workload"], "group": s["group"], "max_tokens": s["max_tokens"], "check": s["check"],
                   "temperature": s["temperature"], "prompts": [p.text for p in s["prompts"]]} for s in plan["steps"]],
        "power": "GPU board power (nvidia-smi power.draw, 100 ms); CPU and system not measured",
        "gpu": rt.run(["nvidia-smi", "--query-gpu=name,driver_version,power.limit", "--format=csv,noheader"],
                      check=False).stdout.strip(),
        "scripts": {"commit": commit}, "engines": {}}
    raw = open(out / "raw.jsonl", "w", encoding="utf-8")
    power = wb.Power()
    results: dict = {}
    try:
        for eng in plan["engines"]:
            print(f'== {eng}: loading {plan["model"]}', flush=True)
            rec: dict = {}
            try:
                rt.unload_everything()
                wb.wait_idle()
                t = time.perf_counter()
                time.sleep(10)
                rec["idle_w"] = power.window(t, time.perf_counter())["avg_w"]
                ep, state = rt.exclusive(eng, plan["model"])
                rec.update({"endpoint": ep.__dict__, "state": state})
                extra = {}
                if not sampling["thinking"]:
                    extra = NO_THINK_EXTRA | (NO_THINK_EFFORT if eng in ("ollama", "lmstudio") else {})
                wb.stream(ep, plan["warmup"], 8, power, extra=extra)
                runs = []
                for st in plan["steps"]:
                    for i, p in enumerate(st["prompts"]):
                        r = wb.stream(ep, p.text, st["max_tokens"], power, temperature=st["temperature"],
                                      seed=sampling["seed"], extra=extra)
                        r |= {"workload": st["workload"], "i": i, "ok": ps.check_reply(st["check"], p, r["text"])}
                        runs.append(r)
                (out / f"replies-{eng}.json").write_text(
                    json.dumps([{"workload": r["workload"], "i": r["i"], "text": r.pop("text")} for r in runs],
                               indent=1), encoding="utf-8")
                for r in runs:
                    if r["joules"] is not None and rec["idle_w"]:
                        r["joules_above_idle"] = round(r["joules"] - rec["idle_w"] * r["wall_s"], 1)
                    raw.write(json.dumps({"engine": eng, **r}) + "\n")
                    raw.flush()
                rec["summary"] = {st["workload"]: summarize([r for r in runs if r["workload"] == st["workload"]],
                                                            rec["idle_w"]) for st in plan["steps"]}
            except Exception as e:  # noqa: BLE001 - record it and go on to the next engine
                rec["error"] = f"{type(e).__name__}: {e}"
            manifest["engines"][eng] = rec
            results[eng] = rec
            (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            print("   " + json.dumps({k: rec.get(k) for k in ("idle_w", "summary", "error")}), flush=True)
    finally:
        rt.unload_everything()
        power.stop()
    manifest["finished"] = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    md = table(plan, results)
    (out / "results.md").write_text(md.lstrip() + "\n", encoding="utf-8")
    print(md)
    print(f"\nwrote {out}")
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="The official Nekko benchmark.")
    ap.add_argument("--approach", default="website", help="shipped name, local path or https URL (default: website)")
    ap.add_argument("--prompts", action="append", help="prompt set(s): name, path or URL; comma separated or repeated. "
                    "Default: the approach's own")
    ap.add_argument("--engines", nargs="+", help="engines to compare, comma or space separated")
    ap.add_argument("--model", help="model key (see --list)")
    ap.add_argument("--name", default="", help="label added to the run folder name")
    ap.add_argument("--list", action="store_true", help="list approaches, prompt sets, engines and models")
    ap.add_argument("--dry-run", action="store_true", help="print the plan; load nothing and use no GPU")
    args = ap.parse_args()
    try:
        if args.list:
            do_list()
            return 0
        if not (args.engines and args.model):
            ap.error("--engines and --model are required (see --list)")
        plan = build_plan(args)
    except (ps.SchemaError, PlanError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    print(describe(plan))
    if args.dry_run:
        print("\n(dry run: nothing was loaded)")
        return 0
    print()
    run(plan, args.name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
