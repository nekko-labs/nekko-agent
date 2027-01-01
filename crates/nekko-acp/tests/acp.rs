//! The ACP client against the scripted fake agent (`nekko_acp::fake`): in
//! memory for the turn, and as a real child process (this test binary,
//! re-run) for the launch, resume, sign-in and exit cases.

use nekko_acp::wire::{Conn, Tail};
use nekko_acp::{
    Agent, ClientCaps, Host, HostFuture, Launch, Mapped, Mapper, RpcError, Started, TurnExit, TurnInput, run_turn,
};
use nekko_loop::{Cancel, Steering};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const CAPS: ClientCaps = ClientCaps { fs: true, terminal: true };

/// Not a test of its own: with the env var set, this process is the agent app.
#[tokio::test]
async fn fake_agent_process() {
    if std::env::var("NEKKO_ACP_FAKE").is_err() {
        return;
    }
    nekko_acp::fake::main().await;
}

/// How the test host answers a permission request.
#[derive(Clone, Copy)]
enum Permission {
    Allow,
    Reject,
    /// Never answers, as a person who has not looked yet; records its drop.
    Wait,
}

struct TestHost {
    permission: Permission,
    asked: Mutex<Vec<Value>>,
    dropped: Arc<AtomicBool>,
    root: std::path::PathBuf,
}

impl TestHost {
    fn new(permission: Permission) -> Arc<Self> {
        Arc::new(Self {
            permission,
            asked: Mutex::new(Vec::new()),
            dropped: Arc::new(AtomicBool::new(false)),
            root: std::env::temp_dir().join(format!("nekko-acp-it-{}", std::process::id())),
        })
    }
}

struct SetOnDrop(Arc<AtomicBool>);
impl Drop for SetOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

impl Host for TestHost {
    fn call(&self, method: &str, params: Value) -> HostFuture {
        match method {
            "session/request_permission" => {
                self.asked.lock().unwrap().push(params);
                let permission = self.permission;
                let guard = SetOnDrop(self.dropped.clone());
                Box::pin(async move {
                    let _guard = guard;
                    match permission {
                        Permission::Allow => Ok(json!({ "outcome": { "outcome": "selected", "optionId": "allow" } })),
                        Permission::Reject => Ok(json!({ "outcome": { "outcome": "selected", "optionId": "reject" } })),
                        Permission::Wait => std::future::pending().await,
                    }
                })
            }
            "fs/read_text_file" | "fs/write_text_file" => {
                let root = self.root.to_string_lossy().to_lowercase();
                let check = move |p: &str| {
                    if p.to_lowercase().starts_with(&root) {
                        Ok(())
                    } else {
                        Err("Outside this chat's folders.".to_string())
                    }
                };
                let result = if method == "fs/read_text_file" {
                    nekko_acp::read_text_file(&params, &check)
                } else {
                    nekko_acp::write_text_file(&params, &check)
                };
                Box::pin(async move { result })
            }
            "terminal/create" => Box::pin(async { Ok(json!({ "terminalId": "t1" })) }),
            "terminal/wait_for_exit" => Box::pin(async { Ok(json!({ "exitCode": 0 })) }),
            "terminal/output" => Box::pin(async { Ok(json!({ "output": "hi\n", "truncated": false })) }),
            "terminal/release" => Box::pin(async { Ok(json!({})) }),
            other => {
                let e = RpcError::method_not_found(other);
                Box::pin(async move { Err(e) })
            }
        }
    }
}

async fn in_memory_agent() -> Agent {
    let (client, agent) = tokio::io::duplex(1 << 20);
    let (ar, aw) = tokio::io::split(agent);
    tokio::spawn(nekko_acp::fake::serve(ar, aw));
    let (cr, cw) = tokio::io::split(client);
    let proc = nekko_acp::proc::Proc::connected(Conn::new(cr, cw, Tail::default()));
    let launch = Launch { command: vec!["fake".into()], cwd: std::env::temp_dir(), env: Vec::new() };
    Agent::start_on(proc, "Fake", launch, CAPS, None).await.expect("starts")
}

