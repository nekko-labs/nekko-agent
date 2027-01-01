//! What an unattended workflow run may do with tools (shared/workflow-access.ts).
//!
//! `none` turns every tool off, `read` keeps the file readers, `allowlist`
//! keeps what the step lists in Claude Code's allowed-tools syntax (a shell
//! call runs only when its parsed command matches a `Bash(...)` entry, and
//! `gh`/`git` stay reads), and `workspace` (or no setting) changes nothing.
//! The golden cases in `tests/golden/expected.json` (`workflowAccess`) keep
//! this and the TS the same.

use crate::catalog::catalog;
use serde_json::{Value, json};

/// The file tools `read` access keeps.
pub const READ_TOOLS: &[&str] = &["read_file", "glob", "grep", "list_dir"];
/// Bookkeeping every run keeps: it touches nothing outside the run's chat.
pub const ALWAYS_TOOLS: &[&str] = &["update_plan", "set_chat_title"];

/// `unattendedDenial(tool, reason)`.
pub fn unattended_denial(tool: &str, reason: &str) -> String {
    format!("Denied: unattended automation run ({tool}: {reason})")
}

fn claude_tool(name: &str) -> Option<&'static str> {
    Some(match name {
        "Read" => "read_file",
        "Write" => "write_file",
        "Edit" | "MultiEdit" => "edit_file",
        "Glob" => "glob",
        "Grep" => "grep",
        "LS" => "list_dir",
        "WebFetch" => "fetch_url",
        "Bash" => "bash",
        _ => return None,
    })
}

/// A parsed `Bash(...)` pattern: `None` allows any command.
type BashPattern = Option<(Vec<String>, bool)>;

/// `parseAllowed(entry)`: the Nekko tool, and for bash the pattern.
fn parse_allowed(entry: &str) -> Option<(String, BashPattern)> {
    let text = entry.trim();
    let (name, inner) = match text.find('(') {
        Some(i) if text.ends_with(')') => (&text[..i], Some(&text[i + 1..text.len() - 1])),
        Some(_) => return None,
        None => (text, None),
    };
    let mut chars = name.chars();
    let first_ok = chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_');
    if !first_ok || !chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    if name.starts_with("mcp__") {
        return inner.is_none().then(|| (name.to_string(), None));
    }
    let tool = claude_tool(name)?;
    if tool != "bash" {
        return inner.is_none().then(|| (tool.to_string(), None));
    }
    let Some(inner) = inner else { return Some((tool.to_string(), None)) };
    let mut spec = inner.trim();
    let mut any = false;
    if let Some(s) = spec.strip_suffix(":*") {
        spec = s;
        any = true;
    } else if spec == "*" {
        return Some((tool.to_string(), None));
    } else if let Some(s) = spec.strip_suffix(" *") {
        spec = s;
        any = true;
    }
    let prefix = tokenize_command(spec)?;
    if prefix.is_empty() {
        return None;
    }
    Some((tool.to_string(), Some((prefix, any))))
}

/// `allowlistTools(allowed)`.
pub fn allowlist_tools(allowed: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |t: &str| {
        if !out.iter().any(|o| o == t) {
            out.push(t.to_string());
        }
    };
    for entry in allowed {
        if let Some((tool, _)) = parse_allowed(entry) {
            add(&tool);
            if tool == "bash" {
                add("start_process");
            }
        }
    }
    out
}

/// `workflowToolAllowed(access, name, allowed)`.
pub fn tool_allowed(access: Option<&str>, name: &str, allowed: &[String]) -> bool {
    if ALWAYS_TOOLS.contains(&name) {
        return true;
    }
    match access.unwrap_or("workspace") {
        "none" => false,
        "read" => READ_TOOLS.contains(&name),
        "allowlist" => {
            let tools = allowlist_tools(allowed);
            let has = |t: &str| tools.iter().any(|x| x == t);
            has(name) || ((name == "read_process" || name == "kill_process") && has("start_process"))
        }
        "workspace" => true,
        // An access this build does not know allows nothing (fail closed).
        _ => false,
    }
}

/// `workflowDisabledTools(access, allowed)`: in TOOL_CATEGORY_OF's order.
pub fn disabled_tools(access: Option<&str>, allowed: &[String]) -> Vec<String> {
    if matches!(access, None | Some("workspace")) {
        return Vec::new();
    }
    let names = catalog().tool_categories.keys();
    if access == Some("none") {
        return names.cloned().collect();
    }
    names.filter(|n| !tool_allowed(access, n, allowed)).cloned().collect()
}

