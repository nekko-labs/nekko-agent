"""Prompt sets and approaches: the benchmark's data files.

A prompt set (`bench/prompts/<name>.json`) holds the requests a run sends. An
approach (`bench/approaches/<name>.json`) says which groups of prompts to send
and how to measure them. Both are plain JSON that anyone can add by PR, or load
from a local path or an https URL (a raw GitHub file in a fork, a gist).

Every file is validated against the schema described in bench/README.md before
anything is loaded, and a run records where each file came from and its sha256.
A file fetched from a URL is data only: it cannot make the runner read local files.

Standard library only.
"""

from __future__ import annotations

import hashlib
import json
import re
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

BENCH = Path(__file__).resolve().parents[1]
PROMPTS_DIR = BENCH / "prompts"
APPROACHES_DIR = BENCH / "approaches"
SWEEP = Path(__file__).resolve().parent / "sweep"  # the Rust files the code-edit prompts rename in

PROMPTS_SCHEMA = "nekko-bench/prompts/1"
APPROACH_SCHEMA = "nekko-bench/approach/1"
CHECKS = ("none", "html-complete", "rename")
MAX_BYTES = 1_000_000
MAX_PROMPTS_PER_GROUP = 50
MAX_PROMPT_CHARS = 200_000
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{0,62}$")


class SchemaError(ValueError):
    """A data file that does not follow the schema; the message lists every problem."""


@dataclass
class Prompt:
    text: str
    ref: str | None = None  # the reply a "rename" check expects (the input file with the rename applied)


@dataclass
class Loaded:
    data: dict
    source: str  # the path or URL as given
    origin: str  # "builtin", "local" or "url"
    sha256: str
    bytes: int

    @property
    def remote(self) -> bool:
        return self.origin == "url"

    def info(self) -> dict:
        return {"name": self.data["name"], "source": self.source, "origin": self.origin, "sha256": self.sha256}


def is_url(source: str) -> bool:
    return urllib.parse.urlparse(source).scheme in ("http", "https")


def _fetch(url: str) -> bytes:
    u = urllib.parse.urlparse(url)
    loopback = u.hostname in ("127.0.0.1", "localhost", "::1")
    if u.scheme != "https" and not loopback:
        raise SchemaError(f"{url}: only https URLs are accepted (http is allowed for localhost)")
    req = urllib.request.Request(url, headers={"User-Agent": "nekko-bench"})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read(MAX_BYTES + 1)
    if len(body) > MAX_BYTES:
        raise SchemaError(f"{url}: larger than {MAX_BYTES} bytes")
    return body


def _read(source: str, builtin_dir: Path) -> tuple[bytes, str]:
    """Bytes and origin for a name (builtin), a local path, or an https URL."""
    if is_url(source):
        return _fetch(source), "url"
    p = Path(source)
    if p.is_file():
        origin = "builtin" if p.resolve().parent == builtin_dir.resolve() else "local"
        return p.read_bytes(), origin
    named = builtin_dir / (source if source.endswith(".json") else source + ".json")
    if named.is_file():
        return named.read_bytes(), "builtin"
    raise SchemaError(f"{source}: not a file, a URL or a shipped name in {builtin_dir}")


def _parse(body: bytes, source: str) -> dict:
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise SchemaError(f"{source}: not valid UTF-8 JSON ({e})") from e
    if not isinstance(data, dict):
        raise SchemaError(f"{source}: the top level must be an object")
    return data


def _raise(source: str, problems: list[str]) -> None:
    if problems:
        raise SchemaError(f"{source}: " + "; ".join(problems))


def _is_str(v: object) -> bool:
    return isinstance(v, str) and v.strip() != ""


def validate_prompts(data: dict, remote: bool) -> list[str]:
    p: list[str] = []
    if data.get("schema") != PROMPTS_SCHEMA:
        p.append(f'"schema" must be "{PROMPTS_SCHEMA}"')
    if not (_is_str(data.get("name")) and NAME_RE.match(data["name"])):
        p.append('"name" must be lowercase letters, digits, dots and hyphens')
    for k in ("description", "author"):
        if not _is_str(data.get(k)):
            p.append(f'"{k}" is required')
    groups = data.get("groups")
    if not isinstance(groups, dict) or not groups:
        return p + ['"groups" must be an object with at least one group']
    for gname, g in groups.items():
        where = f'group "{gname}"'
        if not isinstance(g, dict):
            p.append(f"{where} must be an object")
            continue
        kind = g.get("kind", "text")
        if kind == "text":
            if "prompts" in g:
                if not (isinstance(g["prompts"], list) and all(_is_str(x) for x in g["prompts"])):
                    p.append(f'{where}: "prompts" must be a list of non-empty strings')
            elif _is_str(g.get("template")) and "{value}" in g["template"]:
                if not (isinstance(g.get("values"), list) and all(_is_str(x) for x in g["values"])):
                    p.append(f'{where}: "values" must be a list of non-empty strings')
            else:
                p.append(f'{where}: give "prompts", or a "template" containing {{value}} with "values"')
        elif kind == "rename":
            t = g.get("template")
            if not (_is_str(t) and all(x in t for x in ("{from}", "{to}", "{source}"))):
                p.append(f'{where}: "template" must contain {{from}}, {{to}} and {{source}}')
            items = g.get("items")
            if not (isinstance(items, list) and items):
                p.append(f'{where}: "items" must be a non-empty list')
            else:
                for i, it in enumerate(items):
                    ok = isinstance(it, dict) and _is_str(it.get("from")) and _is_str(it.get("to"))
                    has_src = isinstance(it, dict) and (_is_str(it.get("source")) != _is_str(it.get("file")))
                    if not (ok and has_src):
                        p.append(f'{where} item {i}: needs "from", "to" and exactly one of "source" or "file"')
                    elif _is_str(it.get("file")) and remote:
                        p.append(f'{where} item {i}: "file" is only allowed in shipped or local files, use "source"')
                    elif _is_str(it.get("file")) and not (SWEEP / it["file"]).is_file():
                        p.append(f'{where} item {i}: no file {it["file"]} in bench/scripts/sweep')
        else:
            p.append(f'{where}: "kind" must be "text" or "rename"')
    if not p:
        for gname in groups:
            try:
                n = len(expand_group(groups[gname], remote))
            except OSError as e:
                p.append(f'group "{gname}": {e}')
                continue
            if n == 0 or n > MAX_PROMPTS_PER_GROUP:
                p.append(f'group "{gname}": needs 1 to {MAX_PROMPTS_PER_GROUP} prompts, has {n}')
    return p


