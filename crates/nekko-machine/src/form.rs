//! What kind of computer this is (`activity:state`'s `form`), so Fleet can
//! draw a VM as a VM. Read once: it doesn't change while the daemon runs.
//!
//! - macOS: `kern.hv_vmm_present` says a guest.
//! - Linux: DMI's maker and product, the chassis type, and the CPU's
//!   `hypervisor` flag, which a guest sees and the host doesn't.
//! - Windows: the maker and product in the registry's BIOS key. The CPU's
//!   hypervisor bit is no use there: with virtualization-based security on, an
//!   ordinary Windows 11 PC sets it too.
//!
//! A battery makes it a laptop. What can't be told is a desktop.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Form {
    Laptop,
    Desktop,
    Server,
    Vm,
}

/// What the platform said about itself.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Facts {
    pub maker: String,
    pub product: String,
    /// The platform says outright that this is a guest.
    pub guest: bool,
    /// A server chassis, or a server edition of the OS.
    pub server: bool,
}

/// Whether a maker and product name a virtual machine. Bare-metal cloud
/// instances ("m7g.metal") carry the cloud's name and are not guests.
fn names_a_vm(maker: &str, product: &str) -> bool {
    let (maker, product) = (maker.to_ascii_lowercase(), product.to_ascii_lowercase());
    if product.contains(".metal") {
        return false;
    }
    let either = |w: &str| maker.contains(w) || product.contains(w);
    (maker.contains("microsoft") && product.contains("virtual machine"))
        || ["vmware", "virtualbox", "innotek", "qemu", "kvm", "xen", "parallels", "bochs", "bhyve"]
            .iter()
            .any(|w| either(w))
        || [
            "amazon ec2",
            "google compute engine",
            "digitalocean",
            "hetzner vserver",
            "openstack",
            "apple virtualization",
        ]
        .iter()
        .any(|w| either(w))
}

/// The kind of computer the facts describe.
pub fn judge(f: &Facts, battery: bool) -> Form {
    if f.guest || names_a_vm(&f.maker, &f.product) {
        Form::Vm
    } else if f.server {
        Form::Server
    } else if battery {
        Form::Laptop
    } else {
        Form::Desktop
    }
}

/// This computer's facts (blocking, a few small reads).
pub fn read() -> Facts {
    platform::facts()
}

/// SMBIOS chassis types that are servers: main server, rack mount, blade, blade enclosure.
#[cfg(any(target_os = "linux", test))]
fn server_chassis(kind: &str) -> bool {
    matches!(kind.trim(), "17" | "23" | "28" | "29")
}

#[cfg(target_os = "macos")]
mod platform {
    pub fn facts() -> super::Facts {
        let mut present: i32 = 0;
        let mut len = std::mem::size_of::<i32>();
        // SAFETY: a NUL-terminated name, and an out buffer of the length given.
        let rc = unsafe {
            libc::sysctlbyname(
                c"kern.hv_vmm_present".as_ptr(),
                std::ptr::from_mut(&mut present).cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        super::Facts { maker: "Apple".into(), guest: rc == 0 && present == 1, ..Default::default() }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    pub fn facts() -> super::Facts {
        let dmi = |k: &str| {
            std::fs::read_to_string(format!("/sys/class/dmi/id/{k}")).map(|s| s.trim().to_string()).unwrap_or_default()
        };
        let product = dmi("product_name");
        let cpu = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
        let flagged = cpu.lines().any(|l| l.starts_with("flags") && l.split_whitespace().any(|w| w == "hypervisor"));
        super::Facts {
            maker: dmi("sys_vendor"),
            guest: flagged && !product.contains(".metal"),
            product,
            server: super::server_chassis(&dmi("chassis_type")),
        }
    }
}

#[cfg(windows)]
mod platform {
    use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};

    fn text(key: &str, value: &str) -> String {
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (key, value) = (wide(key), wide(value));
        let mut buf = [0u16; 256];
        let mut bytes = std::mem::size_of_val(&buf) as u32;
        // SAFETY: NUL-terminated names and a buffer of the size passed in bytes.
        let rc = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if rc != 0 {
            return String::new();
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len]).trim().to_string()
    }

    pub fn facts() -> super::Facts {
        const BIOS: &str = r"HARDWARE\DESCRIPTION\System\BIOS";
        super::Facts {
            maker: text(BIOS, "SystemManufacturer"),
            product: text(BIOS, "SystemProductName"),
            guest: false,
            server: text(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "InstallationType")
                .to_ascii_lowercase()
                .starts_with("server"),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
mod platform {
    pub fn facts() -> super::Facts {
        super::Facts::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(maker: &str, product: &str) -> Facts {
        Facts { maker: maker.into(), product: product.into(), ..Default::default() }
    }

    #[test]
    fn a_guest_is_known_by_its_maker_and_product() {
        for (maker, product) in [
            ("Microsoft Corporation", "Virtual Machine"),
            ("VMware, Inc.", "VMware Virtual Platform"),
            ("innotek GmbH", "VirtualBox"),
            ("QEMU", "Standard PC (Q35 + ICH9, 2009)"),
            ("Amazon EC2", "m7g.large"),
            ("Google", "Google Compute Engine"),
        ] {
            assert_eq!(judge(&made(maker, product), false), Form::Vm, "{maker} {product}");
        }
    }

    #[test]
    fn a_real_computer_is_never_called_a_vm() {
        // A Surface has the same maker as a Hyper-V guest; bare metal carries the cloud's name.
        assert_eq!(judge(&made("Microsoft Corporation", "Surface Laptop 5"), true), Form::Laptop);
        assert_eq!(judge(&made("Amazon EC2", "m7g.metal"), false), Form::Desktop);
        assert_eq!(judge(&made("Dell Inc.", "OptiPlex 7090"), false), Form::Desktop);
        assert_eq!(judge(&Facts::default(), false), Form::Desktop);
    }

    #[test]
    fn a_guest_stays_a_vm_with_a_battery_or_a_server_edition() {
        // Hypervisors pass the host's battery through, and Windows Server runs in VMs.
        let f = Facts { guest: true, server: true, ..Default::default() };
        assert_eq!(judge(&f, true), Form::Vm);
        assert_eq!(judge(&Facts { server: true, ..Default::default() }, false), Form::Server);
        assert!(server_chassis("23\n") && !server_chassis("10"));
    }
}
