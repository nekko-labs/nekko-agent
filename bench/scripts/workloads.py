"""The chat and code-edit requests engine_sweep.py and runtime_bench.py send.

Each run sends a different request. Repeating one request lets a server's
n-gram drafter recall the previous identical reply (llama.cpp's `ngram-mod`
keeps what it saw across requests): on 2026-12-02 Qwen3.8's chat went from
104 tok/s on the first request to 301 on the next two identical ones. Three
different chats and three different files keep every run cold for that.
"""

from __future__ import annotations

from pathlib import Path

HERE = Path(__file__).parent / "sweep"

# Alex Ziskind's fixed prompt first, then two of the same shape.
CHATS = [
    "Write a short paragraph about why concurrency helps throughput.",
    "Write a short paragraph about why caching makes web pages load faster.",
    "Write a short paragraph about why version control helps teams work together.",
]

# (file, function to rename, new name): three Rust files of about 12.5 KB each.
EDITS = [
    ("edit-1.rs", "is_network_error", "is_connection_error"),
    ("edit-2.rs", "set_note", "write_note"),
    ("edit-3.rs", "effective_kv_for", "kv_cache_type_for"),
]

# Every switch the runtimes know for "answer without thinking" (each ignores the others').
NO_THINK = {"chat_template_kwargs": {"enable_thinking": False}, "think": False}


def edit_prompt(i: int) -> str:
    name, old, new = EDITS[i % len(EDITS)]
    return (f"Rename the function `{old}` to `{new}` everywhere in this Rust file. "
            "Reply with the complete updated file only, in one ```rust code block, with nothing before or after it.\n\n"
            + (HERE / name).read_text(encoding="utf-8"))


def edit_correct(i: int, reply: str) -> bool:
    """Whether the reply's code block is the input file with the rename applied (whitespace at the ends aside)."""
    name, old, new = EDITS[i % len(EDITS)]
    want = (HERE / name).read_text(encoding="utf-8").replace(old, new).strip()
    body = reply
    if "```" in reply:
        body = reply.split("```", 2)[1]
        body = body.split("\n", 1)[1] if "\n" in body else ""
    return body.strip() == want
