//! The move into profile folders, on fixture data folders (never the real one)
//! with in-memory keystores standing in for the OS one.

use super::*;
use crate::keys::{Mem, use_test_keystore};
use nekko_cloud::vault::Vault;
use std::sync::Arc;

/// A picture a Work chat and a Home chat both refer to.
const BLOB: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";

struct Rig {
    tmp: tempfile::TempDir,
    settings: Arc<Mem>,
    tokens: Arc<Mem>,
}

impl Rig {
    fn data(&self) -> &Path {
        self.tmp.path()
    }
    fn machine(&self) -> MachineDir {
        MachineDir::new(self.data())
    }
    fn home(&self) -> PathBuf {
        self.data().join("profiles").join("p_home")
    }
    fn work(&self) -> PathBuf {
        self.data().join("profiles").join("p_work")
    }
}

use std::path::PathBuf;

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))).unwrap()
}

fn chat(data: &Path, id: &str, profile: Option<&str>, folders: &[&str], extra: Value) {
    let mut c = json!({ "id": id, "title": id, "updatedAt": 1, "createdAt": 1, "messages": [] });
    if let Some(p) = profile {
        c["profileId"] = json!(p);
    }
    if let Some(first) = folders.first() {
        c["workspaceId"] = json!(first);
    }
    if folders.len() > 1 {
        c["supportingWorkspaceIds"] = json!(folders[1..]);
    }
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        c[k] = v;
    }
    write(&data.join("sessions").join(format!("{id}.json")), &c.to_string());
}

/// A flat data folder with two profiles, Home (first) and Work, chats in
/// both, settings whose secrets are in the keystore, and some of everything.
fn flat(profiles_on: bool) -> Rig {
    let rig = Rig { tmp: tempfile::tempdir().unwrap(), settings: Arc::default(), tokens: Arc::default() };
    let d = rig.data().to_path_buf();
    use_test_keystore(&d, "settings", rig.settings.clone());
    use_test_keystore(&d, "tokens", rig.tokens.clone());
    let folder = |id: &str, path: &str| json!({ "id": id, "name": id, "path": path, "addedAt": 1 });
    let settings = json!({
        "experimental": { "profiles": profiles_on },
        "profiles": [{ "id": "p_home", "name": "Home" }, { "id": "p_work", "name": "Work" }],
        "activeProfileId": "p_work",
        "machineName": "Desk",
        "theme": "dark",
        "providers": [{ "id": "x", "kind": "openai", "label": "OpenAI" }],
        "workspaces": [folder("w_both", "/both"), folder("w_work", "/work"), folder("w_home", "/home"), folder("w_unused", "/unused")],
    });
    write(&d.join("settings.json"), &serde_json::to_string_pretty(&settings).unwrap());
    rig.settings.set("providers.x.apiKey", "sk-home").unwrap();
    rig.settings.set("hfToken", "hf_1").unwrap();
    rig.tokens.set("tokens", "{\"chatgpt:a\":{\"accessToken\":\"t\"}}").unwrap();

    let pic = json!({ "messages": [{ "role": "user", "images": [format!("nekko-blob:{BLOB}")] }] });
    chat(&d, "s_home", Some("p_home"), &["w_home"], pic.clone());
    chat(&d, "s_old", None, &["w_both"], json!({}));
    chat(&d, "s_gone", Some("p_gone"), &[], json!({}));
    chat(&d, "s_work", Some("p_work"), &["w_work", "w_both"], pic);
    write(&d.join("sessions/s_work.commands.log"), "$ ls\n");
    write(&d.join("sessions/s_home.commands.log"), "$ pwd\n");
    write(&d.join("sessions/blobs").join(BLOB), "png");
    write(&d.join("changes/s_work.json"), "[]");
    write(&d.join("changes/s_home.json"), "[]");
    write(&d.join("agent-pictures/s_work/a.png"), "a");
    write(&d.join("memory/note.md"), "remember");
    write(
        &d.join("audit/s_work.jsonl"),
        "{}
",
    );
    write(
        &d.join("audit/s_work.1.jsonl"),
        "{}
",
    );
    write(
        &d.join("audit/s_home.jsonl"),
        "{}
",
    );
    // Lists every profile has its own of: Work's entries must leave Home's.
    let tasks = json!([{ "id": "t_work", "profileId": "p_work" }, { "id": "t_old" }, { "id": "t_gone", "profileId": "p_gone" }]);
    write(&d.join("tasks.json"), &tasks.to_string());
    write(
        &d.join("workflows.json"),
        &json!([{ "id": "f_work", "profileId": "p_work" }, { "id": "f_home", "profileId": "p_home" }]).to_string(),
    );
    write(
        &d.join("agent-watches.json"),
        &json!([{ "id": "a_work", "sessionId": "s_work" }, { "id": "a_home", "sessionId": "s_home" }]).to_string(),
    );
    write(&d.join(nekko_store::CHAT_LIST_INDEX), "index");
    write(&d.join("models/m.gguf"), "model");
    write(&d.join("logs/nekkod.log"), "log");
    write(&d.join(crate::layout::LAYOUT_FILE), "{\"version\":1}");
    rig
}

