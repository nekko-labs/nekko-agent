//! Fleet's Allocation (#6197): which computer takes which size of task, with
//! which model, and who goes first. It was kept in the desktop window's own
//! storage, where no phone could see it. It is a setting of the profile now
//! (`fleetAllocation`), written only here, so every window and phone of this
//! computer changes the same one.
//!
//! `fleet:setAllocation` lays a change over it and tells the windows.
//! `fleet:allocation` answers with it as it stands: each computer's part, what
//! it is doing, and where the next task of each size would go. Phones show
//! that answer as it is, so the rules live in one place beside the desktop's
//! (`fleetRouting.ts`, `fleetHours.ts`, `allocationLayout.ts`), and
//! `fleet-allocation.json` holds the two equal.

use crate::routes::Ctx;
use chrono::{DateTime, Datelike, Local, Timelike};
use serde_json::{Map, Value, json};
use std::time::Duration;

pub const CHANNELS: &[&str] = &["fleet:allocation", "fleet:setAllocation"];
/// The windows of this computer follow the setting by this event.
pub const CHANGED: &str = "fleet:allocationChanged";
const KEY: &str = "fleetAllocation";
/// This computer's id in the setting.
const HERE: &str = "here";
const SIZES: [&str; 3] = ["Quick", "Standard", "Heavy"];
/// How long one computer has to say what it is doing.
const ANSWER_WITHIN: Duration = Duration::from_secs(4);
/// More computers than any fleet has, so a caller can't grow the settings file.
const MOST: usize = 500;

/// One change at a time: two at once would each write back the other's old value.
static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "fleet:allocation" => allocation(ctx).await,
        _ => {
            let _one = WRITING.lock().await;
            let profile = ctx.profiles.active();
            let mut change = args.first().cloned().unwrap_or(Value::Null);
            // Said by every window and phone: `here` is a part in every profile.
            let meant = change.as_object_mut().and_then(|c| c.shift_remove("profile"));
            if meant.is_some_and(|p| p != profile.as_str()) {
                return Err("Not allowed from a paired phone (profile-changed): fleet:setAllocation".into());
            }
            // What an app kept from before this setting (fleet.ts): where it starts, and nothing once it has started.
            let start = change.as_object_mut().and_then(|c| c.shift_remove("start"));
            let now = crate::settings::current_for(ctx, &profile).await;
            let from = match (&now[KEY], start) {
                (Value::Null, None) => return Err("Open Nekko Agent on this computer first.".into()),
                (Value::Null, Some(start)) => changed(&Value::Null, &start)?,
                (saved, _) => saved.clone(),
            };
            let next = changed(&from, &change)?;
            let settings = ctx.profiles.stores(&profile).settings.clone();
            let patch = json!({ KEY: next });
            if args.get(1) == Some(&Value::Bool(true)) {
                crate::settings::phone_allocation(&settings, patch).await?;
            } else {
                crate::settings::route(&settings, "settings:update", &[patch]).await?;
            }
            ctx.hub.publish(CHANGED, json!({ "profile": profile, "allocation": next }), false);
            Ok(next)
        }
    }
}

/// A phone with the page still open changes nothing once Fleet is off here, as it is shown nothing then.
pub async fn admit_phone(ctx: &Ctx) -> Result<(), String> {
    match crate::settings::current(ctx).await["experimental"]["fleet"] == true {
        true => Ok(()),
        false => Err("Fleet is turned off on this computer.".into()),
    }
}

// ------------------------------------------------------------ the setting

/// The setting read back whole, whatever is in the file.
fn saved(v: &Value) -> (String, Map<String, Value>) {
    let preference = v["preference"].as_str().filter(|p| is_preference(p)).unwrap_or("Balanced");
    (preference.into(), v["hosts"].as_object().cloned().unwrap_or_default())
}

fn is_preference(p: &str) -> bool {
    matches!(p, "Balanced" | "Dedicated" | "Personal")
}

