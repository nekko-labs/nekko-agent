//! Writing into a guest's disk from the host, before that guest boots: its Data volume is
//! attached and mounted for one change, then detached.

use super::vm::{output_within, rand_u64};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

/// The guest's boot script: its name in `runner-image/`, and where it lives in the guest.
pub(super) const BOOT_SCRIPT: (&str, &str) = ("nekko-runner-boot.sh", "usr/local/libexec/nekko-runner-boot.sh");

const fn minutes(n: u64) -> Duration {
    Duration::from_secs(n * 60)
}

/// The `/dev/diskNsM` of the volume with the Data role among `devices`, from
/// `diskutil apfs list -plist` as JSON.
pub(super) fn data_volume(json: &[u8], devices: &[&str]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(json).ok()?;
    let volumes = v["Containers"].as_array()?.iter().filter_map(|c| c["Volumes"].as_array()).flatten();
    volumes
        .filter(|vol| vol["Roles"].as_array().is_some_and(|r| r.iter().any(|x| x == "Data")))
        .filter_map(|vol| vol["DeviceIdentifier"].as_str())
        .map(|id| format!("/dev/{id}"))
        .find(|dev| devices.contains(&dev.as_str()))
}

/// Rewrites `path` in its own inode: the guest file keeps its owner and mode,
/// which a host mount that ignores ownership could not set on a new file.
pub(super) fn overwrite_in_place(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().write(true).truncate(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Attaches `bundle`'s disk with nothing mounted, mounts only its Data volume
/// read-write under `mounts` and runs `write` on it. Mounting the whole disk read-write breaks
/// the system volume's seal, and a guest with a broken seal may not boot.
pub(super) async fn with_data_volume<T>(
    mounts: &Path,
    bundle: &Path,
    write: impl FnOnce(&Path) -> T,
) -> Result<T, String> {
    detach_leftovers(mounts).await;
    let mut attach = Command::new("/usr/bin/hdiutil");
    attach
        .args(["attach", "-nomount", "-noverify", "-noautofsck", "-imagekey", "diskimage-class=CRawDiskImage"])
        .arg(bundle.join("disk.img"));
    let out = output_within(attach, minutes(2), "hdiutil").await?;
    if !out.status.success() {
        return Err(format!("Cannot open the VM's disk: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let devices: Vec<&str> = text.lines().filter_map(|l| l.split_whitespace().next()).collect();
    let device = devices.first().copied().ok_or("hdiutil named no device")?.to_owned();
    let found = mount_data(mounts, &devices, write).await;
    for flags in [&[][..], &["-force"][..]] {
        let mut detach = Command::new("/usr/bin/hdiutil");
        detach.arg("detach").args(flags).arg(&device);
        if output_within(detach, minutes(1), "hdiutil").await.is_ok_and(|o| o.status.success()) {
            return found;
        }
    }
    Err(format!("Cannot close the VM's disk ({device})."))
}

async fn mount_data<T>(mounts: &Path, devices: &[&str], write: impl FnOnce(&Path) -> T) -> Result<T, String> {
    // As JSON: plutil reads diskutil's plist, so nekkod needs no plist parser.
    let mut list = Command::new("/bin/sh");
    list.args(["-c", "/usr/sbin/diskutil apfs list -plist | /usr/bin/plutil -convert json -o - -"]);
    let out = output_within(list, minutes(1), "diskutil").await?;
    let data = data_volume(&out.stdout, devices).ok_or("The VM's disk has no Data volume.")?;
    let at = mounts.join(format!("{:016x}", rand_u64()));
    std::fs::create_dir_all(&at).map_err(|e| format!("Cannot make the mount folder: {e}"))?;
    let mut mount = Command::new("/usr/sbin/diskutil");
    mount.args(["mount", "-mountPoint"]).arg(&at).arg(&data);
    let out = output_within(mount, minutes(2), "diskutil").await?;
    if !out.status.success() {
        return Err(format!("Cannot mount the VM's Data volume: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let done = write(&at);
    let mut unmount = Command::new("/usr/sbin/diskutil");
    unmount.arg("unmount").arg(&at);
    let unmounted = output_within(unmount, minutes(1), "diskutil").await.is_ok_and(|o| o.status.success());
    let _ = std::fs::remove_dir(&at);
    if unmounted { Ok(done) } else { Err("Cannot unmount the VM's Data volume.".into()) }
}

/// An attachment outlives nekkod, so a quit can strand one under `mounts`,
/// where it would block deleting the folder it is in.
pub(super) async fn detach_leftovers(mounts: &Path) {
    let list = |p: PathBuf| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path());
    for mount in list(mounts.to_path_buf()).flat_map(list).collect::<Vec<_>>() {
        let mut detach = Command::new("/usr/bin/hdiutil");
        detach.args(["detach", "-force"]).arg(mount);
        let _ = output_within(detach, minutes(1), "hdiutil").await;
    }
}