fn ids(dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(dir.join("sessions"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".json").map(str::to_string))
        .collect();
    out.sort();
    out
}

fn folder_ids(settings: &Value) -> Vec<String> {
    settings["workspaces"].as_array().into_iter().flatten().map(|w| w["id"].as_str().unwrap().to_string()).collect()
}

/// Everything a finished move leaves, whichever way it got there.
fn assert_moved(rig: &Rig) {
    let d = rig.data();
    assert_eq!(read_json(&d.join(crate::layout::LAYOUT_FILE))["version"], 2);
    assert!(!d.join(JOURNAL).exists(), "the journal goes once the layout is written");
    assert_eq!(
        read_json(&d.join(REGISTRY)),
        json!({ "version": 1, "legacyProfileId": "p_home", "profiles": ["p_home", "p_work"] })
    );

    // Settings split: the machine's keys stay, the rest is Home's (the first profile).
    let machine = read_json(&d.join("settings.json"));
    let keys: BTreeSet<&str> = machine.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys, BTreeSet::from(["experimental", "profiles", "activeProfileId", "machineName"]));
    let home = read_json(&rig.home().join("settings.json"));
    assert_eq!(home["theme"], "dark");
    assert_eq!(home["providers"][0]["id"], "x");
    assert!(home.get("machineName").is_none());
    // A folder only Work's chats used is Work's; one both used stays Home's until asked.
    assert_eq!(folder_ids(&home), ["w_both", "w_home", "w_unused"]);
    let work = read_json(&rig.work().join("settings.json"));
    assert_eq!(folder_ids(&work), ["w_work"]);
    assert!(work.get("providers").is_none(), "Work starts with no settings of its own");
    let shared = read_json(&d.join("profiles").join(SHARED_FOLDERS));
    assert_eq!(
        shared,
        json!([{ "workspaceId": "w_both", "name": "w_both", "path": "/both", "profiles": ["p_home", "p_work"] }])
    );

    // Chats: each in its profile's folder; no or an unknown profile is the first's.
    assert_eq!(ids(&rig.home()), ["s_gone", "s_home", "s_old"]);
    assert_eq!(ids(&rig.work()), ["s_work"]);
    assert!(!d.join("sessions").exists());
    assert!(rig.work().join("sessions/s_work.commands.log").exists());
    assert!(rig.home().join("sessions/s_home.commands.log").exists());
    assert!(rig.work().join("sessions/blobs").join(BLOB).exists(), "Work's chat took a copy of its picture");
    assert!(rig.home().join("sessions/blobs").join(BLOB).exists(), "and Home's chat kept its own");
    assert!(rig.work().join("changes/s_work.json").exists() && rig.home().join("changes/s_home.json").exists());
    assert!(rig.work().join("agent-pictures/s_work/a.png").exists());
    // The audit trail goes with its chat, the older file too.
    assert!(rig.work().join("audit/s_work.jsonl").exists() && rig.work().join("audit/s_work.1.jsonl").exists());
    assert!(rig.home().join("audit/s_home.jsonl").exists() && !rig.home().join("audit/s_work.jsonl").exists());
    // Each list's entries are in their own profile's list; no or an unknown profile is the first's.
    let list_ids = |dir: &Path, name: &str| -> Vec<String> {
        read_json(&dir.join(name)).as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(list_ids(&rig.work(), "tasks.json"), ["t_work"]);
    assert_eq!(list_ids(&rig.home(), "tasks.json"), ["t_old", "t_gone"]);
    assert_eq!(list_ids(&rig.work(), "workflows.json"), ["f_work"]);
    assert_eq!(list_ids(&rig.home(), "workflows.json"), ["f_home"]);
    assert_eq!(list_ids(&rig.work(), "agent-watches.json"), ["a_work"]);
    assert_eq!(list_ids(&rig.home(), "agent-watches.json"), ["a_home"]);
    // No picture copy a stop cut short is left behind.
    for dir in [rig.home(), rig.work()] {
        let blobs = nekko_store::blobs::dir(&dir.join("sessions"));
        let parts =
            std::fs::read_dir(blobs).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".part"));
        assert_eq!(parts.count(), 0, "{}", dir.display());
    }
    // Every other per-profile entry is Home's; the machine's stay.
    assert_eq!(std::fs::read_to_string(rig.home().join("memory/note.md")).unwrap(), "remember");
    assert!(rig.home().join("tasks.json").exists() && !d.join("tasks.json").exists());
    assert!(d.join("models/m.gguf").exists() && d.join("logs/nekkod.log").exists());
    assert!(!d.join(nekko_store::CHAT_LIST_INDEX).exists(), "the chat list's index is rebuilt");

    // Secrets: Home's in its namespace and gone from the old names; the machine's keep theirs.
    let s = rig.settings.all();
    assert_eq!(s.get("p_home.providers.x.apiKey").map(String::as_str), Some("sk-home"), "{s:?}");
    assert!(!s.contains_key("providers.x.apiKey"), "{s:?}");
    assert_eq!(s.get("hfToken").map(String::as_str), Some("hf_1"));
    assert!(!s.keys().any(|k| k.starts_with("p_work.")));
    let t = rig.tokens.all();
    assert!(t.contains_key("p_home.tokens") && !t.contains_key("tokens"), "{t:?}");
}