/// Minutes into the day of `HH:MM`, or nothing for what isn't a time.
fn minutes(v: &Value) -> Option<u32> {
    let (h, m) = v.as_str()?.split_once(':')?;
    let digits = |s: &str, most: usize| (1..=most).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(h, 2) || m.len() != 2 || !digits(m, 2) {
        return None;
    }
    let (h, m) = (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

fn hours_of(v: &Value) -> Result<Value, String> {
    let days = v["days"].as_array().filter(|d| d.len() <= 7 && d.iter().all(|x| x.as_u64().is_some_and(|n| n < 7)));
    match (days, minutes(&v["from"]), minutes(&v["to"])) {
        (Some(days), Some(_), Some(_)) => Ok(json!({ "days": days, "from": v["from"], "to": v["to"] })),
        _ => Err("Those hours can't be read.".into()),
    }
}

/// `{ preference?, hosts?: { <id>: { model?, tier?, dedicated?, paused?, hours?, when? } } }`
/// laid over the setting. `hours: null` takes them away. `when` is the one
/// choice the pages offer (`partFor` in WhenPicker.tsx): `always`, `idle`,
/// `hours` or `off`; hours chosen before come back.
fn changed(now: &Value, change: &Value) -> Result<Value, String> {
    let (mut preference, mut hosts) = saved(now);
    let change = change.as_object().ok_or("A change is required.")?;
    for (key, v) in change {
        match key.as_str() {
            "preference" => preference = v.as_str().filter(|p| is_preference(p)).ok_or("Unknown routing.")?.into(),
            "hosts" => {
                for (id, patch) in v.as_object().ok_or("Computers are required.")? {
                    if id.is_empty() || id.len() > 200 || (hosts.len() >= MOST && !hosts.contains_key(id)) {
                        return Err("That computer can't be saved.".into());
                    }
                    let host = part(hosts.get(id), patch)?;
                    hosts.insert(id.clone(), host);
                }
            }
            other => return Err(format!("{other} is not part of Fleet's allocation.")),
        }
    }
    Ok(json!({ "preference": preference, "hosts": hosts }))
}

fn part(now: Option<&Value>, patch: &Value) -> Result<Value, String> {
    let mut host = now
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_else(|| json!({ "model": "", "tier": "Standard", "dedicated": false }).as_object().unwrap().clone());
    for (key, v) in patch.as_object().ok_or("A computer's part is required.")? {
        match key.as_str() {
            "model" if v.as_str().is_some_and(|m| m.len() <= 400) => {}
            "tier" if v.as_str().is_some_and(|t| SIZES.contains(&t)) => {}
            "dedicated" | "paused" if v.is_boolean() => {}
            "hours" if v.is_null() => {
                host.remove(key);
                continue;
            }
            "hours" => {
                host.insert(key.clone(), hours_of(v)?);
                continue;
            }
            // After the loop, so hours sent with it are there.
            "when" if v.as_str().is_some_and(|w| ["always", "idle", "hours", "off"].contains(&w)) => continue,
            _ => return Err(format!("{key} can't be set that way.")),
        }
        host.insert(key.clone(), v.clone());
    }
    match patch["when"].as_str() {
        Some("off") => drop(host.insert("paused".into(), json!(true))),
        Some(when) => {
            host.insert("paused".into(), json!(false));
            host.insert("dedicated".into(), json!(when != "idle"));
            if when == "hours" {
                host.entry("hours").or_insert(json!({ "days": [0, 1, 2, 3, 4, 5, 6], "from": "18:00", "to": "08:00" }));
            } else {
                host.remove("hours");
            }
        }
        None => {}
    }
    Ok(Value::Object(host))
}

// ------------------------------------------------------------ as it stands

/// One computer: what the setting gives it and what it said.
struct Computer {
    id: String,
    name: Option<String>,
    online: bool,
    host: Value,
    /// `activity:state`, or null when it did not answer.
    activity: Value,
    /// The models it has loaded, once it said.
    loaded: Option<Vec<String>>,
}

/// A window that ends before it starts runs overnight and belongs to the day it starts.
fn within(hours: &Value, now: DateTime<Local>) -> bool {
    if hours.is_null() {
        return true;
    }
    let (Some(from), Some(to), Some(days)) = (minutes(&hours["from"]), minutes(&hours["to"]), hours["days"].as_array())
    else {
        return false;
    };
    let at = now.hour() * 60 + now.minute();
    let today = now.weekday().num_days_from_sunday();
    let on = |day: u32| days.iter().any(|d| d.as_u64() == Some(day.into()));
    if from < to {
        on(today) && at >= from && at < to
    } else {
        (at >= from && on(today)) || (at < to && on((today + 6) % 7))
    }
}

impl Computer {
    fn model(&self) -> Option<&str> {
        self.host["model"].as_str().filter(|m| !m.is_empty())
    }

    fn tier(&self) -> usize {
        SIZES.iter().position(|s| self.host["tier"] == *s).unwrap_or(1)
    }

    /// `liveOf` in fleetRows.ts.
    fn live(&self, now: DateTime<Local>) -> &'static str {
        let a = &self.activity;
        let doing = match a {
            Value::Object(_) if a["chatActive"] == true => "working",
            Value::Object(_) if a["strain"].as_array().is_some_and(|s| !s.is_empty()) => "strained",
            Value::Object(_) if a["userActive"] == true => "person",
            Value::Object(_) => "free",
            _ => "unknown",
        };
        if !self.online {
            "offline"
        } else if doing == "working" {
            doing
        } else if self.model().is_none() {
            if doing == "person" { doing } else { "unset" }
        } else if self.host["paused"] == true {
            "paused"
        } else if !within(&self.host["hours"], now) {
            "hours"
        } else {
            doing
        }
    }

    fn when(&self) -> &'static str {
        match () {
            _ if self.host["paused"] == true => "off",
            _ if self.host["hours"].is_object() => "hours",
            _ if self.host["dedicated"] == true => "always",
            _ => "idle",
        }
    }

    /// Whether it may ever be given a task of this size, free or not.
    fn takes(&self, size: usize) -> bool {
        self.model().is_some() && self.host["paused"] != true && self.tier() >= size
    }

    /// Whether it could be given one now, its model known to be loaded as `available` in fleetRouting.ts asks: this computer's own quick tasks may run beside its person.
    fn free(&self, size: usize, now: DateTime<Local>) -> bool {
        let live = self.live(now);
        self.takes(size)
            && self.loaded.as_ref().is_some_and(|l| self.model().is_some_and(|m| l.iter().any(|x| x == m)))
            && (live == "free" || (live == "person" && self.id == HERE && size == 0))
    }

    /// `leaders` in fleetRouting.ts: a preference outweighs one size too many, never two.
    fn score(&self, size: usize, preference: &str) -> i64 {
        let dedicated = self.host["dedicated"] == true;
        let role = if dedicated { "Dedicated" } else { "Personal" };
        -10 * (self.tier() as i64 - size as i64)
            + if role == preference { 15 } else { 0 }
            + if dedicated { 2 } else { 0 }
            + if self.id == HERE && size == 0 { 3 } else { 0 }
    }
}

