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

use rquickjs::{
    CatchResultExt, CaughtError, Context, Ctx, Error, FromJs, Function, Promise, Runtime, Value as JsValue, qjs,
};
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

/// Most characters of tool output shown for a script that returned nothing.
const UNRETURNED_MAX: usize = 8_000;

const NO_RETURN: &str = "(no return value)";

// Keep these in step with the definitions in nekko-tools/src/spec.rs.
pub(super) fn input_example(name: &str) -> Option<&'static str> {
    Some(match name {
        "read_file" => "await tools.read_file({ path: 'notes.txt' })",
        "write_file" => "await tools.write_file({ path: 'notes.txt', content: 'hello' })",
        "bash" => "await tools.bash({ command: 'echo ok' })",
        _ => return None,
    })
}

/// Example calls for the tools this chat has, each in backticks.
pub(super) fn examples(tools: &[Value]) -> String {
    let calls = ["read_file", "write_file", "bash"].into_iter().filter(|n| tools.iter().any(|t| crate::name(t) == *n));
    calls.filter_map(input_example).map(|e| format!("`{e}`")).collect::<Vec<_>>().join(", ")
}

/// Whether `value` fits a field's plain JSON Schema `type`. A field that does
/// not say one type fits nothing: only an unambiguous argument is placed.
fn fits(schema: &Value, value: &Value) -> bool {
    match schema.get("type").and_then(Value::as_str) {
        Some("string") => value.is_string(),
        Some("number") => value.is_number(),
        Some("integer") => value.is_i64() || value.is_u64(),
        Some("boolean") => value.is_boolean(),
        Some("array") => value.is_array(),
        Some("object") => value.is_object(),
        _ => false,
    }
}

/// The named fields of a script's call. Models also write the ordinary
/// JavaScript forms, `read_file(path)`, `write_file({ path }, content)` and
/// `grep(pattern, { path })`: plain arguments fill the tool's required fields
/// in order. Anything that does not fit is refused, never dropped or guessed.
fn tool_input(tool: &Value, args: Option<&str>) -> Result<Value, String> {
    let name = crate::name(tool);
    let schema = tool.get("parameters").or_else(|| tool.get("input_schema")).unwrap_or(&Value::Null);
    let invalid = |reason: &str| {
        let example = input_example(name).map_or_else(|| crate::decl::signature(tool), str::to_string);
        format!("Invalid input for {}: {reason} Use `{example}`.", crate::decl::accessor(name))
    };
    let Some(Value::Array(args)) = args.and_then(|a| serde_json::from_str(a).ok()) else {
        return Err(invalid("pass a JSON-serializable object with named fields."));
    };
    let mut input = serde_json::Map::new();
    let mut plain = args;
    if plain.first().is_some_and(Value::is_object)
        && let Value::Object(first) = plain.remove(0)
    {
        input = first;
    }
    let required = crate::decl::required(schema);
    let mut open = required.iter().filter(|f| !input.contains_key(**f)).copied().collect::<Vec<_>>().into_iter();
    let count = plain.len();
    for (i, value) in plain.into_iter().enumerate() {
        match (open.next(), value) {
            (Some(field), value) if fits(&schema["properties"][field], &value) => {
                input.insert(field.to_string(), value);
            }
            // The last argument can be an object of further fields.
            (_, Value::Object(more)) if i + 1 == count && !more.keys().any(|k| input.contains_key(k)) => {
                input.extend(more);
            }
            _ => return Err(invalid("the arguments do not match its fields; pass one object with named fields.")),
        }
    }
    // The built-ins must not reach the host with a missing or coerced field.
    if crate::CORE.contains(&name) {
        for field in required {
            let kind = &schema["properties"][field];
            if !input.get(field).is_some_and(|v| fits(kind, v)) {
                let ty = kind["type"].as_str().unwrap_or("value");
                return Err(invalid(&format!("`{field}` is required and must be of type {ty}.")));
            }
        }
    }
    Ok(Value::Object(input))
}

