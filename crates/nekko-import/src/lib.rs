//! Bring another provider's data export into Nekko Agent (#2259).
//!
//! An export is a file a person downloaded from their own account and chose to import. Everything
//! in it is untrusted: the archive is read within fixed limits, nothing in it is executed or
//! fetched, and what comes out is plain chat records for the store to write as read-only history.

pub mod archive;
pub mod chat;
pub mod chatgpt;
pub mod claude;
pub mod grok;

/// Which export an archive is, told from what it holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Grok,
    ChatGpt,
    ClaudeChats,
    ClaudeMemories,
}

impl Kind {
    pub fn provider(self) -> &'static str {
        match self {
            Kind::Grok => "grok",
            Kind::ChatGpt => "chatgpt",
            Kind::ClaudeChats | Kind::ClaudeMemories => "claude",
        }
    }

    /// Written into each imported chat's source, so a later format gets its own parser.
    pub fn format(self) -> &'static str {
        match self {
            Kind::Grok => grok::FORMAT,
            Kind::ChatGpt => chatgpt::FORMAT,
            Kind::ClaudeChats | Kind::ClaudeMemories => claude::FORMAT,
        }
    }
}

/// Tell which export an archive is. `wanted` names the provider when the caller knows it; a file
/// that is not that provider's export is then refused by its parser.
pub fn detect<R: std::io::Read + std::io::Seek>(
    archive: &archive::Archive<R>,
    wanted: Option<&str>,
) -> Result<Kind, String> {
    let names = archive.names();
    // Claude's export is several zips; its saved memory is one of them and is read as memory.
    if wanted.is_none_or(|w| w == "claude") && claude::looks_like_memories(names) {
        return Ok(Kind::ClaudeMemories);
    }
    // ChatGPT's before Claude's: an older ChatGPT export also has a `conversations.json`.
    let found = if grok::looks_like(names) {
        Some("grok")
    } else if chatgpt::looks_like(names) {
        Some("chatgpt")
    } else if claude::looks_like(names) {
        Some("claude")
    } else {
        None
    };

    match wanted.or(found) {
        Some("grok") => Ok(Kind::Grok),
        Some("chatgpt") => Ok(Kind::ChatGpt),
        Some("claude") => Ok(Kind::ClaudeChats),
        Some(other) => Err(format!("Importing a {other} export is not supported yet.")),
        None => Err("This file is not an export Nekko Agent can read: choose a Grok or ChatGPT \
                     export, or the conversations or memories file of a Claude export."
            .into()),
    }
}

/// Read an export, handing each chat to `sink` as it is read. What comes back holds the account,
/// any saved memory (small, and read whole) and the counts for the receipt.
pub fn read_each<R: std::io::Read + std::io::Seek>(
    kind: Kind,
    archive: &mut archive::Archive<R>,
    sink: &mut chat::Sink,
) -> Result<chat::Export, String> {
    match kind {
        Kind::Grok => grok::read_each(archive, sink),
        Kind::ChatGpt => chatgpt::read_each(archive, sink),
        Kind::ClaudeChats => claude::read_each(archive, sink),
        Kind::ClaudeMemories => claude::read_memories(archive),
    }
}
