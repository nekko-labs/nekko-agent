//! `propose_automation` calls read into drafts (#5804): repaired, checked,
//! what is missing named, and nothing saved, turned on or run.

use nekko_automation::draft::{Context, Outcome, READ_ALLOWED, propose};
use serde_json::{Value, json};
use std::cell::Cell;

/// Tuesday 2026-12-29, 10:00 in Tokyo.
const NOW: f64 = 1_798_506_000_000.0;
const ZONE: chrono_tz::Tz = chrono_tz::Asia::Tokyo;

fn call_with(input: Value, workflows: &[Value], change: impl FnOnce(&mut Context<'_>)) -> Result<Outcome, String> {
    let n = Cell::new(0);
    let ids = || {
        n.set(n.get() + 1);
        format!("t{}", n.get())
    };
    let mut ctx = Context {
        now: NOW,
        workflows,
        workspace_id: Some("ws"),
        model: Some(("p", "m")),
        refused: None,
        github: true,
        fix: None,
        ids: &ids,
    };
    change(&mut ctx);
    propose(&ZONE, &input, &ctx)
}

fn call(input: Value) -> Result<Outcome, String> {
    call_with(input, &[], |_| {})
}

fn draft(input: Value) -> Value {
    match call(input.clone()).unwrap() {
        Outcome::Ready { proposal, .. } => proposal["draft"].clone(),
        other => panic!("{input}: {other:?}"),
    }
}

fn missing(input: Value) -> Vec<String> {
    match call(input.clone()).unwrap() {
        Outcome::Unknown { missing, .. } => missing,
        other => panic!("{input}: {other:?}"),
    }
}

fn step(run: &str) -> Value {
    json!([{ "name": "Do it", "do": run }])
}

#[test]
fn a_whole_request_becomes_a_new_workflow_that_reads_only() {
    let d = draft(json!({ "name": "Morning mail", "start": "weekdays", "time": "08:00", "steps": step("Read it.") }));
    assert_eq!(
        d,
        json!({
            "name": "Morning mail",
            "triggers": [{ "id": "t1", "kind": "schedule", "cron": "0 8 * * 1-5" }],
            "toolAccess": "allowlist",
            "steps": [{ "id": "do-it", "name": "Do it", "kind": "prompt", "run": "Read it.", "allowedTools": READ_ALLOWED }],
            "notify": "always",
            "workspaceId": "ws",
            "providerId": "p",
            "modelId": "m",
            "category": "From chats",
            "chat": {},
        })
    );
}

/// A model asked for a new time often lists the steps again as it was shown them.
#[test]
fn a_step_written_back_word_for_word_is_kept() {
    let long = "Read it. ".repeat(100);
    let wf = json!({ "id": "w", "name": "Mail", "triggers": [{ "id": "t", "kind": "schedule", "cron": "0 8 * * 1-5" }],
        "steps": [
            { "id": "a", "name": "Read", "kind": "prompt", "run": long },
            { "id": "b", "name": "Send it", "kind": "action", "run": "slack.postMessage", "params": { "channel": "#daily" } },
        ] });
    let shown: String = long.chars().take(600).collect();
    let patch = |input: Value| match call_with(input, std::slice::from_ref(&wf), |_| {}) {
        Ok(Outcome::Ready { proposal, .. }) => proposal["patch"].clone(),
        other => panic!("{other:?}"),
    };
    let p = patch(json!({ "change": "Mail", "start": "weekdays", "time": "09:00", "steps": [
        { "name": "Read", "do": shown },
        { "name": "Send it", "do": "slack.postMessage" },
    ] }));
    assert_eq!(p["triggers"][0]["cron"], "0 9 * * 1-5");
    assert_eq!(p.get("steps"), None);
    // Named with the kind it was listed with, a step is still that step and keeps its channel.
    let p = patch(json!({ "change": "Mail", "steps": [
        { "name": "Read (prompt)", "do": "Read three." },
        { "name": "Send it (action)", "do": "slack.postMessage" },
    ] }));
    assert_eq!(p["steps"], json!([{ "keep": "a", "set": { "run": "Read three." } }, { "keep": "b" }]));
}

/// A run in an automation's own chat sends the bare prompt: no event details,
/// no step results. So only one step at a set time is that kind.
#[test]
fn an_event_or_several_steps_make_an_ordinary_automation() {
    let chat = |input: Value| draft(input).get("chat").cloned();
    let two = json!([{ "name": "A", "do": "a" }, { "name": "B", "do": "b" }]);
    assert_eq!(chat(json!({ "start": "once", "in_minutes": 5, "steps": "x" })), Some(json!({})));
    assert_eq!(chat(json!({ "start": "pr_opened", "repo": "acme/app", "steps": "x" })), None);
    assert_eq!(chat(json!({ "start": "daily", "time": "7:00", "steps": two })), None);
}

#[test]
fn every_kind_of_start_is_read() {
    let t = |mut input: Value| {
        input["steps"] = step("x");
        let mut t = draft(input)["triggers"].clone();
        for t in t.as_array_mut().unwrap() {
            t.as_object_mut().unwrap().remove("id");
        }
        t
    };
    let cron = |c: &str| json!([{ "kind": "schedule", "cron": c }]);
    assert_eq!(t(json!({ "start": "daily", "time": "07:30" })), cron("30 7 * * *"));
    assert_eq!(t(json!({ "start": "daily", "time": "08:00,18:00" })), cron("0 8,18 * * *"));
    assert_eq!(
        t(json!({ "start": "daily", "time": "08:00,18:30" })),
        json!([{ "kind": "schedule", "cron": "0 8 * * *" }, { "kind": "schedule", "cron": "30 18 * * *" }])
    );
    assert_eq!(t(json!({ "start": "weekly", "time": "9:00", "days": ["mon", "thu"] })), cron("0 9 * * 1,4"));
    assert_eq!(t(json!({ "start": "monthly", "time": "09:00", "day_of_month": 1 })), cron("0 9 1 * *"));
    assert_eq!(t(json!({ "start": "hours", "every": 2 })), json!([{ "kind": "schedule", "intervalMs": 7_200_000 }]));
    assert_eq!(t(json!({ "start": "minutes", "every": 15 })), json!([{ "kind": "schedule", "intervalMs": 900_000 }]));
    assert_eq!(
        t(json!({ "start": "checks_failed", "repo": "acme/app" })),
        json!([{ "kind": "connector", "connector": "github", "event": "workflow_run_failed", "repo": "acme/app" }])
    );
}

#[test]
fn a_one_time_run_is_the_next_time_the_clock_says_so() {
    let at = |mut input: Value| {
        input["start"] = json!("once");
        input["steps"] = step("x");
        draft(input)["triggers"][0]["runAt"].as_f64().unwrap() - NOW
    };
    const HOUR: f64 = 3_600_000.0;
    assert_eq!(at(json!({ "in_minutes": 20 })), 20.0 * 60_000.0);
    assert_eq!(at(json!({ "time": "17:00" })), 7.0 * HOUR);
    assert_eq!(at(json!({ "time": "09:00" })), 23.0 * HOUR, "already past today");
    assert_eq!(at(json!({ "date": "2026-12-31", "time": "10:00" })), 48.0 * HOUR);
    assert_eq!(at(json!({ "date": "2026-12-31T10:00" })), 48.0 * HOUR);
    assert_eq!(at(json!({ "date": "tomorrow", "time": "10:00" })), 24.0 * HOUR);
    let past = call(json!({ "start": "once", "date": "2026-12-28", "time": "10:00", "steps": step("x") }));
    assert!(past.unwrap_err().contains("already passed"));
}

#[test]
fn a_broken_call_is_repaired_where_its_meaning_is_clear() {
    // The words, shapes and numbers small models send.
    for input in [
        json!({ "start": "every day", "time": "8am", "steps": "Read it." }),
        json!({ "start": "Daily", "time": ["8:00 AM"], "steps": ["Read it."] }),
        json!({ "start": "daily", "time": 8, "steps": "[{\"title\":\"Read\",\"prompt\":\"Read it.\"}]" }),
        json!({ "schedule": "0 8 * * *", "prompt": "Read it.", "change": "", "repo": "none" }),
        json!({ "when": "everyday", "time": "08:00:00", "steps": { "name": "Read", "text": "Read it." } }),
        Value::String(json!({ "start": "daily", "time": "08:00", "steps": step("Read it.") }).to_string()),
    ] {
        let d = draft(input.clone());
        assert_eq!(d["triggers"][0]["cron"], "0 8 * * *", "{input}");
        assert_eq!(d["steps"][0]["run"], "Read it.", "{input}");
    }
    assert_eq!(
        draft(json!({ "days": "Monday, Friday", "time": "noon", "steps": "x" }))["triggers"][0]["cron"],
        "0 12 * * 1,5"
    );
    assert_eq!(draft(json!({ "start": "hours", "every": "3", "steps": "x" }))["triggers"][0]["intervalMs"], 10_800_000);
}

#[test]
fn a_wrong_call_says_what_is_wrong() {
    for (input, says) in [
        (json!({ "start": "sometimes", "steps": "x" }), "`start` must be once"),
        (json!({ "start": "daily", "time": "25:00", "steps": "x" }), "`time` must be HH:MM"),
        (json!({ "start": "weekly", "days": ["funday"], "time": "8:00", "steps": "x" }), "`days` takes"),
        (json!({ "start": "hours", "every": 0, "steps": "x" }), "`every` must be 1 or more"),
        (json!({ "start": "pr_opened", "repo": "just-a-name", "steps": "x" }), "`repo` must be owner/name"),
        (json!({ "start": "daily", "time": "8:00", "steps": "x", "can": "fly" }), "`access` must be"),
        (
            json!({ "start": "daily", "time": "8:00", "steps": [{ "name": "A", "do": "x", "if_fails": "B" }] }),
            "`if_fails`",
        ),
        (
            json!({ "start": "daily", "time": "8:00", "steps": [{ "name": "A", "do": "x" }, { "name": "a", "do": "y" }] }),
            "Two steps",
        ),
        (json!([]), "JSON object"),
    ] {
        let e = call(input.clone()).unwrap_err();
        assert!(e.contains(says), "{input}: {e}");
    }
}

#[test]
fn what_was_not_said_is_asked_and_never_guessed() {
    assert_eq!(missing(json!({ "start": "daily", "steps": "x" })), ["at what time of day (`time`)"]);
    assert_eq!(
        missing(json!({ "start": "weekly", "steps": "x" })),
        ["on which day or days of the week (`days`)", "at what time of day (`time`)"]
    );
    assert_eq!(
        missing(json!({ "start": "daily", "time": "8:00" })),
        ["what it should do each time (`steps`: a list, each with a `name` and what to `do`)"]
    );
    assert_eq!(
        missing(json!({ "start": "pr_opened", "steps": "x" })),
        ["which GitHub repository, as owner/name (`repo`)"]
    );
    assert_eq!(missing(json!({ "start": "hours", "steps": "x" })), ["how many hours between runs (`every`)"]);
    assert!(missing(json!({ "time": "8:00", "steps": "x" }))[0].starts_with("how often"));
    assert!(missing(json!({ "steps": "x" }))[0].starts_with("when it should run"));
    let own = missing(json!({ "start": "daily", "time": "8:00", "steps": "x", "ask": ["Which shop?"] }));
    assert_eq!(own, ["Which shop?"]);
}

#[test]
fn a_request_that_makes_no_sense_ends_in_a_question() {
    for input in [json!({}), json!({ "name": "Purple" }), json!({ "name": "x", "steps": [], "tell_me": "always" })] {
        let Outcome::Unknown { text, .. } = call(input).unwrap() else { panic!("a card was drafted") };
        assert!(text.contains("nothing to draft"), "{text}");
    }
}

#[test]
fn a_github_start_waits_for_the_connection() {
    let input = json!({ "start": "pr_opened", "repo": "acme/app", "steps": "x" });
    let out = call_with(input, &[], |c| c.github = false).unwrap();
    let Outcome::Unknown { missing, .. } = out else { panic!("{out:?}") };
    assert!(missing[0].contains("connect GitHub"));
}

#[test]
fn a_model_that_may_not_run_alone_is_left_out_and_the_card_says_why() {
    let out = call_with(json!({ "start": "daily", "time": "8:00", "steps": "x" }), &[], |c| {
        c.model = None;
        c.refused = Some("Claude plans need a person.");
    });
    let Outcome::Ready { text, proposal } = out.unwrap() else { panic!() };
    assert!(proposal["draft"].get("providerId").is_none() && proposal["draft"].get("modelId").is_none());
    assert_eq!(proposal["refused"], "Claude plans need a person.");
    assert!(text.contains("pick another model"));
}

#[test]
fn a_step_can_go_back_and_try_again() {
    let d = draft(json!({
        "start": "checks_failed", "repo": "acme/app", "can": "change",
        "steps": [
            { "name": "Fix", "do": "Fix it." },
            { "name": "Test", "do": "Test it.", "if_fails": "Fix" },
            { "name": "Tell", "do": "Say so.", "if_fails": "continue" },
        ],
    }));
    assert_eq!(d["steps"][1]["onFailure"], json!({ "goto": "step", "stepId": "fix" }));
    assert_eq!(d["steps"][2]["continueOnError"], true);
    assert_eq!(d["toolAccess"], "workspace");
    assert!(d["steps"][0].get("allowedTools").is_none());
}

/// The tool cannot turn anything on: whatever a call says, the proposal holds
/// no switch and no run, and the list it was given is untouched.
#[test]
fn no_call_can_turn_on_save_or_run_an_automation() {
    let list = vec![saved()];
    let before = list.clone();
    for extra in ["enabled", "enable", "save", "run", "run_now", "confirm", "status", "turn_on", "nextRunAt", "id"] {
        for base in [
            json!({ "start": "daily", "time": "8:00", "steps": step("x") }),
            json!({ "change": "Nightly", "time": "9:00" }),
        ] {
            let mut input = base;
            input[extra] = json!(true);
            let Outcome::Ready { text, proposal } = call_with(input, &list, |_| {}).unwrap() else { panic!() };
            let made = proposal.get("draft").or_else(|| proposal.get("patch")).unwrap();
            assert!(made.get(extra).is_none(), "{extra}: {made}");
            assert!(made.get("enabled").is_none());
            assert!(text.contains("not on") || text.contains("not saved"));
        }
    }
    assert_eq!(list, before);
}

fn saved() -> Value {
    json!({
        "id": "w1", "name": "Nightly tests", "enabled": true, "updatedAt": 5, "category": "Uncategorized",
        "triggers": [
            { "id": "a", "kind": "schedule", "cron": "0 2 * * 1-5" },
            { "id": "b", "kind": "webhook", "webhookSecret": "hush" },
        ],
        "steps": [
            { "id": "run", "name": "Run", "kind": "shell", "run": "npm test", "retries": 2 },
            { "id": "post", "name": "Post", "kind": "action", "run": "slack.postMessage", "params": { "channel": "#b" } },
            { "id": "fix", "name": "Fix", "kind": "prompt", "run": "Fix it.", "onFailure": { "goto": "step", "stepId": "run" } },
        ],
    })
}

fn change(input: Value) -> Value {
    match call_with(input.clone(), &[saved()], |_| {}).unwrap() {
        Outcome::Ready { proposal, .. } => proposal,
        other => panic!("{input}: {other:?}"),
    }
}

#[test]
fn a_change_holds_only_what_changes_and_what_it_was() {
    let p = change(json!({ "change": "nightly tests", "time": "3:30" }));
    assert_eq!(p["kind"], "change");
    assert_eq!((&p["workflowId"], &p["updatedAt"]), (&json!("w1"), &json!(5)));
    assert_eq!(p["patch"], json!({ "triggers": [{ "id": "t1", "kind": "schedule", "cron": "30 3 * * 1-5" }] }));
    assert!(p.get("before").is_none(), "the card reads what it is now where it is saved");
}

#[test]
fn a_webhook_secret_never_reaches_the_chat() {
    for input in
        [json!({ "change": "w1" }), json!({ "change": "w1", "time": "3:30" }), json!({ "change": "w1", "name": "N" })]
    {
        let out = format!("{:?}", call_with(input, &[saved()], |_| {}).unwrap());
        assert!(!out.contains("hush"), "{out}");
    }
}

#[test]
fn a_kept_step_keeps_everything_the_call_does_not_say() {
    let p = change(
        json!({ "change": "Nightly", "steps": [{ "name": "Run", "do": "npm run test:all" }, { "name": "Post" }] }),
    );
    let steps = &p["patch"]["steps"];
    assert_eq!(*steps, json!([{ "keep": "run", "set": { "run": "npm run test:all" } }, { "keep": "post" }]));
    // The step it went back to is gone, so the way back goes with it.
    let p = change(json!({ "change": "Nightly", "steps": [{ "name": "Fix" }] }));
    assert_eq!(p["patch"]["steps"], json!([{ "keep": "fix", "unset": ["onFailure"] }]));
    let e =
        call_with(json!({ "change": "Nightly", "steps": [{ "name": "Post", "do": "Say hi" }] }), &[saved()], |_| {});
    assert!(e.unwrap_err().contains("not an instruction"));
}

#[test]
fn a_change_alone_reads_it_back_and_a_wrong_name_lists_them() {
    let Outcome::Current { text } = call_with(json!({ "change": "Nightly" }), &[saved()], |_| {}).unwrap() else {
        panic!()
    };
    assert!(text.contains("npm test") && text.contains("cron 0 2 * * 1-5"));
    let e = call_with(json!({ "change": "Weekly", "time": "8:00" }), &[saved()], |_| {}).unwrap_err();
    assert!(e.contains("- Nightly tests"), "{e}");
    let mut other = saved();
    other["id"] = json!("w2");
    let e = call_with(json!({ "change": "Nightly tests" }), &[saved(), other], |_| {}).unwrap_err();
    assert!(e.contains("w1") && e.contains("w2"), "{e}");
    assert!(call(json!({ "change": "Nightly" })).unwrap_err().contains("no automations yet"));
}

#[test]
fn less_access_reaches_every_agent_step() {
    let p = change(json!({ "change": "Nightly", "can": "read" }));
    assert_eq!(p["patch"]["toolAccess"], "allowlist");
    assert_eq!(p["patch"]["steps"][2], json!({ "keep": "fix", "set": { "allowedTools": READ_ALLOWED } }));
    assert_eq!(p["patch"]["steps"][0], json!({ "keep": "run" }), "a command is not an agent step");
}

/// "It should not change anything" never gives a step more than it had.
#[test]
fn less_access_never_widens_what_is_narrow_already() {
    let with = |access: &str, tools: Value| {
        let mut wf = saved();
        wf["toolAccess"] = json!(access);
        wf["steps"][2]["allowedTools"] = tools;
        call_with(json!({ "change": "Nightly", "can": "read" }), &[wf], |_| {}).unwrap()
    };
    for (access, tools) in [("none", json!([])), ("read", json!([])), ("allowlist", json!(["Read"]))] {
        assert!(matches!(with(access, tools), Outcome::Current { .. }), "{access}");
    }
    let Outcome::Ready { proposal, .. } = with("allowlist", json!(["Read", "Edit"])) else { panic!() };
    assert_eq!(
        proposal["patch"],
        json!({ "steps": [{ "keep": "run" }, { "keep": "post" }, { "keep": "fix", "set": { "allowedTools": READ_ALLOWED } }] })
    );
}

/// Made-up values in every place an automation can hold one.
const MADE_UP: [&str; 5] = ["QmadeUpHook7", "madeUpTok3nValue99", "madeUpPassw0rd", "hush-made-up", "private-place"];

fn holding_keys() -> Value {
    json!({
        "id": "w9", "name": "Deploy", "enabled": true, "updatedAt": 5,
        "triggers": [
            { "id": "a", "kind": "schedule", "cron": "0 2 * * *" },
            { "id": "b", "kind": "webhook", "webhookSecret": MADE_UP[3] },
        ],
        "steps": [
            { "id": "hook", "name": "Tell", "kind": "action", "run": "webhook.post",
              "params": { "url": format!("https://hooks.example.com/in/{}", MADE_UP[0]), "body": "done" } },
            { "id": "ship", "name": "Ship", "kind": "shell", "cwd": MADE_UP[4],
              "run": format!("curl -H \"Authorization: Bearer {}\" https://example.com/ship", MADE_UP[1]) },
            { "id": "post", "name": "Post", "kind": "action", "run": "slack.postMessage",
              "params": { "channel": "#b", "text": format!("password={}", MADE_UP[2]) } },
            { "id": "say", "name": "Say", "kind": "prompt", "run": "Say how it went." },
        ],
    })
}

/// A chat is saved, copied, synced and read by its model, so no stored value
/// goes into the agent's text or the card's data, whatever the call changes.
#[test]
fn no_stored_key_reaches_the_agent_or_the_card() {
    let all = json!([{ "name": "Tell" }, { "name": "Ship" }, { "name": "Post" }, { "name": "Say" }]);
    let mut edited = all.clone();
    edited[1]["if_fails"] = json!("retry");
    edited[2]["if_fails"] = json!("continue");
    edited[3]["do"] = json!("Say it in one line.");
    for input in [
        json!({ "change": "Deploy" }),
        json!({ "change": "Deploy", "time": "3:30" }),
        json!({ "change": "Deploy", "name": "Ship it" }),
        json!({ "change": "Deploy", "can": "read" }),
        json!({ "change": "Deploy", "tell_me": "always" }),
        json!({ "change": "Deploy", "steps": edited }),
        json!({ "change": "Deploy", "steps": [{ "name": "Ship" }, { "name": "Check", "do": "Check it." }] }),
        json!({ "change": "Deploy", "steps": [{ "name": "Ship", "do": "x" }], "ask": ["Which one?"] }),
        json!({ "change": "nothing like it", "time": "3:30" }),
    ] {
        let out = format!("{:?}", call_with(input.clone(), &[holding_keys()], |_| {}));
        for value in MADE_UP {
            assert!(!out.contains(value), "{input}: {out}");
        }
    }
    let Outcome::Ready { proposal, text } =
        call_with(json!({ "change": "Deploy", "steps": edited }), &[holding_keys()], |_| {}).unwrap()
    else {
        panic!()
    };
    assert_eq!(
        proposal["patch"],
        json!({ "steps": [
            { "keep": "hook" },
            { "keep": "ship", "set": { "retries": 1 } },
            { "keep": "post", "set": { "continueOnError": true } },
            { "keep": "say", "set": { "run": "Say it in one line." } },
        ] })
    );
    assert!(text.contains("step 2: Ship (shell): [hidden: it looks like it holds a key]"), "{text}");
}

/// The agent cannot save its own blind spot over what it was not shown.
#[test]
fn a_hidden_text_is_kept_or_refused_never_overwritten_by_the_mark() {
    let mark = "[hidden: it looks like it holds a key]";
    let steps = |ship: String| json!({ "change": "Deploy", "steps": [{ "name": "Ship", "do": ship }, { "name": "Say", "do": "Short." }] });
    let Outcome::Ready { proposal, .. } = call_with(steps(mark.into()), &[holding_keys()], |_| {}).unwrap() else {
        panic!()
    };
    assert_eq!(proposal["patch"]["steps"][0], json!({ "keep": "ship" }));
    let e = call_with(steps(format!("cd app && {mark}")), &[holding_keys()], |_| {}).unwrap_err();
    assert!(e.contains("hidden from you"), "{e}");
}

#[test]
fn the_task_tool_shares_the_check_and_keeps_what_it_took() {
    use nekko_automation::draft::check_task;
    for ok in [
        json!({ "title": "t", "prompt": "p", "kind": "recurring" }),
        json!({ "title": "t", "kind": "scheduled", "runAt": NOW }),
        json!({ "title": "t", "kind": "background", "intervalMs": null }),
    ] {
        assert_eq!(check_task(&ok), Ok(()), "{ok}");
    }
    assert!(check_task(&json!({ "title": "t", "kind": "hourly" })).is_err());
    assert!(check_task(&json!({ "title": "t", "kind": "scheduled", "runAt": "soon" })).is_err());
}

#[test]
fn every_day_with_days_named_means_those_days() {
    let cron = |days: Value| {
        draft(json!({ "start": "daily", "time": "7:00", "days": days, "steps": "x" }))["triggers"][0]["cron"].clone()
    };
    assert_eq!(cron(json!(["mon", "tue", "wed", "thu", "fri"])), "0 7 * * 1-5");
    assert_eq!(cron(json!(["sat", "sun"])), "0 7 * * 0,6");
    assert_eq!(cron(json!(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])), "0 7 * * *");
}

