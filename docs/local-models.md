# Running models locally

Nekko Agent runs models two ways: with its **own engine**, which needs nothing else
installed, or by driving a server you already run (Ollama, LM Studio, vLLM). Either way
it loads a model with the settings you choose and tells you honestly whether it will fit
before you wait through the load. This is what the Models page shows you and why.

For supported models, the model's page shows **Ways to run**: a list of tested combinations of engine and drafter, each with our measured numbers. In the **Models** list, a model opens under its own row, with its file's load settings already showing, and its ways to run are ordered for the engine you use: that engine's ways first, fastest first, a line when another engine runs it faster, and the rest folded under **On other engines**. See [Drafters](drafters.md) for what a drafter is and how each one works.

An opened model starts with its **setup**: the variant, the **Engine** it loads on and its **Draft model**, side by side. Each pick is saved for that file and used by every load, so different models can run on different engines (llama.cpp for one, flyx for another). The Engines block still sets the default a model uses until you pick. Search covers every file type by default (**All formats**), and **Drafts** lists draft models. A drafter downloads on its own even before its base model is here; opened, it links to the base models in the list it is made for, and once both are on disk you pick it as the base's **Draft model**.

In a chat, the model menu lists this computer's models first, loaded ones at the top, with **Load** and **Unload** on each row and the memory in use under the computer's name. The sliders button on a row opens its details beside the list: memory with the model loaded, context, where the file is, and its engine, draft model and other settings. Models on your other connected computers are listed under each computer's name. Press **Local** or **Cloud** to fold that part of the list. Drag a name to change the order.

In the desktop chat picker, if a load setting fails to save, use **Retry save** or change another load setting to retry it. A newer choice saved in the model’s setup takes precedence for that setting.

## Create and edit photos

Open **Photo** to make pictures from a prompt. If you do not have a picture model yet, choose one of the models picked for your computer and press **Download and set up**. Nekko handles the model and its supporting files; they are not separate models you need to choose yourself. The image engine is also installed when needed. Downloads are shared with the **Models** list, where they lead the list with their progress and a cancel button.

You can also find **Create pictures** and **Edit photos** recommendations in Models, or filter the model library to **Pictures**. Pictures and Video list the models Nekko has set up, which download with their supporting files and start. A search can find others: they wait behind **Show more from Hugging Face**, limited to well-known publishers, and may need extra files or not start. Open a downloaded model to see its setup checklist: model, supporting files and image engine. **Finish photo setup** installs missing parts. “Ready” requires both supporting files and the engine; a custom model without a known file set remains an advanced, unverified setup. A model that only edits is labeled accordingly.

**Qwen Image 2.1** downloads its text encoder and compact decoder as part of setup. If the weights are already on your computer, open the model in **Model Server** and choose **Finish photo setup**. Only missing supporting files are fetched. The compact decoder may produce slightly different detail from the official VAE. To use the official VAE instead, open **Official VAE (optional)** in the same panel, read the license, and confirm that your use is for noncommercial research or evaluation. Nekko fetches it directly from the publisher’s repository only after that confirmation. If the model is already loaded, unload and reopen it to use the official VAE. Models without a verified download recipe still need compatible files supplied manually.

A new Photo chat opens on a message box with **Model**, **Shape** and **Advanced** in its bottom bar. Shapes are named for where the picture goes: Square for icons and profile pictures, Wide (16:9) for YouTube thumbnails and backgrounds, Tall (9:16) for phone wallpapers and stories, Landscape (4:3) for photos and slides, and Portrait (3:4) for posters and prints. Existing custom sizes stay unchanged. With no picture model yet, the box walks you through three steps first: choose a model, download it, then describe your picture. **Advanced** contains Steps, Prompt guidance (CFG) and Seed, with a short explanation and **Restore model defaults**. You do not need to adjust these to begin.

To edit, attach, paste or drop a photo and describe the change, or press **Edit** under a picture in the chat. Nekko offers an edit-capable model if the current model cannot edit. The source stays on the user message; the reply is a new image, not an overwrite. Model output may change details, so review it before relying on precise edits. Masks and selective retouching are not offered.

On the iPhone, an image chat edits the same way: **+ → Photos to edit** (or Paste image), then describe the change, or tap **Edit** under a made picture (not under a clip). Up to four photos, scaled to 1,536 px on the long side. The edit runs on the computer and needs it online; if the chat's model can't edit photos, the computer says so in the chat.

Generation runs on the Nekko computer. Setup downloads model files from Hugging Face and the image engine from GitHub; it does not send those sites your prompts or photos. After you have made three pictures with a model, Models shows how long one takes on your computer ("25 s a picture here"): the median of your recent ones, at the sizes you used. Memory-fit estimates are not measured speed or output-quality guarantees.

### Short video clips (experimental)

Nekko can make short clips on your computer with **Wan 2.2 TI2V 5B**. In **Models**, **Best for this machine** lists it under **Create video clips** when your computer can run it: it needs a graphics card or Apple Silicon with enough memory, and is never suggested for running on the processor alone, where a clip would take hours. Download it like any other model; its supporting files come with it.

Choose it as the model in a Photo chat and describe the clip. Attach a photo to use it as the first frame. A clip is about two seconds (33 frames at 16 frames a second) in your chat's shape, or the photo's, at about 832×480. It appears in the chat as an animated picture, with its length beside it. The progress line shows the sampling steps, and **Stop** cancels the clip on the engine.

The agent in a chat on this computer can start a clip too (not in incognito or offline chats). It answers at once and the chat is free while the clip is made; when it is ready, the chat wakes with where the clip was saved, and the agent carries on. Stopping the chat, or cancelling the clip's watch, stops the clip.

With **OpenRouter** as a provider, the agent can also make a clip with a cloud video model such as Veo, on your OpenRouter account. Before anything starts, Nekko asks you to pick the length, whether it has sound, and the resolution, with the price of each choice (the shortest, silent, lowest-resolution clip is suggested), then asks you to confirm the total, even in YOLO. A cloud clip cannot be stopped once it has started: stopping the chat stops the waiting, but the clip is still made, charged and saved. Its cost counts in the **Budget** monitor.

### Vector graphics (SVG)

For a logo, an icon or a flat illustration that has to scale or be edited, ask the agent for an SVG. There are three ways, and **Settings → Agents → Pictures** shows which you have under **Vector graphics (SVG)**:

