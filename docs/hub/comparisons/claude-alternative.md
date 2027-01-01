# Move selected Claude chats into Nekko Agent

Nekko Agent can import Claude conversations and selected saved memory from your data export, so you can keep a searchable copy on your computer. Stay with Claude if you want to keep working in its existing chats and artifacts. An import is not a complete migration of Claude's workspace.

## Switch or stay

<dl class="compare-choices">
<div><dt>Try Nekko Agent</dt><dd>Preview a Claude export and choose which chats or saved memories to import.</dd></div>
<div><dt>Stay with Claude</dt><dd>Keep using your existing Claude conversations and artifacts in Claude.</dd></div>
</dl>

## Import one conversation

1. In Claude on the web or desktop, request an export from **Settings > Privacy > Export data**. If your organization manages your account, an owner may need to enable exports.
2. In Nekko Agent, open **Settings > System > Backup and import** and choose the export's `conversations` file. New chats are selected by default. If **Select none** is available, click it, then check only the chat you want to keep.
3. Confirm the button says **Import 1 chat** before clicking it. Then check the receipt and the resulting history. Imported chats are read-only; **Continue in a new chat** copies the conversation into a new chat. Attachments, tool steps, reasoning and other branches are left out. A new Claude Agent chat does not yet see earlier messages.

To import saved memory separately, choose the `memories` file and review the entries before selecting them. The importer reads the export locally without asking a model. If you continue in a new chat and select a hosted provider, the copied conversation may be sent as context. Imported history can sync to your other devices if you use sync; an import can be undone from Backup and import. Keep the original export somewhere you control, or remove it when you no longer need it.

[Read the import guide](/docs/import-chats)

## Sources

- [Import chats](/docs/import-chats)
- [Storage and backups](/docs/storage)
- [Export your Claude data](https://support.claude.com/en/articles/9450526-export-your-claude-data)
