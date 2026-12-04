---
title: "read_file returns a note for binary files"
area: code
---

# read_file returns a note for binary files

## User intent

A picture or other binary file must never be pasted into the chat as text: a 77 KB PNG was enough to push one request past a 64k context window (#3268).

## Implemented

- `read_file` checks the first 8 KB of the file. If it holds a NUL byte, the tool returns a short note saying the file is binary instead of its bytes.
- UTF-16 files (marked by a byte-order mark) also contain NUL bytes, so they keep the read they had before.
- Text files are unchanged, including the 60,000-character cap and its "(truncated; ...)" note.
