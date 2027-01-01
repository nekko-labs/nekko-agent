//! Build daemons: the long-lived helpers a build leaves running so the next
//! build starts warm (issue #4243).
//!
//! An agent's Android build leaves a Gradle daemon and a Kotlin compile
//! daemon, each a bare `java` holding gigabytes, for two to three hours after
//! the build. They are recognized here by their command lines, so the Running
//! monitor can name them under Builds and the daemon can stop the idle ones
//! ([`crate::processes`] measures how long each has been idle).

use serde::Serialize;

/// What a build daemon is.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Build {
    /// The toolchain it serves, which the monitor groups by: `android`, `dotnet`, `bazel`.
    pub family: &'static str,
    /// `gradle`, `gradle-worker`, `kotlin`, `aapt2`, `adb`, `msbuild`, `roslyn`, `bazel`.
    pub tool: &'static str,
    /// What the monitor calls it: `Gradle daemon 9.8.1`, `Kotlin compile daemon`.
    pub label: String,
    /// Whether auto stop may end it when idle. The adb server is not: an
    /// emulator or a phone may be talking through it while nothing builds.
    pub stoppable: bool,
}

fn build(family: &'static str, tool: &'static str, label: impl Into<String>, stoppable: bool) -> Option<Build> {
    Some(Build { family, tool, label: label.into(), stoppable })
}

/// The build daemon `name` (the executable, `.exe` dropped) running `command`
/// is, if it is one.
pub fn recognize(name: &str, command: Option<&str>) -> Option<Build> {
    let n = name.to_ascii_lowercase();
    let cmd = command.unwrap_or("");
    if cmd.contains("org.gradle.launcher.daemon.bootstrap.GradleDaemon") {
        let version = cmd.split("GradleDaemon").nth(1).and_then(|r| r.split_whitespace().next()).filter(|v| {
            v.chars().next().is_some_and(|c| c.is_ascii_digit())
                && v.chars().all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))
        });
        return build(
            "android",
            "gradle",
            version.map_or("Gradle daemon".into(), |v| format!("Gradle daemon {v}")),
            true,
        );
    }
    if cmd.contains("org.jetbrains.kotlin.daemon.KotlinCompileDaemon") {
        return build("android", "kotlin", "Kotlin compile daemon", true);
    }
    if cmd.contains("worker.org.gradle.process.internal.worker.GradleWorkerMain") {
        return build("android", "gradle-worker", "Gradle worker", true);
    }
    if n == "aapt2" && cmd.split_whitespace().any(|a| a == "daemon") {
        return build("android", "aapt2", "aapt2 daemon", true);
    }
    if n == "adb" && cmd.contains("fork-server") {
        return build("android", "adb", "adb server", false);
    }
    let msbuild = n == "msbuild" || (n == "dotnet" && cmd.to_ascii_lowercase().contains("msbuild.dll"));
    if msbuild && cmd.to_ascii_lowercase().contains("nodemode:") {
        return build("dotnet", "msbuild", "MSBuild node", true);
    }
    if n == "vbcscompiler" || (n == "dotnet" && cmd.contains("VBCSCompiler.dll")) {
        return build("dotnet", "roslyn", "C# compiler server", true);
    }
    if cmd.contains("A-server.jar") && cmd.contains("bazel") {
        return build("bazel", "bazel", "Bazel server", true);
    }
    None
}

/// A build in progress: a Gradle client is running, so its daemons are busy
/// however idle their CPU looks (a build waiting on a download).
pub fn is_build_client(command: Option<&str>) -> bool {
    let cmd = command.unwrap_or("");
    cmd.contains("org.gradle.wrapper.GradleWrapperMain") || cmd.contains("org.gradle.launcher.GradleMain")
}

/// Auto stop when the setting was never changed.
pub const AUTO_STOP_DEFAULT_MINUTES: u64 = 15;

