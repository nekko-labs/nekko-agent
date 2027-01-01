//! `executeTool` from `packages/host/src/tools.ts`: one call, with the
//! sandbox, the guardrails and the chat mode applied in the same order.
//!
//! Every handler returns `Err(message)` where the TS code would throw; that
//! becomes an error result carrying the message, as the TS `catch` does.

use crate::allowlist::{Dialect, runs_git};
use crate::bash::{Failure, RunRequest};
use crate::context::{ChatMode, ToolCall, ToolContext, ToolResult};
use crate::gitguard::{harden_git_command, hardened_git_env, runs_later};
use crate::guardrails::{Action, NOT_READ_ONLY, Severity, classify_command_scoped, default_guardrails};
use crate::js;
use crate::nodefs;
use crate::path::native;
use crate::sandbox::os::Confinement;
use crate::sandbox::{
    Access, Blocked, asks_everything, assert_command_not_denied, assert_command_paths, assert_readable,
    assert_writable, first_workspace, grant_folders, process_cwd, resolve_path, strip_doubled_workspace_prefix,
};
use crate::search::{self, GLOB_LIMIT, SEARCH_BUDGET, Stop, glob_files, parse_grep};
use crate::secrets::{Secrets, StreamRedactor};
use serde_json::Value;

/// A file tool's read cap, in UTF-16 code units.
const READ_CAP: usize = 60_000;
/// Above this, `read_file` never loads the file whole: a line range is read as
/// a stream and a whole read takes only the head it can show. Reading a
/// multi-GB log, dump or model whole could abort the daemon out of memory.
const READ_WHOLE_MAX: u64 = 16 * 1024 * 1024;
/// How many leading bytes `read_file` checks for a NUL byte to tell a binary file.
const BINARY_SNIFF_BYTES: u64 = 8 * 1024;
/// Above this, `edit_file` refuses: an edit needs the file whole, twice.
const EDIT_MAX: u64 = 64 * 1024 * 1024;

type Outcome = Result<ToolResult, Blocked>;

/// Run one built-in tool call. Names this crate does not implement (see
/// [`crate::NOT_PORTED`]) get the TS host's `Unknown tool` error, so the
/// caller routes those elsewhere first.
///
/// A path outside the chat's folders stops the call before it runs. The user
/// is then asked (through the approver's `approve_folder`): if they allow it,
/// that path is granted for the rest of the chat and the call runs once more;
/// if not, the call's result is the refusal.
pub async fn execute(call: &ToolCall, ctx: &ToolContext) -> ToolResult {
    let outcome = match run(call, ctx).await {
        Err(Blocked::Outside { paths, message }) => {
            let reason = format!("{} reaches {} outside this chat's folders", call.name, paths.join(", "));
            if approve_folder(call, ctx, &reason).await {
                grant_folders(ctx, &paths);
                match run(call, ctx).await {
                    Err(Blocked::Outside { message, .. }) => Err(Blocked::Message(message)),
                    other => other,
                }
            } else {
                Err(Blocked::Message(message))
            }
        }
        other => other,
    };
    outcome.unwrap_or_else(|blocked| refused(call, blocked))
}

/// The error result for a refused call. A refusal by the deny set keeps whose
/// folder it was for the app's row; the model's text stays the generic one.
fn refused(call: &ToolCall, blocked: Blocked) -> ToolResult {
    let other = match &blocked {
        Blocked::Denied { hit, .. } => {
            hit.owner.clone().map(|profile_id| crate::OtherProfile { profile_id, root: hit.root.clone() })
        }
        _ => None,
    };
    ToolResult { other_profile: other, ..ToolResult::err(call, String::from(blocked)) }
}

/// Ask about a path outside the chat's folders; a cancel counts as a no.
async fn approve_folder(call: &ToolCall, ctx: &ToolContext, reason: &str) -> bool {
    tokio::select! {
        ok = ctx.approver.approve_folder(call, reason, Severity::Medium) => ok,
        _ = ctx.cancel.cancelled() => false,
    }
}

/// The folder check a host tool (a picture tool) runs before it touches `paths`:
/// `access` is [`assert_readable`] or [`assert_writable`]. A path outside the
/// chat's folders gets the same prompt `execute` gives a built-in tool; an
/// approval grants those paths for the rest of the chat. A refusal, a jail
/// refusal with no prompt (yolo under WorkspaceJail), or a denied prompt is the
/// error, as is a path in the deny set, which never prompts. Paths inside the
/// folders pass.
pub async fn gate_folders(
    call: &ToolCall,
    ctx: &ToolContext,
    paths: &[String],
    access: fn(&str, &ToolContext) -> Access,
) -> Result<(), String> {
    let mut outside: Vec<String> = Vec::new();
    let mut message = String::new();
    for path in paths {
        match access(path, ctx) {
            Ok(()) => {}
            Err(Blocked::Message(m) | Blocked::Denied { message: m, .. }) => return Err(m),
            Err(Blocked::Outside { paths, message: m }) => {
                outside.extend(paths);
                message = m;
            }
        }
    }
    if outside.is_empty() {
        return Ok(());
    }
    let reason = format!("{} reaches {} outside this chat's folders", call.name, outside.join(", "));
    if approve_folder(call, ctx, &reason).await {
        grant_folders(ctx, &outside);
        Ok(())
    } else {
        Err(message)
    }
}