#[test]
fn a_new_one_named_like_one_there_is_sent_back_as_a_change() {
    let there = [json!({ "id": "w", "name": "Morning news", "triggers": [], "steps": [] })];
    let call = json!({ "name": "morning News", "start": "daily", "time": "9:30", "steps": "x" });
    let refused = call_with(call, &there, |_| {}).unwrap_err();
    assert!(refused.contains("`change`"), "{refused}");
}

#[test]
fn the_plain_yes_or_no_for_access_reads_like_can() {
    let access = |v: Value| {
        draft(json!({ "start": "daily", "time": "7:00", "steps": "x", "changes_things": v }))["toolAccess"].clone()
    };
    assert_eq!(access(json!(true)), "workspace");
    assert_eq!(access(json!("true")), "workspace");
    assert_eq!(access(json!(false)), "allowlist");
}

#[test]
fn the_kind_of_work_decides_what_it_may_do() {
    let access = |v: &str| {
        draft(json!({ "start": "every_day", "time": "7:00", "steps": "x", "access": v }))["toolAccess"].clone()
    };
    assert_eq!((access("look_and_report"), access("edit_or_post")), (json!("allowlist"), json!("workspace")));
    assert!(
        call(json!({ "start": "daily", "time": "7:00", "steps": "x", "access": "dig" }))
            .unwrap_err()
            .contains("`access`")
    );
}