- **Recraft through OpenRouter (recommended).** With OpenRouter as a model provider, Nekko uses Recraft's vector model, the best there is for this: clean shapes you can edit. It asks first with its price (about $0.08 a picture), on your OpenRouter account.
- **Traced on this computer (free).** Without OpenRouter, Nekko makes a flat-style picture with your local picture model and traces it into an SVG. Good enough for simple flat art; cruder than a real vector, and heavy on detailed pictures. The result says it is a trace.
- **Written by the agent.** For a simple icon or a diagram, the agent can write the SVG code itself, with no picture model at all.

Whichever way it comes, the SVG is checked first: scripts, event handlers and links to other sites are removed. The chat shows a preview, and the agent gets the SVG code. To use it in a site, ask the agent to save it in the project (for example `assets/logo.svg`) and reference it like any image, `<img src="assets/logo.svg" alt="…">`, or to paste the code inline so you can change its colours with CSS.

### Pictures from any chat

When your computer has a picture model ready, the agent in any chat on this computer can make and change pictures with it: ask for an illustration, an icon or a mock-up while you work. The picture appears in the chat and the agent can look at it to check the result. Ask it to save the picture in the project (for example `assets/hero.png`) and it saves a new file, asking first in the same way as for any other file it writes. Nothing leaves your computer and making a picture asks nothing.

The agent uses the chat's picture model if you chose one, then the one in **Settings → Agents → Pictures** (Automatic by default), otherwise the first ready one that can do the job. Only one picture or clip is made at a time on your computer, so a second one waits. When a picture model has to push the chat's own model out of memory, it is unloaded again once the picture is done, and the chat's model loads again for the next reply. Sandbox chats do not have these tools.

If you have added **OpenRouter** as a provider, the agent can also use its picture models (for example Nano Banana or FLUX): they are on your OpenRouter account and paid from your OpenRouter credit, not by Nekko. The agent uses one only when it is named: ask the agent for that model (the Settings picture list shows only this computer's models for now). Every paid picture asks first with its price, even in YOLO; approving allows paid pictures in that chat up to $1.00, after which it asks again. The prompt, and any picture being changed, is sent to OpenRouter and the model's provider. Offline and Local only chats never use them. What they cost (OpenRouter's own figure) counts in the **Budget** monitor's actual spend, with a **Paid pictures** line when there were some in the range.

In a **Claude Agent** chat (Claude Code), the agent gets the same tools when Claude Code runs on an Anthropic API key or a cloud account: it sees the picture, and Nekko keeps the file in its own data folder and tells the agent where, so Claude Code can copy it into the project with its own tools. On a **Claude plan** these tools stay off for now: Anthropic has not yet approved Nekko's tools inside Claude Code on a plan. Until it does, make pictures in a Photo chat or in a chat on another model (a local model, ChatGPT, Gemini or OpenRouter). If you have Anthropic's own written approval, **Settings → Agents → Claude plan features** turns them on for your install.

## Your first local model

If you have never run a model here, Models > Local model server starts with one question:
what will you mostly use it for, **Everyday help** or **Writing code**. Each card names the
model picked for your computer and its download size. Press **Download and set up** and
Nekko fetches the model, plus the engine that runs it if you do not have it yet. You see
the download as steps with time left, and when it is done, **Start chatting** opens a chat
with that model. Nothing downloads until you press the button.

Want a different model, or already use Ollama or LM Studio? **Show all models and
settings** opens the full page described below. If Nekko finds models from another app on
this computer, or you have connected your own local server, the full page opens straight
away.

## The Nekko engine

Nekko Agent manages three engines for text models: llama.cpp (below), MLX-LM on Apple Silicon, and AirLLM for models bigger than your graphics card. [Engines](engines.md) compares them.

The engine is llama.cpp, managed by Nekko Agent. You press one button, a build comes down
from llama.cpp's own releases (about 30 MB for Vulkan or CPU, several hundred MB for
CUDA), and the app can serve models. Nothing
is downloaded before that press.

**Which build.** Picked from what the GPU probe actually found, not from the platform:
CUDA where `nvidia-smi` answers and the card can run it, Vulkan for any other GPU, Metal
on Apple Silicon, CPU where there is no evidence of anything else. A slow engine that runs
beats a fast one that fails to start. llama.cpp's CUDA build is CUDA 13, which needs a
GTX 16 / RTX 20 series card or newer (compute capability 7.5) and driver 580 or newer, so
an older card or driver is recommended Vulkan and told why. The picker says CUDA is
roughly 15-20% faster than Vulkan on NVIDIA (a rough public figure, not yet measured on
our hardware); it is also the bigger download, about 550 MB on Windows with NVIDIA's CUDA
runtime against Vulkan's 30 MB. A supported NVIDIA machine on a Vulkan or CPU build is
offered **Switch to CUDA** on the Model server card. Every other build
for your machine stays in the list if you disagree. If you already have a `llama-server`,
point at it instead: Nekko Agent will run it and never update or remove it.

**Keeping the engine current.** Each version of Nekko Agent is built and tested against one llama.cpp release. If the engine Nekko Agent downloaded for you is older than that release and far behind (about a month of releases: the pin moves several times a day, so a few days behind is not worth a download), or a model in your library cannot run without a newer engine, the Model server card says so ("A newer engine (b12470) is available. Yours is b11224." or "2 models in your library need a newer engine.") and offers **Update**. The **Update engine** button on a model's own row works either way. Update downloads the current release of the same build you already have, stops the server while the new files swap in, and leaves your models alone; switch the server back on when it finishes. Nothing is downloaded until you press it. If the engine is broken, **Repair engine** comes first, and **Switch to CUDA** does the update as part of switching. An engine you pointed Nekko Agent at yourself, or one found on your PATH, is never checked or updated.

**Models the engine cannot run.** Two things in a model file can depend on which llama.cpp you use, and the Models page says so on the row instead of showing a GPU fit:

- *A weight format llama.cpp does not know.* Some publishers (PrismML's `PQ2_0` Ternary Bonsai, for one) ship files made for a modified build of llama.cpp. (PrismML's `PTQ1_0` files are stock now: llama.cpp b13302 and newer read them, and an older engine says **Needs a newer engine**.) The engine Nekko Agent downloads is stock llama.cpp and refuses them, so the row says **Can't run here**, and loading is refused before anything starts. A weight type only just past what this llama.cpp knows may simply be newer than the engine, so that is a warning instead: the load is tried, and the engine update on the Model server card is the fix if it fails. If you point Nekko Agent at your own `llama-server`, the file is not refused: the row carries a warning that the file needs a modified build, the load is tried, and llama.cpp's own error is shown if it fails.
- *An engine too old for the file.* Files with PrismML's `prism.hadamard` header need llama.cpp b11556 or newer. An older engine loads them without any error and produces garbage, so Nekko Agent marks the file **Needs a newer engine**, refuses the load and tells you to update the engine from the Model server card. If you pointed Nekko Agent at your own `llama-server`, you only get a warning, whether its version reads older or cannot be read: a modified build (such as PrismML's) can run these files whatever its version number says.
- *A model newer than the engine.* When a model finishes downloading, Nekko Agent asks the engine to read the model's tokenizer and architecture, which takes about a second (Qwen4's tokenizer, for example, is unknown to llama.cpp builds before b12969). If the engine cannot read it and a newer engine build is available for Nekko Agent, the engine update downloads as part of the same install, and the model is ready when both finish. If even that build cannot read it, the Model server card says so and offers **Get newest llama.cpp**, the latest llama.cpp release, which you install only if you choose to. A `llama-server` you pointed Nekko Agent at is never checked or updated this way.