async fn run(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    match call.name.as_str() {
        "read_file" => read_file(call, ctx).await,
        "write_file" => write_file(call, ctx).await,
        "edit_file" => edit_file(call, ctx).await,
        "list_dir" => list_dir(call, ctx),
        "glob" => glob(call, ctx).await,
        "grep" => grep(call, ctx).await,
        "bash" => bash(call, ctx).await,
        "start_process" | "read_process" | "kill_process" if ctx.processes.is_some() => {
            crate::process::run_tool(call, ctx, ctx.processes.as_ref().expect("checked")).await
        }
        _ => Ok(ToolResult::err(call, format!("Unknown tool: {}", call.name))),
    }
}

fn arg<'a>(call: &'a ToolCall, key: &str) -> Option<&'a Value> {
    call.input.get(key)
}

/// Ask the user; a cancel while the prompt is open counts as a no.
async fn approve(call: &ToolCall, ctx: &ToolContext, reason: &str, severity: Severity) -> bool {
    tokio::select! {
        ok = ctx.approver.approve(call, reason, severity) => ok,
        _ = ctx.cancel.cancelled() => false,
    }
}

/// Whether a write or edit to `p` may go ahead: asked in ask mode and the
/// ask-everything sandbox, and in every mode but YOLO when writing `p` can run
/// something later without another prompt ([`runs_later`]): git configuration
/// (a later auto-run `git status` runs programs it names; decision 0010), a
/// shell profile, a folder's hooks.
async fn write_approved(call: &ToolCall, ctx: &ToolContext, p: &str, verb: &str) -> bool {
    if ctx.mode != ChatMode::Yolo
        && let Some(why) = runs_later(p)
    {
        let reason = format!("{verb} {p}: {why}");
        return approve(call, ctx, &reason, Severity::High).await;
    }
    !asks_everything(ctx) || approve(call, ctx, &format!("{verb} {p}"), Severity::Medium).await
}

fn session(ctx: &ToolContext) -> Option<&str> {
    ctx.session_id.as_deref().filter(|s| !s.is_empty())
}

async fn record_original(ctx: &ToolContext, path: &str) -> Result<(), String> {
    if let (Some(sid), Some(changes)) = (session(ctx), ctx.changes.as_ref()) {
        let (changes, sid, path) = (changes.clone(), sid.to_string(), path.to_string());
        tokio::task::spawn_blocking(move || changes.record_original(&sid, &path))
            .await
            .map_err(|e| e.to_string())??;
    }
    Ok(())
}

/// The refusal for a write that would break the file ([`ToolContext::syntax`]).
fn would_break(call: &ToolCall, ctx: &ToolContext, p: &str, before: Option<&str>, after: &str) -> Option<ToolResult> {
    let why = ctx.syntax?(p, before, after)?;
    Some(ToolResult::err(call, format!("Nothing was written, because {p} would no longer parse: {why}")))
}

/// `text` with the line endings of the CRLF file it goes into.
fn as_crlf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\n', "\r\n")
}

/// Whether the chat's `bash` runs `command` with no prompt and no refusal.
pub fn runs_without_asking(command: &str, ctx: &ToolContext) -> bool {
    let rules = ctx.guardrails.clone().unwrap_or_else(default_guardrails);
    let dir = shell_start(ctx).0;
    let scope = crate::delete_guard::scope_for(ctx, Some(dir));
    match classify_command_scoped(command, &rules, Dialect::host(), &scope).action {
        Action::Deny => false,
        Action::Ask => ctx.mode == ChatMode::Yolo,
        _ => ctx.mode == ChatMode::Yolo || !asks_everything(ctx),
    }
}

