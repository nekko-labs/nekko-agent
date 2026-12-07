# 0146: The engine judges whether it can read a model, at install

Date: 2026-12-05. Status: accepted.

## Context

Until now the only install-time sign that a model needs a newer llama.cpp was
`minEngineBuild`, which the app derives from header keys it knows about
(`ENGINE_REQUIREMENTS` in `crates/nekko-engine/src/gguf.rs`, one entry today:
PrismML's `prism.hadamard.version`). A model that needs a newer engine for any
other reason passes that check and fails only when loaded.

Qwen4 35B A3B did exactly that. llama.cpp b12658 knew its architecture
(`qwen4exp`) but not its tokenizer, failed with `unknown pre-tokenizer type:
'qwen4'`, and the app's explanation blamed a missing file (#4163). Keeping a
table of every architecture and tokenizer each llama.cpp build knows would lag
upstream by design.

## Decision

**The engine is the authority.** When every file of a model download group is
on disk, run the installed engine's vocab-only load on the first file:
`llama-tokenize -m <first shard> -p hi --ids --verbose`. It reads the header,
the architecture and the tokenizer, and none of the weights: about a second, on
the CPU. Exit 0 means the engine reads the model; a non-zero exit carries the
reason in its log, which `explain_load_error` turns into a sentence. The verdict
is stored on the library row with the engine version it was taken with
(`engineReads`), and `load_check` blocks a managed engine only on a failing
verdict from the version now in use.

**Older than the pin: update as part of the install.** Clicking Download
consents to what the model needs to run. The engine update joins the model's
download group, so the install reads as finished only when the engine is ready,
and the model is checked again afterwards.

**At or past the pin: explain and offer, never automatic.** A model that even
the pinned build cannot read needs a llama.cpp release that has not had the
runtime updater's seven days of use. The app says so and offers a one-click
install of the newest `b<number>` release with a build for this machine, then
checks again.

**Scope.** Only the managed engine (a user's own `llama-server` may be a fork,
so it is never updated), and only rows llama.cpp serves: chat, vision,
embedding and draft models (a draft has its own vocabulary, and a speculative
pair fails to start if the engine cannot read it). Image, audio and other
runtimes are never probed. A probe that cannot run (no `llama-tokenize`, a spawn
failure, a timeout) records nothing rather than blocking.

## Alternatives considered

- **A table of architectures and tokenizers per llama.cpp build.** Always behind
  upstream, and a missing entry fails the same silent way Qwen4 did.
- **Loading the model with `llama-server` to test it.** Reads the weights, needs
  memory or GPU, and can take minutes for a large model. The vocab-only load
  catches the failures an older engine has with a newer model at a fraction of
  the cost; tensor-level problems stay with the existing weight-format check.
- **Checking before the download** by range-reading the remote header. The engine
  cannot load a partial file, so this would need the table above. It may come
  later as a warning; the authoritative check stays at install.
- **Installing the newest llama.cpp automatically when the pin cannot read a
  model.** It skips the soak the updater applies to every other user, so it
  stays a choice the person makes.
