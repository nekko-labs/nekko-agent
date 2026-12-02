"""Light engine comparison: build-a-website prompts, speed, wall clock and GPU energy.

For each engine (a runtimes.py loader), one model, it sends:
- three "build a single-file landing page" prompts (different products, so no
  run can draft from an earlier identical reply), thinking off, temperature 0;
- Alex Ziskind's fixed concurrency paragraph and two like it (workloads.CHATS).

Per request: time to first token, decode tok/s (client-timed, completion tokens
over first-to-last token), total wall clock, completion tokens, and the GPU's
board power sampled every 100 ms by nvidia-smi: average watts, joules for the
request, joules above the idle baseline, and tokens per joule. GPU board power
only: CPU, RAM and the rest of the system are not measured.

Usage:
  python bench/scripts/website_bench.py --model qwen3.8-27b \
      --engines nekko nekko-dflash2 nekko-opt llama-server basalt
"""

from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
import threading
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import runtimes as rt  # noqa: E402
from workloads import CHATS, NO_THINK  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]

PRODUCTS = [
    "a neighborhood coffee roaster that sells beans online",
    "an indie habit-tracking mobile app",
    "a weekend coding bootcamp for beginners",
]


def website_prompt(product: str) -> str:
    return (f"Build a complete single-page website for {product}. One HTML file with embedded CSS and "
            "JavaScript: a hero section with a call to action, three feature cards, a pricing table with three "
            "tiers, an FAQ accordion that opens and closes, a contact form with client-side validation, and a "
            "footer. Make it responsive. Reply with only the HTML file in one ```html code block.")


