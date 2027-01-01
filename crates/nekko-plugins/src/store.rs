//! Installed plugins (#4324): `<data dir>/plugins/<id>/<version>/` holds each
//! plugin's files, and `<data dir>/plugins/state.json` which are installed,
//! on or off, and what the person approved.
//!
//! Consent is bound to the package's bytes: a new plugin installs only with
//! the [`fingerprint`] the person was shown, and an update installs quietly
//! unless it asks for more ([`access_growth`]), when it needs approval again.
//! An update to a plugin that runs code on the computer asks again whenever
//! its files change, unless the same verified key signed both versions (#4337).
//!
//! The store is synchronous and holds no lock; the daemon serializes calls.

use crate::kill_list::{Blocked, KillList, parse_kill_list, read_kept};
use crate::manifest::{
    ConnectorSummary, Contributes, Level, MANIFEST_FILE, Manifest, connector_summary, parse_manifest,
};
use crate::package::Package;
use crate::signatures::{Verification, listing};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const STATE_FILE: &str = "state.json";
/// Nekko's plugin safety list as last fetched (#4338).
const KILL_LIST_FILE: &str = "kill-list.json";
const STATE_FORMAT: u64 = 1;
/// The ids of development copies of official plugins (#4948), removed at the next start.
const DEV_FILE: &str = "dev-official.json";

/// One installed plugin, as the store records it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub id: String,
    pub name: String,
    pub version: String,
    pub level: Level,
    pub enabled: bool,
    pub permissions: Vec<String>,
    /// The connectors it brings, for the Local connector and Remote connector badges.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub connectors: Vec<ConnectorSummary>,
    /// Always true: every plugin has a level, a connector's included (#5455).
    pub shows_level: bool,
    /// SHA-256 of the package's file listing: which exact bytes are installed.
    pub content_hash: String,
    /// What the person approved (see [`fingerprint`]).
    pub fingerprint: String,
    pub verified: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key_id: Option<String>,
    /// Milliseconds since the epoch.
    pub installed_at: u64,
    /// Where it was fetched from, for a plugin installed from a Git URL (#4825). Absent for a file, a folder or the catalog.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
}

/// A Git repository a plugin was installed from: the URL and ref asked for, and the commit that was read.
/// An update check fetches the same URL and ref again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// `git`, or `skill` for a skill from the Marketplace ([`crate::skill_package`]).
    pub kind: String,
    /// The normalised https URL.
    pub url: String,
    /// The branch, tag or commit asked for; absent for the repository's default branch.
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    pub git_ref: Option<String>,
    /// The full commit id that was read. Empty for a skill whose install didn't record it.
    pub commit: String,
    /// The folder a skill was read from, inside the repository.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl Source {
    pub fn git(url: &str, git_ref: Option<&str>, commit: &str) -> Source {
        Source {
            kind: "git".into(),
            url: url.into(),
            git_ref: git_ref.map(str::to_string),
            commit: commit.into(),
            path: None,
        }
    }

    /// Where a skill from the Marketplace came from: `repo` is `owner/repo` on GitHub.
    pub fn skill(repo: &str, path: &str, git_ref: Option<&str>, commit: Option<&str>) -> Source {
        Source {
            kind: "skill".into(),
            url: format!("https://github.com/{repo}"),
            git_ref: git_ref.map(str::to_string),
            commit: commit.unwrap_or_default().into(),
            path: Some(path.into()),
        }
    }

    /// Whether both are the same folder of the same repository, whatever the commit.
    pub fn same_place(&self, other: &Source) -> bool {
        self.kind == other.kind && self.url.eq_ignore_ascii_case(&other.url) && self.path == other.path
    }
}

/// What installing a package would do, for the consent sheet and `plugins inspect`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub manifest: Manifest,
    /// What it adds, asks for and runs, in plain words.
    pub consent: crate::consent::Consent,
    /// Why the plugin sits at its level, highest first.
    pub level_reasons: Vec<crate::manifest::LevelReason>,
    /// The connectors it brings, for their badges.
    pub connectors: Vec<ConnectorSummary>,
    /// Always true: every plugin has a level, a connector's included (#5455).
    pub shows_level: bool,
    pub signature: Verification,
    pub content_hash: String,
    /// The value to approve with, bound to these bytes, the level and the access asked for.
    pub fingerprint: String,
    /// The version already installed, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed: Option<Installed>,
    /// What this package asks for that the installed one did not. Empty for a new plugin.
    pub access_grows: Vec<String>,
    /// Whether installing needs the person's approval (a new plugin, or one that asks for more).
    pub needs_approval: bool,
}

