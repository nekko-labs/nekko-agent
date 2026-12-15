---
title: "Attached files and what the model reads (2026-12-16)"
area: chat
---

# Attached files and what the model reads

**Intent.** Any file can be attached, including one the app does not recognise. Its chip says what the selected model gets from it, and the answer follows a model switch. A file that is not read is never sent as if it were empty. Requested 2026-12-15 with a Japanese quote (#5086).

## PDFs `[implemented 2026-12-16; unit-tested; a real two-page Japanese quote read in full by a Windows daemon build; a whole turn with a live model, macOS, Linux and Docker unverified]`

- A PDF's text goes to the model with its page numbers, within the limit every attached file has (20,000 characters). A longer one says so and that `read_file` reads on: that tool opens a PDF as text, by line range.
- A page with no text is named as one. A PDF with none at all is called a scan, and the model is told to say so rather than guess.
- A PDF with a password, or a damaged one, gives its reason in the chip and to the model.
- Japanese whose font is named but not embedded (`UniJIS-UCS2-H`, what TCPDF writes) is read. Some readers return nothing for it and report success; a synthetic file in the tests guards this.
- Claude Code chats still receive the path: Claude Code opens PDFs and photos itself.

## The chip

| File | Model | Chip |
| --- | --- | --- |
| Text, code | any | The name |
| PDF with text | any | `2 pages` |
| PDF scan | not Claude Code | Dashed, `Scan, no text` |
| PDF that cannot be opened | any | Dashed, `Can't read`, with the reason on hover |
| Photo attached as a file | not Claude Code | Dashed, `Not read`; the hover says whether this model can view photos |
| Office, archive, program, audio, video | any | Dashed, `Not read`; the agent gets the path and can inspect it with its tools |

Chips wrap onto more lines, so none is out of sight.

## Privacy and security

- PDFs are read on this computer. `attachment:inspect` returns a page count or a reason, never contents, and is not open to a paired phone.
- A PDF is untrusted input to a C++ library, so each is read in its own short-lived process (`nekkod --read-pdf`), stopped after 20 seconds and capped in size. It is a separate process, not an OS sandbox.
- PDFium is pinned by SHA-256 at build time and loaded only from beside `nekkod`.

## Planned

- OCR for scans and for photos a model cannot view (#5087).
- Word and Excel text, Google Docs through the Drive connector, and guidance for inspecting programs.
