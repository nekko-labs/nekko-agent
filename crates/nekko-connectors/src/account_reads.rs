//! What a connector account's sign-in reads (#4973, decision 0183): the live
//! lists a person picks from (`choices`: calendars, folders, sites, projects,
//! teams, boards, servers) and the resources chat context and the Connectors
//! page read (`fetch`), for the kinds that sign in. Each call takes the access
//! token it needs for that call and keeps nothing.
//!
//! A selection is `{ labels | calendars | folders | teams | sites | projects |
//! boards | servers: [ids] }` (a Jira site with none of its projects listed
//! in `projects` is read whole); empty or absent means everything the sign-in reaches.

use crate::http::{Http, Request, Response};
use crate::js::{self, arr, encode_uri_component, iso_string, obj};
use serde_json::{Value, json};

const DAY_MS: f64 = 86_400_000.0;
/// Most of a selection or a list one read goes through, so a large account stays quick.
const MAX_SOURCES: usize = 5;
/// How many of the newest Google Docs a read brings the text of, and how much of each.
const DOC_TEXTS: usize = 5;
const DOC_CHARS: usize = 4000;

/// A value as text; a missing one is empty, not "undefined".
fn st(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(v) => nekko_js::display(v),
    }
}

fn bearer(token: &str) -> String {
    format!("Bearer {token}")
}

async fn get(http: &dyn Http, url: &str, token: &str, label: &str) -> Result<Value, String> {
    let auth = bearer(token);
    let res = http.send(Request::get(url, &[("Authorization", &auth), ("Accept", "application/json")])).await?;
    parsed(&res, label)
}

fn parsed(res: &Response, label: &str) -> Result<Value, String> {
    if !res.ok() {
        return Err(format!("{label} {}", res.status));
    }
    js::parse_json(&res.body)
}

