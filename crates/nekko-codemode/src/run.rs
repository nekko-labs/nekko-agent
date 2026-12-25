//! `run_code`: the model's JavaScript in a QuickJS sandbox.
//!
//! The sandbox is a bare QuickJS context: no module loader, no `std`/`os`
//! modules, no `fetch`, no filesystem. The only way out is
//! `tools.<name>(input)`, which hands the call back to the host through
//! `call`; the host runs it as if the model had called the tool directly, so
//! approvals, guardrails, hooks and the chat's tool switches all still apply.
//! Calls run one at a time (each `await` blocks the script on the host), a
//! deadline and the turn's Stop interrupt the script, and memory, stack, the
//! number of calls and the size of what comes back are capped.
//!
//! `setTimeout` and `clearTimeout` are available. `setTimeout` registers a
//! timer and returns immediately; the host's execution loop sleeps until the
//! timer is due (capped at the deadline) and then fires its callback. Timers
//! that are still pending when the script returns are dropped. `setInterval`
//! is not available.

use rquickjs::{CatchResultExt, Context, Function, Runtime, Value as JsValue};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// What one run may use.
#[derive(Clone, Debug)]
pub struct Limits {
    pub timeout: Duration,
    pub memory_bytes: usize,
    pub stack_bytes: usize,
    pub max_calls: usize,
    /// UTF-16 code units of output (return value plus console) kept.
    pub max_output: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            // Tool calls are in this budget too: a script waiting on a slow
            // command is still running.
            timeout: Duration::from_secs(300),
            memory_bytes: 64 << 20,
            stack_bytes: 1 << 20,
            max_calls: 100,
            max_output: 40_000,
        }
    }
}

/// One tool call a run made.
#[derive(Clone, Debug, PartialEq)]
pub struct CallRecord {
    pub name: String,
    /// Estimated tokens of the call's input and of its result: what the model
    /// would have written and read had it made the call itself.
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub is_error: bool,
}

/// How a run ended.
#[derive(Clone, Debug)]
pub struct Outcome {
    /// What goes back to the model: the return value, then anything logged.
    pub output: String,
    pub is_error: bool,
    pub calls: Vec<CallRecord>,
}

/// The host's side of a tool call: `(name, input)` to `(output, is_error)`.
pub type Call = Box<dyn FnMut(&str, Value) -> (String, bool)>;

/// A registered timer entry on the Rust side.
struct TimerEntry {
    id: u32,
    due: Instant,
    cancelled: bool,
}

const PRELUDE: &str = r#"
(() => {
  const call = globalThis.__nekko_call;
  delete globalThis.__nekko_call;
  const reg = globalThis.__nekko_register_timer;
  delete globalThis.__nekko_register_timer;
  const cancel = globalThis.__nekko_cancel_timer;
  delete globalThis.__nekko_cancel_timer;
  const names = JSON.parse(globalThis.__nekko_names);
  delete globalThis.__nekko_names;
  const show = (v) => typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
  const logs = [];
  globalThis.__nekko_logs = logs;
  const log = (prefix) => (...a) => { logs.push(prefix + a.map(show).join(' ')); };
  globalThis.console = { log: log(''), info: log(''), debug: log(''), warn: log('warn: '), error: log('error: ') };
  const tools = {};
  for (const name of names) {
    tools[name] = async (input) => {
      const r = JSON.parse(call(name, JSON.stringify(input === undefined ? {} : input)));
      if (r.isError) {
        const e = new Error(r.output);
        e.name = 'ToolError';
        e.tool = name;
        e.output = r.output;
        const m = r.output.split('\n')[0].match(/exit(?:ed with| code)?\s+(\d+)/i);
        if (m) e.exitCode = parseInt(m[1], 10);
        throw e;
      }
      return r.output;
    };
  }
  globalThis.tools = Object.freeze(tools);
  // setTimeout / clearTimeout: registering is immediate; the host driver
  // sleeps between pending jobs and fires callbacks when they come due.
  // setInterval is not available.
  let __timer_id = 0;
  const __pending = new Map();
  // Called by the Rust driver to fire one timer by id.
  globalThis.__nekko_fire_timer = (id) => {
    const entry = __pending.get(id);
    if (entry) { __pending.delete(id); entry.fn(...entry.args); }
  };
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (typeof fn !== 'function') return 0;
    const id = ++__timer_id;
    __pending.set(id, { fn, args });
    const delay = typeof ms === 'number' && ms > 0 ? Math.trunc(ms) : 0;
    reg(id, delay);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    const n = Number(id) || 0;
    __pending.delete(n);
    cancel(n);
  };
})();
"#;