struct Run {
    exit: TurnExit,
    items: Vec<Mapped>,
}

impl Run {
    fn events(&self) -> Vec<Value> {
        self.items.iter().filter_map(|i| if let Mapped::Event(e) = i { Some(e.clone()) } else { None }).collect()
    }
    fn messages(&self) -> Vec<Value> {
        self.items.iter().filter_map(|i| if let Mapped::Message(m) = i { Some(m.clone()) } else { None }).collect()
    }
    fn kinds(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for e in self.events() {
            let k = e["type"].as_str().unwrap_or_default().to_string();
            if (k == "text" || k == "reasoning") && out.last() == Some(&k) {
                continue;
            }
            out.push(k);
        }
        out
    }
    fn text(&self) -> String {
        self.messages()
            .iter()
            .filter(|m| m["role"] == "assistant")
            .filter_map(|m| m["content"].as_str())
            .collect::<Vec<_>>()
            .join("")
    }
}

async fn run(agent: &mut Agent, text: &str, host: Arc<dyn Host>, cancel: &Cancel, steering: &Steering) -> Run {
    let mut mapper = Mapper::new("chat-1", "fake");
    let mut items = Vec::new();
    let input = TurnInput {
        prompt: nekko_acp::prompt_blocks(&json!({ "content": text }), false),
        cancel,
        steering,
        cancel_grace: Duration::from_millis(600),
    };
    let exit = tokio::time::timeout(
        Duration::from_secs(20),
        run_turn(agent, &mut mapper, input, host, &mut |m| items.push(m)),
    )
    .await
    .expect("the turn ends");
    Run { exit, items }
}

async fn simple(agent: &mut Agent, text: &str, permission: Permission) -> (Run, Arc<TestHost>) {
    let host = TestHost::new(permission);
    let r = run(agent, text, host.clone(), &Cancel::default(), &Steering::default()).await;
    (r, host)
}

#[tokio::test]
async fn a_reply_streams_into_one_assistant_message() {
    let mut agent = in_memory_agent().await;
    assert_eq!(agent.started, Started::New);
    assert_eq!(agent.info.name.as_deref(), Some("fake-acp-agent"));
    let (r, _) = simple(&mut agent, "hello", Permission::Allow).await;
    assert_eq!(r.exit, TurnExit::Completed);
    assert_eq!(r.kinds(), ["text", "usage", "done"]);
    assert_eq!(r.text(), "You said: hello");
    let done = r.events().into_iter().find(|e| e["type"] == "done").unwrap();
    assert_eq!(done["sessionId"], "chat-1");
    // A second message on the same session works the same way.
    let (r, _) = simple(&mut agent, "think", Permission::Allow).await;
    assert_eq!(r.kinds(), ["reasoning", "text", "usage", "done"]);
}

#[tokio::test]
async fn a_tool_call_asks_nekko_and_runs_once_approved() {
    let mut agent = in_memory_agent().await;
    let (r, host) = simple(&mut agent, "tool", Permission::Allow).await;
    assert_eq!(r.exit, TurnExit::Completed);
    // One tool row, shown before the answer to the permission it asked for.
    assert_eq!(r.kinds(), ["text", "tool_call", "step", "tool_result", "text", "usage", "done"]);
    let call = r.events().into_iter().find(|e| e["type"] == "tool_call").unwrap()["call"].clone();
    assert_eq!((call["name"].clone(), call["executedBy"].clone()), (json!("bash"), json!("fake")));
    assert_eq!(call["input"]["command"], "rm -rf build");
    let asked = host.asked.lock().unwrap().clone();
    assert_eq!(asked.len(), 1);
    // The host got the call as Nekko shows it, to name in its approval.
    assert_eq!(asked[0]["_nekkoCall"]["id"], "call-1");
    let result = r.messages().into_iter().find(|m| m["role"] == "tool").unwrap();
    assert_eq!(result["toolResult"], json!({ "toolCallId": "call-1", "output": "removed" }));
}

