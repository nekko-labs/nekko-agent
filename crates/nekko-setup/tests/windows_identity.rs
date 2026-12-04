//! The installer carries its name ("Nekko Agent Setup") and its version as a
//! FileVersion string, which some readers (.NET's FileVersionInfo, PowerShell's
//! Get-Item) need before they read any string.
#![cfg(windows)]

fn utf16(s: &str) -> Vec<u8> {
    s.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn the_exe_names_itself_nekko_agent_setup() {
    let exe = std::fs::read(env!("CARGO_BIN_EXE_nekko-setup")).expect("reading nekko-setup.exe");
    assert!(contains(&exe, &utf16("Nekko Agent Setup")), "FileDescription is missing");
    assert!(contains(&exe, &utf16("FileVersion")), "the FileVersion string is missing");
    assert!(contains(&exe, &utf16(env!("CARGO_PKG_VERSION"))), "the version is not the crate's");
}
