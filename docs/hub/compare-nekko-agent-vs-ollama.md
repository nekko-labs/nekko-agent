# Nekko Agent vs Ollama: keep your models, add an agent

If Ollama already serves your models, you can leave it running. [Connect it to Nekko Agent](/docs/local-models#servers-you-already-run), open a project, and ask the agent to edit a file and run the tests. Ollama still runs the model. Nekko gives it access to the project and asks you before running commands that need approval.

## When Ollama is enough

If you want to ask a model about a PDF, [Ollama’s desktop app](https://ollama.com/blog/new-app) handles that on macOS and Windows. If you’re building an app that needs a local model endpoint, the Ollama API and its [official Docker image](https://hub.docker.com/r/ollama/ollama) work without Nekko. Both tools are free to run locally; [Ollama’s cloud pricing](https://ollama.com/pricing) applies when you use its hosted models.

## What Nekko adds to an Ollama setup

| What you want to do | How it works in Nekko |
|---|---|
| Work in a repository | Give the agent a project folder. It can read the surrounding code, make the edit and run the project’s tests. |
| Use a different model for another task | Keep Ollama for local work and connect a provider such as Claude or Gemini for tasks you choose to send to the cloud. Provider charges are separate. |
| Step away while a job runs | Get a notification when the run finishes, or [approve a waiting command from your phone](/docs/remote). The command runs on your computer. |

## What changes if Nekko runs the model, too?

When Nekko connects to Ollama, Ollama runs the model. We compared **Nekko’s own engine** with Ollama 0.40.11; we didn’t test the effect of connecting through Nekko. We asked Qwen3-8B to rename a function and return the entire 156-line file. Both made the correct edit. On an M5 Max MacBook Pro, Nekko returned the file in **2.5 seconds**; Ollama took **13.9 seconds** (median of eight requests per engine, 20 seconds of cooling before each, same Q4_K_M weights).

Most of the file was unchanged, so Nekko’s speculative decoding could copy stretches of the input and check them in one pass. That advantage shrinks when the model writes mainly new text. Ollama also started answering sooner in our separate Windows RTX 5090 test: on a fresh 8k-token conversation with Gemma 4 12B, time to first token was **1,280 ms for Ollama** and **1,719 ms for Nekko**.

## Rerun the edit with Nekko Bench

On an Apple Silicon Mac, clone [Nekko Bench](https://github.com/nekko-labs/nekko-bench) and start both servers with the same GGUF file. In the [Mac runner example](/docs/benchmarks#apple-silicon-results-nekko-bench), set the two `--target` values to your Nekko and Ollama `/v1` endpoints. Use `--workload code-edit --scenario burst --pause 20 --runs 8` and set `--model-file` to your GGUF path. If the servers use different names for that file, set `--target-model LABEL=NAME` for the one that differs. Run `python3 scripts/report.py` to see your timings. The [published report](https://github.com/nekko-labs/nekko-bench/blob/main/REPORT.md) includes the original runs.

[Download Nekko Agent](https://nekkoagent.com/#download) to try it with the Ollama server you already use.

## Keep Claude Code or change clients?

The [local Claude Code alternative guide](/docs/claude-code-alternative) compares using Ollama behind Claude Code with moving to a different coding client.
