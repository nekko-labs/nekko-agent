//! Path resolution and the workspace jail (`resolvePath`, `assertInJail`,
//! `asksEverything` in `packages/host/src/tools.ts`).
//!
//! The jail checks the resolved strings first: a target is inside a root when
//! `relative(root, target)` is empty, or neither starts with `..` nor is
//! absolute. That rule has a quirk kept on purpose: a child literally named
//! `..foo` reads as outside. A target that passes is then checked again on
//! the filesystem: the deepest existing ancestor of the target and of each
//! root are canonicalized, so a symlink or junction inside a workspace that
//! points outside it is refused (issue #550).

use crate::context::{ChatMode, SandboxMode, ToolContext};
use crate::js;
use crate::nodefs;
use crate::path::{self, native};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Whether a mutating tool needs an up-front confirm in this mode.
pub fn asks_everything(ctx: &ToolContext) -> bool {
    ctx.mode == ChatMode::Ask || ctx.sandbox_mode == SandboxMode::AskEverything
}

/// The first workspace's path, as settings hold it (not resolved).
pub fn first_workspace(ctx: &ToolContext) -> Option<&str> {
    ctx.workspaces.first().map(|w| w.path.as_str())
}

pub fn process_cwd() -> String {
    path::process_cwd()
}

/// `resolvePath(p)`: absolute paths are normalized, relative ones resolve
/// against the chat's directory, else the first workspace, else the process's.
pub fn resolve_path(p: Option<&Value>, ctx: &ToolContext) -> Result<String, String> {
    let Some(Value::String(p)) = p else { return Err(js::invalid_string_arg("path", p)) };
    let base = ctx.default_cwd.clone().or_else(|| first_workspace(ctx).map(str::to_string)).unwrap_or_else(process_cwd);
    Ok(if native::is_absolute(p) { native::resolve(&[p]) } else { native::resolve(&[&base, p]) })
}

/// The string rule: `relative(root, target)` is empty, or neither starts
/// with `..` nor is absolute.
fn within(root: &str, target: &str) -> bool {
    let rel = native::relative(root, target);
    rel.is_empty() || (!rel.starts_with("..") && !native::is_absolute(&rel))
}

/// `std::fs::canonicalize` without the `\\?\` prefix Windows adds.
fn canonical(p: &Path) -> Option<PathBuf> {
    let c = std::fs::canonicalize(p).ok()?;
    let s = c.to_string_lossy();
    Some(PathBuf::from(
        s.strip_prefix(r"\\?\UNC\")
            .map(|rest| format!(r"\\{rest}"))
            .unwrap_or_else(|| s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()),
    ))
}

/// Where a path really is: its deepest existing ancestor canonicalized (links
/// followed), with the part that does not exist yet appended as given. A path
/// with no existing ancestor at all is returned as is.
pub fn real_location(p: &str) -> String {
    let mut existing = Path::new(p);
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    loop {
        if let Some(c) = canonical(existing) {
            let mut out = c;
            for part in rest.iter().rev() {
                out.push(part);
            }
            return native::resolve(&[&out.to_string_lossy()]);
        }
        match (existing.file_name(), existing.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name);
                existing = parent;
            }
            _ => return native::resolve(&[p]),
        }
    }
}

/// `assertInJail(target)`.
pub fn assert_in_jail(target: &str, ctx: &ToolContext) -> Result<(), String> {
    if ctx.sandbox_mode != SandboxMode::WorkspaceJail {
        return Ok(());
    }
    let mut roots: Vec<String> = ctx.workspaces.iter().map(|w| native::resolve(&[&w.path])).collect();
    // Nothing to jail against yet.
    if roots.is_empty() {
        return Ok(());
    }
    for root in [&ctx.app_data_root, &ctx.shared_data_root].into_iter().flatten() {
        roots.push(native::resolve(&[root]));
    }
    let outside = || {
        Err(format!(
            "Sandbox: {target} is outside the workspace folders. Add the folder or switch sandbox mode in Settings."
        ))
    };
    // Fast first pass on the strings; anything that fails here is outside.
    if !roots.iter().any(|root| within(root, target)) {
        return outside();
    }
    // Then on the filesystem: a link inside a root may point anywhere.
    let real_target = real_location(target);
    if roots.iter().any(|root| within(&real_location(root), &real_target)) { Ok(()) } else { outside() }
}

