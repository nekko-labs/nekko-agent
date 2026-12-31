//! Drafts of automations made in a chat (#5804): what `propose_automation`
//! (nekko-turn `automation_tool`) was called with, repaired where the meaning
//! is clear, checked, and turned into a proposal for the chat's card.
//!
//! Everything here is a pure function over values. It is handed a copy of the
//! list and gives back JSON, so there is nothing in it that could save an
//! automation, turn one on or run one. The card does the saving, on a click,
//! through `workflow:create` and `workflow:update`.
//!
//! A stored automation can hold keys and webhook addresses, and a chat goes to
//! its model and wherever it is copied. So a change carries what the call said
//! and the ids of the steps it keeps ([`edit_of`]), never a stored value, and
//! the text for the agent hides what looks like a key ([`told`]).
//!
//! What a call leaves out is not guessed: [`Outcome::Unknown`] names it and
//! the agent asks the person for just that.

use crate::workflow_rules as rules;
use chrono::{Duration, NaiveDate, NaiveTime, TimeZone};
use nekko_privacy::secretish;
use serde_json::{Map, Value, json};

const MAX_STEPS: usize = 12;
const MAX_NAME: usize = 80;
const MAX_DO: usize = 4_000;
/// How far ahead a one-time run may be set.
const MAX_AHEAD_DAYS: i64 = 366;

/// What `can: "read"` allows, in Claude Code's allowed-tools syntax. Under an
/// allowlist `gh` and `git` are held to reads (`nekko_turn::workflow_access`).
pub const READ_ALLOWED: &[&str] = &["Read", "Grep", "Glob", "WebFetch", "Bash(gh *)", "Bash(git *)"];

/// What a draft is checked against.
pub struct Context<'a> {
    pub now: f64,
    /// The automations there are (`workflows:list`), to change one.
    pub workflows: &'a [Value],
    /// The chat it is drafted in: it runs there, in that chat's folder.
    pub workspace_id: Option<&'a str>,
    /// The chat's model, when it may run with nobody there.
    pub model: Option<(&'a str, &'a str)>,
    /// Why the chat's own model may not run unattended, if it may not.
    pub refused: Option<&'a str>,
    /// GitHub is connected, which a start on a GitHub event needs.
    pub github: bool,
    /// The chat looks into why this automation (its id) stopped. It has read
    /// what a run said, which anyone may have written, so its proposals are
    /// held to that automation and to what cannot give it more ([`fix_refusal`]).
    pub fix: Option<&'a str>,
    /// Fresh ids for its triggers (they key the poll cursors).
    pub ids: &'a dyn Fn() -> String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Shown as a card. `text` is what the agent reads.
    Ready { text: String, proposal: Value },
    /// Not shown: what the agent has to ask the person first.
    Unknown { text: String, missing: Vec<String> },
    /// An existing automation as it is now, for the agent to change.
    Current { text: String },
}

/* ------------------------------ repair ------------------------------ */

fn text_of(v: &Value) -> Option<String> {
    let s = match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(_) => nekko_js::display(v),
        _ => return None,
    };
    let low = s.to_lowercase();
    // A small model writes the word for nothing where a field should be left out.
    (!s.is_empty() && !matches!(low.as_str(), "null" | "none" | "n/a" | "unknown" | "undefined")).then_some(s)
}

fn field(input: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| input.get(*k).and_then(text_of))
}

fn int(input: &Value, key: &str) -> Result<Option<i64>, String> {
    let Some(text) = field(input, &[key]) else { return Ok(None) };
    match text.parse::<f64>() {
        Ok(n) if n.fract() == 0.0 && n.abs() < 1e9 => Ok(Some(n as i64)),
        _ => Err(format!("`{key}` must be a whole number, not {text:?}.")),
    }
}

/// A list however it was written: an array, a JSON array in a string, or `a, b`.
fn list(input: &Value, key: &str) -> Vec<String> {
    match input.get(key) {
        Some(Value::Array(a)) => a.iter().filter_map(text_of).collect(),
        Some(Value::String(s)) => match serde_json::from_str::<Value>(s) {
            Ok(Value::Array(a)) => a.iter().filter_map(text_of).collect(),
            _ => s.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect(),
        },
        Some(v) => text_of(v).into_iter().collect(),
        None => Vec::new(),
    }
}

/// What the agent reads in place of a stored text that looks like it holds a key.
const HIDDEN: &str = "[hidden: it looks like it holds a key]";

/// A stored value as the agent may read it.
fn told(v: &Value) -> String {
    let s = nekko_js::display(v);
    if secretish(&s) { HIDDEN.into() } else { s }
}

/// A step's name and kind, as the agent is shown them.
fn listed(s: &Value) -> String {
    let name = match told(&s["name"]) {
        hidden if hidden == HIDDEN => told(&s["id"]),
        name => name,
    };
    let kind = match s["kind"].as_str() {
        Some("approve") => "ask_me, waits for the user's yes".into(),
        _ => nekko_js::display(&s["kind"]),
    };
    format!("{name} ({kind})")
}