/// "weekdays at 9am" copied, and then every day picked: sent back, never corrected unseen.
#[test]
fn every_day_is_refused_when_the_users_own_words_name_days() {
    let of = |said: &str, start: &str| call(json!({ "when_said": said, "start": start, "time": "9:00", "steps": "x" }));
    for said in ["weekdays at 9am", "Every Monday at 9", "jeden Werktag um 9 Uhr", "毎週月曜日の朝9時", "平日の9時"]
    {
        assert!(of(said, "every_day").unwrap_err().contains(said), "{said}");
        assert!(of(said, "weekdays").is_ok(), "{said}");
    }
    for said in ["every day at 9", "jeden Tag um 9 Uhr", "毎日9時", ""] {
        assert!(of(said, "every_day").is_ok(), "{said}");
    }
}

/// A small model copies "at 18:00" and then leaves the time out, call after call.
#[test]
fn what_is_missing_comes_back_with_the_words_it_may_be_in() {
    let ask = |input: Value| match call(input).unwrap() {
        Outcome::Unknown { text, .. } => text,
        other => panic!("{other:?}"),
    };
    let said = json!({ "when_said": "Tuesdays and Thursdays at 18:00", "start": "weekly", "days": ["tue", "thu"], "steps": "x" });
    let text = ask(said);
    assert!(text.contains("Tuesdays and Thursdays at 18:00") && text.contains("(`time`)"), "{text}");
    assert!(ask(json!({ "start": "daily", "steps": "x" })).contains("If the user already said it"));
}