/// Whether `target` is inside one of the read-only roots, on the strings or
/// once links are followed.
fn in_read_only(target: &str, ctx: &ToolContext) -> bool {
    if ctx.read_only_roots.is_empty() {
        return false;
    }
    let real_target = real_location(target);
    ctx.read_only_roots.iter().any(|r| {
        let root = native::resolve(&[r]);
        within(&root, target) || within(&real_location(&root), &real_target)
    })
}

/// A read: the jail, or one of the read-only roots.
pub fn assert_readable(target: &str, ctx: &ToolContext) -> Result<(), String> {
    if in_read_only(target, ctx) { Ok(()) } else { assert_in_jail(target, ctx) }
}

/// A write: never into a read-only root, then the jail.
pub fn assert_writable(target: &str, ctx: &ToolContext) -> Result<(), String> {
    if in_read_only(target, ctx) {
        return Err(format!("Read-only: {target} is in a folder this chat may read but not change."));
    }
    assert_in_jail(target, ctx)
}

/// When a model provides a relative path whose first segment repeats the
/// workspace folder's own name, resolve it to the stripped path instead.
///
/// Small models (issue #3829) often prefix a relative path with the workspace
/// folder name: workspace `…/agent-bench`, model calls
/// `read_file { path: "agent-bench/test.js" }`, which resolves to
/// `…/agent-bench/agent-bench/test.js` and fails. This function detects that
/// pattern and silently corrects it.
///
/// Returns `Some((stripped_path, note_line))` when the correction applies, or
/// `None` when the path is used as-is. The `note_line` is a short
/// human-readable string the tool handler should prepend to its result so the
/// model learns which path was actually used.
///
/// Safety invariants:
/// - `original` being absolute bypasses the correction; only relative inputs
///   from the model are rerouted.
/// - The literal doubled path always wins when it exists on disk: a real
///   nested folder with the same name as its parent is never rerouted.
/// - The stripped path is always a child of the workspace root, so no jail
///   escape is possible. Callers still run `assert_readable` / `assert_writable`
///   on the returned path for defence in depth.
/// - `for_write` = true means creating a new file is acceptable: the stripped
///   path's parent must exist (or the path itself, for overwrites). `false`
///   means the stripped path itself must already exist (reads and edits).
pub fn strip_doubled_workspace_prefix(
    resolved: &str,
    original: &str,
    ctx: &ToolContext,
    for_write: bool,
) -> Option<(String, String)> {
    // Only relative inputs from the model are candidates.
    if native::is_absolute(original) {
        return None;
    }

    // Need a workspace root to compare against.
    let root_raw = ctx.default_cwd.as_deref().or_else(|| first_workspace(ctx))?;
    let root = native::resolve(&[root_raw]);

    // The root's leaf name, e.g. "agent-bench" or "nekko-nekko-fix-bug-r1".
    let root_name = native::basename(&root);
    if root_name.is_empty() {
        return None;
    }

    // Relative path from the workspace root to the resolved path.
    // Must be a non-empty path that stays inside the workspace.
    let rel = native::relative(&root, resolved);
    if rel.is_empty() || rel.starts_with("..") || native::is_absolute(&rel) {
        return None;
    }

    // Extract the first path segment from the relative string.
    let first_seg = Path::new(&rel).components().next().and_then(|c| c.as_os_str().to_str())?.to_owned();

    // Windows paths are case-insensitive.
    #[cfg(windows)]
    let name_matches = first_seg.eq_ignore_ascii_case(&root_name);
    #[cfg(not(windows))]
    let name_matches = first_seg == root_name;

    if !name_matches {
        return None;
    }

    // Build the stripped path: workspace root + everything after the doubled name.
    // When rest is empty the model addressed the workspace root itself via
    // "workspace-name/workspace-name", which strips back to the workspace root.
    let rel_path = Path::new(&rel);
    let mut comps = rel_path.components();
    comps.next(); // consume the doubled first segment
    let rest: PathBuf = comps.collect();

    let stripped = if rest.as_os_str().is_empty() {
        root.clone()
    } else {
        native::resolve(&[&Path::new(&root).join(&rest).to_string_lossy()])
    };

    // If the literal doubled path already exists on disk, leave it alone.
    if nodefs::exists(resolved) {
        return None;
    }

    // The stripped path must be accessible for the intended operation.
    let accessible = if for_write {
        nodefs::exists(&stripped)
            || Path::new(&stripped).parent().is_some_and(|par| nodefs::exists(&par.to_string_lossy()))
    } else {
        nodefs::exists(&stripped)
    };

    if !accessible {
        return None;
    }

    Some((stripped.clone(), format!("(Note: used {stripped} in place of {resolved})\n")))
}
