# Nekko Agent vs Ollama: local AI compared

**Nekko Agent** is a desktop app that combines a local model server with an AI agent, cloud provider connections, automations, phone remote control and an MCP interface, all in one free, open source application. Its built-in engine (a Rust core driving llama.cpp) downloads, manages and serves models on your own hardware, and you can run cloud models alongside them in the same workspace. It is for people who want one place to run local and cloud AI as a productive agent, without managing separate server processes.

**Ollama** is a CLI and background server for running open models on your own machine. It exposes an OpenAI-compatible REST API that other tools connect to. It also hosts the same models in its own cloud at pay-per-token rates, using the same API and model names. It is for developers who want a bare inference server they can wire to any tool, with minimal setup.

Both are MIT-licensed and free to run locally on your own hardware.

## Feature comparison

| | Nekko Agent | Ollama |
|---|---|---|
| Local model server | Yes (built-in; llama.cpp, MLX-LM, flyx, AirLLM) | Yes (llama.cpp; MLX on Apple Silicon) |
| AI agent with tools | Yes | Tool calling in the API; no built-in agent or chat UI |
| Desktop GUI | Yes (full desktop app) | No (system tray icon; community GUIs such as Open WebUI and AnythingLLM are available separately) |
| MCP | Yes (MCP server and client) | Not present in official sources as of December 2026 |
| Cloud models | Yes (ChatGPT, Claude, Gemini, OpenRouter) | Yes (Ollama cloud: DeepSeek, Gemma, Kimi, Mistral and others; pay-per-token) |
| Phone remote | Yes (iOS and Android, end-to-end encrypted) | No official mobile app; community apps exist |
| Platforms | macOS, Windows, Linux | macOS, Windows, Linux, Docker |
| License | MIT | MIT |
| Price | Free | Free for local use; cloud models are pay-per-token (Pro plan $20/mo includes $60/mo in cloud credits) |
| Engines | llama.cpp, MLX-LM, flyx, AirLLM | llama.cpp; MLX on Apple Silicon |

## Speed

The numbers below come from [nekkoagent.com/docs/benchmarks](/docs/benchmarks), where every condition, machine and raw number is published and the runner is open source. They are medians from one machine per section, not a promise about yours. Each section includes the conditions and what was measured.

### Apple Silicon: MacBook Pro, M5 Max, Qwen3-8B Q4_K_M, 2026-10-30

**Code edit** (rename a function in a 156-line file, return the whole file):

| | Burst | Sustained |
|---|---|---|
| Nekko Agent | 2.5 s | 2.9-3.1 s |
| Ollama 0.40.11 | 13.9 s | 15.3 s |
| llama.cpp b11224 (plain) | 13.8 s | 15.0-16.4 s |

**Chat decode** (a ~455-token prompt, 512 tokens generated), expressed as a multiplier against plain llama.cpp in the same run:

| | Burst | Sustained |
|---|---|---|
| Nekko Agent (speculative decoding on, its default) | 6.7x | 5.6x |
| Ollama 0.40.11 | -1.0% | -0.8% |
| Nekko Agent, speculative decoding off | -0.2% | -0.3% |

Ollama's plain decode sits within 1% of llama.cpp. Nekko Agent's speed advantage here comes entirely from n-gram speculative decoding, which works best when the reply copies or closely repeats text already in the conversation (a code edit copies most of the file; a chat reply with references copies notes and earlier messages). On a one-sentence question with little to copy, Nekko Agent measured 1.6x llama.cpp.

### NVIDIA RTX 5090, Windows: Gemma 4 12B Q4_K_M, 2026-09-30

| Measure | Nekko Agent | Ollama 0.23.0 |
|---|---|---|
| Decode, tokens/s | **154** | 115 |
| Code edit repeating its input, tokens/s | **534** | 106 |
| Four requests at once, total tokens/s | **256** | 113 |
| Time to first token, short prompt | **99 ms** | 153 ms |
| New agent session (8k-token context), first turn | 1,719 ms | **1,280 ms** |
| Agent session, later turns | 253 ms | **211 ms** |
| Agent session, six turns end to end | 7.9 s | **7.6 s** |

Multi-chat revisit (six chats, three rounds, more chats than the server has slots):

| Measure | Nekko Agent | Ollama |
|---|---|---|
| Revisit of a chat that lost its slot | **790 ms** | 1,290 ms |
| All three rounds, end to end | **27.1 s** | 31.7 s |

### Where Nekko Agent is not ahead

- **Plain decode.** With speculative decoding off, Nekko Agent runs at llama.cpp's speed, within 1% of Ollama on the same Apple Silicon machine.
- **First turn of a fresh long context.** On the NVIDIA machine, Ollama opened a new 8k-token agent session in 1,280 ms against Nekko Agent's 1,719 ms. The gap is under investigation.
- **Later turns in an agent session.** Ollama answered subsequent turns in 211 ms against 253 ms for Nekko Agent on the same machine.
- **MLX plain decode on Apple Silicon.** Ollama uses llama.cpp on Apple Silicon. The raw MLX servers (mlx-lm, LM Studio MLX) decoded 13-27% faster than llama.cpp at the same token count, mostly because the MLX file is 13% smaller. Nekko Agent's llama.cpp engine is not an MLX server and does not close that gap at plain decode.
- **Speculative decoding overhead.** The spec pass adds about 60 ms before the first token on a cool chip and 130 ms on a hot one, so a reply that gains little from speculation arrives 60-130 ms later than it would without it.

All the conditions and raw tables are in [the full benchmark report](/docs/benchmarks).

## When to choose Ollama instead

Ollama may be the better choice when:

- **You want a bare server, nothing else.** Ollama is designed to be the backend that other tools connect to. If you already have a preferred chat interface or agent layer, adding a full desktop app may be unnecessary.
- **You need Docker deployment.** Ollama ships an official Docker image (`ollama/ollama`). Nekko Agent does not have a container build.
- **You have an existing toolchain built on the Ollama API.** Ollama's REST API is widely supported across the local AI ecosystem, and switching the backend is a one-line config change in most tools.
- **You want the fastest first turn on a fresh long context.** On the NVIDIA benchmark machine, Ollama opened a new 8k-token session 440 ms faster than Nekko Agent on that measure.
- **You want to use Ollama's cloud model catalog.** Ollama hosts a growing number of open models (DeepSeek, Gemma, Kimi, Mistral and others) at pay-per-token rates; if those cover your cloud model needs, you can keep one API and one provider.

Nekko Agent can connect to an Ollama server you already run, so the two are not mutually exclusive. See [Running models locally](/docs/local-models#servers-you-already-run) for how that works.

## Download Nekko Agent

[Download Nekko Agent](https://nekkoagent.com/#download)