async fn read_file(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let raw_path = arg(call, "path").and_then(|v| v.as_str()).unwrap_or_default();
    let p = resolve_path(arg(call, "path"), ctx)?;
    assert_readable(&p, ctx)?;
    let (p, path_note) = match strip_doubled_workspace_prefix(&p, raw_path, ctx, false) {
        Some((stripped, note)) => {
            assert_readable(&stripped, ctx)?;
            (stripped, note)
        }
        None => (p, String::new()),
    };
    if !nodefs::exists(&p) {
        return Ok(ToolResult::err(call, format!("File not found: {p}")));
    }
    let size = nodefs::size(&p);
    // A binary file (a picture, audio, a model, an archive) is not text: its
    // bytes would fill the context window. A NUL byte early on marks it, as git does.
    // A UTF-16 file (marked by its byte-order mark) has NULs too; it keeps the
    // read it always had rather than becoming a note.
    let sniff = nodefs::read_bytes_head(&p, BINARY_SNIFF_BYTES)?;
    let utf16 = sniff.starts_with(&[0xFF, 0xFE]) || sniff.starts_with(&[0xFE, 0xFF]);
    // A PDF reads as its text, page by page, so a long one can be read in line
    // ranges. A scan can take a minute (OCR), so it waits off the async threads.
    let pdf = if sniff.starts_with(b"%PDF-") {
        let path = p.clone();
        let read = tokio::select! {
            read = tokio::task::spawn_blocking(move || nekko_docs::read_document(&path)) => read.unwrap_or_else(|e| Err(e.to_string())),
            _ = ctx.cancel.cancelled() => Err("Stopped before the PDF was read.".into()),
        };
        match read {
            Ok(pdf) => Some(pdf.to_text()),
            Err(e) => return Ok(ToolResult::err(call, e)),
        }
    } else {
        None
    };
    if pdf.is_none() && !utf16 && sniff.contains(&0) {
        let name = std::path::Path::new(&p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(p.clone());
        return Ok(ToolResult::ok(
            call,
            format!(
                "{name} is a binary file ({} KB), not text. Pass its path to the tool that handles this file type (edit_image for pictures), or use bash to inspect it.",
                size.div_ceil(1024)
            ),
        ));
    }
    let big = pdf.is_none() && size > READ_WHOLE_MAX;
    let content = match pdf {
        Some(text) => text,
        None if big => String::new(),
        None => nodefs::read_utf8(&p)?,
    };
    if arg(call, "start_line").is_some_and(|v| !v.is_null()) || arg(call, "end_line").is_some_and(|v| !v.is_null()) {
        let line_arg = |key: &str, default: u64| -> Option<u64> {
            match arg(call, key).filter(|v| !v.is_null()) {
                None => Some(default),
                Some(v) => v.as_u64().filter(|n| *n > 0 && *n <= 9_007_199_254_740_991),
            }
        };
        let range =
            line_arg("start_line", 1).and_then(|start| line_arg("end_line", start + 199).map(|end| (start, end)));
        let Some((start, end)) = range.filter(|(start, end)| end >= start) else {
            return Ok(ToolResult::err(
                call,
                "start_line and end_line must be positive integers, with end_line >= start_line.",
            ));
        };
        let (selected, total) = if big {
            let (lines, total) = nodefs::read_utf8_lines(&p, start, end)?;
            let selected = lines
                .iter()
                .enumerate()
                .map(|(i, line)| format!("{}: {line}", start as usize + i))
                .collect::<Vec<_>>()
                .join("\n");
            (selected, total as usize)
        } else {
            let lines: Vec<&str> = content.split('\n').collect();
            let selected = lines
                .iter()
                .enumerate()
                .skip((start - 1) as usize)
                .take((end - start + 1) as usize)
                .map(|(i, line)| format!("{}: {line}", i + 1))
                .collect::<Vec<_>>()
                .join("\n");
            (selected, lines.len())
        };
        let output = if js::len16(&selected) > READ_CAP {
            format!("{}\n…(truncated; request a smaller line range)", js::slice16(&selected, READ_CAP))
        } else if selected.is_empty() {
            format!("(no lines at or after {start}; {total} total lines)")
        } else {
            selected
        };
        return Ok(ToolResult::ok(call, format!("{path_note}{output}")));
    }
    if big {
        // Enough bytes for READ_CAP characters of any width.
        let head = nodefs::read_utf8_head(&p, (READ_CAP * 4) as u64)?;
        return Ok(ToolResult::ok(
            call,
            format!(
                "{path_note}{}\n\u{2026}(truncated: the file is {} MB; use start_line and end_line to read later lines)",
                js::slice16(&head, READ_CAP),
                size / (1024 * 1024)
            ),
        ));
    }
    Ok(ToolResult::ok(
        call,
        if js::len16(&content) > READ_CAP {
            format!(
                "{path_note}{}\n\u{2026}(truncated; use start_line and end_line to read later lines)",
                js::slice16(&content, READ_CAP)
            )
        } else {
            format!("{path_note}{content}")
        },
    ))
}

/// `dirname(p)` for a resolved path.
fn dirname(p: &str) -> String {
    std::path::Path::new(p).parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_else(|| p.to_string())
}

async fn write_file(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let raw_path = arg(call, "path").and_then(|v| v.as_str()).unwrap_or_default();
    let p = resolve_path(arg(call, "path"), ctx)?;
    assert_writable(&p, ctx)?;
    let (p, path_note) = match strip_doubled_workspace_prefix(&p, raw_path, ctx, true) {
        Some((stripped, note)) => {
            assert_writable(&stripped, ctx)?;
            (stripped, note)
        }
        None => (p, String::new()),
    };
    if !write_approved(call, ctx, &p, "Write").await {
        return Ok(ToolResult::err(call, "Write not approved by user."));
    }
    // String(a.content ?? '')
    let mut content =
        if js::nullish(arg(call, "content")) { String::new() } else { js::to_string(arg(call, "content")) };
    if ctx.syntax.is_some() {
        let before = if nodefs::exists(&p) && nodefs::size(&p) <= EDIT_MAX { nodefs::read_utf8(&p).ok() } else { None };
        if before.as_deref().is_some_and(|b| b.contains("\r\n")) {
            content = as_crlf(&content);
        }
        if let Some(refusal) = would_break(call, ctx, &p, before.as_deref(), &content) {
            return Ok(refusal);
        }
    }
    record_original(ctx, &p).await?;
    nodefs::mkdir_p(&dirname(&p))?;
    nodefs::write_utf8(&p, &content)?;
    Ok(ToolResult::ok(call, format!("{path_note}Wrote {p} ({} bytes)", js::len16(&content))))
}

/// Approve a new file a host tool will write later (a clip still being
/// made): `write_file`'s path rules and approval now, while the turn can ask,
/// never over an existing file. The path to write, or why not.
pub async fn approve_new_file(call: &ToolCall, ctx: &ToolContext, path: Option<&Value>) -> Result<String, String> {
    let p = resolve_path(path, ctx)?;
    gate_folders(call, ctx, std::slice::from_ref(&p), assert_writable).await?;
    if nodefs::exists(&p) {
        return Err(format!("{p} already exists; choose a new path."));
    }
    if !write_approved(call, ctx, &p, "Save").await {
        return Err("Save not approved by user.".into());
    }
    record_original(ctx, &p).await?;
    Ok(p)
}

/// Save bytes a host tool made (a picture) as a new file in the chat's
/// folders: `write_file`'s path rules and approval, never over an existing
/// file. The saved path, or why not.
pub async fn save_new_file(
    call: &ToolCall,
    ctx: &ToolContext,
    path: Option<&Value>,
    bytes: &[u8],
) -> Result<String, String> {
    let p = resolve_path(path, ctx)?;
    gate_folders(call, ctx, std::slice::from_ref(&p), assert_writable).await?;
    if nodefs::exists(&p) {
        return Err(format!("{p} already exists; choose a new path."));
    }
    if !write_approved(call, ctx, &p, "Save").await {
        return Err("Save not approved by user.".into());
    }
    record_original(ctx, &p).await?;
    nodefs::mkdir_p(&dirname(&p))?;
    std::fs::write(&p, bytes).map_err(|e| format!("Could not save {p}: {e}"))?;
    Ok(p)
}

/// The edit with its strings in CRLF, as `cur` has them; one that already
/// matches a stretch of the file across lines is left as it is.
fn with_crlf(call: &ToolCall, cur: &str) -> ToolCall {
    let mut call = call.clone();
    let convert = |edit: &mut Value| {
        if edit.get("old_string").and_then(Value::as_str).is_some_and(|old| old.contains('\n') && cur.contains(old)) {
            return;
        }
        for key in ["old_string", "new_string"] {
            if let Some(text) = edit.get(key).and_then(Value::as_str).map(as_crlf) {
                edit[key] = Value::String(text);
            }
        }
    };
    convert(&mut call.input);
    call.input.get_mut("edits").and_then(Value::as_array_mut).into_iter().flatten().for_each(convert);
    call
}

async fn edit_file(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let raw_path = arg(call, "path").and_then(|v| v.as_str()).unwrap_or_default();
    let p = resolve_path(arg(call, "path"), ctx)?;
    assert_writable(&p, ctx)?;
    let (p, path_note) = match strip_doubled_workspace_prefix(&p, raw_path, ctx, false) {
        Some((stripped, note)) => {
            assert_writable(&stripped, ctx)?;
            (stripped, note)
        }
        None => (p, String::new()),
    };
    if !nodefs::exists(&p) {
        return Ok(ToolResult::err(call, format!("File not found: {p}")));
    }
    let size = nodefs::size(&p);
    if size > EDIT_MAX {
        return Ok(ToolResult::err(
            call,
            format!("{p} is {} MB, too large to edit in place. Use a script or command instead.", size / (1024 * 1024)),
        ));
    }
    if !write_approved(call, ctx, &p, "Edit").await {
        return Ok(ToolResult::err(call, "Edit not approved by user."));
    }
    let cur = nodefs::read_utf8(&p)?;
    let crlf;
    let call = if ctx.syntax.is_some() && cur.contains("\r\n") {
        crlf = with_crlf(call, &cur);
        &crlf
    } else {
        call
    };
    if call.input.get("edits").is_some() {
        let updated = crate::edit_batch::apply_batch(&cur, &call.input)?;
        if let Some(refusal) = would_break(call, ctx, &p, Some(&cur), &updated) {
            return Ok(refusal);
        }
        record_original(ctx, &p).await?;
        nodefs::write_utf8(&p, &updated)?;
        return Ok(ToolResult::ok(
            call,
            format!("{path_note}Edited {p} ({} replacements)", call.input["edits"].as_array().map_or(0, Vec::len)),
        ));
    }
    // When neither `edits` nor `old_string` is present in the call, the model
    // likely used a misspelled key or placed arguments at the top level instead
    // of inside an edits entry. Report the expected shape rather than the
    // misleading "not found" that fires when the key count is 0.
    if call.input.get("old_string").is_none() {
        const TYPO_KEYS: &[&str] = &["old_str", "new_str", "oldString", "newString", "old", "new", "search", "replace"];
        let found = TYPO_KEYS.iter().find(|&&k| call.input.get(k).is_some()).copied();
        let msg = if let Some(key) = found {
            format!(
                "edit_file expects path and edits: [{{old_string, new_string}}]. \
                 Got key {key:?}; did you mean old_string inside an edits entry?"
            )
        } else {
            "edit_file expects path and edits: [{old_string, new_string}]. \
             The old_string key is missing."
                .to_string()
        };
        return Ok(ToolResult::err(call, msg));
    }
    // `cur.split(old_string)`: undefined splits nothing off; anything else is
    // String(x), null included.
    let old = arg(call, "old_string").map(|v| js::to_string(Some(v)));
    let count = match &old {
        None => 0,
        Some(sep) => js::split_count(&cur, sep),
    };
    if count == 0 {
        let hint = crate::edit_miss::recovery(&cur, old.as_deref().unwrap_or_default(), false);
        return Ok(ToolResult::err(call, format!("old_string not found in file. {hint}")));
    }
    if count > 1 {
        return Ok(ToolResult::err(call, format!("old_string matched {count} times; make it unique.")));
    }
    if arg(call, "new_string").is_none() {
        return Ok(ToolResult::err(call, "new_string is required for a single replacement."));
    }
    let old = old.unwrap_or_default();
    // Preserve legacy coercion for explicitly supplied replacement values.
    let new = js::to_string(arg(call, "new_string"));
    let updated = js::replace_first(&cur, &old, &new);
    if let Some(refusal) = would_break(call, ctx, &p, Some(&cur), &updated) {
        return Ok(refusal);
    }
    record_original(ctx, &p).await?;
    nodefs::write_utf8(&p, &updated)?;
    Ok(ToolResult::ok(call, format!("{path_note}Edited {p}")))
}

fn list_dir(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let raw_path = arg(call, "path").and_then(|v| v.as_str()).unwrap_or_default();
    let p = resolve_path(arg(call, "path"), ctx)?;
    assert_readable(&p, ctx)?;
    let (p, path_note) = match strip_doubled_workspace_prefix(&p, raw_path, ctx, false) {
        Some((stripped, note)) => {
            assert_readable(&stripped, ctx)?;
            (stripped, note)
        }
        None => (p, String::new()),
    };
    if !nodefs::exists(&p) {
        return Ok(ToolResult::err(call, format!("Directory not found: {p}")));
    }
    // Entries in the deny set are left out: a folder may hold another profile's.
    let real_dir = (!ctx.deny.is_empty()).then(|| crate::sandbox::real_location(&p));
    let entries: Vec<String> = nodefs::read_dir(&p)?
        .into_iter()
        .filter(|e| {
            real_dir.as_deref().is_none_or(|real| {
                !ctx.deny.hides_entry(&native::join(&[&p, &e.name]), &native::join(&[real, &e.name]), e)
            })
        })
        .map(|e| if e.is_dir { format!("{}/", e.name) } else { e.name })
        .collect();
    let listing = if entries.is_empty() { "(empty)".to_string() } else { entries.join("\n") };
    Ok(ToolResult::ok(call, format!("{path_note}{listing}")))
}

/// Where `glob` and `grep` search: `path`, or the chat project, checked like
/// any read, with a doubled workspace name taken off (and the note saying so).
fn search_root(call: &ToolCall, ctx: &ToolContext) -> Result<(String, String), Blocked> {
    let raw_path = arg(call, "path").and_then(Value::as_str).unwrap_or_default();
    let root = if js::truthy(arg(call, "path")) {
        resolve_path(arg(call, "path"), ctx)?
    } else {
        ctx.default_cwd.clone().or_else(|| first_workspace(ctx).map(str::to_string)).unwrap_or_else(process_cwd)
    };
    assert_readable(&root, ctx)?;
    match strip_doubled_workspace_prefix(&root, raw_path, ctx, false) {
        Some((stripped, note)) if !raw_path.is_empty() => {
            assert_readable(&stripped, ctx)?;
            Ok((stripped, note))
        }
        _ => Ok((root, String::new())),
    }
}

/// The walk runs on a blocking thread, so a big tree never holds up the
/// daemon's other work; it stops at the turn's cancel or [`SEARCH_BUDGET`].
async fn glob(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let (root, note) = search_root(call, ctx)?;
    if !nodefs::exists(&root) {
        return Ok(ToolResult::err(call, format!("{note}Directory not found: {root}")));
    }
    let (pattern, deny, stop) =
        (arg(call, "pattern").cloned(), ctx.deny.clone(), Stop::new(ctx.cancel.clone(), SEARCH_BUDGET));
    let out = tokio::task::spawn_blocking(move || glob_files(&root, pattern.as_ref(), GLOB_LIMIT, &deny, &stop))
        .await
        .map_err(|e| e.to_string())??;
    Ok(ToolResult::ok(call, format!("{note}{out}")))
}

async fn grep(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let (root, note) = search_root(call, ctx)?;
    if !nodefs::exists(&root) {
        return Ok(ToolResult::err(call, format!("{note}Path not found: {root}")));
    }
    let req = match parse_grep(&call.input) {
        Ok(req) => req,
        Err(message) => return Ok(ToolResult::err(call, message)),
    };
    let (deny, stop) = (ctx.deny.clone(), Stop::new(ctx.cancel.clone(), SEARCH_BUDGET));
    let out = tokio::task::spawn_blocking(move || search::grep(&root, &req, &deny, &stop))
        .await
        .map_err(|e| e.to_string())?;
    Ok(match out {
        Ok(text) => ToolResult::ok(call, format!("{note}{text}")),
        Err(message) => ToolResult::err(call, format!("{note}{message}")),
    })
}

/// The chat project: where a shell command starts by default.
fn project_dir(ctx: &ToolContext) -> String {
    ctx.default_cwd.clone().or_else(|| first_workspace(ctx).map(str::to_string)).unwrap_or_else(process_cwd)
}

/// `dir` is in the chat's folders (or the boundary is off), with no prompt.
fn in_chat_folders(dir: &str, ctx: &ToolContext) -> bool {
    crate::sandbox::assert_in_jail(dir, ctx).is_ok()
}

/// Where a shell command (`bash`, `start_process`) starts when the call names
/// no `cwd`, and whether that is a folder an earlier command `cd`-ed to
/// (#4763). A remembered folder that is gone or no longer in the chat's
/// folders is forgotten, and the command starts in the chat project.
pub(crate) fn shell_start(ctx: &ToolContext) -> (String, bool) {
    let remembered = ctx.chat_access.lock().ok().and_then(|a| a.shell_cwd.clone());
    match remembered {
        Some(dir) if std::path::Path::new(&dir).is_dir() && in_chat_folders(&dir, ctx) => (dir, true),
        Some(_) => {
            if let Ok(mut access) = ctx.chat_access.lock() {
                access.shell_cwd = None;
            }
            (project_dir(ctx), false)
        }
        None => (project_dir(ctx), false),
    }
}

/// After a command ran from `start`: remember the folder it `cd`-ed to for
/// the chat's next command, and the line that tells the model so. Nothing
/// when it did not move, or when where it went is uncertain.
fn follow_cd(command: &str, start: &str, succeeded: bool, ctx: &ToolContext) -> String {
    let home = std::env::var("HOME").ok().filter(|h| !h.is_empty());
    let is_dir = |p: &str| std::path::Path::new(p).is_dir();
    let Some(dir) = crate::shell_cwd::after(command, start, Dialect::host(), succeeded, home.as_deref(), &is_dir)
    else {
        return String::new();
    };
    if !in_chat_folders(&dir, ctx) {
        return format!("\n(The next command does not start in {dir}: it is outside this chat's folders.)");
    }
    let project = project_dir(ctx);
    let home_again = native::relative(&project, &dir).is_empty();
    if let Ok(mut access) = ctx.chat_access.lock() {
        access.shell_cwd = (!home_again).then(|| dir.clone());
    }
    format!("\n(Working directory is now {dir}; the next command starts there.)")
}

/// Where full outputs go, under the app folder's `scratch` (open to the chat).
pub(crate) const TOOL_OUTPUT_DIR: &str = "tool-output";
/// How many saved outputs a chat keeps; older ones are removed as new ones come.
const TOOL_OUTPUTS_KEPT: usize = 20;

/// The last `n` UTF-16 code units of `s`, never cutting a character.
fn tail16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > n {
            return &s[i + c.len_utf8()..];
        }
    }
    s
}