def validate_approach(data: dict) -> list[str]:
    p: list[str] = []
    if data.get("schema") != APPROACH_SCHEMA:
        p.append(f'"schema" must be "{APPROACH_SCHEMA}"')
    if not (_is_str(data.get("name")) and NAME_RE.match(data["name"])):
        p.append('"name" must be lowercase letters, digits, dots and hyphens')
    for k in ("description", "author"):
        if not _is_str(data.get(k)):
            p.append(f'"{k}" is required')
    sets = data.get("prompt_sets")
    if not (isinstance(sets, list) and sets and all(_is_str(s) for s in sets)):
        p.append('"prompt_sets" must list at least one prompt set (a name, path or URL)')
    s = data.get("sampling", {})
    if not isinstance(s, dict):
        p.append('"sampling" must be an object')
    else:
        if not isinstance(s.get("temperature", 0), (int, float)) or isinstance(s.get("temperature"), bool) \
                or not 0 <= s.get("temperature", 0) <= 2:
            p.append('"sampling.temperature" must be a number from 0 to 2')
        if "seed" in s and not isinstance(s["seed"], int):
            p.append('"sampling.seed" must be an integer')
        if not isinstance(s.get("thinking", False), bool):
            p.append('"sampling.thinking" must be true or false')
    if "warmup" in data and not _is_str(data["warmup"]):
        p.append('"warmup" must be a non-empty string')
    steps = data.get("steps")
    if not (isinstance(steps, list) and steps):
        return p + ['"steps" must be a non-empty list']
    seen = set()
    for i, st in enumerate(steps):
        where = f"step {i}"
        if not isinstance(st, dict):
            p.append(f"{where} must be an object")
            continue
        if not (_is_str(st.get("workload")) and NAME_RE.match(st["workload"])):
            p.append(f'{where}: "workload" must be a short lowercase name')
        else:
            if st["workload"] in seen:
                p.append(f'{where}: workload "{st["workload"]}" is used twice')
            seen.add(st["workload"])
        if not _is_str(st.get("group")):
            p.append(f'{where}: "group" (the prompt group to send) is required')
        mt = st.get("max_tokens")
        if not (isinstance(mt, int) and not isinstance(mt, bool) and 1 <= mt <= 200_000):
            p.append(f'{where}: "max_tokens" must be an integer from 1 to 200000')
        if st.get("check", "none") not in CHECKS:
            p.append(f'{where}: "check" must be one of {", ".join(CHECKS)}')
        t = st.get("temperature")
        if t is not None and (isinstance(t, bool) or not isinstance(t, (int, float)) or not 0 <= t <= 2):
            p.append(f'{where}: "temperature" must be a number from 0 to 2')
    h = data.get("headline")
    if not _is_str(h) or h not in seen:
        p.append('"headline" must name one of the steps\' workloads')
    return p


def load_prompts(source: str) -> Loaded:
    body, origin = _read(source, PROMPTS_DIR)
    data = _parse(body, source)
    _raise(source, validate_prompts(data, origin == "url"))
    return Loaded(data, source, origin, hashlib.sha256(body).hexdigest(), len(body))


def load_approach(source: str) -> Loaded:
    body, origin = _read(source, APPROACHES_DIR)
    data = _parse(body, source)
    _raise(source, validate_approach(data))
    return Loaded(data, source, origin, hashlib.sha256(body).hexdigest(), len(body))


def expand_group(group: dict, remote: bool = False) -> list[Prompt]:
    """The group's prompts, in order."""
    kind = group.get("kind", "text")
    if kind == "text":
        if "prompts" in group:
            return [Prompt(t) for t in group["prompts"]]
        return [Prompt(group["template"].replace("{value}", v)) for v in group["values"]]
    out = []
    for it in group["items"]:
        src = it["source"] if _is_str(it.get("source")) else (SWEEP / it["file"]).read_text(encoding="utf-8")
        text = group["template"].replace("{from}", it["from"]).replace("{to}", it["to"]).replace("{source}", src)
        out.append(Prompt(text, src.replace(it["from"], it["to"]).strip()))
    return out


def rename_correct(prompt: Prompt, reply: str) -> bool:
    """Whether the reply's code block is the input with the rename applied (whitespace at the ends aside)."""
    body = reply
    if "```" in reply:
        body = reply.split("```", 2)[1]
        body = body.split("\n", 1)[1] if "\n" in body else ""
    return prompt.ref is not None and body.strip() == prompt.ref


def html_complete(reply: str) -> bool:
    return reply.lstrip().startswith("```") and "</html>" in reply.lower()


def check_reply(check: str, prompt: Prompt, reply: str) -> bool | None:
    if check == "html-complete":
        return html_complete(reply)
    if check == "rename":
        return rename_correct(prompt, reply)
    return None


def builtin(kind: str) -> list[str]:
    d = PROMPTS_DIR if kind == "prompts" else APPROACHES_DIR
    return sorted(p.stem for p in d.glob("*.json"))