const PRELUDE: &str = r#"
(() => {
  const call = globalThis.__nekko_call;
  delete globalThis.__nekko_call;
  const reg = globalThis.__nekko_register_timer;
  delete globalThis.__nekko_register_timer;
  const cancel = globalThis.__nekko_cancel_timer;
  delete globalThis.__nekko_cancel_timer;
  const { parse, stringify } = JSON;
  const names = parse(globalThis.__nekko_names);
  delete globalThis.__nekko_names;
  const show = (v) => typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
  const logs = [];
  globalThis.__nekko_logs = logs;
  const log = (prefix) => (...a) => { logs.push(prefix + a.map(show).join(' ')); };
  globalThis.console = { log: log(''), info: log(''), debug: log(''), warn: log('warn: '), error: log('error: ') };
  const tools = {};
  for (const name of names) {
    tools[name] = async (...args) => {
      while (args.length && args[args.length - 1] === undefined) args.pop();
      let encoded;
      try { encoded = stringify(args); } catch { /* Report invalid input at the bridge. */ }
      const r = parse(call(name, encoded));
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
  // Lower to the ordinary checked tool BEFORE approval, hooks and execution.
  if (tools.bash && !tools.exec) tools.exec = async ({program, args = [], cwd}) => {
    if (typeof program !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(program) || !Array.isArray(args))
      throw new Error('Use a simple executable name and an array of string arguments.');
    const quote = a => {
      if (typeof a !== 'string' || /[\x00-\x1f"$%!`\\^]/.test(a))
        throw new Error('Unsupported argument: use forward slashes and a script file for complex expressions.');
      return /^[a-zA-Z0-9_./:=+-]+$/.test(a) ? a : '"' + a + '"';
    };
    const command = [program, ...args.map(quote)].join(' ');
    const output = await tools.bash({command, cwd, argv:[program,...args], splitOutput:true});
    try {
      const result = parse(output);
      if (typeof result.stdout === 'string' && typeof result.stderr === 'string') return result;
    } catch {}
    throw new Error('Incomplete or unsupported structured output. Read any saved result instead. ' + output);
  };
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

/// Run `code` (the body of an async function) with `tools` bound to `specs`.
pub fn run(code: &str, specs: &[Value], limits: &Limits, cancelled: Box<dyn Fn() -> bool>, mut call: Call) -> Outcome {
    run_with_notes(code, specs, limits, cancelled, move |name, input| {
        let (output, is_error) = call(name, input);
        (output, is_error, String::new())
    })
}

/// Host notes go to the model, not into the tool payload read by the script.
pub fn run_with_notes(
    code: &str,
    specs: &[Value],
    limits: &Limits,
    cancelled: Box<dyn Fn() -> bool>,
    mut call: impl FnMut(&str, Value) -> (String, bool, String) + 'static,
) -> Outcome {
    let calls: Rc<RefCell<Vec<CallRecord>>> = Rc::default();
    // What the calls gave back, kept only as far as it could be shown.
    let seen: Rc<RefCell<String>> = Rc::default();
    let kept = seen.clone();
    let notes: Rc<RefCell<String>> = Rc::default();
    let kept_notes = notes.clone();
    let max_output = limits.max_output;
    let call: Call = Box::new(move |name, input| {
        let (output, is_error, note) = call(name, input);
        if !note.is_empty() {
            let mut notes = kept_notes.borrow_mut();
            let remaining = max_output.saturating_add(1).saturating_sub(nekko_js::len16(&notes));
            if remaining > 0 {
                notes.push_str(&nekko_js::slice16(&format!("\n\n{note}"), remaining));
            }
        }
        let mut kept = kept.borrow_mut();
        if nekko_js::len16(&kept) <= UNRETURNED_MAX {
            let failed = if is_error { " failed" } else { "" };
            kept.push_str(&format!("\n\n{name}{failed}:\n{}", nekko_js::slice16(&output, UNRETURNED_MAX + 1)));
        }
        (output, is_error)
    });
    let result = execute(code, specs, limits, cancelled, call, calls.clone());
    let calls = calls.take();
    let (mut output, is_error) = match result {
        // A model that forgot `return` would otherwise repeat the same calls.
        Ok((value, logs)) if value == NO_RETURN && logs.is_empty() && !calls.is_empty() => {
            (format!("{NO_RETURN} What the tools gave back:{}", cap(&seen.borrow(), UNRETURNED_MAX)), false)
        }
        Ok((value, logs)) => (join(value, &logs), false),
        Err((message, logs)) => (join(message, &logs), true),
    };
    output.push_str(&notes.borrow());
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

const BODY_HINT: &str = "Use only a plain JavaScript async function body in `code`: no Markdown fences, TypeScript types, or imports. Use `await` and `return` directly.";

const REPAIR_REQUEST: &str = "No code or tools ran. On your next step, send a new `run_code({ code })` call with the corrected script; do not resend the unchanged code.";

fn syntax_diagnostic(error: &CaughtError<'_>) -> Option<String> {
    let CaughtError::Exception(exception) = error else { return None };
    // Only called for compile-only errors, before the script can spoof an exception.
    if exception.as_object().get::<_, String>("name").ok().as_deref() != Some("SyntaxError") {
        return None;
    }
    let message = exception.message().unwrap_or_else(|| "Invalid JavaScript".into());
    let hint = match message.to_ascii_lowercase().as_str() {
        "unexpected token ')'" | "unexpected token in expression: ')'" => {
            " Check for an extra `)` or a missing expression before it."
        }
        "unexpected token ':'" | "unexpected token in expression: ':'" => {
            " Remove TypeScript type annotations; named tool arguments go inside one object, as in `await tools.some_tool({ field: value })`."
        }
        _ => "",
    };
    // QuickJS reports a synthetic filename and location. Subtract the wrapper's
    // opening line; never echo a source line or the full exception stack.
    let location = exception.stack().and_then(|stack| {
        let frame = stack.lines().next()?.trim().strip_prefix("at eval_script:")?;
        let (line, _) = frame.split_once(':')?;
        let line = line.parse::<usize>().ok()?.checked_sub(1)?;
        (line > 0).then(|| format!("\nCheck near line {line} of `code`."))
    });
    // A parser diagnostic can itself quote a fragment of the model's source.
    let mut chars = message.chars();
    let mut detail: String = chars
        .by_ref()
        .take(160)
        .map(|c| if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') { ' ' } else { c })
        .collect();
    if chars.next().is_some() {
        detail.push('…');
    }
    Some(format!(
        "Error: JavaScript syntax error: {}{hint}{}\n\n{REPAIR_REQUEST} {BODY_HINT}",
        detail.trim_end(),
        location.as_deref().unwrap_or_default(),
    ))
}

/// Why `source` is not a JavaScript module or script, compiled but never run.
pub fn syntax_error(source: &str) -> Option<String> {
    let rt = Runtime::new().ok()?;
    rt.set_memory_limit(64 * 1024 * 1024);
    rt.set_max_stack_size(512 * 1024);
    let ctx = Context::full(&rt).ok()?;
    ctx.with(|ctx| match rquickjs::Module::declare(ctx.clone(), "file", source).catch(&ctx) {
        Ok(_) => None,
        Err(CaughtError::Exception(e)) => {
            let line = e
                .stack()
                .and_then(|s| s.lines().next()?.rsplit("file:").next()?.split(':').next()?.trim().parse::<u32>().ok());
            let at = line.map(|n| format!(" (line {n})")).unwrap_or_default();
            Some(format!("{}{at}", e.message().unwrap_or_else(|| "invalid JavaScript".into())))
        }
        Err(_) => None,
    })
}

// A compile failure is distinct from an exception thrown while starting or
// awaiting the script. Only the former is safe to report as unexecuted.
enum BodyError {
    Syntax(String),
    Other(String),
}

fn eval_body<'js>(ctx: &Ctx<'js>, mut source: String, examples: &str) -> Result<Promise<'js>, BodyError> {
    // rquickjs's safe eval API combines these steps. Keep its strict, global
    // eval semantics, but use QuickJS's compile-only flag to separate them.
    let len = source.len();
    source.push('\0');
    let raw = ctx.as_raw().as_ptr();
    // SAFETY: Context::with holds the runtime lock. The source is NUL-terminated,
    // with len excluding that terminator, and the filename is a static C string.
    let compiled = unsafe {
        qjs::JS_Eval(
            raw,
            source.as_ptr().cast(),
            len as _,
            c"eval_script".as_ptr(),
            (qjs::JS_EVAL_TYPE_GLOBAL | qjs::JS_EVAL_FLAG_STRICT | qjs::JS_EVAL_FLAG_COMPILE_ONLY) as _,
        )
    };
    if unsafe { qjs::JS_IsException(compiled) } {
        let error = CaughtError::from_error(ctx, Error::Exception);
        return Err(match syntax_diagnostic(&error) {
            Some(diagnostic) => BodyError::Syntax(diagnostic),
            None => BodyError::Other(error.to_string()),
        });
    }
    // SAFETY: This is owned bytecode from the same live context. JS_EvalFunction
    // consumes it, including when execution throws.
    let value = unsafe { qjs::JS_EvalFunction(raw, compiled) };
    if unsafe { qjs::JS_IsException(value) } {
        return Err(BodyError::Other(script_error(CaughtError::from_error(ctx, Error::Exception), examples)));
    }
    // SAFETY: The non-exception result is owned and belongs to this context.
    let value = unsafe { JsValue::from_raw(ctx.clone(), value) };
    Promise::from_js(ctx, value).catch(ctx).map_err(|error| BodyError::Other(script_error(error, examples)))
}

/// What to say to a script that is a shell command: the first word names a
/// common program and nothing in the script calls a tool.
fn shell_hint(code: &str, specs: &[Value]) -> Option<&'static str> {
    let first = code.split_whitespace().next()?;
    let program = matches!(
        first,
        "ls" | "cat"
            | "cd"
            | "bash"
            | "sh"
            | "node"
            | "npm"
            | "npx"
            | "python"
            | "python3"
            | "git"
            | "grep"
            | "rg"
            | "find"
            | "sed"
            | "awk"
            | "head"
            | "tail"
            | "echo"
            | "mkdir"
            | "cp"
            | "mv"
            | "rm"
            | "touch"
            | "pwd"
    );
    (program && !code.contains("tools.") && specs.iter().any(|t| crate::name(t) == "bash")).then_some(
        "This looks like a shell command. Shell commands run through the bash tool: `return await tools.bash({ command: 'ls -l' })`.",
    )
}

fn script_error(error: CaughtError<'_>, examples: &str) -> String {
    let hint = if let CaughtError::Exception(e) = &error {
        match e.as_object().get::<_, String>("name").as_deref() {
            Ok("ReferenceError")
                if e.message().is_some_and(|m| {
                    m.strip_suffix(" is not defined").is_some_and(|name| {
                        matches!(
                            name,
                            "require"
                                | "process"
                                | "module"
                                | "exports"
                                | "__dirname"
                                | "__filename"
                                | "Buffer"
                                | "fetch"
                        )
                    })
                }) =>
            {
                let calls = if examples.is_empty() {
                    "Use `search_tools` and `await tools.<name>({ ... })` for enabled tools.".to_string()
                } else {
                    format!(
                        "Files and commands go through the tools instead: {examples}. `search_tools` finds the rest."
                    )
                };
                Some(format!(
                    "This is a QuickJS sandbox, not Node.js or a browser. There are no modules (including `require('fs')`), filesystem, or network APIs. {calls}",
                ))
            }
            _ => None,
        }
    } else {
        None
    };
    match hint {
        Some(hint) => format!("{}\n\n{hint}", error.to_string().trim_end()),
        None => error.to_string(),
    }
}

fn execute(
    code: &str,
    specs: &[Value],
    limits: &Limits,
    cancelled: Box<dyn Fn() -> bool>,
    call: Call,
    records: Rc<RefCell<Vec<CallRecord>>>,
) -> Run {
    let fail = |m: String| Err((m, Vec::new()));
    if cancelled() {
        return fail("Stopped.".into());
    }
    // QuickJS can parse backtick fences as tagged templates, not a syntax
    // error. Reject this wrapper explicitly; do not strip it and run the body.
    if code.trim_start().starts_with("```") {
        return fail(format!("Error: `code` starts with a Markdown fence.\n\n{REPAIR_REQUEST} {BODY_HINT}"));
    }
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
    let bound = specs.to_vec();
    let examples = examples(specs);
    let shell = shell_hint(code, specs);
    let with_shell = |message: String| match shell {
        Some(hint) => format!("{message}\n\n{hint}"),
        None => message,
    };
    // Timer queue: registered from JS (via __nekko_register_timer) and read
    // by the execution loop below to know when to sleep and fire callbacks.
    let timers: Rc<RefCell<Vec<TimerEntry>>> = Rc::default();
    let setup = ctx.with(|ctx| -> rquickjs::Result<()> {
        let globals = ctx.globals();
        let (records, call) = (records.clone(), call.clone());
        let host = Function::new(ctx.clone(), move |name: String, args: Option<String>| -> String {
            if records.borrow().len() >= max_calls {
                return json!({ "output": format!("This run already made {max_calls} tool calls, the most one run may make. Return what you have."), "isError": true }).to_string();
            }
            // Only the names bound below reach here.
            let tool = bound.iter().find(|t| crate::name(t) == name).unwrap_or(&Value::Null);
            let parsed = match tool_input(tool, args.as_deref()) {
                Ok(parsed) => parsed,
                Err(output) => return json!({ "output": output, "isError": true }).to_string(),
            };
            let input_tokens = crate::tokens(&name) + crate::tokens(&parsed.to_string());
            let (output, is_error) = (call.borrow_mut())(&name, parsed);
            records.borrow_mut().push(CallRecord {
                input_tokens,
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
        globals.set("__nekko_names", Value::from(specs.iter().map(crate::name).collect::<Vec<_>>()).to_string())?;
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
    let time_limit = || format!("Stopped: the code ran past its {}s limit.", limits.timeout.as_secs());
    let finish_error = |message: String| {
        if Instant::now() >= deadline {
            time_limit()
        } else if message.contains("interrupted") {
            "Stopped.".to_string()
        } else if message.contains("out of memory") {
            format!("Stopped: the code used more than {} MB.", limits.memory_bytes >> 20)
        } else if message.starts_with("Error") || message.contains("Error:") {
            message.trim_end().to_string()
        } else {
            format!("Error: {}", message.trim_end())
        }
    };
    ctx.with(|ctx| -> Run {
        // The model's code is an async function body: `return` is its result.
        let wrapped = format!(
            "(async () => {{\n{code}\n}})().then((v) => v === undefined ? '{NO_RETURN}' : typeof v === 'string' ? v : JSON.stringify(v, null, 2))"
        );
        let p = match eval_body(&ctx, wrapped, &examples) {
            Ok(p) => p,
            Err(BodyError::Syntax(diagnostic)) => {
                return fail(if cancelled() {
                    "Stopped.".into()
                } else if Instant::now() >= deadline {
                    time_limit()
                } else {
                    with_shell(diagnostic)
                });
            }
            Err(BodyError::Other(message)) => {
                let logged = ctx.globals().get::<_, Vec<String>>("__nekko_logs").unwrap_or_default();
                return Err((finish_error(message), logged));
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
                break 'outer result.catch(&ctx).map_err(|e| script_error(e, &examples)).map(|v| {
                    v.as_string().and_then(|s| s.to_string().ok()).unwrap_or_else(|| NO_RETURN.into())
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
            Err(e) if records.borrow().is_empty() => Err((with_shell(finish_error(e)), logged)),
            Err(e) => Err((finish_error(e), logged)),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tools by name: the built-ins with their real field names, `read` with a
    /// `path`, anything else without a schema.
    fn names(n: &[&str]) -> Vec<Value> {
        let spec = |name: &str| {
            let (required, optional): (&[&str], &[&str]) = match name {
                "read" => (&["path"], &[]),
                "read_file" => (&["path"], &["start_line"]),
                "write_file" => (&["path", "content"], &[]),
                "bash" => (&["command"], &["cwd"]),
                "glob" => (&["pattern"], &["path"]),
                _ => return json!({ "name": name }),
            };
            let fields = required
                .iter()
                .chain(optional)
                .map(|f| (f.to_string(), json!({ "type": if *f == "start_line" { "integer" } else { "string" } })));
            json!({ "name": name, "parameters": { "type": "object", "required": required, "properties": fields.collect::<serde_json::Map<_, _>>() } })
        };
        n.iter().map(|name| spec(name)).collect()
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
    fn exec_keeps_query_whole_and_diagnostics_out_of_json() {
        let out = run(
            "return JSON.parse((await tools.exec({program:'gh',args:['api','commits?a=b&c=d']})).stdout).sha",
            &names(&["bash"]),
            &Limits::default(),
            Box::new(|| false),
            Box::new(|name, input| {
                assert_eq!(name, "bash");
                assert_eq!(input["command"], r#"gh api "commits?a=b&c=d""#);
                assert_eq!(input["argv"], json!(["gh", "api", "commits?a=b&c=d"]));
                (json!({"stdout":json!({"sha":"abc"}).to_string(),"stderr":"diagnostic"}).to_string(), false)
            }),
        );
        assert_eq!(out.output, "abc");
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
    fn malformed_builtin_calls_are_rejected_before_dispatch() {
        for (code, tool, field) in [
            ("await tools.read_file(42)", "read_file", "do not match its fields"),
            ("await tools.read_file(null)", "read_file", "do not match its fields"),
            ("await tools.read_file('a.txt', 'b.txt')", "read_file", "do not match its fields"),
            ("await tools.read_file({ path: 'a.txt' }, { path: 'b.txt' })", "read_file", "do not match its fields"),
            ("await tools.read_file({ file_path: 'test.txt' })", "read_file", "`path`"),
            ("await tools.write_file('test.txt')", "write_file", "`content`"),
            (
                "await tools.write_file({ path: 'test.txt', content: 'a' }, 'b')",
                "write_file",
                "do not match its fields",
            ),
            ("await tools.write_file({ path: 'test.txt' })", "write_file", "`content`"),
            ("await tools.write_file({ path: 'test.txt', content: 42 })", "write_file", "`content`"),
            ("await tools.bash(['node', 'test.js'])", "bash", "do not match its fields"),
            ("await tools.bash({ args: ['node', 'test.js'] })", "bash", "`command`"),
            ("await tools.bash({ command: ['node', 'test.js'] })", "bash", "`command`"),
            ("await tools.bash()", "bash", "`command`"),
        ] {
            let out = run(
                code,
                &names(&[tool]),
                &Limits::default(),
                Box::new(|| false),
                Box::new(|_, _| panic!("malformed input reached the host")),
            );
            assert!(out.is_error, "{code}: {}", out.output);
            assert!(out.output.contains(field), "{code}: {}", out.output);
            assert!(out.output.contains(input_example(tool).unwrap()), "{code}: {}", out.output);
            assert!(out.calls.is_empty());
        }
    }

    #[test]
    fn invalid_object_input_is_catchable_and_does_not_spend_a_host_call() {
        let (out, calls) = go(
            "const cyclic = {}; cyclic.self = cyclic;
             for (const input of [[], null, 3, cyclic, { toJSON: () => undefined }, { toJSON: () => [] }]) {
               try { await tools.read(input); } catch (e) {
                 if (e.name === 'ToolError' && e.tool === 'read' && e.output.includes('tools.read({ path })')) continue;
                 throw e;
               }
               throw new Error('expected invalid input to fail');
             }
             return await tools.read({ path: 'test.txt' });",
            Limits { max_calls: 1, ..Limits::default() },
        );
        assert!(!out.is_error, "{}", out.output);
        assert_eq!(out.output, "contents of test.txt");
        assert_eq!(calls, [("read".into(), json!({ "path": "test.txt" }))]);
        assert_eq!(out.calls.len(), 1);
    }

    /// The calls Gemma 4 E4B wrote in the 15 failed benchmark runs (#3981).
    #[test]
    fn plain_arguments_fill_the_required_fields() {
        let log: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let host_log = log.clone();
        let out = run(
            "await tools.bash('node test.js');
             await tools.write_file('a.js', 'one');
             await tools.write_file({ path: 'a.js' }, 'two');
             await tools.glob('**/*.js', { path: 'src' });
             await tools.read_file('a.js', undefined);
             return 'done';",
            &names(&["read_file", "write_file", "bash", "glob"]),
            &Limits::default(),
            Box::new(|| false),
            Box::new(move |name, input| {
                host_log.borrow_mut().push((name.into(), input));
                ("ok".into(), false)
            }),
        );
        assert_eq!(out.output, "done");
        assert_eq!(
            log.take(),
            [
                ("bash".into(), json!({ "command": "node test.js" })),
                ("write_file".into(), json!({ "path": "a.js", "content": "one" })),
                ("write_file".into(), json!({ "path": "a.js", "content": "two" })),
                ("glob".into(), json!({ "pattern": "**/*.js", "path": "src" })),
                ("read_file".into(), json!({ "path": "a.js" })),
            ]
        );
    }

    #[test]
    fn a_script_that_returns_nothing_shows_what_its_calls_gave_back() {
        let (out, _) = go("await tools.list(); try { await tools.boom(); } catch {}", Limits::default());
        assert!(!out.is_error);
        assert!(out.output.starts_with("(no return value) What the tools gave back:"), "{}", out.output);
        assert!(out.output.contains("list:\na.ts\nb.ts\nc.md"), "{}", out.output);
        assert!(out.output.contains("boom failed:\nno such thing"), "{}", out.output);
        // A script that returned or logged said what it wanted seen.
        let (out, _) = go("await tools.list(); console.log('done');", Limits::default());
        assert_eq!(out.output, "(no return value)\n\nconsole:\ndone");
        assert_eq!(go("1 + 1;", Limits::default()).0.output, "(no return value)");
        let out = run(
            "await tools.list();",
            &names(&["list"]),
            &Limits::default(),
            Box::new(|| false),
            Box::new(|_, _| ("y".repeat(50_000), false)),
        );
        assert!(out.output.contains("output cut at 8000"));
        assert!(out.output.len() < 8_300, "{}", out.output.len());
    }

    #[test]
    fn a_pasted_shell_command_is_pointed_at_bash_and_never_run() {
        let with = |code: &str, tools: &[&str]| {
            run(
                code,
                &names(tools),
                &Limits::default(),
                Box::new(|| false),
                Box::new(|_, _| panic!("a pasted command reached the host")),
            )
        };
        for code in ["cat data/orders.csv", "ls -R", "bash -c \"cat data/orders.csv\""] {
            let out = with(code, &["bash"]);
            assert!(out.is_error);
            assert!(out.output.contains("looks like a shell command"), "{code}: {}", out.output);
        }
        assert!(!with("ls -R", &["read_file"]).output.contains("shell command"));
        assert!(!with("return typo;", &["bash"]).output.contains("shell command"));
        let out = with("const fs = require('fs');", &["read_file", "bash"]);
        assert!(out.output.contains(input_example("read_file").unwrap()), "{}", out.output);
    }

    #[test]
    fn named_arguments_reach_the_host_unchanged() {
        let log: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let host_log = log.clone();
        let out = run(
            "await tools.read_file({ path: 'test.txt', start_line: 2 });
             await tools.write_file({ path: 'test.txt', content: '' });
             await tools.bash({ command: 'echo ok', cwd: 'src' });
             await tools['mcp__example__lookup-item']({ key: [1, 2], options: { exact: true } });
             return await tools.list();",
            &names(&["read_file", "write_file", "bash", "mcp__example__lookup-item", "list"]),
            &Limits::default(),
            Box::new(|| false),
            Box::new(move |name, input| {
                host_log.borrow_mut().push((name.into(), input));
                ("ok".into(), false)
            }),
        );
        assert!(!out.is_error, "{}", out.output);
        assert_eq!(out.output, "ok");
        assert_eq!(
            log.take(),
            [
                ("read_file".into(), json!({ "path": "test.txt", "start_line": 2 })),
                ("write_file".into(), json!({ "path": "test.txt", "content": "" })),
                ("bash".into(), json!({ "command": "echo ok", "cwd": "src" })),
                ("mcp__example__lookup-item".into(), json!({ "key": [1, 2], "options": { "exact": true } })),
                ("list".into(), json!({})),
            ]
        );
        assert_eq!(out.calls.len(), 5);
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
            &names(&["bash"]),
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
            &names(&["bash"]),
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
    fn a_syntax_error_keeps_its_diagnostic_and_explains_the_script_format() {
        for code in [
            "const x: number = 1; return x;",
            "  ```js\nawait tools.list();\n```",
            "import fs from 'fs'; return fs;",
            "node test.js",
        ] {
            let (out, calls) = go(code, Limits::default());
            assert!(out.is_error);
            assert!(out.output.starts_with("Error:"), "{}", out.output);
            assert!(out.output.contains("plain JavaScript async function body"), "{}", out.output);
            assert!(calls.is_empty());
        }
    }

    #[test]
    fn unexpected_paren_and_colon_request_a_new_call_without_dispatching_tools() {
        for (broken, token, hint, corrected, result) in [
            ("return [1);", "')'", "extra `)` or a missing expression", "return [1];", "[\n  1\n]"),
            ("return (1 + );", "')'", "extra `)` or a missing expression", "return (1 + 2);", "3"),
            (
                "return await tools.read(path: 'example.txt');",
                "':'",
                "named tool arguments go inside one object",
                "return await tools.read({ path: 'example.txt' });",
                "contents of example.txt",
            ),
        ] {
            let log: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
            let run_body = |body: &str| {
                run(
                    &format!("await tools.list();\n{body}"),
                    &names(&["list", "read"]),
                    &Limits::default(),
                    Box::new(|| false),
                    host(log.clone()),
                )
            };
            let out = run_body(broken);
            assert!(out.is_error);
            assert!(out.output.starts_with("Error: JavaScript syntax error: "), "{}", out.output);
            assert!(out.output.contains("\nCheck near line 2 of `code`."), "{}", out.output);
            assert!(out.output.to_ascii_lowercase().contains("unexpected token"), "{}", out.output);
            assert!(out.output.contains(token), "{}", out.output);
            assert!(out.output.contains(hint), "{}", out.output);
            assert!(out.output.contains(REPAIR_REQUEST), "{}", out.output);
            assert!(out.calls.is_empty());
            assert!(log.borrow().is_empty());

            // A separate model-issued call is required; only it executes tools.
            let fixed = run_body(corrected);
            assert!(!fixed.is_error, "{}", fixed.output);
            assert_eq!(fixed.output, result);
            let mut expected = vec![("list".to_string(), json!({}))];
            if token == "':'" {
                expected.push(("read".to_string(), json!({ "path": "example.txt" })));
            }
            assert_eq!(*log.borrow(), expected);
        }
    }

    #[test]
    fn syntax_diagnostic_does_not_echo_source_lines_and_bounds_quoted_tokens() {
        let code = format!("const label = 'do-not-echo-this-line';\nreturn [1 {}];", "token".repeat(1000));
        let (out, calls) = go(&code, Limits::default());
        assert!(out.is_error);
        assert!(out.output.contains("Unexpected identifier 'token"), "{}", out.output);
        assert!(out.output.chars().count() < 600, "{}", out.output);
        assert!(!out.output.contains("do-not-echo-this-line"));
        assert!(!out.output.contains("return [1"));
        assert!(out.output.contains(REPAIR_REQUEST), "{}", out.output);
        assert!(calls.is_empty());
    }

    #[test]
    fn runtime_syntax_errors_do_not_request_replay() {
        for code in [
            "await tools.list(); return JSON.parse('not JSON');",
            "await tools.list(); throw new SyntaxError(\"Unexpected token ')'\");",
            // The wrapper reads `.then` synchronously after starting the async
            // body, so even the initial eval can throw after calling a tool.
            "void tools.list(); Object.defineProperty(Promise.prototype, 'then', {\n\
               get() { throw new SyntaxError(\"Unexpected token ':'\"); }\n\
             });",
        ] {
            let (out, calls) = go(code, Limits::default());
            assert!(out.is_error, "{code}: {}", out.output);
            assert!(!out.output.contains("async function body"), "{}", out.output);
            assert!(!out.output.contains(REPAIR_REQUEST), "{}", out.output);
            assert_eq!(calls, [("list".into(), json!({}))]);
            assert_eq!(out.calls.len(), 1);
        }
    }

    #[test]
    fn stopping_a_malformed_script_does_not_request_repair() {
        let out = run(
            "return (1 + );",
            &[],
            &Limits::default(),
            Box::new(|| true),
            Box::new(|_, _| panic!("stopped script reached the host")),
        );
        assert!(out.is_error);
        assert_eq!(out.output, "Stopped.");
        assert!(out.calls.is_empty());
    }

    #[test]
    fn unavailable_node_globals_get_a_hint_but_ordinary_reference_errors_do_not() {
        for (code, missing) in [("const fs = require('fs');", "require"), ("return process.cwd();", "process")] {
            let (out, calls) = go(code, Limits::default());
            assert!(out.is_error);
            assert!(out.output.contains(&format!("{missing} is not defined")), "{}", out.output);
            assert!(out.output.contains("QuickJS sandbox"), "{}", out.output);
            assert!(out.output.contains("search_tools"), "{}", out.output);
            assert!(calls.is_empty());
        }
        let (out, _) = go("return typo;", Limits::default());
        assert!(out.is_error);
        assert!(out.output.contains("typo"), "{}", out.output);
        assert!(!out.output.contains("QuickJS sandbox"), "{}", out.output);
    }

    #[test]
    fn long_output_is_cut() {
        let limits = Limits { max_output: 100, ..Limits::default() };
        let (out, _) = go("return 'y'.repeat(500);", limits);
        assert!(out.output.starts_with(&"y".repeat(100)));
        assert!(out.output.contains("output cut at 100"));
    }
}
