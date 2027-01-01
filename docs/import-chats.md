# Import chats from Grok, ChatGPT or Claude

Bring your chat history from another assistant into Nekko Agent from the data export that assistant lets you download. The file is read on this computer and no model reads it.

## How do I import my chats?

1. Download your data export from the assistant: Grok (Settings › Data Controls), ChatGPT (Settings › Data controls › Export data) or Claude (Settings › Privacy › Export data). Claude sends several files: pick the one named `conversations`, or `memories` for saved memory.
2. In Nekko Agent, open **Settings › System › Backup and import** and choose the file. First-run setup offers the same step as **Your old chats**, just before **Make it yours**, and connecting ChatGPT or Claude offers it too.
3. Check the preview. Every chat not already here is ticked; untick any you don't want. A ChatGPT export shows which account it is from; if it names none, say which one.
4. Press **Import**. The receipt says what came in and what was left out. If the import fails, or the app stops part-way, nothing of it is kept: press **Retry**.

## What comes in?

- **Chats**, with their titles, messages and dates. A chat with several branches keeps one: the one the export marks as current, or else the newest.
- **The text of documents attached in Claude**, on the prompt or reply they came with in desktop chat, even if it has no other text. Click the file name to read it. A chat you continue gives it to the model too.
- **Claude's saved memory**, only the entries you tick. Each one shows its text under **Read it** before you pick it. Grok's and ChatGPT's exports don't include saved memory.

Left out and counted on the receipt: attachments and uploads, messages with no text (for ChatGPT, reasoning and tool steps), system messages, and other branches. Only recognized inline citation markers are removed from Grok's replies; the sources they point to are not brought over. Pasted prompts and other markup are kept.

## What can I do with an imported chat?

Read and search it. An imported chat is read-only history: you can't reply in it. To carry on, choose **Continue in a new chat**, which copies it into a chat you can reply in. With a Claude Agent model the new chat doesn't yet see the earlier messages.

Imported chats sync like your other chats. Your other computers and phones get synced copies as read-only history. A phone connected straight to this computer still shows a reply box on an imported chat, and sending is refused.

## Can I undo an import?

Yes. **Settings › System › Backup and import** lists earlier imports with **Undo**, even after a restart. Undo asks first, with the count, then removes the chats and memory notes of that import, on every synced device, except any you changed since. It can't be undone. **Notes** on an import's row shows the memory notes it brought. An import that stopped part-way shows **Retry** and **Dismiss**. Importing the same file again adds nothing new.

## Compare before switching

See the [Claude migration walkthrough](/docs/claude-alternative) or the [Grok chat comparison](/docs/grok-alternative) to decide which history to bring and when to keep using the original assistant.