class Power:
    """nvidia-smi power.draw every 100 ms in the background, with timestamps."""

    def __init__(self) -> None:
        self.samples: list[tuple[float, float]] = []
        self.proc = subprocess.Popen(
            ["nvidia-smi", "--query-gpu=power.draw", "--format=csv,noheader,nounits", "-lms", "100"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        for line in self.proc.stdout:
            try:
                self.samples.append((time.perf_counter(), float(line.strip())))
            except ValueError:
                pass

    def window(self, t0: float, t1: float) -> dict:
        pts = [(t, w) for t, w in self.samples if t0 <= t <= t1]
        if len(pts) < 2:
            return {"avg_w": None, "joules": None, "samples": len(pts)}
        joules = sum((b[0] - a[0]) * (a[1] + b[1]) / 2 for a, b in zip(pts, pts[1:]))
        return {"avg_w": round(statistics.mean(w for _, w in pts), 1), "joules": round(joules, 1), "samples": len(pts)}

    def stop(self) -> None:
        self.proc.kill()


def gpu_util() -> int:
    p = rt.run(["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"], check=False)
    try:
        return int(p.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        return 100


def wait_idle() -> None:
    """Until nothing else uses the card: under the memory limit and under 10% busy for 30 s in a row."""
    quiet_since = None
    said = 0.0
    while True:
        busy = rt.gpu_used_mib() > rt.GPU_FREE_LIMIT_MIB or gpu_util() > 10
        now = time.time()
        if busy:
            quiet_since = None
            if now - said > 600:
                print(f"waiting: the GPU is in use by something else ({rt.gpu_used_mib()} MiB, {gpu_util()}% busy)",
                      flush=True)
                said = now
        elif quiet_since is None:
            quiet_since = now
        elif now - quiet_since >= 30:
            return
        time.sleep(5)


def stream(ep: rt.Endpoint, prompt: str, max_tokens: int, power: Power) -> dict:
    body = {"model": ep.model_id, "messages": [{"role": "user", "content": prompt}], "max_tokens": max_tokens,
            "temperature": 0, "seed": 1, "stream": True, "stream_options": {"include_usage": True}, **NO_THINK}
    req = urllib.request.Request(f"{ep.base_url}/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    t0 = time.perf_counter()
    first = last = None
    chunks, usage, text, finish = 0, None, "", None
    with urllib.request.urlopen(req, timeout=1800) as r:
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            ev = json.loads(payload)
            usage = ev.get("usage") or usage
            for ch in ev.get("choices") or []:
                finish = ch.get("finish_reason") or finish
                d = ch.get("delta") or {}
                piece = d.get("content") or d.get("reasoning_content") or d.get("reasoning") or ""
                if piece:
                    now = time.perf_counter()
                    first = first or now
                    last = now
                    chunks += 1
                    text += piece
    t1 = time.perf_counter()
    tokens = (usage or {}).get("completion_tokens") or chunks
    pw = power.window(t0, t1)
    return {
        "ttft_s": round(first - t0, 3) if first else None,
        "decode_tps": round((tokens - 1) / (last - first), 1) if first and last and last > first else None,
        "wall_s": round(t1 - t0, 2),
        "tokens": tokens,
        "avg_w": pw["avg_w"], "joules": pw["joules"],
        "tokens_per_joule": round(tokens / pw["joules"], 3) if pw["joules"] else None,
        "starts_with_code": text.lstrip().startswith("```"),
        "html_closed": "</html>" in text.lower(),
        "chars": len(text),
        "finish": finish,
        "text": text,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, choices=list(rt.MODELS))
    ap.add_argument("--engines", nargs="+", required=True)
    ap.add_argument("--name", default="")
    args = ap.parse_args()

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = ROOT / "runs" / f"{stamp}-website{('-' + args.name) if args.name else ''}-{args.model}"
    out.mkdir(parents=True)
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    manifest = {"kind": "website", "started": stamp, "model": args.model, "weights": str(rt.MODELS[args.model]["file"]),
                "ctx": rt.CTX, "prompts": [website_prompt(p) for p in PRODUCTS], "chats": CHATS,
                "power": "GPU board power (nvidia-smi power.draw, 100 ms); CPU and system not measured",
                "gpu": rt.run(["nvidia-smi", "--query-gpu=name,driver_version,power.limit",
                               "--format=csv,noheader"], check=False).stdout.strip(),
                "scripts": {"commit": commit}, "engines": {}}
    raw = open(out / "raw.jsonl", "w", encoding="utf-8")
    power = Power()
    try:
        for name in args.engines:
            print(f"== {name}: loading {args.model}", flush=True)
            rec: dict = {}
            try:
                rt.unload_everything()
                wait_idle()
                t = time.perf_counter()
                time.sleep(10)
                rec["idle_w"] = power.window(t, time.perf_counter())["avg_w"]
                ep, state = rt.exclusive(name, args.model)
                rec.update({"endpoint": ep.__dict__, "state": state})
                stream(ep, "Say hi.", 8, power)  # warmup, unlike any measured prompt
                runs = []
                for i, product in enumerate(PRODUCTS):
                    # A full site runs about 12,000 tokens (Qwen3.8-27B, 2026-12-02); 8192 cut every one short.
                    r = stream(ep, website_prompt(product), 20000, power) | {"workload": "website", "i": i}
                    runs.append(r)
                for i, chat in enumerate(CHATS):
                    r = stream(ep, chat, 128, power) | {"workload": "chat", "i": i}
                    runs.append(r)
                (out / f"replies-{name}.json").write_text(
                    json.dumps([{"workload": r["workload"], "i": r["i"], "text": r.pop("text")} for r in runs], indent=1),
                    encoding="utf-8")
                for r in runs:
                    if r["joules"] is not None and rec["idle_w"]:
                        r["joules_above_idle"] = round(r["joules"] - rec["idle_w"] * r["wall_s"], 1)
                    raw.write(json.dumps({"engine": name, **r}) + "\n")
                    raw.flush()
                web = [r for r in runs if r["workload"] == "website"]
                med = lambda k, rows: statistics.median([r[k] for r in rows if r.get(k) is not None]) if any(
                    r.get(k) is not None for r in rows) else None
                rec["website"] = {k: med(k, web) for k in ("decode_tps", "ttft_s", "wall_s", "tokens", "avg_w",
                                                            "joules", "joules_above_idle", "tokens_per_joule")}
                rec["website"]["all_code"] = all(r["starts_with_code"] and r["html_closed"] for r in web)
                rec["chat"] = {k: med(k, [r for r in runs if r["workload"] == "chat"])
                               for k in ("decode_tps", "ttft_s", "avg_w", "tokens_per_joule")}
            except Exception as e:  # noqa: BLE001 - record it and go on to the next engine
                rec["error"] = f"{type(e).__name__}: {e}"
            manifest["engines"][name] = rec
            (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            print("   " + json.dumps({k: rec.get(k) for k in ("idle_w", "website", "chat", "error")}), flush=True)
    finally:
        rt.unload_everything()
        power.stop()
    manifest["finished"] = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