#[tokio::test]
async fn a_refused_permission_marks_the_result_denied() {
    let mut agent = in_memory_agent().await;
    let (r, _) = simple(&mut agent, "tool", Permission::Reject).await;
    assert_eq!(r.exit, TurnExit::Completed);
    let result = r.messages().into_iter().find(|m| m["role"] == "tool").unwrap();
    assert_eq!(result["toolResult"]["isError"], true);
    assert_eq!(result["toolResult"]["denied"], true);
    assert!(r.text().contains("The command was refused."));
}

#[tokio::test]
async fn the_plan_comes_through_whole_each_time() {
    let mut agent = in_memory_agent().await;
    let (r, _) = simple(&mut agent, "plan", Permission::Allow).await;
    let plans: Vec<&Vec<Value>> =
        r.items.iter().filter_map(|i| if let Mapped::Plan(p) = i { Some(p) } else { None }).collect();
    assert_eq!(plans.len(), 2);
    assert_eq!(
        plans[1].iter().map(|s| s["status"].as_str().unwrap()).collect::<Vec<_>>(),
        ["done", "active", "pending"]
    );
}

#[tokio::test]
async fn stop_cancels_the_turn_and_the_app_stays_up() {
    let mut agent = in_memory_agent().await;
    let cancel = Cancel::default();
    let host = TestHost::new(Permission::Allow);
    let stopper = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        stopper.cancel();
    });
    let r = run(&mut agent, "slow", host.clone(), &cancel, &Steering::default()).await;
    assert_eq!(r.exit, TurnExit::Stopped);
    assert_eq!(r.kinds().last().map(String::as_str), Some("error"));
    assert_eq!(r.events().last().unwrap()["message"], "Stopped");
    // The call that never finished has a result saying so, and the partial reply is kept, cut off.
    let result = r.messages().into_iter().find(|m| m["role"] == "tool").unwrap();
    assert_eq!(result["toolResult"]["isError"], true);
    assert!(r.messages().iter().any(|m| m["role"] == "assistant" && m["interrupted"] == true));
    // The same app takes the next message.
    let (r, _) = simple(&mut agent, "hello", Permission::Allow).await;
    assert_eq!(r.exit, TurnExit::Completed);
}

#[tokio::test]
async fn stop_withdraws_a_permission_nobody_has_answered() {
    let mut agent = in_memory_agent().await;
    let cancel = Cancel::default();
    let host = TestHost::new(Permission::Wait);
    let stopper = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        stopper.cancel();
    });
    let r = run(&mut agent, "ask", host.clone(), &cancel, &Steering::default()).await;
    assert_eq!(r.exit, TurnExit::Stopped, "the app was told `cancelled` and ended the turn itself");
    // Dropping the waiting request is what withdraws its approval card.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(host.dropped.load(Ordering::SeqCst));
}

#[tokio::test]
async fn a_steering_message_cancels_and_is_sent_in_the_same_turn() {
    let mut agent = in_memory_agent().await;
    let steering = Steering::default();
    let host = TestHost::new(Permission::Allow);
    let push = steering.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        push.lock().unwrap().push(json!({ "id": "m2", "role": "user", "content": "hello" }));
    });
    let r = run(&mut agent, "slow", host, &Cancel::default(), &steering).await;
    assert_eq!(r.exit, TurnExit::Completed);
    assert!(r.events().iter().any(|e| e["type"] == "steered" && e["messageId"] == "m2"));
    assert!(r.text().contains("You said: hello"));
    assert_eq!(r.events().last().unwrap()["type"], "done");
    assert!(steering.lock().unwrap().is_empty());
}

