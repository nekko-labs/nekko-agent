//! Connector accounts (#4973, decision 0183), the pure half: which services
//! sign in, the scopes each product asks for, the authorize URL, the token
//! requests and their answers, and who signed in. The sessions, the loopback
//! listeners, the token store and the settings are the daemon's
//! (`nekkod::connector_accounts`); the reads and choices an account serves are
//! in [`crate::account_reads`].
//!
//! Nothing here keeps a token: each function takes the one it needs for the
//! one request it makes, and no error message carries a token or a code.

use crate::http::{Http, Request};
use crate::js::{self, encode_uri_component};
use serde_json::{Value, json};

/// How a provider's redirect gets back to this computer.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Redirect {
    /// The authorize request names `http://<host>:<port>/callback` itself.
    Loopback(&'static str),
    /// As `Loopback`, on the first free one of these ports: the service only takes addresses registered with their port.
    LoopbackPorts(&'static str, &'static [u16]),
    /// A fixed, registered address: `https://nekkoagent.com/auth/connect`, which sends the browser on to the port in `state`.
    Relay,
}

pub struct Spec {
    pub id: &'static str,
    pub label: &'static str,
    pub authorize: &'static str,
    pub token: &'static str,
    pub redirect: Redirect,
    /// The product kinds it can turn on.
    pub products: &'static [&'static str],
    /// Added to every sign-in, to know who signed in and to keep it renewable.
    pub identity_scopes: &'static [&'static str],
}

/// The page that relays a fixed redirect to the loopback port in `state`.
pub const RELAY_URI: &str = "https://nekkoagent.com/auth/connect";

pub const SPECS: &[Spec] = &[
    Spec {
        id: "google",
        label: "Google",
        authorize: "https://accounts.google.com/o/oauth2/v2/auth",
        token: "https://oauth2.googleapis.com/token",
        redirect: Redirect::Loopback("127.0.0.1"),
        products: &["gmail", "gdrive", "gdocs", "gcal"],
        identity_scopes: &["openid", "email", "profile"],
    },
    Spec {
        id: "microsoft",
        label: "Microsoft",
        authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        redirect: Redirect::Loopback("localhost"),
        products: &["outlook", "outlookcal", "onedrive", "teams"],
        // User.Read: Graph's /me, which names the account, needs it.
        identity_scopes: &["openid", "email", "profile", "offline_access", "User.Read"],
    },
    Spec {
        id: "atlassian",
        label: "Jira",
        authorize: "https://auth.atlassian.com/authorize",
        // The code exchange and each renewal go to Nekko Cloud, which adds the secret.
        token: "",
        redirect: Redirect::Relay,
        products: &["jira"],
        // read:me: Atlassian's /me, which names the account, needs it.
        identity_scopes: &["offline_access", "read:me"],
    },
    Spec {
        id: "linear",
        label: "Linear",
        authorize: "https://linear.app/oauth/authorize",
        token: "https://api.linear.app/oauth/token",
        redirect: Redirect::Relay,
        products: &["linear"],
        identity_scopes: &[],
    },
    Spec {
        id: "trello",
        label: "Trello",
        authorize: "https://trello.com/1/authorize",
        token: "",
        redirect: Redirect::Relay,
        products: &["trello"],
        identity_scopes: &[],
    },
    Spec {
        id: "discord",
        label: "Discord",
        authorize: "https://discord.com/oauth2/authorize",
        token: "https://discord.com/api/oauth2/token",
        redirect: Redirect::Relay,
        products: &["discord"],
        identity_scopes: &[],
    },
    Spec {
        id: "slack",
        label: "Slack",
        authorize: "https://slack.com/oauth/v2/authorize",
        token: "https://slack.com/api/oauth.v2.access",
        // Slack matches the address with its port, and calls localhost a desktop redirect: no secret, and
        // no app (bot) permissions, so a sign-in acts as the person (#6123, decision 0203).
        redirect: Redirect::LoopbackPorts("localhost", SLACK_PORTS),
        products: &["slack"],
        identity_scopes: &[],
    },
];

/// The ports registered with the Slack app, below the ranges systems hand out on their own.
pub const SLACK_PORTS: &[u16] = &[28473, 28474, 28475];