/// What a step does, as the agent is shown it.
fn shown(run: &Value) -> String {
    cut(&told(run), 600)
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// `8`, `8am`, `8:30 PM`, `08:00`, `noon`.
fn time_of(text: &str) -> Option<NaiveTime> {
    let t = text.trim().to_lowercase().replace(['.', ' '], "");
    match t.as_str() {
        "noon" | "midday" => return NaiveTime::from_hms_opt(12, 0, 0),
        "midnight" => return NaiveTime::from_hms_opt(0, 0, 0),
        _ => {}
    }
    let (digits, half) = match (t.strip_suffix("am"), t.strip_suffix("pm")) {
        (Some(d), _) => (d, Some(0)),
        (_, Some(d)) => (d, Some(12)),
        _ => (t.as_str(), None),
    };
    let mut parts = digits.split(':');
    let hour: u32 = parts.next()?.parse().ok()?;
    let minute: u32 = parts.next().map_or(Some(0), |m| m.parse().ok())?;
    // `08:00:00` is fine; anything else after the minutes is not.
    if parts.next().is_some_and(|s| s.parse::<u32>().is_err()) {
        return None;
    }
    let hour = match half {
        Some(_) if !(1..=12).contains(&hour) => return None,
        Some(add) => hour % 12 + add,
        None => hour,
    };
    NaiveTime::from_hms_opt(hour, minute, 0)
}

fn times(input: &Value) -> Result<Vec<NaiveTime>, String> {
    let mut out: Vec<NaiveTime> = Vec::new();
    for t in list(input, "time") {
        let at = time_of(&t).ok_or_else(|| format!("`time` must be HH:MM on a 24 hour clock, not {t:?}."))?;
        if !out.contains(&at) {
            out.push(at);
        }
    }
    out.sort();
    Ok(out)
}

/// Days as cron numbers, Sunday 0.
fn days(input: &Value) -> Result<Vec<u32>, String> {
    let mut out: Vec<u32> = Vec::new();
    for d in list(input, "days") {
        let low = d.to_lowercase();
        let found: &[u32] = match low.as_str() {
            "weekdays" | "weekday" => &[1, 2, 3, 4, 5],
            "weekend" | "weekends" => &[0, 6],
            _ => match low.get(..3) {
                Some("sun") => &[0],
                Some("mon") => &[1],
                Some("tue") => &[2],
                Some("wed") => &[3],
                Some("thu") => &[4],
                Some("fri") => &[5],
                Some("sat") => &[6],
                _ => return Err(format!("`days` takes mon, tue, wed, thu, fri, sat and sun, not {d:?}.")),
            },
        };
        out.extend(found.iter().filter(|n| !out.contains(n)).copied().collect::<Vec<_>>());
    }
    out.sort_unstable();
    Ok(out)
}

const STARTS: &str =
    "once, every_day, weekdays, weekly, monthly, every_minutes, every_hours, pr_opened, pr_updated or checks_failed";

#[derive(Debug, Clone, PartialEq)]
enum Start {
    Once,
    Minutes,
    Hours,
    Daily,
    Weekdays,
    Weekly,
    Monthly,
    Cron(String),
    Github(&'static str),
}

/// What starts it, from the call: the word itself, a word that means the
/// same, or, with no `start`, the fields that only go with one.
fn start_of(input: &Value) -> Result<Option<Start>, String> {
    let Some(raw) = field(input, &["start", "when", "schedule", "repeat"]) else {
        let has = |k: &str| field(input, &[k]).is_some();
        return Ok(if !list(input, "days").is_empty() {
            Some(Start::Weekly)
        } else if has("day_of_month") {
            Some(Start::Monthly)
        } else if has("date") || has("in_minutes") {
            Some(Start::Once)
        } else {
            None
        });
    };
    let word = raw.to_lowercase().replace(['-', ' '], "_");
    Ok(Some(match word.as_str() {
        "once" | "one_time" | "one_off" | "at" => Start::Once,
        "minutes" | "minute" | "every_minutes" => Start::Minutes,
        "hours" | "hour" | "hourly" | "every_hour" | "every_hours" => Start::Hours,
        "daily" | "day" | "days" | "every_day" | "everyday" => Start::Daily,
        "weekdays" | "weekday" | "every_weekday" | "workdays" => Start::Weekdays,
        "weekly" | "week" | "every_week" => Start::Weekly,
        "monthly" | "month" | "every_month" => Start::Monthly,
        "pr_opened" | "pr_open" | "pull_request_opened" | "pull_request" => Start::Github("pr_opened"),
        "pr_updated" | "pull_request_updated" => Start::Github("pr_updated"),
        "checks_failed" | "check_failed" | "ci_failed" | "workflow_run_failed" => Start::Github("workflow_run_failed"),
        _ if rules::is_valid_cron(&raw) => Start::Cron(raw.split_whitespace().collect::<Vec<_>>().join(" ")),
        _ => return Err(format!("`start` must be {STARTS}, not {raw:?}.")),
    }))
}

/* ------------------------------ parts ------------------------------- */

/// One cron trigger for each minute the times fall on.
fn cron_triggers(times: &[NaiveTime], rest: &str, ids: &dyn Fn() -> String) -> Vec<Value> {
    use chrono::Timelike;
    let mut by_minute: Vec<(u32, Vec<String>)> = Vec::new();
    for t in times {
        match by_minute.iter_mut().find(|(m, _)| *m == t.minute()) {
            Some((_, hours)) => hours.push(t.hour().to_string()),
            None => by_minute.push((t.minute(), vec![t.hour().to_string()])),
        }
    }
    by_minute
        .into_iter()
        .map(|(m, h)| json!({ "id": ids(), "kind": "schedule", "cron": format!("{m} {} {rest}", h.join(",")) }))
        .collect()
}

/// Why "every day" cannot be what the user said: their own words, which the
/// call copies, name weekdays or days of the week. Small models copy "weekdays
/// at 9" and then pick every day (#5804). Nothing is changed for them: the
/// agent sends it again, so the words decide and not this list of them.
fn not_every_day(input: &Value) -> Option<String> {
    const DAYS: &[&str] = &[
        "weekday",
        "workday",
        "working day",
        "business day",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
        "weekend",
        "werktag",
        "montag",
        "dienstag",
        "mittwoch",
        "donnerstag",
        "freitag",
        "samstag",
        "sonntag",
        "wochenende",
        "lundi",
        "mardi",
        "mercredi",
        "jeudi",
        "vendredi",
        "samedi",
        "dimanche",
        "lunes",
        "martes",
        "miércoles",
        "jueves",
        "viernes",
        "sábado",
        "domingo",
        "平日",
        "曜",
    ];
    let said = field(input, &["when_said"])?;
    let low = said.to_lowercase();
    DAYS.iter().any(|d| low.contains(d)).then(|| {
        format!(
            "You wrote that the user said {:?}, but `start` is every day, all seven days. Use weekdays for Monday to Friday, or weekly with `days` for the days they named. If they did mean every day, leave out `when_said`.",
            cut(&said, 200)
        )
    })
}

/// The triggers a call describes, or `None` with what is missing in `ask`.
fn triggers<Tz: TimeZone>(
    zone: &Tz,
    input: &Value,
    ctx: &Context<'_>,
    ask: &mut Vec<String>,
) -> Result<Option<Vec<Value>>, String> {
    let times = times(input)?;
    let Some(start) = start_of(input)? else {
        ask.push(match times.is_empty() {
            true => "when it should run: at a time, how often, or what has to happen first (`start`)".into(),
            false => "how often: once, every day, on weekdays, or on which days (`start`)".into(),
        });
        return Ok(None);
    };
    let need_time = |ask: &mut Vec<String>| {
        if times.is_empty() {
            ask.push("at what time of day (`time`)".into());
        }
        !times.is_empty()
    };
    let interval = |unit_ms: i64, ask: &mut Vec<String>, word: &str| -> Result<Option<Vec<Value>>, String> {
        match int(input, "every")? {
            Some(n) if (1..=10_000).contains(&n) => {
                Ok(Some(vec![json!({ "id": (ctx.ids)(), "kind": "schedule", "intervalMs": n * unit_ms })]))
            }
            Some(n) => Err(format!("`every` must be 1 or more, not {n}.")),
            None => {
                ask.push(format!("how many {word} between runs (`every`)"));
                Ok(None)
            }
        }
    };
    let on_days = |ask: &mut Vec<String>| -> Result<Option<Vec<Value>>, String> {
        let days = days(input)?;
        if days.is_empty() {
            ask.push("on which day or days of the week (`days`)".into());
        }
        let spec = match days.as_slice() {
            [1, 2, 3, 4, 5] => "1-5".to_string(),
            [_, _, _, _, _, _, _] => "*".to_string(),
            some => some.iter().map(u32::to_string).collect::<Vec<_>>().join(","),
        };
        Ok((need_time(ask) && !days.is_empty()).then(|| cron_triggers(&times, &format!("* * {spec}"), ctx.ids)))
    };
    Ok(match start {
        Start::Minutes => interval(60_000, ask, "minutes")?,
        Start::Hours => interval(3_600_000, ask, "hours")?,
        // "Every day" with days named means those days.
        Start::Daily | Start::Weekdays if !days(input)?.is_empty() => on_days(ask)?,
        Start::Daily => {
            if let Some(why) = not_every_day(input) {
                return Err(why);
            }
            need_time(ask).then(|| cron_triggers(&times, "* * *", ctx.ids))
        }
        Start::Weekdays => need_time(ask).then(|| cron_triggers(&times, "* * 1-5", ctx.ids)),
        Start::Weekly => on_days(ask)?,
        Start::Monthly => {
            let day = int(input, "day_of_month")?;
            if day.is_some_and(|d| !(1..=31).contains(&d)) {
                return Err("`day_of_month` must be 1 to 31.".into());
            }
            if day.is_none() {
                ask.push("on which day of the month (`day_of_month`)".into());
            }
            let ok = need_time(ask);
            day.filter(|_| ok).map(|d| cron_triggers(&times, &format!("{d} * *"), ctx.ids))
        }
        Start::Cron(cron) => Some(vec![json!({ "id": (ctx.ids)(), "kind": "schedule", "cron": cron })]),
        Start::Once => once(zone, input, &times, ctx, ask)?
            .map(|at| vec![json!({ "id": (ctx.ids)(), "kind": "schedule", "runAt": at })]),
        Start::Github(event) => {
            let repo = field(input, &["repo", "repository"]).map(|r| {
                let r = r.trim_start_matches("https://").trim_start_matches("github.com/");
                r.trim_end_matches('/').trim_end_matches(".git").to_string()
            });
            match repo {
                None => {
                    ask.push("which GitHub repository, as owner/name (`repo`)".into());
                    None
                }
                Some(r) => {
                    let mut parts = r.split('/');
                    let word = |p: Option<&str>| {
                        p.is_some_and(|p| {
                            !p.is_empty()
                                && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
                        })
                    };
                    if !(word(parts.next()) && word(parts.next()) && parts.next().is_none()) {
                        return Err(format!("`repo` must be owner/name, not {r:?}. Ask the user for the full name."));
                    }
                    if !ctx.github {
                        ask.push("to connect GitHub under Connectors first: this start needs it".into());
                    }
                    ctx.github.then(|| {
                        vec![json!({ "id": (ctx.ids)(), "kind": "connector", "connector": "github", "event": event, "repo": r })]
                    })
                }
            }
        }
    })
}

/// The moment of a one-time run, ms since the epoch.
fn once<Tz: TimeZone>(
    zone: &Tz,
    input: &Value,
    times: &[NaiveTime],
    ctx: &Context<'_>,
    ask: &mut Vec<String>,
) -> Result<Option<i64>, String> {
    let now = ctx.now as i64;
    let limit = now + MAX_AHEAD_DAYS * 86_400_000;
    if let Some(n) = int(input, "in_minutes")? {
        let at = now + n.saturating_mul(60_000);
        return if n < 1 || at > limit {
            Err("`in_minutes` must be at least 1 and within a year.".into())
        } else {
            Ok(Some(at))
        };
    }
    if times.len() > 1 {
        return Err("`once` takes one time.".into());
    }
    let today = zone.timestamp_millis_opt(now).single().ok_or("The clock could not be read.")?.date_naive();
    // `2026-12-30T09:00` in `date` holds its own time.
    let raw = field(input, &["date"]);
    let (day, inner) = match raw.as_deref().map(|d| d.split_once(['T', ' ']).map_or((d, None), |(d, t)| (d, Some(t)))) {
        None => (None, None),
        Some((d, t)) => {
            let day = match d.to_lowercase().as_str() {
                "today" => Some(today),
                "tomorrow" => today.succ_opt(),
                _ => NaiveDate::parse_from_str(d, "%Y-%m-%d").ok(),
            };
            (Some(day.ok_or_else(|| format!("`date` must be YYYY-MM-DD, not {d:?}."))?), t.and_then(time_of))
        }
    };
    let Some(time) = times.first().copied().or(inner) else {
        ask.push(
            if day.is_some() {
                "at what time that day (`time`)"
            } else {
                "on which day and at what time (`date`, `time`)"
            }
            .into(),
        );
        return Ok(None);
    };
    let at = |day: NaiveDate| zone.from_local_datetime(&day.and_time(time)).earliest().map(|t| t.timestamp_millis());
    let found = match day {
        Some(d) => at(d),
        // Only a time: the next time the clock says so.
        None => at(today).filter(|t| *t > now).or_else(|| at(today + Duration::days(1))),
    }
    .ok_or("That time does not exist on that day (the clocks change). Pick another.")?;
    if found <= now {
        return Err("That time has already passed. Ask the user for a later one, or do the work now.".into());
    }
    if found > limit {
        return Err("A one-time run can be at most a year ahead.".into());
    }
    Ok(Some(found))
}

struct StepIn {
    name: Option<String>,
    run: Option<String>,
    if_fails: Option<String>,
    /// It stops and waits for the person's yes (#5806).
    asks: bool,
}

/// Whether a listed step is one that asks: `ask_me`, or the word for its kind.
fn asks(step: &Value) -> bool {
    let word = |k: &str| step.get(k).map(|v| nekko_js::display(v).trim().to_lowercase());
    matches!(word("ask_me").as_deref(), Some("true" | "yes"))
        || matches!(word("kind").as_deref(), Some("approve" | "ask" | "ask_me"))
}

/// Whether a step that does work says it will wait for the user. It cannot:
/// the run would go straight on and send what they wanted to see first.
fn only_says_it_waits(text: &str) -> bool {
    const SAYS: &[&str] = &[
        "wait for approval",
        "wait for the user",
        "wait for user",
        "wait for my",
        "wait for confirmation",
        "user approves",
        "user confirms",
        "user's approval",
        "user approval",
        "approval from the user",
        "approved by the user",
        "once approved",
        "if approved",
        "after approval",
        "upon approval",
        "draft for approval",
        "for approval and",
        "to the user for review",
        "to the user for approval",
        "ask for approval",
        "request approval",
        "once i approve",
        "after i approve",
        "until i approve",
    ];
    let low = text.to_lowercase();
    SAYS.iter().any(|s| low.contains(s))
}

const REF: (&str, &str) = ("{{steps.", ".output}}");

/// The steps whose results a text shows, and the text without them.
fn results_in(text: &str) -> (Vec<String>, String) {
    let (mut ids, mut left, mut rest) = (Vec::new(), String::new(), text);
    while let Some((before, after)) = rest.split_once(REF.0) {
        let Some((id, tail)) = after.split_once(REF.1).filter(|(id, _)| !id.contains(['{', '}'])) else { break };
        left.push_str(before);
        ids.push(id.to_string());
        rest = tail;
    }
    left.push_str(rest);
    (ids, left.trim().to_string())
}

/// What a step that asks shows: the question, then what the steps before it
/// made. The engine fills that in, so a yes is for the thing itself and not
/// for the agent's words about it.
fn question(text: Option<&str>, old: Option<&str>, before: &[Value]) -> String {
    let there = |id: &String| before.iter().any(|s| s["id"] == json!(id));
    let mut show: Vec<String> = old.map(|o| results_in(o).0).unwrap_or_default().into_iter().filter(there).collect();
    if show.is_empty() {
        show.extend(before.last().and_then(|s| s["id"].as_str()).map(str::to_string));
    }
    let ask = text.map(|t| results_in(t).1).filter(|t| !t.is_empty()).unwrap_or_else(|| "Shall I go on?".into());
    std::iter::once(ask).chain(show.iter().map(|id| format!("{}{id}{}", REF.0, REF.1))).collect::<Vec<_>>().join("\n\n")
}

fn steps_in(input: &Value) -> Vec<StepIn> {
    let parsed;
    let raw = match input.get("steps") {
        Some(Value::String(s)) => {
            parsed = serde_json::from_str::<Value>(s).ok().filter(Value::is_array).unwrap_or_else(|| json!([s]));
            Some(&parsed)
        }
        // One step without the list around it.
        Some(o @ Value::Object(_)) => {
            parsed = json!([o]);
            Some(&parsed)
        }
        other => other,
    };
    let mut out: Vec<StepIn> = raw
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|s| match s {
            Value::Object(_) => StepIn {
                name: field(s, &["name", "title"]),
                run: field(s, &["do", "prompt", "instruction", "instructions", "description", "text", "run"]),
                if_fails: field(s, &["if_fails"]),
                asks: asks(s),
            },
            other => StepIn { name: None, run: text_of(other), if_fails: None, asks: false },
        })
        .filter(|s| s.name.is_some() || s.run.is_some() || s.asks)
        .collect();
    if out.is_empty()
        && let Some(run) = field(input, &["do", "prompt", "instruction", "task"])
    {
        out.push(StepIn { name: None, run: Some(run), if_fails: None, asks: false });
    }
    out
}

/// A name from the start of an instruction.
fn name_from(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default();
    let words: Vec<&str> = line.split_whitespace().take(6).collect();
    let name = cut(words.join(" ").trim_end_matches([',', '.', ':', ';']), 48);
    if name.is_empty() { "New automation".into() } else { name }
}

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// The steps a call lists. A step named like one the automation has keeps
/// what the call does not say about it: its kind, model, retries and routes.
fn steps(input: &Value, base: Option<&Value>, ask: &mut Vec<String>) -> Result<Option<Vec<Value>>, String> {
    let given = steps_in(input);
    if given.is_empty() {
        return Ok(None);
    }
    if given.len() > MAX_STEPS {
        return Err(format!("At most {MAX_STEPS} steps. Put small ones together."));
    }
    let old: Vec<&Value> =
        base.and_then(|b| b.get("steps")).and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
    let mut out: Vec<Value> = Vec::new();
    let mut routes: Vec<Option<String>> = Vec::new();
    for mut s in given {
        // By its name, or by its id when the name was hidden from the agent.
        let kept = s.name.as_deref().and_then(|n| {
            let by = |k: &str| old.iter().find(|o| o.get(k).and_then(Value::as_str).is_some_and(|have| same(have, n)));
            // Or as it was listed, with its kind behind it: read as a new step, it would lose
            // everything the agent is not shown, such as where an action posts.
            by("name").or_else(|| by("id")).or_else(|| old.iter().find(|o| same(&listed(o), n)))
        });
        let name = match (&s.name, &s.run) {
            (Some(n), _) => cut(n, MAX_NAME),
            (None, _) if s.asks => "Ask me".into(),
            (None, Some(run)) => name_from(run),
            (None, None) => continue,
        };
        if out.iter().any(|o: &Value| {
            o["name"].as_str().is_some_and(|n| same(n, &name)) || kept.is_some_and(|k| k["id"] == o["id"])
        }) {
            return Err(format!("Two steps are called {name:?}. Give each its own name."));
        }
        // The agent wrote back what it was shown for a hidden text: the step stays as it is.
        if kept.is_some() && s.run.as_deref() == Some(HIDDEN) {
            s.run = None;
        }
        // It wrote back what it was shown, word for word: nothing about the step changed. An action
        // or a skill cannot be rewritten here, so without this, listing it again would be refused.
        if !s.asks
            && let Some(k) = kept.filter(|k| k["kind"] != json!("approve"))
            && s.run.as_deref().is_some_and(|r| r.trim() == shown(&k["run"]).trim())
        {
            s.run = None;
        }
        if s.run.as_deref().is_some_and(|r| r.contains(HIDDEN)) {
            return Err(format!(
                "Part of the step {name:?} is hidden from you, so writing it again would lose that part. To keep the step, give only its name; the user can change it on the Automations page."
            ));
        }
        let asked = kept.is_some_and(|k| k["kind"] == json!("approve"));
        if s.asks && kept.is_some() && !asked {
            return Err(format!(
                "The step {name:?} does work, so it cannot also be the one that asks. Keep it, and add a step with another name and `ask_me` where the run should wait."
            ));
        }
        let asks = s.asks || asked;
        let mut step = match kept {
            Some(k) => k.as_object().cloned().unwrap_or_default(),
            None => {
                let mut id = rules::slugify(&name);
                while out.iter().chain(old.iter().copied()).any(|o| o["id"] == json!(id)) {
                    id.push_str("-2");
                }
                Map::from_iter([
                    ("id".to_string(), json!(id)),
                    ("name".into(), json!(name)),
                    ("kind".into(), json!(if asks { "approve" } else { "prompt" })),
                ])
            }
        };
        match s.run {
            Some(run) if run.chars().count() > MAX_DO => {
                return Err(format!("The step {name:?} is too long: at most {MAX_DO} characters."));
            }
            run if asks => {
                let old = kept.and_then(|k| k["run"].as_str());
                match old.filter(|_| run.is_none()) {
                    // Kept as it is, but what it shows has to come before it still.
                    Some(old) => {
                        if results_in(old).0.iter().any(|id| !out.iter().any(|o| o["id"] == json!(id))) {
                            return Err(format!(
                                "The step {name:?} shows the user the result of a step that no longer comes before it. Give its `do` again, or keep that step before it."
                            ));
                        }
                    }
                    None => {
                        step.insert("run".into(), json!(question(run.as_deref(), old, &out)));
                    }
                }
            }
            // An action, a skill or another automation is named by its `run`, not told in words.
            Some(_) if !matches!(step.get("kind").and_then(Value::as_str), Some("prompt" | "shell")) => {
                return Err(format!(
                    "The step {name:?} is not an instruction, so it cannot be rewritten here. To keep it, give only its name; the user can change it on the Automations page."
                ));
            }
            // Fine for what comes after a step that does wait ("post the approved update").
            Some(run) if only_says_it_waits(&run) && !out.iter().any(|o| o["kind"] == json!("approve")) => {
                return Err(format!(
                    "The step {name:?} speaks of the user's approval, but nothing stops the run there: only a step with `ask_me` waits. Give the step that makes the thing, then one with `ask_me` true, then the step that sends or posts it. If it means somebody else's approval, such as a review on GitHub, say whose."
                ));
            }
            Some(run) => {
                step.insert("run".into(), json!(run));
            }
            None if kept.is_some() => {}
            None => {
                ask.push(format!("what the step {name:?} should do"));
                step.insert("run".into(), json!(""));
            }
        }
        out.push(Value::Object(step));
        routes.push(s.if_fails);
    }
    for (i, route) in routes.into_iter().enumerate() {
        let Some(route) = route else { continue };
        let step = out[i].clone();
        let Some(step_obj) = out[i].as_object_mut() else { continue };
        // For a step that asks this is where a no goes. A no is never a yes.
        if step["kind"] == json!("approve")
            && matches!(route.to_lowercase().as_str(), "continue" | "next" | "skip" | "retry" | "try again")
        {
            return Err(format!(
                "`if_fails` of {} is what happens when the user says no: stop, or the name of the step to go back to.",
                step["name"]
            ));
        }
        match route.to_lowercase().as_str() {
            "stop" | "fail" | "end" => {
                step_obj.remove("onFailure");
                step_obj.remove("continueOnError");
            }
            "continue" | "next" | "skip" => {
                step_obj.remove("onFailure");
                step_obj.insert("continueOnError".into(), json!(true));
            }
            "retry" | "try again" => {
                step_obj.insert("retries".into(), json!(1));
            }
            _ => {
                let route = route.trim_start_matches("go back to ").to_string();
                let target = out
                    .iter()
                    .find(|o| o["name"].as_str().is_some_and(|n| same(n, &route)) || o["id"] == json!(route))
                    .map(|o| o["id"].clone());
                match target {
                    Some(id) => {
                        out[i]["onFailure"] = json!({ "goto": "step", "stepId": id });
                        out[i].as_object_mut().map(|o| o.remove("continueOnError"));
                    }
                    None => {
                        return Err(format!(
                            "`if_fails` of {} must be stop, continue or the name of a step in the list, not {route:?}.",
                            step["name"]
                        ));
                    }
                }
            }
        }
    }
    // A yes with nothing after it asks for nothing. One that was last before may stay so.
    if let Some(last) = out.last().filter(|s| s["kind"] == json!("approve"))
        && old.last().is_none_or(|o| o["id"] != last["id"])
    {
        return Err(format!(
            "The step {0} has `ask_me`, so it only asks and does no work, and nothing comes after it. If it should do the work or show the user the result, call again without `ask_me` on it: they are told after every run. If the user wants to say yes first, put what should happen after the yes in a step of its own after {0}.",
            last["name"]
        ));
    }
    // A step kept from before may lead to one that is gone.
    let ids: Vec<Value> = out.iter().map(|s| s["id"].clone()).collect();
    for s in out.iter_mut().filter_map(Value::as_object_mut) {
        for k in ["onSuccess", "onFailure"] {
            let gone = s.get(k).is_some_and(|r| {
                r.get("goto") == Some(&json!("step")) && !r.get("stepId").is_some_and(|id| ids.contains(id))
            });
            if gone {
                s.remove(k);
            }
        }
    }
    Ok(Some(out))
}

/// A kept step in a proposal: its id, and only the fields the call changes or
/// takes away. Nothing the step holds is copied; Keep lays this over the step
/// as it is saved then (`keepProposal`).
fn edit_of(old: &Value, new: &Value) -> Value {
    let (Some(o), Some(n)) = (old.as_object(), new.as_object()) else { return json!({ "keep": new["id"] }) };
    let set: Map<String, Value> =
        n.iter().filter(|(k, v)| o.get(*k) != Some(*v)).map(|(k, v)| (k.clone(), v.clone())).collect();
    let unset: Vec<&String> = o.keys().filter(|k| !n.contains_key(*k)).collect();
    let mut edit = json!({ "keep": new["id"] });
    if !set.is_empty() {
        edit["set"] = Value::Object(set);
    }
    if !unset.is_empty() {
        edit["unset"] = json!(unset);
    }
    edit
}

/// `access`, `changes_things` or `can`: whether a run may change things.
/// `access` names both answers: a small model sets a yes or no to yes by habit (#5804).
fn may_change(input: &Value) -> Result<Option<bool>, String> {
    match input.get("changes_things").filter(|v| !v.is_null()).map(|v| nekko_js::display(v).to_lowercase()).as_deref() {
        Some("true" | "yes") => return Ok(Some(true)),
        Some("false" | "no") => return Ok(Some(false)),
        Some(other) => return Err(format!("`changes_things` must be true or false, not {other:?}.")),
        None => {}
    }
    let Some(raw) = field(input, &["access", "can"]) else { return Ok(None) };
    match raw.to_lowercase().replace(['-', ' '], "_").as_str() {
        "look_and_report" | "read" | "read_only" | "readonly" | "look" => Ok(Some(false)),
        "edit_or_post" | "change" | "write" | "everything" | "all" | "full" => Ok(Some(true)),
        _ => Err(format!("`access` must be look_and_report or edit_or_post, not {raw:?}.")),
    }
}

/// Lay `can` over the steps and the workflow's access.
fn apply_access(target: &mut Map<String, Value>, steps: &mut [Value], change: bool) {
    target.insert("toolAccess".into(), json!(if change { "workspace" } else { "allowlist" }));
    for s in steps.iter_mut().filter(|s| matches!(s["kind"].as_str(), Some("prompt" | "skill"))) {
        if change {
            s.as_object_mut().map(|o| o.remove("allowedTools"));
        } else {
            s["allowedTools"] = json!(READ_ALLOWED);
        }
    }
}

fn notify_of(input: &Value) -> Result<Option<&'static str>, String> {
    let Some(raw) = field(input, &["tell_me", "notify"]) else { return Ok(None) };
    match raw.to_lowercase().as_str() {
        "always" | "every_run" | "yes" => Ok(Some("always")),
        "problems" | "failure" | "failures" | "only_problems" => Ok(Some("failure")),
        _ => Err(format!("`tell_me` must be always or problems, not {raw:?}.")),
    }
}

