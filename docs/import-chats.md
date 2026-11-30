# Import chats from Grok, ChatGPT or Claude

Bring your chat history from another assistant into Nekko Agent from the data export that assistant lets you download. The file is read on this computer: nothing is uploaded and no model reads it.

## How do I import my chats?

1. Download your data export from the assistant: Grok (Settings › Data Controls), ChatGPT (Settings › Data controls › Export data) or Claude (Settings › Privacy › Export data). Claude sends several files: pick the one named `conversations`, or `memories` for saved memory.
2. In Nekko Agent, open **Settings › System › Import chats** and choose the file.
3. Check the preview. Every chat not already here is ticked; untick any you don't want.
4. Press **Import**. The receipt says what came in and what was left out.

## What comes in?

- **Chats**, with their titles, messages and dates. A chat with several branches keeps one: the one the export marks as current, or else the newest.
- **Claude's saved memory**, only the entries you tick. Each one shows its text under **Read it** before you pick it. Grok's and ChatGPT's exports don't include saved memory.

Left out and counted on the receipt: attachments and uploads, tool steps and reasoning, system messages, and other branches.

## What can I do with an imported chat?

Read and search it. An imported chat is read-only history: you can't reply in it. To carry on, choose **Continue in a new chat**, which copies it into a chat you can reply in. With a Claude Agent model the new chat doesn't yet see the earlier messages.

Imported chats stay on this computer: they are not synced to Nekko Cloud. A phone or device connected to this computer can still read them.

## Can I undo an import?

Yes. **Settings › System › Import chats** lists earlier imports with **Undo**, even after a restart. Undo removes the chats and memory notes of that import, except any you changed since. Importing the same file again adds nothing new.