When a file has both problems and you use the engine Nekko Agent installed, the weight format is the reason shown, since updating would not help. The same check applies whether you load from the Models page, on start, from the phone or from the CLI.

*A build that runs, in the same repo.* When a file is refused for its weight format and Nekko Agent knows the Hugging Face repo it came from, its row looks in that repo for a build of the same model the engine can run (a standard llama.cpp quantization such as `Q2_0` or `Q4_K_M`, the smallest one that is not full precision) and offers it: "A build that runs here is in the same repo: Q2_0, 7.1 GB." with a **Download** button. This is the ordinary Hugging Face download, so the projector comes with it and the file joins the same model on the Models page. The offer only appears when the repo really lists a file with this file's exact name; a folder name alone is not trusted. When the engine is also older than the file's maker asks for (b11556 for Ternary Bonsai), the row says to update the engine first and has an **Update engine** button; the downloaded file would otherwise be refused as **Needs a newer engine**. It uses the model details Nekko Agent already fetches when you open a model, so it makes no extra requests and nothing is fetched in the background.

*The list of builds says the same.* Under a model's details, the **Variants** list shows each build of the repo with what the engine makes of it: **Can't run here** for a build in a format it cannot run, **Needs a newer engine** for one that needs a newer engine, in place of the size-based fit, and such a build is never the suggested one. To know a build's format before you download it, Nekko Agent reads the first few MB of that one build, when you click its row or press its **Download** (and a Download of a build the engine cannot run is stopped, with the reason). Opening the page reads nothing, and a build you have not opened keeps its size-based fit. What a build's header says is kept in the app's data folder (`catalog/gguf-headers`), one small file per Hugging Face file hash, so each file is read once, ever, however often you come back.

**No Visual Studio, ever.** The Windows builds of llama.cpp and stable-diffusion.cpp, and
Nekko's own engine daemon, need the Microsoft Visual C++ Runtime (`MSVCP140.dll`,
`VCRUNTIME140.dll`), not Visual Studio. The installer carries those DLLs beside the daemon
(about 1 MB), and on a PC without the Visual C++ Redistributable they are copied in beside
the engine before it starts. If an engine still dies for a missing DLL, the error says so
and links Microsoft's 25 MB redistributable.

### Engines

On a paired iPhone or Android phone, changing **Engine** in a model’s settings updates the controls without saving. Compatible edits stay pending. To resolve incompatible edits, switch back or choose **Discard incompatible edits**. If a retained draft is unavailable for the new engine, choose **None** or a compatible draft before tapping **Save for next load**.

An engine is the program that runs a model. **Models > Local model server > Engines** lists every engine Nekko knows, one group per kind of model. It starts folded and names the engine in use; click it, or **Engines** in the side menu, to open it.

| Engine | Runs on | Runs |
| --- | --- | --- |
| llama.cpp | Every computer | Any GGUF model |
| flyx | Windows or Linux with an NVIDIA RTX 30 series card or newer (driver 580 or newer) | GGUF models of the Qwen3.5, Qwen3.8, Qwen3, Qwen4Exp and Inkling 2 families; other GGUFs load on llama.cpp |
| Bloomery | Windows or Linux with an NVIDIA RTX 30 series card or newer (driver 580 or newer), or a DGX Spark | Mixture-of-experts GGUF models bigger than the card (Qwen, DeepSeek, GLM, MiniMax and more); a GGUF it does not serve loads on llama.cpp |
| MLX | Apple Silicon Macs | MLX models |
| oMLX | Apple Silicon Macs | MLX models, with batching and a prompt cache kept on disk |
| Basalt | NVIDIA RTX 50 series cards | Its own model packs |
| squid5090 | Linux with an NVIDIA RTX 5090 | Inkling 2 Mini |
| stable-diffusion.cpp | Most computers | Photo and video models |