/* ----------------------------- the call ----------------------------- */

/// Read one `propose_automation` call.
pub fn propose<Tz: TimeZone>(zone: &Tz, input: &Value, ctx: &Context<'_>) -> Result<Outcome, String>
where
    Tz::Offset: std::fmt::Display,
{
    let parsed;
    // The whole call as one JSON string, which some local models send.
    let input = match input {
        Value::String(s) => {
            parsed = serde_json::from_str::<Value>(s).map_err(|_| "The call must be a JSON object.".to_string())?;
            &parsed
        }
        other => other,
    };
    if !input.is_object() {
        return Err("The call must be a JSON object.".into());
    }
    match ctx.fix.map(str::to_string).or_else(|| field(input, &["change"])) {
        Some(name) => propose_change(zone, input, &name, ctx),
        None => propose_new(zone, input, ctx),
    }
}

/// What the agent has to add. The user's own words for when come back to it: a
/// small model drops a time it copied a moment ago, and sends the same call again.
fn unknown(input: &Value, missing: Vec<String>) -> Outcome {
    let said = field(input, &["when_said"]).map_or_else(
        || "If the user already said it,".to_string(),
        |w| format!("You wrote that the user said {:?}. If it is in there or anywhere in their message,", cut(&w, 200)),
    );
    let text = format!(
        "Nothing was shown to the user yet. Still unknown:\n{}\n{said} call propose_automation again with the same fields and this one added; the same call gives the same answer. Otherwise ask them only for this, one thing at a time and in plain words, then call again with the whole draft. Do not guess.",
        missing.iter().map(|m| format!("- {m}")).collect::<Vec<_>>().join("\n")
    );
    Outcome::Unknown { text, missing }
}

fn asked(input: &Value) -> impl Iterator<Item = String> {
    list(input, "ask").into_iter().take(5).map(|q| cut(&q, 300))
}

fn propose_new<Tz: TimeZone>(zone: &Tz, input: &Value, ctx: &Context<'_>) -> Result<Outcome, String>
where
    Tz::Offset: std::fmt::Display,
{
    // Before what is missing: a call to change one often lacks a time or steps,
    // and asking the person for them would be asking what is already known.
    if let Some((have, name)) =
        field(input, &["name", "title"]).map(|n| cut(&n, MAX_NAME)).and_then(|n| Some((existing(ctx, &n)?, n)))
    {
        return Err(already_there(zone, have, &name));
    }
    let mut ask = Vec::new();
    let found = steps(input, None, &mut ask)?;
    if found.is_none() {
        ask.push("what it should do each time (`steps`: a list, each with a `name` and what to `do`)".into());
    }
    let nothing = found.is_none() && start_of(input)?.is_none();
    let starts = triggers(zone, input, ctx, &mut ask)?;
    let change = may_change(input)?.unwrap_or(false);
    let notify = notify_of(input)?.unwrap_or("always");
    ask.extend(asked(input));
    if nothing {
        return Ok(Outcome::Unknown {
            text: "This says neither what should happen nor when, so there is nothing to draft. If the user wants something done now, do it or answer them. If they do want an automation, ask what it should do.".into(),
            missing: ask,
        });
    }
    let (Some(mut steps), Some(starts), true) = (found, starts, ask.is_empty()) else { return Ok(unknown(input, ask)) };
    let name = field(input, &["name", "title"])
        .map_or_else(|| name_from(steps[0]["run"].as_str().unwrap_or("")), |n| cut(&n, MAX_NAME));
    // "Make my X run at 9" sent as a new one: a second X is hardly ever meant.
    if let Some(have) = existing(ctx, &name) {
        return Err(already_there(zone, have, &name));
    }
    let mut draft = Map::new();
    draft.insert("name".into(), json!(name));
    draft.insert("triggers".into(), Value::Array(starts));
    apply_access(&mut draft, &mut steps, change);
    draft.insert("steps".into(), Value::Array(steps));
    draft.insert("notify".into(), json!(notify));
    if let Some(w) = ctx.workspace_id {
        draft.insert("workspaceId".into(), json!(w));
    }
    if let Some((provider, model)) = ctx.model {
        draft.insert("providerId".into(), json!(provider));
        draft.insert("modelId".into(), json!(model));
    }
    draft.insert("category".into(), json!(crate::one_list::CATEGORY));
    // One step at a time of day is an automation made in a chat, as in the one
    // list (#5803): it keeps one chat. That chat is its own, made at its first
    // run: a run lays its limits and model on it, which must not land on the
    // person's. Such a run sends the bare prompt, so an event's details or
    // several steps need an ordinary automation.
    let one_step = draft["steps"].as_array().is_some_and(|s| s.len() == 1);
    let timed = draft["triggers"].as_array().is_some_and(|t| t.iter().all(|t| t["kind"] == "schedule"));
    if one_step && timed {
        draft.insert("chat".into(), json!({}));
    }
    let draft = Value::Object(draft);
    let mut text = format!(
        "The user now sees this draft, with a button to turn it on:\n{}\nIt is not saved and not on. In one or two sentences, say what it will do and that it starts once they turn it on. Do not say where the draft or its button is: it can be in this chat or on their Automations map.",
        describe(zone, &draft)
    );
    let waits = draft["steps"].as_array().is_some_and(|s| s.iter().any(|s| s["kind"] == "approve"));
    if change && !waits {
        text.push_str(" Nothing in it waits for their yes: if they asked to see or approve something first, call again now with a step that has `ask_me`.");
    }
    if let Some(why) = ctx.refused {
        text.push_str(&format!(" This chat's model cannot run it ({why}), so they also pick another model there."));
    }
    let mut proposal = json!({ "kind": "new", "at": crate::json::num(ctx.now), "draft": draft });
    if let Some(why) = ctx.refused {
        proposal["refused"] = json!(why);
    }
    Ok(Outcome::Ready { text, proposal })
}

fn existing<'a>(ctx: &Context<'a>, name: &str) -> Option<&'a Value> {
    ctx.workflows.iter().find(|w| w.get("name").and_then(Value::as_str).is_some_and(|have| same(have, name)))
}