/// A name safe as one path segment.
fn file_part(s: &str) -> String {
    let cleaned: String =
        s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).take(80).collect();
    if cleaned.is_empty() { "call".into() } else { cleaned }
}

/// Save `text` whole as `<app>/scratch/tool-output/<chat>/<call>.txt`, keeping
/// the chat's newest [`TOOL_OUTPUTS_KEPT`]. The path, or `None` when there is
/// no app folder or the write fails.
fn save_full_output(call: &ToolCall, ctx: &ToolContext, text: &str) -> Option<String> {
    let app = ctx.app_data_root.as_deref().filter(|a| !a.is_empty())?;
    let chat = file_part(session(ctx).unwrap_or("chat"));
    let dir = native::resolve(&[app, crate::delete_guard::SCRATCH, TOOL_OUTPUT_DIR, &chat]);
    std::fs::create_dir_all(&dir).ok()?;
    let path = native::join(&[&dir, &format!("{}.txt", file_part(&call.id))]);
    std::fs::write(&path, text).ok()?;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = entries
            .flatten()
            .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
            .filter(|(_, p)| p.extension().is_some_and(|x| x == "txt"))
            .collect();
        if files.len() > TOOL_OUTPUTS_KEPT {
            files.sort();
            for (_, old) in &files[..files.len() - TOOL_OUTPUTS_KEPT] {
                if old.to_string_lossy() != path {
                    let _ = std::fs::remove_file(old);
                }
            }
        }
    }
    Some(path)
}

