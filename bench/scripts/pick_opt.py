"""Pick Nekko's optimized launch from the engine sweeps (engine_sweep.py).

For each model, every setting from every build's sweep is scored by the
geometric mean of its three decode speeds (code edit, chat, llama-benchy
prose), among settings that:
- ran without error,
- returned every code edit correctly (see edits_ok),
- keep prompt processing within 10% of the best f16 setting's (drafting does not touch prompt reading, and runs of the same batch settings vary by about that much).
q8_0-cache settings are left out: they change the numbers, not just the speed.

Writes bench/runs/opt.json: per model the winning build, setting, flags, and
the Nekko preset that expresses it (null when no preset can, in which case
`nekko-opt` runs Nekko's engine binary with these flags directly).

Usage: python bench/scripts/pick_opt.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Settings a Nekko preset can express on a CUDA engine (crates/nekko-engine/src/launch.rs):
# no preset is `shipped`; `speculative: false` drops drafting; batches are preset fields.
PRESETS = {
    "shipped": {},
    "b2048": {"speculative": False},
    "nekko-matched": {"speculative": False, "batchSize": 2048, "ubatchSize": 512},
    "plain": {"speculative": False, "batchSize": 2048, "ubatchSize": 512},
    "shipped-ub512": {"batchSize": 2048, "ubatchSize": 512},
}


def main() -> None:
    sweeps = [json.loads(p.read_text(encoding="utf-8")) | {"_dir": p.parent.name}
              for p in sorted(ROOT.glob("runs/*-sweep-*/manifest.json"))]
    sweeps = [m for m in sweeps if m.get("kind") == "engine-sweep"]
    # The plain setting's edit output per model and build, from whichever sweep ran it.
    plain = {(m["model"], m["build"]): [r["chars"] for r in m["configs"]["plain"]["code_edit"]["runs"]]
             for m in sweeps if (m["configs"].get("plain") or {}).get("code_edit")}

    def edits_ok(c: dict, plain_chars: list | None) -> bool:
        """Each edit is the exact rename (sweeps that saved replies check it), or within 0.1% of
        the plain setting's reply length. The second covers two things seen on 2026-12-02:
        verifying several drafted tokens at once rounds differently and can flip a near-tie (a
        token or two), and on edit-3 every setting, plain included, also renamed the companion
        `effective_kv`. A wrong edit would not stay that close to plain."""
        e = c["code_edit"]
        correct = e.get("correct") or [False] * len(e["runs"])
        if plain_chars is None:
            return all(correct)
        return all(ok or abs(r["chars"] - p) <= max(2, p // 1000)
                   for ok, r, p in zip(correct, e["runs"], plain_chars))
    best: dict[str, dict] = {}
    table: dict[str, list] = {}
    for m in sweeps:
        cfgs = m["configs"]
        plain_sha = plain.get((m["model"], m["build"]))
        pps = [c["benchy"]["pp_tps"] for n, c in cfgs.items() if c.get("benchy") and "q8" not in n]
        top_pp = max(pps) if pps else 0
        for name, c in cfgs.items():
            if c.get("error") or not c.get("benchy") or not c.get("code_edit") or not c.get("chat"):
                continue
            speeds = [c["code_edit"]["tg_tps"], c["chat"]["tg_tps"], c["benchy"]["tg_tps"]]
            if not all(speeds):
                continue
            score = math.exp(sum(math.log(s) for s in speeds) / 3)
            ok = ("q8" not in name and edits_ok(c, plain_sha) and c["benchy"]["pp_tps"] >= 0.90 * top_pp)
            row = {"build": m["build"], "config": name, "score": round(score, 1), "edit": speeds[0],
                   "chat": speeds[1], "prose": speeds[2], "pp": c["benchy"]["pp_tps"], "eligible": ok,
                   "flags": c["flags"], "preset": PRESETS.get(name), "sweep": m["_dir"]}
            table.setdefault(m["model"], []).append(row)
            if ok and score > best.get(m["model"], {}).get("score", 0):
                best[m["model"]] = row
    for model, rows in table.items():
        print(f"== {model}")
        for r in sorted(rows, key=lambda r: -r["score"])[:12]:
            print(f"  {r['build']} {r['config']:16} score {r['score']:7.1f}  edit {r['edit']:7.1f}  chat {r['chat']:7.1f}"
                  f"  prose {r['prose']:7.1f}  pp {r['pp']:8.0f}  {'ok' if r['eligible'] else 'excluded'}")
        print(f"  -> {best.get(model, {}).get('build')} {best.get(model, {}).get('config')}")
    (ROOT / "runs" / "opt.json").write_text(json.dumps(best, indent=2), encoding="utf-8")
    print(f"wrote {ROOT / 'runs' / 'opt.json'}")


if __name__ == "__main__":
    main()