fn text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The ids a selection holds under `key`.
pub fn chosen(selection: &Value, key: &str) -> Vec<String> {
    selection
        .get(key)
        .and_then(Value::as_array)
        .map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

fn choice(id: Option<String>, name: Option<String>, detail: Option<String>, parent: Option<&str>) -> Option<Value> {
    let id = id?;
    Some(obj(vec![
        ("name", Some(json!(name.unwrap_or_else(|| id.clone())))),
        ("id", Some(json!(id))),
        ("detail", detail.map(Value::String)),
        ("parent", parent.map(|p| json!(p))),
    ]))
}

fn linear_body(query: &str) -> String {
    json!({ "query": query }).to_string()
}

async fn linear_post(http: &dyn Http, token: &str, body: String) -> Result<Value, String> {
    let auth = bearer(token);
    let res = http
        .send(Request::post(
            "https://api.linear.app/graphql",
            &[("Content-Type", "application/json"), ("Authorization", &auth)],
            Some(body),
        ))
        .await?;
    parsed(&res, "Linear")
}

/// What can be chosen inside `kind` on an account, as `[{ id, name, detail?, parent? }]`.
pub async fn choices(
    http: &dyn Http,
    kind: &str,
    token: &str,
    parent: Option<&str>,
    app_key: &str,
) -> Result<Vec<Value>, String> {
    let list = |items: Option<&Value>, f: &dyn Fn(&Value) -> Option<Value>| -> Vec<Value> {
        arr(items).iter().filter_map(f).collect()
    };
    match kind {
        "gcal" => {
            let j = get(
                http,
                "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100",
                token,
                "Google Calendar",
            )
            .await?;
            Ok(list(j.get("items"), &|c| {
                let primary = c.get("primary").and_then(Value::as_bool) == Some(true);
                choice(text(c.get("id")), text(c.get("summary")), primary.then(|| "Primary".to_string()), None)
            }))
        }
        "gdrive" => {
            let q = "'root' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false";
            let url = format!(
                "https://www.googleapis.com/drive/v3/files?pageSize=100&orderBy=name&fields=files(id,name)&q={}",
                encode_uri_component(q)
            );
            let j = get(http, &url, token, "Google Drive").await?;
            Ok(list(j.get("files"), &|f| choice(text(f.get("id")), text(f.get("name")), None, None)))
        }
        "outlookcal" => {
            let j = get(http, "https://graph.microsoft.com/v1.0/me/calendars?$top=100", token, "Graph").await?;
            Ok(list(j.get("value"), &|c| {
                choice(text(c.get("id")), text(c.get("name")), text(c.pointer("/owner/address")), None)
            }))
        }
        "teams" => {
            let j = get(http, "https://graph.microsoft.com/v1.0/me/joinedTeams", token, "Graph").await?;
            Ok(list(j.get("value"), &|t| {
                choice(text(t.get("id")), text(t.get("displayName")), text(t.get("description")), None)
            }))
        }
        "onedrive" => {
            let j = get(
                http,
                "https://graph.microsoft.com/v1.0/me/drive/root/children?$top=200&$select=id,name,folder",
                token,
                "Graph",
            )
            .await?;
            Ok(list(j.get("value"), &|f| {
                f.get("folder").filter(|x| !x.is_null())?;
                choice(text(f.get("id")), text(f.get("name")), None, None)
            }))
        }
        "jira" => match parent.filter(|p| !p.is_empty()) {
            None => {
                let j =
                    get(http, "https://api.atlassian.com/oauth/token/accessible-resources", token, "Atlassian").await?;
                Ok(list(Some(&j), &|s| {
                    let host = text(s.get("url")).map(|u| u.trim_start_matches("https://").to_string());
                    choice(text(s.get("id")), text(s.get("name")), host, None)
                }))
            }
            Some(site) => {
                let url = format!(
                    "https://api.atlassian.com/ex/jira/{}/rest/api/3/project/search?maxResults=100&orderBy=name",
                    encode_uri_component(site)
                );
                let j = get(http, &url, token, "Jira").await?;
                // A project is picked by its key, which JQL takes.
                Ok(list(j.get("values"), &|p| {
                    choice(text(p.get("key")), text(p.get("name")), text(p.get("key")), Some(site))
                }))
            }
        },
        "linear" => {
            let j = linear_post(http, token, linear_body("{ teams(first: 100) { nodes { id name key } } }")).await?;
            Ok(list(j.pointer("/data/teams/nodes"), &|t| {
                choice(text(t.get("id")), text(t.get("name")), text(t.get("key")), None)
            }))
        }
        "trello" => {
            let url = format!(
                "https://api.trello.com/1/members/me/boards?filter=open&fields=name,desc&key={}&token={}",
                encode_uri_component(app_key),
                encode_uri_component(token)
            );
            let res = http.send(Request::get(url, &[("Accept", "application/json")])).await?;
            let j = parsed(&res, "Trello")?;
            Ok(list(Some(&j), &|b| {
                choice(
                    text(b.get("id")),
                    text(b.get("name")),
                    text(b.get("desc")).map(|d| d.chars().take(80).collect()),
                    None,
                )
            }))
        }
        "discord" => {
            let j = get(http, "https://discord.com/api/v10/users/@me/guilds", token, "Discord").await?;
            Ok(list(Some(&j), &|g| {
                let owner = g.get("owner").and_then(Value::as_bool) == Some(true);
                choice(text(g.get("id")), text(g.get("name")), owner.then(|| "Owner".to_string()), None)
            }))
        }
        // Mail has nothing to pick: it reads the inbox.
        "gmail" | "outlook" => Ok(Vec::new()),
        // Slack reads the channels the person is in or can see; there is nothing to narrow yet.
        "slack" => Ok(Vec::new()),
        other => Err(format!("{other} has nothing to choose.")),
    }
}

/// One account's read of a product.
pub struct Read<'a> {
    pub kind: &'a str,
    pub token: &'a str,
    pub query: Option<&'a str>,
    pub selection: &'a Value,
    /// Trello's public API key.
    pub app_key: &'a str,
    /// Now, in milliseconds: the calendars' window starts here.
    pub now_ms: f64,
}

