//! Preview the saved personal PNG, and create it only when the root path is clear.

use super::{blocking, checkout_project_key, folders, resolve_nested_checkout, session_meta};
use crate::routes::Ctx;
use base64::Engine;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

const FILE: &str = "icon.png";
const NO_CHECKOUT: &str = "This project has no local Git checkout to publish to.";
const STALE: &str = "The icon or checkout changed. Preview it again before publishing.";
const CONFLICT: &str = "This checkout already has a root icon.png or icon.svg, or a pending change to one.";
const IGNORED: &str = "This checkout ignores icon.png.";
const CHECK_FAILED: &str = "Could not verify the repository icon path.";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Target {
    Workspace { id: String },
    Chat { id: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    target: Target,
    project_key: String,
    account_id: String,
}

async fn git(root: &Path, args: &[&str]) -> nekko_workspace::proc::Output {
    nekko_workspace::proc::run("git", args, Duration::from_secs(2), root.to_str(), 8192).await
}

async fn resolve(ctx: &Ctx, req: &Request) -> Result<(PathBuf, Option<&'static str>), String> {
    let saved = folders(ctx).await;
    let (path, read_origin, repo) = match &req.target {
        Target::Workspace { id } => {
            let folder = saved.iter().find(|f| f["id"].as_str() == Some(id)).ok_or(NO_CHECKOUT)?;
            (PathBuf::from(folder["path"].as_str().ok_or(NO_CHECKOUT)?), true, folder["repo"].clone())
        }
        Target::Chat { id } => {
            let meta = session_meta(ctx, id).await;
            let (path, read_origin, _) =
                resolve_nested_checkout(ctx, &meta, id.clone(), &saved).await.ok_or(NO_CHECKOUT)?;
            let checkout = path.clone();
            let repo = blocking(move || {
                saved
                    .into_iter()
                    .find(|folder| {
                        folder["path"].as_str().and_then(|p| Path::new(p).canonicalize().ok()).as_ref()
                            == Some(&checkout)
                    })
                    .map_or(Value::Null, |folder| folder["repo"].clone())
            })
            .await?;
            (path, read_origin, repo)
        }
    };
    if !path.is_absolute() {
        return Err(NO_CHECKOUT.into());
    }
    let nested = matches!(req.target, Target::Chat { .. });
    let root = blocking(move || {
        let root = path.canonicalize().map_err(|_| NO_CHECKOUT)?;
        // The nested resolver already returned a canonical in-scope path.
        // Do not follow it somewhere else if it was replaced in the meantime.
        if nested && root != path {
            return Err(STALE);
        }
        Ok(root)
    })
    .await??;
    let git_block = check_git(&root).await?;
    let key = checkout_project_key(&crate::workspace::active(ctx), &root, &repo, read_origin).await;
    if key.as_deref() != Some(req.project_key.as_str()) {
        return Err(STALE.into());
    }
    Ok((root, git_block))
}

async fn check_git(root: &Path) -> Result<Option<&'static str>, String> {
    // Do not let a saved subfolder resolve upward to a Git root the user did not select.
    if root.to_str().is_none() {
        return Err(NO_CHECKOUT.into());
    }
    let top = git(root, &["rev-parse", "--show-toplevel"]).await;
    if !top.ok {
        return Err(NO_CHECKOUT.into());
    }
    let top = PathBuf::from(top.stdout.trim_end_matches(['\r', '\n']));
    if !top.is_absolute() || blocking(move || top.canonicalize()).await?.ok().as_deref() != Some(root) {
        return Err(NO_CHECKOUT.into());
    }
    let index = git(root, &["ls-files", "--", FILE, "icon.svg"]).await;
    // Also notice a staged deletion: the path may no longer exist in the index or on disk.
    let status = git(
        root,
        &[
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "--untracked-files=no",
            "--ignore-submodules=all",
            "--",
            FILE,
            "icon.svg",
        ],
    )
    .await;
    if !index.ok || !status.ok {
        return Err(CHECK_FAILED.into());
    }
    if !index.stdout.is_empty() || !status.stdout.is_empty() {
        return Ok(Some(CONFLICT));
    }
    let ignored = git(root, &["check-ignore", "--verbose", "--non-matching", "--", FILE]).await;
    if ignored.stdout.lines().eq(["::\ticon.png"]) {
        Ok(None)
    } else if ignored.ok {
        Ok(Some(IGNORED))
    } else {
        Err(CHECK_FAILED.into())
    }
}