/// A `bash` result's text within the cap. With `save_full_output` (a local
/// or small-context model, #4765), a longer text is saved whole to the chat's
/// scratch folder, and the result keeps its head and its tail (where a build
/// or test run says how it ended) with a line saying where the rest is.
fn fit(call: &ToolCall, ctx: &ToolContext, text: &str) -> String {
    let cap = ctx.limits.output_cap;
    let len = js::len16(text);
    if len <= cap || !ctx.limits.save_full_output {
        return js::slice16(text, cap).to_string();
    }
    let head = js::slice16(text, cap * 3 / 4);
    let tail = tail16(text, cap - js::len16(head));
    match save_full_output(call, ctx, text) {
        Some(path) => format!(
            "{head}\n\u{2026}({} of {len} characters left out; the whole output is in {path}. Search it with rg or findstr, or read part of it with read_file start_line and end_line.)\n{tail}",
            len - js::len16(head) - js::len16(tail)
        ),
        None => format!("{}\n\u{2026}(cut at {cap} of {len} characters)", js::slice16(text, cap)),
    }
}

/// What the command-log terminal is sent: control characters other than tab
/// and newline dropped, newlines as `\r\n`.
pub fn sanitize_for_terminal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\n' => out.push_str("\r\n"),
            '\t' | '\u{20}'..='\u{7E}' => out.push(c),
            c if u32::from(c) >= 0x80 => out.push(c),
            _ => {}
        }
    }
    out
}