pub fn spec(provider: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| s.id == provider)
}

/// The provider a product kind signs in through.
pub fn provider_of(kind: &str) -> Option<&'static str> {
    SPECS.iter().find(|s| s.products.contains(&kind)).map(|s| s.id)
}

/// The scopes a product asks for (0183's table).
pub fn product_scopes(kind: &str) -> &'static [&'static str] {
    match kind {
        "gmail" => &["https://www.googleapis.com/auth/gmail.readonly"],
        "gdrive" => &["https://www.googleapis.com/auth/drive.readonly"],
        // Docs are Drive files: the same read-only scope lists and exports them.
        "gdocs" => &["https://www.googleapis.com/auth/drive.readonly"],
        "gcal" => &["https://www.googleapis.com/auth/calendar.readonly"],
        "outlook" => &["Mail.Read"],
        "outlookcal" => &["Calendars.Read"],
        "onedrive" => &["Files.Read.All"],
        "teams" => &["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All"],
        "jira" => &["read:jira-work", "read:jira-user"],
        "linear" => &["read"],
        "trello" => &["read"],
        "discord" => &["identify", "guilds"],
        // The one sign-in that can also post: an automation's "Post a message" step is what people connect
        // Slack for, and Slack lists it on its own line. No chat tool posts.
        "slack" => &["channels:read", "groups:read", "channels:history", "groups:history", "search:read", "chat:write"],
        _ => &[],
    }
}

/// Gmail's "save drafts and send email" scope (restricted). It is its own permission, never part of a
/// product's scopes: a sign-in asks for it only when the person turns it on for one account (#6107, decision 0202).
pub const GMAIL_COMPOSE: &str = "https://www.googleapis.com/auth/gmail.compose";

/// The scopes of the sign-in that adds "Save drafts and send email" to a Google account: that one scope and
/// the provider's own. `include_granted_scopes` keeps what the account already allowed.
pub fn compose_scopes() -> Vec<String> {
    let mut out = vec![GMAIL_COMPOSE.to_string()];
    if let Some(s) = spec("google") {
        out.extend(s.identity_scopes.iter().map(|s| (*s).to_string()));
    }
    out
}

/// The scopes of a sign-in for these products: theirs, then the provider's own.
pub fn request_scopes(provider: &str, products: &[String]) -> Result<Vec<String>, String> {
    let spec = spec(provider).ok_or_else(|| format!("{provider} is not a service Nekko Agent signs in to."))?;
    if products.is_empty() {
        return Err("Choose at least one thing to connect.".into());
    }
    let mut out: Vec<String> = Vec::new();
    for p in products {
        if !spec.products.contains(&p.as_str()) {
            return Err(format!("{} cannot connect {p}.", spec.label));
        }
        for s in product_scopes(p) {
            if !out.iter().any(|o| o == s) {
                out.push((*s).to_string());
            }
        }
    }
    for s in spec.identity_scopes {
        if !out.iter().any(|o| o == s) {
            out.push((*s).to_string());
        }
    }
    Ok(out)
}

/// A scope as services compare it: Google and Graph answer with URLs, case varies.
fn norm_scope(s: &str) -> String {
    s.rsplit('/').next().unwrap_or(s).to_lowercase()
}

/// Whether the scopes a sign-in was granted (a space- or comma-separated list) include `scope`.
pub fn has_scope(granted: &str, scope: &str) -> bool {
    let want = norm_scope(scope);
    granted.split([' ', ',']).filter(|g| !g.is_empty()).any(|g| norm_scope(g) == want)
}

/// What a product gets from the scopes a sign-in was granted.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ProductGrant {
    /// All of its scopes.
    Full,
    /// The listing but not the messages (Teams): an admin has to approve the rest.
    NeedsAdmin,
    /// None of it: unticked on the consent screen.
    Declined,
}

pub fn product_grant(kind: &str, granted: &str) -> ProductGrant {
    if product_scopes(kind).iter().all(|s| has_scope(granted, s)) {
        ProductGrant::Full
    } else if kind == "teams" && has_scope(granted, "Team.ReadBasic.All") {
        ProductGrant::NeedsAdmin
    } else {
        ProductGrant::Declined
    }
}

