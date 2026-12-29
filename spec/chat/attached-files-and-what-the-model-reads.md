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
| PDF scan | not Claude Code | Dashed, `Scan, no text`; with OCR `Reading…`, then `2 pages` |
| PDF that cannot be opened | any | Dashed, `Can't read`, with the reason on hover |
| Photo attached as a file | not Claude Code | Dashed, `Not read`; the hover says whether this model can view photos. With OCR `Reading…`, then `Text only` |
| Office, archive, program, audio, video | any | Dashed, `Not read`; the agent gets the path and can inspect it with its tools |

Chips wrap onto more lines, so none is out of sight.

## Scans and photos (OCR) `[implemented 2026-12-16; unit-tested; on Windows with an NVIDIA card, installed from nothing (engine and model) and read through a chat turn by an isolated daemon: a degraded scan of a real two-page Japanese quote in full, a sideways receipt photo, and photos without text refused; real handwriting, a computer without a graphics card, macOS and Linux unverified]`

**Intent (Philip, 2026-12-15).** "Have it installed when needed and available on the system models as optional installs and optional uninstalls." It is small, so it stays until the person removes it. (#5087)

- Adding a file only OCR can read asks first, in a dialog that names the file and the download size: **Install**, **Always install** or **Not now** (Philip, 2026-12-16: "give the user a prompt first to install it, and a second option to automatically install future dependencies as needed"). A model with vision is asked about scans only. `[implemented 2026-12-16; unit-tested, and checked in a hidden window with dropped files]`
  - Only a file added in this composer asks. A chat that already had one, or a draft that came back or synced from another device, shows one line under the files with **Install** instead.
  - **Not now** stops the question until the app restarts; the line stays, with its own close button.
  - **Always install** saves `installForFiles`, a setting of this computer, and covers whatever later file types need. What a file needs then installs without asking, with its progress and **Cancel** under the files. An agent opening a scan with `read_file` starts it too.
  - After a cancel or an uninstall it does not install on its own again until the app restarts; the next file asks. A failed download says why and waits for **Try again**.
- **Models → System models → Scans and photos** has the same model with **Install**, **Cancel download** and **Uninstall**, and the switch **Always install what files need**, off by default. Nothing removes it on its own, and no cleanup counts it as unused.
- The model is OvisOCR3 (0.8B, Apache-2.0), pinned by SHA-256. It runs on the managed llama.cpp, which is installed first when missing, in a server of its own on loopback that stops after two idle minutes.
- A file is read when it is attached, so the message does not wait for it. A message sent sooner waits, for a download under way too (up to 10 minutes, then the model is told it is still downloading); Stop does not.
- `read_file` reads a scan the same way, so an agent can work through a folder of them.
- At most 20 pages of a scan; blank pages are skipped, because a recognizer makes text up for them. The model is told the text was recognized and can be wrong.
- A picture without text, or with text too blurred to read, is `No clear text`. The model makes text up for those but is unsure of it, so a short first look measures its certainty and stops there (cut-off measured on about 30 pictures, 2026-12-16).
- A PDF with text on only some pages is not sent to OCR: the pages without are named.
- The text is kept in memory while the file is unchanged, never saved.

## Photos for a local model that needs one more file `[implemented 2026-12-29; unit-tested, a daemon test with a stand-in Hugging Face, and checked in a hidden window; a real download through the app unverified]`

**Intent (Philip, 2026-12-29).** "Chat models should be able to handle images." A vision model on this computer without its projector (`mmproj`) is not a model that can't see: it is one download short. Nekko asks in the chat, then answers the photo.

- Adding a photo for such a model keeps it a photo and asks with the size: **Download**, **Always install** or **Not now**. **Always install** is the same `installForFiles` as above, so it then downloads without asking.
- The message can be sent at once. Its turn waits in the daemon until the file is here and a running model was loaded again with it, then sends the photo. This covers queued prompts, and with **Always install** on also messages from a phone. Stop ends the wait.
- The progress and **Cancel** stay in the composer after the message is sent. After a cancel or a failure the turn goes on with the note that a picture was left out, and nothing starts on its own again until the app restarts or the person asks.
- **Not now** leaves a line with **Download**. A repo with no such file says so and to pick another model.
- Fusion still passes such a model over for a photo: it picks one that can see now.
- `details.visionFile: "missing"` marks the model in the list; `engine:visionFile(modelId)` answers `{ bytes, held }`, or null when there is nothing to fetch.

## Privacy and security

- PDFs are read on this computer. `attachment:inspect` and `ocr:read` return a page count or a reason, never contents, and are not open to a paired phone.
- A PDF is untrusted input to a C++ library, so each is read in its own short-lived process (`nekkod --read-pdf`), stopped after 20 seconds and capped in size. It is a separate process, not an OS sandbox.
- PDFium is pinned by SHA-256 at build time and loaded only from beside `nekkod`.

## Planned

- A lighter recognizer for computers without a graphics card (PP-OCRv6 small read the same quote in about a second on the processor, with a few wrong characters).
- Word and Excel text, Google Docs through the Drive connector, and guidance for inspecting programs.
