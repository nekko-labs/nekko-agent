---
title: "Videos in chat"
area: chat
---

# Videos in chat

**Intent.** When an agent records something, or finds a video, it can be watched where the reply talks about it. Before, a recording was a plain file link and a YouTube link opened a browser.

**Status:** implemented in the shared desktop and Local Web UI renderer and the engine; unit-tested, and captured in a hidden window with real recordings and with YouTube, TikTok and Instagram played live. Not checked: the packaged app, Windows and Linux, Safari and Firefox in the Local Web UI. The phone apps still show a link.

## Recordings on this computer

- A linked `.webm`, `.mp4`, `.m4v`, `.mov` or `.ogv` gets a card after the paragraph or list that names it, like any file a reply links: the player, its title and file name, **Expand**, **Open** (beside the chat) and **Download**. Several sit side by side; one alone is wider. `![name](clip.webm)` draws the player in the reply itself.
- Nothing of the file is read until the person presses **Play** or **Expand**, or opens it beside the chat. Over 1 GB, or in a format the app can't play, the card offers **Open file**, which hands it to the computer's own player. A browser can't do that, so the Local Web UI points to the desktop app instead.
- Reading goes through the engine in parts of 4 MB (`file:videoPart`), each part handed to the browser's blob store at once (on disk when big), so the page holds one part at a time. The engine answers only for a local path that is a video by its name and by its first bytes, so the channel can't read other files. A file that changes while it is read is started again; two versions are never joined.
- A screen recording saved without its length still gets a timeline.
- A recording a reply links is kept with the chat like its other files (up to 32 MB, and only when its content really is a video, [what a reply showed always opens](chat-artifact-cards-and-session-local-documents.md#what-a-reply-showed-always-opens-5952)), so it plays after its worktree is gone. It is not listed in Library and does not go to Nekko Cloud.
- A Sandbox chat reads nothing. A chat on another computer names that computer instead. A video can't be shared yet, so there is no Share.

## YouTube, TikTok and Instagram

- A link to one video shows a play button in its chip in place of the live preview's globe. Nothing is requested, not even a picture, until it is pressed; its tooltip names who will be contacted.
- The service's own player then opens under the paragraph, never inside its sentence, with **Expand**, **Open on YouTube** and close. Shorts, TikTok and Instagram are tall.
- The player's address is built from the video's id alone; nothing else in the link is sent. YouTube uses its no-cookie address. The frame is sandboxed, may not go full screen by itself, and is refused every permission.
- YouTube and TikTok play only for a page that says who it is, and the desktop app's page is a file, which doesn't. The app sends its own id as the referrer to those two players, and nothing about the person or the chat.
- With **In-app browser** off in Settings > Connections, no player opens, and the chip says why.
- A profile, a channel, a story or a short link (`vm.tiktok.com`) stays an ordinary link: its address doesn't name a video.

## Expand

The video grows from its place to fill the window and goes on playing from where it was: the player is lifted over the chat, never made again. Escape, **Close** or a press beside it returns it. Keys pressed inside a site's own player stay with that player, Escape included; Tab leads from it to **Close**. The chat behind doesn't move. Reduced motion only fades.

## Next

- iPhone and Android: play both kinds.
- A chat on another computer: play its recordings here.