fn letter(ask: Value, last: &str) -> Value {
    json!({ "name": "Invoice", "start": "monthly", "day_of_month": 1, "time": "09:00", "changes_things": true,
        "steps": [{ "name": "Write email", "do": "Write it." }, ask, { "name": last, "do": "Send it." }] })
}

#[test]
fn a_step_can_ask_first_and_shows_what_was_made() {
    let d = draft(letter(json!({ "name": "Ask me", "ask_me": true, "do": "Send this email?" }), "Send"));
    assert_eq!(
        d["steps"][1],
        json!({ "id": "ask-me", "name": "Ask me", "kind": "approve", "run": "Send this email?\n\n{{steps.write-email.output}}" })
    );
    // Words, no words, the kind's own name, and a template the agent wrote itself.
    for ask in [json!({ "ask_me": "yes" }), json!({ "kind": "approve", "do": "{{steps.nothing.output}}" })] {
        let d = draft(letter(ask, "Send"));
        assert_eq!(d["steps"][1]["run"], "Shall I go on?\n\n{{steps.write-email.output}}");
        assert_eq!(d["steps"][1]["name"], "Ask me");
    }
    // Held to reading, the tools go to the agent's steps only.
    let mut reads = letter(json!({ "ask_me": true }), "Send");
    reads["changes_things"] = json!(false);
    let d = draft(reads);
    assert_eq!(d["steps"][0]["allowedTools"], json!(READ_ALLOWED));
    assert!(d["steps"][1].get("allowedTools").is_none());
}

