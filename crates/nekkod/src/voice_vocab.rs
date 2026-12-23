//! The words speech should spell the user's way (spec/phone/voice-words-commands-translate.md).
//!
//! Two lists. The user's own (`settings.voice.words`: a name and, optionally, how
//! it tends to be misheard), and names picked up from their projects and chats
//! (`voice:words`). Both are given to the recognizer as hints, and a finished
//! transcript is corrected with [`fix`]: the user's words replace what was
//! misheard, a picked-up name only gets its capitals right, so an ordinary
//! phrase ("trail mix") is never rewritten by a name nobody asked for.
//!
//! The phones hold the same correction for speech they recognize themselves;
//! packages/shared/fixtures/voice-words.json pins the three together.

use crate::routes::Ctx;
use nekko_store::SessionStore;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const CHANNELS: &[&str] = &["voice:words", "voice:transcribe"];

/// The most names picked up and offered.
const MAX_LEARNED: usize = 80;
/// Chats read for names, newest first, and how much of each message.
const CHATS_READ: usize = 150;
const MESSAGE_CHARS: usize = 4000;
/// How long a picked-up list is used before it is read again.
const LEARNED_TTL: Duration = Duration::from_secs(30 * 60);
/// The most separate words one name can be heard as.
const MAX_JOIN: usize = 5;
/// Whisper reads about 224 tokens of prompt; a longer list pushes its own start out.
const PROMPT_CHARS: usize = 600;

/// A name and the ways it is misheard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    pub text: String,
    pub heard: Vec<String>,
}

/// `settings.voice.words`, without the malformed entries.
pub fn own_words(voice: &Value) -> Vec<Word> {
    let text = |v: &Value| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    voice["words"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| {
            Some(Word {
                text: text(&w["text"])?,
                heard: w["heard"].as_array().into_iter().flatten().filter_map(text).collect(),
            })
        })
        .collect()
}