fn already_there<Tz: TimeZone>(zone: &Tz, have: &Value, name: &str) -> String
where
    Tz::Offset: std::fmt::Display,
{
    format!(
        "The user already has an automation called {name:?}. As it is now:\n{}\nTo change it, give `change`: {name:?} and only the fields the user wants different; what you leave out stays as it is. For a second one, use another name.",
        describe(zone, have)
    )
}

fn find<'a>(list: &'a [Value], name: &str) -> Result<&'a Value, String> {
    let named = |w: &&Value| w.get("name").and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let want = name.trim().to_lowercase();
    if let Some(w) = list.iter().find(|w| w.get("id").and_then(Value::as_str) == Some(name.trim())) {
        return Ok(w);
    }
    let exact: Vec<&Value> = list.iter().filter(|w| named(w) == want).collect();
    let near: Vec<&Value> =
        if exact.is_empty() { list.iter().filter(|w| named(w).contains(&want)).collect() } else { exact };
    match near.as_slice() {
        [one] => Ok(one),
        [] => {
            let names: Vec<String> =
                list.iter().take(20).filter_map(|w| w.get("name").map(|n| format!("- {}", told(n)))).collect();
            Err(if names.is_empty() {
                "There are no automations yet, so there is none to change. Leave out `change` to draft a new one."
                    .into()
            } else {
                format!("No automation is called {name:?}. There are:\n{}", names.join("\n"))
            })
        }
        many => Err(format!(
            "{} automations match {name:?}. Use one of these ids as `change`, after asking the user which:\n{}",
            many.len(),
            many.iter()
                .take(10)
                .map(|w| format!("- {}: {}", told(&w["name"]), nekko_js::display(&w["id"])))
                .collect::<Vec<_>>()
                .join("\n")
        )),
    }
}

