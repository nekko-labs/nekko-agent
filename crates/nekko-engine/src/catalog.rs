//! Where models come from: the curated starter list and Hugging Face search,
//! each repo's GGUF quants (split shards collapsed, projector and sidecar
//! files attached) or its MLX folder. A port of
//! `packages/host/src/engine/catalog.ts`, held to it by
//! `tests/golden/catalog.json`.

use crate::{BoxFuture, gguf};
use regress::Regex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const HF_API: &str = "https://huggingface.co/api";
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
/// How long a header that could not be read is not asked for again.
const FAILED_READ_TTL: Duration = Duration::from_secs(60);
const SIDECAR_MAX_BYTES: f64 = 64.0 * 1024.0 * 1024.0;

const QUANT_ORDER: [&str; 20] = [
    "IQ1", "IQ2", "Q2_K", "IQ3", "Q3_K_S", "Q3_K_M", "Q3_K_L", "Q4_0", "IQ4", "Q4_K_S", "Q4_K_M", "Q5_0", "Q5_K_S",
    "Q5_K_M", "Q6_K", "Q8_0", "MXFP4", "BF16", "F16", "F32",
];

fn quant_note(label: &str) -> Option<&'static str> {
    Some(match label {
        "Q3_K_M" => "Smallest useful size. Noticeably rougher.",
        "Q4_K_M" => "The usual choice: best balance of size and quality.",
        "Q5_K_M" => "A little larger, a little better.",
        "Q6_K" => "Close to full quality, much bigger.",
        "Q8_0" => "Effectively full quality. Large.",
        "F16" => "Unquantized. Very large.",
        _ => return None,
    })
}

const SIDECAR_FILES: [&str; 14] = [
    "chat_template.jinja",
    "chat_template.json",
    "chat-template.jinja",
    "tokenizer_config.json",
    "tokenizer.json",
    "tokenizer.model",
    "config.json",
    "generation_config.json",
    "special_tokens_map.json",
    "added_tokens.json",
    "merges.txt",
    "vocab.json",
    "preprocessor_config.json",
    "processor_config.json",
];

/// The starter list (`CURATED`), as the TS exports it.
pub fn curated_entries() -> &'static Vec<Value> {
    static C: OnceLock<Vec<Value>> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(include_str!("curated.json")).unwrap_or_default())
}

macro_rules! regex {
    ($pattern:expr, $flags:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::with_flags($pattern, $flags).expect("a valid built-in pattern"))
    }};
}

mod dependent;

fn test(r: &Regex, s: &str) -> bool {
    r.find(s).is_some()
}

/// One answer from Hugging Face.
pub struct Reply {
    pub status: u16,
    pub body: String,
}

