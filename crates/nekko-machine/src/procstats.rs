//! Per-process numbers sysinfo does not read, for the Running monitor (#4062).
//!
//! - [`private_bytes`]: the memory a process holds on its own, without the
//!   pages it shares with others (the program image, shared libraries). A
//!   working set counts those once per process, so a sum of working sets
//!   overstates: each Claude Code chat's Nekko MCP server reads 115 MB of
//!   working set and holds about 18 MB. Windows: the private working set
//!   (Task Manager's Memory column), from the kernel's process snapshot, one
//!   call for every process. macOS: the physical footprint (Activity
//!   Monitor's Memory). Linux: `RssAnon`.
//! - [`GpuSampler`]: GPU use per process on Windows, as Task Manager's GPU
//!   column shows it: the busiest engine. Elsewhere it reads nothing.

use std::collections::{HashMap, HashSet};

/// The private memory of each of `pids` that could be read, in bytes.
pub fn private_bytes(pids: &HashSet<u32>) -> HashMap<u32, u64> {
    if pids.is_empty() {
        return HashMap::new();
    }
    platform::private_bytes(pids)
}

/// GPU use per process, sampled between calls (a utilization counter is a
/// rate: the first call reads nothing).
pub struct GpuSampler {
    inner: Option<platform::Gpu>,
}

impl Default for GpuSampler {
    fn default() -> Self {
        Self::new()
    }
}

impl GpuSampler {
    pub fn new() -> Self {
        Self { inner: platform::Gpu::open() }
    }

    /// Percent of the busiest GPU engine each process used since the last
    /// call, for the processes that used any.
    pub fn sample(&mut self) -> HashMap<u32, f32> {
        self.inner.as_mut().map(platform::Gpu::sample).unwrap_or_default()
    }
}

/// `pid_1234_luid_0x0_0x1_phys_0_eng_0_engtype_3D` names pid 1234.
pub fn engine_pid(instance: &str) -> Option<u32> {
    instance.strip_prefix("pid_")?.split('_').next()?.parse().ok()
}

/// The busiest engine of each process, from `(instance, percent)` readings.
pub fn busiest_engine(readings: impl IntoIterator<Item = (u32, f64)>) -> HashMap<u32, f32> {
    let mut out: HashMap<u32, f32> = HashMap::new();
    for (pid, pct) in readings {
        if pct.is_nan() || pct <= 0.0 {
            continue;
        }
        let pct = pct.min(100.0) as f32;
        let e = out.entry(pid).or_insert(0.0);
        if pct > *e {
            *e = pct;
        }
    }
    out
}

#[cfg(windows)]
mod platform {
    use std::collections::{HashMap, HashSet};
    use windows_sys::Win32::System::Performance::{
        PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData,
        PdhGetFormattedCounterArrayW, PdhOpenQueryW,
    };

    pub fn private_bytes(pids: &HashSet<u32>) -> HashMap<u32, u64> {
        crate::memory::private_working_sets().into_iter().filter(|(pid, _)| pids.contains(pid)).collect()
    }

    const PDH_MORE_DATA: u32 = 0x8000_07D2;

    /// An open `\GPU Engine(*)\Utilization Percentage` query.
    pub struct Gpu {
        query: *mut core::ffi::c_void,
        counter: *mut core::ffi::c_void,
    }

    // SAFETY: PDH query and counter handles may be used from any thread; the
    // daemon only touches one under its sampler's lock.
    unsafe impl Send for Gpu {}

    impl Drop for Gpu {
        fn drop(&mut self) {
            // SAFETY: a query handle we opened and close once.
            unsafe { PdhCloseQuery(self.query) };
        }
    }

    impl Gpu {
        pub fn open() -> Option<Self> {
            let path: Vec<u16> = "\\GPU Engine(*)\\Utilization Percentage\0".encode_utf16().collect();
            // SAFETY: PDH calls on handles we own; the query is closed on failure.
            unsafe {
                let mut query: *mut core::ffi::c_void = std::ptr::null_mut();
                if PdhOpenQueryW(std::ptr::null(), 0, &mut query) != 0 {
                    return None;
                }
                let mut counter: *mut core::ffi::c_void = std::ptr::null_mut();
                if PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) != 0 {
                    PdhCloseQuery(query);
                    return None;
                }
                // The first collection is the baseline the next one is measured from.
                PdhCollectQueryData(query);
                Some(Self { query, counter })
            }
        }

