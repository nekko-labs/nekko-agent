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
        # vLLM cannot serve this GGUF (qwen35), so it runs the closest 4-bit
        # safetensors build: AWQ INT4 of the same base model. Not the same bytes.
        "vllm": "cyankiwi/Qwen3.8-27B-AWQ-INT4",
        # vLLM's default 256 sequences need more hybrid-attention state than fits
        # beside 64K of context on 32 GB; every test here sends one request at a time.
        "vllm_args": ["--tool-call-parser", "qwen3_coder", "--reasoning-parser", "qwen3", "--max-num-seqs", "16"],
        # Drafting (engine_sweep.py): the GGUF carries one MTP layer; z-lab's DFlash 2
        # block drafter is a separate file.
        "mtp_in_gguf": True,
        "draft_file": "Qwen3.8-27B-DFlash2-Q4_K_M.gguf",
        # The same drafter as Nekko's library sees it (hard-linked into LM Studio's folder),
        # for `nekko-dflash2`: Nekko's own draft-model option.
        "nekko_draft_id": "lmstudio/z-lab/Qwen3.8-27B-DFlash2-GGUF/Qwen3.8-27B-DFlash2-Q4_K_M",
        "draft_kinds": ["draft-dflash", "draft-dflash2"],
        "draft_ns": (7, 12),
        # vLLM's own MTP drafting reads the AWQ checkpoint's MTP weights (kept in BF16).
        "vllm_spec": {"method": "mtp", "num_speculative_tokens": 3},
        # Basalt (what-if engine, #3495): its own NVFP4 pack of QUASAR's QAT checkpoint,
        # with the MTP layer and the same DFlash 2 drafter inside. Not the GGUF's bytes.
        "basalt_pack": "Qwen3.8-27B-QUASAR-NVFP4.basalt",
        # flyx (enwove/flyx, what-if engine): serves this same GGUF. DFlash 2 is the same z-lab
        # file as above; DSpine is Tencent's block drafter (tencent/Qwen3.8-27B-DSpine-b16,
        # Apache-2.0), a checkpoint folder flyx reads as it is. llama.cpp has no DSpine yet.
        "dflash2_file": HOME / ".lmstudio/models/z-lab/Qwen3.8-27B-DFlash2-GGUF/Qwen3.8-27B-DFlash2-Q4_K_M.gguf",
        "dspine_dir": "Qwen3.8-27B-DSpine-b16",
    },
    # Google's quantization-aware-trained 4-bit Gemma 4 E4B, the one build every
    # runtime can serve: q4_0 GGUF for the llama.cpp runtimes, Google's w4a16
    # compressed-tensors export of the same checkpoint for vLLM.
    "gemma-4-e4b-qat": {
        "file": HOME / ".lmstudio/models/google/gemma-4-E4B-it-qat-q4_0-gguf/gemma-4-E4B_q4_0-it.gguf",
        "nekko": "lmstudio/google/gemma-4-E4B-it-qat-q4_0-gguf/gemma-4-E4B_q4_0-it",
        "ollama": "bench-gemma4-e4b-qat-q4_0",
        "lmstudio_key": "gemma-4-e4b-it-qat",
        "tokenizer": "unsloth/gemma-4-E4B-it",
        "vllm": "google/gemma-4-E4B-it-qat-w4a16-ct",
        "vllm_args": ["--tool-call-parser", "gemma4", "--reasoning-parser", "gemma4"],
        # Google's MTP "assistant" drafter for the QAT model (unsloth's GGUF of
        # google/gemma-4-E4B-it-qat-q4_0-unquantized-assistant).
        "draft_file": "mtp-gemma-4-E4B-it.gguf",
        "draft_kinds": ["draft-mtp", "draft-simple"],
        "draft_ns": (3, 6),
    },
    "gemma-4-e4b": {
        "file": HOME / ".lmstudio/models/lmstudio-community/gemma-4-E4B-it-GGUF/gemma-4-E4B-it-Q4_K_M.gguf",
        "nekko": "lmstudio/lmstudio-community/gemma-4-E4B-it-GGUF/gemma-4-E4B-it-Q4_K_M",
        "ollama": "bench-gemma4-e4b-q4km",
        "lmstudio_key": "google/gemma-4-e4b",
        "tokenizer": "unsloth/gemma-4-E4B-it",
        # Google's own 4-bit QAT build (w4a16, compressed-tensors) of the same model.
        "vllm": "google/gemma-4-E4B-it-qat-w4a16-ct",
        "vllm_args": ["--tool-call-parser", "gemma4", "--reasoning-parser", "gemma4"],
    },
}
LMSTUDIO_PORT = 1338  # the port Nekko Agent's LM Studio provider is configured for
LLAMA_SERVER_PORT = 8090
VLLM_PORT = 8095
VLLM_IMAGE = os.environ.get("VLLM_IMAGE", "vllm/vllm-openai:v0.34.0")
# Weights live here on the host and are mounted read-only; the container never downloads.
VLLM_HF_HOME = Path(os.environ.get("VLLM_HF_HOME", HOME / ".cache/vllm-bench/hf"))
DOCKER = os.environ.get("DOCKER_EXE", r"C:\Program Files\Docker\Docker\resources\bin\docker.exe")
VLLM_CONTAINER = "bench-vllm"
DSH = os.environ.get("DSH_EXE", str(HOME / "AppData/Local/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd"))
# The Nekko data directory the harness reads (usage log, machine profile) and
# the engine port it measures. Point both at an isolated daemon with
# NEKKO_BENCH_DATA_DIR, NEKKO_BENCH_ENDPOINT (its url/token JSON) and
# NEKKO_ENGINE_PORT to measure a build other than the running app.
NEKKO_DATA_DIR = Path(os.environ.get("NEKKO_BENCH_DATA_DIR", HOME / ".nekko/nekko-agent"))
NEKKO_ENGINE_PORT = int(os.environ.get("NEKKO_ENGINE_PORT", "11500"))
NEKKO_ENGINE_DIR = Path(os.environ.get("NEKKO_ENGINE_DIR", NEKKO_DATA_DIR / "engine/win-x64-cuda"))
OLLAMA_EXE = os.environ.get("OLLAMA_EXE", str(HOME / "AppData/Local/Programs/Ollama/ollama.exe"))
# Basalt (jesdga95/basalt, what-if engine for #3495): the release archive with its
# venv, its packs, and the CUDA 13 runtime DLLs it needs on PATH (llama.cpp's cudart zip).
BASALT_DIR = Path(os.environ.get("BASALT_DIR", HOME / "code/nekko-agent/.scratch/basalt"))
BASALT_APP = BASALT_DIR / "app" / "basalt-v0.6.0-windows-x64"
BASALT_CUDA = Path(os.environ.get("BASALT_CUDA", HOME / "code/nekko-agent/.scratch/llama-b12900/bin"))
BASALT_PORT = 8097
# flyx (enwove/flyx v0.2.3, Apache-2.0, what-if engine): the release's single Windows exe
# (CUDA linked in, driver >= 580), and the drafter checkpoints under drafters/.
FLYX_DIR = Path(os.environ.get("FLYX_DIR", HOME / "code/nekko-agent/.scratch/flyx"))
FLYX_EXE = Path(os.environ.get("FLYX_EXE", FLYX_DIR / "app" / "flyx-0.2.3-windows-x86_64-cuda13.exe"))
FLYX_PORT = 8099
# GPU memory anything other than the runtime under test may hold (the desktop
# takes about 2.4 GB); above it a run waits rather than measure a crowded card.
GPU_FREE_LIMIT_MIB = int(os.environ.get("BENCH_GPU_LIMIT_MIB", "6000"))

