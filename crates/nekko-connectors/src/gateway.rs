//! Connectors read through an MCP gateway (Hypergate) instead of a pasted key.
//!
//! A gateway such as Hypergate runs a service's own MCP server and holds its
//! sign-in, so a connector it serves needs nothing from the person: the daemon
//! calls the server's read tool through the gateway and turns the answer into
//! the same resources the key-based read gives. This module is the pure half:
//! which kinds a gateway can serve, the calls to make, and the parsing. The
//! daemon (`nekkod::connectors`) makes the calls on its MCP client.

use crate::js::obj;
use serde_json::{Value, json};

/// The `settings.via` value of a connector entry read through Hypergate.
pub const VIA_HYPERGATE: &str = "hypergate";

/// A connector kind a gateway can serve, and the server's tools for it.
pub struct GatewaySource {
    pub kind: &'static str,
    /// The service's name, for messages.
    pub label: &'static str,
    /// The server's id on the gateway: its tools are `<server>__<tool>`.
    pub server: &'static str,
    /// Lists the signed-in person's open tasks (read-only).
    pub list: &'static str,
    /// Says who the gateway's sign-in is, and where the service is.
    pub whoami: &'static str,
    /// Marks a task done (Next up's write-back).
    pub done: &'static str,
    /// Adds a note to a task (Next up's write-back).
    pub note: &'static str,
}

/// Every kind a gateway can serve today.
pub const SOURCES: &[GatewaySource] = &[GatewaySource {
    kind: "floop",
    label: "Floop",
    server: "floop",
    list: "floop_list",
    whoami: "floop_whoami",
    done: "floop_done",
    note: "floop_note",
}];

pub fn source(kind: &str) -> Option<&'static GatewaySource> {
    SOURCES.iter().find(|s| s.kind == kind)
}

/// Whether a connector entry is read through a gateway rather than with its own token.
pub fn via_gateway(entry: &Value) -> bool {
    entry.pointer("/settings/via").and_then(Value::as_str) == Some(VIA_HYPERGATE)
}

/// The gateway's name for one of a source's tools: `floop__floop_list`.
pub fn tool(src: &GatewaySource, name: &str) -> String {
    format!("{}__{name}", src.server)
}

/// Whether a gateway's tool list (`[{ name }]`) has the source's read tools.
pub fn serves(src: &GatewaySource, tools: &[Value]) -> bool {
    let has = |name: &str| tools.iter().any(|t| t["name"].as_str() == Some(tool(src, name).as_str()));
    has(src.list) && has(src.whoami)
}

/// The arguments for the list call: open tasks assigned to the gateway's sign-in.
pub fn list_args(query: Option<&str>) -> Value {
    let mut args = json!({ "assignee": "me", "limit": 100 });
    if let Some(q) = query.map(str::trim).filter(|q| !q.is_empty()) {
        args["query"] = json!(q);
    }
    args
}

/// Who `floop_whoami` says the sign-in is, and the Floop server, from
/// "Philip (@philip, human) on https://floop.example. This week starts …".
/// The server is kept only when it is https (or http on this computer).
pub fn floop_whoami(text: &str) -> (Option<String>, Option<String>) {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let name = line.split(" (").next().map(str::trim).filter(|n| !n.is_empty() && *n != line).map(str::to_string);
    let site = line
        .split(" on ")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .map(|s| s.trim_end_matches('.').trim_end_matches('/').to_string());
    let site = site.filter(|s| {
        crate::js::parse_url(s).is_some_and(|u| {
            u.protocol == "https:"
                || (u.protocol == "http:" && matches!(u.hostname.as_str(), "localhost" | "127.0.0.1" | "[::1]"))
        })
    });
    (name, site)
}

/// One `floop_list` line, "  #12 in_progress  Fix the nav [A5] @philip": the
/// number, status word, title and project key. `None` for any other line
/// ("No matching tasks.").
fn floop_line(line: &str) -> Option<(String, String, String, Option<String>)> {
    let rest = line.trim().strip_prefix('#')?;
    let (number, rest) = rest.split_once(char::is_whitespace)?;
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let rest = rest.trim_start();
    let (status, rest) = rest.split_once(char::is_whitespace)?;
    let mut title = rest.trim();
    // The owner comes last: "@handle" or "unowned".
    if let Some((before, last)) = title.rsplit_once(char::is_whitespace)
        && (last.starts_with('@') || last == "unowned")
    {
        title = before.trim_end();
    }
    let mut project = None;
    if let Some(open) = title.rfind(" [")
        && title.ends_with(']')
    {
        project = Some(title[open + 2..title.len() - 1].to_string()).filter(|p| !p.is_empty());
        title = title[..open].trim_end();
    }
    if title.is_empty() {
        return None;
    }
    Some((number.to_string(), status.to_string(), title.to_string(), project))
}

