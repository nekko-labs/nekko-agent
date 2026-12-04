# Nekko Agent vs LM Studio: local AI compared

**Nekko Agent** is a desktop app that combines a local model server with an AI agent, cloud provider connections, automations, phone remote control and an MCP interface, all in one free, open source application. Its built-in engine (a Rust core driving llama.cpp) downloads, manages and serves models on your own hardware, and you can run cloud models alongside them in the same workspace. It is for people who want one place to run local and cloud AI as a productive agent, without managing separate server processes.

**LM Studio** is a desktop app that runs local models with its own GUI, a CLI, Python and TypeScript SDKs, and an OpenAI-compatible local server. Its Bionic agent layer handles documents, code, computer control and voice on top of local models. It supports MCP clients, its own cloud frontier models (with zero data retention claimed), and a headless mode called llmster for server or CI use. It is for people who want a polished desktop app with deep developer tooling and their own agent layer.

Both run on macOS, Windows and Linux.

## Feature comparison

| | Nekko Agent | LM Studio |
|---|---|---|
| Local model server | Yes (built-in; llama.cpp, MLX-LM, flyx, AirLLM) | Yes (built-in; llama.cpp, MLX on Apple Silicon) |
| AI agent with tools | Yes | Yes (Bionic: documents, code, computer control, voice) |
| Desktop GUI | Yes | Yes (plus headless llmster mode) |
| MCP | Yes (MCP server and client) | Yes (MCP client) |
| Cloud models | Yes (ChatGPT, Claude, Gemini, OpenRouter) | Yes (frontier models via Bionic; zero data retention claimed) |
| Phone remote | Yes (iOS and Android, end-to-end encrypted) | Not stated on official site as of December 2026 |
| Platforms | macOS, Windows, Linux | macOS, Windows, Linux |
| License | MIT | Not stated on official site as of December 2026 |
| Price | Free | Not stated on official site as of December 2026 |
| Engines | llama.cpp, MLX-LM, flyx, AirLLM | llama.cpp; MLX on Apple Silicon |

## Speed

The numbers below come from [nekkoagent.com/docs/benchmarks](/docs/benchmarks), where every condition, machine and raw number is published and the runner is open source. They are medians from one machine per section, not a promise about yours. The LM Studio version and engine are noted for each result.

### Apple Silicon: MacBook Pro, M5 Max, Qwen3-8B Q4_K_M, 2026-10-30

**Code edit** (rename a function in a 156-line file, return the whole file):

| | Burst | Sustained |
|---|---|---|
| Nekko Agent | 2.5 s | 2.9-3.1 s |
| LM Studio 0.4.16, MLX engine | 11.4 s | 12.9 s |
| LM Studio 0.4.16, GGUF engine | 14.6 s | 18.3 s |
| llama.cpp b11224 (plain) | 13.8 s | 15.0-16.4 s |

**Chat decode** (a ~455-token prompt, 512 tokens generated), expressed as a multiplier against plain llama.cpp in the same run:

| | Burst | Sustained |
|---|---|---|
| Nekko Agent (speculative decoding on, its default) | 6.7x | 5.6x |
| LM Studio 0.4.16, MLX engine | +22% | +27% |
| Nekko Agent, speculative decoding off | -0.2% | -0.3% |
| LM Studio 0.4.16, GGUF engine | -2.6% | -7.6% |

LM Studio's MLX engine decoded 22-27% faster than llama.cpp, and 8% faster than raw mlx-lm on the very same files. The reason for that extra 8% is not yet known. LM Studio's GGUF engine runs at llama.cpp's speed minus a few percent.

### NVIDIA RTX 5090, Windows: Gemma 4 12B Q4_K_M, 2026-09-30

| Measure | Nekko Agent | LM Studio 2.46.0 |
|---|---|---|
| Decode, tokens/s | **154** | 116 |
| Code edit repeating its input, tokens/s | **534** | 108 |
| Four requests at once, total tokens/s | **256** | 210 |
| Time to first token, short prompt | **99 ms** | 114 ms |
| New agent session (8k-token context), first turn | **1,719 ms** | 2,565 ms |
| Agent session, later turns | **253 ms** | 288 ms |
| Agent session, six turns end to end | **7.9 s** | 9.3 s |

Multi-chat revisit (six chats, three rounds, more chats than the server has slots):

| Measure | Nekko Agent | LM Studio |
|---|---|---|
| Revisit of a chat that lost its slot | **790 ms** | 1,600 ms |
| All three rounds, end to end | **27.1 s** | 33.3 s |

### Where Nekko Agent is not ahead

- **MLX plain chat decode on Apple Silicon.** When you are doing plain decode (not speculative) with an MLX model, LM Studio's MLX engine decoded 22-27% faster than llama.cpp in the benchmark, and 8% faster than raw mlx-lm. Nekko Agent's llama.cpp engine is not an MLX server. Nekko Agent does manage MLX-LM as a separate engine on Apple Silicon; with MLX in use, Nekko Agent's plain decode should be close to mlx-lm's, not LM Studio's higher figure.
- **Speculative decoding overhead.** The n-gram spec pass adds about 60 ms before the first token on a cool chip and 130 ms on a hot one. A short reply that gains little from speculation arrives 60-130 ms later than it would without it.

All the conditions and raw tables are in [the full benchmark report](/docs/benchmarks).

## When to choose LM Studio instead

LM Studio may be the better choice when:

- **You want LM Studio's Bionic agent.** Bionic has its own document editing, computer control and real-time voice features. If those fit your workflow, they are native to LM Studio in a way that would need extra setup elsewhere.
- **You need the headless llmster mode.** llmster runs LM Studio without the desktop app, which suits a headless server or a CI environment where you do not want a GUI process.
- **You want LM Studio's Python or TypeScript SDK.** LM Studio ships first-party client libraries for Python (`lmstudio-python`) and TypeScript/Node.js (`lmstudio-js`). If your automation code already uses one, staying there avoids a migration.
- **MLX plain decode speed on Apple Silicon is your priority.** LM Studio's MLX engine was 22-27% faster than llama.cpp at plain chat decode in the benchmark. If you are running inference at scale on a Mac and speculative decoding does not apply to your workload, LM Studio's MLX engine was faster on this specific measure.
- **You prefer LM Studio's model library interface.** Both apps download from Hugging Face; this is a matter of which browsing experience you prefer.

Nekko Agent can connect to an LM Studio server you already run, so the two are not mutually exclusive. See [Running models locally](/docs/local-models#servers-you-already-run) for how that works.

## Download Nekko Agent

[Download Nekko Agent](https://nekkoagent.com/#download)