/// `buildAutoStopMinutes` as the daemon applies it: unset is the default,
/// 0 (or anything below a minute) is never.
pub fn auto_stop_minutes(setting: Option<&serde_json::Value>) -> Option<u64> {
    match setting {
        None | Some(serde_json::Value::Null) => Some(AUTO_STOP_DEFAULT_MINUTES),
        Some(v) => v.as_f64().filter(|m| *m >= 1.0).map(|m| m as u64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const GRADLE: &str = r#""C:\Program Files\Java\jdk-24\bin\java.exe" --add-opens=java.base/java.lang=ALL-UNNAMED -Xmx3g -Dfile.encoding=UTF-8 -cp C:\Users\x\.gradle\wrapper\dists\gradle-9.8.1-bin\a\gradle-9.8.1\lib\gradle-daemon-main-9.8.1.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.8.1"#;
    const KOTLIN: &str = r#""C:\Program Files\Java\jdk-24\bin\java" -cp C:\Users\x\.gradle\caches\kotlin-daemon-client-2.4.21.jar -Xmx3g org.jetbrains.kotlin.daemon.KotlinCompileDaemon --daemon-autoshutdownIdleSeconds=7200"#;

    #[test]
    fn android_build_daemons_are_named() {
        let g = recognize("java", Some(GRADLE)).unwrap();
        assert_eq!(
            (g.family, g.tool, g.label.as_str(), g.stoppable),
            ("android", "gradle", "Gradle daemon 9.8.1", true)
        );
        let k = recognize("java", Some(KOTLIN)).unwrap();
        assert_eq!((k.tool, k.label.as_str()), ("kotlin", "Kotlin compile daemon"));
        let w = recognize(
            "java",
            Some("java -cp x worker.org.gradle.process.internal.worker.GradleWorkerMain 'Gradle Worker Daemon 1'"),
        );
        assert_eq!(w.unwrap().tool, "gradle-worker");
        assert_eq!(recognize("aapt2", Some("aapt2.exe daemon")).unwrap().tool, "aapt2");
        let adb = recognize("adb", Some("adb -L tcp:5037 fork-server server --reply-fd 712")).unwrap();
        assert!(!adb.stoppable, "the adb server serves emulators and phones between builds");
    }

    #[test]
    fn a_gradle_daemon_without_a_readable_version_is_still_one() {
        let g = recognize("java", Some("java -cp x org.gradle.launcher.daemon.bootstrap.GradleDaemon")).unwrap();
        assert_eq!(g.label, "Gradle daemon");
    }

    #[test]
    fn other_toolchains_and_plain_programs() {
        assert_eq!(
            recognize("MSBuild", Some("MSBuild.exe /nologo /nodemode:1 /nodeReuse:true")).unwrap().tool,
            "msbuild"
        );
        assert_eq!(recognize("dotnet", Some("dotnet C:/sdk/MSBuild.dll -nodemode:1")).unwrap().tool, "msbuild");
        assert_eq!(recognize("VBCSCompiler", None).unwrap().tool, "roslyn");
        assert_eq!(
            recognize("java", Some("bazel(app) -jar /x/install/A-server.jar --output_base=/b")).unwrap().family,
            "bazel"
        );
        assert_eq!(recognize("java", Some("java -jar app.jar")), None);
        assert_eq!(recognize("adb", Some("adb devices")), None, "an adb client is not the server");
        assert_eq!(recognize("node", Some("node gradle.js")), None);
        assert_eq!(recognize("java", None), None);
    }

    #[test]
    fn a_gradle_client_is_a_build_in_progress() {
        assert!(is_build_client(Some(
            "java -classpath gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain assembleDebug"
        )));
        assert!(!is_build_client(Some(GRADLE)));
    }

    #[test]
    fn auto_stop_defaults_to_fifteen_minutes_and_zero_is_never() {
        assert_eq!(auto_stop_minutes(None), Some(15));
        assert_eq!(auto_stop_minutes(Some(&json!(null))), Some(15));
        assert_eq!(auto_stop_minutes(Some(&json!(0))), None);
        assert_eq!(auto_stop_minutes(Some(&json!(30))), Some(30));
    }
}