fn item(id: Option<&Value>, title: String, subtitle: String, url: Option<&Value>, body: String) -> Value {
    obj(vec![
        ("id", Some(json!(st(id)))),
        ("title", Some(json!(title))),
        ("subtitle", Some(json!(subtitle))),
        ("url", url.filter(|u| !u.is_null()).cloned()),
        ("body", Some(json!(body))),
    ])
}

/// A Google Doc as plain text (Drive's export), cut to `DOC_CHARS`; empty when it can't be read.
async fn doc_text(http: &dyn Http, token: &str, id: &str) -> String {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return String::new();
    }
    let url = format!("https://www.googleapis.com/drive/v3/files/{id}/export?mimeType=text/plain");
    match http.send(Request::get(url, &[("Authorization", &bearer(token))])).await {
        Ok(res) if res.ok() => res.body.trim_start_matches('\u{feff}').trim().chars().take(DOC_CHARS).collect(),
        _ => String::new(),
    }
}

fn keep_matching(items: Vec<Value>, query: Option<&str>) -> Vec<Value> {
    let q = query.map(|q| q.trim().to_lowercase()).unwrap_or_default();
    if q.is_empty() {
        return items;
    }
    items
        .into_iter()
        .filter(|i| {
            let hay = format!("{}\n{}", st(i.get("title")), st(i.get("body"))).to_lowercase();
            hay.contains(&q)
        })
        .collect()
}

fn when(v: Option<&Value>) -> String {
    // Google: { dateTime | date }; Graph: { dateTime, timeZone }.
    let t = text(v.and_then(|v| v.get("dateTime"))).or_else(|| text(v.and_then(|v| v.get("date")))).unwrap_or_default();
    js::slice16(&t.replacen('T', " ", 1), 16).to_string()
}