/// `tokenizeCommand(command)`.
pub fn tokenize_command(command: &str) -> Option<Vec<String>> {
    if command.chars().any(|c| matches!(c, ';' | '&' | '|' | '<' | '>' | '`' | '$' | '\n' | '\r' | '(' | ')' | '\\')) {
        return None;
    }
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    for ch in command.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                cur.push(ch);
            }
            continue;
        }
        match ch {
            '"' | '\'' => {
                quote = Some(ch);
                in_word = true;
            }
            ' ' | '\t' => {
                if in_word {
                    words.push(std::mem::take(&mut cur));
                }
                cur.clear();
                in_word = false;
            }
            _ => {
                cur.push(ch);
                in_word = true;
            }
        }
    }
    if quote.is_some() {
        return None;
    }
    if in_word {
        words.push(cur);
    }
    Some(words)
}

/// `gluesOptions(command)`: an unquoted wildcard or `{a,b}` the shell could
/// turn into an option that is not in the command as written.
fn glues_options(command: &str) -> bool {
    let (mut quote, mut word, mut brace) = (None::<char>, String::new(), false);
    let mut chars = command.chars().peekable();
    while let Some(ch) = chars.next() {
        if let Some(q) = quote {
            if ch == q {
                quote = None
            } else {
                word.push(ch)
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = Some(ch),
            ' ' | '\t' => (word, brace) = (String::new(), false),
            '*' | '?' | '[' if word.is_empty() || word.starts_with('-') => return true,
            ',' if brace => return true,
            '.' if brace && chars.peek() == Some(&'.') => return true,
            _ => {
                brace |= ch == '{';
                word.push(ch);
            }
        }
    }
    false
}

/// `plainPieces(command)`: the command split at every blank, quotes dropped.
/// `cmd.exe` does not group words with `'`, so an option may hide in one.
fn plain_pieces(command: &str) -> Vec<String> {
    command.replace(['"', '\''], "").split([' ', '\t']).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// `gitOptionViolation(words)`: an option that writes a file or runs a
/// program, shortened or not (git accepts any clear beginning of a name).
fn git_option_violation(words: &[String]) -> bool {
    const REFUSED: &[&str] = &["--output", "--upload-pack", "--exec", "--receive-pack", "--ext-diff", "--textconv"];
    words.iter().any(|w| {
        let name = w.split('=').next().unwrap_or_default();
        // `--text` is an option of its own.
        name.len() > 2 && name != "--text" && REFUSED.iter().any(|r| name.starts_with(r) || r.starts_with(name))
    })
}

/// `readsEnvironment(filter)`: a jq filter that names the environment.
fn reads_environment(filter: &str) -> bool {
    filter
        .split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.')))
        .any(|w| w == "env" || w == "ENV" || w.starts_with("env.") || w.starts_with("ENV."))
}

/// `otherHost(repo)`: `HOST/OWNER/REPO` or an address, for a host that is not github.com.
fn other_host(repo: &str) -> bool {
    let named = match repo.split_once("://") {
        Some((_, rest)) => rest,
        None if repo.contains('@') || repo.split('/').count() > 2 => repo,
        None => return false,
    };
    !named.starts_with("github.com/")
}

/// `ghOptionViolation(words)`: for `gh pr view|diff|checks`, `gh repo view`
/// and `gh api`: another host, an environment read or, for `api`, an option
/// not known to only read.
fn gh_option_violation(words: &[String]) -> Option<&'static str> {
    const HOST: &str = "gh may only read from github.com";
    const OPTION: &str = "gh option not allowed";
    let api = words.get(1).is_some_and(|w| w == "api");
    let repo_view = words.get(1).is_some_and(|w| w == "repo");
    let mut i = if api { 2 } else { 3 };
    while i < words.len() {
        let w = words[i].as_str();
        i += 1;
        let (name, attached) = if let Some(long) = w.strip_prefix("--") {
            match long.split_once('=') {
                Some((n, v)) => (n.to_string(), Some(v.to_string())),
                None => (long.to_string(), None),
            }
        } else if w.len() > 1 && w.starts_with('-') {
            // A cluster: letters without a value, then maybe one with it.
            let cluster = w[1..].trim_start_matches(if api { &['i'][..] } else { &['c', 'w'][..] });
            let Some(c) = cluster.chars().next() else { continue };
            let rest = &cluster[c.len_utf8()..];
            let rest = rest.strip_prefix('=').unwrap_or(rest);
            (c.to_string(), (!rest.is_empty()).then(|| rest.to_string()))
        } else {
            let elsewhere = if api { w.contains("://") } else { (repo_view || w.contains("://")) && other_host(w) };
            if elsewhere {
                return Some(HOST);
            }
            continue;
        };
        if api && matches!(name.as_str(), "include" | "paginate" | "slurp" | "silent") && attached.is_none() {
            continue;
        }
        let value = attached.clone().or_else(|| words.get(i).cloned()).unwrap_or_default();
        match name.as_str() {
            "q" | "jq" if reads_environment(&value) => return Some(OPTION),
            "R" | "repo" if !api && other_host(&value) => return Some(HOST),
            _ if !api => continue,
            "q" | "jq" | "t" | "template" | "cache" | "p" | "preview" => {}
            // Any other method was refused before.
            "X" | "method" if value.eq_ignore_ascii_case("get") => {}
            "H" | "header" if value.to_ascii_lowercase().starts_with("accept:") => {}
            _ => return Some(OPTION),
        }
        if attached.is_none() {
            i += 1;
        }
    }
    None
}

/// `fetchesFromRemote(word)`: a remote's name or a refspec, not an address:
/// no scheme, no `host:path`, no path on this computer.
fn fetches_from_remote(word: &str) -> bool {
    !word.contains("::")
        && !word.contains("://")
        && !word.contains('@')
        && !word.starts_with(['.', '/', '~'])
        && word.split_once(':').is_none_or(|(from, _)| {
            let from = from.trim_start_matches('+');
            from.starts_with("refs/") || from.starts_with("pull/") || from.is_empty()
        })
}

const GIT_READ: &[&str] = &["diff", "log", "show", "status", "rev-parse", "fetch"];

/// `readOnlyViolation(words)`.
pub fn read_only_violation(words: &[String]) -> Option<&'static str> {
    let bin = words.first().map(|w| w.rsplit('/').next().unwrap_or(w)).unwrap_or("");
    let at = |i: usize| words.get(i).map(String::as_str).unwrap_or("");
    if bin == "gh" {
        let (group, sub) = (at(1), at(2));
        if (group == "pr" && matches!(sub, "view" | "diff" | "checks")) || (group == "repo" && sub == "view") {
            return gh_option_violation(words);
        }
        if group == "api" {
            for i in 2..words.len() {
                let w = words[i].as_str();
                let method = if w == "-X" || w == "--method" {
                    words.get(i + 1).map(String::as_str)
                } else if let Some(m) = w.strip_prefix("--method=") {
                    Some(m)
                } else if w.starts_with("-X") && w.len() > 2 {
                    Some(&w[2..])
                } else {
                    None
                };
                if method.is_some_and(|m| m.to_uppercase() != "GET") {
                    return Some("gh api may only GET");
                }
                let field = matches!(w, "-f" | "-F" | "--field" | "--raw-field" | "--input")
                    || ((w.starts_with("-f") || w.starts_with("-F")) && w.chars().count() > 2)
                    || w.starts_with("--field=")
                    || w.starts_with("--raw-field=")
                    || w.starts_with("--input=");
                if field {
                    return Some("gh api may not send fields or input");
                }
            }
            return gh_option_violation(words);
        }
        return Some("gh is limited to pr view|diff|checks, repo view and api GETs");
    }
    if bin == "git" {
        let sub = at(1);
        if sub.is_empty() || !GIT_READ.contains(&sub) {
            return Some("git is limited to diff, log, show, status, rev-parse and fetch");
        }
        if git_option_violation(words) {
            return Some("git option not allowed");
        }
        // Git also takes an address where it expects a remote's name.
        if sub == "fetch" && !words[2..].iter().filter(|w| !w.starts_with('-')).all(|w| fetches_from_remote(w)) {
            return Some("git may only fetch from a named remote");
        }
        return None;
    }
    None
}