pub struct Authorize<'a> {
    pub provider: &'a str,
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub challenge: &'a str,
    pub scopes: &'a [String],
    pub login_hint: Option<&'a str>,
    /// Trello's public API key.
    pub app_key: &'a str,
}

/// The address to open in the browser.
pub fn authorize_url(a: &Authorize) -> Result<String, String> {
    let spec = spec(a.provider).ok_or_else(|| format!("{} is not a service Nekko Agent signs in to.", a.provider))?;
    let mut url = url::Url::parse(spec.authorize).map_err(|e| e.to_string())?;
    let scope = a.scopes.join(" ");
    {
        let mut q = url.query_pairs_mut();
        let hint = a.login_hint.filter(|h| !h.is_empty());
        match a.provider {
            "trello" => {
                // The token comes back in the fragment of the return address; `state` rides on it.
                let ret = format!("{RELAY_URI}?state={}", encode_uri_component(a.state));
                q.append_pair("expiration", "never")
                    .append_pair("name", "Nekko Agent")
                    .append_pair("scope", "read")
                    .append_pair("response_type", "token")
                    .append_pair("key", a.app_key)
                    .append_pair("callback_method", "fragment")
                    .append_pair("return_url", &ret);
            }
            "slack" => {
                // Permissions of the person, not of an app: `scope` would ask for a bot.
                q.append_pair("client_id", a.client_id)
                    .append_pair("scope", "")
                    .append_pair("user_scope", &a.scopes.join(","))
                    .append_pair("redirect_uri", a.redirect_uri)
                    .append_pair("state", a.state)
                    .append_pair("code_challenge", a.challenge)
                    .append_pair("code_challenge_method", "S256");
            }
            _ => {
                q.append_pair("client_id", a.client_id)
                    .append_pair("redirect_uri", a.redirect_uri)
                    .append_pair("response_type", "code")
                    .append_pair("scope", &scope)
                    .append_pair("state", a.state);
                if a.provider != "atlassian" {
                    q.append_pair("code_challenge", a.challenge).append_pair("code_challenge_method", "S256");
                }
                match a.provider {
                    "google" => {
                        q.append_pair("access_type", "offline")
                            .append_pair("include_granted_scopes", "true")
                            .append_pair("prompt", if hint.is_some() { "consent" } else { "select_account consent" });
                    }
                    "microsoft" => {
                        q.append_pair("response_mode", "query");
                        if hint.is_none() {
                            q.append_pair("prompt", "select_account");
                        }
                    }
                    "atlassian" => {
                        q.append_pair("audience", "api.atlassian.com").append_pair("prompt", "consent");
                    }
                    "linear" => {
                        q.append_pair("actor", "user").append_pair("prompt", "consent");
                    }
                    "discord" => {
                        q.append_pair("prompt", "consent");
                    }
                    _ => {}
                }
            }
        }
        if let Some(h) = hint
            && matches!(a.provider, "google" | "microsoft")
        {
            q.append_pair("login_hint", h);
        }
    }
    Ok(url.into())
}

/// A request to a token endpoint.
#[derive(Clone, Debug, PartialEq)]
pub struct TokenCall {
    pub url: String,
    pub content_type: &'static str,
    pub body: String,
}