def _engine_build(tag: str) -> Path:
    """The engine folder for one llama.cpp build: a copy kept beside the installed
    engine (`win-x64-cuda-b12658`) once the daemon has moved to a newer pin, else
    the installed engine itself."""
    kept = NEKKO_ENGINE_DIR.parent / f"{NEKKO_ENGINE_DIR.name}-{tag}"
    return kept if kept.exists() else NEKKO_ENGINE_DIR


# llama.cpp builds the sweep measures: the build Nekko's engine sweep ran on, and the newest release.
ENGINE_BUILDS = {"b12658": _engine_build("b12658"), "b12900": HOME / "code/nekko-agent/.scratch/llama-b12900/bin"}

# Nekko engine load settings per variant, saved as the model's preset before loading.
#   nekko          what Nekko ships (no preset: the engine's own defaults)
#   nekko-matched  the others' settings: f16 cache, llama.cpp's default batches, no drafting
#   nekko-opt      the best from engine_sweep.py (per model, `nekko_opt_preset`)
NEKKO_PRESETS = {
    "nekko": {},
    "nekko-matched": {"speculative": False, "kvCacheDtype": "f16", "batchSize": 2048, "ubatchSize": 512},
}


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
    # nvidia-smi can fail to start for a moment when Windows is short of
    # desktop heap (exit 0xC0000142, seen 2026-12-02); try again before giving up.
    for attempt in range(10):
        p = run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], check=False)
        if p.returncode == 0 and p.stdout.strip():
            return int(p.stdout.strip().splitlines()[0])
        time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"nvidia-smi kept failing (exit {p.returncode})")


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
        endpoint = os.environ.get("NEKKO_BENCH_ENDPOINT")
        link_file = Path(endpoint) if endpoint else HOME / ".nekko/nekko-agent/cli-link.json"
        link = json.loads(link_file.read_text(encoding="utf-8"))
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
    vllm_stop()
    basalt_stop()
    flyx_stop()
    time.sleep(3)


