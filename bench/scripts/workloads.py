"""The chat and code-edit requests engine_sweep.py and runtime_bench.py send.

Each run sends a different request. Repeating one request lets a server's
n-gram drafter recall the previous identical reply (llama.cpp's `ngram-mod`
keeps what it saw across requests): on 2026-12-02 Qwen3.8's chat went from
104 tok/s on the first request to 301 on the next two identical ones. Three
different chats and three different files keep every run cold for that.
"""

from __future__ import annotations

import promptsets as ps

# The requests live in bench/prompts/*.json (see bench/README.md); these names stay for the older scripts.
# Alex Ziskind's fixed prompt first, then two of the same shape.
CHATS = [p.text for p in ps.expand_group(ps.load_prompts("chat-throughput").data["groups"]["chat"])]

_EDIT_GROUP = ps.load_prompts("code-edit-rust").data["groups"]["code-edit"]
# (file, function to rename, new name): three Rust files of about 12.5 KB each.
EDITS = [(it["file"], it["from"], it["to"]) for it in _EDIT_GROUP["items"]]
_EDIT_PROMPTS = ps.expand_group(_EDIT_GROUP)

# Every switch the runtimes know for "answer without thinking" (each ignores the others').
NO_THINK = {"chat_template_kwargs": {"enable_thinking": False}, "think": False}


def edit_prompt(i: int) -> str:
    return _EDIT_PROMPTS[i % len(_EDIT_PROMPTS)].text


def edit_correct(i: int, reply: str) -> bool:
    """Whether the reply's code block is the input file with the rename applied (whitespace at the ends aside)."""
    return ps.rename_correct(_EDIT_PROMPTS[i % len(_EDIT_PROMPTS)], reply)