fn view(preference: &str, computers: &[Computer], now: DateTime<Local>) -> Value {
    let sizes: Vec<Value> = SIZES
        .iter()
        .enumerate()
        .map(|(size, name)| {
            let free: Vec<&Computer> = computers.iter().filter(|c| c.free(size, now)).collect();
            let best = free.iter().map(|c| c.score(size, preference)).max();
            let first: Vec<&str> =
                free.iter().filter(|c| Some(c.score(size, preference)) == best).map(|c| c.id.as_str()).collect();
            let can = computers.iter().filter(|c| c.takes(size)).count();
            let state = if !first.is_empty() {
                "goes"
            } else if can > 0 {
                "waits"
            } else {
                "none"
            };
            json!({ "size": name, "state": state, "first": first, "can": can })
        })
        .collect();
    let rows: Vec<Value> = computers
        .iter()
        .map(|c| {
            let mut row = json!({ "id": c.id, "live": c.live(now), "tier": SIZES[c.tier()], "when": c.when() });
            let o = row.as_object_mut().unwrap();
            if let Some(n) = &c.name {
                o.insert("name".into(), json!(n));
            }
            if let Some(m) = c.model() {
                o.insert("model".into(), json!(m));
            }
            if let Some(l) = &c.loaded {
                o.insert("loaded".into(), json!(l));
            }
            if c.host["hours"].is_object() {
                o.insert("hours".into(), c.host["hours"].clone());
            }
            if let Some(f) = c.activity["form"].as_str() {
                o.insert("form".into(), json!(f));
            }
            row
        })
        .collect();
    json!({ "preference": preference, "sizes": sizes, "computers": rows })
}