def wait_for_gpu(limit_mib: int = GPU_FREE_LIMIT_MIB, max_wait_s: float = 8 * 3600) -> None:
    """Wait until nothing else holds the card (another app's model, a browser's
    WebGPU work): a crowded card measures the crowd, not the runtime."""
    t0 = time.time()
    said = 0.0
    while (used := gpu_used_mib()) > limit_mib:
        if time.time() - said > 600:
            print(f"waiting: the GPU holds {used} MiB outside the benchmark (limit {limit_mib}); "
                  "close what is using it and the run continues", flush=True)
            said = time.time()
        if time.time() - t0 > max_wait_s:
            raise RuntimeError(f"the GPU stayed above {limit_mib} MiB for {max_wait_s / 3600:.0f} h")
        time.sleep(30)


def nekko_api(channel: str, *args) -> object:
    """One call to the Nekko daemon's API (the one `nekko_env` pins)."""
    env = nekko_env()
    req = urllib.request.Request(f"{env['NEKKO_URL']}/api/{channel}", data=json.dumps({"args": list(args)}).encode(),
                                 headers={"Content-Type": "application/json",
                                          "Authorization": f"Bearer {env['NEKKO_TOKEN']}"})
    with urllib.request.urlopen(req, timeout=900) as r:
        return json.loads(r.read() or b"null")


def opt_choice(model: str) -> dict | None:
    """The engine sweep's pick for this model (pick_opt.py writes bench/runs/opt.json)."""
    path = Path(__file__).resolve().parents[1] / "runs" / "opt.json"
    return json.loads(path.read_text(encoding="utf-8")).get(model) if path.exists() else None