// Only dispatch argv when it round trips to exactly the command checked by
// the host. Never replace a hardened Git command or a managed launch.
fn checked_argv(command: &str, input: &Value) -> Option<Vec<String>> {
    let args: Vec<String> = serde_json::from_value(input.clone()).ok()?;
    let program = args.first()?;
    if !matches!(program.as_str(), "gh" | "hypergate" | "git" | "node" | "cargo" | "python" | "python3") {
        return None;
    }
    let mut rendered = program.clone();
    for arg in &args[1..] {
        if arg.chars().any(|c| c.is_control() || c == '\\' || r#""$%!`^"#.contains(c)) {
            return None;
        }
        let quote = arg.is_empty() || !arg.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./:=+-".contains(&b));
        rendered.push(' ');
        if quote {
            rendered.push('"');
        }
        rendered.push_str(arg);
        if quote {
            rendered.push('"');
        }
    }
    (rendered == command).then_some(args)
}

#[test]
fn replay_quoted_query_and_refuse_mismatched_arguments() {
    let args = serde_json::json!(["gh", "api", "commits?path=file&per_page=6"]);
    assert!(checked_argv(r#"gh api "commits?path=file&per_page=6""#, &args).is_some());
    assert!(checked_argv("git status", &args).is_none());
    assert!(checked_argv("gh api commits?path=file&per_page=6", &args).is_none());
}

async fn bash(call: &ToolCall, ctx: &ToolContext) -> Outcome {
    let raw_command = arg(call, "command");
    let command = js::to_string(raw_command);
    let default_rules;
    let rules = match &ctx.guardrails {
        Some(r) => r.as_slice(),
        None => {
            default_rules = default_guardrails();
            &default_rules
        }
    };
    // A call that names no cwd starts where the chat's last `cd` left it (#4763).
    let mut remembered = false;
    let cwd = if js::truthy(arg(call, "cwd")) {
        resolve_path(arg(call, "cwd"), ctx)
    } else {
        let (dir, from_cd) = shell_start(ctx);
        remembered = from_cd;
        Ok(dir)
    };
    // A cwd that repeats the workspace folder's name (`cwd: "my-app"` inside
    // `.../my-app`) means the workspace itself, as for the file tools (#3829).
    // Settled before the guardrail scope, so approvals see the real folder.
    let mut cwd_note = String::new();
    let cwd = cwd.map(|c| {
        let raw = arg(call, "cwd").and_then(Value::as_str).unwrap_or_default();
        match strip_doubled_workspace_prefix(&c, raw, ctx, false) {
            Some((stripped, note)) if !raw.is_empty() => {
                cwd_note = note;
                stripped
            }
            _ => c,
        }
    });
    let scope = crate::delete_guard::scope_for(ctx, cwd.clone().ok());
    let decision = classify_command_scoped(&command, rules, Dialect::host(), &scope);
    // "Not a read-only command" says nothing the prompt's own wording does not.
    let labels = decision
        .matches
        .iter()
        .filter(|m| m.rule_id != NOT_READ_ONLY)
        .map(|m| m.label.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    // A deny guardrail is a hard floor in every mode (even YOLO). It runs before
    // the folder check, so a denied command never prompts for a folder or grants one.
    if decision.action == Action::Deny {
        return Ok(ToolResult::err(call, format!("Blocked by guardrail ({labels}).")));
    }
    // The deny set (another profile's content) is refused in every mode, YOLO
    // included, before any prompt.
    if let Ok(dir) = &cwd {
        assert_command_not_denied(&command, dir, Dialect::host(), ctx)?;
    }
    // The shell can reach anything its words name: those must be in the chat's
    // folders too. A path outside them stops the call here (`exec::execute` asks).
    // No restrictions keeps HEAD's shell behaviour: its working directory and
    // command paths were never checked, so yolo runs them as HEAD did.
    if let (Ok(dir), false) = (&cwd, ctx.mode == ChatMode::Yolo) {
        assert_command_paths(&command, dir, ctx)?;
    }
    // YOLO never prompts; Ask always prompts; Guardrails prompts unless every
    // command in it is read-only or allowed by a user rule (decision 0010).
    let needs_approval = ctx.mode != ChatMode::Yolo && (asks_everything(ctx) || decision.action == Action::Ask);
    // An auto-run git gets an environment, and options, that keep repo config from running anything.
    let auto_git = !needs_approval && ctx.mode == ChatMode::Guardrails && runs_git(&command, Dialect::host());
    // A plugin's run starts from a plain environment first; the profile's
    // harness folders and the chat's secrets are set on top of it.
    let mut env = if ctx.plain_env { crate::context::plain_env_changes() } else { Vec::new() };
    env.extend(ctx.process_env());
    if auto_git {
        env.extend(hardened_git_env());
    }
    let hardened = auto_git.then(|| harden_git_command(&command, Dialect::host()));
    if needs_approval {
        let reason = if labels.is_empty() { "Run command" } else { labels.as_str() };
        if !approve(call, ctx, reason, decision.severity).await {
            return Ok(ToolResult::err(call, "Command not approved by user."));
        }
    }
    let cwd = cwd?;
    let managed = if raw_command.is_some_and(Value::is_string) {
        match ctx.managed_launch(call, &cwd).await {
            Ok(launch) => launch,
            Err(e) => return Ok(ToolResult::err(call, e)),
        }
    } else {
        None
    };
    if ctx.cancel.is_cancelled() {
        return Ok(ToolResult::err(call, "Command canceled before launch."));
    }
    if let Some(launch) = &managed {
        env.clone_from(&launch.env);
        if auto_git {
            env.extend(hardened_git_env());
        }
    }

    let workspace_id = ctx.workspaces.iter().find(|w| w.path == cwd).map(|w| w.id.clone());
    let log_text = |text: &str| {
        if let (Some(sid), Some(log)) = (session(ctx), ctx.command_log.as_ref())
            && !text.is_empty()
        {
            let sanitized = sanitize_for_terminal(text);
            log.append(sid, workspace_id.as_deref(), &sanitized);
            // Per-call event so the transcript card can stream this command's output.
            if let Some(call_id) = ctx.tool_call_id.as_deref() {
                log.append_for_call(sid, call_id, &sanitized);
            }
        }
    };
    // The chat's secrets never reach the Agent commands terminal (#2594).
    let no_secrets = Secrets::new();
    let redactor = StreamRedactor::new(ctx.secrets.as_deref().unwrap_or(&no_secrets));
    let mirror = |text: &str| log_text(&redactor.push(text));
    mirror(&format!("$ {command}\n"));

    // The deny set, hidden from the command's whole process tree where the OS can.
    let confinement = Confinement::from_deny(&ctx.deny);
    let outcome = match raw_command {
        // `exec` validates its argument before spawning anything.
        Some(Value::String(cmd)) => {
            let req = RunRequest {
                command: hardened.as_deref().unwrap_or(cmd),
                cwd: &cwd,
                limits: ctx.limits,
                cancel: &ctx.cancel,
                on_output: &mirror,
                env: &env,
                owner: ctx.session_id.as_deref(),
                confine: Some(managed.as_ref().map_or(&confinement, |scope| &scope.confinement)),
            };
            if hardened.is_none()
                && managed.is_none()
                && let Some(argv) = arg(call, "argv").and_then(|v| checked_argv(cmd, v))
            {
                ctx.runner.run_structured(req, argv).await
            } else {
                ctx.runner.run(req).await
            }
        }
        other => crate::bash::RunOutcome {
            failure: Some(Failure::Error(js::invalid_string_arg("command", other))),
            ..Default::default()
        },
    };

    log_text(&redactor.finish());
    // Redact before the cap, so the cap never cuts a value into a prefix the redaction misses.
    let outcome = match &ctx.secrets {
        Some(s) if !s.is_empty() => crate::bash::RunOutcome {
            stdout: s.redact(&outcome.stdout),
            stderr: s.redact(&outcome.stderr),
            failure: match outcome.failure {
                Some(Failure::Error(message)) => Some(Failure::Error(s.redact(&message))),
                other => other,
            },
            exit_code: outcome.exit_code,
        },
        _ => outcome,
    };
    // cmd did not know a program (`| head` on Windows): one line on what to
    // use instead, after the output (#4761).
    let hint = if Dialect::host() == Dialect::Cmd {
        crate::shell_outcome::not_recognized_hint(&outcome.stderr, &crate::bash::posix_helpers())
            .map(|h| format!("\n{h}"))
            .unwrap_or_default()
    } else {
        String::new()
    };
    // A search that found nothing answered the question; it did not fail (#4760).
    let no_match = outcome.failure == Some(Failure::NonZeroExit)
        && crate::shell_outcome::is_no_match(&command, Dialect::host(), outcome.exit_code, &outcome.stderr);
    // Where the command's `cd` left the shell, for the chat's next command (#4763).
    let moved = match &outcome.failure {
        Some(Failure::Error(_)) => String::new(),
        failure => follow_cd(&command, &cwd, failure.is_none(), ctx),
    };
    let mut result = match outcome.failure {
        _ if no_match => {
            log_text("(no matches)\n");
            let output = if outcome.stdout.trim().is_empty() {
                "(no matches)".to_string()
            } else {
                format!("{}\n(no matches)", outcome.stdout.trim_end())
            };
            ToolResult::ok(call, format!("{cwd_note}{}", fit(call, ctx, &output)))
        }
        None => {
            if arg(call, "splitOutput").and_then(Value::as_bool) == Some(true) {
                let streams = serde_json::json!({"stdout":outcome.stdout,"stderr":outcome.stderr,"exitCode":0,"note":format!("{cwd_note}{hint}")});
                return Ok(ToolResult::ok(call, fit(call, ctx, &streams.to_string())));
            }
            let mut output = outcome.stdout.clone();
            if !outcome.stderr.is_empty() {
                output.push_str("\n[stderr]\n");
                output.push_str(&outcome.stderr);
            }
            let output = fit(call, ctx, &output);
            if outcome.stdout.is_empty() && outcome.stderr.is_empty() {
                log_text("(no output)\n");
            }
            let output = if output.is_empty() { "(no output)" } else { output.as_str() };
            ToolResult::ok(call, format!("{cwd_note}{output}{hint}"))
        }
        // A missing cwd makes the spawn itself fail as "spawn <shell> ENOENT",
        // which reads as the shell or the program being missing. Say what is.
        Some(Failure::Error(message)) if message.contains("ENOENT") && !nodefs::exists(&cwd) => {
            log_text("[command failed]\n");
            ToolResult::err(call, format!("{cwd_note}Directory not found: {cwd}"))
        }
        Some(Failure::Error(message)) => {
            let output = format!("{cwd_note}Command failed: {message}\n{}{}", outcome.stdout, outcome.stderr);
            log_text("[command failed]\n");
            ToolResult::err(call, fit(call, ctx, &output))
        }
        Some(Failure::NonZeroExit) => {
            let code = outcome.exit_code.map_or_else(|| "?".to_string(), |c| c.to_string());
            let output =
                format!("{cwd_note}Command failed (exit code {code}): {command}\n{}{}", outcome.stdout, outcome.stderr);
            log_text("[command failed]\n");
            ToolResult::err(call, format!("{}{hint}", fit(call, ctx, &output)))
        }
        Some(Failure::TimedOut) => {
            let output = format!("{cwd_note}Command timed out: {command}\n{}{}", outcome.stdout, outcome.stderr);
            log_text("[command timed out]\n");
            ToolResult::err(call, fit(call, ctx, &output))
        }
        Some(Failure::Cancelled) => {
            let output = format!("Command cancelled.\n{}{}", outcome.stdout, outcome.stderr);
            log_text("[command cancelled]\n");
            ToolResult::err(call, fit(call, ctx, &output))
        }
    };
    if moved.is_empty() && remembered && result.is_error {
        // A failure in a folder an earlier `cd` chose: say which, as a path may be relative to it.
        result.output = format!("(Ran in {cwd}.)\n{}", result.output);
    }
    result.output.push_str(&moved);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail16_keeps_whole_characters() {
        assert_eq!(tail16("abcdef", 2), "ef");
        assert_eq!(tail16("ab", 5), "ab");
        // A surrogate pair is two units: it is kept whole or left out.
        assert_eq!(tail16("a😀b", 2), "b");
        assert_eq!(tail16("a😀b", 3), "😀b");
        assert_eq!(file_part("chat:1/x"), "chat_1_x");
        assert_eq!(file_part(""), "call");
    }

    #[test]
    fn sanitizes_like_the_ts_mirror() {
        assert_eq!(sanitize_for_terminal("a\r\nb\x1b[0m\x7f\tc😀"), "a\r\nb[0m\tc😀");
    }
}