/// The ids of the models an `engine:status` says are loaded: none while it is off.
fn loaded(engine: &Value) -> Option<Vec<String>> {
    if !engine.is_object() {
        return None;
    }
    let list = engine["resident"].as_array().filter(|_| engine["running"] == true);
    Some(list.into_iter().flatten().filter_map(|m| m["id"].as_str().map(str::to_string)).collect())
}

/// Null while Fleet is off here (Settings > Developer) or no app has given its choices yet, and phones then show no Allocation.
async fn allocation(ctx: &Ctx) -> Result<Value, String> {
    let profile = ctx.profiles.active();
    let settings = crate::settings::current_for(ctx, &profile).await;
    if settings["experimental"]["fleet"] != true || settings[KEY].is_null() {
        return Ok(Value::Null);
    }
    let (preference, hosts) = saved(&settings[KEY]);
    let part = |id: &str| hosts.get(id).cloned().unwrap_or(Value::Null);
    // Every computer the desktop's Fleet sends work to, whichever profile it was connected in.
    let mut seen = std::collections::HashSet::new();
    let others = crate::computers::roster(&ctx.profiles).into_iter().filter_map(|(c, computers)| {
        let id = c["id"].as_str().filter(|id| seen.insert(id.to_string()))?.to_string();
        // One that lets this computer only look, or not look, is given no work.
        let online = c["state"] == "online" && c["read"] == true && c["change"] == true;
        let host = part(&id);
        let name = c["name"].as_str().map(str::to_string);
        Some(async move {
            let ask = |channel: &'static str| {
                let args = [json!(id), json!(channel), json!([])];
                let computers = computers.clone();
                async move {
                    if !online {
                        return Value::Null;
                    }
                    let asked = computers.route("computers:call", &args);
                    tokio::time::timeout(ANSWER_WITHIN, asked).await.ok().and_then(Result::ok).unwrap_or(Value::Null)
                }
            };
            let (activity, engine) = tokio::join!(ask("activity:state"), ask("engine:status"));
            Computer { id: id.clone(), name, online, host, activity, loaded: loaded(&engine) }
        })
    });
    let own = async {
        let activity = crate::activity::route(ctx, "activity:state", &[]).await.unwrap_or(Value::Null);
        let engine = ctx.server.route("engine:status", &[]).await.unwrap_or(Value::Null);
        Computer { id: HERE.into(), name: None, online: true, host: part(HERE), activity, loaded: loaded(&engine) }
    };
    let (own, others) = tokio::join!(own, futures_util::future::join_all(others));
    let all: Vec<Computer> = std::iter::once(own).chain(others).collect();
    let mut now = view(&preference, &all, Local::now());
    now["profile"] = json!(profile);
    Ok(now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    /// The desktop's own answers (`fleetAllocation.golden.test.ts` writes them): the two never disagree.
    #[test]
    fn answers_as_the_desktop_does() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/golden/fleet-allocation.json")).unwrap();
        assert!(cases.len() > 40);
        for case in cases {
            let at: Vec<u32> = case["at"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as u32).collect();
            let now = Local.with_ymd_and_hms(at[0] as i32, at[1], at[2], at[3], at[4], 0).unwrap();
            let computers: Vec<Computer> = case["computers"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| Computer {
                    id: c["id"].as_str().unwrap().into(),
                    name: None,
                    online: c["online"] == true,
                    host: c["host"].clone(),
                    activity: c["activity"].clone(),
                    loaded: c["loaded"].as_array().map(|l| l.iter().map(|m| m.as_str().unwrap().into()).collect()),
                })
                .collect();
            let got = view(case["preference"].as_str().unwrap(), &computers, now);
            assert_eq!(got["sizes"], case["sizes"], "{case}");
            let live: Vec<&Value> = got["computers"].as_array().unwrap().iter().map(|c| &c["live"]).collect();
            assert_eq!(json!(live), case["live"], "{case}");
            let when: Vec<&Value> = got["computers"].as_array().unwrap().iter().map(|c| &c["when"]).collect();
            assert_eq!(json!(when), case["when"], "{case}");
        }
    }

    #[test]
    fn a_change_is_laid_over_what_is_there() {
        let a = changed(&Value::Null, &json!({ "hosts": { "box": { "model": "m", "tier": "Heavy" } } })).unwrap();
        assert_eq!(
            a,
            json!({ "preference": "Balanced", "hosts": { "box": { "model": "m", "tier": "Heavy", "dedicated": false } } })
        );
        let b = changed(&a, &json!({ "preference": "Dedicated", "hosts": { "here": { "model": "q" } } })).unwrap();
        assert_eq!(b["hosts"]["box"], a["hosts"]["box"], "the others are left alone");
        assert_eq!(b["preference"], "Dedicated");
    }

    #[test]
    fn when_it_takes_work_is_one_choice() {
        let set = |now: &Value, p: Value| changed(now, &json!({ "hosts": { "a": p } })).unwrap();
        let hours = json!({ "days": [1], "from": "09:00", "to": "17:00" });
        let a = set(&Value::Null, json!({ "model": "m", "when": "hours", "hours": hours }));
        assert_eq!(a["hosts"]["a"]["hours"], hours);
        assert_eq!((&a["hosts"]["a"]["dedicated"], &a["hosts"]["a"]["paused"]), (&json!(true), &json!(false)));
        let off = set(&a, json!({ "when": "off" }));
        assert_eq!(off["hosts"]["a"]["hours"], hours, "Never keeps the hours for next time");
        assert_eq!(set(&off, json!({ "when": "hours" }))["hosts"]["a"]["hours"], hours);
        let free = set(&off, json!({ "when": "idle" }));
        assert!(free["hosts"]["a"].get("hours").is_none() && free["hosts"]["a"]["dedicated"] == false);
        assert_eq!(set(&Value::Null, json!({ "when": "hours" }))["hosts"]["a"]["hours"]["from"], "18:00");
        assert!(set(&a, json!({ "hours": null }))["hosts"]["a"].get("hours").is_none());
    }

    #[test]
    fn anything_else_is_refused_and_nothing_is_saved() {
        for bad in [
            json!(null),
            json!([]),
            json!({ "queue": [] }),
            json!({ "preference": "Mine" }),
            json!({ "hosts": [] }),
            json!({ "hosts": { "": { "tier": "Quick" } } }),
            json!({ "hosts": { "a": null } }),
            json!({ "hosts": { "a": { "tier": "Huge" } } }),
            json!({ "hosts": { "a": { "model": 3 } } }),
            json!({ "hosts": { "a": { "paused": "yes" } } }),
            json!({ "hosts": { "a": { "when": "later" } } }),
            json!({ "hosts": { "a": { "name": "x" } } }),
            json!({ "hosts": { "a": { "hours": { "days": [7], "from": "09:00", "to": "10:00" } } } }),
            json!({ "hosts": { "a": { "hours": { "days": [1], "from": "9", "to": "10:00" } } } }),
        ] {
            assert!(changed(&Value::Null, &bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_model_server_that_is_off_has_nothing_loaded_and_one_that_did_not_answer_says_nothing() {
        assert_eq!(loaded(&json!({ "running": true, "resident": [{ "id": "m" }, {}] })), Some(vec!["m".to_string()]));
        assert_eq!(loaded(&json!({ "running": false, "resident": [{ "id": "m" }] })), Some(vec![]));
        assert_eq!(loaded(&Value::Null), None);
    }
}