/// Run `code` (the body of an async function) with `tools` bound to `names`.
pub fn run(code: &str, names: &[String], limits: &Limits, cancelled: Box<dyn Fn() -> bool>, call: Call) -> Outcome {
    let calls: Rc<RefCell<Vec<CallRecord>>> = Rc::default();
    let result = execute(code, names, limits, cancelled, call, calls.clone());
    let calls = calls.take();
    let (output, is_error) = match result {
        Ok((value, logs)) => (join(value, &logs), false),
        Err((message, logs)) => (join(message, &logs), true),
    };
    Outcome { output: cap(&output, limits.max_output), is_error, calls }
}

fn join(main: String, logs: &[String]) -> String {
    if logs.is_empty() {
        return main;
    }
    format!("{main}\n\nconsole:\n{}", logs.join("\n"))
}

fn cap(s: &str, max: usize) -> String {
    if nekko_js::len16(s) <= max {
        return s.to_string();
    }
    format!("{}\n… (output cut at {max} characters; return less, or summarize in code)", nekko_js::slice16(s, max))
}

type Run = Result<(String, Vec<String>), (String, Vec<String>)>;

fn execute(
    code: &str,
    names: &[String],
    limits: &Limits,
    cancelled: Box<dyn Fn() -> bool>,
    call: Call,
    records: Rc<RefCell<Vec<CallRecord>>>,
) -> Run {
    let fail = |m: String| Err((m, Vec::new()));
    let rt = Runtime::new().map_err(|e| (format!("Could not start the sandbox: {e}"), Vec::new()))?;
    rt.set_memory_limit(limits.memory_bytes);
    rt.set_max_stack_size(limits.stack_bytes);
    let deadline = Instant::now() + limits.timeout;
    let ctx = match Context::full(&rt) {
        Ok(c) => c,
        Err(e) => return fail(format!("Could not start the sandbox: {e}")),
    };
    let call = Rc::new(RefCell::new(call));
    let max_calls = limits.max_calls;
    // Timer queue: registered from JS (via __nekko_register_timer) and read
    // by the execution loop below to know when to sleep and fire callbacks.
    let timers: Rc<RefCell<Vec<TimerEntry>>> = Rc::default();
    let setup = ctx.with(|ctx| -> rquickjs::Result<()> {
        let globals = ctx.globals();
        let (records, call) = (records.clone(), call.clone());
        let host = Function::new(ctx.clone(), move |name: String, input: String| -> String {
            if records.borrow().len() >= max_calls {
                return json!({ "output": format!("This run already made {max_calls} tool calls, the most one run may make. Return what you have."), "isError": true }).to_string();
            }
            let parsed: Value = serde_json::from_str(&input).unwrap_or(json!({}));
            let (output, is_error) = (call.borrow_mut())(&name, parsed);
            records.borrow_mut().push(CallRecord {
                input_tokens: crate::tokens(&name) + crate::tokens(&input),
                output_tokens: crate::tokens(&output),
                name,
                is_error,
            });
            json!({ "output": output, "isError": is_error }).to_string()
        })?;
        globals.set("__nekko_call", host)?;
        // __nekko_register_timer(id, delay_ms): store a timer entry in the
        // Rust-side queue; the execution loop picks it up when pending JS jobs
        // are exhausted and the main promise is still pending.
        let timers_reg = timers.clone();
        let reg_fn = Function::new(ctx.clone(), move |id: u32, delay_ms: f64| {
            let delay = if delay_ms > 0.0 {
                Duration::from_millis(delay_ms.min(300_000.0) as u64)
            } else {
                Duration::ZERO
            };
            timers_reg.borrow_mut().push(TimerEntry { id, due: Instant::now() + delay, cancelled: false });
        })?;
        globals.set("__nekko_register_timer", reg_fn)?;
        // __nekko_cancel_timer(id): mark the timer as cancelled so the loop
        // skips it without sleeping.
        let timers_cancel = timers.clone();
        let cancel_fn = Function::new(ctx.clone(), move |id: u32| {
            if let Some(t) = timers_cancel.borrow_mut().iter_mut().find(|t| t.id == id) {
                t.cancelled = true;
            }
        })?;
        globals.set("__nekko_cancel_timer", cancel_fn)?;
        globals.set("__nekko_names", Value::from(names.to_vec()).to_string())?;
        ctx.eval::<(), _>(PRELUDE)
    });
    if let Err(e) = setup {
        return fail(format!("Could not start the sandbox: {e}"));
    }
    // Armed once the prelude has run, so only the model's code is cut short.
    // `cancelled` is behind Rc so both the interrupt handler (fires during JS
    // ticks) and the sleep loop (fires between JS calls, while Rust sleeps
    // waiting for a timer) can reach it.
    let cancelled = Rc::new(cancelled);
    let cancelled_ih = cancelled.clone();
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline || cancelled_ih.as_ref()())));
    let out = ctx.with(|ctx| -> Run {
        // The model's code is an async function body: `return` is its result.
        let wrapped = format!(
            "(async () => {{\n{code}\n}})().then((v) => v === undefined ? '(no return value)' : typeof v === 'string' ? v : JSON.stringify(v, null, 2))"
        );
        let p = match ctx.eval::<rquickjs::Promise, _>(wrapped.as_bytes()).catch(&ctx) {
            Ok(p) => p,
            Err(e) => {
                let logged = ctx.globals().get::<_, Vec<String>>("__nekko_logs").unwrap_or_default();
                return Err((e.to_string(), logged));
            }
        };
        // Execution loop: drain pending JS jobs, then fire the next due timer
        // if the main promise is still pending.  The interrupt handler fires
        // during JS execution when the deadline or Stop are reached.
        let settled: Result<String, String> = 'outer: loop {
            // Drain all pending microtasks (tool-call continuations, promise
            // resolutions, timer callbacks).
            // Each error is one job that threw: drop it and run the rest.
            while ctx.drain_jobs().is_err() {}
            // Check if the main promise settled.
            if let Some(result) = p.result::<JsValue>() {
                break 'outer result.catch(&ctx).map_err(|e| e.to_string()).map(|v| {
                    v.as_string().and_then(|s| s.to_string().ok()).unwrap_or_else(|| "(no return value)".into())
                });
            }
            // Not settled.  Find the earliest non-cancelled pending timer.
            let next = {
                let mut borrow = timers.borrow_mut();
                borrow.retain(|t| !t.cancelled);
                borrow.iter().min_by_key(|t| t.due).map(|t| (t.id, t.due))
            };
            match next {
                None => {
                    // No pending jobs and no timers; the promise will never settle.
                    break 'outer Err("Promise never settled: no pending jobs or timers.".into());
                }
                Some((id, due)) => {
                    // Sleep until the timer is due, capped at the deadline.
                    // The interrupt handler fires on the next JS tick after we
                    // return from Rust, so a deadline overshoot is at most one
                    // tick.
                    let end = due.min(deadline);
                    loop {
                        let now = Instant::now();
                        if now >= end {
                            break;
                        }
                        // Check Stop on every sleep chunk so the user is not
                        // stuck waiting until a long timer fires.
                        if cancelled.as_ref()() {
                            break 'outer Err("interrupted: stopped by user".into());
                        }
                        std::thread::sleep((end - now).min(Duration::from_millis(10)));
                    }
                    // If the sleep ended because the deadline arrived before the
                    // timer was due, stop the run rather than firing the callback.
                    if Instant::now() >= deadline {
                        break 'outer Err(format!(
                            "Stopped: the code ran past its {}s limit.",
                            limits.timeout.as_secs()
                        ));
                    }
                    // Remove the timer from the queue before firing (the callback
                    // may register new timers; borrow must not be held across JS).
                    timers.borrow_mut().retain(|t| t.id != id || t.cancelled);
                    // Fire the callback via the JS helper.  If the callback
                    // throws, append the message to __nekko_logs so the model
                    // sees it, then continue (a rejecter callback will show up
                    // when the pending jobs are drained).
                    if let Ok(fire) = ctx.globals().get::<_, Function<'_>>("__nekko_fire_timer")
                        && let Err(e) = fire.call::<(u32,), ()>((id,)).catch(&ctx)
                    {
                        let msg = format!("Uncaught in setTimeout callback: {e}");
                        let encoded = serde_json::to_string(&msg).unwrap_or_else(|_| "\"(timer error)\"".into());
                        let _ = ctx.eval::<(), _>(
                            format!("globalThis.__nekko_logs.push({encoded});").as_bytes(),
                        );
                    }
                }
            }
        };
        let logged = ctx.globals().get::<_, Vec<String>>("__nekko_logs").unwrap_or_default();
        match settled {
            Ok(v) => Ok((v, logged)),
            Err(e) => Err((e, logged)),
        }
    });
    match out {
        Err((message, logs)) => {
            let message = if Instant::now() >= deadline {
                format!("Stopped: the code ran past its {}s limit.", limits.timeout.as_secs())
            } else if message.contains("interrupted") {
                "Stopped.".to_string()
            } else if message.contains("out of memory") {
                format!("Stopped: the code used more than {} MB.", limits.memory_bytes >> 20)
            } else if message.starts_with("Error") || message.contains("Error:") {
                message.trim_end().to_string()
            } else {
                format!("Error: {}", message.trim_end())
            };
            Err((message, logs))
        }
        ok => ok,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    fn host(log: Rc<RefCell<Vec<(String, Value)>>>) -> Call {
        Box::new(move |name, input| {
            log.borrow_mut().push((name.to_string(), input.clone()));
            match name {
                "list" => ("a.ts\nb.ts\nc.md".into(), false),
                "read" => (format!("contents of {}", input["path"].as_str().unwrap_or("?")), false),
                _ => ("no such thing".into(), true),
            }
        })
    }

    fn go(code: &str, limits: Limits) -> (Outcome, Vec<(String, Value)>) {
        let log: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let out = run(code, &names(&["list", "read", "boom"]), &limits, Box::new(|| false), host(log.clone()));
        let calls = log.take();
        (out, calls)
    }

    #[test]
    fn loops_over_calls_and_returns_only_the_result() {
        let (out, calls) = go(
            "const files = (await tools.list({})).split('\\n').filter((f) => f.endsWith('.ts'));\n\
             const bodies = [];\n\
             for (const path of files) bodies.push(await tools.read({ path }));\n\
             return { count: bodies.length, first: bodies[0] };",
            Limits::default(),
        );
        assert!(!out.is_error, "{}", out.output);
        assert_eq!(out.output, "{\n  \"count\": 2,\n  \"first\": \"contents of a.ts\"\n}");
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[1], ("read".to_string(), json!({ "path": "a.ts" })));
        assert_eq!(out.calls.len(), 3);
        assert!(out.calls.iter().all(|c| c.output_tokens > 0 && !c.is_error));
    }

    #[test]
    fn a_tool_error_throws_and_can_be_caught() {
        let (out, _) =
            go("try { await tools.boom(); } catch (e) { return `${e.name}: ${e.message}`; }", Limits::default());
        assert_eq!(out.output, "ToolError: no such thing");
        let (out, _) = go("await tools.boom();", Limits::default());
        assert!(out.is_error);
        assert!(out.output.contains("no such thing"), "{}", out.output);
    }

    #[test]
    fn console_output_follows_the_result() {
        let (out, _) = go("console.log('looked at', 3, { a: 1 }); return 'done';", Limits::default());
        assert_eq!(out.output, "done\n\nconsole:\nlooked at 3 {\"a\":1}");
        let (out, _) = go("console.log('only logs');", Limits::default());
        assert_eq!(out.output, "(no return value)\n\nconsole:\nonly logs");
    }

    #[test]
    fn nothing_but_tools_is_reachable() {
        let (out, _) = go(
            "return [typeof fetch, typeof require, typeof process, typeof std, typeof os, typeof setTimeout, typeof __nekko_call].join(',');",
            Limits::default(),
        );
        // setTimeout is now available; the internal host bridge is still hidden.
        assert_eq!(out.output, "undefined,undefined,undefined,undefined,undefined,function,undefined");
        // clearTimeout is available; timer registration FFI is hidden after prelude.
        let (out, _) = go(
            "return [typeof clearTimeout, typeof __nekko_register_timer, typeof __nekko_cancel_timer].join(',');",
            Limits::default(),
        );
        assert_eq!(out.output, "function,undefined,undefined");
        let (out, _) = go("tools.list = 1;", Limits::default());
        assert!(out.output.contains("read-only"), "{}", out.output);
    }

    #[test]
    fn set_timeout_sleeps_and_calls_back() {
        let started = Instant::now();
        // The common pattern: await a promise that resolves after a delay.
        let (out, _) = go("await new Promise((r) => setTimeout(r, 50)); return 'waited';", Limits::default());
        assert!(!out.is_error, "{}", out.output);
        assert_eq!(out.output, "waited");
        assert!(started.elapsed() >= Duration::from_millis(40), "sleep was skipped");

        // setTimeout returns immediately; the callback does not run until the
        // script is waiting (e.g., at an await).  "return x" settles the main
        // promise before any timer loop iteration, so x is still 0.
        let (out, _) = go("let x = 0; setTimeout(() => { x = 1; }, 0); return x;", Limits::default());
        assert_eq!(out.output, "0", "callback must not run before return");

        // clearTimeout cancels a future timer so it never fires.
        let (out, _) = go(
            "let fired = false; const id = setTimeout(() => { fired = true; }, 50); clearTimeout(id); return fired;",
            Limits::default(),
        );
        assert!(!out.is_error, "{}", out.output);
        assert_eq!(out.output, "false", "clearTimeout must prevent the callback");
    }

    #[test]
    fn set_timeout_guard_pattern_does_not_wait() {
        // A guard timer that would fire after 5 s is cancelled once the tool
        // call returns, so the script completes without sleeping.
        let started = Instant::now();
        let (out, _) = go(
            "const t = setTimeout(() => { throw new Error('timed out'); }, 5000); \
             const r = await tools.list(); \
             clearTimeout(t); \
             return r;",
            Limits::default(),
        );
        assert!(!out.is_error, "{}", out.output);
        assert!(out.output.contains("a.ts"), "{}", out.output);
        assert!(started.elapsed() < Duration::from_millis(500), "guard should not wait for the 5 s timer");
    }

    #[test]
    fn set_timeout_fires_in_due_order() {
        let (out, _) = go(
            "const order = []; \
             await new Promise((r) => { \
               setTimeout(() => { order.push(1); }, 50); \
               setTimeout(() => { order.push(2); r(); }, 100); \
             }); \
             return order.join(',');",
            Limits::default(),
        );
        assert!(!out.is_error, "{}", out.output);
        assert_eq!(out.output, "1,2");
    }

    #[test]
    fn set_timeout_is_bounded_by_the_deadline() {
        let limits = Limits { timeout: Duration::from_millis(100), ..Limits::default() };
        let started = Instant::now();
        // A 10-second await is capped at the 100 ms deadline.
        let (out, _) = go("await new Promise((r) => setTimeout(r, 10000));", limits);
        assert!(out.is_error, "{}", out.output);
        assert!(out.output.contains("limit"), "{}", out.output);
        assert!(started.elapsed() < Duration::from_secs(5), "deadline was not respected");
    }

    #[test]
    fn tool_error_exposes_output_and_exit_code() {
        // .output mirrors .message; .tool is set; no .exitCode when absent.
        let (out, _) = go(
            "try { await tools.boom(); } catch (e) { return JSON.stringify({ name: e.name, tool: e.tool, output: e.output, hasCode: 'exitCode' in e }); }",
            Limits::default(),
        );
        assert!(!out.is_error, "{}", out.output);
        let v: Value = serde_json::from_str(&out.output).unwrap();
        assert_eq!(v["name"], "ToolError");
        assert_eq!(v["tool"], "boom");
        assert_eq!(v["output"], "no such thing");
        assert_eq!(v["hasCode"], false);

        // A host returning the new bash format exposes .exitCode from line 1.
        // "Command failed (exit code N): <cmd>" is on the first line;
        // text that mentions "exit code" in stdout/stderr does not count.
        let exit_host: Call = Box::new(|_, _| {
            ("Command failed (exit code 1): git grep pattern\nshowing exit code 99 in stdout".into(), true)
        });
        let out = run(
            "try { await tools.bash({ command: 'x' }); } catch (e) { return JSON.stringify({ exitCode: e.exitCode, output: e.output }); }",
            &["bash".to_string()],
            &Limits::default(),
            Box::new(|| false),
            exit_host,
        );
        assert!(!out.is_error, "{}", out.output);
        let v: Value = serde_json::from_str(&out.output).unwrap();
        // Only the exit code from line 1 (1), not the 99 in line 2.
        assert_eq!(v["exitCode"], 1);
        assert!(v["output"].as_str().unwrap().contains("Command failed (exit code 1)"), "{}", v["output"]);

        // Text mentioning "exit code" only in stdout (not line 1) gives no .exitCode.
        let no_code_host: Call = Box::new(|_, _| ("Command failed: grep\nshowing exit code 2 in stdout".into(), true));
        let out = run(
            "try { await tools.bash({ command: 'x' }); } catch (e) { return JSON.stringify({ hasCode: 'exitCode' in e }); }",
            &["bash".to_string()],
            &Limits::default(),
            Box::new(|| false),
            no_code_host,
        );
        assert!(!out.is_error, "{}", out.output);
        let v: Value = serde_json::from_str(&out.output).unwrap();
        assert_eq!(v["hasCode"], false, "exit code from stdout should not be picked up");
    }

    #[test]
    fn a_runaway_loop_is_stopped() {
        let limits = Limits { timeout: Duration::from_millis(200), ..Limits::default() };
        let started = Instant::now();
        let (out, _) = go("while (true) {}", limits);
        assert!(out.is_error);
        assert!(out.output.contains("limit"), "{}", out.output);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn stop_interrupts_the_script() {
        let out =
            run("while (true) {}", &[], &Limits::default(), Box::new(|| true), Box::new(|_, _| (String::new(), false)));
        assert!(out.is_error);
        assert_eq!(out.output, "Stopped.");
    }

    #[test]
    fn stop_during_timer_sleep_honours_stop() {
        // Stop must be respected even when the execution loop is sleeping
        // in Rust waiting for a timer, not inside a JS tick.
        let stop_at = Instant::now() + Duration::from_millis(100);
        let started = Instant::now();
        let out = run(
            "await new Promise((r) => setTimeout(r, 10000));",
            &[],
            &Limits::default(),
            Box::new(move || Instant::now() >= stop_at),
            Box::new(|_, _| (String::new(), false)),
        );
        assert!(out.is_error, "{}", out.output);
        assert_eq!(out.output, "Stopped.", "expected Stopped., got: {}", out.output);
        assert!(started.elapsed() < Duration::from_secs(1), "stop was not honoured promptly");
    }

    #[test]
    fn timer_callback_exception_is_logged() {
        // A callback that throws does not abort the script.  The error
        // appears in the console lines returned to the model.
        let (out, _) = go(
            "setTimeout(() => { throw new Error('boom from timer'); }, 0); \
             await new Promise((r) => setTimeout(r, 50)); \
             return 'done';",
            Limits::default(),
        );
        assert!(!out.is_error, "{}", out.output);
        assert!(out.output.starts_with("done"), "{}", out.output);
        assert!(out.output.contains("Uncaught in setTimeout callback"), "{}", out.output);
        assert!(out.output.contains("boom from timer"), "{}", out.output);
    }

    #[test]
    fn memory_and_call_counts_are_capped() {
        let limits = Limits { memory_bytes: 8 << 20, ..Limits::default() };
        let (out, _) = go("const a = []; while (true) a.push('x'.repeat(1 << 16));", limits);
        assert!(out.is_error);
        let limits = Limits { max_calls: 2, ..Limits::default() };
        let (out, calls) = go("for (let i = 0; i < 5; i++) await tools.list(); return 'x';", limits);
        assert!(out.is_error);
        assert!(out.output.contains("2 tool calls"), "{}", out.output);
        assert_eq!(calls.len(), 2);
    }

    #[test]
    fn a_syntax_error_says_so() {
        let (out, _) = go("const x: number = 1; return x;", Limits::default());
        assert!(out.is_error);
        assert!(out.output.starts_with("Error:"), "{}", out.output);
    }

    #[test]
    fn long_output_is_cut() {
        let limits = Limits { max_output: 100, ..Limits::default() };
        let (out, _) = go("return 'y'.repeat(500);", limits);
        assert!(out.output.starts_with(&"y".repeat(100)));
        assert!(out.output.contains("output cut at 100"));
    }
}