#[tokio::test]
async fn an_app_that_ignores_cancel_is_ended_after_the_grace_period() {
    let mut agent = in_memory_agent().await;
    let cancel = Cancel::default();
    let stopper = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        stopper.cancel();
    });
    let r = run(&mut agent, "hang", TestHost::new(Permission::Allow), &cancel, &Steering::default()).await;
    assert_eq!(r.exit, TurnExit::Dead);
    assert_eq!(r.events().last().unwrap()["message"], "Stopped");
}

#[tokio::test]
async fn the_app_reads_and_writes_only_where_the_host_allows() {
    let mut agent = in_memory_agent().await;
    let host = TestHost::new(Permission::Allow);
    std::fs::create_dir_all(&host.root).unwrap();
    let inside = host.root.join("note.txt");
    std::fs::write(&inside, "inside text").unwrap();
    let (r, _) = simple_with(&mut agent, &format!("read {}", inside.display()), host.clone()).await;
    assert!(r.text().contains("Read: inside text"), "{}", r.text());
    let outside = std::env::temp_dir().join(format!("nekko-acp-outside-{}.txt", std::process::id()));
    std::fs::write(&outside, "secret").unwrap();
    let (r, _) = simple_with(&mut agent, &format!("read {}", outside.display()), host.clone()).await;
    assert!(r.text().contains("Refused: Outside this chat's folders."), "{}", r.text());
    let target = host.root.join("out").join("w.txt");
    let (r, _) = simple_with(&mut agent, &format!("write {} written", target.display()), host.clone()).await;
    assert!(r.text().contains("Wrote."), "{}", r.text());
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "written");
    let (r, _) = simple_with(&mut agent, &format!("write {} nope", outside.display()), host.clone()).await;
    assert!(r.text().contains("Refused"), "{}", r.text());
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "secret");
    let _ = std::fs::remove_file(&outside);
    let _ = std::fs::remove_dir_all(&host.root);
}

async fn simple_with(agent: &mut Agent, text: &str, host: Arc<TestHost>) -> (Run, Arc<TestHost>) {
    let r = run(agent, text, host.clone(), &Cancel::default(), &Steering::default()).await;
    (r, host)
}

#[tokio::test]
async fn terminal_requests_reach_the_host() {
    let mut agent = in_memory_agent().await;
    let (r, _) = simple(&mut agent, "term echo hi", Permission::Allow).await;
    assert!(r.text().contains("Exit 0: hi"), "{}", r.text());
}

// ---- A real child process ----

fn process_launch(extra_env: &[(&str, &str)]) -> Launch {
    let exe = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    let mut env: Vec<(String, Option<String>)> = vec![("NEKKO_ACP_FAKE".into(), Some("1".into()))];
    env.extend(extra_env.iter().map(|(k, v)| (k.to_string(), Some(v.to_string()))));
    Launch {
        command: vec![
            exe,
            "fake_agent_process".into(),
            "--exact".into(),
            "--nocapture".into(),
            "--test-threads=1".into(),
        ],
        cwd: std::env::temp_dir(),
        env,
    }
}

