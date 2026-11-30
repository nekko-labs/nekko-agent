# 0132. Imported chats are read-only history, kept off sync, with their source recorded

Date: 2026-11-29. Status: proposed, in the draft stack on [#2259](https://github.com/nekko-labs/nekko-agent/issues/2259). Builds on [0069](0069-prefer-account-connected-provider-imports.md) (account-connected first, export files second).

## Context

Importing another provider's export (#2259) writes that provider's chats into the chat store. The spec ([provider data import](../../spec/models/provider-data-import.md)) asks for durable provenance, deterministic deduplication, no sync change, and imported transcripts treated as untrusted history, and it asks for any persistent schema change to be reviewed before it is committed. This records that schema and the rules that hang on it.

## Decision

- **A chat field `imported`** records where a chat came from:
  `{"provider","account"?,"externalId","format","batchId","importedAt"}`.
  Identifiers and times only, never credentials. `account` is present only when the export names one (Grok and Claude do; ChatGPT's is in `user.json`, which is never opened). `format` names the parser, for example `grok-export-2026-11`, so a later format gets its own.
- **The file id comes from the source.** An imported chat is filed under its source creation time and a hash of provider, account and source chat id. The same source chat always lands in the same file, so importing a file again writes nothing new, and a chat already here is never overwritten.
- **Read-only.** A chat with `imported` takes no turn, whatever asks for one (`launch_turn`, the send path, the queue), and its transcript cannot be cut. The refusal is `IMPORTED_READ_ONLY`. **Continue in a new chat** copies it into a chat without `imported`, which can be replied to; that copy is the deliberate step the spec requires before old text reaches a model.
- **Off sync.** Every imported chat is written with `syncOff: true`, so Nekko Cloud never uploads it. The person can turn that off for one chat, as for any chat.
- **Times stay the source's**, except that `updatedAt` is never later than the import, so undo can tell an untouched chat.
- **Auto-archive skips imported chats.**
- **Undo by batch.** `batchId` is `b_` and the import time in hex. Undo removes the batch's chats that are unchanged since the import and keeps the rest. The list of earlier imports is read from the chats on disk, so it survives a restart.

## Alternatives not taken

- **A separate store for imported history.** Search, the chat list, finder text and forks already work on the chat store. A second store would need its own copy of each.
- **Ids from the import run.** A random id per import makes a second import of the same file a second copy of every chat.
- **Letting an imported chat take turns.** Its transcript is another provider's, including any system text the export holds; sending it to a model without a deliberate step is what the spec rules out.
- **Syncing imported chats like any other.** An import is local processing; the spec says import never enables sync.

## Consequences

- **A connected phone or account device can read an imported chat** through `sessions:summaries` and `session:get`, like any chat on this computer. The import channels themselves are not open to devices. Whether to hide imported chats there is open in #2259.
- **Removing the field makes a chat ordinary.** Nothing else marks it imported.
- **Phones show an imported chat like any other.** iOS and Android do not yet know `imported`, so they do not show it as read-only. The daemon refuses a turn either way.