/// Letters and digits only, lowercased: what two spellings of a name share.
fn key(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Written without spaces between words (kana, han), so it is matched as plain text.
fn unspaced(s: &str) -> bool {
    s.chars().any(|c| matches!(c as u32, 0x3040..=0x30FF | 0x3400..=0x9FFF))
}

/// `text` with the listed names spelled as listed.
pub fn fix(text: &str, own: &[Word], learned: &[String]) -> String {
    let mut out = text.to_string();
    // The key of what is heard, the name it becomes, and whether separate words may join into it.
    let mut names: HashMap<String, (&str, bool)> = HashMap::new();
    for name in learned {
        names.insert(key(name), (name, false));
    }
    for word in own {
        names.insert(key(&word.text), (&word.text, true));
    }
    for word in own {
        for heard in &word.heard {
            if unspaced(heard) {
                out = out.replace(heard.as_str(), &word.text);
            } else {
                names.insert(key(heard), (&word.text, true));
            }
        }
    }
    names.remove("");
    if names.is_empty() {
        return out;
    }

    // Each run of letters and digits, as byte ranges.
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut start = None;
    for (i, c) in out.char_indices() {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                spans.push((s, i));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        spans.push((s, out.len()));
    }

    let mut fixed = String::with_capacity(out.len());
    let (mut at, mut i) = (0, 0);
    while i < spans.len() {
        let mut hit = None;
        let mut joined = String::new();
        for n in 0..MAX_JOIN.min(spans.len() - i) {
            let (from, to) = spans[i + n];
            // Only a space or a hyphen joins two words of one name.
            if n > 0 && !out[spans[i + n - 1].1..from].chars().all(|c| matches!(c, ' ' | '-')) {
                break;
            }
            joined.push_str(&key(&out[from..to]));
            if let Some((name, joins)) = names.get(joined.as_str())
                && (n == 0 || *joins)
            {
                hit = Some((n, *name, to));
            }
        }
        let (from, _) = spans[i];
        let Some((n, name, to)) = hit else {
            i += 1;
            continue;
        };
        let was = &out[from..to];
        fixed.push_str(&out[at..from]);
        // A lowercase name keeps the capital a sentence gave it.
        let same = was.to_lowercase() == name && was.chars().skip(1).all(|c| !c.is_uppercase());
        fixed.push_str(if same { was } else { name });
        at = to;
        i += n + 1;
    }
    fixed.push_str(&out[at..]);
    fixed
}

/// The names as hints for a recognizer: the app's own, the user's, then the picked-up ones.
pub fn hints(own: &[Word], learned: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    std::iter::once("Nekko".to_string())
        .chain(own.iter().map(|w| w.text.clone()))
        .chain(learned.iter().cloned())
        .filter(|w| seen.insert(w.to_lowercase()))
        .collect()
}

/// The hints as Whisper's prompt, cut at a whole name.
pub fn whisper_prompt(hints: &[String]) -> String {
    let mut out = String::new();
    for h in hints {
        if out.len() + h.len() + 2 > PROMPT_CHARS {
            break;
        }
        if !out.is_empty() {
            out.push_str(", ");
        }
        out.push_str(h);
    }
    out
}

/// Whisper can read its prompt back over near-silence. Three of the hints in
/// a row, in the list's order, and nothing else is that, not speech.
pub fn is_echo(text: &str, hints: &[String]) -> bool {
    let said: Vec<String> = text.split(',').map(key).filter(|w| !w.is_empty()).collect();
    let list: Vec<String> = hints.iter().map(|h| key(h)).collect();
    said.len() >= 3 && list.windows(said.len()).any(|w| w == said.as_slice())
}

/// Folder names that say nothing about the project.
const PLAIN_FOLDERS: &[&str] = &[
    "app",
    "apps",
    "api",
    "backend",
    "client",
    "code",
    "desktop",
    "dev",
    "docs",
    "documents",
    "downloads",
    "frontend",
    "home",
    "main",
    "project",
    "projects",
    "repo",
    "server",
    "site",
    "src",
    "test",
    "tests",
    "tmp",
    "web",
    "website",
    "work",
    "workspace",
];

/// Capitalized everywhere, and already in every recognizer's vocabulary.
const PLAIN_CAPITALS: &[&str] = &[
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "english",
    "japanese",
    "spanish",
    "french",
    "german",
    "chinese",
    "korean",
    "italian",
    "portuguese",
    "ok",
    "nekko",
];

/// A word of a message that could be a name. `None` for prose, paths, links, hashes and codes.
fn candidate(raw: &str, starts_sentence: bool) -> Option<&str> {
    let word = raw.trim_matches(|c: char| !c.is_alphanumeric());
    let word = word.strip_suffix("'s").or_else(|| word.strip_suffix("\u{2019}s")).unwrap_or(word);
    if !(3..=32).contains(&word.chars().count())
        || !word.chars().all(|c| c.is_alphanumeric() || c == '-')
        || raw.contains(['/', '\\', '@', '_', '=', '`', '#', '<', '$'])
    {
        return None;
    }
    let digits = word.chars().filter(|c| c.is_ascii_digit()).count();
    // A hash, an id or a key, never a name.
    if digits > 3 || (word.len() >= 6 && digits > 0 && word.chars().all(|c| c.is_ascii_hexdigit() || c == '-')) {
        return None;
    }
    let mut chars = word.chars();
    let first_upper = chars.next().is_some_and(char::is_uppercase);
    let (mut upper, mut lower) = (0, 0);
    for c in chars {
        if c.is_uppercase() {
            upper += 1;
        } else if c.is_lowercase() {
            lower += 1;
        }
    }
    // camelCase or PascalCase is a name wherever it stands; a plain capital only inside a sentence.
    let mixed = upper > 0 && lower > 0;
    (mixed || (first_upper && lower > 0 && !starts_sentence)).then_some(word)
}

/// Names worth hinting: the projects', then what the user's own messages
/// spell with capitals in at least two chats and hardly ever without.
/// Each is `{ text, from: "project" | "chats", chats? }`.
pub fn learn(projects: &[String], chats: &[Vec<String>], skip: &HashSet<String>) -> Vec<Value> {
    let mut seen: HashSet<String> = skip.clone();
    let mut out = Vec::new();
    for name in projects {
        let name = name.trim();
        let ok = (3..=40).contains(&name.chars().count())
            && name.chars().any(char::is_alphabetic)
            && !name.contains(['/', '\\'])
            && !PLAIN_FOLDERS.contains(&name.to_lowercase().as_str());
        if ok && seen.insert(key(name)) {
            out.push(json!({ "text": name, "from": "project" }));
        }
    }
    // Spelling -> chats it is in; lowercase word -> times it stands uncapitalized.
    let mut in_chats: HashMap<&str, usize> = HashMap::new();
    let mut plain: HashMap<String, usize> = HashMap::new();
    for chat in chats {
        let mut here: HashSet<&str> = HashSet::new();
        for message in chat {
            let mut code = false;
            for line in message.lines() {
                if line.trim_start().starts_with("```") {
                    code = !code;
                    continue;
                }
                if code {
                    continue;
                }
                let mut starts = true;
                for raw in line.split_whitespace() {
                    if let Some(word) = candidate(raw, starts) {
                        here.insert(word);
                    } else if raw.chars().next().is_some_and(char::is_lowercase) {
                        *plain.entry(key(raw)).or_default() += 1;
                    }
                    starts = raw.ends_with(['.', '!', '?', ':', ';']);
                }
            }
        }
        for word in here {
            *in_chats.entry(word).or_default() += 1;
        }
    }
    let mut found: Vec<(&str, usize)> = in_chats
        .into_iter()
        .filter(|(word, n)| {
            let k = key(word);
            *n >= 2 && plain.get(&k).copied().unwrap_or(0) < *n && !PLAIN_CAPITALS.contains(&k.as_str())
        })
        .collect();
    found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    for (word, n) in found {
        if out.len() >= MAX_LEARNED {
            break;
        }
        if seen.insert(key(word)) {
            out.push(json!({ "text": word, "from": "chats", "chats": n }));
        }
    }
    out.truncate(MAX_LEARNED);
    out
}

/// The names of a `voice:words` list.
fn texts(learned: &[Value]) -> Vec<String> {
    learned.iter().filter_map(|w| w["text"].as_str().map(str::to_string)).collect()
}

type Kept = (Instant, Arc<Vec<Value>>);

/// The picked-up names per profile folder, before the user's own and ignored words are left out.
fn kept() -> &'static Mutex<HashMap<PathBuf, Kept>> {
    static KEPT: OnceLock<Mutex<HashMap<PathBuf, Kept>>> = OnceLock::new();
    KEPT.get_or_init(Mutex::default)
}

