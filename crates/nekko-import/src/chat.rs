//! What every export parser produces: chats the store can take, and counts for the receipt.

use serde_json::Value;

/// One chat from the export, as the store takes it.
#[derive(Debug, PartialEq)]
pub struct Chat {
    pub external_id: String,
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
    /// `{id, role, content, createdAt, attachments?}`, oldest first, roles `user` and `assistant`
    /// only. `attachments` is `[{name, text}]`: an attached document's text, kept beside `content`.
    pub messages: Vec<Value>,
    /// Messages on a branch other than the one kept.
    pub off_branch: usize,
    /// Messages from a sender that is neither the person nor the model, left out.
    pub other_senders: usize,
    /// Attachments a message names that are not brought over. Grok counts only those its archive lacks.
    pub missing_attachments: usize,
    /// Messages with no text of their own (tool calls and the like), left out.
    pub no_text: usize,
    /// Attachments whose text came in on their message.
    pub attachment_texts: usize,
}

/// What was left out, for the receipt. A count here is not an error.
#[derive(Debug, Default, PartialEq)]
pub struct Counts {
    /// Conversations with nothing to show.
    pub empty: usize,
    /// Conversations whose shape or times could not be read.
    pub unreadable: usize,
    /// Conversations the file lists again under an id it already gave.
    pub repeated: usize,
    /// The per-chat counts below, summed over the chats that came out.
    pub off_branch: usize,
    pub other_senders: usize,
    pub missing_attachments: usize,
    pub no_text: usize,
    pub attachment_texts: usize,
    /// Memory entries with nothing in them, or too long to take.
    pub memory_skipped: usize,
}

/// One saved-memory entry from an export. It is a proposal: nothing here is active until the
/// person has read it and picked it.
#[derive(Debug, PartialEq)]
pub struct Memory {
    pub external_id: String,
    pub title: String,
    pub body: String,
    /// When the source last changed it, when the export says.
    pub updated_at: Option<u64>,
}

#[derive(Debug, PartialEq)]
pub struct Export {
    /// The account id the export is filed under, when the archive names one.
    pub account: Option<String>,
    /// The account's email, when the archive names one: only to tell whether it is an account
    /// already connected here. Never written into a chat.
    pub account_email: Option<String>,
    /// Filled only by the collecting `read` functions; a streaming read hands chats to its sink.
    pub chats: Vec<Chat>,
    pub memories: Vec<Memory>,
    pub counts: Counts,
    /// Source chat ids already taken, so a repeat is counted once.
    seen: std::collections::HashSet<String>,
}

/// The most a chat's title may hold. A title is one line in a list.
const TITLE_CHARS: usize = 200;

/// A chat's title from what the export calls it: one line, cut to a length a list can show, or a
/// plain name when the export gives none.
pub fn title(raw: Option<&str>) -> String {
    let flat: String = raw.unwrap_or_default().chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let line = flat.split_whitespace().collect::<Vec<_>>().join(" ");

    if line.is_empty() { "Imported chat".into() } else { line.chars().take(TITLE_CHARS).collect() }
}

/// Where a parser hands each chat as it reads it: the account the export is filed under, when
/// known, and the chat. Nothing is held back, so a large export is never in memory whole.
pub type Sink<'a> = dyn FnMut(Option<&str>, Chat) + 'a;

impl Export {
    pub fn new(account: Option<String>) -> Self {
        Export {
            account,
            account_email: None,
            chats: Vec::new(),
            memories: Vec::new(),
            counts: Counts::default(),
            seen: Default::default(),
        }
    }

    /// Take one conversation's outcome from a parser: a chat, `Some(None)` for one with nothing to
    /// show, or `None` for one that could not be read. A chat goes to `sink` and is counted; one
    /// under an id already taken is counted as repeated and goes nowhere.
    pub fn take(&mut self, outcome: Option<Option<Chat>>, sink: &mut Sink) {
        match outcome {
            Some(Some(chat)) if !self.seen.insert(chat.external_id.clone()) => self.counts.repeated += 1,
            Some(Some(chat)) => {
                self.counts.off_branch += chat.off_branch;
                self.counts.other_senders += chat.other_senders;
                self.counts.missing_attachments += chat.missing_attachments;
                self.counts.no_text += chat.no_text;
                self.counts.attachment_texts += chat.attachment_texts;
                let account = self.account.clone();
                sink(account.as_deref(), chat);
            }
            Some(None) => self.counts.empty += 1,
            None => self.counts.unreadable += 1,
        }
    }
}

/// Feeds each element of a JSON array to a function as it is read, without ever holding the array.
pub struct Elements<'a>(pub &'a mut dyn FnMut(Value));

impl<'de> serde::de::DeserializeSeed<'de> for Elements<'_> {
    type Value = ();

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> serde::de::Visitor<'de> for Elements<'_> {
    type Value = ();

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a list")
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while let Some(element) = seq.next_element::<Value>()? {
            (self.0)(element);
        }

        Ok(())
    }
}

/// What to tell the person when a chats file fails to parse: it is too large, it is not this
/// provider's export (`not_ours`), or it is damaged.
pub fn parse_error(e: &serde_json::Error, not_ours: &str) -> String {
    if e.is_io() && e.to_string().contains("larger than the import limit") {
        "The export's chats file is too large to import.".into()
    } else if e.is_data() {
        not_ours.into()
    } else {
        "The export's chats file could not be read.".into()
    }
}

/// Milliseconds since 1970 from the time forms exports use: an ISO-8601 UTC string (`Z` or `+00:00`), or
/// MongoDB extended JSON `{"$date": {"$numberLong": "<ms>"}}`.
pub fn time(v: &Value) -> Option<u64> {
    if let Some(ms) = v.get("$date").and_then(|d| d.get("$numberLong")).and_then(Value::as_str) {
        return ms.parse().ok();
    }
    let text = v.as_str()?;
    let text = text.strip_suffix('Z').or_else(|| text.strip_suffix("+00:00"))?;
    let (date, clock) = text.split_once('T')?;
    let mut ymd = date.splitn(3, '-').map(|p| p.parse::<i64>().ok());
    let (year, month, day) = (ymd.next()??, ymd.next()??, ymd.next()??);
    let (clock, fraction) = clock.split_once('.').unwrap_or((clock, ""));
    let mut hms = clock.splitn(3, ':').map(|p| p.parse::<i64>().ok());
    let (hour, minute, second) = (hms.next()??, hms.next()??, hms.next()??);
    let in_range = (1970..=9999).contains(&year)
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && (0..24).contains(&hour)
        && (0..60).contains(&minute)
        && (0..=60).contains(&second);
    if !in_range || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let millis: i64 = format!("{fraction:0<3}")[..3].parse().ok()?;

    // Days since 1970-01-01 in the proleptic Gregorian calendar (Howard Hinnant's days_from_civil).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let year_of_era = y.rem_euclid(400);
    let day_of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;

    u64::try_from(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + millis).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_time_forms_exports_use() {
        assert_eq!(time(&json!("2026-09-22T10:00:00.000000Z")), Some(1_790_071_200_000));
        assert_eq!(time(&json!("2026-09-22T10:00:00.500000+00:00")), Some(1_790_071_200_500));
        assert_eq!(time(&json!({ "$date": { "$numberLong": "1790071200000" } })), Some(1_790_071_200_000));
        assert_eq!(time(&json!("2026-09-22T10:00:00+05:00")), None, "another offset is not guessed at");
        assert_eq!(time(&json!("yesterday")), None);
    }
}