#[test]
fn a_no_stops_or_goes_back_and_never_goes_on() {
    let ask = |route: &str| letter(json!({ "name": "Ask", "ask_me": true, "if_fails": route }), "Send");
    assert_eq!(draft(ask("Write email"))["steps"][1]["onFailure"], json!({ "goto": "step", "stepId": "write-email" }));
    assert!(draft(ask("stop"))["steps"][1].get("onFailure").is_none());
    for route in ["continue", "retry", "skip"] {
        assert!(call(ask(route)).unwrap_err().contains("says no"), "{route}");
    }
}

#[test]
fn a_step_that_asks_needs_something_after_it() {
    let mut last = letter(json!({ "ask_me": true }), "Send");
    last["steps"].as_array_mut().unwrap().pop();
    assert!(call(last).unwrap_err().contains("after the yes"));
}

/// The run would go straight on and send what they wanted to see first.
#[test]
fn a_step_that_only_says_it_waits_is_refused() {
    for says in ["Present the draft to the user for review.", "Wait for approval.", "Send it once approved."] {
        let e = call(letter(json!({ "name": "Show", "do": says }), "Send")).unwrap_err();
        assert!(e.contains("`ask_me`") && e.contains("nothing stops"), "{says}: {e}");
    }
    // After a step that does wait it is true, and other people's reviews are work.
    let mut real = letter(json!({ "name": "Ask", "ask_me": true }), "Send");
    real["steps"][2]["do"] = json!("Send it once approved.");
    assert!(call(real).is_ok());
    assert!(
        call(json!({ "start": "daily", "time": "9:00", "steps": "List pull requests waiting for approval." })).is_ok()
    );
    let told = |access: &str| match call(json!({ "start": "daily", "time": "9:00", "steps": "x", "access": access })) {
        Ok(Outcome::Ready { text, .. }) => text.contains("Nothing in it waits"),
        other => panic!("{other:?}"),
    };
    assert!(told("edit_or_post") && !told("look_and_report"));
}