/// What an untrusted pull request's run keeps of an allowlist: the file
/// readers and `gh`/`git` commands (held to reads by [`read_only_violation`]).
/// Everything that could run the PR's own code goes: any other command
/// (package managers, build tools, linters, scripts), writes, the web, MCP.
pub fn untrusted_allowlist(allowed: &[String]) -> Vec<String> {
    allowed
        .iter()
        .filter(|entry| match parse_allowed(entry) {
            Some((tool, None)) => READ_TOOLS.contains(&tool.as_str()),
            Some((tool, Some((prefix, _)))) => {
                tool == "bash" && matches!(prefix.first().map(String::as_str), Some("gh" | "git"))
            }
            None => false,
        })
        .cloned()
        .collect()
}

/// `commandAllowed(command, allowed)`: `Ok(())` or the reason.
pub fn command_allowed(command: &str, allowed: &[String]) -> Result<(), String> {
    let words = match tokenize_command(command) {
        Some(w) if !w.is_empty() => w,
        _ => {
            return Err(
                "only a single plain command can match the allowlist (no chaining, substitution or redirection)".into(),
            );
        }
    };
    if let Some(v) = read_only_violation(&words) {
        return Err(v.into());
    }
    let bin = words[0].rsplit('/').next().unwrap_or_default();
    if matches!(bin, "gh" | "git") {
        if glues_options(command) {
            return Err("gh and git may not use wildcards or braces that could add an option".into());
        }
        if bin == "git" && git_option_violation(&plain_pieces(command)) {
            return Err("git option not allowed".into());
        }
    }
    for entry in allowed {
        let Some((tool, pattern)) = parse_allowed(entry) else { continue };
        if tool != "bash" {
            continue;
        }
        let Some((prefix, any)) = pattern else { return Ok(()) };
        if words.len() < prefix.len() || (!any && words.len() != prefix.len()) {
            continue;
        }
        if prefix.iter().zip(&words).all(|(p, w)| p == w) {
            return Ok(());
        }
    }
    Err("command does not match the step's allowed tools".into())
}