/// `fetch`'s answer for an account: `[{ id, title, subtitle, url?, body }]`.
pub async fn fetch(http: &dyn Http, r: &Read<'_>) -> Result<Value, String> {
    let (token, sel) = (r.token, r.selection);
    let window = |days: f64| {
        (iso_string(r.now_ms).unwrap_or_default(), iso_string(r.now_ms + days * DAY_MS).unwrap_or_default())
    };
    let items: Vec<Value> = match r.kind {
        "gmail" => {
            let mut q = r.query.map(|q| format!("&q={}", encode_uri_component(q))).unwrap_or_default();
            for label in chosen(sel, "labels") {
                q.push_str(&format!("&labelIds={}", encode_uri_component(&label)));
            }
            let list = get(
                http,
                &format!("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=20{q}"),
                token,
                "Gmail",
            )
            .await?;
            let mut out = Vec::new();
            for m in arr(list.get("messages")).iter().take(10) {
                let id = st(m.get("id"));
                let url = format!(
                    "https://gmail.googleapis.com/gmail/v1/users/me/messages/{}?format=metadata&metadataHeaders=Subject&metadataHeaders=From",
                    encode_uri_component(&id)
                );
                let detail = get(http, &url, token, "Gmail").await.unwrap_or(Value::Null);
                let header = |name: &str| {
                    arr(detail.pointer("/payload/headers"))
                        .iter()
                        .find(|h| st(h.get("name")).eq_ignore_ascii_case(name))
                        .map(|h| st(h.get("value")))
                        .unwrap_or_default()
                };
                let subject = header("Subject");
                let title = if subject.is_empty() { format!("Message {id}") } else { subject };
                out.push(item(m.get("id"), title, header("From"), None, st(detail.get("snippet"))));
            }
            out
        }
        "gdrive" => {
            let mut clauses = vec!["trashed=false".to_string()];
            let folders = chosen(sel, "folders");
            if !folders.is_empty() {
                let any: Vec<String> =
                    folders.iter().map(|f| format!("'{}' in parents", f.replace('\'', ""))).collect();
                clauses.push(format!("({})", any.join(" or ")));
            }
            if let Some(q) = r.query {
                clauses.push(format!("name contains '{}'", q.replace(['\'', '\\'], "")));
            }
            let url = format!(
                "https://www.googleapis.com/drive/v3/files?pageSize=20&orderBy=modifiedTime%20desc&fields=files(id,name,mimeType,webViewLink)&q={}",
                encode_uri_component(&clauses.join(" and "))
            );
            let j = get(http, &url, token, "Drive").await?;
            arr(j.get("files"))
                .iter()
                .map(|f| {
                    item(f.get("id"), st(f.get("name")), st(f.get("mimeType")), f.get("webViewLink"), String::new())
                })
                .collect()
        }
        // Google Docs: the account's documents, newest edit first, the first few with their text.
        "gdocs" => {
            let mut clauses =
                vec!["trashed=false".to_string(), "mimeType='application/vnd.google-apps.document'".to_string()];
            if let Some(q) = r.query {
                clauses.push(format!("name contains '{}'", q.replace(['\'', '\\'], "")));
            }
            let url = format!(
                "https://www.googleapis.com/drive/v3/files?pageSize=20&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime,webViewLink)&q={}",
                encode_uri_component(&clauses.join(" and "))
            );
            let j = get(http, &url, token, "Google Docs").await?;
            let files = arr(j.get("files"));
            let texts = futures_util::future::join_all(
                files.iter().take(DOC_TEXTS).map(|f| async move { doc_text(http, token, &st(f.get("id"))).await }),
            )
            .await;
            files
                .iter()
                .enumerate()
                .map(|(i, f)| {
                    let edited = st(f.get("modifiedTime")).chars().take(10).collect::<String>();
                    let subtitle = if edited.is_empty() {
                        "Google Doc".to_string()
                    } else {
                        format!("Google Doc \u{b7} edited {edited}")
                    };
                    let body = texts.get(i).cloned().unwrap_or_default();
                    item(f.get("id"), st(f.get("name")), subtitle, f.get("webViewLink"), body)
                })
                .collect()
        }
        "gcal" => {
            let (from, to) = window(14.0);
            let mut calendars = chosen(sel, "calendars");
            if calendars.is_empty() {
                calendars.push("primary".into());
            }
            let mut out = Vec::new();
            let mut first_err = None;
            for c in calendars.iter().take(MAX_SOURCES) {
                let url = format!(
                    "https://www.googleapis.com/calendar/v3/calendars/{}/events?singleEvents=true&orderBy=startTime&maxResults=25&timeMin={}&timeMax={}",
                    encode_uri_component(c),
                    encode_uri_component(&from),
                    encode_uri_component(&to)
                );
                match get(http, &url, token, "Google Calendar").await {
                    Ok(j) => {
                        for e in arr(j.get("items")) {
                            let title = text(e.get("summary")).unwrap_or_else(|| "(No title)".into());
                            let start = when(e.get("start"));
                            out.push(item(
                                e.get("id"),
                                title,
                                format!("Event {start}"),
                                e.get("htmlLink"),
                                st(e.get("description")),
                            ));
                        }
                    }
                    Err(e) => first_err = first_err.or(Some(e)),
                }
            }
            if out.is_empty()
                && let Some(e) = first_err
            {
                return Err(e);
            }
            out
        }
        "outlook" => {
            let search = r
                .query
                .map(|q| format!("&$search=%22{}%22", encode_uri_component(&q.replace('"', ""))))
                .unwrap_or_default();
            let order = if search.is_empty() { "&$orderby=receivedDateTime%20desc" } else { "" };
            let url = format!(
                "https://graph.microsoft.com/v1.0/me/messages?$top=20&$select=id,subject,from,receivedDateTime,bodyPreview,webLink{order}{search}"
            );
            let j = get(http, &url, token, "Graph").await?;
            arr(j.get("value"))
                .iter()
                .map(|m| {
                    let from = text(m.pointer("/from/emailAddress/name"))
                        .or_else(|| text(m.pointer("/from/emailAddress/address")))
                        .unwrap_or_default();
                    let title = text(m.get("subject")).unwrap_or_else(|| "(No subject)".into());
                    item(m.get("id"), title, from, m.get("webLink"), st(m.get("bodyPreview")))
                })
                .collect()
        }
        "outlookcal" => {
            let (from, to) = window(14.0);
            let calendars = chosen(sel, "calendars");
            let bases: Vec<String> = if calendars.is_empty() {
                vec!["https://graph.microsoft.com/v1.0/me".into()]
            } else {
                calendars
                    .iter()
                    .take(MAX_SOURCES)
                    .map(|c| format!("https://graph.microsoft.com/v1.0/me/calendars/{}", encode_uri_component(c)))
                    .collect()
            };
            let mut out = Vec::new();
            let mut first_err = None;
            for base in bases {
                let url = format!(
                    "{base}/calendarView?startDateTime={}&endDateTime={}&$top=25&$orderby=start/dateTime&$select=id,subject,start,webLink,bodyPreview",
                    encode_uri_component(&from),
                    encode_uri_component(&to)
                );
                match get(http, &url, token, "Graph").await {
                    Ok(j) => {
                        for e in arr(j.get("value")) {
                            let title = text(e.get("subject")).unwrap_or_else(|| "(No title)".into());
                            out.push(item(
                                e.get("id"),
                                title,
                                format!("Event {}", when(e.get("start"))),
                                e.get("webLink"),
                                st(e.get("bodyPreview")),
                            ));
                        }
                    }
                    Err(e) => first_err = first_err.or(Some(e)),
                }
            }
            if out.is_empty()
                && let Some(e) = first_err
            {
                return Err(e);
            }
            out
        }
        "onedrive" => {
            let folders = chosen(sel, "folders");
            let urls: Vec<String> = if folders.is_empty() {
                vec!["https://graph.microsoft.com/v1.0/me/drive/recent?$top=20".into()]
            } else {
                folders
                    .iter()
                    .take(MAX_SOURCES)
                    .map(|f| {
                        format!(
                            "https://graph.microsoft.com/v1.0/me/drive/items/{}/children?$top=20",
                            encode_uri_component(f)
                        )
                    })
                    .collect()
            };
            let mut out = Vec::new();
            for url in urls {
                let j = get(http, &url, token, "Graph").await?;
                for f in arr(j.get("value")) {
                    let kind = if f.get("folder").is_some_and(|x| !x.is_null()) { "Folder" } else { "File" };
                    out.push(item(
                        f.get("id"),
                        st(f.get("name")),
                        format!("OneDrive {kind}"),
                        f.get("webUrl"),
                        String::new(),
                    ));
                }
            }
            out
        }
        "teams" => {
            let j = get(http, "https://graph.microsoft.com/v1.0/me/joinedTeams", token, "Graph").await?;
            let teams = chosen(sel, "teams");
            arr(j.get("value"))
                .iter()
                .filter(|t| teams.is_empty() || teams.contains(&st(t.get("id"))))
                .map(|t| {
                    item(
                        t.get("id"),
                        text(t.get("displayName")).unwrap_or_else(|| "Team".into()),
                        "Microsoft Teams".into(),
                        None,
                        st(t.get("description")),
                    )
                })
                .collect()
        }
        "jira" => return jira(http, r).await,
        "linear" => {
            let teams = chosen(sel, "teams");
            let filter = if teams.is_empty() {
                String::new()
            } else {
                let ids: Vec<String> = teams.iter().map(|t| json!(t).to_string()).collect();
                format!(", filter: {{ team: {{ id: {{ in: [{}] }} }} }}", ids.join(","))
            };
            let body = match r.query {
                Some(q) => json!({
                    "query": "query($q:String!){ searchIssues(term:$q){ nodes{ id identifier title url description team{ id } } } }",
                    "variables": { "q": q }
                }),
                None => {
                    json!({ "query": format!("{{ issues(first:25, orderBy:updatedAt{filter}){{ nodes{{ id identifier title url description }} }} }}") })
                }
            };
            let j = linear_post(http, token, body.to_string()).await?;
            let nodes = j.pointer("/data/issues/nodes").or_else(|| j.pointer("/data/searchIssues/nodes"));
            arr(nodes)
                .iter()
                .filter(|n| teams.is_empty() || r.query.is_none() || teams.contains(&st(n.pointer("/team/id"))))
                .map(|n| {
                    item(
                        n.get("id"),
                        format!("{} {}", st(n.get("identifier")), st(n.get("title"))),
                        "Linear issue".into(),
                        n.get("url"),
                        st(n.get("description")),
                    )
                })
                .collect()
        }
        "trello" => {
            let boards = chosen(sel, "boards");
            let auth = format!("key={}&token={}", encode_uri_component(r.app_key), encode_uri_component(token));
            let urls: Vec<String> = if boards.is_empty() {
                vec![format!(
                    "https://api.trello.com/1/members/me/cards?filter=open&fields=name,desc,shortUrl,due&{auth}"
                )]
            } else {
                boards
                    .iter()
                    .take(MAX_SOURCES)
                    .map(|b| {
                        format!(
                            "https://api.trello.com/1/boards/{}/cards?filter=open&fields=name,desc,shortUrl,due&{auth}",
                            encode_uri_component(b)
                        )
                    })
                    .collect()
            };
            let mut out = Vec::new();
            for url in urls {
                let res = http.send(Request::get(url, &[("Accept", "application/json")])).await?;
                let j = parsed(&res, "Trello")?;
                for c in arr(Some(&j)) {
                    let sub = match text(c.get("due")) {
                        Some(d) => format!("Trello card \u{b7} due {}", js::slice16(&d, 10)),
                        None => "Trello card".into(),
                    };
                    out.push(item(c.get("id"), st(c.get("name")), sub, c.get("shortUrl"), st(c.get("desc"))));
                }
            }
            out
        }
        "discord" => {
            let j = get(http, "https://discord.com/api/v10/users/@me/guilds", token, "Discord").await?;
            let servers = chosen(sel, "servers");
            arr(Some(&j))
                .iter()
                .filter(|g| servers.is_empty() || servers.contains(&st(g.get("id"))))
                .map(|g| item(g.get("id"), st(g.get("name")), "Discord server".into(), None, String::new()))
                .collect()
        }
        // Slack searches with its own words (`from:`, `in:`), so what it found is not filtered again.
        "slack" => return crate::connectors::slack_fetch(http, token, r.query).await.map_err(slack_refusal),
        other => return Err(format!("{other} is not read through an account.")),
    };
    Ok(Value::Array(keep_matching(items, r.query)))
}