fn floop_status(raw: &str) -> &'static str {
    match raw {
        "in_progress" => "in progress",
        "in_review" => "in review",
        "blocked" => "blocked",
        "backlog" => "backlog",
        _ => "to do",
    }
}

/// `floop_list`'s answer as the Floop connector's resources, each with its
/// status, linked to its page when the server is known.
pub fn floop_items(list: &str, site: Option<&str>) -> Vec<Value> {
    list.lines()
        .filter_map(floop_line)
        .filter(|(_, status, _, _)| !matches!(status.as_str(), "done" | "canceled"))
        .map(|(number, status, title, project)| {
            let status = floop_status(&status);
            let subtitle = match &project {
                Some(p) => format!("Floop task \u{b7} {status} \u{b7} {p}"),
                None => format!("Floop task \u{b7} {status}"),
            };
            obj(vec![
                ("id", Some(json!(number))),
                ("title", Some(json!(format!("#{number} {title}")))),
                ("subtitle", Some(json!(subtitle))),
                ("url", site.map(|s| json!(format!("{s}/items/{number}")))),
                ("status", Some(json!(status))),
            ])
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = "   #1 todo           Router selection: Nekko, open-source, or bring your own key [A1] @philip\n\
                        #2136 in_progress    Opening a chat [remounts] it [ENG] @philip\n\
                          #27 backlog        Artifacts: abuse policy [TRUST] unowned\n\
                          #40 blocked        No project here @philip\n\
                          #41 done           Already finished [A1] @philip";

    #[test]
    fn reads_each_task_line_with_its_status_project_and_link() {
        let items = floop_items(LIST, Some("https://floop.example"));
        assert_eq!(items.len(), 4, "a done task is left out");
        assert_eq!(items[0]["id"], "1");
        assert_eq!(items[0]["title"], "#1 Router selection: Nekko, open-source, or bring your own key");
        assert_eq!(items[0]["subtitle"], "Floop task \u{b7} to do \u{b7} A1");
        assert_eq!(items[0]["url"], "https://floop.example/items/1");
        assert_eq!(items[1]["title"], "#2136 Opening a chat [remounts] it");
        assert_eq!(items[1]["status"], "in progress");
        assert_eq!(items[2]["subtitle"], "Floop task \u{b7} backlog \u{b7} TRUST");
        assert_eq!(items[3]["title"], "#40 No project here");
        assert_eq!(items[3]["subtitle"], "Floop task \u{b7} blocked");
    }

    #[test]
    fn no_tasks_and_no_server_read_as_nothing_and_no_link() {
        assert!(floop_items("No matching tasks.", None).is_empty());
        let items = floop_items("#3 todo Write it [A1] @philip", None);
        assert!(items[0].get("url").is_none());
    }

    #[test]
    fn whoami_gives_the_name_and_an_https_server_only() {
        let (name, site) =
            floop_whoami("Philip (@philip, human) on https://floop-nekko.fly.dev. This week starts 2026-12-14.");
        assert_eq!(name.as_deref(), Some("Philip"));
        assert_eq!(site.as_deref(), Some("https://floop-nekko.fly.dev"));
        assert_eq!(floop_whoami("Bot (@bot, agent) on http://evil.example.").1, None);
        assert_eq!(
            floop_whoami("Me (@me, human) on http://localhost:8080.").1.as_deref(),
            Some("http://localhost:8080")
        );
        assert_eq!(floop_whoami("").0, None);
    }

    #[test]
    fn a_gateway_serves_floop_only_with_both_read_tools() {
        let src = source("floop").unwrap();
        let both = [json!({ "name": "floop__floop_list" }), json!({ "name": "floop__floop_whoami" })];
        assert!(serves(src, &both));
        assert!(!serves(src, &both[..1]));
        assert!(via_gateway(&json!({ "settings": { "via": "hypergate" } })));
        assert!(!via_gateway(&json!({ "token": "T" })));
        assert_eq!(list_args(Some("  nav ")), json!({ "assignee": "me", "limit": 100, "query": "nav" }));
    }
}