/// What each profile's stores see after the move.
fn assert_each_profile_sees_its_own(rig: &Rig) {
    let machine = rig.machine();
    let hub = crate::hub::Hub::new();
    let home = ProfileScope::of(&machine, "p_home", true);
    let work = ProfileScope::of(&machine, "p_work", false);
    let (h, w) = (
        crate::settings::Settings::open(&machine, &home, hub.clone()),
        crate::settings::Settings::open(&machine, &work, hub),
    );
    let (hs, ws) = (h.store.get(), w.store.get());
    assert_eq!(hs["providers"][0]["apiKey"], "sk-home");
    assert_eq!(ws["providers"], json!([]), "Work has none of Home's model accounts");
    assert_ne!(ws["theme"], "dark");
    for s in [&hs, &ws] {
        assert_eq!(s["hfToken"], "hf_1");
        assert_eq!(s["machineName"], "Desk");
        assert_eq!(s["activeProfileId"], "p_work");
    }
    let tokens = crate::keys::tokens(&machine, &home).load();
    assert_eq!(tokens["chatgpt:a"]["accessToken"], "t");
    assert_eq!(crate::keys::tokens(&machine, &work).load(), json!({}));
    let (hc, wc) = (nekko_store::SessionStore::new(home.dir()), nekko_store::SessionStore::new(work.dir()));
    assert!(hc.meta("s_home").is_some() && hc.meta("s_work").is_none());
    assert!(wc.meta("s_work").is_some() && wc.meta("s_home").is_none() && wc.meta("s_old").is_none());
    assert!(wc.get("s_work").unwrap().to_string().contains("data:image/png"), "the picture reads back in Work");
}

#[test]
fn a_flat_folder_moves_into_a_folder_per_profile_and_each_sees_only_its_own() {
    let rig = flat(true);
    let Outcome::Moved(registry) = run(&rig.machine()).unwrap() else { panic!("not moved") };
    assert_eq!(registry.legacy_profile_id, "p_home");
    assert_moved(&rig);
    assert_each_profile_sees_its_own(&rig);
}