fn check_files(root: &Path) -> Result<(std::fs::Metadata, Option<&'static str>), String> {
    if root.canonicalize().ok().as_deref() != Some(root) {
        return Err(STALE.into());
    }
    let meta = root.metadata().map_err(|_| NO_CHECKOUT)?;
    for file in [FILE, "icon.svg"] {
        match root.join(file).symlink_metadata() {
            Ok(_) => return Ok((meta, Some(CONFLICT))), // including dangling links and directories
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err(CHECK_FAILED.into()),
        }
    }
    Ok((meta, None))
}

fn confirmation(req: &Request, root: &Path, meta: &std::fs::Metadata, png: &str) -> String {
    let mut hash = Sha256::new();
    for part in
        [req.account_id.as_bytes(), req.project_key.as_bytes(), root.as_os_str().as_encoded_bytes(), png.as_bytes()]
    {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(meta.dev().to_le_bytes());
        hash.update(meta.ino().to_le_bytes());
    }
    #[cfg(not(unix))]
    hash.update(format!("{:?}", meta.created()).as_bytes());
    format!("{:x}", hash.finalize())
}

fn finish(
    req: Request,
    root: PathBuf,
    png: String,
    confirmed: Option<String>,
    git_block: Option<&str>,
) -> Result<Value, String> {
    let checkout_path = root.to_str().ok_or(NO_CHECKOUT)?;
    let (meta, file_block) = check_files(&root)?;
    if let Some(reason) = file_block.or(git_block) {
        if confirmed.is_some() {
            return Err(reason.into());
        }
        // A review-only preview cannot authorize a write, even if the conflict later goes away.
        return Ok(json!({ "checkoutPath": checkout_path, "file": FILE, "pngDataUrl": png,
            "confirmation": "", "localWriteBlockedReason": reason }));
    }
    let expected = confirmation(&req, &root, &meta, &png);
    let Some(confirmed) = confirmed else {
        return Ok(json!({ "checkoutPath": checkout_path, "file": FILE, "pngDataUrl": png, "confirmation": expected }));
    };
    if confirmed != expected {
        return Err(STALE.into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(png.strip_prefix("data:image/png;base64,").ok_or(STALE)?)
        .map_err(|_| STALE)?;
    let write_error = "Could not create icon.png in this checkout.";
    let mut temp = tempfile::NamedTempFile::new_in(&root).map_err(|_| write_error)?;
    temp.write_all(&bytes).map_err(|_| write_error)?;
    let (meta, file_block) = check_files(&root)?;
    if file_block.is_some() || confirmation(&req, &root, &meta, &png) != expected {
        return Err(STALE.into());
    }
    temp.persist_noclobber(root.join(FILE))
        .map_err(|err| if err.error.kind() == ErrorKind::AlreadyExists { CONFLICT } else { write_error })?;
    nekko_workspace::icon::invalidate_project_icon(&root);
    Ok(json!({ "checkoutPath": checkout_path, "file": FILE }))
}

pub(super) async fn route(ctx: &Ctx, publish: bool, args: &[Value]) -> Result<Value, String> {
    let req: Request = serde_json::from_value(args.first().cloned().unwrap_or_default())
        .map_err(|_| "Choose a local project to publish to.")?;
    let confirmed = if publish {
        Some(args.get(1).and_then(Value::as_str).filter(|s| s.len() == 64).ok_or(STALE)?.to_owned())
    } else {
        None
    };
    let (root, git_block) = resolve(ctx, &req).await?;
    let cloud = crate::profile_cloud::active(ctx);
    blocking(move || {
        let png = cloud
            .project_icon_for_publish(&req.account_id, &req.project_key)
            .ok_or("Save a personal icon with the current Nekko Cloud account first.")?;
        finish(req, root, png, confirmed, git_block)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX7sAAAAASUVORK5CYII=";

    fn request() -> Request {
        Request {
            target: Target::Chat { id: "nested-chat".into() },
            project_key: "repo:github:owner/project".into(),
            account_id: "account".into(),
        }
    }

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap().join("code").join("nested");
        std::fs::create_dir_all(&root).unwrap();
        (temp, root)
    }

    fn preview(root: &Path) -> String {
        finish(request(), root.to_owned(), PNG.into(), None, None).unwrap()["confirmation"].as_str().unwrap().into()
    }

    #[tokio::test]
    async fn publishing_in_a_nested_checkout_only_creates_an_untracked_png() {
        let (_temp, root) = fixture();
        assert!(git(&root, &["init", "-q"]).await.ok);
        assert_eq!(check_git(&root).await.unwrap(), None);
        assert!(nekko_workspace::icon::cached_project_icon(&root).is_null());
        let token = preview(&root);
        assert!(!root.join(FILE).exists());
        let result = finish(request(), root.clone(), PNG.into(), Some(token), None).unwrap();
        assert_eq!(result["checkoutPath"], root.to_str().unwrap());
        assert_eq!(result["file"], FILE);
        assert_eq!(
            std::fs::read(root.join(FILE)).unwrap(),
            base64::engine::general_purpose::STANDARD.decode(PNG.split_once(',').unwrap().1).unwrap()
        );
        assert!(!root.parent().unwrap().join(FILE).exists());
        assert_eq!(git(&root, &["status", "--porcelain"]).await.stdout.trim(), "?? icon.png");
        assert!(!git(&root, &["rev-parse", "--verify", "HEAD"]).await.ok);
        assert_eq!(nekko_workspace::icon::cached_project_icon(&root)["file"], FILE);
    }

    #[tokio::test]
    async fn does_not_use_a_parent_checkout_or_an_ignored_or_deleted_icon() {
        let (_temp, root) = fixture();
        assert!(git(root.parent().unwrap(), &["init", "-q"]).await.ok);
        assert_eq!(check_git(&root).await.unwrap_err(), NO_CHECKOUT);
        assert!(git(&root, &["init", "-q"]).await.ok);
        std::fs::write(root.join(".gitignore"), "icon.png\n").unwrap();
        assert_eq!(check_git(&root).await.unwrap(), Some(IGNORED));
        std::fs::remove_file(root.join(".gitignore")).unwrap();
        std::fs::write(root.join(FILE), "tracked").unwrap();
        assert!(git(&root, &["add", FILE]).await.ok);
        assert!(
            git(
                &root,
                &[
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "user.name=Test",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "-qm",
                    "icon"
                ]
            )
            .await
            .ok
        );
        assert!(git(&root, &["rm", "-q", FILE]).await.ok);
        assert_eq!(check_git(&root).await.unwrap(), Some(CONFLICT));
    }

    #[test]
    fn rejects_changed_target_image_account_and_existing_files() {
        let (_temp, root) = fixture();
        let token = preview(&root);
        let other = root.with_file_name("other");
        std::fs::create_dir(&other).unwrap();
        for (req, path, png) in [
            (request(), other, PNG),
            (request(), root.clone(), "data:image/png;base64,changed"),
            (Request { account_id: "another".into(), ..request() }, root.clone(), PNG),
        ] {
            assert_eq!(finish(req, path, png.into(), Some(token.clone()), None).unwrap_err(), STALE);
        }
        for file in [FILE, "icon.svg"] {
            let path = root.join(file);
            std::fs::write(&path, "never overwrite").unwrap();
            assert_eq!(finish(request(), root.clone(), PNG.into(), Some(token.clone()), None).unwrap_err(), CONFLICT);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "never overwrite");
            std::fs::remove_file(path).unwrap();
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("missing"), root.join(FILE)).unwrap();
            assert_eq!(finish(request(), root.clone(), PNG.into(), Some(token), None).unwrap_err(), CONFLICT);
            assert!(root.join(FILE).symlink_metadata().unwrap().is_symlink());
        }
    }
}