/// The starts a change of `start` takes the place of: times and GitHub
/// events. A webhook, a command or another connector stays as it is.
pub fn replaced_by_start(trigger: &Value) -> bool {
    match trigger.get("kind").and_then(Value::as_str) {
        Some("schedule") => true,
        Some("connector") => trigger.get("connector").and_then(Value::as_str) == Some("github"),
        _ => false,
    }
}

fn propose_change<Tz: TimeZone>(zone: &Tz, input: &Value, name: &str, ctx: &Context<'_>) -> Result<Outcome, String>
where
    Tz::Offset: std::fmt::Display,
{
    let wf = find(ctx.workflows, name)?;
    let mut ask = Vec::new();
    let mut patch = Map::new();
    if let Some(n) = field(input, &["name", "title"]).map(|n| cut(&n, MAX_NAME))
        && wf.get("name").and_then(Value::as_str) != Some(&n)
    {
        patch.insert("name".into(), json!(n));
    }
    // One instruction would take the place of every step it has.
    if input.get("steps").is_none_or(Value::is_null) && field(input, &["do", "prompt", "instruction", "task"]).is_some()
    {
        return Err("To change what an existing automation does, give `steps` in place of `do`: name every step to keep, in order, and the new or changed ones with their `do`. If only its time, days or notices change, leave out both.".into());
    }
    let old: Vec<Value> = wf["steps"].as_array().cloned().unwrap_or_default();
    let mut new = steps(input, Some(wf), &mut ask)?.unwrap_or_else(|| old.clone());
    let timed = ["time", "every"].iter().any(|k| field(input, &[k]).is_some()) || !list(input, "time").is_empty();
    if start_of(input)?.is_some() || timed {
        let input = with_old_schedule(input, wf);
        if let Some(t) = triggers(zone, &input, ctx, &mut ask)? {
            patch.insert("triggers".into(), Value::Array(t));
        }
    }
    let access = wf.get("toolAccess").and_then(Value::as_str).filter(|a| !a.is_empty()).unwrap_or("workspace");
    match may_change(input)? {
        Some(true) if access != "workspace" => apply_access(&mut patch, &mut new, true),
        Some(false) if access == "workspace" => apply_access(&mut patch, &mut new, false),
        // Held to a list already: only a step that may do more than read is cut back. No step gains.
        Some(false) if access == "allowlist" => {
            for s in &mut new {
                let more = |t: &Value| !t.as_str().is_some_and(|t| READ_ALLOWED.contains(&t));
                if s["allowedTools"].as_array().is_some_and(|a| a.iter().any(more)) {
                    s["allowedTools"] = json!(READ_ALLOWED);
                }
            }
        }
        _ => {}
    }
    let waits = |steps: &[Value]| steps.iter().any(|s| s["kind"] == json!("approve"));
    if nekko_js::truthy(wf.get("prCheckout")) && waits(&new) && !waits(&old) {
        return Err("This automation works in a pull request's own checkout, which is gone once a run stops, so it cannot wait for a yes. Tell the user.".into());
    }
    let stored = |id: &Value| old.iter().find(|o| &o["id"] == id);
    if patch.get("toolAccess").and_then(Value::as_str).unwrap_or(access) == "allowlist" {
        // A new step gets what reading takes, never more than that.
        for s in new.iter_mut().filter(|s| stored(&s["id"]).is_none() && s["kind"] != json!("approve")) {
            s["allowedTools"] = json!(READ_ALLOWED);
        }
    }
    if ctx.fix.is_some()
        && let Some(why) = fix_refusal(&patch, &old, &new)
    {
        return Err(why);
    }
    if new != old {
        let edits = new.iter().map(|s| stored(&s["id"]).map_or_else(|| json!({ "add": s }), |o| edit_of(o, s)));
        patch.insert("steps".into(), edits.collect());
    }
    // Left out, a run tells only when it fails.
    if let Some(n) = notify_of(input)?
        && wf.get("notify").and_then(Value::as_str).unwrap_or("failure") != n
    {
        patch.insert("notify".into(), json!(n));
    }
    ask.extend(asked(input));
    if !ask.is_empty() {
        return Ok(unknown(input, ask));
    }
    if patch.is_empty() {
        return Ok(Outcome::Current {
            text: format!(
                "As it is now:\n{}\nTo change it, call propose_automation with `change` and only the fields that change. `steps` replaces the whole list: name every step to keep, in order; one you keep as it is needs only its name.",
                describe(zone, wf)
            ),
        });
    }
    let mut after = wf.as_object().cloned().unwrap_or_default();
    after.extend(patch.clone());
    after.insert("steps".into(), Value::Array(new));
    if let Some(t) = patch.get("triggers").and_then(Value::as_array) {
        let kept = wf["triggers"].as_array().into_iter().flatten().filter(|t| !replaced_by_start(t));
        after.insert("triggers".into(), kept.chain(t).cloned().collect());
    }
    let name = told(&wf["name"]);
    let text = format!(
        "The user now sees this change to {name:?}, with a button to keep it:\n{}\nIt is not saved. In one or two sentences, say what changes and that nothing changes until they keep it. Do not say where the change or its button is: it can be in this chat or on their Automations map.",
        describe(zone, &Value::Object(after))
    );
    let proposal = json!({
        "kind": "change", "at": crate::json::num(ctx.now), "workflowId": wf["id"], "name": name,
        "updatedAt": wf.get("updatedAt").cloned().unwrap_or(Value::Null), "patch": patch,
    });
    Ok(Outcome::Ready { text, proposal })
}

/// Why a fix may not be proposed: it would do more than put right what
/// stopped. The person sees every change on the card as well; this keeps text
/// from a run from ever getting that far.
fn fix_refusal(patch: &Map<String, Value>, old: &[Value], new: &[Value]) -> Option<String> {
    if patch.get("toolAccess").and_then(Value::as_str) == Some("workspace") {
        return Some("A fix may not let the automation do more than it may now. Leave out `access`; if the work needs it, tell the user, who can change it on the Automations page.".into());
    }
    if patch.contains_key("triggers") {
        return Some("A fix may not change what starts the automation. Give only `steps`.".into());
    }
    let asks = |s: &&Value| s["kind"] == "approve";
    let at = |list: &[Value], id: &Value| list.iter().position(|s| &s["id"] == id);
    const YES: &str = "A fix may not remove, change or go around the step that waits for the user's yes. Keep it, by its name alone, in its place.";
    for ask in old.iter().filter(asks) {
        let (Some(was), Some(now)) = (at(old, &ask["id"]), at(new, &ask["id"])) else { return Some(YES.into()) };
        if &new[now] != ask {
            return Some(YES.into());
        }
        // What came after the question still does.
        if old[was + 1..].iter().any(|s| at(new, &s["id"]).is_some_and(|i| i < now)) {
            return Some(YES.into());
        }
    }
    // A failing step may not lead past a question it did not lead past before.
    for (i, step) in new.iter().enumerate() {
        let Some(to) = step.pointer("/onFailure/stepId").and_then(|id| at(new, id)) else { continue };
        let before = old.iter().find(|o| o["id"] == step["id"]).and_then(|o| o.get("onFailure"));
        if before != step.get("onFailure") && to > i && new[i..to].iter().any(|s| asks(&s)) {
            return Some(YES.into());
        }
    }
    None
}

/// "Make it 9 instead": a call with a time and no `start` keeps the days the
/// automation runs on now. "Only on weekdays": one with days and no time keeps the time.
fn with_old_schedule(input: &Value, wf: &Value) -> Value {
    let mut out = input.clone();
    let old = wf["triggers"].as_array().into_iter().flatten().find(|t| t["kind"] == "schedule");
    let Some(old) = old else { return out };
    if let Some(start) = start_of(input).ok().flatten() {
        let by_day = matches!(start, Start::Daily | Start::Weekdays | Start::Weekly | Start::Monthly);
        let cron = old.get("cron").and_then(Value::as_str).unwrap_or_default();
        let mut parts = cron.split(' ');
        let minute = parts.next().and_then(|m| m.parse::<u32>().ok());
        let hours: Option<Vec<u32>> = parts.next().map(|h| h.split(',').map(str::parse).collect()).and_then(Result::ok);
        // Every cron it has at a plain time, or the other ones would be lost unseen.
        let only = wf["triggers"].as_array().into_iter().flatten().filter(|t| t["kind"] == "schedule").count() == 1;
        if let (true, true, true, Some(m), Some(hours)) = (by_day, only, list(input, "time").is_empty(), minute, hours)
        {
            out["time"] = hours.iter().map(|h| format!("{h}:{m:02}")).collect::<Vec<_>>().into();
        }
        return out;
    }
    if let Some(ms) = old.get("intervalMs").and_then(Value::as_f64).filter(|_| field(input, &["every"]).is_some()) {
        out["start"] = json!(if ms % 3_600_000.0 == 0.0 { "hours" } else { "minutes" });
        return out;
    }
    let Some(cron) = old.get("cron").and_then(Value::as_str) else { return out };
    let fields: Vec<&str> = cron.split_whitespace().collect();
    match fields.as_slice() {
        [_, _, "*", "*", "*"] => out["start"] = json!("daily"),
        [_, _, "*", "*", "1-5"] => out["start"] = json!("weekdays"),
        [_, _, "*", "*", days] if days.split(',').all(|d| d.parse::<usize>().is_ok_and(|d| d < 7)) => {
            const NAMES: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
            out["start"] = json!("weekly");
            out["days"] = days.split(',').filter_map(|d| NAMES.get(d.parse::<usize>().ok()?)).copied().collect();
        }
        [_, _, day, "*", "*"] if day.parse::<u32>().is_ok() => {
            out["start"] = json!("monthly");
            out["day_of_month"] = json!(day.parse::<u32>().unwrap_or(1));
        }
        _ => {}
    }
    out
}

/// An automation in a few lines, for the agent. A webhook's secret and a step's
/// inputs are not in it, and a stored text that looks like a key is hidden.
fn describe<Tz: TimeZone>(zone: &Tz, wf: &Value) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let mut out = vec![format!("name: {}", told(&wf["name"]))];
    for t in wf["triggers"].as_array().into_iter().flatten() {
        let s = |k: &str| t.get(k).and_then(Value::as_str).unwrap_or_default();
        let ms = |k: &str| t.get(k).and_then(Value::as_f64);
        let at = |ms: f64| {
            zone.timestamp_millis_opt(ms as i64)
                .single()
                .map(|d| d.format("%Y-%m-%d %H:%M").to_string())
                .unwrap_or_default()
        };
        out.push(match s("kind") {
            "schedule" if ms("runAt").is_some() => format!("starts: once, {}", at(ms("runAt").unwrap_or_default())),
            "schedule" if !s("cron").is_empty() => format!("starts: cron {}", s("cron")),
            "schedule" => format!("starts: every {} minutes", ms("intervalMs").unwrap_or_default() / 60_000.0),
            "connector" => format!("starts: {} {} {}", s("connector"), s("event"), told(&json!(s("repo")))),
            other => format!("starts: {other}"),
        });
    }
    out.push(match wf.get("toolAccess").and_then(Value::as_str) {
        None | Some("workspace") => "changes things: yes".into(),
        Some("none") => "changes things: no, and it has no tools".to_string(),
        _ => "changes things: no".to_string(),
    });
    for (i, s) in wf["steps"].as_array().into_iter().flatten().enumerate() {
        out.push(format!("step {}: {}: {}", i + 1, listed(s), shown(&s["run"])));
    }
    out.join("\n")
}

/* --------------------------- a chat task ---------------------------- */

/// What `task:create` accepts, for the app's own dialog, the CLI and the
/// `nekko-agent_task_create` MCP tool. It refuses only what could never run:
/// an unknown kind, or a time or interval that is not a number.
pub fn check_task(input: &Value) -> Result<(), String> {
    if let Some(kind) = input.get("kind")
        && !matches!(kind.as_str(), Some("scheduled" | "recurring" | "background"))
    {
        return Err("Task creation requires title, prompt, and kind (scheduled, recurring, or background).".into());
    }
    for key in ["runAt", "intervalMs"] {
        if input.get(key).is_some_and(|v| !v.is_null() && !v.as_f64().is_some_and(f64::is_finite)) {
            return Err(format!("`{key}` must be a number of milliseconds."));
        }
    }
    Ok(())
}
