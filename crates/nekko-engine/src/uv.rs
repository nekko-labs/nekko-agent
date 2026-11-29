//! A pinned `uv`, fetched as a tracked download job, for the runtimes that
//! live in their own Python under the engine folder (MLX, AirLLM).

use crate::download::{After, Downloads, Request, Verify};
use crate::install::{InstallIo, sha256_file};
use crate::mlx::MlxIo;
use nekko_tools::path::native as path;
use serde_json::Value;
use std::sync::Arc;

/// Pinned so an install is reproducible.
pub const UV_VERSION: &str = "0.12.21";

/// uv's release asset for this machine; `None` where uv publishes none we use.
pub fn asset(platform: &str, arch: &str) -> Option<&'static str> {
    match (platform, arch) {
        ("darwin", "arm64") => Some("uv-aarch64-apple-darwin.tar.gz"),
        ("linux", "x64") => Some("uv-x86_64-unknown-linux-gnu.tar.gz"),
        ("win32", "x64") => Some("uv-x86_64-pc-windows-msvc.zip"),
        _ => None,
    }
}

/// uv's GitHub release entry for `asset`, or the message to show.
pub async fn release_asset(io: &dyn InstallIo, asset: &str) -> Result<Value, String> {
    let url = format!("https://api.github.com/repos/astral-sh/uv/releases/tags/{UV_VERSION}");
    // GitHub's API answers 403 to a request without a User-Agent.
    let headers =
        vec![("Accept".into(), "application/vnd.github+json".into()), ("User-Agent".into(), "nekko-agent".into())];
    let release = match io.get(url, headers, None).await {
        Ok((status, body)) if (200..300).contains(&status) => serde_json::from_slice::<Value>(&body).ok(),
        _ => None,
    };
    release
        .as_ref()
        .and_then(|r| r.get("assets"))
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|x| x.get("name").and_then(Value::as_str) == Some(asset)))
        .cloned()
        .ok_or_else(|| format!("Could not read uv {UV_VERSION}'s release. Check the connection and try again."))
}

/// What the job shows in the download list.
pub struct Job {
    pub id: String,
    pub label: String,
    pub target: String,
}

/// Start downloading `asset` (a `release_asset` entry) into `uv_dir`; `after`
/// runs on the downloaded file. The job's JSON.
pub fn start(downloads: &Downloads, asset: &Value, uv_dir: &str, job: Job, after: After) -> Value {
    let name = asset.get("name").map(nekko_js::display).unwrap_or_default();
    // Checked when the release publishes a digest; the job still passes through `verifying`.
    let digest = asset.get("digest").filter(|d| nekko_js::truthy(Some(d))).map(nekko_js::display);
    let verify: Verify = Arc::new(move |p: String| {
        let digest = digest.clone();
        Box::pin(async move {
            let want = strip_sha256(&digest?).to_lowercase();
            let got = tokio::task::spawn_blocking(move || sha256_file(&p)).await.ok().flatten();
            (got.as_deref() != Some(want.as_str())).then(|| "uv download checksum did not match.".to_string())
        })
    });
    downloads.start(Request {
        id: job.id,
        kind: "engine".into(),
        label: job.label,
        target: job.target,
        url: asset.get("browser_download_url").map(nekko_js::display).unwrap_or_default(),
        dest: path::join(&[uv_dir, &name]),
        verify: Some(verify),
        after: Some(after),
        ..Request::default()
    })
}

/// Unpack the downloaded archive into `uv_dir`; the `uv` binary's path.
pub async fn unpack(io: &dyn MlxIo, file: &str, uv_dir: &str, platform: &str) -> Result<String, String> {
    let s = |x: &str| x.to_string();
    // The tarballs hold one folder; Windows' zip holds uv.exe at its root.
    let mut args = vec![s(if file.ends_with(".zip") { "-xf" } else { "-xzf" }), s(file), s("-C"), s(uv_dir)];
    if !file.ends_with(".zip") {
        args.extend([s("--strip-components"), s("1")]);
    }
    io.exec(s("tar"), args, Vec::new()).await?;
    Ok(path::join(&[uv_dir, if platform == "win32" { "uv.exe" } else { "uv" }]))
}

/// `digest.replace(/^sha256:/i, '')`.
fn strip_sha256(d: &str) -> &str {
    match d.get(..7) {
        Some(p) if p.eq_ignore_ascii_case("sha256:") => &d[7..],
        _ => d,
    }
}