def load_nekko(model: str, variant: str = "nekko") -> Endpoint:
    m = MODELS[model]
    preset = NEKKO_PRESETS.get(variant)
    if variant == "nekko-dflash2":
        if not m.get("nekko_draft_id"):
            raise RuntimeError(f"no DFlash2 drafter set up for {model}")
        preset = {"draftModelId": m["nekko_draft_id"]}
    if preset is None:
        choice = opt_choice(model)
        if choice is None:
            raise RuntimeError(f"{model} has no optimized setting yet (run engine_sweep.py, then pick_opt.py)")
        if choice.get("preset") is None or choice["build"] != "b12658":
            # No preset expresses it (or it needs a newer llama.cpp): run Nekko's engine
            # binary with exactly those flags, the way the change would ship.
            ep = load_llama_server(model, tuple(choice["flags"]), ENGINE_BUILDS[choice["build"]])
            ep.runtime = "nekko-opt"
            return ep
        preset = choice["preset"]
    nekko_api("engine:saveModelPreset", m["nekko"], preset)
    # `nekko-agent local load` sends only its own flags (context, ttl), not the saved
    # preset, so load through the API with the preset's settings in the same request.
    res = nekko_api("engine:load", m["nekko"], {**preset, "contextTokens": CTX, "ttlSeconds": 14400})
    if isinstance(res, dict) and res.get("ok") is False:
        raise RuntimeError(f"Nekko could not load {m['nekko']}: {res.get('message')}")
    return Endpoint(variant, f"http://127.0.0.1:{NEKKO_ENGINE_PORT}/v1", m["nekko"], "nekko-engine")


_BASALT: subprocess.Popen | None = None


def basalt_stop() -> None:
    global _BASALT
    if _BASALT is not None:
        subprocess.run(["taskkill", "/PID", str(_BASALT.pid), "/T", "/F"], capture_output=True)
        _BASALT = None
    run(["powershell", "-NoProfile", "-Command",
         f"Get-NetTCPConnection -State Listen -LocalPort {BASALT_PORT} -ErrorAction SilentlyContinue | "
         "ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"], check=False)


def load_basalt(model: str) -> Endpoint:
    """Basalt with its defaults for the pack (fp16 cache, its drafters on), the
    same context as the others, one slot. Its pack is its own NVFP4 build, so
    the weights are not the GGUF's."""
    global _BASALT
    m = MODELS[model]
    if not m.get("basalt_pack"):
        raise RuntimeError(f"Basalt has no pack for {model}")
    cfg = {"version": 2,
           "models": [{"model": str(BASALT_DIR / "models" / m["basalt_pack"]), "alias": m["ollama"],
                       "max-context": CTX, "parallel": 1}],
           "server": {"host": "127.0.0.1", "port": BASALT_PORT}}
    cfg_path = BASALT_DIR / "bench_config.json"
    cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    env = {**os.environ, "PATH": str(BASALT_CUDA) + os.pathsep + os.environ.get("PATH", "")}
    log = open(BASALT_DIR / "bench-basalt.log", "w", encoding="utf-8")
    _BASALT = subprocess.Popen([str(BASALT_APP / "bin" / "basalt.exe"), "serve", "--config", str(cfg_path)],
                               cwd=BASALT_APP, env=env, stdout=log, stderr=subprocess.STDOUT,
                               creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    deadline = time.time() + 900
    while not up(f"http://127.0.0.1:{BASALT_PORT}/v1/models"):
        if _BASALT.poll() is not None:
            raise RuntimeError(f"basalt exited ({_BASALT.returncode}); see {log.name}")
        if time.time() > deadline:
            raise RuntimeError("basalt did not come up")
        time.sleep(2)
    return Endpoint("basalt", f"http://127.0.0.1:{BASALT_PORT}/v1", m["ollama"], "bench-basalt")


_FLYX: subprocess.Popen | None = None


def flyx_stop() -> None:
    global _FLYX
    if _FLYX is not None:
        subprocess.run(["taskkill", "/PID", str(_FLYX.pid), "/T", "/F"], capture_output=True)
        _FLYX = None
    run(["powershell", "-NoProfile", "-Command",
         f"Get-NetTCPConnection -State Listen -LocalPort {FLYX_PORT} -ErrorAction SilentlyContinue | "
         "ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }"], check=False)


def load_flyx(model: str, drafter: str = "default") -> Endpoint:
    """flyx serving the same GGUF as the llama.cpp runtimes, one session, the same
    context, no vision projector, everything else its defaults (it sizes KV precision
    and placement itself). `drafter`:
      default  what flyx picks on its own: the GGUF's MTP layer, plus prompt lookup
      dflash2  z-lab's DFlash 2 file, the one Nekko's `nekko-dflash2` uses
      dspine   Tencent's DSpine checkpoint
    Prompt lookup stays on in every mode, as flyx ships it."""
    global _FLYX
    m = MODELS[model]
    args = []
    if drafter == "dflash2":
        if not m.get("dflash2_file"):
            raise RuntimeError(f"no DFlash 2 drafter set up for {model}")
        args = ["--drafter", "dflash2", "--drafter-file", str(m["dflash2_file"])]
    elif drafter == "dspine":
        if not m.get("dspine_dir"):
            raise RuntimeError(f"no DSpine drafter set up for {model}")
        path = FLYX_DIR / "drafters" / m["dspine_dir"]
        if not (path / "model.safetensors").exists():
            raise RuntimeError(f"DSpine checkpoint missing at {path} (hf download tencent/{m['dspine_dir']})")
        args = ["--drafter", "dspine", "--drafter-file", str(path)]
    flyx_stop()
    log = open(FLYX_DIR / f"bench-flyx-{drafter}.log", "w", encoding="utf-8")
    cmd = [str(FLYX_EXE), "serve", str(m["file"]), "--host", "127.0.0.1", "--port", str(FLYX_PORT),
           "--ctx", str(CTX), "--sessions", "1", "--name", m["ollama"], "--no-browser", "--no-vision", *args]
    _FLYX = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT,
                             creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0))
    deadline = time.time() + 900
    while not up(f"http://127.0.0.1:{FLYX_PORT}/v1/models"):
        if _FLYX.poll() is not None:
            raise RuntimeError(f"flyx exited ({_FLYX.returncode}); see {log.name}")
        if time.time() > deadline:
            raise RuntimeError("flyx did not come up")
        time.sleep(2)
    # /v1/models answers before the weights are in; /health says when it can serve.
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{FLYX_PORT}/health", timeout=5) as r:
                if r.status == 200:
                    break
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(2)
    name = "flyx" if drafter == "default" else f"flyx-{drafter}"
    return Endpoint(name, f"http://127.0.0.1:{FLYX_PORT}/v1", m["ollama"], "bench-flyx")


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