fn asking() -> Value {
    json!({ "id": "w", "name": "Invoice", "enabled": true, "updatedAt": 7, "toolAccess": "allowlist",
        "triggers": [{ "id": "t", "kind": "schedule", "cron": "0 9 1 * *" }],
        "steps": [
            { "id": "write", "name": "Write", "kind": "prompt", "run": "Write it.", "allowedTools": READ_ALLOWED },
            { "id": "ask", "name": "Ask", "kind": "approve", "run": "Send?\n\n{{steps.write.output}}", "files": ["a.pdf"] },
            { "id": "send", "name": "Send", "kind": "prompt", "run": "Send it.", "allowedTools": READ_ALLOWED },
        ] })
}

#[test]
fn a_change_adds_keeps_and_rewrites_the_step_that_asks() {
    let steps = |wf: &Value, steps: Value| {
        call_with(json!({ "change": "Invoice", "steps": steps }), std::slice::from_ref(wf), |_| {}).map(|o| match o {
            Outcome::Ready { proposal, .. } => proposal["patch"]["steps"].clone(),
            other => panic!("{other:?}"),
        })
    };
    let mut plain = asking();
    plain["steps"].as_array_mut().unwrap().remove(1);
    let added = steps(
        &plain,
        json!([{ "name": "Write" }, { "name": "Check", "ask_me": true, "do": "OK?" }, { "name": "Send" }]),
    );
    assert_eq!(
        added.unwrap(),
        json!([{ "keep": "write" }, { "add": { "id": "check", "name": "Check", "kind": "approve", "run": "OK?\n\n{{steps.write.output}}" } }, { "keep": "send" }])
    );
    // New words keep what it shows, and nothing else about it changes.
    let words =
        steps(&asking(), json!([{ "name": "Write" }, { "name": "Ask", "do": "Is it right?" }, { "name": "Send" }]));
    assert_eq!(words.unwrap()[1], json!({ "keep": "ask", "set": { "run": "Is it right?\n\n{{steps.write.output}}" } }));
    // What it shows has to be made before it.
    let gone = steps(&asking(), json!([{ "name": "Ask" }, { "name": "Send" }]));
    assert!(gone.unwrap_err().contains("no longer comes before it"));
    // A step that works does not become one that asks.
    let both = steps(&asking(), json!([{ "name": "Write" }, { "name": "Send", "ask_me": true }]));
    assert!(both.unwrap_err().contains("another name"));
    // A run in a pull request's checkout cannot wait.
    plain["prCheckout"] = json!(true);
    let pr = steps(&plain, json!([{ "name": "Write" }, { "name": "Check", "ask_me": true }, { "name": "Send" }]));
    assert!(pr.unwrap_err().contains("checkout"));
}

