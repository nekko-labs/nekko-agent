//! What a Mod surface's frame may load (spec `platform/plugins`, #4333).
//!
//! The desktop shows a plugin's panels, monitors and status bar items in a sandboxed frame with
//! an opaque origin, loaded from `nekko-mod://<plugin id>/<path>`. Each request
//! is answered here: only a plugin that is on, only files of its package that
//! a frame may see, and every page with a content policy that allows its own
//! files and, under the approved `network` permission, the HTTPS hosts its
//! manifest lists. Nothing else: no engine, no other plugin, no Node.

use crate::checks::{is_host, is_plugin_id, safe_package_path};
use crate::manifest::Manifest;
use crate::store::{Installed, Store};
use serde::Serialize;

/// The URL scheme mod frames load from.
pub const SCHEME: &str = "nekko-mod";

/// The package's own metadata, never served to a frame.
const METADATA: &[&str] = &["nekko.json", "SIGNATURES"];

/// One file a frame asked for.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    /// The `Content-Security-Policy` the response carries.
    pub csp: String,
}

/// The content policy for a plugin's pages: its own files only, and the
/// network only to the hosts its manifest lists, and only once the person
/// approved the `network` permission.
pub fn content_policy(manifest: &Manifest, granted: &[String]) -> String {
    let hosts: Vec<String> = if granted.iter().any(|p| p == "network") {
        manifest.network.hosts.iter().filter(|h| is_host(h)).map(|h| format!("https://{h}")).collect()
    } else {
        Vec::new()
    };
    let connect = if hosts.is_empty() { "'none'".to_string() } else { hosts.join(" ") };
    format!(
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; \
         font-src 'self' data:; connect-src {connect}; form-action 'none'; base-uri 'none'; frame-src 'none'; \
         object-src 'none'; worker-src 'none'"
    )
}

/// The type a file is served as, by its extension. Anything else is plain bytes.
pub fn mime(path: &str) -> &'static str {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "txt" | "md" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

impl Store {
    /// A file of an active plugin's package for its frame, with the policy to
    /// serve it under. Refuses a plugin that is off or has no panels,
    /// monitors, status bar items or layouts, the manifest and signatures, and any path outside
    /// the package.
    pub fn asset(&self, plugin: &str, path: &str, safe_mode: bool) -> Result<Asset, String> {
        if !is_plugin_id(plugin) || !safe_package_path(path) || METADATA.iter().any(|m| m.eq_ignore_ascii_case(path)) {
            return Err("not a file a plugin's frame can load".into());
        }
        let p: Installed = self
            .active(safe_mode)?
            .into_iter()
            .find(|p| p.id == plugin)
            .ok_or_else(|| format!("{plugin} is not on"))?;
        let m = self.manifest(&p)?;
        let c = &m.contributes;
        if c.panels.is_empty() && c.monitors.is_empty() && c.status_items.is_empty() && c.layouts.is_empty() {
            return Err(format!("{plugin} has no panels, monitors, status bar items or layouts"));
        }
        let file = path.split('/').fold(self.plugin_dir(&p), |acc, part| acc.join(part));
        // A package never holds links (read_package refuses them); check again on disk.
        let meta = std::fs::symlink_metadata(&file).map_err(|_| format!("{path} is not in {plugin}"))?;
        if !meta.is_file() {
            return Err(format!("{path} is not in {plugin}"));
        }
        let bytes = std::fs::read(&file).map_err(|_| format!("{path} could not be read"))?;
        Ok(Asset { bytes, mime: mime(path), csp: content_policy(&m, &p.permissions) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_network_opens_only_to_listed_hosts_once_granted() {
        let m = crate::parse_manifest(
            r#"{ "format": 2, "kind": "plugin", "id": "com.example.a", "name": "A", "version": "1.0.0",
                 "permissions": ["network"], "network": { "hosts": ["api.example.com", "b.example.org"] } }"#,
        )
        .unwrap();
        assert!(content_policy(&m, &[]).contains("connect-src 'none';"));
        assert!(
            content_policy(&m, &["network".into()])
                .contains("connect-src https://api.example.com https://b.example.org;")
        );
    }

    #[test]
    fn types_follow_the_extension() {
        assert_eq!(mime("panel.html"), "text/html; charset=utf-8");
        assert_eq!(mime("a/b.JS"), "text/javascript; charset=utf-8");
        assert_eq!(mime("noext"), "application/octet-stream");
    }
}
