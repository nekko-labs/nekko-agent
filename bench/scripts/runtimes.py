"""Start, load and unload the local runtimes compared in the head-to-head
benchmarks (runtime_bench.py, agent_bench.py), one at a time.

Every runtime serves the same GGUF file. Only one runtime may hold a model at a
time: `exclusive(runtime, model)` unloads everything everywhere, then loads the
model on the one runtime asked for, and returns its OpenAI-compatible endpoint.

Standard library only. Windows-first (the RTX 5090 box), but nothing here is
Windows-only except the executable paths, which can be overridden by env vars.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

HOME = Path.home()
CTX = 65536  # every runtime gets the same context window

# The models measured. `file` is the single GGUF every runtime serves.
MODELS = {
    "qwen3.8-27b": {
        "file": HOME / ".lmstudio/models/lmstudio-community/Qwen3.8-27B-GGUF/Qwen3.8-27B-Q4_K_M.gguf",
        "nekko": "lmstudio/lmstudio-community/Qwen3.8-27B-GGUF/Qwen3.8-27B-Q4_K_M",
        "ollama": "bench-qwen3.8-27b-q4km",
        # `lms load` refuses the "@q4_k_m" variant form; the bare key loads the
        # selected variant, which load_lmstudio() checks is this file.
        "lmstudio_key": "qwen/qwen3.8-27b",
        "tokenizer": "Qwen/Qwen3.8-27B",
    },
    "gemma-4-e4b": {
        "file": HOME / ".lmstudio/models/lmstudio-community/gemma-4-E4B-it-GGUF/gemma-4-E4B-it-Q4_K_M.gguf",
        "nekko": "lmstudio/lmstudio-community/gemma-4-E4B-it-GGUF/gemma-4-E4B-it-Q4_K_M",
        "ollama": "bench-gemma4-e4b-q4km",
        "lmstudio_key": "google/gemma-4-e4b",
        "tokenizer": "unsloth/gemma-4-E4B-it",
    },
}
LMSTUDIO_PORT = 1338  # the port Nekko Agent's LM Studio provider is configured for
LLAMA_SERVER_PORT = 8090
NEKKO_ENGINE_DIR = Path(os.environ.get("NEKKO_ENGINE_DIR", HOME / ".nekko/nekko-agent/engine/win-x64-cuda"))
OLLAMA_EXE = os.environ.get("OLLAMA_EXE", str(HOME / "AppData/Local/Programs/Ollama/ollama.exe"))


@dataclass
class Endpoint:
    runtime: str
    base_url: str  # OpenAI-compatible, ends in /v1
    model_id: str  # the name to send as `model`
    nekko_provider: str  # Nekko Agent provider id for this runtime


def which(name: str) -> str:
    path = shutil.which(name)
    if not path:
        raise SystemExit(f"{name} not found on PATH")
    return path


def run(cmd: list[str], timeout: float = 900, check: bool = True) -> subprocess.CompletedProcess:
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if check and p.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd)} -> {p.returncode}\n{p.stdout[-2000:]}\n{p.stderr[-2000:]}")
    return p


def http_json(url: str, body: dict | None = None, timeout: float = 30) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def up(url: str) -> bool:
    try:
        urllib.request.urlopen(url, timeout=3).read()
        return True
    except (urllib.error.URLError, OSError):
        return False


def gpu_used_mib() -> int:
    out = run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"]).stdout
    return int(out.strip().splitlines()[0])


def gpu_processes() -> list[str]:
    out = run(["nvidia-smi", "--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader"], check=False).stdout
    return [line.strip() for line in out.splitlines() if line.strip()]


# --- per-runtime control ---------------------------------------------------


_NEKKO_ENV: dict | None = None


def nekko_env() -> dict:
    """Environment that pins every `nekko-agent` call to the running app.

    Without NEKKO_URL/NEKKO_TOKEN the CLI trusts cli-link.json, and when it
    judges the app gone it starts a private nekkod on the same data directory,
    which then overwrites cli-link.json with its own (soon dead) pid and token:
    every later call goes private too (seen 2026-12-01, 0.10.1004). Pinning the
    target means a lost app fails loudly instead."""
    global _NEKKO_ENV
    if _NEKKO_ENV is None:
        link = json.loads((HOME / ".nekko/nekko-agent/cli-link.json").read_text(encoding="utf-8"))
        req = urllib.request.Request(f"{link['url']}/api/workspace:list", data=b'{"args":[]}',
                                     headers={"Content-Type": "application/json",
                                              "Authorization": f"Bearer {link['token']}"})
        try:
            urllib.request.urlopen(req, timeout=10).read()
        except (urllib.error.URLError, OSError) as e:
            raise SystemExit(f"cli-link.json does not reach the Nekko Agent app ({e}). "
                             "Restart the app, or re-save its server settings, so it republishes the link.")
        _NEKKO_ENV = {**os.environ, "NEKKO_URL": link["url"], "NEKKO_TOKEN": link["token"]}
    return _NEKKO_ENV


def nekko(*args: str, timeout: float = 900, check: bool = True) -> subprocess.CompletedProcess:
    p = subprocess.run([which("nekko-agent"), *args], capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=timeout, env=nekko_env())
    if check and p.returncode != 0:
        raise RuntimeError(f"nekko-agent {' '.join(args)} -> {p.returncode}\n{p.stdout[-2000:]}\n{p.stderr[-2000:]}")
    return p


def nekko_unload_all() -> None:
    try:
        nekko_env()
    except SystemExit as e:  # runs that never touch the Nekko engine can go on; GPU memory is recorded
        print(f"warning: skipping Nekko unload: {e}", flush=True)
        return
    for m in MODELS.values():
        nekko("local", "unload", m["nekko"], check=False, timeout=120)


def ollama_unload_all() -> None:
    if not up("http://127.0.0.1:11434/api/version"):
        return
    for m in MODELS.values():
        run([OLLAMA_EXE, "stop", m["ollama"]], check=False, timeout=120)


def lmstudio_unload_all() -> None:
    run([which("lms"), "unload", "--all"], check=False, timeout=120)


def llama_server_stop() -> None:
    # Only the reference server this module starts (its port is unique).
    run(["powershell", "-NoProfile", "-Command",
         f"Get-NetTCPConnection -State Listen -LocalPort {LLAMA_SERVER_PORT} -ErrorAction SilentlyContinue | "
         "ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"], check=False)


def unload_everything() -> None:
    nekko_unload_all()
    ollama_unload_all()
    lmstudio_unload_all()
    llama_server_stop()
    time.sleep(3)


def load_nekko(model: str) -> Endpoint:
    m = MODELS[model]
    nekko("local", "load", m["nekko"], "--ctx", str(CTX), "--ttl", "14400", timeout=900)
    return Endpoint("nekko", "http://127.0.0.1:11500/v1", m["nekko"], "nekko-engine")


def load_ollama(model: str) -> Endpoint:
    if not up("http://127.0.0.1:11434/api/version"):
        raise RuntimeError("Ollama is not serving on :11434 (start `ollama serve`)")
    m = MODELS[model]
    # An empty generate loads the model; keep it resident for the whole run.
    http_json("http://127.0.0.1:11434/api/generate", {"model": m["ollama"], "keep_alive": "4h"}, timeout=900)
    return Endpoint("ollama", "http://127.0.0.1:11434/v1", m["ollama"], "ollama-local")


def load_lmstudio(model: str) -> Endpoint:
    lms = which("lms")
    if not up(f"http://127.0.0.1:{LMSTUDIO_PORT}/v1/models"):
        run([lms, "server", "start", "--port", str(LMSTUDIO_PORT)], timeout=120)
    m = MODELS[model]
    ident = m["ollama"]  # same short name as Ollama, for readability
    run([lms, "load", m["lmstudio_key"], "-c", str(CTX), "--gpu", "max", "--parallel", "1",
         "--identifier", ident, "-y"], timeout=900)
    loaded = run([lms, "ps", "--json"]).stdout
    (Path(os.environ.get("TEMP", ".")) / f"bench-lms-ps-{model}.json").write_text(loaded, encoding="utf-8")
    if Path(m["file"]).name.lower() not in loaded.lower():
        print(f"warning: `lms ps` does not name {Path(m['file']).name}; check bench-lms-ps-{model}.json", flush=True)
    return Endpoint("lmstudio", f"http://127.0.0.1:{LMSTUDIO_PORT}/v1", ident, "lmstudio-x")


def load_llama_server(model: str, extra: tuple[str, ...] = ()) -> Endpoint:
    m = MODELS[model]
    exe = NEKKO_ENGINE_DIR / "llama-server.exe"
    log = open(Path(os.environ.get("TEMP", ".")) / "bench-llama-server.log", "w")
    proc = subprocess.Popen([str(exe), "--model", str(m["file"]), "--alias", m["ollama"], "--host", "127.0.0.1",
                             "--port", str(LLAMA_SERVER_PORT), "--ctx-size", str(CTX), "--n-gpu-layers", "999",
                             "--parallel", "1", "--jinja", *extra], stdout=log, stderr=subprocess.STDOUT,
                            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    deadline = time.time() + 300
    while not up(f"http://127.0.0.1:{LLAMA_SERVER_PORT}/health"):
        if proc.poll() is not None:
            raise RuntimeError(f"llama-server exited ({proc.returncode}); see {log.name}")
        if time.time() > deadline:
            raise RuntimeError("llama-server did not become healthy")
        time.sleep(1)
    return Endpoint("llama-server", f"http://127.0.0.1:{LLAMA_SERVER_PORT}/v1", m["ollama"], "")


def load_llama_server_mtp(model: str) -> Endpoint:
    """What-if: the Nekko engine's own llama.cpp build with the model's built-in
    MTP head as the draft (`--spec-type draft-mtp`), which LM Studio turns on by
    itself for Qwen3.8. The Nekko engine launches with `--spec-default` instead."""
    ep = load_llama_server(model, ("--spec-type", "draft-mtp"))
    ep.runtime = "llama-server-mtp"
    return ep


LOADERS = {"nekko": load_nekko, "ollama": load_ollama, "lmstudio": load_lmstudio, "llama-server": load_llama_server,
           "llama-server-mtp": load_llama_server_mtp}


def exclusive(runtime: str, model: str) -> tuple[Endpoint, dict]:
    """Unload everything, load `model` on `runtime` only. Returns the endpoint
    and a state record (GPU memory before/after, GPU processes)."""
    unload_everything()
    before = gpu_used_mib()
    t0 = time.time()
    ep = LOADERS[runtime](model)
    load_s = time.time() - t0
    # One tiny request so the first measured request is not a cold load.
    http_json(f"{ep.base_url}/chat/completions",
              {"model": ep.model_id, "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1}, timeout=900)
    state = {"gpu_used_mib_before_load": before, "gpu_used_mib_after_load": gpu_used_mib(),
             "gpu_processes": gpu_processes(), "load_seconds": round(load_s, 1)}
    return ep, state


def runtime_versions() -> dict:
    v: dict[str, str] = {}
    v["nekko-agent"] = run([which("nekko-agent"), "--version"], check=False).stdout.strip()
    v["nekko-engine"] = "llama.cpp " + json.loads((HOME / ".nekko/nekko-agent/machine-profile.json").read_text())["engine"]["version"]
    v["ollama"] = run([OLLAMA_EXE, "--version"], check=False).stdout.strip().splitlines()[-1] if Path(OLLAMA_EXE).exists() else ""
    v["lmstudio-lms"] = run([which("lms"), "version"], check=False).stdout.strip().splitlines()[0]
    v["openclaw"] = run([which("openclaw"), "--version"], check=False).stdout.strip()
    return v