/// `workflowToolDecision(session, call)`, as JSON: `{kind:"allow"}`,
/// `{kind:"auto"}` or `{kind:"deny", reason}`.
pub fn tool_decision(session: &Value, call: &Value) -> Value {
    let access = session.get("toolAccess").and_then(Value::as_str);
    let name = call.get("name").and_then(Value::as_str).unwrap_or("");
    let allowed: Vec<String> = session
        .get("allowedTools")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    let Some(access) = access.filter(|a| *a != "workspace") else { return json!({ "kind": "allow" }) };
    if ALWAYS_TOOLS.contains(&name) {
        return json!({ "kind": "allow" });
    }
    if !tool_allowed(Some(access), name, &allowed) {
        let label = if access == "allowlist" {
            "not in the step's allowed tools".to_string()
        } else {
            format!("not available with {} tool access", if access == "none" { "no" } else { "read-only" })
        };
        return json!({ "kind": "deny", "reason": unattended_denial(name, &label) });
    }
    if access == "read" {
        return json!({ "kind": "allow" });
    }
    if name == "bash" || name == "start_process" {
        let command = call.pointer("/input/command").and_then(Value::as_str).unwrap_or("");
        return match command_allowed(command, &allowed) {
            Ok(()) => json!({ "kind": "auto" }),
            Err(r) => json!({ "kind": "deny", "reason": unattended_denial(name, &r) }),
        };
    }
    json!({ "kind": "auto" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_untrusted_pr_keeps_only_reads() {
        let nyaa: Vec<String> = ["Bash(gh:*)", "Bash(git:*)", "Bash(pnpm:*)", "Bash(npm:*)", "Read", "Grep", "Glob"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(untrusted_allowlist(&nyaa), ["Bash(gh:*)", "Bash(git:*)", "Read", "Grep", "Glob"]);
        let wide: Vec<String> = ["Bash", "Bash(*)", "Write", "Edit", "WebFetch", "mcp__x", "Bash(make test)", "LS"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(untrusted_allowlist(&wide), ["LS"]);
        // What is left still holds gh and git to reads.
        let left = untrusted_allowlist(&nyaa);
        assert!(command_allowed("gh pr diff 12", &left).is_ok());
        assert!(command_allowed("pnpm audit", &left).is_err());
        assert!(command_allowed("git push", &left).is_err());
        assert!(command_allowed("git fetch origin main", &left).is_ok());
        assert!(command_allowed("git fetch --upload-pac=x origin", &left).is_err());
        assert!(command_allowed("git log -1 {--output=out,HEAD}", &left).is_err());
    }
}