        pub fn sample(&mut self) -> HashMap<u32, f32> {
            // SAFETY: handles we own; the buffer is sized by the first
            // PdhGetFormattedCounterArrayW call, and the names it holds are
            // read before it is dropped.
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return HashMap::new();
                }
                let (mut size, mut count) = (0u32, 0u32);
                let status = PdhGetFormattedCounterArrayW(
                    self.counter,
                    PDH_FMT_DOUBLE,
                    &mut size,
                    &mut count,
                    std::ptr::null_mut(),
                );
                if status != PDH_MORE_DATA || size == 0 {
                    return HashMap::new();
                }
                let items = (size as usize).div_ceil(std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>());
                let mut buf: Vec<PDH_FMT_COUNTERVALUE_ITEM_W> = Vec::with_capacity(items);
                if PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, buf.as_mut_ptr())
                    != 0
                {
                    return HashMap::new();
                }
                buf.set_len(count as usize);
                let readings = buf.iter().filter_map(|i| {
                    // PDH_CSTATUS_VALID_DATA (0) or PDH_CSTATUS_NEW_DATA (1).
                    if i.FmtValue.CStatus > 1 || i.szName.is_null() {
                        return None;
                    }
                    let mut len = 0;
                    while *i.szName.add(len) != 0 {
                        len += 1;
                    }
                    let name = String::from_utf16_lossy(std::slice::from_raw_parts(i.szName, len));
                    Some((super::engine_pid(&name)?, i.FmtValue.Anonymous.doubleValue))
                });
                super::busiest_engine(readings.collect::<Vec<_>>())
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::collections::{HashMap, HashSet};

    pub fn private_bytes(pids: &HashSet<u32>) -> HashMap<u32, u64> {
        pids.iter()
            .filter_map(|&pid| {
                let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::zeroed();
                // SAFETY: the buffer is a rusage_info_v2, the flavor asked for.
                let rc = unsafe {
                    libc::proc_pid_rusage(pid as libc::c_int, libc::RUSAGE_INFO_V2, info.as_mut_ptr().cast())
                };
                // SAFETY: filled on success.
                (rc == 0).then(|| (pid, unsafe { info.assume_init() }.ri_phys_footprint))
            })
            .collect()
    }

    pub struct Gpu;

    impl Gpu {
        pub fn open() -> Option<Self> {
            None
        }
        pub fn sample(&mut self) -> HashMap<u32, f32> {
            HashMap::new()
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use std::collections::{HashMap, HashSet};

    pub fn private_bytes(pids: &HashSet<u32>) -> HashMap<u32, u64> {
        pids.iter()
            .filter_map(|&pid| {
                let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
                Some((pid, super::rss_anon(&status)?))
            })
            .collect()
    }

    pub struct Gpu;

    impl Gpu {
        pub fn open() -> Option<Self> {
            None
        }
        pub fn sample(&mut self) -> HashMap<u32, f32> {
            HashMap::new()
        }
    }
}

/// `RssAnon:   12345 kB` from `/proc/<pid>/status`, in bytes.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
fn rss_anon(status: &str) -> Option<u64> {
    let line = status.lines().find(|l| l.starts_with("RssAnon:"))?;
    let kb: u64 = line.trim_start_matches("RssAnon:").trim().trim_end_matches("kB").trim().parse().ok()?;
    Some(kb * 1024)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_pid_of_a_gpu_engine() {
        assert_eq!(engine_pid("pid_1234_luid_0x00000000_0x0000D1A5_phys_0_eng_0_engtype_3D"), Some(1234));
        assert_eq!(engine_pid("_Total"), None);
        assert_eq!(engine_pid("pid_x_luid"), None);
    }

    #[test]
    fn a_process_uses_its_busiest_engine() {
        let got = busiest_engine([(7, 12.0), (7, 40.5), (8, 0.0), (9, 130.0)]);
        assert_eq!(got.get(&7), Some(&40.5));
        assert!(!got.contains_key(&8), "an idle process is left out");
        assert_eq!(got.get(&9), Some(&100.0));
    }

    #[test]
    fn reads_rss_anon() {
        assert_eq!(rss_anon("Name:\tbash\nVmRSS:\t   9000 kB\nRssAnon:\t    2048 kB\n"), Some(2048 * 1024));
        assert_eq!(rss_anon("Name:\tbash\n"), None);
    }

    #[test]
    fn reads_this_process() {
        let me = std::process::id();
        let got = private_bytes(&HashSet::from([me]));
        assert!(got.get(&me).copied().unwrap_or(0) > 0, "own private memory is read");
        // Sampling twice never panics, wherever there is no counter.
        let mut gpu = GpuSampler::new();
        gpu.sample();
        gpu.sample();
    }
}