/// What `install` did.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum Outcome {
    /// Nothing changed: these exact bytes are already installed.
    Unchanged {
        plugin: Installed,
    },
    Installed {
        plugin: Installed,
    },
    Updated {
        plugin: Installed,
        from: String,
    },
    /// Approval is needed and was not given; nothing was written.
    NeedsApproval {
        inspection: Box<Inspection>,
    },
}

/// The SHA-256 of a package's file listing: one value for its exact bytes.
pub fn content_hash(pkg: &Package) -> String {
    hex(&Sha256::digest(listing(&pkg.files).as_bytes()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// One connector or hook as JSON: every field, with nothing two values could share.
fn exact<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

/// Whether a plugin runs code on the computer: Full access (hooks,
/// `tools:run`, or a local connector, which is Full access too).
pub fn runs_code(m: &Manifest) -> bool {
    m.level == Level::Full
}

/// Whether semver `a` is older than `b`: major, minor and patch as numbers,
/// a pre-release before its release; build metadata is ignored.
pub fn is_older(a: &str, b: &str) -> bool {
    fn parts(v: &str) -> (Vec<u64>, Option<&str>) {
        let v = v.split('+').next().unwrap_or(v);
        let (core, pre) = match v.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (v, None),
        };
        (core.split('.').map(|n| n.parse().unwrap_or(0)).collect(), pre)
    }
    let ((ca, pa), (cb, pb)) = (parts(a), parts(b));
    if ca != cb {
        return ca < cb;
    }
    match (pa, pb) {
        (Some(_), None) => true,
        (Some(x), Some(y)) => x < y,
        _ => false,
    }
}

/// Whether the same verified key signed the installed version and `pkg`.
fn same_signer(old: &Installed, pkg: &Package) -> bool {
    old.verified && pkg.signature.verified && old.key_id.is_some() && old.key_id == pkg.signature.key_id
}

/// What a person approves: the exact bytes, the level, the permissions and hosts,
/// and the programs the plugin can start. Approving with this value installs
/// exactly that and nothing else.
pub fn fingerprint(pkg: &Package) -> String {
    let m = &pkg.manifest;
    let sorted = |v: &[String]| {
        let mut v = v.to_vec();
        v.sort();
        v.join(",")
    };
    let mut text = format!(
        "nekko-plugin-consent 2\nid {}\ncontent {}\nlevel {}\npermissions {}\nhosts {}\n",
        m.id,
        content_hash(pkg),
        m.level.as_str(),
        sorted(&m.permissions),
        sorted(&m.network.hosts)
    );
    for c in &m.contributes.connectors {
        text.push_str(&format!("connector {}\n", exact(c)));
    }
    for h in &m.contributes.hooks {
        text.push_str(&format!("hook {}\n", exact(h)));
    }
    hex(&Sha256::digest(text.as_bytes()))
}

/// What `new` asks for that `old` did not, in plain words. Empty means an update may install quietly.
/// A higher level, a new permission or host, a new or changed connector or hook, and a new item
/// of level Mod (a skill, panel, layout and so on; decision 0189) all count: each lets the plugin
/// do something the person never agreed to. A new theme or saved prompt doesn't.
pub fn access_growth(old: &Manifest, new: &Manifest) -> Vec<String> {
    let mut out = Vec::new();
    if new.level > old.level {
        out.push(format!("Goes from {} to {}", old.level.name(), new.level.name()));
    }
    for p in new.permissions.iter().filter(|p| !old.permissions.contains(p)) {
        out.push(format!("Asks to {}", lower_first(crate::consent::permission_words(p))));
    }
    for h in new.network.hosts.iter().filter(|h| !old.network.hosts.contains(h)) {
        out.push(format!("Can reach {h}"));
    }
    // Compared field by field: a changed timeout, name or stdin shape counts too.
    for c in new.contributes.connectors.iter().filter(|c| !old.contributes.connectors.contains(c)) {
        out.push(format!("Adds or changes the {} connector", c.name));
    }
    for h in new.contributes.hooks.iter().filter(|h| !old.contributes.hooks.contains(h)) {
        out.push(format!("Adds or changes what runs {}: {}", crate::consent::event_words(&h.event), h.command));
    }
    out.extend(new_items(&old.contributes, &new.contributes));
    out
}

/// The Mod items of `new` that `old` didn't have, by id (a skill by its folder).
fn new_items(old: &Contributes, new: &Contributes) -> Vec<String> {
    let mut out = Vec::new();
    for s in new.skills.iter().filter(|s| !old.skills.iter().any(|o| o.path == s.path)) {
        out.push(format!("Adds a skill the agent can follow: {}", s.path.rsplit('/').next().unwrap_or(&s.path)));
    }
    for (what, was, now) in [
        ("a panel", &old.panels, &new.panels),
        ("a dock monitor", &old.monitors, &new.monitors),
        ("a status bar item", &old.status_items, &new.status_items),
    ] {
        for s in now.iter().filter(|s| !was.iter().any(|o| o.id == s.id)) {
            out.push(format!("Adds {what}: {}", s.label));
        }
    }
    for c in new.commands.iter().filter(|c| !old.commands.iter().any(|o| o.id == c.id)) {
        out.push(format!("Adds a command: {}", c.label));
    }
    for l in new.layouts.iter().filter(|l| !old.layouts.iter().any(|o| o.id == l.id)) {
        out.push(format!("Adds a layout: {}", l.label));
    }
    if new.settings.is_some() && old.settings.is_none() {
        out.push("Adds a settings page".into());
    }
    out
}

fn lower_first(s: &str) -> String {
    let mut c = s.chars();
    c.next().map_or_else(String::new, |f| f.to_lowercase().chain(c).collect())
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The installed plugins under one data directory.
pub struct Store {
    root: PathBuf,
}

impl Store {
    /// The store under `data_dir`. Nothing is created until something is installed.
    pub fn new(data_dir: &Path) -> Store {
        Store { root: data_dir.join("plugins") }
    }

    /// `<data>/plugins`.
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// The folder holding a version of a plugin's files.
    pub fn plugin_dir_of(&self, id: &str, version: &str) -> PathBuf {
        self.root.join(id).join(version)
    }

    /// The folder a plugin's code may keep its own data in (#4337): beside
    /// its versions, so an update keeps it and removal deletes it.
    pub fn data_dir_of(&self, id: &str) -> PathBuf {
        self.root.join(id).join("data")
    }

    /// The folder holding an installed plugin's files.
    pub fn plugin_dir(&self, p: &Installed) -> PathBuf {
        self.root.join(&p.id).join(&p.version)
    }

    fn read_state(&self) -> Result<Vec<Installed>, String> {
        let path = self.root.join(STATE_FILE);
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("the plugin list could not be read: {e}")),
        };
        let v: Value = serde_json::from_str(&text).map_err(|_| "the plugin list is damaged".to_string())?;
        if v["format"].as_u64() != Some(STATE_FORMAT) {
            return Err("the plugin list was written by a newer Nekko Agent".into());
        }
        let list = v["plugins"].as_array().cloned().unwrap_or_default();
        Ok(list.iter().filter_map(installed_from).collect())
    }

    fn write_state(&self, plugins: &[Installed]) -> Result<(), String> {
        std::fs::create_dir_all(&self.root).map_err(|e| format!("the plugins folder could not be made: {e}"))?;
        let text = serde_json::to_string_pretty(&json!({ "format": STATE_FORMAT, "plugins": plugins }))
            .map_err(|e| e.to_string())?;
        let tmp = self.root.join(format!("{STATE_FILE}.tmp-{}", std::process::id()));
        std::fs::write(&tmp, text).map_err(|e| format!("the plugin list could not be saved: {e}"))?;
        std::fs::rename(&tmp, self.root.join(STATE_FILE))
            .map_err(|e| format!("the plugin list could not be saved: {e}"))
    }

    /// Every installed plugin.
    pub fn list(&self) -> Result<Vec<Installed>, String> {
        self.read_state()
    }

    /// The plugins whose contributions apply now: those that are on and not on
    /// Nekko's plugin safety list. In safe mode, none.
    pub fn active(&self, safe_mode: bool) -> Result<Vec<Installed>, String> {
        if safe_mode {
            return Ok(Vec::new());
        }
        let kill = self.kill_list();
        Ok(self
            .read_state()?
            .into_iter()
            .filter(|p| p.enabled && kill.as_ref().is_none_or(|k| k.blocked(&p.id).is_none()))
            .collect())
    }

    /// Nekko's plugin safety list as last kept, if one was ever fetched.
    pub fn kill_list(&self) -> Option<KillList> {
        read_kept(&std::fs::read_to_string(self.root.join(KILL_LIST_FILE)).ok()?)
    }

    /// Why `id` is on the safety list, when it is.
    pub fn blocked(&self, id: &str) -> Option<Blocked> {
        self.kill_list()?.blocked(id).cloned()
    }

    /// Keeps a freshly fetched safety list, unless it is older than the one
    /// kept or dated in the future. Plugins it names stop at once; ones it no
    /// longer names come back.
    pub fn keep_kill_list(&self, text: &str, now_ms: i64) -> Result<KillList, String> {
        let list = parse_kill_list(text, self.kill_list().as_ref(), now_ms)?;
        std::fs::create_dir_all(&self.root).map_err(|e| format!("the plugins folder could not be made: {e}"))?;
        let tmp = self.root.join(format!("{KILL_LIST_FILE}.tmp-{}", std::process::id()));
        std::fs::write(&tmp, text).map_err(|e| format!("the plugin safety list could not be saved: {e}"))?;
        std::fs::rename(&tmp, self.root.join(KILL_LIST_FILE))
            .map_err(|e| format!("the plugin safety list could not be saved: {e}"))?;
        Ok(list)
    }

    /// An installed plugin's manifest, read back from its folder.
    pub fn manifest(&self, p: &Installed) -> Result<Manifest, String> {
        let text = std::fs::read_to_string(self.plugin_dir(p).join(MANIFEST_FILE))
            .map_err(|e| format!("{} could not be read: {e}", p.id))?;
        // A `nekko.` id got in only from the official catalog (#4338); its manifest reads back as installed.
        let parsed = if p.id.starts_with("nekko.") {
            crate::manifest::parse_official_manifest(&text)
        } else {
            // A `skill.` id got in only from the Marketplace, the same way.
            let skill = p.id.starts_with(crate::manifest::SKILL_ID_PREFIX);
            if skill { crate::manifest::parse_skill_manifest(&text) } else { parse_manifest(&text) }
        };
        let mut m = parsed.map_err(|e| format!("{}'s manifest no longer reads: {}", p.id, e.join("; ")))?;
        // Its skills' files can put a plugin above what the manifest alone says (#5564).
        m.level = m.level.max(p.level);
        Ok(m)
    }

    /// What installing `pkg` would do. Writes nothing.
    pub fn inspect(&self, pkg: &Package) -> Result<Inspection, String> {
        if let Some(b) = self.blocked(&pkg.manifest.id) {
            return Err(format!("{} is on Nekko's plugin safety list: {}", pkg.manifest.id, b.reason));
        }
        let installed = self.read_state()?.into_iter().find(|p| p.id == pkg.manifest.id);
        let hash = content_hash(pkg);
        let access_grows = match &installed {
            Some(old) => {
                let mut grows = access_growth(&self.manifest(old)?, &pkg.manifest);
                // New files can change what a hook or connector does without
                // changing the manifest, so code that runs asks again (#4337).
                if grows.is_empty() && old.content_hash != hash && runs_code(&pkg.manifest) && !same_signer(old, pkg) {
                    grows.push("Changes the code it runs on your computer".into());
                }
                // An older version can bring back what a newer one fixed (#4337).
                if is_older(&pkg.manifest.version, &old.version) {
                    grows.push(format!("Goes back from {} to {}", old.version, pkg.manifest.version));
                }
                // `local.` ids have no publisher: any package can take one, so
                // replacing a local plugin always asks (#4337).
                if grows.is_empty() && old.content_hash != hash && old.id.starts_with("local.") {
                    grows.push("Replaces a plugin made on a computer, not by a publisher".into());
                }
                grows
            }
            None => Vec::new(),
        };
        let needs_approval = installed.is_none() || !access_grows.is_empty();
        Ok(Inspection {
            manifest: pkg.manifest.clone(),
            consent: pkg.consent(),
            level_reasons: pkg.level_reasons(),
            connectors: connector_summary(&pkg.manifest.contributes),
            // Every plugin has a computed level now (#5455), so the badge always shows.
            shows_level: true,
            signature: pkg.signature.clone(),
            content_hash: hash,
            fingerprint: fingerprint(pkg),
            installed,
            access_grows,
            needs_approval,
        })
    }

    /// Installs or updates `pkg`. `approve` is the fingerprint the person was shown;
    /// it is needed for a new plugin and for an update that asks for more.
    pub fn install(&self, pkg: &Package, approve: Option<&str>) -> Result<Outcome, String> {
        self.install_from(pkg, approve, None)
    }

    /// [`Store::install`], recording where the package came from.
    pub fn install_from(
        &self,
        pkg: &Package,
        approve: Option<&str>,
        source: Option<Source>,
    ) -> Result<Outcome, String> {
        let inspection = self.inspect(pkg)?;
        // Two folders can come to the same `skill.` id (`a/x` and `b/x`), so one never replaces the other.
        if pkg.manifest.id.starts_with(crate::manifest::SKILL_ID_PREFIX) {
            let from = source.as_ref().ok_or("a skill from the Marketplace needs the repository it came from")?;
            if let Some(old) = inspection.installed.as_ref().and_then(|p| p.source.as_ref())
                && !old.same_place(from)
            {
                return Err(format!(
                    "a different skill named {} is installed, from {}: remove it first",
                    pkg.manifest.name, old.url
                ));
            }
        }
        if let Some(old) = &inspection.installed
            && old.content_hash == inspection.content_hash
        {
            // The same bytes from a new place: remember the place, change nothing else.
            if source.is_some() && old.source != source {
                let mut moved = old.clone();
                moved.source = source;
                let mut state = self.read_state()?;
                state.retain(|p| p.id != moved.id);
                state.push(moved.clone());
                state.sort_by(|a, b| a.id.cmp(&b.id));
                self.write_state(&state)?;
                return Ok(Outcome::Unchanged { plugin: moved });
            }
            return Ok(Outcome::Unchanged { plugin: old.clone() });
        }
        if inspection.needs_approval {
            match approve {
                None => return Ok(Outcome::NeedsApproval { inspection: Box::new(inspection) }),
                Some(a) if a != inspection.fingerprint => {
                    return Err(
                        "the approval does not match this package: it changed, or asks for something else, since it was shown"
                            .into(),
                    );
                }
                Some(_) => {}
            }
        }

        let m = &pkg.manifest;
        let plugin = Installed {
            id: m.id.clone(),
            name: m.name.clone(),
            version: m.version.clone(),
            level: m.level,
            // An update keeps the person's on or off; a new plugin they just approved starts on.
            enabled: inspection.installed.as_ref().is_none_or(|p| p.enabled),
            permissions: m.permissions.clone(),
            connectors: inspection.connectors.clone(),
            shows_level: inspection.shows_level,
            content_hash: inspection.content_hash.clone(),
            fingerprint: inspection.fingerprint.clone(),
            verified: pkg.signature.verified,
            key_id: pkg.signature.key_id.clone(),
            installed_at: now_ms(),
            source,
        };
        self.write_files(&plugin, pkg)?;

        let mut state = self.read_state()?;
        state.retain(|p| p.id != plugin.id);
        state.push(plugin.clone());
        state.sort_by(|a, b| a.id.cmp(&b.id));
        self.write_state(&state)?;

        // The old version's files go only once the list points at the new ones.
        if let Some(old) = &inspection.installed
            && old.version != plugin.version
        {
            let _ = std::fs::remove_dir_all(self.plugin_dir(old));
        }
        self.log(if inspection.installed.is_some() { "updated" } else { "installed" }, &plugin);
        Ok(match inspection.installed {
            Some(old) => Outcome::Updated { plugin, from: old.version },
            None => Outcome::Installed { plugin },
        })
    }

    /// Writes the files next to their final folder, then swaps it in, so a failure leaves the old version whole.
    fn write_files(&self, plugin: &Installed, pkg: &Package) -> Result<(), String> {
        let dir = self.plugin_dir(plugin);
        let parent = dir.parent().ok_or("bad plugin folder")?;
        let tmp = parent.join(format!(".{}.tmp-{}", plugin.version, std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let fail = |e: std::io::Error| format!("{} could not be installed: {e}", plugin.id);
        for (path, bytes) in &pkg.files {
            // Paths passed safe_package_path when the package was read; join them part by part all the same.
            let target = path.split('/').fold(tmp.clone(), |acc, part| acc.join(part));
            if let Some(p) = target.parent() {
                std::fs::create_dir_all(p).map_err(fail)?;
            }
            std::fs::write(&target, bytes).map_err(fail)?;
        }
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&tmp, &dir).map_err(fail)
    }

    /// Turns an installed plugin on or off.
    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<Installed, String> {
        let mut state = self.read_state()?;
        let p = state.iter_mut().find(|p| p.id == id).ok_or_else(|| format!("{id} is not installed"))?;
        let changed = p.enabled != enabled;
        p.enabled = enabled;
        let out = p.clone();
        self.write_state(&state)?;
        if changed {
            self.log(if enabled { "enabled" } else { "disabled" }, &out);
        }
        Ok(out)
    }

    /// Removes an installed plugin and its files.
    pub fn remove(&self, id: &str) -> Result<Installed, String> {
        let mut state = self.read_state()?;
        let at = state.iter().position(|p| p.id == id).ok_or_else(|| format!("{id} is not installed"))?;
        let p = state.remove(at);
        self.write_state(&state)?;
        let _ = std::fs::remove_dir_all(self.root.join(&p.id));
        self.unmark_dev(id);
        self.log("removed", &p);
        Ok(p)
    }

    fn dev_ids(&self) -> Vec<String> {
        std::fs::read_to_string(self.root.join(DEV_FILE))
            .ok()
            .and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
            .unwrap_or_default()
    }

    fn write_dev_ids(&self, ids: &[String]) {
        let path = self.root.join(DEV_FILE);
        if ids.is_empty() {
            let _ = std::fs::remove_file(path);
        } else {
            let _ = std::fs::create_dir_all(&self.root);
            let _ = std::fs::write(path, serde_json::to_string(ids).unwrap_or_default());
        }
    }

    /// Records that `id` is a development copy of an official plugin (#4948), to be removed when
    /// `plugin dev --official` stops, or at the next start if it was killed. Only a `dev.` id.
    pub fn mark_dev(&self, id: &str) {
        let mut ids = self.dev_ids();
        if id.starts_with("dev.") && !ids.iter().any(|i| i == id) {
            ids.push(id.to_string());
            self.write_dev_ids(&ids);
        }
    }

    fn unmark_dev(&self, id: &str) {
        let mut ids = self.dev_ids();
        if ids.iter().any(|i| i == id) {
            ids.retain(|i| i != id);
            self.write_dev_ids(&ids);
        }
    }

    /// Whether `id` is a development copy recorded by [`Store::mark_dev`].
    pub fn is_dev(&self, id: &str) -> bool {
        self.dev_ids().iter().any(|i| i == id)
    }

    /// Removes every development copy still recorded: what a killed `plugin dev --official`
    /// left behind. Returns the ids removed. Run once when the engine starts.
    pub fn remove_dev_leftovers(&self) -> Vec<String> {
        let mut gone = Vec::new();
        for id in self.dev_ids() {
            if id.starts_with("dev.") && self.remove(&id).is_ok() {
                gone.push(id);
            }
        }
        // Whatever is left in the record is not installed any more.
        self.write_dev_ids(&[]);
        gone
    }
}

fn connector_summary_from(v: &Value) -> Option<ConnectorSummary> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    Some(ConnectorSummary {
        id: s("id")?,
        name: s("name")?,
        local: v.get("local").and_then(Value::as_bool)?,
        host: s("host"),
    })
}

fn source_from(v: &Value) -> Option<Source> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    if s("kind").as_deref() == Some("skill") {
        return Some(Source {
            kind: "skill".into(),
            url: s("url")?,
            git_ref: s("ref"),
            commit: s("commit").unwrap_or_default(),
            path: s("path"),
        });
    }
    (s("kind")? == "git").then_some(())?;
    Some(Source { kind: "git".into(), url: s("url")?, git_ref: s("ref"), commit: s("commit")?, path: None })
}

fn installed_from(v: &Value) -> Option<Installed> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let level = Level::parse(v.get("level")?.as_str()?)?;
    let id = s("id")?;
    // A recorded id or version that could leave the plugins folder is ignored, not trusted.
    let version = s("version")?;
    if !crate::is_plugin_id(&id) || !crate::is_semver(&version) {
        return None;
    }
    Some(Installed {
        id,
        name: s("name").unwrap_or_default(),
        version,
        level,
        enabled: v.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        permissions: v
            .get("permissions")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default(),
        connectors: v
            .get("connectors")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(connector_summary_from).collect())
            .unwrap_or_default(),
        shows_level: v.get("showsLevel").and_then(Value::as_bool).unwrap_or(true),
        content_hash: s("contentHash")?,
        fingerprint: s("fingerprint")?,
        verified: v.get("verified").and_then(Value::as_bool).unwrap_or(false),
        key_id: s("keyId"),
        installed_at: v.get("installedAt").and_then(Value::as_u64).unwrap_or(0),
        source: v.get("source").and_then(source_from),
    })
}
