//! The real `nekkod` binary end to end: scheduled tasks, training and goal runs, and workflows.

use crate::common::*;

/// Settings whose provider `p1` is a scripted model (`m1`), written before the daemon starts.
/// It listens on loopback, so it is a local model: automations run whatever
/// the person at this machine is doing (`automationRunPolicy`), unless a test says otherwise.
fn scripted_p1(data: &std::path::Path, model: &ScriptedModel, extra: Value) -> Value {
    let mut settings = json!({
        "providers": [{ "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true, "baseUrl": format!("http://127.0.0.1:{}/v1", model.port) }],
        "defaultProviderId": "p1",
        "defaultModelId": "m1",
        "defaultChatMode": "yolo",
        "automationRunPolicy": "always",
    });
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        settings[k] = v;
    }
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    settings
}

/// The assistant replies saved in a chat.
fn replies(data: &std::path::Path, id: &str) -> Vec<String> {
    let chat: Value = std::fs::read_to_string(data.join("sessions").join(format!("{id}.json")))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    chat["messages"]
        .as_array()
        .map(|m| {
            m.iter()
                .filter(|m| m["role"] == "assistant")
                .filter_map(|m| m["content"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// The chat tasks as the daemon wrote them: automations in the one list
/// (#5803), in the words of a task. `nextRunAt` only when a run set it.
fn read_tasks(data: &std::path::Path) -> Value {
    let list: Value = std::fs::read_to_string(data.join("workflows.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(json!([]));
    let last = |wf: &Value| {
        let ran = wf["lastRunAt"].as_f64()?;
        (wf["enabled"] == json!(true)).then(|| ran + wf["triggers"][0]["intervalMs"].as_f64().unwrap_or(f64::NAN))
    };
    list.as_array()
        .into_iter()
        .flatten()
        .filter(|w| w["chat"].is_object())
        .map(|w| nekko_automation::one_list::as_task(w, None, 0.0, |_| last(w)))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_runs_tasks_and_fires_them_on_time() {
    let data = std::env::temp_dir().join(format!("nekkod-tasks-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = scripted_model(vec![say_text("Nightly summary.")]).await;
    scripted_p1(&data, &model, json!({}));
    let d = start_with(&data);
    assert_served(d.port, "tasks:list", json!([])).await;

    let input = json!({ "title": " Nightly ", "kind": "recurring", "prompt": "Summarize", "intervalMs": 3_600_000, "providerId": "p1", "modelId": "m1" });
    let (status, list) = post(d.port, "task:create", json!([input]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{list}");
    assert_eq!(list[0]["title"], "Nightly");
    // The daemon made the chat (with its defaults) and named it after the task.
    let made = list[0]["lastSessionId"].as_str().unwrap().to_string();
    assert!(made.starts_with("s_"), "{list}");
    let chat: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join(format!("sessions/{made}.json"))).unwrap()).unwrap();
    assert_eq!(chat["title"], "Nightly");
    assert_eq!(chat["taskId"], list[0]["id"]);
    // Due at once: fired without waiting for a tick, its turn admitted and run here.
    wait_for("the fire", || {
        read_tasks(&data)[0]["runCount"] == json!(1) && read_tasks(&data)[0]["nextRunAt"].is_number()
    })
    .await;
    let task = read_tasks(&data)[0].clone();
    wait_for("the task's reply", || replies(&data, &made) == ["Nightly summary."]).await;
    let asked = model.requests.lock().unwrap().iter().any(|r| {
        r["messages"].as_array().is_some_and(|m| m.iter().any(|m| m["role"] == "user" && m["content"] == "Summarize"))
    });
    assert!(asked, "the model was sent the task's prompt");
    let next = task["nextRunAt"].as_f64().unwrap() - task["lastRunAt"].as_f64().unwrap();
    // An hour after the run; `nextRunAt` counts from when the run finished, a
    // second or more after `lastRunAt` on a slow runner.
    assert!((3_600_000.0..3_610_000.0).contains(&next), "{task}");

    // Paused tasks never fire; deleting removes it.
    let id = task["id"].as_str().unwrap().to_string();
    let (_, list) = post(d.port, "task:update", json!([id, { "status": "paused" }]), Some(TOKEN)).await;
    assert_eq!(list[0]["status"], "paused");
    let (_, list) = post(d.port, "task:delete", json!([id]), Some(TOKEN)).await;
    assert_eq!(list, json!([]));
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_task_cut_short_by_a_restart_fires_again() {
    let data = std::env::temp_dir().join(format!("nekkod-tasks-restart-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("sessions/s_old.json"), r#"{"id":"s_old","title":"Old","messages":[]}"#).unwrap();
    let model = scripted_model(vec![say_text("Again, done.")]).await;
    scripted_p1(&data, &model, json!({}));
    // Mid-fire when the last process stopped: active, no next run.
    std::fs::write(
        data.join("tasks.json"),
        r#"[{"id":"t1","title":"Cut short","kind":"recurring","prompt":"Again","providerId":"p1","modelId":"m1","status":"active","createdAt":5,"runCount":2,"lastRunAt":9,"lastSessionId":"s_old"}]"#,
    )
    .unwrap();
    let d = start_with(&data);
    wait_for("the fire after restart", || read_tasks(&data)[0]["runCount"] == json!(3)).await;
    // runCount is saved before the asynchronous turn runs; its reply lands in the old chat.
    wait_for("the restarted task's reply", || replies(&data, "s_old") == ["Again, done."]).await;
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scheduled_task_fires_when_it_is_due_not_a_tick_later() {
    let data = std::env::temp_dir().join(format!("nekkod-tasks-due-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = scripted_model(vec![say_text("On time.")]).await;
    scripted_p1(&data, &model, json!({}));
    let d = start_with(&data);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as f64;
    let run_at = now + 2_000.0;
    let input = json!({ "title": "Soon", "kind": "scheduled", "prompt": "p", "runAt": run_at, "providerId": "p1", "modelId": "m1" });
    post(d.port, "task:create", json!([input]), Some(TOKEN)).await;
    wait_for("the scheduled fire", || read_tasks(&data)[0]["status"] == json!("done")).await;
    let late = read_tasks(&data)[0]["lastRunAt"].as_f64().unwrap() - run_at;
    // The TS scheduler looked every 15 s, so a task fired up to 15 s late.
    assert!((0.0..1_000.0).contains(&late), "fired {late} ms after it was due");
    eprintln!("scheduled task fired {late} ms after its runAt");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// A task on a local model waits while someone uses the computer, by the
/// daemon's own reading of it. With an idle threshold no one reaches, a machine
/// with input to read is always in use; a headless one (a Linux runner) is idle.
#[tokio::test(flavor = "multi_thread")]
async fn a_local_task_waits_while_someone_uses_the_computer() {
    let data = std::env::temp_dir().join(format!("nekkod-tasks-idle-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = scripted_model(vec![say_text("Ran while idle.")]).await;
    scripted_p1(&data, &model, json!({ "automationRunPolicy": null, "automationIdleMinutes": 1e9 }));
    let d = start_with(&data);
    let (_, activity) = post(d.port, "activity:state", json!([]), Some(TOKEN)).await;
    assert_eq!(activity["idleAfterSeconds"], json!(6e10), "the settings' threshold: {activity}");

    let input = json!({ "title": "Local", "kind": "recurring", "prompt": "Summarize", "intervalMs": 3_600_000, "providerId": "p1", "modelId": "m1" });
    post(d.port, "task:create", json!([input]), Some(TOKEN)).await;
    if activity["headless"] == json!(true) {
        wait_for("the fire on an idle machine", || read_tasks(&data)[0]["runCount"] == json!(1)).await;
    } else {
        wait_for("the task waiting", || read_tasks(&data)[0]["waitingSince"].is_number()).await;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert_eq!(read_tasks(&data)[0]["runCount"], json!(0), "held: {}", read_tasks(&data));
        // Run now is a person asking: it goes at once.
        let id = read_tasks(&data)[0]["id"].as_str().unwrap().to_string();
        post(d.port, "task:runNow", json!([id]), Some(TOKEN)).await;
        wait_for("the manual run", || read_tasks(&data)[0]["runCount"] == json!(1)).await;
        assert!(read_tasks(&data)[0].get("waitingSince").is_none(), "{}", read_tasks(&data));
    }
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// The reply requests the model got, leaving out chat titles.
fn replies_asked(model: &ScriptedModel) -> usize {
    let titled = |r: &Value| r["messages"].to_string().contains("Name this chat for a sidebar list");
    model.requests.lock().unwrap().iter().filter(|r| !titled(r)).count()
}

/// A low-priority task on a local model steps aside while a chat of the
/// person's replies on that model, and finishes once that chat is done: its
/// request is stopped and sent again, and the reply holds no trace of the
/// stopped one (B2).
#[tokio::test(flavor = "multi_thread")]
async fn a_background_reply_steps_aside_for_a_persons_chat_and_finishes_after() {
    let data = std::env::temp_dir().join(format!("nekkod-tasks-yield-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // The task's first call hangs mid-reply; so does the person's; the task's
    // second attempt answers.
    let model = scripted_model(vec![HANG.into(), HANG.into(), say_text("Task done.")]).await;
    scripted_p1(&data, &model, json!({}));
    let d = start_with(&data);
    // A low-priority run does not start on a low battery or a hot machine:
    // on a laptop running down, the task waits, and that is all to check.
    let (_, activity) = post(d.port, "activity:state", json!([]), Some(TOKEN)).await;
    let strained = activity["strain"].as_array().is_some_and(|s| s.iter().any(|k| k == "lowBattery" || k == "hot"));
    let input = json!({ "title": "Background", "kind": "recurring", "prompt": "Summarize", "intervalMs": 3_600_000, "providerId": "p1", "modelId": "m1", "runPolicy": "lowPriority" });
    let (_, list) = post(d.port, "task:create", json!([input]), Some(TOKEN)).await;
    let task_chat = list[0]["lastSessionId"].as_str().unwrap().to_string();
    if strained {
        wait_for("the task waiting", || read_tasks(&data)[0]["waitingSince"].is_number()).await;
        assert_eq!(replies_asked(&model), 0, "held on a strained machine: {activity}");
        drop(d);
        let _ = std::fs::remove_dir_all(&data);
        return;
    }
    wait_for("the task's request", || replies_asked(&model) == 1).await;
    let (_, state) = post(d.port, "background:state", json!([]), Some(TOKEN)).await;
    assert_eq!((state["running"].clone(), state["paused"].clone()), (json!(1), json!(0)), "{state}");

    // The person starts a chat on the same local model.
    let (_, made) = post(d.port, "session:create", json!([null]), Some(TOKEN)).await;
    let mine = made["id"].as_str().unwrap().to_string();
    let send = {
        let (port, mine) = (d.port, mine.clone());
        tokio::spawn(async move {
            let opts = json!({ "sessionId": mine, "providerId": "p1", "modelId": "m1", "text": "Hi" });
            post(port, "chat:send", json!([opts]), Some(TOKEN)).await
        })
    };
    let port = d.port;
    until("the background turn paused for the chat", std::time::Duration::from_secs(10), || async move {
        let (_, s) = post(port, "background:state", json!([]), Some(TOKEN)).await;
        (s["paused"] == json!(1) && s["reason"] == json!("chat")).then_some(())
    })
    .await;
    // The pause is recorded before the person's request reaches the model, so
    // wait for that request rather than counting the instant the pause shows.
    wait_for("the person's request", || replies_asked(&model) == 2).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(replies_asked(&model), 2, "the task waits; only the person's request went out");

    // Their chat ends; the task's request goes out again and finishes.
    post(d.port, "chat:abort", json!([mine]), Some(TOKEN)).await;
    let _ = send.await;
    wait_for("the task's reply", || replies(&data, &task_chat) == ["Task done."]).await;
    assert_eq!(replies_asked(&model), 3, "the task's request was sent again once");
    let port = d.port;
    until("no background turn left", std::time::Duration::from_secs(10), || async move {
        let (_, s) = post(port, "background:state", json!([]), Some(TOKEN)).await;
        (s["running"] == json!(0)).then_some(())
    })
    .await;
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// The runs as the daemon wrote them.
fn read_runs(data: &std::path::Path) -> Value {
    std::fs::read_to_string(data.join("training.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(json!([]))
}

/// A goal run end to end in the daemon: created (its chat made by the host and
/// named here), started, its turns admitted and driven by the daemon, its plan,
/// experiment and artifact recorded by the daemon's own tools with no
/// `turn:tool`, finished on the done token, and `training:updated` published.
#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_runs_training_and_goal_runs_and_their_tools_itself() {
    let rig = turn_rig("training", json!({ "id": "s_unused", "messages": [] }));
    let model = scripted_model(vec![
        call_tool(
            "c_plan",
            "update_plan",
            json!({ "replace": true, "steps": [{ "title": "Write the parser", "status": "active" }, { "title": "Add tests" }] }),
        ),
        call_tool("c_exp", "report_experiment", json!({ "title": "Fast path", "status": "succeeded", "score": 0.9 })),
        call_tool("c_art", "report_artifact", json!({ "path": "nekko-goal/csv/parser.ts", "kind": "code" })),
        say_text("Planned and started."),
        call_tool("c_done", "update_plan", json!({ "steps": [{ "id": "step_1", "status": "done", "note": "Parses" }, { "id": "step_2", "status": "done" }] })),
        say_text("Everything is verified. \u{27e6}RUN_DONE\u{27e7}"),
    ])
    .await;
    let provider = json!({
        "id": "p1", "kind": "openai-compat", "label": "Scripted", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{}/v1", model.port),
    });
    let settings = json!({
        "providers": [provider],
        "workspaces": [{ "id": "w1", "name": "project", "path": rig.workspace.to_string_lossy() }],
        "defaultChatMode": "yolo", "defaultProviderId": "p1", "defaultModelId": "synthetic",
    });
    write_settings(&rig, settings).await;
    let mut events = ws(rig.d.port, &format!("/api/events?token={TOKEN}"), None).await.unwrap();

    assert_served(rig.d.port, "training:list", json!([])).await;
    let input =
        json!({ "kind": "goal", "name": "  CSV importer  ", "goal": "Ship the CSV importer", "workspaceId": "w1" });
    let (status, run) = post(rig.d.port, "training:create", json!([input]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{run}");
    assert_eq!(run["name"], "CSV importer");
    assert_eq!(run["status"], "draft");
    let run_chat = run["sessionId"].as_str().unwrap().to_string();
    assert!(run_chat.starts_with("s_"), "the daemon made the run's chat: {run}");
    let id = run["id"].as_str().unwrap().to_string();
    let chat = saved_session(&rig, &run_chat);
    assert_eq!(chat["title"], "CSV importer");
    assert_eq!(chat["trainingRunId"], id.as_str());
    assert_eq!(chat["providerId"], "p1");

    let (_, list) = post(rig.d.port, "training:hint", json!([id, "  Keep it small  "]), Some(TOKEN)).await;
    assert_eq!(list[0]["hints"][0]["text"], "Keep it small");
    let (_, list) = post(rig.d.port, "training:start", json!([id]), Some(TOKEN)).await;
    assert_eq!(list[0]["status"], "running");
    // Two turns (the second after the 4 s pause), then finished on the token.
    wait_for("the run to complete", || read_runs(&rig.data)[0]["status"] == json!("completed")).await;
    let run = read_runs(&rig.data)[0].clone();
    assert_eq!(run["turns"], json!(2), "{run}");
    assert_eq!(run["plan"][0]["status"], "done", "{run}");
    assert_eq!(run["plan"][0]["note"], "Parses");
    assert_eq!(run["experiments"][0]["id"], "exp_1");
    assert_eq!(run["bestExperimentId"], "exp_1");
    assert_eq!(run["artifacts"][0]["title"], "parser.ts");
    assert!(run["hints"][0]["consumedAt"].is_number(), "{run}");
    let log: Vec<String> = run["log"].as_array().unwrap().iter().map(|l| l["text"].as_str().unwrap().into()).collect();
    assert!(log.contains(&"Plan created: 2 steps.".to_string()), "{log:?}");
    assert!(log.contains(&"Run completed: Everything is verified.".to_string()), "{log:?}");

    // The chat: the turns' transcript and the run's plan mirrored onto it.
    let chat = saved_session(&rig, &run_chat);
    assert_eq!(chat["agentPlan"], run["plan"]);
    let messages = chat["messages"].as_array().unwrap();
    let tool_out = |id: &str| -> String {
        let m = messages.iter().find(|m| m["role"] == "tool" && m["toolResult"]["toolCallId"] == id).unwrap();
        m["toolResult"]["output"].as_str().unwrap().to_string()
    };
    assert!(tool_out("c_plan").starts_with("Plan saved (0/2 done):"), "{}", tool_out("c_plan"));
    assert_eq!(tool_out("c_exp"), "Recorded exp_1. It is the new leader at 0.9.");
    assert_eq!(
        tool_out("c_art"),
        "Recorded artifact \"parser.ts\" at nekko-goal/csv/parser.ts. It now shows on the run's Artifacts card."
    );
    // The first turn's brief, with the hint folded in.
    let first = messages.iter().find(|m| m["role"] == "user").unwrap()["content"].as_str().unwrap().to_string();
    assert!(first.starts_with("You are Nekko Agent's goal agent."), "{first}");
    assert!(
        first.ends_with("USER GUIDANCE (fold these into your next experiments; acknowledge each):\n- Keep it small")
    );
    // Its history window went with the turn.
    let requests = model.requests.lock().unwrap().clone();
    assert!(requests.len() >= 6, "{}", requests.len());

    let mut heard = false;
    while let Some(frame) = next_json(&mut events, Duration::from_secs(2)).await {
        if frame["channel"] == "training:updated" {
            heard = true;
            break;
        }
    }
    assert!(heard, "training:updated was published");

    // A turn the host runs sends its run tools here.
    let (_, out) = post(
        rig.d.port,
        "training:tool",
        json!([run_chat, "report_experiment", { "id": "exp_2", "status": "failed" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(out["output"], "Recorded exp_2 (failed). Leader is exp_1 (Fast path) at 0.9.");
    let (_, out) =
        post(rig.d.port, "training:tool", json!([run_chat, "update_plan", { "steps": [null] }]), Some(TOKEN)).await;
    assert_eq!(out["error"], "Cannot read properties of null (reading 'title')");

    let (_, list) = post(rig.d.port, "training:stop", json!([id]), Some(TOKEN)).await;
    assert_eq!(list[0]["status"], "completed", "a completed run stays completed");
    let (_, list) = post(rig.d.port, "training:delete", json!([id]), Some(TOKEN)).await;
    assert_eq!(list, json!([]));
    assert_eq!(read_runs(&rig.data), json!([]));
}

/// A run that was mid-flight when the daemon stopped resumes when it starts.
#[tokio::test(flavor = "multi_thread")]
async fn a_running_training_run_resumes_when_the_daemon_starts() {
    let data = std::env::temp_dir().join(format!("nekkod-training-resume-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // No model anywhere: its resumed turn fails the run at once.
    std::fs::write(data.join("sessions/s_run.json"), r#"{"id":"s_run","title":"Run","messages":[]}"#).unwrap();
    std::fs::write(
        data.join("training.json"),
        r#"[{"id":"r1","kind":"training","name":"Old","goal":"g","status":"running","config":{},"sessionId":"s_run","experiments":[],"hints":[],"log":[],"createdAt":1,"updatedAt":1,"startedAt":1,"turns":3}]"#,
    )
    .unwrap();
    let d = start_with(&data);
    wait_for("the resumed run", || read_runs(&data)[0]["status"] == json!("failed")).await;
    let run = read_runs(&data)[0].clone();
    let log: Vec<&str> = run["log"].as_array().unwrap().iter().map(|l| l["text"].as_str().unwrap()).collect();
    assert_eq!(
        log,
        [
            "Host restarted; run resumed automatically.",
            "No model configured. Set a default provider/model in Models, then start the run again."
        ]
    );
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_runs_workflows_with_shell_prompt_and_webhook() {
    let data = std::env::temp_dir().join(format!("nekkod-workflows-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let work = data.join("work");
    std::fs::create_dir_all(&work).unwrap();
    let model = scripted_model(vec![say_text("A short summary.")]).await;
    scripted_p1(&data, &model, json!({ "workspaces": [{ "id": "w1", "path": work }] }));
    // A run interrupted by the last shutdown is written off at startup.
    std::fs::write(
        data.join("workflow-runs.json"),
        r#"[{"id":"old","workflowId":"gone","status":"running","triggerKind":"manual","startedAt":1,"steps":[]}]"#,
    )
    .unwrap();
    let d = start_with(&data);
    wait_for("the reconcile", || {
        std::fs::read_to_string(data.join("workflow-runs.json")).unwrap_or_default().contains("Interrupted")
    })
    .await;

    let input = json!({
        "name": "Echo Flow",
        "steps": [
            { "id": "a", "name": "Say", "kind": "shell", "run": "echo hello-{{run.workflowName}}" },
            { "id": "b", "name": "Ask", "kind": "prompt", "run": "Summarize {{steps.a.output}}" },
        ],
        "triggers": [{ "id": "t", "kind": "webhook", "webhookSecret": "sekret" }],
    });
    let (_, wf) = post(d.port, "workflow:create", json!([input]), Some(TOKEN)).await;
    assert_eq!(wf["workspaceId"], "w1", "{wf}");
    let (_, run) = post(d.port, "workflow:run", json!([wf["id"]]), Some(TOKEN)).await;
    // The shell step ran for real; the prompt step's turn ran here and answered.
    assert_eq!(run["steps"][0]["status"], "success", "{run}");
    assert!(run["steps"][0]["output"].as_str().unwrap().contains("hello-Echo Flow"), "{run}");
    assert_eq!(run["steps"][1]["status"], "success", "{run}");
    assert_eq!(run["status"], "success", "{run}");
    let asked = model.requests.lock().unwrap().iter().any(|r| {
        r["messages"].as_array().is_some_and(|m| {
            m.iter().any(|m| {
                m["role"] == "user" && m["content"].as_str().is_some_and(|c| c.contains("Summarize hello-Echo Flow"))
            })
        })
    });
    assert!(asked, "the model was sent the step's prompt");

    // Webhooks: the right secret starts a run, a wrong one is refused.
    let (status, bad) = post(d.port, "workflow:webhook", json!(["echo-flow", "nope", {}]), Some(TOKEN)).await;
    assert_ne!(status, 200, "{bad}");
    let (_, runs) =
        post(d.port, "workflow:webhook", json!(["echo-flow", "sekret", { "ref": "main" }]), Some(TOKEN)).await;
    assert_eq!(runs[0]["triggerKind"], "webhook", "{runs}");
    let (_, history) = post(d.port, "workflow:runs", json!([wf["id"]]), Some(TOKEN)).await;
    assert_eq!(history.as_array().unwrap().len(), 2);

    // A sender that gives up after a moment, and a second event meanwhile:
    // both run, one after the other.
    let slow = json!({
        "name": "Slow Flow",
        "steps": [{ "id": "a", "name": "Wait", "kind": "shell", "run": "sleep 2 && echo built-{{trigger.n}}" }],
        "triggers": [{ "id": "t", "kind": "webhook", "webhookSecret": "sekret" }],
    });
    let (_, slow) = post(d.port, "workflow:create", json!([slow]), Some(TOKEN)).await;
    let hook = |n: u32| post(d.port, "workflow:webhook", json!(["slow-flow", "sekret", { "n": n }]), Some(TOKEN));
    let gone = tokio::time::timeout(std::time::Duration::from_millis(700), hook(1)).await;
    assert!(gone.is_err(), "the sender hung up mid-run");
    let (_, second) = hook(2).await;
    assert_eq!(second[0]["status"], "success", "{second}");
    let (_, history) = post(d.port, "workflow:runs", json!([slow["id"]]), Some(TOKEN)).await;
    let built: Vec<&str> =
        history.as_array().unwrap().iter().map(|r| r["steps"][0]["output"].as_str().unwrap_or("").trim()).collect();
    assert_eq!(built, ["built-2", "built-1"], "{history}");
    drop(d);
    let _ = std::fs::remove_dir_all(&data);
}

/// Quitting ends the running step's process. That must not fail its run and
/// give its turn to a waiting event, which the quit would then cut short.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_quit_leaves_waiting_events_for_the_next_start() {
    let data = std::env::temp_dir().join(format!("nekkod-workflow-quit-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let work = data.join("work");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(data.join("settings.json"), json!({ "workspaces": [{ "id": "w1", "path": work }] }).to_string())
        .unwrap();
    let log = || std::fs::read_to_string(work.join("log")).unwrap_or_default();
    let mut d = start_with(&data);

    // One process ignores SIGTERM, which keeps the daemon alive for its grace period.
    let flow = |name: &str, run: &str| {
        json!([{ "name": name, "workspaceId": "w1", "steps": [{ "id": "a", "name": "Wait", "kind": "shell", "run": run }],
            "triggers": [{ "id": name, "kind": "webhook", "webhookSecret": "sekret" }] }])
    };
    let slow = flow("Slow", "echo start-{{trigger.n}} >> log; [ -e go ] || sleep 60");
    let stubborn = flow("Stubborn", "trap '' TERM; echo stubborn >> log; for i in 1 2 3 4 5 6; do sleep 1; done");
    post(d.port, "workflow:create", slow, Some(TOKEN)).await;
    post(d.port, "workflow:create", stubborn, Some(TOKEN)).await;
    let port = d.port;
    let hook = |slug: &'static str, n: u32| async move {
        let sent = post(port, "workflow:webhook", json!([slug, "sekret", { "n": n }]), Some(TOKEN));
        let _ = tokio::time::timeout(Duration::from_millis(500), sent).await;
    };
    hook("stubborn", 0).await;
    for n in 1..=3 {
        hook("slow", n).await;
    }
    let started = log();
    assert!(started.contains("stubborn") && started.contains("start-1"), "{started}");

    // SAFETY: signalling our own child.
    unsafe { libc::kill(d.child.id() as i32, libc::SIGTERM) };
    let child = std::sync::Mutex::new(&mut d.child);
    until("nekkod to exit on SIGTERM", Duration::from_secs(15), || async { child.lock().unwrap().try_wait().unwrap() })
        .await;
    assert_eq!(log(), started, "nothing started during the quit");

    std::fs::write(work.join("go"), "").unwrap();
    let next = start_with(&data);
    until("the waiting events to run", Duration::from_secs(15), || async {
        (log() == format!("{started}start-2\nstart-3\n")).then_some(())
    })
    .await;
    let runs = until("the last run to end", Duration::from_secs(10), || async {
        let runs: Value = serde_json::from_str(&std::fs::read_to_string(data.join("workflow-runs.json")).ok()?).ok()?;
        runs.as_array()?.iter().all(|r| r["status"] != "running" && r["status"] != "queued").then_some(runs)
    })
    .await;
    let said = |n: usize| runs[n]["message"].as_str().unwrap_or("").to_string();
    assert!(said(0).starts_with("Interrupted") && said(1).starts_with("Interrupted"), "{runs}");
    assert_eq!((&runs[2]["status"], &runs[3]["status"]), (&json!("success"), &json!("success")), "{runs}");
    drop(next);
    let _ = std::fs::remove_dir_all(&data);
}

/// Stopping the automations waits for a write in progress. One that never ends
/// must not keep the daemon alive past its shutdown deadline.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_stuck_automation_write_does_not_hold_up_a_quit() {
    let data = std::env::temp_dir().join(format!("nekkod-workflow-stuck-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    let work = data.join("work");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(data.join("settings.json"), json!({ "workspaces": [{ "id": "w1", "path": work }] }).to_string())
        .unwrap();
    let mut d = start_with(&data);
    let flow = json!([{ "name": "Stuck", "workspaceId": "w1",
        "steps": [{ "id": "a", "name": "Note", "kind": "shell", "run": "echo ran >> log" }],
        "triggers": [{ "id": "t", "kind": "webhook", "webhookSecret": "sekret" }] }]);
    post(d.port, "workflow:create", flow, Some(TOKEN)).await;

    // Nobody writes to this pipe, so storing the event hangs, holding the lock the quit takes.
    let events = data.join("workflow-events.json");
    let _ = std::fs::remove_file(&events);
    assert!(std::process::Command::new("mkfifo").arg(&events).status().unwrap().success());
    let sent = post(d.port, "workflow:webhook", json!(["stuck", "sekret", {}]), Some(TOKEN));
    assert!(tokio::time::timeout(Duration::from_secs(1), sent).await.is_err(), "the write hangs");

    // SAFETY: signalling our own child.
    unsafe { libc::kill(d.child.id() as i32, libc::SIGTERM) };
    let child = std::sync::Mutex::new(&mut d.child);
    let exit = until("nekkod to exit on SIGTERM", Duration::from_secs(20), || async {
        child.lock().unwrap().try_wait().unwrap()
    })
    .await;
    assert_eq!(exit.code(), Some(1), "the deadline ended it, so the write was stuck");
    assert!(!work.join("log").exists(), "the run never started");
    let _ = std::fs::remove_dir_all(&data);
}

#[cfg(unix)] // its only caller is
fn git_at(dir: &std::path::Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// A Claude Code plugin skill runs as a workflow step: listed by its
/// `<plugin>:<name>` id, its arguments and plugin root filled in, its bundled
/// references readable, on a checkout of the PR that is removed after, and on
/// an untrusted PR without the package manager its `allowed-tools` lists.
#[cfg(unix)] // the stand-in `ssh` is a shell script
#[tokio::test(flavor = "multi_thread")]
async fn a_plugin_skill_reviews_a_pr_in_its_own_checkout() {
    let base = std::env::temp_dir().join(format!("nekkod-plugin-skill-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    let base = std::fs::canonicalize(base).unwrap().to_string_lossy().into_owned();
    // Windows canonical paths use a verbatim prefix (`\\?\C:\...`) that Git
    // reads as a network host and refuses to clone from.
    let base = std::path::PathBuf::from(base.strip_prefix(r"\\?\").unwrap_or(&base));
    let (data, home, remote) = (base.join("data"), base.join("home"), base.join("remote"));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // The plugin, enabled in Claude Code's settings.
    let root = home.join(".claude").join("plugins").join("cache").join("nekko-labs").join("nyaa").join("1.0.0");
    for (rel, text) in [
        (".claude-plugin/plugin.json", r#"{"name":"nyaa","version":"1.0.0"}"#),
        (
            "commands/cr.md",
            "---\ndescription: Review a PR\nallowed-tools: Bash(gh:*) Bash(git:*) Bash(pnpm:*) Read Grep Glob\n---\nReview PR $ARGUMENTS following ${CLAUDE_PLUGIN_ROOT}/skills/nyaa/references/rules.md.",
        ),
        ("skills/nyaa/SKILL.md", "---\nname: nyaa\ndescription: method\n---\nThe method."),
        ("skills/nyaa/references/rules.md", "RULE-ONE"),
    ] {
        let f = root.join(rel);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, text).unwrap();
    }
    std::fs::write(home.join(".claude/settings.json"), r#"{"enabledPlugins":{"nyaa@nekko-labs":true}}"#).unwrap();
    // A repo with PR 7, and the user's clone of it.
    std::fs::create_dir_all(&remote).unwrap();
    git_at(&remote, &["init", "-q", "-b", "main"]);
    std::fs::write(remote.join("a.txt"), "main").unwrap();
    git_at(&remote, &["add", "."]);
    git_at(&remote, &["commit", "-q", "-m", "main"]);
    git_at(&remote, &["checkout", "-q", "-b", "feature"]);
    std::fs::write(remote.join("a.txt"), "from the pr").unwrap();
    git_at(&remote, &["commit", "-q", "-am", "pr"]);
    let sha = git_at(&remote, &["rev-parse", "HEAD"]);
    git_at(&remote, &["update-ref", "refs/pull/7/head", &sha]);
    git_at(&remote, &["checkout", "-q", "main"]);
    git_at(&base, &["clone", "-q", &remote.to_string_lossy(), "user"]);
    let user = base.join("user");
    // The clone's origin is GitHub. The `ssh` first on PATH says it leads there, and serves the remote beside it.
    git_at(&user, &["remote", "set-url", "origin", "git@github.com:o/r.git"]);
    let bin = base.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let ssh = bin.join("ssh");
    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = -G ]; then printf 'user git\\nhostname github.com\\nport 22\\n'; else exec git upload-pack '{}'; fi\n",
        remote.to_string_lossy()
    );
    std::fs::write(&ssh, script).unwrap();
    std::fs::set_permissions(&ssh, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let path = format!("{}:{}", bin.to_string_lossy(), std::env::var("PATH").unwrap());

    let rules = root.join("skills/nyaa/references/rules.md").to_string_lossy().into_owned();
    let model = scripted_model(vec![
        call_tool("c1", "read_file", json!({ "path": rules })),
        call_tool("c2", "read_file", json!({ "path": "a.txt" })),
        call_tool("c3", "bash", json!({ "command": "pnpm audit" })),
        call_tool("c4", "write_file", json!({ "path": rules, "content": "changed" })),
        say_text("Verdict: fine. lint/audit skipped: untrusted PR"),
    ])
    .await;
    scripted_p1(&data, &model, json!({ "workspaces": [{ "id": "w1", "path": user }] }));
    let h = home.to_string_lossy().into_owned();
    let d = start_with_env(&data, json!({}), &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("PATH", Some(&path))]);

    let (_, defs) = post(d.port, "workflow:skillDefs", json!([]), Some(TOKEN)).await;
    let cr = defs.as_array().unwrap().iter().find(|s| s["id"] == "nyaa:cr").cloned().expect("nyaa:cr is listed");
    assert_eq!(cr["source"], "plugin", "{cr}");
    assert_eq!(defs[0]["source"], "builtin", "built-ins come first");

    let input = json!({
        "name": "Review PRs",
        "toolAccess": "allowlist",
        "prCheckout": true,
        "steps": [{ "id": "review", "name": "Review", "kind": "skill", "run": cr["id"], "args": "{{trigger.number}}" }],
        "triggers": [{ "id": "t", "kind": "connector", "connector": "github", "event": "pr_opened" }],
    });
    let (_, wf) = post(d.port, "workflow:create", json!([input]), Some(TOKEN)).await;
    assert_eq!(wf["steps"][0]["run"], "nyaa:cr", "{wf}");
    let event = json!({ "kind": "connector", "connector": "github", "event": "pr_opened", "repo": "o/r",
        "payload": { "number": 7, "sha": sha, "author_association": "CONTRIBUTOR", "is_fork": true } });
    let (_, runs) = post(d.port, "workflow:event", json!([event]), Some(TOKEN)).await;
    let run = &runs[0];
    assert_eq!(run["status"], "success", "{run}");

    // What the model was sent, and what each tool call came back with.
    let requests = model.requests.lock().unwrap().clone();
    let last = requests.last().unwrap()["messages"].as_array().unwrap().clone();
    let user_text = last.iter().find(|m| m["role"] == "user").unwrap()["content"].to_string();
    assert!(user_text.contains("Review PR 7 following"), "{user_text}");
    // `${CLAUDE_PLUGIN_ROOT}` is the plugin's folder; the rest is the command's own text.
    let cited = format!("{}/skills/nyaa/references/rules.md", root.to_string_lossy());
    assert!(user_text.contains(&cited.replace('\\', "\\\\")), "{user_text}");
    assert!(user_text.contains("lint/audit skipped: untrusted PR"), "{user_text}");
    let tool = |id: &str| {
        last.iter().find(|m| m["role"] == "tool" && m["tool_call_id"] == id).map(|m| m["content"].to_string()).unwrap()
    };
    assert!(tool("c1").contains("RULE-ONE"), "the skill's references are readable: {}", tool("c1"));
    assert!(tool("c2").contains("from the pr"), "the step runs on the PR's head: {}", tool("c2"));
    assert!(tool("c3").contains("Denied: unattended automation run"), "no package manager: {}", tool("c3"));
    assert!(tool("c4").contains("Denied") || tool("c4").contains("Read-only"), "{}", tool("c4"));
    assert_eq!(std::fs::read_to_string(&rules).unwrap(), "RULE-ONE");

    // The checkout is gone and the user's own is as it was.
    assert_eq!(std::fs::read_to_string(user.join("a.txt")).unwrap(), "main");
    assert_eq!(git_at(&user, &["status", "--porcelain"]), "");
    assert_eq!(git_at(&user, &["worktree", "list"]).lines().count(), 1);
    assert!(git_at(&user, &["for-each-ref", "refs/nekko-runs"]).is_empty());
    let left = std::fs::read_dir(data.join("workflow-checkouts")).map(|r| r.count()).unwrap_or(0);
    assert_eq!(left, 0);
    drop(d);
    let _ = std::fs::remove_dir_all(&base);
}