/// Slack answers 200 to a token it no longer takes; the callers know a lost sign-in by its 401.
fn slack_refusal(e: String) -> String {
    if crate::connectors::slack_signed_out(&e) { "Slack 401".into() } else { e }
}

async fn jira(http: &dyn Http, r: &Read<'_>) -> Result<Value, String> {
    let mut sites = chosen(r.selection, "sites");
    let mut names = std::collections::HashMap::new();
    if sites.is_empty() {
        let all = get(http, "https://api.atlassian.com/oauth/token/accessible-resources", r.token, "Atlassian").await?;
        for s in arr(Some(&all)).iter().take(MAX_SOURCES) {
            sites.push(st(s.get("id")));
            names.insert(st(s.get("id")), st(s.get("url")));
        }
    } else if let Ok(all) =
        get(http, "https://api.atlassian.com/oauth/token/accessible-resources", r.token, "Atlassian").await
    {
        for s in arr(Some(&all)) {
            names.insert(st(s.get("id")), st(s.get("url")));
        }
    }
    let projects = chosen(r.selection, "projects");
    let term = r
        .query
        .map(|q| q.chars().map(|c| if "\"\\+-=&|><!(){}[]^~*?:/".contains(c) { ' ' } else { c }).collect::<String>())
        .unwrap_or_default();
    let term = term.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut tail = Vec::new();
    if !term.is_empty() {
        tail.push(format!("text ~ \"{term}\""));
    }
    let mut out = Vec::new();
    let mut first_err = None;
    for site in sites.iter().take(MAX_SOURCES) {
        // Projects chosen under this site narrow it; a site with none of its projects chosen is read whole.
        let mut clauses = Vec::new();
        if !projects.is_empty() {
            let url = format!(
                "https://api.atlassian.com/ex/jira/{}/rest/api/3/project/search?maxResults=100",
                encode_uri_component(site)
            );
            if let Ok(all) = get(http, &url, r.token, "Jira").await {
                let keys: Vec<String> = arr(all.get("values"))
                    .iter()
                    .filter_map(|p| text(p.get("key")))
                    .filter(|k| projects.contains(k))
                    .map(|k| format!("\"{}\"", k.replace(['"', '\\'], "")))
                    .collect();
                if !keys.is_empty() {
                    clauses.push(format!("project in ({})", keys.join(",")));
                }
            }
        }
        clauses.extend(tail.iter().cloned());
        let jql =
            format!("{}{}order by updated desc", clauses.join(" AND "), if clauses.is_empty() { "" } else { " " });
        let url = format!(
            "https://api.atlassian.com/ex/jira/{}/rest/api/3/search/jql?maxResults=25&fields=summary,status,issuetype,description&jql={}",
            encode_uri_component(site),
            encode_uri_component(&jql)
        );
        match get(http, &url, r.token, "Jira").await {
            Ok(j) => {
                let base = names.get(site).cloned().unwrap_or_default();
                for issue in arr(j.get("issues")) {
                    let f = issue.get("fields");
                    let field = |p: &str| f.and_then(|f| f.pointer(p));
                    let parts: Vec<String> =
                        [text(field("/issuetype/name")), text(field("/status/name"))].into_iter().flatten().collect();
                    let sub = if parts.is_empty() { "Jira issue".to_string() } else { parts.join(" \u{b7} ") };
                    let key = st(issue.get("key"));
                    out.push(item(
                        issue.get("id"),
                        format!("{} {}", key, st(field("/summary"))).trim().to_string(),
                        sub,
                        Some(&json!(format!("{base}/browse/{key}"))),
                        text(field("/description")).unwrap_or_default(),
                    ));
                }
            }
            Err(e) => first_err = first_err.or(Some(e)),
        }
    }
    if out.is_empty()
        && let Some(e) = first_err
    {
        return Err(e);
    }
    Ok(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::BoxFut;
    use std::sync::Mutex;

    struct Stub(Mutex<Vec<String>>, Value);

    impl Http for Stub {
        fn send(&self, req: Request) -> BoxFut<'_, Result<Response, String>> {
            Box::pin(async move {
                self.0.lock().unwrap().push(format!("{} {}", req.url, req.body.clone().unwrap_or_default()));
                Ok(Response { status: 200, body: self.1.to_string(), location: None })
            })
        }
    }

    fn read<'a>(kind: &'a str, selection: &'a Value, query: Option<&'a str>) -> Read<'a> {
        Read { kind, token: "T", query, selection, app_key: "K", now_ms: 1_800_000_000_000.0 }
    }

    #[tokio::test]
    async fn drive_reads_only_the_chosen_folders() {
        let stub = Stub(Mutex::default(), json!({ "files": [{ "id": "f", "name": "Plan", "mimeType": "doc" }] }));
        let sel = json!({ "folders": ["a1", "b2"] });
        let out = fetch(&stub, &read("gdrive", &sel, Some("plan"))).await.unwrap();
        assert_eq!(out[0]["title"], "Plan");
        let url = url::Url::parse(stub.0.lock().unwrap()[0].split(' ').next().unwrap()).unwrap();
        let q = url.query_pairs().find(|(k, _)| k == "q").unwrap().1.into_owned();
        assert_eq!(q, "trashed=false and ('a1' in parents or 'b2' in parents) and name contains 'plan'");
    }

    #[tokio::test]
    async fn docs_lists_documents_newest_first_with_their_text() {
        struct Docs(Mutex<Vec<String>>);
        impl Http for Docs {
            fn send(&self, req: Request) -> BoxFut<'_, Result<Response, String>> {
                Box::pin(async move {
                    self.0.lock().unwrap().push(req.url.clone());
                    let body = if req.url.contains("/export?") {
                        "\u{feff}Launch plan\r\nShip Tuesday.".to_string()
                    } else {
                        json!({ "files": [{ "id": "d1", "name": "Launch plan", "modifiedTime": "2026-12-18T09:00:00Z", "webViewLink": "https://docs.google.com/d1" }] }).to_string()
                    };
                    Ok(Response { status: 200, body, location: None })
                })
            }
        }
        let http = Docs(Mutex::default());
        let out = fetch(&http, &read("gdocs", &json!({}), Some("launch"))).await.unwrap();
        assert_eq!(out[0]["title"], "Launch plan");
        assert_eq!(out[0]["subtitle"], "Google Doc \u{b7} edited 2026-12-18");
        assert_eq!(out[0]["body"], "Launch plan\r\nShip Tuesday.");
        let calls = http.0.lock().unwrap();
        let list = url::Url::parse(&calls[0]).unwrap();
        let q = list.query_pairs().find(|(k, _)| k == "q").unwrap().1.into_owned();
        assert_eq!(q, "trashed=false and mimeType='application/vnd.google-apps.document' and name contains 'launch'");
        assert_eq!(calls[1], "https://www.googleapis.com/drive/v3/files/d1/export?mimeType=text/plain");
    }

    #[tokio::test]
    async fn linear_and_trello_follow_their_selections() {
        let stub = Stub(
            Mutex::default(),
            json!({ "data": { "issues": { "nodes": [{ "id": "i", "identifier": "COR-1", "title": "T" }] } } }),
        );
        fetch(&stub, &read("linear", &json!({ "teams": ["t1"] }), None)).await.unwrap();
        assert!(
            stub.0.lock().unwrap()[0].contains("team: { id: { in: [\\\"t1\\\"] } }"),
            "{:?}",
            stub.0.lock().unwrap()
        );
        let stub = Stub(Mutex::default(), json!([{ "id": "c", "name": "Card", "desc": "" }]));
        let out = fetch(&stub, &read("trello", &json!({ "boards": ["b1", "b2"] }), None)).await.unwrap();
        assert_eq!(out.as_array().unwrap().len(), 2);
        assert!(
            stub.0.lock().unwrap()[1].contains("/1/boards/b2/cards?") && stub.0.lock().unwrap()[1].contains("token=T")
        );
    }

    #[tokio::test]
    async fn a_kind_no_account_serves_is_refused() {
        let stub = Stub(Mutex::default(), json!({}));
        assert!(fetch(&stub, &read("github", &json!({}), None)).await.is_err());
        assert!(choices(&stub, "github", "T", None, "K").await.is_err());
        assert_eq!(choices(&stub, "gmail", "T", None, "K").await.unwrap(), Vec::<Value>::new());
    }

    #[tokio::test]
    async fn jira_projects_narrow_only_the_site_they_belong_to_and_gmail_follows_labels() {
        let both = json!({ "values": [{ "key": "ENG" }, { "key": "OPS" }], "issues": [], "messages": [] });
        let stub = Stub(Mutex::default(), both);
        let sel = json!({ "sites": ["s1"], "projects": ["ENG"] });
        fetch(&stub, &read("jira", &sel, None)).await.unwrap();
        let log = stub.0.lock().unwrap().join("\n");
        assert!(log.contains("project%20in%20(%22ENG%22)"), "{log}");
        let stub = Stub(Mutex::default(), json!({ "values": [{ "key": "ENG" }], "issues": [] }));
        let other = json!({ "sites": ["s1"], "projects": ["ELSEWHERE"] });
        fetch(&stub, &read("jira", &other, None)).await.unwrap();
        assert!(!stub.0.lock().unwrap().join("\n").contains("project%20in"));
        let stub = Stub(Mutex::default(), json!({ "messages": [] }));
        fetch(&stub, &read("gmail", &json!({ "labels": ["INBOX"] }), None)).await.unwrap();
        assert!(stub.0.lock().unwrap()[0].contains("labelIds=INBOX"));
    }
}