#[test]
fn a_move_stopped_at_any_step_resumes_to_the_same_result() {
    let mut stopped = 0;
    for n in 0.. {
        let rig = flat(true);
        match run_with(&rig.machine(), &Hooks::fail_after(n)) {
            Ok(_) => {
                assert!(n > 20, "the move has more steps than {n}");
                break;
            }
            Err(e) => assert!(e.contains("stopped after"), "{e}"),
        }
        stopped += 1;
        assert!(wanted(&rig.machine()), "a started move is always finished (step {n})");
        // Once anything has moved, a build from before profiles refuses the
        // folder: it would open it half moved and write beside the moved data.
        if rig.data().join("profiles").exists() {
            assert!(
                crate::layout::check_with(rig.data(), crate::layout::FLAT).is_err(),
                "step {n}: an older build opens it"
            );
            // And this build resumes, though the layout already says 2.
            assert_eq!(crate::layout::check(rig.data()), Ok(LAYOUT), "step {n}");
        }
        // The next start resumes it, whatever the switch says now.
        assert!(matches!(run(&rig.machine()), Ok(Outcome::Moved(_))), "step {n}");
        assert_moved(&rig);
        assert_each_profile_sees_its_own(&rig);
    }
    assert!(stopped > 20);
}

#[test]
fn a_finished_move_is_not_done_again() {
    let rig = flat(true);
    run(&rig.machine()).unwrap();
    let before = read_json(&rig.home().join("settings.json"));
    // Profiles is still on and settings.json still lists them.
    let Outcome::Moved(again) = run(&rig.machine()).unwrap() else { panic!() };
    assert_eq!(again.legacy_profile_id, "p_home");
    assert_eq!(read_json(&rig.home().join("settings.json")), before);
    assert_moved(&rig);
}

#[test]
fn with_profiles_off_nothing_moves() {
    let rig = flat(false);
    let settings = std::fs::read(rig.data().join("settings.json")).unwrap();
    assert!(!wanted(&rig.machine()));
    assert_eq!(run(&rig.machine()).unwrap(), Outcome::NotWanted);
    assert_eq!(std::fs::read(rig.data().join("settings.json")).unwrap(), settings);
    assert!(!rig.data().join("profiles").exists() && !rig.data().join(JOURNAL).exists());
    assert_eq!(read_json(&rig.data().join(crate::layout::LAYOUT_FILE))["version"], 1);
    assert_eq!(ids(rig.data()), ["s_gone", "s_home", "s_old", "s_work"]);
    assert!(rig.settings.all().contains_key("providers.x.apiKey"));
}

#[test]
fn a_settings_file_it_cannot_read_stops_the_move_before_anything_moves() {
    let rig = flat(true);
    write(&rig.data().join("settings.json"), "{ not json");
    // Profiles cannot be read as on, so nothing is wanted; a started journal would be.
    assert_eq!(run(&rig.machine()).unwrap(), Outcome::NotWanted);
    let err = plan(rig.data()).unwrap_err();
    assert!(err.contains("not a settings file"), "{err}");
    assert!(!rig.data().join("profiles").exists());
}

#[test]
fn an_answered_shared_folder_is_no_longer_pending() {
    let rig = flat(true);
    run(&rig.machine()).unwrap();
    let machine = rig.machine();
    assert_eq!(shared_folders(&machine).len(), 1);
    assert_eq!(take_shared_folder(&machine, "w_unknown").unwrap(), None);
    let taken = take_shared_folder(&machine, "w_both").unwrap().unwrap();
    assert_eq!(taken.profiles, ["p_home", "p_work"]);
    assert!(shared_folders(&machine).is_empty());
    assert!(!rig.data().join("profiles").join(SHARED_FOLDERS).exists());
}

#[test]
fn a_per_profile_file_an_older_build_wrote_at_the_top_is_swept_into_the_first_profile() {
    let rig = flat(true);
    let Outcome::Moved(registry) = run(&rig.machine()).unwrap() else { panic!() };
    write(&rig.data().join("skills.json"), "[\"new\"]");
    write(&rig.data().join("tasks.json"), "[\"stale\"]");
    write(&rig.data().join("sessions/s_new.json"), "{\"id\":\"s_new\",\"messages\":[]}");
    let swept = sweep(&rig.machine(), &registry);
    assert!(swept.contains(&"skills.json".to_string()) && swept.contains(&"sessions".to_string()), "{swept:?}");
    assert_eq!(std::fs::read_to_string(rig.home().join("skills.json")).unwrap(), "[\"new\"]");
    assert!(rig.home().join("sessions/s_new.json").exists(), "a folder's new entries join the profile's");
    assert!(!rig.data().join("sessions").exists());
    // One the profile already has stays where it is: the moved copy is kept.
    assert_eq!(read_json(&rig.home().join("tasks.json"))[0]["id"], "t_old");
    assert!(rig.data().join("tasks.json").exists());
}

