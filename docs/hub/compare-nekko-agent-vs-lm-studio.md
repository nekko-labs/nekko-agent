# Nekko Agent vs LM Studio: two ways to work on a project

Suppose you ask an agent to fix a failing test, then leave your desk. With Nekko Agent, you can see the run on your phone, read a request to execute a command, and approve or deny it there. The files and tools stay on your computer. If you’d rather dictate edits to a document or have an agent operate an app while you watch, [LM Studio’s Bionic](https://lmstudio.ai/) is built for that work.

## Which parts of your setup do you want to keep?

| If you care about… | What to choose |
|---|---|
| Models you’ve downloaded in LM Studio | Keep them there. [Connect LM Studio’s local server to Nekko](/docs/local-models#servers-you-already-run) to try Nekko on a project without downloading the weights again. |
| A choice of cloud providers | Nekko lets you work with local models and connect providers such as Claude or Gemini. Bionic offers its own selection of hosted open models. |
| Running models for an application | LM Studio has [Python and TypeScript SDKs and a headless runtime](https://lmstudio.ai/docs/developer). If your application already uses those libraries, there’s no need to change it to try Nekko. |
| Reviewing how the agent works | Nekko Agent’s desktop app is MIT-licensed. LM Studio publishes its SDKs as open source; its desktop app has [separate terms](https://lmstudio.ai/app-terms). |

## How long did the same edit take?

We asked Qwen3-8B to rename a function and return the whole 156-line file. Every engine made the correct edit. On an M5 Max MacBook Pro, the median time over eight requests per engine, with a 20-second pause before each, was:

| Engine | Time to return the edited file |
|---|---:|
| Nekko’s built-in engine, GGUF | **2.5 s** |
| LM Studio 0.4.16, MLX | 11.4 s |
| LM Studio 0.4.16, GGUF | 14.6 s |

The GGUF runs used the same Q4_K_M file; MLX used a smaller 4-bit version of the model. Nekko’s default speculative decoding helps on this edit because most of the output repeats the original file. For ordinary chat without speculation, LM Studio’s MLX engine generated tokens 22–27% faster than plain llama.cpp on this Mac. We didn’t test Nekko’s MLX engine, and these tests don’t rate either agent’s answers.

## Try the comparison on your Mac

[Nekko Bench](https://github.com/nekko-labs/nekko-bench) publishes the runner, prompts and raw results. To repeat the GGUF comparison on Apple Silicon, load the same file in Nekko and LM Studio, start each local server, and follow the [Mac runner example](/docs/benchmarks#apple-silicon-results-nekko-bench) from a clone of the benchmark repo. Use each server’s `/v1` URL as a `--target`, supply your model name and file, and select `--workload code-edit --scenario burst --pause 20 --runs 8`. Use `--target-model LABEL=NAME` if one server calls the model something different. Then run `python3 scripts/report.py`. To see whether the edit predicts your experience in chat, repeat with `--workload chat-short`.

[Download Nekko Agent](https://nekkoagent.com/#download) or see [how phone approvals work](/docs/remote).
