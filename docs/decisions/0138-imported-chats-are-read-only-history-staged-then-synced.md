# 0138. Imported chats are read-only history with their source recorded, staged then applied, and synced like any chat

Date: 2026-11-29, revised 2026-11-30 (Philip's answers 6 and 7 on #2259). Status: proposed, in the draft stack on [#2259](https://github.com/nekko-labs/nekko-agent/issues/2259). Builds on [0069](0069-prefer-account-connected-provider-imports.md) (account-connected first, export files second).

## Context

Importing another provider's export (#2259) writes that provider's chats into the chat store. The spec ([provider data import](../../spec/models/provider-data-import.md)) asks for durable provenance, deterministic deduplication, a transactional apply or a durable recovery journal, and imported transcripts treated as untrusted history, and it asks for any persistent schema change to be reviewed before it is committed. This records that schema and the rules that hang on it.

## Decision

- **A chat field `imported`** records where a chat came from:
  `{"provider","account"?,"externalId","format","batchId","importedAt"}`.
  Identifiers and times only, never credentials. `account` is the account the export names (Grok and Claude in their chats file, ChatGPT in `user.json`, of which only the id and email are read). A ChatGPT export that names none is filed under the account the person names in the preview, else the one ChatGPT account signed in here, else the import asks (#2259, Philip's answer 8). The email only tells whether the export is the account connected here; it is never written into a chat. `format` names the parser, for example `grok-export-2026-11`, so a later format gets its own.
- **The file id comes from the source.** An imported chat is filed under its source creation time and a hash of provider, account and source chat id. The same source chat always lands in the same file, so importing a file again writes nothing new, and a chat already here is never overwritten.
- **Read-only.** A chat with `imported` takes no turn, whatever asks for one (`launch_turn`, the send path, the queue), and its transcript cannot be cut. The refusal is `IMPORTED_READ_ONLY`. **Continue in a new chat** copies it into a chat without `imported`, which can be replied to; that copy is the deliberate step the spec requires before old text reaches a model.
- **Staged, then applied whole.** An import stages each chat in its batch's own folder beside the chats (`import-staging/<batchId>/`, with a `state.json`: `staging`, then `applying`) and moves them in by rename only once the whole file was read and every chat staged. A staged chat is in no list, search or sync. A failure on the way removes the folder and anything already moved in; the import fails as one. At start, before any channel is served, the daemon rolls back every batch it stopped in the middle of and keeps it as `interrupted` with the request it ran, so the person can retry it; undo clears it.
- **Synced like any chat.** Imported chats follow the account's sync setting. Another computer gets a copy that names its home computer and keeps `imported`, so it is read-only there twice over; phones show synced chats as read-only copies. Only the computer that imported a batch lists it and undoes it; undo's delete reaches the other computers. The same export imported on two computers files each chat under the same id: the copy synced first wins, and undo on the other computer leaves it.
- **Times stay the source's**, except that `updatedAt` is never later than the import, so undo can tell an untouched chat.
- **Auto-archive skips imported chats.**
- **Undo by batch.** `batchId` is `b_`, the import time in hex, and a random part. Undo removes the batch's chats that are unchanged since the import and keeps the rest. The list of earlier imports is read from the chats on disk, so it survives a restart.

## Alternatives not taken

- **A separate store for imported history.** Search, the chat list, finder text and forks already work on the chat store. A second store would need its own copy of each.
- **Ids from the import run.** A random id per import makes a second import of the same file a second copy of every chat.
- **Letting an imported chat take turns.** Its transcript is another provider's, including any system text the export holds; sending it to a model without a deliberate step is what the spec rules out.
- **Writing chats in place behind a pending marker.** Every reader (the chat list, sync, phone reads, search) would have to skip pending batches; a separate folder keeps them out of sight by construction.
- **Keeping imported chats off sync** (this decision as first proposed, 2026-11-29). Philip: imported chats *"should show up on all connected devices"*. Import still never turns sync on; it follows what the account has.
- **An id per computer**, so each computer keeps its own copy of the same export. Every chat would show twice on every device.

## Consequences

- **A connected phone or account device can read an imported chat** through `sessions:summaries` and `session:get`, like any chat on this computer. The import channels themselves are not open to devices. Whether to hide imported chats there is open in #2259.
- **Removing the field makes a chat ordinary.** Nothing else marks it imported.
- **Phones show an imported chat like any other.** iOS and Android do not yet know `imported`. Synced copies are read-only there; over a live connection a phone shows a composer and the daemon refuses the send.
- **A large import uses sync storage.** Free accounts have none; Pro's quota is 5 GiB. A chat over 16 MB is skipped by sync as for any chat.
