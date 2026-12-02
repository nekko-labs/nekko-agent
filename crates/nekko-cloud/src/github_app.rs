//! Per-repo GitHub installation token cache for the Cloud broker (decision 0140, phase 3).
//!
//! `broker_token` is called from `Cloud::broker_github_token`; nothing else
//! uses it. The user's GitHub token identifies them to the Cloud endpoint only;
//! it is never stored or logged here.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::http::{Api, HttpError};

#[derive(Debug)]
pub enum BrokerError {
    /// Not signed in to Nekko Cloud.
    NotSignedIn,
    /// The GitHub App is not installed on the repo.
    NotInstalled { install_url: String },
    /// The user doesn't have write access to the repo.
    NoWriteAccess,
    /// GitHub returned an unexpected error.
    GitHubError,
    /// Nekko Cloud returned an HTTP error.
    Http(String),
}

impl std::fmt::Display for BrokerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotSignedIn => write!(f, "Sign in to Nekko Cloud to post as nekko-agent[bot]."),
            Self::NotInstalled { install_url } => {
                write!(f, "Install the Nekko Agent GitHub App to post as nekko-agent[bot]: {install_url}")
            }
            Self::NoWriteAccess => {
                write!(f, "You need write access to that repository to post as nekko-agent[bot].")
            }
            Self::GitHubError => write!(f, "GitHub returned an unexpected error; replying as yourself."),
            Self::Http(msg) => write!(f, "Nekko Cloud error: {msg}"),
        }
    }
}

struct CachedToken {
    token: String,
    /// Evict 5 minutes before the token's GitHub expiry, so it stays valid in flight.
    evict_at: Instant,
}

/// GitHub App token cache, per repo and per GitHub identity: a token minted
/// after one account's write-access check is never handed to another.
#[derive(Clone, Default)]
pub struct AppTokenCache(Arc<Mutex<HashMap<String, CachedToken>>>);

impl AppTokenCache {
    fn get(&self, repo: &str) -> Option<String> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get(repo) {
            if entry.evict_at > Instant::now() {
                return Some(entry.token.clone());
            }
            map.remove(repo);
        }
        None
    }

    fn put(&self, repo: &str, token: String, evict_at: Instant) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(repo.to_string(), CachedToken { token, evict_at });
    }
}

pub fn new_cache() -> AppTokenCache {
    AppTokenCache::default()
}

/// The cache key: the repo and a digest of the GitHub token that proved who
/// asked (the token itself is never kept).
fn cache_key(repo: &str, github_token: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(github_token.as_bytes());
    let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    format!("{repo} {hex}")
}

fn map_err(err: HttpError) -> BrokerError {
    match (err.status, err.code.as_str()) {
        (404, "not-installed") => {
            let url = err.body["installUrl"]
                .as_str()
                .unwrap_or("https://github.com/apps/nekko-agent/installations/new")
                .to_string();
            BrokerError::NotInstalled { install_url: url }
        }
        (403, "no-write-access") => BrokerError::NoWriteAccess,
        (502, _) => BrokerError::GitHubError,
        _ => BrokerError::Http(err.message),
    }
}

fn parse_evict_at(expires_at: &str) -> Instant {
    // Parse ISO 8601 and subtract 5 minutes.
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(expires_at) {
        let secs_until = dt.timestamp() - chrono::Utc::now().timestamp();
        if secs_until > 300 {
            return Instant::now() + Duration::from_secs((secs_until - 300) as u64);
        }
    }
    // Fallback: evict in 55 minutes (GitHub tokens usually last 1 hour).
    Instant::now() + Duration::from_secs(55 * 60)
}

/// Fetch (or return a cached) broker token for `repo` ("owner/name").
/// `cloud_token` is this device's Nekko Cloud session token.
/// `github_token` is the user's GitHub PAT, forwarded only to Nekko Cloud.
pub(crate) async fn broker_token(
    cache: &AppTokenCache,
    api: &Api,
    cloud_token: &str,
    repo: &str,
    github_token: &str,
) -> Result<String, BrokerError> {
    let key = cache_key(repo, github_token);
    if let Some(cached) = cache.get(&key) {
        return Ok(cached);
    }

    let body = serde_json::json!({ "repo": repo, "githubToken": github_token });
    let res =
        api.send(cloud_token, reqwest::Method::POST, "/v1/github/app-token", Some(body)).await.map_err(map_err)?;

    let token = res["token"].as_str().ok_or(BrokerError::GitHubError)?.to_string();
    let evict_at = parse_evict_at(res["expiresAt"].as_str().unwrap_or(""));
    cache.put(&key, token.clone(), evict_at);
    Ok(token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cached_token_is_only_reused_for_the_same_identity() {
        let cache = new_cache();
        let later = Instant::now() + Duration::from_secs(600);
        cache.put(&cache_key("o/r", "alice-token"), "bot-1".into(), later);
        assert_eq!(cache.get(&cache_key("o/r", "alice-token")).as_deref(), Some("bot-1"));
        assert_eq!(cache.get(&cache_key("o/r", "bob-token")), None);
        assert_eq!(cache.get(&cache_key("o/other", "alice-token")), None);
        assert!(!cache_key("o/r", "alice-token").contains("alice-token"));
    }

    #[test]
    fn an_expired_token_is_dropped() {
        let cache = new_cache();
        cache.put("k", "bot".into(), Instant::now());
        assert_eq!(cache.get("k"), None);
    }
}
