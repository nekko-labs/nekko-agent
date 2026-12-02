"""Bar charts for the head-to-head article, built from run folders (never from
typed numbers). Single-series horizontal bars styled by the site's .chart-*
CSS, a title per row for hover, values printed at the bar ends. Prints MDX to
stdout.

Only string attributes: the site compiles MDX without JavaScript expressions,
so style={{...}} would be dropped. Each bar is a one-rect SVG stretched across
its track, its length a plain width attribute.

python bench/scripts/article_charts.py tier1 <run> tg128|pp2048 "<caption>"
python bench/scripts/article_charts.py tier2 <run> [<run> ...] median|pass "<caption>"
"""
from __future__ import annotations

import json
import statistics
import sys
from html import escape
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from head_to_head_report import HARNESS_LABEL, RUNTIME_LABEL  # noqa: E402


def bars(rows: list[tuple[str, float, str]], unit: str, caption: str) -> str:
    top = max(v for _, v, _ in rows) or 1
    out = ['<figure className="chart">', f'<div className="chart-rows" role="img" aria-label="{escape(caption)}">']
    for label, v, shown in rows:
        pct = max(0.5, round(100 * v / top, 1))
        out += [
            f'<div className="chart-row" title="{escape(label)}: {escape(shown)} {escape(unit)}">',
            f'<span className="chart-label">{escape(label)}</span>',
            '<span className="chart-track"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">'
            f'<rect width="{pct}" height="10" /></svg></span>',
            f'<span className="chart-value">{escape(shown)}</span>',
            "</div>",
        ]
    out += ["</div>", f"<figcaption>{escape(caption)}</figcaption>", "</figure>"]
    return "\n".join(out)


def tier1(run: Path, metric: str) -> list[tuple[str, float, str]]:
    m = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
    rows = []
    for name, r in m["runtimes"].items():
        b = {(x["pp"], x["tg"]): x for x in r.get("llama_benchy") or []}
        if metric == "tg128":
            v = b[(2048, 128)]["tg_tps"]
            rows.append((RUNTIME_LABEL.get(name, name), v, f"{v:,.1f}"))
        else:
            v = b[(2048, 32)]["pp_tps"]
            rows.append((RUNTIME_LABEL.get(name, name), v, f"{v:,.0f}"))
    return sorted(rows, key=lambda x: -x[1])


def tier2(runs: list[Path], metric: str) -> list[tuple[str, float, str]]:
    cells: dict[tuple[str, str], list[dict]] = {}
    order: list[tuple[str, str]] = []
    for run in runs:
        m = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
        for c in m["cells"]:
            k = tuple(c.split("@"))
            if k not in order:
                order.append(k)
        for line in (run / "raw.jsonl").read_text(encoding="utf-8").splitlines():
            if line.strip():
                r = json.loads(line)
                cells.setdefault((r["harness"], r["runtime"]), []).append(r)
    rows = []
    for k in order:
        rs = cells.get(k, [])
        if not rs:
            continue
        label = f"{HARNESS_LABEL[k[0]]} @ {RUNTIME_LABEL[k[1]]}".replace(" (4-bit safetensors)", "")
        if metric == "median":
            v = statistics.median(r["wall_s"] for r in rs)
            rows.append((label, v, f"{v:.1f}"))
        else:
            v = sum(r["pass"] for r in rs)
            rows.append((label, v, f"{v}/{len(rs)}"))
    return sorted(rows, key=lambda x: x[1] if metric == "median" else -x[1])


def main() -> None:
    kind = sys.argv[1]
    if kind == "tier1":
        run, metric, caption = Path(sys.argv[2]), sys.argv[3], sys.argv[4]
        print(bars(tier1(run, metric), "tokens/s", caption))
    else:
        *runs, metric, caption = sys.argv[2:]
        unit = "s median per task" if metric == "median" else "tasks passed"
        print(bars(tier2([Path(r) for r in runs], metric), unit, caption))


if __name__ == "__main__":
    main()