fn log_path(name: &str) -> std::path::PathBuf {
    let p = std::env::temp_dir().join(format!("nekko-acp-{name}-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&p);
    p
}

#[tokio::test]
async fn a_process_starts_reports_its_modes_and_resumes_its_session() {
    let log = log_path("resume");
    let env = [("FAKE_ACP_LOG", log.to_str().unwrap())];
    let mut agent = Agent::start("Fake", process_launch(&env), CAPS, None).await.expect("starts");
    assert_eq!(agent.started, Started::New);
    assert_eq!(agent.model_ids(), (vec!["fast".to_string(), "deep".to_string()], Some("fast".to_string())));
    assert_eq!(agent.modes.as_ref().unwrap()["currentModeId"], "build");
    let (r, _) = simple(&mut agent, "hello", Permission::Allow).await;
    assert_eq!(r.exit, TurnExit::Completed);
    agent.set_model("deep").await.expect("the fake takes it");
    assert_eq!(agent.model_ids().1.as_deref(), Some("deep"));
    let session = agent.session_id.clone();
    agent.kill();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!agent.alive(), "the process tree is gone");

    // The next message starts the app again and brings the session back.
    let mut again = Agent::start("Fake", process_launch(&env), CAPS, Some(&session)).await.expect("starts");
    assert_eq!(again.started, Started::Resumed);
    assert_eq!(again.session_id, session);
    // The replay a load sends is not part of this turn.
    let (r, _) = simple(&mut again, "hello", Permission::Allow).await;
    assert_eq!(r.text(), "You said: hello");
    let sent = std::fs::read_to_string(&log).unwrap();
    assert!(sent.contains("session/load"), "{sent}");
    // The app was told what Nekko offers.
    assert!(sent.contains("\"readTextFile\":true") && sent.contains("\"terminal\":true"), "{sent}");
    again.kill();
    let _ = std::fs::remove_file(&log);
}

#[tokio::test]
async fn an_app_that_cannot_load_sessions_starts_a_new_one() {
    let log = log_path("noload");
    let env = [("FAKE_ACP_LOG", log.to_str().unwrap()), ("FAKE_ACP_NO_LOAD", "1")];
    let mut agent = Agent::start("Fake", process_launch(&env), CAPS, Some("fake-1")).await.expect("starts");
    assert_eq!(agent.started, Started::New);
    assert!(!std::fs::read_to_string(&log).unwrap().contains("session/load"));
    agent.kill();
    let _ = std::fs::remove_file(&log);
}

#[tokio::test]
async fn a_session_the_app_no_longer_has_starts_a_new_one() {
    let mut agent = Agent::start("Fake", process_launch(&[]), CAPS, Some("gone-1")).await.expect("starts");
    assert_eq!(agent.started, Started::New);
    assert!(agent.session_id.starts_with("fake-"));
    agent.kill();
}

#[tokio::test]
async fn an_app_that_needs_a_sign_in_says_so_without_authenticating() {
    let log = log_path("auth");
    let env = [("FAKE_ACP_LOG", log.to_str().unwrap()), ("FAKE_ACP_AUTH", "1")];
    let err = Agent::start("Fake", process_launch(&env), CAPS, None).await.err().expect("refused");
    assert!(err.contains("Fake needs you to sign in"), "{err}");
    assert!(!std::fs::read_to_string(&log).unwrap().contains("authenticate"));
    let _ = std::fs::remove_file(&log);
}

#[tokio::test]
async fn sign_in_state_reads_the_apps_own_answer() {
    assert_eq!(nekko_acp::sign_in_state("Fake", process_launch(&[])).await, nekko_acp::SignIn::SignedIn);
    assert_eq!(
        nekko_acp::sign_in_state("Fake", process_launch(&[("FAKE_ACP_AUTH", "1")])).await,
        nekko_acp::SignIn::SignedOut
    );
    let missing = Launch { command: vec!["nekko-acp-no-such-app".into()], cwd: std::env::temp_dir(), env: Vec::new() };
    assert!(matches!(nekko_acp::sign_in_state("Fake", missing).await, nekko_acp::SignIn::Failed(_)));
}

#[tokio::test]
async fn a_missing_program_is_a_plain_message() {
    let launch = Launch { command: vec!["nekko-acp-no-such-app".into()], cwd: std::env::temp_dir(), env: Vec::new() };
    let err = Agent::start("Fake", launch, CAPS, None).await.err().expect("not found");
    assert!(err.contains("was not found on PATH"), "{err}");
}

#[tokio::test]
async fn an_app_that_exits_mid_turn_ends_the_turn_with_why() {
    let mut agent = Agent::start("Fake", process_launch(&[]), CAPS, None).await.expect("starts");
    let (r, _) = simple(&mut agent, "exit", Permission::Allow).await;
    assert_eq!(r.exit, TurnExit::Dead);
    let message = r.events().last().unwrap()["message"].as_str().unwrap().to_string();
    assert!(message.starts_with("Fake exited"), "{message}");
}
