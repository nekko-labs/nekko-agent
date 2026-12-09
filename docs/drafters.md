# Drafters

A drafter is a small, fast model that works alongside a larger one to make replies arrive faster. It is optional: the same model gives the same answers with or without one, just more slowly.

## How it works

A drafter guesses several tokens ahead, then the main model checks the guess in one pass and accepts every token it agrees with. When the guess is good (which it often is for predictable prose and code), the reply arrives several times faster than the main model could produce it alone. When the guess is wrong, the main model rejects it and produces the right token itself, with no change to the output.

The answer is always the main model's: a drafter only speeds up the delivery.

## The drafters Nekko supports

Nekko ships a catalog of tested combinations of base model, engine and drafter, each with measured numbers from [nekko-bench](https://github.com/nekko-labs/nekko-bench). The combinations for Qwen3.8-27B are described below.

### MTP (Multi-Token Prediction)

**What it is.** The model's own built-in speculation layer, trained into the weights. When a model ships with MTP layers, Nekko and flyx can use them without a separate download.

**Engine.** llama.cpp (the Nekko engine) and flyx both support MTP for Qwen3.8-27B. The llama.cpp version also applies prompt-lookup (n-gram) speculation on top.

**Numbers (RTX 5090).** `llama/mtp`: 182 tok/s website, 143 tok/s short chat, 23.4 kJ per 10,000 tokens. `flyx/mtp`: 319 tok/s website, 182 tok/s chat, 15.7 kJ per 10,000 tokens.

**Risks.**
- Speculative decoding increases VRAM usage. At 64K context, the GPU allocation is about 25.5 GB vs 22.7 GB for the base engine on RTX 5090 (each figure includes about 3 GB of desktop overhead).
- The flyx engine (enwove/flyx) is newer and far less tested than llama.cpp.

**Best for.** Long structured replies such as essays, documentation and code files. MTP provides less benefit on short chats where few tokens are generated.

### DFlash 2

**What it is.** A block drafter trained by z-lab (z-lab/Qwen3.8-27B-DFlash2-GGUF) to match Qwen3.8-27B's output. A separate GGUF file is downloaded alongside the base model.

**Engine.** llama.cpp b12556 or newer (the Nekko engine) and flyx.

**Numbers (RTX 5090).** `llama/dflash2`: 251 tok/s website, 129 tok/s short chat, 16.2 kJ per 10,000 tokens. `flyx/dflash2`: 308 tok/s website, 151 tok/s chat, 18.1 kJ per 10,000 tokens.

**Risks.**
- Requires a separate download: z-lab/Qwen3.8-27B-DFlash2-GGUF (about 1.1 GB).
- Block drafters do not help short replies. llama/dflash2 is slower on 128-token chats than the Nekko default without a drafter (129 vs 143 tok/s).
- With a q8_0 KV cache the greedy output may not exactly match the base model. Nekko's current f16 KV default gives exact token parity.
- flyx is newer and far less tested than llama.cpp.

**Best for.** Long structured replies when you have already installed flyx or want a step up from the Nekko default on llama.cpp.

### DSpine

**What it is.** A block drafter from Tencent (tencent/Qwen3.8-27B-DSpine-b16). DSpine is a SafeTensors checkpoint, not a GGUF file; flyx loads it natively. llama.cpp does not yet support DSpine (ggml-org/llama.cpp#31941).

**Engine.** flyx only.

**Numbers (RTX 5090).** `flyx/dspine`: 397 tok/s website, 124 tok/s short chat, 13.6 kJ per 10,000 tokens. This is the Nekko team pick for RTX 50 series cards.

**Risks.**
- DSpine's 16-token blocks do not help short replies. flyx + DSpine is the slowest flyx option on 128-token chats (124 vs 182 tok/s for flyx MTP).
- Requires a separate checkpoint download (tencent/Qwen3.8-27B-DSpine-b16, about 3.8 GB).
- Requires flyx; not supported by llama.cpp.
- flyx is newer and far less tested than llama.cpp.

**Best for.** Long, structured replies on RTX 50 series cards. The largest speed gain of any drafter Nekko has measured.

### Basalt packs

**What it is.** Basalt serves its own NVFP4 quantization of a QAT checkpoint, with a built-in MTP layer and DFlash 2 drafter. The pack is a single download that carries everything Basalt needs.

**Engine.** Basalt only. Basalt is a third-party engine (jesdga95/basalt) for NVIDIA RTX 50 series cards. Basalt integration is in progress; see [Engines](engines.md).

**Numbers (RTX 5090).** `basalt/pack`: 353 tok/s website, 183 tok/s short chat, 14.9 kJ per 10,000 tokens.

**Risks.**
- Basalt serves its own NVFP4 quantization, not the GGUF Q4_K_M the other combos use, so decode values are not directly comparable across combos.
- Basalt is newer and far less tested than llama.cpp.
- RTX 50 series only.

## Choosing a drafter

A drafter is picked in the base model's setup, at the top of the model in **Models**: **Draft model** lists the drafts on disk that can run with it. A drafter repository from Hugging Face (search, or the **Drafts** tab) downloads on its own and names the base models it is made for. Nekko matches a drafter to a base by name; the engine checks the pair when it loads.


The **Ways to run** section on each supported model's page shows every drafter combination, with our measured numbers and the tags Nekko applies:

- **Recommended** is the Nekko team's pick for this model and GPU, from the [nekko-bench](https://github.com/nekko-labs/nekko-bench) results.
- **Fastest** is the combination with the highest decode speed measured for this GPU.
- **Most reliable** is the combination the team considers most stable: llama.cpp with the model's built-in MTP, no separate downloads, and exact greedy parity with the base model.

If your GPU has no measurement, the tags come from the picks for the nearest GPU class. When there are no results at all, pick based on the description above.

## Benchmarks

All numbers come from [nekko-labs/nekko-bench](https://github.com/nekko-labs/nekko-bench). The bench harness runs on real hardware and publishes the raw results. If you have a GPU not in the results, run the harness and open a pull request.

**Workloads.**
- `website`: three representative web-writing prompts. The headline number.
- `chat`: three 128-token short-chat replies.
- `code-edit`: three code-editing tasks.
- `agents`: 15 lightweight agent harness tasks (pass rate and wall time, not tok/s).

**Energy.** `kJ/10k tokens` is kilojoules per 10,000 tokens of output, measured from the GPU's power draw during the decode phase. Lower is better.

## See also

- [Engines](engines.md): what llama.cpp, flyx, Basalt and MLX-LM are and how to install them.
- [Running models locally](local-models.md): how to download and load a model.
- [nekko-labs/nekko-bench](https://github.com/nekko-labs/nekko-bench): the raw bench results, methodology and how to contribute your own GPU's numbers.