def load_llama_server(model: str, extra: tuple[str, ...] = (), build_dir: Path | None = None) -> Endpoint:
    m = MODELS[model]
    exe = (build_dir or NEKKO_ENGINE_DIR) / "llama-server.exe"
    log = open(Path(os.environ.get("TEMP", ".")) / "bench-llama-server.log", "w")
    env = {**os.environ, "PATH": str(exe.parent) + os.pathsep + os.environ.get("PATH", "")}
    proc = subprocess.Popen([str(exe), "--model", str(m["file"]), "--alias", m["ollama"], "--host", "127.0.0.1",
                             "--port", str(LLAMA_SERVER_PORT), "--ctx-size", str(CTX), "--n-gpu-layers", "999",
                             "--parallel", "1", "--jinja", *extra], stdout=log, stderr=subprocess.STDOUT, env=env,
                            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
    deadline = time.time() + 300
    while not up(f"http://127.0.0.1:{LLAMA_SERVER_PORT}/health"):
        if proc.poll() is not None:
            raise RuntimeError(f"llama-server exited ({proc.returncode}); see {log.name}")
        if time.time() > deadline:
            raise RuntimeError("llama-server did not become healthy")
        time.sleep(1)
    return Endpoint("llama-server", f"http://127.0.0.1:{LLAMA_SERVER_PORT}/v1", m["ollama"], "bench-llama-server")


def load_llama_server_mtp(model: str) -> Endpoint:
    """What-if: the Nekko engine's own llama.cpp build with the model's built-in
    MTP head as the draft (`--spec-type draft-mtp`), which LM Studio turns on by
    itself for Qwen3.8. The Nekko engine launches with `--spec-default` instead."""
    ep = load_llama_server(model, ("--spec-type", "draft-mtp"))
    ep.runtime = "llama-server-mtp"
    return ep


def vllm_stop() -> None:
    gone = run([DOCKER, "rm", "-f", VLLM_CONTAINER], check=False, timeout=120)
    if gone.returncode == 0 and VLLM_CONTAINER in gone.stdout:
        # Docker Desktop's WSL VM keeps the weights it read as page cache (about
        # 10 GB after Qwen3.8) and Windows does not get it back on its own, which
        # made the next runtime's load trip the Nekko engine's RAM guard. Drop it.
        run(["wsl", "-d", "docker-desktop", "-u", "root", "sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"],
            check=False, timeout=120)
        time.sleep(10)


def load_vllm(model: str, spec: bool = False) -> Endpoint:
    """vLLM in Docker Desktop (it has no Windows build), GPU passed through.
    Every setting is vLLM's default except the context (same as the others) and
    the tool-call and reasoning parsers, without which an agent cannot call
    tools or see thinking split out. Note vLLM reserves 90% of the GPU up front
    (--gpu-memory-utilization), so its VRAM figure is not comparable."""
    m = MODELS[model]
    vllm_stop()
    hub = VLLM_HF_HOME / "hub" / ("models--" + m["vllm"].replace("/", "--"))
    if not hub.exists():
        raise RuntimeError(f"{m['vllm']} is not downloaded under {VLLM_HF_HOME}")
    cmd = [DOCKER, "run", "-d", "--name", VLLM_CONTAINER, "--gpus", "all", "--ipc=host",
           "-p", f"127.0.0.1:{VLLM_PORT}:8000", "-v", f"{VLLM_HF_HOME}:/root/.cache/huggingface:ro",
           "-e", "HF_HUB_OFFLINE=1", VLLM_IMAGE, m["vllm"], "--served-model-name", m["ollama"],
           "--max-model-len", str(CTX), "--enable-auto-tool-choice", *m["vllm_args"]]
    if spec:
        if not m.get("vllm_spec"):
            raise RuntimeError(f"no vLLM drafting set up for {model}")
        cmd += ["--speculative-config", json.dumps(m["vllm_spec"])]
    run(cmd, timeout=300)
    deadline = time.time() + 1500  # first start compiles CUDA graphs
    while not up(f"http://127.0.0.1:{VLLM_PORT}/health"):
        state = run([DOCKER, "inspect", "-f", "{{.State.Running}}", VLLM_CONTAINER], check=False).stdout.strip()
        if state != "true":
            logs = run([DOCKER, "logs", "--tail", "40", VLLM_CONTAINER], check=False)
            raise RuntimeError(f"vLLM exited:\n{logs.stdout[-3000:]}{logs.stderr[-3000:]}")
        if time.time() > deadline:
            raise RuntimeError("vLLM did not become healthy")
        time.sleep(5)
    return Endpoint("vllm-mtp" if spec else "vllm", f"http://127.0.0.1:{VLLM_PORT}/v1", m["ollama"], "bench-vllm")


LOADERS = {"nekko": load_nekko, "nekko-matched": lambda m: load_nekko(m, "nekko-matched"),
           "nekko-opt": lambda m: load_nekko(m, "nekko-opt"),
           "nekko-dflash2": lambda m: load_nekko(m, "nekko-dflash2"),
           "ollama": load_ollama, "lmstudio": load_lmstudio, "llama-server": load_llama_server,
           "llama-server-mtp": load_llama_server_mtp, "vllm": load_vllm, "vllm-mtp": lambda m: load_vllm(m, True),
           "basalt": load_basalt, "flyx": load_flyx,
           "flyx-dflash2": lambda m: load_flyx(m, "dflash2"), "flyx-dspine": lambda m: load_flyx(m, "dspine")}

# Where each runtime serves (OpenClaw and DeepSeek Harness configs, Nekko Agent providers).
RUNTIME_URLS = {"nekko": f"http://127.0.0.1:{NEKKO_ENGINE_PORT}/v1",
                "nekko-matched": f"http://127.0.0.1:{NEKKO_ENGINE_PORT}/v1",
                "nekko-opt": f"http://127.0.0.1:{NEKKO_ENGINE_PORT}/v1",
                "nekko-dflash2": f"http://127.0.0.1:{NEKKO_ENGINE_PORT}/v1",
                "ollama": "http://127.0.0.1:11434/v1", "lmstudio": f"http://127.0.0.1:{LMSTUDIO_PORT}/v1",
                "llama-server": f"http://127.0.0.1:{LLAMA_SERVER_PORT}/v1",
                "llama-server-mtp": f"http://127.0.0.1:{LLAMA_SERVER_PORT}/v1",
                "vllm": f"http://127.0.0.1:{VLLM_PORT}/v1", "vllm-mtp": f"http://127.0.0.1:{VLLM_PORT}/v1",
                "basalt": f"http://127.0.0.1:{BASALT_PORT}/v1",
                "flyx": f"http://127.0.0.1:{FLYX_PORT}/v1", "flyx-dflash2": f"http://127.0.0.1:{FLYX_PORT}/v1",
                "flyx-dspine": f"http://127.0.0.1:{FLYX_PORT}/v1"}

# `nekko-opt` serves from llama-server's port when no preset can express the sweep's pick.
def _opt_url(model_hint: str | None = None) -> str:
    path = Path(__file__).resolve().parents[1] / "runs" / "opt.json"
    if path.exists():
        picks = json.loads(path.read_text(encoding="utf-8"))
        direct = {k for k, v in picks.items() if v.get("preset") is None or v.get("build") != "b12658"}
        if model_hint in direct:
            return f"http://127.0.0.1:{LLAMA_SERVER_PORT}/v1"
    return f"http://127.0.0.1:{NEKKO_ENGINE_PORT}/v1"


def runtime_url(runtime: str, model: str) -> str:
    return _opt_url(model) if runtime == "nekko-opt" else RUNTIME_URLS[runtime]


# Nekko Agent providers the isolated bench daemon needs to reach the other servers.
BENCH_PROVIDERS = [
    {"id": "ollama-local", "kind": "ollama", "label": "Ollama (bench)", "baseUrl": "http://127.0.0.1:11434", "enabled": True},
    {"id": "lmstudio-x", "kind": "lmstudio", "label": "LM Studio (bench)", "baseUrl": f"http://127.0.0.1:{LMSTUDIO_PORT}/v1", "enabled": True},
    {"id": "bench-llama-server", "kind": "openai-compat", "label": "llama-server (bench)",
     "baseUrl": f"http://127.0.0.1:{LLAMA_SERVER_PORT}/v1", "enabled": True},
    {"id": "bench-vllm", "kind": "vllm", "label": "vLLM (bench)", "baseUrl": f"http://127.0.0.1:{VLLM_PORT}/v1", "enabled": True},
    {"id": "bench-basalt", "kind": "openai-compat", "label": "Basalt (bench)", "baseUrl": f"http://127.0.0.1:{BASALT_PORT}/v1", "enabled": True},
    {"id": "bench-flyx", "kind": "openai-compat", "label": "flyx (bench)", "baseUrl": f"http://127.0.0.1:{FLYX_PORT}/v1", "enabled": True},
]


def exclusive(runtime: str, model: str) -> tuple[Endpoint, dict]:
    """Unload everything, load `model` on `runtime` only. Returns the endpoint
    and a state record (GPU memory before/after, GPU processes)."""
    unload_everything()
    wait_for_gpu()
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
    v["nekko-engine"] = "llama.cpp " + json.loads((NEKKO_ENGINE_DIR.parent / "engine.json").read_text())["version"]
    v["ollama"] = run([OLLAMA_EXE, "--version"], check=False).stdout.strip().splitlines()[-1] if Path(OLLAMA_EXE).exists() else ""
    v["lmstudio-lms"] = run([which("lms"), "version"], check=False).stdout.strip().splitlines()[0]
    v["openclaw"] = run([which("openclaw"), "--version"], check=False).stdout.strip()
    v["vllm"] = VLLM_IMAGE
    v["deepseek-harness"] = run([DSH, "--version"], check=False).stdout.strip() if Path(DSH).exists() else ""
    return v
