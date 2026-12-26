//! Profile-owned repository groups. This service records intent, not runtime
//! authority: launching work must independently check repo, ref and registry
//! eligibility. Nothing here grants file, execution or credential access.

use crate::routes::Ctx;
use nekko_settings::{DEPENDENCY_PROJECTS, SettingsStore, saved_workspace_path};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

pub const CHANNELS: &[&str] = &["dependencyProjects:setup", "dependencyProjects:create"];

// Chat worktrees, the shell sandbox and existing container routes do not
// enforce project-wide storage, tool/credential and routing boundaries. There
// are no qualified computer/tool combinations, including on Docker hosts.
const DOMAIN_UNAVAILABLE: &str = "No computer or tool setup currently enforces a separate project security domain.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    profile_id: String,
    name: String,
    boundary: Boundary,
    #[serde(default)]
    reuse: Reuse,
    #[serde(default)]
    workspace_ids: Vec<String>,
    workspace_paths: Vec<String>,
    #[serde(default)]
    confirm_trusted: bool,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Boundary {
    Group,
    SeparateDomain,
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Reuse {
    #[default]
    Private,
    Project,
}

fn create(store: &SettingsStore, input: Create) -> Result<Value, String> {
    if input.boundary == Boundary::SeparateDomain {
        return Err(DOMAIN_UNAVAILABLE.into());
    }
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("Enter a project name between 1 and 80 characters, without control characters.".into());
    }
    if input.workspace_ids.is_empty()
        || input.workspace_ids.len() != input.workspace_paths.len()
        || input.workspace_ids.iter().collect::<HashSet<_>>().len() != input.workspace_ids.len()
    {
        return Err("Choose one or more different saved folders.".into());
    }
    let reuse = match input.reuse {
        Reuse::Private => "private",
        Reuse::Project if input.confirm_trusted => "project",
        Reuse::Project => {
            return Err("Confirm that you trust all selected repositories and their package registries.".into());
        }
    };
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "Could not create a project ID.")?;
    let id = bytes.iter().fold(String::from("dp_"), |mut id, byte| {
        use std::fmt::Write as _;
        let _ = write!(id, "{byte:02x}");
        id
    });
    store.append_dependency_project(|settings| {
        let projects = settings.get(DEPENDENCY_PROJECTS).and_then(Value::as_array);
        let mut paths = HashSet::new();
        for (workspace, expected_path) in input.workspace_ids.iter().zip(&input.workspace_paths) {
            let path = saved_workspace_path(settings, workspace)
                .filter(|path| path == expected_path)
                .ok_or("A selected folder changed. Reopen project setup and choose its folders again.")?;
            if !paths.insert(nekko_settings::folder_path_key(path)) {
                return Err("Choose one or more different saved folders.".into());
            }
            if projects.into_iter().flatten().any(|p| {
                p["workspaceIds"].as_array().is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(workspace)))
            }) {
                return Err("A selected folder already belongs to a repository project.".into());
            }
        }
        if projects.into_iter().flatten().any(|p| p["id"].as_str() == Some(&id)) {
            return Err("Could not create a unique project ID. Try again.".into());
        }
        Ok(json!({ "id": id, "name": name, "boundary": "group", "reuse": reuse, "workspaceIds": input.workspace_ids }))
    })
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    if ctx.profiles.is_flat() && ctx.profiles.ids().len() > 1 {
        return Err("Restart Nekko Agent to finish separating profile settings before setting up projects.".into());
    }
    let (profile, stores) = ctx.profiles.active_stores();
    let store = stores.settings.store.clone();
    match channel {
        "dependencyProjects:setup" => tokio::task::spawn_blocking(move || {
            let settings = store.shared();
            json!({ "profileId": profile,
                "projects": settings.get(DEPENDENCY_PROJECTS).filter(|v| v.is_array()).cloned().unwrap_or(json!([])),
                "workspaces": settings["workspaces"].as_array().into_iter().flatten().filter_map(|w| {
                    let id = w["id"].as_str()?;
                    let path = saved_workspace_path(settings.as_object()?, id)?;
                    Some(json!({ "id": id, "name": w["name"].as_str().unwrap_or(id), "path": path }))
                }).collect::<Vec<_>>(),
                "separateDomainUnavailable": DOMAIN_UNAVAILABLE })
        })
        .await
        .map_err(|e| e.to_string()),
        "dependencyProjects:create" => {
            let [input] = args else { return Err("Project setup needs one request.".into()) };
            let input: Create = serde_json::from_value(input.clone())
                .map_err(|_| "Choose a project boundary and submit valid project settings.")?;
            if input.profile_id != profile {
                return Err("The active profile changed. Reopen project setup and try again.".into());
            }
            tokio::task::spawn_blocking(move || create(&store, input)).await.map_err(|e| e.to_string())?
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}
