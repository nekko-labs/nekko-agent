//! Read the AppExecLink itself, not the executable it activates. Unknown or
//! truncated reparse layouts mean "installed, version unavailable".
use std::fs::OpenOptions;
use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
use std::path::Path;
use windows_sys::Win32::{
    Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT,
    System::{IO::DeviceIoControl, Ioctl::FSCTL_GET_REPARSE_POINT},
};

pub(super) fn version(path: &Path) -> Option<String> {
    use std::os::windows::fs::MetadataExt;
    if path.symlink_metadata().ok()?.file_attributes()
        & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
        == 0
    {
        return None;
    }
    let file = OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path).ok()?;
    let mut buf = [0u8; 16384];
    let mut size = 0;
    // SAFETY: file stays open through the synchronous call; the output is
    // bounded by buf.len(), with no input or overlapped operation.
    let ok = unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            FSCTL_GET_REPARSE_POINT,
            std::ptr::null(),
            0,
            buf.as_mut_ptr().cast(),
            buf.len() as u32,
            &mut size,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return None;
    }
    parse(buf.get(..size as usize)?)
}

fn parse(buf: &[u8]) -> Option<String> {
    // IO_REPARSE_TAG_APPEXECLINK: header, string count, then UTF-16
    // package identity, app ID and target path. Never open the target.
    if buf.get(..4)? != 0x8000001bu32.to_le_bytes() {
        return None;
    }
    let strings = buf.get(12..)?.chunks_exact(2).map(|w| u16::from_le_bytes([w[0], w[1]])).collect::<Vec<_>>();
    let mut parts = strings.split(|c| *c == 0);
    let family = String::from_utf16(parts.next()?).ok()?;
    let name = family.split('_').next()?;
    let target = String::from_utf16(parts.nth(1)?).ok()?;
    let folder = Path::new(&target)
        .components()
        .filter_map(|p| p.as_os_str().to_str())
        .find(|p| p.split('_').next() == Some(name) && p.matches('_').count() == 4)?;
    let version = folder.split('_').nth(1)?;
    (version.split('.').count() == 4 && version.split('.').all(|n| n.parse::<u16>().is_ok()))
        .then(|| version.to_owned())
}

#[test]
fn reads_only_a_matching_package_version() {
    let mut buf = vec![27, 0, 0, 128, 0, 0, 0, 0, 3, 0, 0, 0];
    buf.extend(
        "Demo_pub\0Demo_pub!App\0C:/WindowsApps/Demo_1.2.3.4_x64__pub/demo.exe\0"
            .encode_utf16()
            .flat_map(u16::to_le_bytes),
    );
    assert_eq!(parse(&buf).as_deref(), Some("1.2.3.4"));
    assert_eq!(parse(&buf[..15]), None);
    buf[0] = 0;
    assert_eq!(parse(&buf), None);
}
