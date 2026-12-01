"""Inline-SVG bar charts for the head-to-head article, built from run folders
(never from typed numbers). Single-series horizontal bars in the page's own
tokens (var(--accent) marks, var(--fg)/var(--muted) text), a <title> per bar
for hover, values printed at the bar ends. Prints MDX to stdout.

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

W, LABEL_W, ROW, PAD, BAR_H = 680, 260, 34, 8, 18


def bars(rows: list[tuple[str, float, str]], unit: str, caption: str) -> str:
    top = max(v for _, v, _ in rows) or 1
    span = W - LABEL_W - 90
    h = PAD * 2 + ROW * len(rows)
    out = [f'<figure className="chart">',
           f'<svg viewBox="0 0 {W} {h}" role="img" aria-label="{escape(caption)}" '
           f'style={{{{width: "100%", height: "auto", fontFamily: "inherit"}}}}>']
    for i, (label, v, shown) in enumerate(rows):
        y = PAD + i * ROW
        bw = round(max(2.0, span * v / top), 1)
        cy = y + ROW / 2
        x0 = LABEL_W
        # 4px rounded data end, square at the baseline
        r = min(4, bw / 2)
        path = (f"M{x0},{cy - BAR_H / 2} H{x0 + bw - r} Q{x0 + bw},{cy - BAR_H / 2} {x0 + bw},{cy - BAR_H / 2 + r} "
                f"V{cy + BAR_H / 2 - r} Q{x0 + bw},{cy + BAR_H / 2} {x0 + bw - r},{cy + BAR_H / 2} H{x0} Z")
        out += [
            f'<text x="{LABEL_W - 12}" y="{cy}" textAnchor="end" dominantBaseline="middle" '
            f'style={{{{fill: "var(--fg)", fontSize: "13px"}}}}>{escape(label)}</text>',
            f'<path d="{path}" style={{{{fill: "var(--accent)"}}}}><title>{escape(label)}: {escape(shown)} {escape(unit)}</title></path>',
            f'<text x="{x0 + bw + 8}" y="{cy}" dominantBaseline="middle" '
            f'style={{{{fill: "var(--muted)", fontSize: "13px", fontVariantNumeric: "tabular-nums"}}}}>{escape(shown)}</text>',
        ]
    out += [f'<line x1="{LABEL_W}" y1="{PAD}" x2="{LABEL_W}" y2="{h - PAD}" style={{{{stroke: "var(--border)"}}}} />',
            "</svg>", f"<figcaption>{escape(caption)}</figcaption>", "</figure>"]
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