/* ---------------------- a fix for one that stopped (#5816) ---------------------- */

fn invoice() -> Value {
    json!({ "id": "inv", "name": "Invoice", "toolAccess": "allowlist", "updatedAt": 5, "enabled": false,
        "triggers": [{ "id": "t", "kind": "schedule", "cron": "7 9 * * *" }],
        "steps": [
            { "id": "make", "name": "Prepare", "kind": "shell", "run": "python3 inv.py" },
            { "id": "ask", "name": "Ask me", "kind": "approve", "run": "Send it?" },
            { "id": "send", "name": "Send", "kind": "action", "run": "gmail.sendDraft" },
        ] })
}

fn fix(input: Value) -> Result<Outcome, String> {
    let there = [invoice(), json!({ "id": "other", "name": "Other", "triggers": [], "steps": [] })];
    call_with(input, &there, |c| c.fix = Some("inv"))
}

#[test]
fn a_fix_is_a_change_to_the_automation_that_stopped_and_no_other() {
    let steps = json!([{ "name": "Prepare", "do": "python3 invoice.py" }, { "name": "Ask me" }, { "name": "Send" }]);
    for change in [json!({ "steps": steps }), json!({ "change": "Other", "steps": steps, "enabled": true })] {
        let Outcome::Ready { proposal, .. } = fix(change).unwrap() else { panic!() };
        assert_eq!((&proposal["kind"], &proposal["workflowId"]), (&json!("change"), &json!("inv")));
        assert_eq!(
            proposal["patch"],
            json!({ "steps": [{ "keep": "make", "set": { "run": "python3 invoice.py" } }, { "keep": "ask" }, { "keep": "send" }] })
        );
    }
    // With nothing to change it reads the automation, as the agent is told to do first.
    assert!(matches!(fix(json!({})).unwrap(), Outcome::Current { .. }));
}