/// How the catalog reaches Hugging Face (a script in the tests).
pub trait Fetch: Send + Sync {
    /// `Err` is a network failure (`fetch` throwing).
    fn get(&self, url: String, headers: Vec<(&'static str, String)>) -> BoxFuture<Result<Reply, String>>;
    /// The status and at most `max` bytes of the body, for reading a file's header.
    /// The read stops at `max` whatever the server sends, so a server that ignores
    /// a `range` header never makes it a whole-file download.
    fn get_bytes(
        &self,
        url: String,
        headers: Vec<(&'static str, String)>,
        max: usize,
    ) -> BoxFuture<Result<(u16, Vec<u8>), String>> {
        let _ = (url, headers, max);
        Box::pin(async { Err("This fetcher cannot read bytes.".to_string()) })
    }
}

/// Hugging Face over HTTPS.
pub struct HttpFetch(pub reqwest::Client);

impl Fetch for HttpFetch {
    fn get(&self, url: String, headers: Vec<(&'static str, String)>) -> BoxFuture<Result<Reply, String>> {
        let client = self.0.clone();
        Box::pin(async move {
            let mut req = client.get(url).timeout(Duration::from_secs(60));
            for (k, v) in headers {
                req = req.header(k, v);
            }
            let res = nekko_net::send("models", req).await.map_err(|e| e.to_string())?;
            let status = res.status().as_u16();
            let body = res.text().await.map_err(|e| e.to_string())?;
            Ok(Reply { status, body })
        })
    }

    fn get_bytes(
        &self,
        url: String,
        headers: Vec<(&'static str, String)>,
        max: usize,
    ) -> BoxFuture<Result<(u16, Vec<u8>), String>> {
        let client = self.0.clone();
        Box::pin(async move {
            let mut req = client.get(url).timeout(Duration::from_secs(60));
            for (k, v) in headers {
                req = req.header(k, v);
            }
            let mut res = nekko_net::send("models", req).await.map_err(|e| e.to_string())?;
            let status = res.status().as_u16();
            let mut body = Vec::new();
            while body.len() < max {
                match res.chunk().await.map_err(|e| e.to_string())? {
                    Some(chunk) => body.extend_from_slice(&chunk[..chunk.len().min(max - body.len())]),
                    None => break,
                }
            }
            Ok((status, body))
        })
    }
}

pub struct Catalog {
    fetch: Arc<dyn Fetch>,
    token: Box<dyn Fn() -> Option<String> + Send + Sync>,
    mlx: Box<dyn Fn() -> bool + Send + Sync>,
    /// Whether AirLLM runs here, so Hugging Face checkpoints are offered.
    airllm: bool,
    cache: Mutex<HashMap<String, (Instant, Value)>>,
    /// Each repo's GGUF files and the hash Hugging Face lists for them, as the last tree read had it.
    oids: Mutex<HashMap<String, HashMap<String, String>>>,
    /// Where header facts are kept for good, one small file per file hash ([`Catalog::with_header_cache`]).
    header_cache: Option<std::path::PathBuf>,
}

/// Bump when the header reader learns something new, so facts kept by an older one are read again
/// (3: PTQ1_0, type 143, is llama.cpp's own from b13302, so it is no longer an unknown weight type).
const HEADER_FACTS_VERSION: u64 = 3;

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The URL a repo file is fetched from (`hfFileUrl`).
pub fn hf_file_url(repo_id: &str, file: &str) -> String {
    let path: Vec<String> = file.split('/').map(encode_uri_component).collect();
    format!("https://huggingface.co/{repo_id}/resolve/main/{}?download=true", path.join("/"))
}

/// `stripFrontMatter`: drop the YAML block a model card opens with.
pub fn strip_front_matter(markdown: &str) -> String {
    if !markdown.starts_with("---") {
        return nekko_js::trim(markdown).to_string();
    }
    let Some(close) = markdown.get(3..).and_then(|rest| rest.find("\n---")).map(|i| i + 3) else {
        return nekko_js::trim(markdown).to_string();
    };
    match markdown[close + 1..].find('\n') {
        None => String::new(),
        Some(i) => nekko_js::trim(&markdown[close + 1 + i + 1..]).to_string(),
    }
}

/// `...-Q4_K_M.gguf` -> `Q4_K_M`, falling back to the bare file name. `TQ1_0` and
/// PrismML's `PTQ1_0` and `PQ2_0` are quants too.
pub fn quant_label(file: &str) -> String {
    let base = file.rsplit('/').next().unwrap_or(file);
    let r = regex!(r"[-_.]((?:IQ|PTQ|PQ|TQ|Q)\d+[A-Z0-9_]*|BF16|F16|F32|MXFP4[A-Z0-9_]*)\.gguf$", "i");
    if let Some(g) = r.find(base).and_then(|m| m.group(1)) {
        return base[g].to_uppercase();
    }
    regex_replace(regex!(r"\.gguf$", "i"), base, "")
}

/// What sets apart builds that share a quantization: a repo that publishes
/// `M-Q8_0.gguf`, `M-v2-Q8_0.gguf` and `M-v2.1-Q8_0.gguf` holds three releases
/// of one model, so those come back as `None`, `v2` and `v2.1`. A repo where
/// every quantization appears once gets `None` throughout, labels as before.
fn variants_of(groups: &[&str]) -> Vec<Option<String>> {
    let quants: Vec<String> = groups.iter().map(|g| quant_label(g)).collect();
    let collides = |q: &String| quants.iter().filter(|x| *x == q).count() > 1;
    if !quants.iter().any(collides) {
        return vec![None; groups.len()];
    }
    let r = regex!(r"[-_.]((?:IQ|Q)\d+[A-Z0-9_]*|BF16|F16|F32|MXFP4[A-Z0-9_]*)\.gguf$", "i");
    // The file name before its quantization, or `None` when it names none.
    let stems: Vec<Option<&str>> = groups
        .iter()
        .map(|g| {
            let base = g.rsplit('/').next().unwrap_or(g);
            r.find(base).map(|m| &base[..m.range().start])
        })
        .collect();
    let named: Vec<&str> = stems.iter().flatten().copied().collect();
    let is_sep = |c: u8| matches!(c, b'-' | b'_' | b'.');
    let mut p = named.iter().map(|s| s.len()).min().unwrap_or(0);
    while p > 0 && !named.iter().all(|s| s.as_bytes()[..p] == named[0].as_bytes()[..p]) {
        p -= 1;
    }
    // Back off to a word boundary, so `v2` and `v2.1` do not share the `v2`.
    while p > 0 && !named.iter().all(|s| s.len() == p || is_sep(s.as_bytes()[p]) || is_sep(s.as_bytes()[p - 1])) {
        p -= 1;
    }
    let mut variants: Vec<Option<String>> = stems
        .iter()
        .map(|s| {
            s.map(|s| s[p..].trim_start_matches(|c: char| c.is_ascii() && is_sep(c as u8)).to_string())
                .filter(|v| !v.is_empty())
        })
        .collect();
    // Same file name in two folders: the folder is what differs.
    let labels: Vec<(Option<String>, &String)> = variants.iter().cloned().zip(quants.iter()).collect();
    for (i, v) in variants.iter_mut().enumerate() {
        if labels.iter().filter(|l| **l == labels[i]).count() > 1 {
            *v = groups[i].rsplit_once('/').map(|(dir, _)| dir.to_string()).or(v.take());
        }
    }
    variants
}

/// `a` before `b` with runs of digits compared as numbers (`v2` < `v10`).
fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    let chunks = |s: &str| -> Vec<(bool, String)> {
        let mut out: Vec<(bool, String)> = Vec::new();
        for c in s.chars() {
            let d = c.is_ascii_digit();
            match out.last_mut() {
                Some((was, run)) if *was == d => run.push(c),
                _ => out.push((d, c.to_string())),
            }
        }
        out
    };
    for (x, y) in chunks(a).iter().zip(chunks(b).iter()) {
        let o = if x.0 && y.0 {
            let (xs, ys) = (x.1.trim_start_matches('0'), y.1.trim_start_matches('0'));
            xs.len().cmp(&ys.len()).then_with(|| xs.cmp(ys))
        } else {
            x.1.to_lowercase().cmp(&y.1.to_lowercase())
        };
        if o.is_ne() {
            return o;
        }
    }
    a.len().cmp(&b.len())
}

/// A repo's model with each quant's `stock` filled in: whether stock llama.cpp
/// knows its format ([`crate::gguf::is_stock_quant`]), so an app can offer a
/// build of the same model the managed engine can run without a list of its
/// own. Applied where the daemon answers the apps, not inside [`Catalog`], so
/// the catalog's own output (and its goldens) stay as they were. A repo with
/// several releases labels a build `v2.1 Q8_0`; its `quant` is the format alone.
pub fn with_stock(mut model: Value) -> Value {
    let dependent = model["dependent"] == true;
    for q in model.get_mut("quants").and_then(Value::as_array_mut).into_iter().flatten() {
        let mlx = q.get("format").and_then(Value::as_str) == Some("mlx");
        let format = q.get("quant").or_else(|| q.get("label")).and_then(Value::as_str).unwrap_or_default();
        let stock = !dependent && q["dependent"] != true && !mlx && crate::gguf::is_stock_quant(format);
        if let Some(o) = q.as_object_mut() {
            o.insert("stock".into(), json!(stock));
        }
    }
    model
}

fn rank(label: &str) -> usize {
    let upper = label.to_uppercase();
    QUANT_ORDER.iter().position(|q| upper.starts_with(q)).unwrap_or(QUANT_ORDER.len())
}

/// The first match replaced (a pattern without the `g` flag).
fn regex_replace(r: &Regex, s: &str, with: &str) -> String {
    match r.find(s) {
        Some(m) => format!("{}{with}{}", &s[..m.range().start], &s[m.range().end..]),
        None => s.to_string(),
    }
}

fn pretty_name(repo: &str) -> String {
    let stripped = regex_replace(regex!(r"[-_]?GGUF$", "i"), repo, "");
    nekko_js::trim(&stripped.replace(['-', '_'], " ")).to_string()
}

/// `Qwen2.5-7B-Instruct` -> `7B`. Display only.
fn param_hint(repo: &str) -> Option<String> {
    let r = regex!(r"(\d+(?:\.\d+)?[BM])(?![a-z])", "i");
    r.find(repo).and_then(|m| m.group(1)).map(|g| repo[g].to_uppercase())
}

fn capability_tags(hf_tags: &[String], repo: &str) -> Vec<&'static str> {
    let text = format!("{} {repo}", hf_tags.join(" ")).to_lowercase();
    let mut tags = Vec::new();
    tags.push(if test(regex!(r"embed|bge|e5-|gte-", ""), &text) { "embedding" } else { "chat" });
    if test(regex!(r"coder|code|starcoder|deepseek-?coder", ""), &text) {
        tags.push("code");
    }
    if test(regex!(r"reason|r1|qwq|thinking|gpt-oss", ""), &text) {
        tags.push("reasoning");
    }
    if test(regex!(r"vision|vl|multimodal|llava|gemma-3", ""), &text) {
        tags.push("vision");
    }
    tags
}

/// `row.tags ?? []` as strings.
fn tags_of(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().map(nekko_js::display).collect()).unwrap_or_default()
}

fn base_model_of(tags: &[String]) -> Option<String> {
    let t = tags.iter().find(|t| t.starts_with("base_model:"))?;
    let rest: Vec<&str> = t.split(':').skip(1).collect();
    Some(rest.join(":")).filter(|s| !s.is_empty())
}

fn license_of(tags: &[String]) -> Option<String> {
    tags.iter().find(|t| t.starts_with("license:")).map(|t| t["license:".len()..].to_string()).filter(|s| !s.is_empty())
}

fn as_time(v: Option<&Value>) -> Option<Value> {
    let s = v.filter(|v| nekko_js::truthy(Some(v)))?;
    let t = nekko_usage::date::parse(&nekko_js::display(s));
    t.is_finite().then(|| crate::num(t))
}

/// `a.localeCompare(b)` by path, as `parts.sort` does.
fn by_locale(a: &str, b: &str) -> std::cmp::Ordering {
    nekko_usage::locale_compare(a, b)
}

/// JavaScript's default sort: UTF-16 code units.
fn by_units(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

#[derive(Clone)]
struct TreeFile {
    is_dir: bool,
    path: Option<String>,
    size: f64,
    /// The hash of the content: the LFS oid of a large file, else the git blob id.
    oid: Option<String>,
}

fn tree_files(tree: &Value) -> Vec<TreeFile> {
    tree.as_array()
        .map(|a| {
            a.iter()
                .map(|f| TreeFile {
                    is_dir: f.get("type").and_then(Value::as_str) == Some("directory"),
                    path: f.get("path").and_then(Value::as_str).map(str::to_string),
                    size: f.get("size").and_then(Value::as_f64).unwrap_or(0.0),
                    oid: f.pointer("/lfs/oid").or_else(|| f.get("oid")).and_then(Value::as_str).map(str::to_string),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The projector and the config/tokenizer sidecars a repo ships.
fn companions_of(tree: &[TreeFile]) -> (Option<String>, Vec<String>) {
    let projector = tree
        .iter()
        .find(|f| {
            !f.is_dir
                && f.path
                    .as_deref()
                    .is_some_and(|p| test(regex!("mmproj", "i"), p) && p.to_lowercase().ends_with(".gguf"))
        })
        .and_then(|f| f.path.clone());
    let sidecars = tree
        .iter()
        .filter(|f| {
            !f.is_dir
                && f.path.as_deref().is_some_and(|p| {
                    !p.is_empty() && SIDECAR_FILES.contains(&p.rsplit('/').next().unwrap_or("").to_lowercase().as_str())
                })
                && f.size <= SIDECAR_MAX_BYTES
        })
        .filter_map(|f| f.path.clone())
        .collect();
    (projector, sidecars)
}

/// The files that make a Hugging Face model folder (weights, config,
/// tokenizer, templates) at a repo's root, and its weights largest first.
fn folder_files(tree: &Value) -> Option<(Vec<TreeFile>, String)> {
    let folder_file = regex!(
        r"(^|\/)(config\.json|generation_config\.json|.*\.safetensors|model\.safetensors\.index\.json|tokenizer[^/]*|special_tokens_map\.json|vocab\.(json|txt)|merges\.txt|[^/]*\.tiktoken|chat_template\.(json|jinja)|preprocessor_config\.json|processor_config\.json)$",
        "i"
    );
    let files: Vec<TreeFile> = tree_files(tree)
        .into_iter()
        .filter(|f| {
            !f.is_dir && f.path.as_deref().is_some_and(|p| !p.is_empty() && !p.contains('/') && test(folder_file, p))
        })
        .collect();
    let mut weights: Vec<&TreeFile> =
        files.iter().filter(|f| f.path.as_deref().unwrap_or("").to_lowercase().ends_with(".safetensors")).collect();
    weights.sort_by(|a, b| b.size.partial_cmp(&a.size).unwrap_or(std::cmp::Ordering::Equal));
    if !files.iter().any(|f| f.path.as_deref() == Some("config.json")) || weights.is_empty() {
        return None;
    }
    let main = weights[0].path.clone().unwrap_or_default();
    Some((files, main))
}

/// The whole folder as one download: the main weights file, the rest as extras.
fn folder_quant(files: &[TreeFile], main: String, label: String, note: &str, format: &str) -> Value {
    let mut extra: Vec<String> = files.iter().filter_map(|f| f.path.clone()).filter(|p| *p != main).collect();
    extra.sort_by(|a, b| by_units(a, b));
    json!({
        "label": label,
        "file": main,
        "sizeBytes": crate::num(files.iter().fold(0.0, |n, f| n + f.size)),
        "extraFiles": extra,
        "note": note,
        "format": format,
    })
}

/// A Hugging Face checkpoint (not MLX) as one download, for AirLLM.
pub fn safetensors_quant(id: &str, tree: &Value) -> Option<Value> {
    let (files, main) = folder_files(tree)?;
    if test(regex!("mlx", "i"), id) {
        return None;
    }
    Some(folder_quant(&files, main, "Safetensors".into(), "Original weights, for AirLLM", "safetensors"))
}

/// `mlxQuant`: an MLX repo as one download, the whole folder.
pub fn mlx_quant(id: &str, tree: &Value, tagged_mlx: bool) -> Option<Value> {
    let (files, main) = folder_files(tree)?;
    if !(tagged_mlx || test(regex!("mlx", "i"), id) || id == "incoai/Qwen3.8-27B-DFlash2") {
        return None;
    }
    let name = nekko_js::slice16(id, 200);
    let bits =
        regex!(r"(?:^|\D)(\d{1,3})[-_]?bit", "i").find(name).and_then(|m| m.group(1)).map(|g| name[g].to_string());
    let label = match bits {
        Some(b) => format!("{b}bit"),
        None if test(regex!("bf16", "i"), name) => "BF16".into(),
        None if test(regex!("fp16|f16", "i"), name) => "FP16".into(),
        None => "MLX".into(),
    };
    Some(folder_quant(&files, main, label, "MLX, for Apple Silicon", "mlx"))
}

/// Copy `from[key]` into `o` as `name` when present (a JSON `null` stays, as in JS).
fn copy(o: &mut Map<String, Value>, name: &str, from: Option<&Value>) {
    if let Some(v) = from {
        o.insert(name.into(), v.clone());
    }
}

impl Catalog {
    pub fn new(
        fetch: Arc<dyn Fetch>,
        token: Box<dyn Fn() -> Option<String> + Send + Sync>,
        mlx: Box<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        Self { fetch, token, mlx, airllm: false, cache: Mutex::default(), oids: Mutex::default(), header_cache: None }
    }

    /// Keep what a build's header says in `dir`, one file per Hugging Face file hash (the LFS
    /// oid, a hash of the content), so a header is downloaded once ever per file content,
    /// across restarts. Only a successful read is written down.
    pub fn with_header_cache(mut self, dir: std::path::PathBuf) -> Self {
        self.header_cache = Some(dir);
        self
    }

    fn oid_of(&self, id: &str, file: &str) -> Option<String> {
        self.oids.lock().unwrap_or_else(|e| e.into_inner()).get(id)?.get(file).cloned()
    }

    fn facts_path(&self, oid: &str) -> Option<std::path::PathBuf> {
        // An oid is hex; anything else never becomes a file name.
        (!oid.is_empty() && oid.bytes().all(|b| b.is_ascii_alphanumeric()))
            .then(|| self.header_cache.as_ref().map(|d| d.join(format!("{oid}.json"))))
            .flatten()
    }

    fn stored_facts(&self, oid: &str) -> Option<Value> {
        let doc: Value = serde_json::from_slice(&std::fs::read(self.facts_path(oid)?).ok()?).ok()?;
        (doc.get("version").and_then(Value::as_u64) == Some(HEADER_FACTS_VERSION)).then(|| doc.get("facts").cloned())?
    }

    fn store_facts(&self, oid: &str, facts: &Value) {
        let Some(path) = self.facts_path(oid) else { return };
        let doc = json!({ "version": HEADER_FACTS_VERSION, "facts": facts });
        let _ = nekko_js::fs::atomic_write(
            &path,
            doc.to_string().as_bytes(),
            nekko_js::fs::AtomicWrite { create_dir: true, ..Default::default() },
        );
    }

    fn headers(&self) -> Vec<(&'static str, String)> {
        let mut h = vec![("accept", "application/json".to_string()), ("user-agent", "nekko-agent".to_string())];
        if let Some(t) = (self.token)().filter(|t| !t.is_empty()) {
            h.push(("authorization", format!("Bearer {t}")));
        }
        h
    }

    /// Bytes `from..to` of a repo file, or `None` when Hugging Face would not give
    /// them. Asks for just that range; [`Fetch::get_bytes`] stops at its length anyway.
    /// A server that ignores the range answers 200 from the start of the file, which
    /// is only what was asked for when `from` is 0.
    async fn file_range(&self, id: &str, file: &str, from: usize, to: usize) -> Option<Vec<u8>> {
        let mut headers = self.headers();
        headers.retain(|(k, _)| *k != "accept");
        headers.push(("range", format!("bytes={from}-{}", to - 1)));
        let (status, body) = self.fetch.get_bytes(hf_file_url(id, file), headers, to - from).await.ok()?;
        (status == 206 || (status == 200 && from == 0)).then_some(body)
    }

    pub fn facts_are_dependent(facts: &Value) -> bool {
        facts["adapter"] == true || facts["architecture"].as_str().is_some_and(dependent::draft_arch)
    }

    /// What a repo file's header says that decides whether an engine can run it
    /// (`unknownWeightType`, `minEngineBuild`), without any request: from this
    /// session's reads, or from the folder of facts kept for good under the file's hash.
    pub fn known_facts(&self, id: &str, file: &str) -> Option<Value> {
        let key = format!("facts:{id}/{file}");
        if let Some((at, v)) = self.cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
            && !v.is_null()
            && at.elapsed() < CACHE_TTL
        {
            return Some(v.clone());
        }
        let facts = self.stored_facts(&self.oid_of(id, file)?)?;
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).insert(key, (Instant::now(), facts.clone()));
        Some(facts)
    }

    /// The same, reading the first few MB of the file when nothing is known. A header is
    /// downloaded once ever per file content: the result is kept under the file's hash. `None`
    /// when the header could not be read, which is remembered for a minute and not written down.
    pub async fn file_facts(&self, id: &str, file: &str) -> Option<Value> {
        if let Some(known) = self.known_facts(id, file) {
            return Some(known);
        }
        let key = format!("facts:{id}/{file}");
        if let Some((at, v)) = self.cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
            && v.is_null()
            && at.elapsed() < FAILED_READ_TTL
        {
            return None;
        }
        let facts = self.read_file_facts(id, file).await;
        if let (Some(f), Some(oid)) = (&facts, self.oid_of(id, file)) {
            self.store_facts(&oid, f);
        }
        let remember = facts.clone().unwrap_or(Value::Null);
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).insert(key, (Instant::now(), remember));
        facts
    }

    async fn read_file_facts(&self, id: &str, file: &str) -> Option<Value> {
        let mut head = self.file_range(id, file, 0, gguf::HEADER_FIRST_READ).await?;
        let whole = head.len() < gguf::HEADER_FIRST_READ;
        let meta = match gguf::read_metadata_prefix(&head, whole) {
            gguf::HeaderRead::Done(meta) => meta,
            // A big vocabulary pushes the tensor table further in: read on, up to the most a header may take.
            gguf::HeaderRead::NeedMore => {
                let rest = self.file_range(id, file, head.len(), gguf::HEADER_MAX_READ).await?;
                head.extend_from_slice(&rest);
                match gguf::read_metadata_prefix(&head, true) {
                    gguf::HeaderRead::Done(meta) => meta,
                    gguf::HeaderRead::NeedMore => None,
                }
            }
        }?;
        let mut facts = Map::new();
        if let Some(t) = meta.unknown_weight_type {
            facts.insert("unknownWeightType".into(), json!(t));
        }
        if let Some(b) = meta.min_engine_build {
            facts.insert("minEngineBuild".into(), json!(b));
        }
        for (k, v) in [
            ("architecture", meta.architecture),
            ("adapterBaseRepo", meta.adapter_base_repo),
            ("sourceRepo", meta.source_repo),
        ] {
            if let Some(v) = v {
                facts.insert(k.into(), json!(v));
            }
        }
        if meta.dependent_adapter {
            facts.insert("adapter".into(), json!(true));
        }
        if meta.lora {
            facts.insert("lora".into(), json!(true));
        }
        Some(Value::Object(facts))
    }

    /// What the engine in use makes of each build of a repo whose header has been read,
    /// as the library rows say it of files on disk ([`crate::load_check`]):
    /// `{ <file>: loadCheck }` for the builds something is in the way of.
    ///
    /// Nothing is fetched to answer this, so opening a repo's page costs nothing: the builds
    /// whose header is already known (read earlier this session, or kept under the file's
    /// hash by [`Self::with_header_cache`]) are judged and the rest say nothing, so the page
    /// keeps its size-based fit for them. `open` names the one build the person opened or is
    /// about to download: its header is read now (the first 4 MiB, 16 at most; once ever per
    /// file content) and it is judged too. Each build is judged on its own header, exactly as
    /// the library judges the file after it is downloaded, so the list and the row agree; a
    /// build is never judged by another build's header.
    pub async fn load_checks(&self, id: &str, engine: &crate::load_check::EngineInUse, open: Option<&str>) -> Value {
        let model = self.model(id).await;
        let files: Vec<String> = model
            .get("quants")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|q| q.get("format").and_then(Value::as_str) != Some("mlx"))
            .filter_map(|q| Some(q.get("file")?.as_str()?.to_string()))
            .collect();
        if let Some(file) = open.filter(|f| files.iter().any(|x| x == f)) {
            self.file_facts(id, file).await;
        }
        let mut out = Map::new();
        for file in &files {
            let Some(facts) = self.known_facts(id, file) else { continue };
            let mut row = facts.as_object().cloned().unwrap_or_default();
            let stem = file.rsplit('/').next().unwrap_or(file).trim_end_matches(".gguf").to_string();
            row.insert("name".into(), json!(stem));
            if let Some(check) = crate::load_check::load_check(&Value::Object(row), engine) {
                out.insert(file.clone(), check.to_value());
            }
        }
        Value::Object(out)
    }

    async fn get_json(&self, url: String) -> Option<Value> {
        let reply = self.fetch.get(url, self.headers()).await.ok()?;
        if !(200..300).contains(&reply.status) {
            return None;
        }
        serde_json::from_str(&reply.body).ok()
    }

    async fn tree_for(&self, id: &str) -> Option<Value> {
        self.get_json(format!("{HF_API}/models/{id}/tree/main?recursive=true")).await
    }

    /// A repo's GGUF files as quantization options (`quantsFor`).
    pub async fn quants_for(&self, id: &str, tags: Option<&[String]>, mlx_format: bool) -> Vec<Value> {
        self.quants_as(id, tags, if mlx_format { "mlx" } else { "gguf" }).await
    }

    /// Offer Hugging Face checkpoints (`format: safetensors`) for AirLLM.
    pub fn with_airllm(mut self, on: bool) -> Self {
        self.airllm = on;
        self
    }

    /// A repo's builds of one kind: `gguf` (falling back to MLX, then a
    /// checkpoint), `mlx`, or `safetensors`.
    async fn quants_as(&self, id: &str, tags: Option<&[String]>, kind: &str) -> Vec<Value> {
        let Some(tree_value) = self.tree_for(id).await else { return Vec::new() };
        let tree = tree_files(&tree_value);
        let ggufs: Vec<&TreeFile> = tree
            .iter()
            .filter(|f| !f.is_dir && f.path.as_deref().is_some_and(|p| p.to_lowercase().ends_with(".gguf")))
            .collect();
        let listed: HashMap<String, String> =
            ggufs.iter().filter_map(|f| Some((f.path.clone()?, f.oid.clone()?))).collect();
        self.oids.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), listed);
        let mlx = if (self.mlx)() {
            mlx_quant(id, &tree_value, tags.is_some_and(|t| t.iter().any(|x| x == "mlx")))
        } else {
            None
        };
        let checkpoint = || self.airllm.then(|| safetensors_quant(id, &tree_value)).flatten();
        if kind == "safetensors" {
            return checkpoint().into_iter().collect();
        }
        if kind == "mlx" || ggufs.is_empty() {
            return mlx.or_else(|| if kind == "mlx" { None } else { checkpoint() }).into_iter().collect();
        }
        let mut groups: Vec<(String, Vec<(String, f64)>)> = Vec::new();
        for f in ggufs {
            let path = f.path.clone().unwrap_or_default();
            // The projector rides alongside the main model; adapters have their own choices.
            if test(regex!("mmproj", "i"), &path) {
                continue;
            }
            let group = regex_replace(regex!(r"-\d{5}-of-\d{5}\.gguf$", "i"), &path, ".gguf");
            match groups.iter_mut().find(|(g, _)| *g == group) {
                Some((_, list)) => list.push((path, f.size)),
                None => groups.push((group, vec![(path, f.size)])),
            }
        }
        let (projector, sidecars) = companions_of(&tree);
        let variants = variants_of(&groups.iter().map(|(g, _)| g.as_str()).collect::<Vec<_>>());
        let mut quants: Vec<(Option<String>, usize, Value)> = Vec::new();
        for ((group, mut parts), variant) in groups.into_iter().zip(variants) {
            parts.sort_by(|a, b| by_locale(&a.0, &b.0));
            let quant = quant_label(&group);
            let mut extra: Vec<String> = parts[1..].iter().map(|p| p.0.clone()).collect();
            let dependent = dependent::hint(&parts[0].0);
            if !dependent {
                extra.extend(projector.clone());
                extra.extend(sidecars.iter().cloned());
            }
            let mut o = Map::new();
            // The label is how a build is asked for (and its download job
            // named), so two builds never share one.
            let label = match &variant {
                Some(v) => format!("{v} {quant}"),
                None => quant.clone(),
            };
            o.insert("label".into(), json!(label));
            o.insert("file".into(), json!(parts[0].0));
            o.insert("sizeBytes".into(), crate::num(parts.iter().fold(0.0, |n, p| n + p.1)));
            o.insert("extraFiles".into(), json!(extra));
            if dependent {
                o.insert("dependent".into(), json!(true));
            }
            if let Some(note) = quant_note(&quant) {
                o.insert("note".into(), json!(note));
            }
            if let Some(v) = &variant {
                o.insert("variant".into(), json!(v));
                o.insert("quant".into(), json!(quant));
            }
            quants.push((variant, rank(&quant), Value::Object(o)));
        }
        // Newest release first (`v2.1` before `v2` before the unmarked one),
        // then smallest build first within each.
        quants.sort_by(|a, b| match (&a.0, &b.0) {
            (Some(x), Some(y)) => natural(y, x).then(a.1.cmp(&b.1)),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.1.cmp(&b.1),
        });
        quants.into_iter().map(|(_, _, q)| q).chain(mlx).collect()
    }

    /// The starter list, with each repo's real files and sizes filled in.
    pub async fn curated(&self) -> Vec<Value> {
        let filled = futures_util::future::join_all(curated_entries().iter().map(|entry| async move {
            let id = entry.get("id").and_then(Value::as_str).unwrap_or_default();
            let quants = self.quants_for(id, None, false).await;
            let mut o = entry.as_object().cloned().unwrap_or_default();
            o.insert("quants".into(), json!(quants));
            (quants.is_empty(), Value::Object(o))
        }))
        .await;
        filled.into_iter().filter(|(empty, _)| !empty).map(|(_, v)| v).collect()
    }

    /// Free-text search over Hugging Face: GGUF repos, or MLX checkpoints.
    pub async fn search(&self, query: &str, limit: usize, mlx_format: bool) -> Vec<Value> {
        self.search_as(query, limit, if mlx_format { "mlx" } else { "gguf" }, Sort::Best).await
    }

    async fn search_as(&self, query: &str, limit: usize, kind: &str, sort: Sort) -> Vec<Value> {
        let q = nekko_js::trim(query);
        if q.is_empty() && kind == "gguf" {
            return self.curated().await;
        }
        let mlx_format = kind == "mlx";
        let filter = match kind {
            "mlx" => "filter=mlx&pipeline_tag=text-generation",
            "safetensors" => "filter=safetensors&pipeline_tag=text-generation",
            _ => "filter=gguf",
        };
        let url = |sort: &str| {
            format!(
                "{HF_API}/models?{filter}&search={}&sort={sort}&direction=-1&limit={limit}&full=true",
                encode_uri_component(q)
            )
        };
        let as_rows = |v: Option<Value>| match v {
            Some(Value::Array(rows)) => Some(rows),
            _ => None,
        };
        let mut rows = if let Some(field) = sort.field() {
            let Some(rows) = as_rows(self.get_json(url(field)).await) else { return Vec::new() };
            rows
        } else {
            // Hugging Face's download count trails a release by days, so a model
            // published this week sorts below hundreds of older matches by
            // downloads alone. The trending list carries it from day one.
            let (popular, trending) =
                tokio::join!(self.get_json(url("downloads")), self.get_json(url("trendingScore")));
            let (popular, trending) = (as_rows(popular), as_rows(trending));
            if popular.is_none() && trending.is_none() {
                return Vec::new();
            }
            interleave_search(popular.unwrap_or_default(), trending.unwrap_or_default())
        };
        // The known MLX head is usable by mlx-vlm but is not tagged `mlx` upstream.
        let head = "incoai/Qwen3.8-27B-DFlash2";
        if mlx_format
            && !q.is_empty()
            && head.to_ascii_lowercase().contains(&q.to_ascii_lowercase())
            && !rows.iter().any(|r| r["id"] == head || r["modelId"] == head)
            && let Some(mut row) = self.get_json(format!("{HF_API}/models/{head}")).await
        {
            row["id"] = json!(head);
            rows.insert(0, row);
            sort.order(&mut rows);
        }
        let found = futures_util::future::join_all(rows.iter().take(limit).map(|row| async move {
            let id = nekko_js::coalesce(row.get("id"), row.get("modelId")).filter(|v| nekko_js::truthy(Some(v)))?;
            let id = nekko_js::display(id);
            let tags = row.get("tags").filter(|t| !t.is_null()).map(|_| tags_of(row.get("tags")));
            let quants = self.quants_as(&id, tags.as_deref(), kind).await;
            if quants.is_empty() {
                return None;
            }
            let all_tags = tags.unwrap_or_default();
            let (owner, repo) = split_id(&id);
            let mut o = Map::new();
            o.insert("id".into(), json!(id));
            o.insert("name".into(), json!(pretty_name(repo.unwrap_or(&id))));
            o.insert("owner".into(), json!(owner));
            if let Some(p) = param_hint(repo.unwrap_or("")) {
                o.insert("parameterSize".into(), json!(p));
            }
            o.insert("tags".into(), json!(capability_tags(&all_tags, repo.unwrap_or(""))));
            if dependent::dependent_hint(&id, &all_tags, &quants) {
                o.insert("dependent".into(), json!(true));
            }
            o.insert("quants".into(), json!(quants));
            copy(&mut o, "downloads", row.get("downloads"));
            copy(&mut o, "likes", row.get("likes"));
            copy(&mut o, "updatedAt", as_time(row.get("lastModified")).as_ref());
            copy(&mut o, "createdAt", as_time(row.get("createdAt")).as_ref());
            copy(&mut o, "pipelineTag", row.get("pipeline_tag"));
            copy(&mut o, "baseModel", base_model_of(&all_tags).map(Value::String).as_ref());
            copy(&mut o, "hfTags", row.get("tags"));
            o.insert("gated".into(), json!(nekko_js::truthy(row.get("gated"))));
            Some(Value::Object(o))
        }))
        .await;
        found.into_iter().flatten().collect()
    }

    /// One repo's detail, including every GGUF it publishes (cached ten minutes).
    pub async fn model(&self, id: &str) -> Value {
        if let Some((at, v)) = self.cache.lock().unwrap_or_else(|e| e.into_inner()).get(id)
            && at.elapsed() < CACHE_TTL
        {
            return v.clone();
        }
        let info = self.get_json(format!("{HF_API}/models/{id}")).await;
        let info_tags = info.as_ref().and_then(|i| i.get("tags")).filter(|t| !t.is_null()).map(|t| tags_of(Some(t)));
        let quants = self.quants_for(id, info_tags.as_deref(), false).await;
        let value = if quants.is_empty() {
            Value::Null
        } else {
            let tags = info_tags.unwrap_or_default();
            let (owner, repo) = split_id(id);
            let field = |k: &str| info.as_ref().and_then(|i| i.get(k));
            let card = |k: &str| field("cardData").and_then(|c| c.get(k));
            let mut o = Map::new();
            o.insert("id".into(), json!(id));
            o.insert("name".into(), json!(pretty_name(repo.unwrap_or(id))));
            o.insert("owner".into(), json!(owner));
            if let Some(p) = param_hint(repo.unwrap_or("")) {
                o.insert("parameterSize".into(), json!(p));
            }
            copy(&mut o, "summary", card("summary"));
            o.insert("tags".into(), json!(capability_tags(&tags, repo.unwrap_or(""))));
            if dependent::dependent_hint(id, &tags, &quants) {
                o.insert("dependent".into(), json!(true));
            }
            o.insert("quants".into(), json!(quants));
            copy(&mut o, "downloads", field("downloads"));
            copy(&mut o, "likes", field("likes"));
            copy(&mut o, "updatedAt", as_time(field("lastModified")).as_ref());
            copy(&mut o, "createdAt", as_time(field("createdAt")).as_ref());
            copy(&mut o, "pipelineTag", field("pipeline_tag"));
            let base = card("base_model")
                .filter(|v| !v.is_null())
                .cloned()
                .or_else(|| base_model_of(&tags).map(Value::String));
            copy(&mut o, "baseModel", base.as_ref());
            copy(&mut o, "hfTags", field("tags"));
            let license =
                card("license").filter(|v| !v.is_null()).cloned().or_else(|| license_of(&tags).map(Value::String));
            copy(&mut o, "license", license.as_ref());
            o.insert("gated".into(), json!(nekko_js::truthy(field("gated"))));
            Value::Object(o)
        };
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), (Instant::now(), value.clone()));
        value
    }

    /// One model's own page: `model` plus its card.
    pub async fn detail(&self, id: &str) -> Value {
        let (base, card) = tokio::join!(self.model(id), self.readme(id));
        let Value::Object(mut o) = base else { return Value::Null };
        match card {
            Ok(Some(text)) => {
                o.insert("readme".into(), json!(text));
            }
            Ok(None) => {}
            Err(e) => {
                o.insert("readmeError".into(), json!(e));
            }
        }
        Value::Object(o)
    }

    /// The model card, front matter stripped; `Ok(None)` when there is none.
    async fn readme(&self, id: &str) -> Result<Option<String>, String> {
        match self.fetch.get(format!("https://huggingface.co/{id}/raw/main/README.md"), self.headers()).await {
            Err(_) => Err("Couldn't reach Hugging Face for the model card.".into()),
            Ok(r) if r.status == 404 => Ok(None),
            Ok(r) if !(200..300).contains(&r.status) => Err(format!("Hugging Face answered {}.", r.status)),
            Ok(r) => Ok(Some(strip_front_matter(&r.body))),
        }
    }

    /// The files a model on disk could be missing: its projector and small configs.
    pub async fn companions(&self, id: &str) -> Value {
        let Some(tree) = self.tree_for(id).await else { return Value::Null };
        let (projector, sidecars) = companions_of(&tree_files(&tree));
        let mut o = Map::new();
        if let Some(p) = projector {
            o.insert("projector".into(), json!(p));
        }
        o.insert("sidecars".into(), json!(sidecars));
        Value::Object(o)
    }

    /// The size of the projector [`companions`](Self::companions) names, when the repo ships one.
    pub async fn projector_bytes(&self, id: &str) -> Option<f64> {
        let files = tree_files(&self.tree_for(id).await?);
        let projector = companions_of(&files).0?;
        files.iter().find(|f| f.path.as_deref() == Some(projector.as_str())).map(|f| f.size)
    }

    /// `engine:catalog(query, format, sort)`, as the host picks the call.
    pub async fn catalog(&self, query: &Value, format: &Value, sort: &Value) -> Vec<Value> {
        let sort = Sort::from_arg(sort);
        if format == "mlx" || (format == "safetensors" && self.airllm) {
            let q = if query.is_null() { String::new() } else { nekko_js::display(query) };
            return self.search_as(&q, 20, if format == "mlx" { "mlx" } else { "safetensors" }, sort).await;
        }
        if nekko_js::truthy(Some(query)) {
            self.search_as(&nekko_js::display(query), 20, "gguf", sort).await
        } else {
            self.curated().await
        }
    }
}

/// The order a search is answered in (`CatalogSort` in `@nekko-agent/shared`).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sort {
    /// The most downloaded and the trending matches, alternating.
    Best,
    /// By when the repository was published.
    Newest,
    Downloads,
}

