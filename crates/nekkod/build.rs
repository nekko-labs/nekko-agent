fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // DirectML.dll is delay-loaded: ONNX Runtime's DirectML provider links it, but the app does
    // not ship the 18 MB file. Nothing binds it until a decision model first runs on DirectML,
    // and before that nekko-decide loads a new enough copy (Windows' own, or one the host
    // downloaded); see crates/nekko-decide/src/directml.rs. Without this the loader binds it at
    // startup, and on Windows 10 that is a copy too old for the provider.
    let target = std::env::var("TARGET").unwrap_or_default();
    if target.ends_with("-windows-msvc") {
        println!("cargo:rustc-link-arg=/DELAYLOAD:DirectML.dll");
        println!("cargo:rustc-link-arg=delayimp.lib");
    }
    // A build linked to a shared ONNX Runtime (the npm packages' Linux engine, #6019)
    // loads it from beside the binary.
    let shared = std::env::var("ORT_PREFER_DYNAMIC_LINK").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    println!("cargo:rerun-if-env-changed=ORT_PREFER_DYNAMIC_LINK");
    if shared && target.contains("-linux-") {
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,$ORIGIN");
    }
    // The name and icon Task Manager shows ("Nekko Agent Service"), so users can tell
    // the daemon belongs to Nekko Agent.
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=windows/nekkod.rc");
        println!("cargo:rerun-if-changed=../../apps/desktop/build/icon.ico");
        println!("cargo:rerun-if-env-changed=NEKKO_BUILD_VERSION");
        let version =
            std::env::var("NEKKO_BUILD_VERSION").or_else(|_| std::env::var("CARGO_PKG_VERSION")).unwrap_or_default();
        let mut parts: Vec<u32> = version.split(['.', '-', '+']).filter_map(|p| p.parse().ok()).take(3).collect();
        parts.resize(4, 0);
        let numeric = format!("NEKKOD_VERSION={}", parts.iter().map(u32::to_string).collect::<Vec<_>>().join(","));
        let text = format!("NEKKOD_VERSION_STR=\"{version}\"");
        embed_resource::compile("windows/nekkod.rc", [numeric.as_str(), text.as_str()])
            .manifest_optional()
            .expect("embedding nekkod's icon and version information");
    }
}