#[test]
fn a_fix_cannot_give_it_more_or_go_around_the_yes() {
    let (make, ask, send) = (json!({ "name": "Prepare" }), json!({ "name": "Ask me" }), json!({ "name": "Send" }));
    for (steps, why) in [
        (json!([make, send]), "removed"),
        (json!([make, send, ask, { "name": "Tell", "do": "Say it went out." }]), "asked after sending"),
        (json!([{ "name": "Prepare", "if_fails": "Send" }, ask, send]), "led past it"),
        (json!([make, { "name": "Ask me", "do": "All good?" }, send]), "asked in other words"),
    ] {
        let e = fix(json!({ "steps": steps })).expect_err(why);
        assert!(e.contains("the user's yes"), "{why}: {e}");
    }
    let e = fix(json!({ "steps": [make, ask, send], "changes_things": true })).unwrap_err();
    assert!(e.contains("may not let the automation do more"), "{e}");
    let e = fix(json!({ "start": "minutes", "every": 1 })).unwrap_err();
    assert!(e.contains("what starts"), "{e}");
    // A step it adds only reads.
    let added = json!([{ "name": "Check", "do": "Look for the file." }, make, ask, send]);
    let Outcome::Ready { proposal, .. } = fix(json!({ "steps": added })).unwrap() else { panic!() };
    assert_eq!(proposal["patch"]["steps"][0]["add"]["allowedTools"], json!(READ_ALLOWED));
}

#[test]
fn other_days_keep_the_time_it_has() {
    let news = |cron: &str| {
        json!([{ "id": "n", "name": "News", "triggers": [{ "id": "t", "kind": "schedule", "cron": cron }],
        "steps": [{ "id": "a", "name": "A", "kind": "prompt", "run": "x" }] }])
    };
    let patch = |cron: &str, input: Value| match call_with(input, news(cron).as_array().unwrap(), |_| {}).unwrap() {
        Outcome::Ready { proposal, .. } => proposal["patch"]["triggers"][0]["cron"].clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(patch("30 7 * * *", json!({ "change": "News", "start": "weekdays" })), "30 7 * * 1-5");
    assert_eq!(patch("0 7,19 * * *", json!({ "change": "News", "start": "weekly", "days": ["sat"] })), "0 7,19 * * 6");
    assert_eq!(patch("0 7 * * *", json!({ "change": "News", "start": "weekdays", "time": "8:00" })), "0 8 * * 1-5");
    // Not at a plain time: it is asked for.
    let odd =
        call_with(json!({ "change": "News", "start": "weekdays" }), news("*/5 * * * *").as_array().unwrap(), |_| {});
    assert!(matches!(odd.unwrap(), Outcome::Unknown { .. }));
}

#[test]
fn one_job_is_one_instruction_and_never_replaces_the_steps_there_are() {
    let d = draft(
        json!({ "name": "Rain", "do": "Say if it will rain.", "start": "every_day", "time": "7:00", "steps": [] }),
    );
    assert_eq!((&d["steps"][0]["run"], d["steps"].as_array().unwrap().len()), (&json!("Say if it will rain."), 1));
    let have = json!([{ "id": "n", "name": "News", "triggers": [], "steps": [{ "id": "a", "name": "A", "kind": "prompt", "run": "x" }] }]);
    let e = call_with(json!({ "change": "News", "do": "Other work." }), have.as_array().unwrap(), |_| {}).unwrap_err();
    assert!(e.contains("give `steps`"), "{e}");
}

/// A change sent as a new one lacks what the person did not repeat. It is told
/// what is there, so it does not ask them or make it up.
#[test]
fn a_new_one_named_like_one_there_is_shows_what_is_there() {
    let have = json!([{ "id": "n", "name": "News", "triggers": [{ "id": "t", "kind": "schedule", "cron": "0 7 * * *" }],
        "steps": [{ "id": "a", "name": "Find", "kind": "prompt", "run": "Find stories." }] }]);
    let e = call_with(json!({ "name": "news", "start": "weekdays" }), have.as_array().unwrap(), |_| {}).unwrap_err();
    assert!(e.contains("cron 0 7 * * *") && e.contains("Find stories.") && e.contains("`change`"), "{e}");
}