/// A picture copy a stop cut short, whose chat then moved: the next start's
/// chats step removes it.
#[test]
fn a_picture_copy_cut_short_is_cleaned_up() {
    let rig = flat(true);
    let stray = nekko_store::blobs::dir(&rig.work().join("sessions")).join(format!("{BLOB}.part"));
    write(&stray, "half");
    run(&rig.machine()).unwrap();
    assert!(!stray.exists());
    assert_moved(&rig);
}

#[test]
fn the_plan_reads_chats_and_folders_from_the_flat_folder() {
    let rig = flat(true);
    let p = plan(rig.data()).unwrap();
    assert_eq!(p.profiles, ["p_home", "p_work"]);
    assert_eq!(p.legacy_profile_id, "p_home");
    assert_eq!(p.moves, BTreeMap::from([("s_work".to_string(), "p_work".to_string())]));
    assert_eq!(p.folders["w_both"], BTreeSet::from(["p_home".to_string(), "p_work".to_string()]));
    assert_eq!(p.folders["w_work"], BTreeSet::from(["p_work".to_string()]));
    // No profiles listed: the implicit Personal is the legacy profile.
    write(&rig.data().join("settings.json"), "{\"experimental\":{\"profiles\":true}}");
    assert_eq!(plan(rig.data()).unwrap().legacy_profile_id, "p_personal");
    assert_eq!(blob_refs(&format!("x nekko-blob:{BLOB}\" nekko-blob:nope")), BTreeSet::from([BLOB.to_string()]));
}

#[test]
fn the_legacy_profile_keeps_today_s_nekko_cloud_sign_in_and_the_others_start_signed_out() {
    let rig = flat(true);
    let d = rig.data().to_path_buf();
    // Signed in before profiles: `cloud/state.json`, the token in the keystore named after `<data>/cloud`.
    let cloud_keys = Arc::new(Mem::default());
    use_test_keystore(&d.join("cloud"), "cloud", cloud_keys.clone());
    cloud_keys.set("token", "nk_before").unwrap();
    write(
        &d.join("cloud/state.json"),
        &json!({ "account": { "id": "u_before", "email": "a@example.com" } }).to_string(),
    );
    let Outcome::Moved(_) = run(&rig.machine()).unwrap() else { panic!("not moved") };
    assert!(rig.home().join("cloud/state.json").exists(), "the sign-in moved with the legacy profile");
    assert!(!rig.work().join("cloud").exists());

    let hub = crate::hub::Hub::new();
    let open = |id: &str, legacy: bool| {
        let scope = ProfileScope::of(&rig.machine(), id, legacy);
        let settings = crate::settings::Settings::open(&rig.machine(), &scope, hub.clone());
        let sessions = Arc::new(nekko_store::SessionStore::new(scope.dir()));
        crate::profile_cloud::open(
            &rig.machine(),
            &scope,
            sessions,
            &settings,
            &hub,
            "http://127.0.0.1:9",
            &Arc::default(),
            crate::todos::Todos::new(scope.dir(), hub.clone()),
        )
    };
    let home = open("p_home", true);
    assert_eq!(home.signed_in_as().as_deref(), Some("u_before"), "Home is still signed in");
    assert_eq!(cloud_keys.get("p_home.token").as_deref(), Some("nk_before"), "adopted into Home's namespace");
    assert_eq!(cloud_keys.get("token"), None, "and gone from the old name");
    let work = open("p_work", false);
    assert_eq!(work.signed_in_as(), None, "Work never sees the sign-in from before profiles");
}

/// A file another app holds open (Windows refuses to move it): the move stops
/// with an error naming it, under way for the next start, which finishes it
/// once the file is let go.
#[cfg(windows)]
#[test]
fn a_file_held_open_stops_the_move_with_its_name_and_the_next_start_finishes() {
    use std::os::windows::fs::OpenOptionsExt;
    let rig = flat(true);
    let held = rig.data().join("sessions").join("s_work.commands.log");
    let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(&held).unwrap();
    let err = run(&rig.machine()).unwrap_err();
    assert!(err.contains("s_work.commands.log"), "{err}");
    assert!(under_way(&rig.machine()));
    drop(lock);
    assert!(matches!(run(&rig.machine()), Ok(Outcome::Moved(_))));
    assert_moved(&rig);
}