/// The kept names of a profile and whether they are due to be read again.
fn kept_names(dir: &Path) -> (Option<Arc<Vec<Value>>>, bool) {
    let kept = kept().lock().unwrap_or_else(|e| e.into_inner());
    let found = kept.get(dir);
    (found.map(|(_, names)| names.clone()), found.is_none_or(|(at, _)| at.elapsed() >= LEARNED_TTL))
}

/// Reads a profile's projects and its newest chats for names, off the async threads.
async fn read_names(store: Arc<SessionStore>, dir: PathBuf, settings: Value) -> Arc<Vec<Value>> {
    let names = tokio::task::spawn_blocking(move || {
        let projects: Vec<String> = settings["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|w| [w["name"].as_str(), w["repo"]["fullName"].as_str().and_then(|n| n.rsplit('/').next())])
            .flatten()
            .map(str::to_string)
            .collect();
        let chats: Vec<Vec<String>> = store
            .summaries()
            .iter()
            .filter(|s| s["incognito"] != true)
            .take(CHATS_READ)
            .filter_map(|s| store.finder_text(s["id"].as_str()?))
            .map(|view| {
                view["messages"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|m| m["role"] == "user")
                    .filter_map(|m| m["content"].as_str())
                    .map(|t| t.chars().take(MESSAGE_CHARS).collect())
                    .collect()
            })
            .collect();
        learn(&projects, &chats, &HashSet::new())
    })
    .await
    .unwrap_or_default();
    let names = Arc::new(names);
    kept().lock().unwrap_or_else(|e| e.into_inner()).insert(dir, (Instant::now(), names.clone()));
    names
}

/// The picked-up names without the ones the user listed or ignored.
fn offered(names: &[Value], voice: &Value) -> Vec<Value> {
    let mut skip: HashSet<String> = own_words(voice).iter().map(|w| key(&w.text)).collect();
    skip.extend(voice["ignoredWords"].as_array().into_iter().flatten().filter_map(Value::as_str).map(key));
    names.iter().filter(|n| n["text"].as_str().is_some_and(|t| !skip.contains(&key(t)))).cloned().collect()
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let settings = crate::settings::active(ctx).store.get();
    let voice = settings["voice"].clone();
    let dir = ctx.profiles.active_stores().1.scope.dir().to_path_buf();
    let (ready, due) = kept_names(&dir);
    match channel {
        "voice:words" => {
            let names = match ready {
                Some(names) if !due => names,
                _ => read_names(ctx.active_sessions(), dir, settings).await,
            };
            Ok(json!({ "learned": offered(&names, &voice) }))
        }
        "voice:transcribe" => {
            // Speech never waits for the chats to be read: the first piece goes without them.
            if due {
                tokio::spawn(read_names(ctx.active_sessions(), dir, settings));
            }
            let learned = ready.map(|names| texts(&offered(&names, &voice))).unwrap_or_default();
            ctx.voice
                .transcribe(args.first().unwrap_or(&Value::Null), args.get(1).unwrap_or(&Value::Null), &learned)
                .await
        }
        other => Err(format!("{other} is not a voice words channel")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(v: &Value) -> Vec<String> {
        v.as_array().into_iter().flatten().filter_map(|s| s.as_str().map(str::to_string)).collect()
    }

    #[test]
    fn a_transcript_is_corrected_as_the_shared_cases_say() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../packages/shared/fixtures/voice-words.json")).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert!(cases.len() > 10);
        for case in cases {
            let own = own_words(&json!({ "words": case["own"] }));
            let out = fix(case["text"].as_str().unwrap(), &own, &list(&case["learned"]));
            assert_eq!(json!(out), case["out"], "{}", case["name"]);
        }
    }

    #[test]
    fn names_come_from_projects_and_from_two_chats_or_more() {
        let chats = vec![
            vec!["Move Floop to the fleet. Then ask Davide about the relayHost.".to_string()],
            vec!["is Floop done? relayHost is down, commit a1b2c3d in src/Main.rs".to_string()],
            vec!["Use Settings and settings and the settings page".to_string()],
            vec!["The Settings page, on Monday".to_string(), "```\nlet FancyType = 1\n```\nuse FancyType".to_string()],
            vec!["Only code: see Monday".to_string()],
        ];
        let projects = ["trailmix", "code", "tidewater", "trailmix"].map(str::to_string);
        let names = learn(&projects, &chats, &HashSet::new());
        assert_eq!(
            json!(names),
            json!([
                { "text": "trailmix", "from": "project" },
                { "text": "tidewater", "from": "project" },
                { "text": "Floop", "from": "chats", "chats": 2 },
                { "text": "relayHost", "from": "chats", "chats": 2 },
            ])
        );
    }

    #[test]
    fn secrets_paths_and_links_are_never_picked_up() {
        for raw in
            ["sk-ant-Api03x9912", "https://Example.com/Foo", "Philip@example.com", "MY_TOKEN", "deadBEEF01", "$Home"]
        {
            assert_eq!(candidate(raw, false), None, "{raw}");
        }
        assert_eq!(candidate("(Kalaris's", false), Some("Kalaris"));
        assert_eq!(candidate("Kalaris", true), None, "a sentence's first word says nothing");
    }

    #[test]
    fn the_users_own_and_ignored_words_are_not_offered_again() {
        let names = learn(&["getsu", "floop", "vaizer"].map(str::to_string), &[], &HashSet::new());
        let voice = json!({ "words": [{ "text": "Getsu" }], "ignoredWords": ["floop"] });
        assert_eq!(texts(&offered(&names, &voice)), ["vaizer"]);
    }

    #[test]
    fn the_prompt_is_cut_at_a_name_and_its_echo_is_not_speech() {
        let own = [Word { text: "trailmix".into(), heard: vec![] }, Word { text: "Nekko".into(), heard: vec![] }];
        let h = hints(&own, &["getsu".into(), "Floop".into()]);
        assert_eq!(whisper_prompt(&h), "Nekko, trailmix, getsu, Floop");
        assert!(is_echo("Nekko, trailmix, getsu.", &h) && is_echo("trailmix, getsu, Floop", &h));
        assert!(!is_echo("trailmix, getsu", &h) && !is_echo("Nekko, send it, please", &h));
        let many: Vec<String> = (0..500).map(|i| format!("project{i}")).collect();
        let p = whisper_prompt(&many);
        assert!(p.len() <= PROMPT_CHARS && p.split(", ").all(|w| many.iter().any(|m| m == w)));
    }
}