impl Sort {
    /// Anything unknown (an older or newer app) is the default order.
    fn from_arg(v: &Value) -> Self {
        match v.as_str() {
            Some("newest") => Sort::Newest,
            Some("downloads") => Sort::Downloads,
            _ => Sort::Best,
        }
    }

    /// The Hugging Face field to sort by, when one request answers it.
    fn field(self) -> Option<&'static str> {
        match self {
            Sort::Best => None,
            Sort::Newest => Some("createdAt"),
            Sort::Downloads => Some("downloads"),
        }
    }

    /// Puts a row added by hand where this order has it.
    fn order(self, rows: &mut [Value]) {
        match self {
            Sort::Best => {}
            // ISO timestamps in UTC, so the text sorts as the time does.
            Sort::Newest => rows.sort_by(|a, b| b["createdAt"].as_str().cmp(&a["createdAt"].as_str())),
            Sort::Downloads => rows.sort_by_key(|r| std::cmp::Reverse(r["downloads"].as_u64())),
        }
    }
}

/// The most downloaded and the trending answers to one search, alternating
/// (most downloaded first) with each repo once, so a new release and the
/// established ones both reach the first page.
pub fn interleave_search(popular: Vec<Value>, trending: Vec<Value>) -> Vec<Value> {
    let id_of = |row: &Value| nekko_js::coalesce(row.get("id"), row.get("modelId")).map(nekko_js::display);
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(popular.len() + trending.len());
    let (mut a, mut b) = (popular.into_iter(), trending.into_iter());
    loop {
        let (x, y) = (a.next(), b.next());
        if x.is_none() && y.is_none() {
            return out;
        }
        for row in [x, y].into_iter().flatten() {
            // A row with no id is kept as it was; the search drops it later.
            if id_of(&row).is_none_or(|id| seen.insert(id)) {
                out.push(row);
            }
        }
    }
}

/// `const [owner, repo] = id.split('/')`.
fn split_id(id: &str) -> (&str, Option<&str>) {
    let mut parts = id.split('/');
    let owner = parts.next().unwrap_or(id);
    (owner, parts.next())
}