- The engine **in use** has a green dot. Nekko loads a model on it whenever it can run that model; a model only another engine can run still loads on that one, so a GGUF file keeps working while MLX is in use.
- **Use** switches to another installed engine. **Install** downloads one your computer can run, and shows the size first. **Uninstall** (on hover) removes an engine Nekko installed; your models stay.
- An engine your computer cannot run stays in the list with the reason: "macOS only", "NVIDIA RTX 50 series only", "NVIDIA RTX 5090 only".
- **Fastest** and **Most stable** compare the engines your computer can run. They are a guide, not a measurement of your models. On a Mac, llama.cpp is marked Fastest because Nekko runs it with speculative decoding, which our [benchmarks](/docs/benchmarks) measured well ahead of MLX; MLX is marked Most stable. If you never choose, the fastest installed engine is in use.
- oMLX and squid5090 are listed but cannot be started by Nekko yet; on a computer that could run them they say "Not in this version of Nekko yet".
- Basalt is a managed engine on RTX 50 series hardware: Install adds it (with its CUDA runtime) and it runs the `.basalt` packs in your library, listed as "Basalt pack". It is not part of Fastest or Most stable. See [Basalt](engines.md#basalt).
- AirLLM (added by #3662 while this was open) is a row with Install and Uninstall only; it is never in use.

Finding a new model follows the engine in use: press **Use** on MLX and a search covers MLX checkpoints.

**System models** is a separate section below Engines and above the local library, even before you download a chat model. It holds the on-device speech engines for dictation. Selecting a speech engine here does not change your default chat model.

**One list, one search.** Under **Models**, one box searches both the models you have and Hugging Face. The list leads with anything downloading (with its progress and a cancel button), then the models on this machine that match, then, under **From Hugging Face**, the ones you can download. The menu beside that heading sorts them by **Best match**, **Newest** or **Most downloads**. Any row opens in place: a model you have opens to its variants and settings, a new one to its builds, each with **Download**. Each installed row shows what it does, the parameter count when known, the disk size, and whether it fits on your GPU. A failed load shows a warning and its explanation. Use the **star** to put a model in your chat picker’s favorites, or the **check** to make a chat or vision model the default for new chats. The **trash** deletes files managed by Nekko that the engine can remove; files borrowed from another app stay untouched. When a family has more than one variant, choose the family and use the controls on the exact variant. Select a model for GPU and context details. Models currently in memory appear above the library under **Loaded models**. The agent server (for the CLI and MCP) is in **Settings > Connectors and tools > Agent server**.

**Best for this machine.** The **Best for this machine** tab after
**Video** shows a pick per task (chat, coding, a small fast model for routing, embeddings,
vision) made for this machine's GPU and memory, in place of the model list.
Each pick says what it costs before you download it: its parameters, the memory it takes out
of what the machine has for models (a bar shows the weights and the context separately), the
download size, how much context fits in what is left, and the speed to expect. **Quants** lists every build of that model with the same figures, so you
can trade a little quality for a longer context, or the other way round.

**Speeds.** A speed is the average over a typical reply: reading about 1,000 new tokens (your
message and a file or tool result), then writing 500, some 8,000 tokens into a conversation.
Hover it for its parts: how fast the prompt is read and how long until the first word, how fast
the reply is written at the start and deeper in, and the hardware and calibration behind each.
Writing is bound by the memory bandwidth of the GPU (or of system RAM, which Windows reads from
the memory modules), reading by its compute, both calibrated on our llama.cpp benchmarks. A speed with no `~` was measured with that file on that kind of hardware, a
`~` speed is estimated, and "rough" means the estimate was calibrated on a different kind of
hardware, or the model is a mixture of experts sized from its name. Every build on a model's
page shows the same average beside its size, before you download it; a build too big for the
graphics card is estimated split between the card and system RAM, as the engine loads it. Speeds leave out speculative decoding, which
Nekko turns on by default and which writes replies that repeat text (code edits) several times
faster. Once you have used a model, "here" marks the speed
your own replies ran at (the median of the last 20), which then also decides whether it is fast
enough to stay the pick. A GPU we have no figures for gets no speed rather than a guess. When nothing fits that is fast enough for a task, the pick is the fastest
that fits and says so. The list comes with the app and works offline; **Check this
machine again** re-reads the hardware after a change. When a new GPU, or a newer version of the list, puts a better model within reach
than the one you have for a task, a card above it says so ("A better coding model now fits
your 16 GB GPU") with the model it would replace; **Not now** puts it away until the next
change.

**Where models come from.** A short curated list answers "what should I run"; search
covers everything else, straight against Hugging Face with no account. Each model expands
into its real builds with their real download sizes. Downloads resume after an
interruption and only land once the file parses as a GGUF, so a half-finished model never
shows up looking complete. A GGUF you already have is adopted without being copied, and
pointing the models folder at an existing library adopts everything in it.

**Model folders.** Folded above the list, **Model folders** shows every folder Nekko scans: its own (where downloads go) and the ones it found from Ollama, LM Studio, Jan and other apps. Open a folder to see the models found in it. Switch a folder off to stop scanning it, remove it, or **Add a folder** by its path. Folders Nekko recognises that the list does not cover yet appear under **Also on this machine**.

**Searching for a new release.** A search asks Hugging Face for both the most downloaded and the trending matches, so a model released this week appears even before its download count catches up.

**One address, several models.** The engine serves on `http://127.0.0.1:11500/v1` by
default, with a `llama-server` process per loaded model behind it. Several models stay
resident; a request for one that is not loaded loads it; an idle one is evicted on a
timer; and the address survives every load and unload. It speaks three APIs on the same
models: OpenAI chat completions (`/v1/chat/completions`, for Cursor, Continue and most
tools), the OpenAI Responses API (`/v1/responses`, for Codex) and the Anthropic Messages
API (`/v1/messages`, for Claude Code). Name a model from `/v1/models`. Responses and
Messages are translated onto chat completions, so streaming, tool calls and images work as
the model allows, but the hosted tools of those APIs (web search, computer use) and
`previous_response_id` do not exist here.

**Use Claude Code.** Claude Code adds `/v1/messages` itself, so the base URL has no `/v1`:

```
ANTHROPIC_BASE_URL=http://127.0.0.1:11500
ANTHROPIC_AUTH_TOKEN=<the server's API key; any text when it has none>
ANTHROPIC_MODEL=<a model id from /v1/models>
```

With no `ANTHROPIC_MODEL`, Claude Code asks for names like `claude-sonnet-...`. The server
does not have those, so it answers with the model used most recently (and says which in an
`x-nekko-model` header); with nothing loaded the request fails and names the setting to
use. Set `ANTHROPIC_MODEL` (and `ANTHROPIC_DEFAULT_HAIKU_MODEL` for its small tasks) to pin
a model, which also loads it on demand.

**Use Codex.** Codex needs the Responses API. In `~/.codex/config.toml`:

```toml
model = "<a model id from /v1/models>"
model_provider = "nekko"

[model_providers.nekko]
name = "Nekko Agent"
base_url = "http://127.0.0.1:11500/v1"
env_key = "NEKKO_API_KEY"   # the environment variable that holds the server's key
wire_api = "responses"
```

**What stays loaded.** A model has to make room before it loads, in two ways:

- **The resident limit:** if the limit is reached, the least recently used idle model is
  unloaded first.
- **Free GPU memory:** if the engine can size the model and the GPU reading says it will not
  fit, idle models are unloaded, least recently used first, until it fits. On Apple Silicon
  this is unified memory. If nothing idle is left, the model loads anyway and the log says
  it may not fit.

A model marked **Keep resident** in Model Server is never unloaded to make room for
another. If every slot is busy or kept resident, a new load is refused with a message
that says so.

A paused background automation keeps no request open, so its model counts as idle: it
goes on the idle timer, or sooner when a chat of yours needs the room.

**From the Local models monitor.** The **Local models** monitor in the Monitors panel lists
what is in memory, picture models included, each with **Unload** and **Settings**, and
**Unload all** when more than one is loaded. Below that it offers up to four **Starred** and
three **Recent** models that are not loaded, each with **Load** and **Settings**. Star a model
with the star beside its name, here or in the model picker. Recent is the models this app
saw in memory and the models your local chats used, newest first. **Load** uses the model's
saved settings, or the recommended ones when it has none, and starts the engine if it is
stopped.

**From the chat model picker.** Loading from a connected computer uses the settings
saved for the model on that computer. In this computer’s model details, typed context
values save on Enter or when you leave the field. Slider changes save when the slider
rests, or when you close the details or switch models.

**Installed model cards.** **Format** and **Supports** show how each model is packaged and what it can do. The collapsed card previews estimated load memory or shows a striped comparison with the on-disk weights. Open the model name to see a single memory breakdown, followed by the context slider, which moves in 10k steps and also stops at the recommended value. A vertical bar marks the current setting; if it differs from the recommended value, a smaller tick marks the recommendation. Known context allocations resize as you change the setting; a dashed section means part or all of the estimate is unknown. **Load** still uses saved settings, and **Load when the engine starts** is in the expanded card.

**Unreadable GGUF files.** If a file previously appeared unreadable but now has a valid header, the library can recover its model details on the next scan without redownloading the weights or resetting its saved settings.

**Deleting models from another folder.** Check the source and path in the required confirmation: deleting a model may make it unavailable in the app that downloaded it. The action leaves shared companions alone. For a Hugging Face-style MLX cache, it removes weight links, not the files they point to. For Ollama, it removes only the selected tag manifest; use Ollama to manage the retained blobs if you need to reclaim disk space.

**Reading the VRAM bar.** In a model family’s GPU facts, the bar starts with the model and adds the extra memory for minimum, recommended and maximum context. When everything fits, a plain grey tail is memory left after maximum context. When the full context does not fit, a red striped **Required for full context** segment replaces Maximum and shows how much more VRAM it needs, and a white line labelled with the available memory shows where your free VRAM ends. Everything to the left of that line fits now. Hover a band or focus its label for the numbers.

**Configuring a load.** A model's drawer leads with a **memory meter**: graphics memory
(VRAM) and system memory (RAM) as two bars, each split into other apps, this model (its
weights, its context, its working space) and what is left, plus a line when part of the
model is read from your SSD. It is the planner's answer for exactly the settings below, and
the launch passes that placement to llama.cpp as is, so what loads is what the meter showed.

**Use recommended settings** picks the fastest setup that fits: GPU only when the model fits
there, otherwise the lightest hybrid split at 32K of context, then as much context as that
split allows. "What this chose" explains each choice in a sentence. A model with no saved
settings opens with the recommendation applied.

Then come **Run on** (GPU only or Hybrid) and **Context** (per session). In Hybrid, **How to
split it** offers ready-made recipes:

| Preset | What it does | llama.cpp flags |
| --- | --- | --- |
| Custom | You choose how many layers go on the GPU. | `--n-gpu-layers N` |
| Fill the GPU, rest in RAM | Mixture-of-experts: as many experts on the GPU as fit at this context, the rest in RAM. Dense models: attention and context on the GPU, the feed-forward of some layers in RAM. | `--n-cpu-moe N` / `--n-cpu-ffn N` |
| All experts in RAM | Only the core on the GPU, the most room for context, plus a cache of the busiest experts in spare VRAM. | `--cpu-moe --moe-cache-mib N` |
| Long coding sessions | The most context in compact memory, experts in RAM, and a model's n-gram lookup table left on the SSD. | `--n-cpu-moe N -ctk q8_0 -ctv q8_0 --lazy-mode on` |
| Context in RAM | The whole model on the GPU, its KV cache in system RAM. | `--no-kv-offload` |

The mixture-of-experts presets work because such a model uses only a few of its experts for
each word: the experts are most of the file and few of its reads, so they can live in RAM
while the GPU does the rest. Some models also ship a large n-gram lookup table they read a
few KB of per word; with the file memory-mapped it stays on the SSD.

**More controls** holds sessions at once (with a recommended number), memory precision (the
KV cache type, from most reliable to fastest) and keep in memory (load when needed, keep
loaded, pin in memory; none of them move the work off the GPU). **Expert** holds every
remaining flag, each with a sentence and the flag it sets. Controls a build does not support
fall back to `--override-tensor` patterns or are left out. Edits are saved for this variant as you make them. A running copy keeps its old settings until you reload it.

### Use DFlash2 with stock Qwen3.8-27B

DFlash2 is an optional second model that guesses several tokens at once for the main model to check. Use it only with the original `Qwen/Qwen3.8-27B` checkpoint (a quantized copy is fine), not a fine-tune, merge or different Qwen release. Use a target and draft from the same row:

**On an NVIDIA card, Nekko downloads the DFlash2 drafter (1.1 GB) automatically** after you download a stock Qwen3.8-27B GGUF, and drafts with it by default. This happens once per library, under the **Connections** switch (turning Connections off or setting it to blocked prevents the download). To stop drafting with it, open the model’s load drawer and choose **None** under **Draft model**; the head stays in the library but is no longer used. Nekko will not re-download it even if you delete it manually -- it records the first fetch in the engine settings so a deletion is a deliberate choice.

In the catalog, a verified draft or GGUF LoRA shows **Download draft only** or **Download adapter only**. If its verified base is not already in My models, **Download both** names the compatible build and shows the combined download size before you choose it. Neither action loads the model or changes its settings. If the catalog cannot verify a compatible installed or downloadable base, it explains why instead of offering a download. The publisher’s training checkpoint is not necessarily a downloadable build for the local runtime.

| Format | Stock target | Matching draft | Runtime |
| --- | --- | --- | --- |
| GGUF | `Qwen3.8-27B-Q4_K_M.gguf` from [lmstudio-community/Qwen3.8-27B-GGUF](https://huggingface.co/lmstudio-community/Qwen3.8-27B-GGUF) | `Qwen3.8-27B-DFlash2-Q4_K_M.gguf` from [z-lab/Qwen3.8-27B-DFlash2-GGUF](https://huggingface.co/z-lab/Qwen3.8-27B-DFlash2-GGUF) | On NVIDIA, Nekko downloads and uses this automatically (see above). On other hardware, download it manually and select it in the drawer. |
| MLX | The full [mlx-community/Qwen3.8-27B-4bit](https://huggingface.co/mlx-community/Qwen3.8-27B-4bit) folder | The full [incoai/Qwen3.8-27B-DFlash2](https://huggingface.co/incoai/Qwen3.8-27B-DFlash2) folder, with `config.json` beside its `.safetensors` weights | Apple Silicon only. Install `mlx-vlm==0.8.1` separately and put its `mlx_vlm.server` executable on the **Model Server daemon’s** `PATH` before starting it. A terminal that finds it does not mean a GUI-launched daemon can. Model Server’s regular MLX install (`mlx_lm.server`) is not this runtime. |

1. Download both yourself and place them under a folder the built-in engine scans. For example, use `<models folder>/chat/…` and `<models folder>/draft/…` for the GGUF files, or `<models folder>/vision/mlx-community_Qwen3.8-27B-4bit/` and `<models folder>/draft/incoai_Qwen3.8-27B-DFlash2/` for the MLX folders. Keep MLX model folders intact and keep their published names (or the managed `owner_repo` names); the daemon checks the target folder name and both configs. For an existing external library, add its parent folder instead of copying the weights. These are local paths, not Hugging Face repo IDs entered in the drawer.
2. Open the **target’s** load drawer in Model Server. Choose **Qwen3.8-27B-DFlash2** under **Draft model**. The draft is not a standalone chat model. If it isn’t offered, check that both models are in the local library, in the same format, and have the names/metadata above.
3. **Load model** (or **Reload with these settings**) applies the saved selection now. Future loads use it too. Choose **None** to stop using the head. Opening the drawer or loading a model with no head selected does not download either model or the DFlash2 runtime.

The head needs extra memory; benefit depends on how often the main model accepts its guesses. For ordinary MLX loads, use **None** and the regular MLX runtime. Ordinary drafts still use the existing picker and load settings.

**Measured GGUF behavior.** On a 64 GiB M1 Max with `b12556`, the draft raised aggregate decode from 12.10 to 19.59 tokens/s with **Full (f16)** cache, matching the target-only token IDs and text on all three short greedy prompts. With **Standard (q8_0)** cache, decode rose from 11.49 to 20.01 tokens/s, but the numbered-list reply differed from the target-only reply. Use Full (f16) to reproduce the parity check; neither result guarantees identical output on other prompts. This was a standalone server test, not a desktop or daemon test. See [the GGUF measurements](perf-history.md#follow-up-pinned-b12556-gguf-on-metal-3541-2026-11-27).

**Measured MLX behavior.** On a 64 GiB M1 Max, the public stock 4-bit target streamed with both the full BF16 DFlash2 head and the [upstream-recommended](https://pypi.org/project/mlx-vlm/0.8.1/) 4-bit/group64 conversion. The converted head used 71.9% less disk space for its weights and accepted 233 of 380 proposed tokens. Across the three short prompts, it decoded at 4.306 tokens/s versus 4.340 for the full head and 12.890 and 16.950 for the two target-only runs. The heads agreed with each other, but neither matched target-only greedy text. Leave **Draft model** set to **None** for target-only speed and output on this setup. If experimenting with MLX DFlash2 to save weight storage, keep the converted folder named `Qwen3.8-27B-DFlash2` under a different parent from the full head. See [the conversion command and measurements](perf-history.md#follow-up-4-bitgroup64-mlx-dflash2-head-3541-2026-11-27).

### Use DSpine with Qwen3.8-27B

DSpine is a drafter from Tencent (`tencent/Qwen3.8-27B-DSpine-b16`, Apache-2.0, a folder of `config.json` and `model.safetensors`, about 4 GB) that runs on flyx. It guesses a block of tokens for the stock Qwen3.8-27B GGUF to check. On an RTX 5090 it is the fastest way we measured to run this model ([nekko-bench](https://github.com/nekko-labs/nekko-bench)).

1. Install flyx (**Models › Local model server › Engines › flyx › Install**). It needs an RTX 30 series card or newer and driver 580 or newer.
2. Download the Qwen3.8-27B GGUF and the DSpine folder (`config.json` and `model.safetensors`) from Hugging Face, and put the DSpine folder under a folder the engine scans, keeping its published name.
3. Open the GGUF's load drawer, pick the DSpine folder under **Draft model**, and load. A load that carries the run option `qwen3.8-27b/flyx/dspine` does the same without the drawer.

Nekko lists the DSpine folder as a draft, not a model, so it never appears as something to chat with. It attaches only when you ask for it and only to the model it was made for: a Qwen-family GGUF with the same number of blocks as the drafter's target (64 for Qwen3.8-27B). A mismatch is refused with the reason and nothing loads. With no drafter asked for, flyx runs on its own built-in default. Choosing **None** under **Draft model** returns to that default.

**Google's Gemma 4 drafters.** Google publishes a small drafter for each Gemma 4 model (for example `mtp-gemma-4-E4B-it.gguf`, architecture `gemma4-assistant`). Put it in your models folder, open the Gemma 4 model's load drawer and choose it under **Draft model**. It runs only attached to that model. On an RTX 5090 it made Gemma 4 E4B about 45% faster on prose and 23% on chat. See [the measurements](perf-history.md#3897-googles-gemma-4-drafter-runs-as-mtp-instead-of-crashing-2026-12-02).

**8-bit memory limit.** The pairing check recognizes the LM Studio basename `Qwen3.8-27B-MLX-8bit` when the configs match. This is not a guarantee the weights fit: on a 64 GiB M1 Max, the public 8-bit copy hit a macOS memory-pressure warning before the target finished loading. The draft was not started, and the user's installed LM Studio copy was not tested. See [the 8-bit preload record](perf-history.md#unmeasured).

**Thinking** is on by default. For a built-in llama.cpp model, open **More controls >
Expert > Thinking** to turn it off for that model, then load or save the settings.
The preference applies across chats using that model and is not available for MLX.
Other connected local servers default to thinking on; models without reasoning may
ignore the request. There is no per-chat thinking switch in the composer. Cloud
models keep thinking on, regardless of any old chat-level off preference.

**Seeing what is loaded from anywhere.** The Agents view's **Panels** dock has a **Local
models** monitor, under Hardware: each model the engine holds in memory, whether it runs on
the GPU, split across GPU and CPU (with the layer count, in amber), or on the CPU, plus its
context and footprint. **Settings** on a row opens Model Server with that model's drawer
unfolded, with **More controls** open. The chat's
right panel has the same jump as **All settings** inside each model under Model settings.
Switch the monitor off in the dock's **Configure** menu. Changing a setting reloads the
model, which interrupts a reply it is generating.

**The Server tab** carries port, whether it is reachable from your network or only this
computer, an API key, allowed browser origins, how many models may be resident, the idle
timeout, load-on-demand, start-with-the-app, and the models folder. The defaults are
loopback-only with no key, which is safe; binding to the network is a deliberate act and
the app says what it means next to the setting. **A network bind requires a key**: the
engine refuses to listen on your network with the key empty, and picking **This computer
and my network** with no key set fills one in for you (a key you already typed is kept).
Send it as a Bearer token from the apps you point at the engine.

Because the engine holds the file, it reads the GGUF header directly, so the projection
below is **exact** for its own models where it has to report parts of itself as unknown
for somebody else's.

## Servers you already run

### What each one can do

They are not the same shape, and the app does not pretend they are.

| | Nekko engine | Ollama | LM Studio | vLLM |
|---|---|---|---|---|
| Start / stop from here | yes | yes | yes | **no**, connect only |
| Load a model on demand | yes | yes | yes | no, one model per process |
| Set context per load | yes | yes | yes | at launch only |
| Set GPU offload | yes | yes | yes | at launch only |
| Parallel slots | **per load** | restart required | no | at launch only |
| KV cache type | **per load** | restart required | no | at launch only |
| Reports per-model VRAM | **measured** | **yes** | no | no |
| Layer geometry for the planner | **from the file** | **yes** | no | no |
| Batch, threads, flash attention, rope | **yes** | no | no | at launch only |
| Installs the engine for you | **yes** | no | no | no |
| Downloads models for you | **yes** | yes | no | no |

Of the servers you bring yourself, **Ollama** is the most controllable and the only one
that reports its own CPU spill.
`/api/ps` gives both the model's total size and how much of it is in VRAM, and the gap
between those two numbers is exactly what did not fit. `/api/show` publishes the layer
count, KV head count, and embedding length, which is what lets the planner compute an
exact KV cache rather than an estimate.

**LM Studio** keeps most of its control surface in the `lms` CLI, so Nekko Agent drives
that: `lms server start` and `lms server stop` are a real lifecycle, and `lms load`
carries the context length and GPU share. It publishes no layer geometry anywhere, so
its projections are partial (see below). Driving it needs the CLI on the same machine as
the server, so a remote LM Studio can be read but not controlled.

Nekko Agent never opens LM Studio just because you looked at it. When LM Studio is
closed, its card on the Models page says so and offers **Open and test**, which starts
its server and checks the connection. The only time Nekko Agent opens it by itself is
when you send a message to one of its models while it is closed.

**vLLM** is deliberately connect-existing only. It serves one model per process with
everything fixed by the launch command, and it is Linux plus NVIDIA plus Python in
practice. Nekko Agent detects it, shows its live `/metrics`, and can stop it, but never
starts it: instead the fit drawer renders the exact `vllm serve` command for you to run.
Nothing that could not be verified against real hardware ships as a working button.

### When a card lists no models

A card whose model list fails says why instead of "No models found." A server that does not
answer reads *"Ollama didn't answer at `http://localhost:11434`. Is it running?"*; any other
failure shows the provider's own message, such as a 401 from a refused key, unless the
connection test above it already says why. **Retry**
re-tests the connection and asks for the list again. A card with more than eight models
gets a filter box.

## Reading the fit bar

The bar stacks what the model needs against what the device has free:

- **Weights**, the model's actual size. Taken from what the server reports or the file on
  disk, never computed from a parameter count times a quantization width, which is wrong
  for mixed-precision builds like `Q4_K_M`.
- **KV cache**, the conversation's memory. For a model the Nekko engine runs, it is read
  layer by layer from the file, the way llama.cpp allocates it: the attention layers hold the
  whole context, a sliding-window layer (Gemma 4, gpt-oss) holds only its window, and the
  recurrent layers of a hybrid model (Qwen3.5 and later) hold none. For Gemma 4 12B at 32k
  that is about 2 GB, where counting every layer the same way would say 48 GB. For a server
  that does not give us the file, it is `2 x layers x kvHeads x headDim x context x
  bytesPerElement x parallelSlots`.
- **Runtime overhead**, compute buffers and the server's own reserve.

The marker line is where the device's free memory runs out. Anything drawn past it has to
live in system RAM instead.

## The verdicts

| Verdict | What it means |
|---|---|
| **Fits** | Everything runs on the GPU with room to spare. |
| **Tight** | It fits, but a long conversation may start spilling. |
| **Spills to CPU** | Part of the model runs on the CPU. It works, several times slower. |
| **Will not load** | It does not fit even using system memory, or the context exceeds the model's own maximum. |
| **Unknown** | The server did not report enough to project it. |

**Unknown is a real answer, not a bug.** Nekko Agent will not infer a model's memory use
from its name. If the layer count is missing, it says so and names what is missing. A
confident wrong number costs you a long load and every number after it.

Where the weights are known but the geometry is not, which is the usual LM Studio case,
the answer is partial rather than absent: the real weights figure is shown, and if the
weights alone overflow the machine the will-not-load verdict is still certain.

The planner never blocks a load. A will-not-load verdict warns clearly and still lets you
proceed. The estimate can be wrong, and it is your machine.

## Why a model spills to the CPU

Three things push a model off the GPU, in roughly this order of surprise:

1. **Context length.** The KV cache grows linearly with context. Going from 8k to 64k
   multiplies it eightfold, and past a point the cache is larger than the model. Models
   with sliding-window or recurrent layers grow much more slowly.
2. **Parallel slots.** On Ollama every concurrent slot gets its own full KV cache: raising
   `OLLAMA_NUM_PARALLEL` from 1 to 4 quadruples the cache at the same context, which is
   why a model that fit yesterday can stop fitting today with nothing else changed. The
   Nekko engine shares the context between its slots instead, so more slots cost only the
   extra sliding windows.
3. **Something else already resident.** The planner measures against *free* memory, not
   total, so another loaded model counts against you.

The suggestion chips fix these in that order, and each one is re-planned before being
offered, so clicking a suggestion always improves the verdict.

## Apple Silicon

A Mac shares one memory pool between the CPU and GPU. The budget is therefore system
memory, and Nekko Agent never adds a "VRAM" figure on top of RAM, which would make a
64 GB Mac look like it has 128 GB. The fit drawer says so explicitly when it applies.

## Multiple GPUs

Two 12 GB cards are not one 24 GB card. Without tensor parallelism a model has to fit on
a single device, so the planner measures against the roomiest one and says that it is not
pooling them. Only vLLM can split a model across cards, through `--tensor-parallel-size`.

## Settings that need a restart

Some settings are read only when the server starts. Ollama's parallelism
(`OLLAMA_NUM_PARALLEL`) and KV cache type (`OLLAMA_KV_CACHE_TYPE`) are both like this.
The Advanced section shows them with the exact environment line to set and marks them
restart-required, rather than offering a control that would quietly not apply.

`OLLAMA_KV_CACHE_TYPE=q8_0` roughly halves KV cache memory, which is often the cheapest
way to fit a longer context.

## Stopping a server

A server Nekko Agent started is stopped with its own handle, cleanly, and it will not
outlive the app. A server that was already running when Nekko Agent found it is somebody
else's process: stopping that one asks first and names what it would end, because the
thing holding port 11434 might be a service you depend on.

LM Studio is the exception that needs no such warning, since it has a real shutdown
command rather than a process to kill.

## Watching the model server from a terminal

If you run Nekko Agent as a model server and rarely open its window, the **Model Server
Monitor** shows what it is doing in a terminal. Open it from the tray menu (**Open Model
Server Monitor**), or run `nekko-agent monitor` in any terminal on the same computer.

At the top, a box says how long Nekko Agent has been running, where the API and the
model server listen, which phones and API clients are connected, and what the agents are
doing. Each local model has a row: loaded models say where they run and how big they
are, and a model that is loading shows a progress bar. Under each model is the last line
it logged.

Below the box, the live log scrolls. Each line is tagged with where it came from: the
engine, an agent and its chat, an update, or an error in the app.

| Key | What it does |
| --- | --- |
| `m` | Pick a loaded model and unload it |
| `u` | Check for a new version, download it and install it (Nekko Agent restarts) |
| `s` | Settings: turn the log on or off, and choose whether to show local model logs (there are a lot of them), error logs and app errors |
| `↑` `↓` | Scroll back through the log; `End` follows it again |
| `q` | Close the monitor. Nekko Agent keeps running |

Closing the monitor does not stop anything, and while no monitor is open the app does
no extra work for it.

## Long tasks on a small context window

A local model is often loaded with an 8k or 32k context, and an agent fills that in a few
steps: one large file read or one noisy build log is most of it. Nekko Agent keeps the work
going rather than stopping when the window fills:

- **It uses the window the model was loaded with**, not the model's advertised maximum.
  LM Studio and the Nekko engine report it in their model list, and Ollama reports it for a
  loaded model. For anything that reports nothing, it falls back to a guess from the name.
- **Older tool output is left out of the request** once the conversation nears 80% of that
  window. The oldest large results (file reads, command output) are replaced, in what is sent,
  by a one-line note saying how much was there; the chat itself keeps everything, and the model
  can simply run the tool again if it needs that output back.
- **If the server still says the prompt is too long**, the request is sent once more with all
  of the older tool output left out.
- **If that is not enough, the chat compacts and carries on by itself.** The older part of the
  conversation is summarized, and the agent is asked to continue from the summary. This happens
  at most twice in a row before the chat waits for you, so a model that cannot make progress
  does not loop.

Giving the model more room is still the best fix. Raise its context when you load it (the
Models page shows what that costs in memory), and `OLLAMA_KV_CACHE_TYPE=q8_0` roughly halves
the memory a longer context needs.

## Pictures and models that cannot see

Only a vision model with its projector file (`mmproj-*.gguf`) beside it can look at a
picture. The Nekko engine tells the app which of its models have one, so for a text-only
model such as Qwen3 4B the composer greys out **Photo / Video** and says why.

A vision model whose projector was never downloaded (common when the weights came from
another app) answers text only. Add a photo to a chat with it and Nekko asks to download the
file, with its size: **Download**, **Always install** or **Not now**. You can send the message
right away. The reply waits for the download, then looks at the photo. If you cancel the
download, or it fails, the reply goes on without the photo.

**Always install** (also under **Models > System models**) downloads it without asking from
then on, for messages sent from your phone too. The same file is under **Models**: open the
row that says **No projector** and press **Fetch it now**. If the model is running, Nekko
loads it again with the projector as soon as it finishes the reply it is on.

A picture can still end up in a text-only chat: you attached it while a vision model was
picked and then switched, or you used a server the app cannot classify. Such a server
rejects every request that carries an image, and the image stays in the conversation, so
before this guard the chat failed on every later message too. Now, when the model is known
not to take images, each picture is sent as a one-line note ("1 image attachment omitted:
this model does not accept image input") and the chat keeps working. The picture stays in
the chat itself, so switching back to a vision model sends it again.

A server that does not say what its models take still receives the pictures. If such a
model refuses them, click **Delete last message** in the failure notice (or **Delete** on
the message itself). That removes the message with the picture and anything after it, and
the chat answers again. You can then ask again without the picture, or switch to a model
with vision input.

## Dictation models

The microphone in the message box turns speech into draft text on this computer; nothing is sent anywhere. The speech models it can use sit under **Models → System models** (the same rows are in **Settings → Dictation** and in the microphone's own setup popover), each with one action: **Use**, **Install language pack** or **Download**, and **Remove** or **Uninstall**.

- **Apple speech** on macOS 26 and later: the recognizer built into the Mac. The language pack for your recognition language is often already installed, so the first click on the microphone just asks which engine to use. It is the default on a Mac that has it.
- **Whisper Tiny English** (Nekko Voice) on Windows and Linux: a 32 MB model plus the whisper.cpp runtime, downloaded once and loaded on demand.

The microphone stays on until you tap it again, and "Nekko, ..." phrases are commands. See [Voice](voice.md).

## Scans and photos

A scanned PDF is pictures of pages, and a model without vision can't view a photo. **OvisOCR3**, under **Models → System models**, reads the text in both on this computer; nothing is sent anywhere. It is optional: Nekko asks when you attach a file that needs it. **Install** installs it, and **Always install** also covers whatever later files need, without asking (the same switch is under **System models**). A message sent while it downloads waits for it. It is about 1 GB, uses llama.cpp (installed first if you don't have it), loads for the first page and unloads after two idle minutes. Nekko never removes it on its own; **Uninstall** frees the space.

Up to 20 pages of a scan are read. A dense page took about 4 seconds on an RTX 5090, up to 15 with the card busy, and about 50 on the processor alone. A photo without clear text is said to have none, rather than guessed at. What was read is kept in memory until Nekko restarts, never saved.

## What is not here yet

Browsing and downloading models from inside the app, and a bundled inference engine so a
fresh install can run a model with nothing else present, are both planned as separate
pieces of work. Today Nekko Agent manages the runtimes you already have.

## Models navigation

Open **Models** in the app rail. **Local model server** contains the built-in engine and connected local servers, with discovery and shortcuts for Ollama, LM Studio and vLLM. **Cloud providers** contains subscriptions and API accounts. To add one, use the filled provider icons to the right of your current providers, or **More providers** for the full chooser. Existing provider controls are unchanged.

## Automatic routing and local subagents

Local models participate in cross-provider routing only when the chat explicitly enables Fusion. A saved prefer-local subagent preference does not grant permission. Classify models as Small/Medium/Large/Frontier and set a separate subagent capability target in Settings → Agents. See [Fusion routing and model tiers](fusion-routing.md) for strategies, provider boundaries and setup steps.

## Compare local workflows

Try the [offline coding task](/docs/claude-code-alternative), [offline ChatGPT comparison](/docs/private-chatgpt-alternative) or [local still-image trial](/docs/grok-imagine-alternative) to see what to check before switching.