impl TokenCall {
    pub fn request(&self) -> Request {
        Request::post(
            &self.url,
            &[("Content-Type", self.content_type), ("Accept", "application/json")],
            Some(self.body.clone()),
        )
    }
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

/// Where Atlassian's token requests go: Nekko Cloud adds the secret.
pub fn atlassian_token_url(cloud_base: &str) -> String {
    format!("{}/v1/connector-oauth/atlassian/token", cloud_base.trim_end_matches('/'))
}

/// The code exchange.
pub fn exchange_call(
    provider: &str,
    client_id: &str,
    secret: Option<&str>,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
    cloud_base: &str,
) -> Result<TokenCall, String> {
    if provider == "atlassian" {
        let body = json!({ "grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri });
        return Ok(TokenCall {
            url: atlassian_token_url(cloud_base),
            content_type: "application/json",
            body: body.to_string(),
        });
    }
    let spec = spec(provider).filter(|s| !s.token.is_empty()).ok_or("This service has no token request.")?;
    let mut pairs = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", client_id),
        ("code_verifier", verifier),
    ];
    if let Some(s) = secret.filter(|s| !s.is_empty()) {
        pairs.push(("client_secret", s));
    }
    Ok(TokenCall { url: spec.token.into(), content_type: "application/x-www-form-urlencoded", body: form(&pairs) })
}

/// The renewal.
pub fn refresh_call(
    provider: &str,
    client_id: &str,
    secret: Option<&str>,
    refresh_token: &str,
    cloud_base: &str,
) -> Result<TokenCall, String> {
    if provider == "atlassian" {
        let body = json!({ "grant_type": "refresh_token", "refresh_token": refresh_token });
        return Ok(TokenCall {
            url: atlassian_token_url(cloud_base),
            content_type: "application/json",
            body: body.to_string(),
        });
    }
    let spec = spec(provider).filter(|s| !s.token.is_empty()).ok_or("This service has no token request.")?;
    let mut pairs = vec![("grant_type", "refresh_token"), ("refresh_token", refresh_token), ("client_id", client_id)];
    if let Some(s) = secret.filter(|s| !s.is_empty()) {
        pairs.push(("client_secret", s));
    }
    Ok(TokenCall { url: spec.token.into(), content_type: "application/x-www-form-urlencoded", body: form(&pairs) })
}

/// What a token endpoint granted.
#[derive(Clone, Debug, PartialEq)]
pub struct Grant {
    pub access: String,
    pub refresh: Option<String>,
    /// Milliseconds since the epoch; none for a token that does not end.
    pub expires_at: Option<f64>,
    pub scope: String,
}

/// Why a token request failed, in words that carry no token.
#[derive(Clone, Debug, PartialEq)]
pub struct TokenError {
    /// The service's error code (`invalid_grant`), or `http_<status>`.
    pub code: String,
    pub message: String,
}

impl TokenError {
    /// The refresh token is no longer good: the person signed in again, the grant ended or was revoked.
    pub fn is_grant_gone(&self) -> bool {
        matches!(
            self.code.as_str(),
            "invalid_grant" | "invalid_token" | "unauthorized_client" | "access_denied"
            // Slack's words for it.
            | "invalid_refresh_token" | "token_expired" | "token_revoked" | "account_inactive"
        )
    }

    pub fn is_revoked(&self) -> bool {
        self.is_grant_gone() && (self.code == "token_revoked" || self.message.to_lowercase().contains("revoked"))
    }
}

/// The answer to a token request.
pub fn parse_grant(status: u16, body: &str, now: f64) -> Result<Grant, TokenError> {
    let mut json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    // Slack puts the person's token under `authed_user`; what is beside it would be an app's.
    if let Some(user) = json.get_mut("authed_user").filter(|u| u.get("access_token").is_some()).map(Value::take) {
        json = user;
    }
    let text = |k: &str| json.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    if !(200..300).contains(&status) || text("access_token").is_none() {
        let code = text("error").map(|e| e.chars().take(60).collect()).unwrap_or_else(|| format!("http_{status}"));
        let detail = text("error_description").or_else(|| text("message")).unwrap_or_default();
        let detail: String = detail.chars().take(200).collect();
        let message = if detail.is_empty() { format!("The service refused the request ({code}).") } else { detail };
        return Err(TokenError { code, message });
    }
    let expires_at = json.get("expires_in").and_then(Value::as_f64).filter(|s| *s > 0.0).map(|s| now + s * 1000.0);
    Ok(Grant {
        access: text("access_token").unwrap_or_default(),
        refresh: text("refresh_token"),
        expires_at,
        scope: text("scope").unwrap_or_default(),
    })
}

/// Who signed in.
#[derive(Clone, Debug, PartialEq)]
pub struct Identity {
    /// What stays the same for this person on this service; a second sign-in with the same key merges.
    pub key: String,
    /// What the person knows it as: an email or username.
    pub account: String,
    pub name: Option<String>,
    pub workspace: Option<String>,
    pub avatar: Option<String>,
}

fn s(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

async fn get_json(http: &dyn Http, url: &str, token: &str, label: &str) -> Result<Value, String> {
    let auth = format!("Bearer {token}");
    let res = http.send(Request::get(url, &[("Authorization", &auth), ("Accept", "application/json")])).await?;
    if !res.ok() {
        return Err(format!("{label} {}", res.status));
    }
    js::parse_json(&res.body)
}

/// Asks the service who the token belongs to.
pub async fn identity(http: &dyn Http, provider: &str, token: &str, app_key: &str) -> Result<Identity, String> {
    match provider {
        "google" => {
            let me = get_json(http, "https://openidconnect.googleapis.com/v1/userinfo", token, "Google").await?;
            let email = s(me.get("email")).ok_or("Google did not say which account signed in.")?;
            Ok(Identity {
                key: s(me.get("sub")).unwrap_or_else(|| email.to_lowercase()),
                account: email,
                name: s(me.get("name")),
                workspace: s(me.get("hd")),
                avatar: s(me.get("picture")),
            })
        }
        "microsoft" => {
            let me = get_json(
                http,
                "https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName",
                token,
                "Microsoft",
            )
            .await?;
            let account = s(me.get("mail"))
                .or_else(|| s(me.get("userPrincipalName")))
                .ok_or("Microsoft did not say which account signed in.")?;
            // A work or school account has an organization; a personal one answers nothing, and that is fine.
            let workspace =
                get_json(http, "https://graph.microsoft.com/v1.0/organization?$select=displayName", token, "Microsoft")
                    .await
                    .ok()
                    .and_then(|o| s(o.pointer("/value/0/displayName")));
            Ok(Identity {
                key: s(me.get("id")).unwrap_or_else(|| account.to_lowercase()),
                account,
                name: s(me.get("displayName")),
                workspace,
                avatar: None,
            })
        }
        "atlassian" => {
            let me = get_json(http, "https://api.atlassian.com/me", token, "Atlassian").await?;
            let id = s(me.get("account_id")).ok_or("Atlassian did not say which account signed in.")?;
            let sites =
                get_json(http, "https://api.atlassian.com/oauth/token/accessible-resources", token, "Atlassian")
                    .await
                    .unwrap_or(Value::Null);
            let names: Vec<String> =
                sites.as_array().into_iter().flatten().filter_map(|x| s(x.get("name"))).take(3).collect();
            Ok(Identity {
                account: s(me.get("email")).unwrap_or_else(|| id.clone()),
                key: id,
                name: s(me.get("name")),
                workspace: (!names.is_empty()).then(|| names.join(", ")),
                avatar: s(me.get("picture")),
            })
        }
        "linear" => {
            let body = json!({ "query": "{ viewer { id name email organization { id name } } }" });
            let res = http
                .send(Request::post(
                    "https://api.linear.app/graphql",
                    &[("Content-Type", "application/json"), ("Authorization", &format!("Bearer {token}"))],
                    Some(body.to_string()),
                ))
                .await?;
            if !res.ok() {
                return Err(format!("Linear {}", res.status));
            }
            let json = js::parse_json(&res.body)?;
            let v = json.pointer("/data/viewer").ok_or("Linear did not say which account signed in.")?;
            let id = s(v.get("id")).ok_or("Linear did not say which account signed in.")?;
            let org = s(v.pointer("/organization/id")).unwrap_or_default();
            let workspace = s(v.pointer("/organization/name"));
            Ok(Identity {
                key: format!("{id}:{org}"),
                account: s(v.get("email")).or_else(|| workspace.clone()).unwrap_or(id),
                name: s(v.get("name")),
                workspace,
                avatar: None,
            })
        }
        "trello" => {
            let url = format!(
                "https://api.trello.com/1/members/me?fields=id,fullName,username,email,avatarUrl&key={}&token={}",
                encode_uri_component(app_key),
                encode_uri_component(token)
            );
            let res = http.send(Request::get(url, &[("Accept", "application/json")])).await?;
            if !res.ok() {
                return Err(format!("Trello {}", res.status));
            }
            let me = js::parse_json(&res.body)?;
            let id = s(me.get("id")).ok_or("Trello did not say which account signed in.")?;
            Ok(Identity {
                account: s(me.get("username")).or_else(|| s(me.get("email"))).unwrap_or_else(|| id.clone()),
                key: id,
                name: s(me.get("fullName")),
                workspace: None,
                avatar: s(me.get("avatarUrl")).map(|u| format!("{u}/170.png")),
            })
        }
        "discord" => {
            let me = get_json(http, "https://discord.com/api/v10/users/@me", token, "Discord").await?;
            let id = s(me.get("id")).ok_or("Discord did not say which account signed in.")?;
            let avatar = s(me.get("avatar")).map(|h| format!("https://cdn.discordapp.com/avatars/{id}/{h}.png"));
            Ok(Identity {
                account: s(me.get("username")).unwrap_or_else(|| id.clone()),
                key: id,
                name: s(me.get("global_name")),
                workspace: None,
                avatar,
            })
        }
        "slack" => {
            let me = get_json(http, "https://slack.com/api/auth.test", token, "Slack").await?;
            if me.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err(format!("Slack: {}", s(me.get("error")).unwrap_or_else(|| "error".into())));
            }
            let (team, user) = (s(me.get("team_id")), s(me.get("user_id")));
            let (Some(team), Some(user)) = (team, user) else {
                return Err("Slack did not say which account signed in.".into());
            };
            // One person is a different account in each workspace, and the workspace is what they know it by.
            let name = s(me.get("user"));
            Ok(Identity {
                key: format!("{team}:{user}"),
                account: s(me.get("team")).unwrap_or(team),
                workspace: name.as_ref().map(|n| format!("@{n}")),
                name,
                avatar: None,
            })
        }
        other => Err(format!("{other} is not a service Nekko Agent signs in to.")),
    }
}

/// Ends a grant where the service offers it (Google, Slack). Best effort: the caller forgets the token either way.
pub async fn revoke(http: &dyn Http, provider: &str, token: &str) {
    if provider == "google" {
        let body = form(&[("token", token)]);
        let _ = http
            .send(Request::post(
                "https://oauth2.googleapis.com/revoke",
                &[("Content-Type", "application/x-www-form-urlencoded")],
                Some(body),
            ))
            .await;
    } else if provider == "slack" {
        let auth = format!("Bearer {token}");
        let _ = http.send(Request::get("https://slack.com/api/auth.revoke", &[("Authorization", &auth)])).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(url: &str, k: &str) -> Option<String> {
        url::Url::parse(url).unwrap().query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned())
    }

    #[test]
    fn scopes_are_the_products_then_the_providers_own() {
        let s = request_scopes("google", &["gmail".into(), "gcal".into()]).unwrap();
        assert_eq!(
            s.join(" "),
            "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly openid email profile"
        );
        let s = request_scopes("microsoft", &["teams".into()]).unwrap();
        assert!(s.contains(&"offline_access".into()) && s.contains(&"ChannelMessage.Read.All".into()));
        assert!(request_scopes("google", &["jira".into()]).is_err());
        assert!(request_scopes("google", &[]).is_err());
        assert!(request_scopes("nope", &["x".into()]).is_err());
    }

    #[test]
    fn reading_never_asks_to_compose_and_composing_asks_for_nothing_else() {
        // Every product's own scopes, and so every default sign-in, are reads. Slack's is the exception: it can post.
        for spec in SPECS {
            for p in spec.products {
                assert!(!product_scopes(p).iter().any(|s| s.contains("compose") || s.contains("send")), "{p}");
                assert_eq!(product_scopes(p).iter().any(|s| s.contains("write")), *p == "slack", "{p}");
            }
        }
        let default = request_scopes("google", &["gmail".into(), "gdrive".into(), "gcal".into()]).unwrap();
        assert!(!default.iter().any(|s| has_scope(s, GMAIL_COMPOSE)), "{default:?}");
        // Adding it asks for that scope and the identity scopes, not gmail.readonly again.
        assert_eq!(compose_scopes().join(" "), format!("{GMAIL_COMPOSE} openid email profile"));
        assert!(has_scope("openid https://www.googleapis.com/auth/gmail.compose", GMAIL_COMPOSE));
        assert!(!has_scope("https://www.googleapis.com/auth/gmail.readonly", GMAIL_COMPOSE));
    }

    #[test]
    fn the_compose_sign_in_keeps_earlier_grants_and_names_the_account() {
        let scopes = compose_scopes();
        let url = authorize_url(&Authorize {
            provider: "google",
            client_id: "cid",
            redirect_uri: "http://127.0.0.1:5000/callback",
            state: "st",
            challenge: "ch",
            scopes: &scopes,
            login_hint: Some("me@x.com"),
            app_key: "",
        })
        .unwrap();
        assert_eq!(q(&url, "include_granted_scopes").as_deref(), Some("true"));
        assert_eq!(q(&url, "login_hint").as_deref(), Some("me@x.com"));
        let asked = q(&url, "scope").unwrap();
        assert!(asked.contains("gmail.compose") && !asked.contains("readonly"), "{asked}");
    }

    #[test]
    fn granted_scopes_decide_what_a_product_gets() {
        let granted = "openid https://www.googleapis.com/auth/gmail.readonly";
        assert_eq!(product_grant("gmail", granted), ProductGrant::Full);
        assert_eq!(product_grant("gdrive", granted), ProductGrant::Declined);
        assert_eq!(product_grant("outlook", "mail.read User.Read"), ProductGrant::Full);
        assert_eq!(
            product_grant("teams", "https://graph.microsoft.com/Team.ReadBasic.All Channel.ReadBasic.All"),
            ProductGrant::NeedsAdmin
        );
        assert_eq!(product_grant("teams", "User.Read"), ProductGrant::Declined);
    }

    #[test]
    fn each_provider_builds_its_authorize_url() {
        let scopes = request_scopes("google", &["gmail".into()]).unwrap();
        let base = |provider| Authorize {
            provider,
            client_id: "cid",
            redirect_uri: "http://127.0.0.1:5000/callback",
            state: "st",
            challenge: "ch",
            scopes: &scopes,
            login_hint: None,
            app_key: "appkey",
        };
        let g = authorize_url(&base("google")).unwrap();
        assert!(g.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert_eq!(q(&g, "access_type").as_deref(), Some("offline"));
        assert_eq!(q(&g, "include_granted_scopes").as_deref(), Some("true"));
        assert_eq!(q(&g, "prompt").as_deref(), Some("select_account consent"));
        assert_eq!(q(&g, "code_challenge_method").as_deref(), Some("S256"));
        let hinted = authorize_url(&Authorize { login_hint: Some("a@b.c"), ..base("google") }).unwrap();
        assert_eq!(
            (q(&hinted, "login_hint").as_deref(), q(&hinted, "prompt").as_deref()),
            (Some("a@b.c"), Some("consent"))
        );
        let a = authorize_url(&base("atlassian")).unwrap();
        assert_eq!((q(&a, "audience").as_deref(), q(&a, "code_challenge")), (Some("api.atlassian.com"), None));
        let l = authorize_url(&base("linear")).unwrap();
        assert_eq!((q(&l, "actor").as_deref(), q(&l, "prompt").as_deref()), (Some("user"), Some("consent")));
        let t = authorize_url(&base("trello")).unwrap();
        assert_eq!(q(&t, "response_type").as_deref(), Some("token"));
        assert_eq!(q(&t, "callback_method").as_deref(), Some("fragment"));
        assert_eq!(q(&t, "return_url").as_deref(), Some("https://nekkoagent.com/auth/connect?state=st"));
        assert_eq!(q(&t, "key").as_deref(), Some("appkey"));
        let m = authorize_url(&base("microsoft")).unwrap();
        assert_eq!(q(&m, "prompt").as_deref(), Some("select_account"));
    }

    #[test]
    fn slack_signs_the_person_in_without_a_secret_or_a_bot() {
        let scopes = request_scopes("slack", &["slack".into()]).unwrap();
        let url = authorize_url(&Authorize {
            provider: "slack",
            client_id: "1.2",
            redirect_uri: "http://localhost:28473/callback",
            state: "st",
            challenge: "ch",
            scopes: &scopes,
            login_hint: Some("Nekko Labs"),
            app_key: "",
        })
        .unwrap();
        assert!(url.starts_with("https://slack.com/oauth/v2/authorize?"));
        assert_eq!(q(&url, "scope").as_deref(), Some(""));
        assert_eq!(
            q(&url, "user_scope").as_deref(),
            Some("channels:read,groups:read,channels:history,groups:history,search:read,chat:write")
        );
        assert_eq!(q(&url, "code_challenge_method").as_deref(), Some("S256"));
        assert_eq!(q(&url, "login_hint"), None);
        let c = exchange_call("slack", "1.2", None, "c", "http://localhost:28473/callback", "ver", "").unwrap();
        assert_eq!(c.url, "https://slack.com/api/oauth.v2.access");
        assert!(c.body.contains("code_verifier=ver") && !c.body.contains("client_secret"), "{}", c.body);
        let r = refresh_call("slack", "1.2", None, "xoxe-1-r", "").unwrap();
        assert_eq!(r.body, "grant_type=refresh_token&refresh_token=xoxe-1-r&client_id=1.2");
    }

    #[test]
    fn slacks_answers_are_read_as_the_persons_token() {
        // The first sign-in nests it, beside an app's when there is one.
        let g = parse_grant(
            200,
            r#"{"ok":true,"access_token":"xoxb-app","scope":"commands","authed_user":{"id":"U1","scope":"channels:read,chat:write","access_token":"xoxe.xoxp-1","refresh_token":"xoxe-1-a","expires_in":43200,"token_type":"user"}}"#,
            0.0,
        )
        .unwrap();
        assert_eq!((g.access.as_str(), g.refresh.as_deref()), ("xoxe.xoxp-1", Some("xoxe-1-a")));
        assert_eq!((g.expires_at, g.scope.as_str()), (Some(43_200_000.0), "channels:read,chat:write"));
        // A renewal answers flat, with an empty `authed_user` at most.
        let g = parse_grant(200, r#"{"ok":true,"access_token":"xoxe.xoxp-2","refresh_token":"xoxe-1-b","expires_in":43200,"token_type":"user","authed_user":{"id":"U1"}}"#, 0.0).unwrap();
        assert_eq!((g.access.as_str(), g.refresh.as_deref()), ("xoxe.xoxp-2", Some("xoxe-1-b")));
        // Slack refuses with HTTP 200.
        for (code, revoked) in [("invalid_refresh_token", false), ("token_expired", false), ("token_revoked", true)] {
            let e = parse_grant(200, &format!(r#"{{"ok":false,"error":"{code}"}}"#), 0.0).unwrap_err();
            assert!(e.is_grant_gone(), "{code}");
            assert_eq!(e.is_revoked(), revoked, "{code}");
        }
        assert!(!parse_grant(200, r#"{"ok":false,"error":"ratelimited"}"#, 0.0).unwrap_err().is_grant_gone());
    }

    #[test]
    fn atlassian_requests_go_to_cloud_without_a_secret() {
        let c = exchange_call(
            "atlassian",
            "cid",
            None,
            "the-code",
            "https://nekkoagent.com/auth/connect",
            "v",
            "https://cloud.test/",
        )
        .unwrap();
        assert_eq!(c.url, "https://cloud.test/v1/connector-oauth/atlassian/token");
        let body: Value = serde_json::from_str(&c.body).unwrap();
        assert_eq!(
            body,
            json!({ "grant_type": "authorization_code", "code": "the-code", "redirect_uri": "https://nekkoagent.com/auth/connect" })
        );
        let r = refresh_call("atlassian", "cid", Some("sec"), "rt", "https://cloud.test").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&r.body).unwrap(),
            json!({ "grant_type": "refresh_token", "refresh_token": "rt" })
        );
        let g = exchange_call("google", "cid", Some("sec"), "c", "http://127.0.0.1:1/callback", "ver", "").unwrap();
        assert!(g.body.contains("client_secret=sec") && g.body.contains("code_verifier=ver"));
    }

    #[test]
    fn a_failed_token_request_names_the_reason_not_the_token() {
        let e = parse_grant(
            400,
            r#"{"error":"invalid_grant","error_description":"Token has been expired or revoked."}"#,
            0.0,
        )
        .unwrap_err();
        assert!(e.is_grant_gone() && e.is_revoked());
        let e = parse_grant(500, "<html>", 0.0).unwrap_err();
        assert_eq!(e.code, "http_500");
        let g = parse_grant(200, r#"{"access_token":"a","refresh_token":"r","expires_in":3600,"scope":"x y"}"#, 1000.0)
            .unwrap();
        assert_eq!((g.expires_at, g.refresh.as_deref(), g.scope.as_str()), (Some(3_601_000.0), Some("r"), "x y"));
    }
}
