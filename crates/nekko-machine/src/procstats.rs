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
//! - [`GpuSampler`]: GPU use per process. Windows: the busiest engine, as Task
//!   Manager's GPU column shows it. macOS: the share of the time since the last
//!   call the GPU spent on it, from the driver's own per-client counters (no
//!   admin rights). Elsewhere it reads nothing.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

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

    /// Percent of the GPU (Windows: of its busiest engine) each process used
    /// since the last call, for the processes that used any.
    pub fn sample(&mut self) -> HashMap<u32, f32> {
        self.inner.as_mut().map(platform::Gpu::sample).unwrap_or_default()
    }
}

/// What one process holds in graphics memory, in bytes, summed over the
/// adapters: Windows' `\GPU Process Memory(pid_<pid>_*)` counters, as Task
/// Manager's details view shows them. `shared` is system memory the driver
/// maps for the GPU: pinned host buffers, and, once dedicated memory runs
/// out, whatever NVIDIA's sysmem fallback moved there. `None` elsewhere, or
/// when the process has no instance.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GpuProcessMemory {
    pub dedicated: u64,
    pub shared: u64,
}

pub fn gpu_process_memory(pid: u32) -> Option<GpuProcessMemory> {
    platform::gpu_process_memory(pid)
}

/// The readings of one process among `(instance, counter, bytes)` triples,
/// where `counter` is `dedicated` or `shared`.
pub fn sum_process_memory<'a>(
    pid: u32,
    readings: impl IntoIterator<Item = (&'a str, &'a str, f64)>,
) -> Option<GpuProcessMemory> {
    let mut out: Option<GpuProcessMemory> = None;
    for (instance, counter, bytes) in readings {
        if engine_pid(instance) != Some(pid) || !bytes.is_finite() || bytes < 0.0 {
            continue;
        }
        let m = out.get_or_insert_with(GpuProcessMemory::default);
        match counter {
            "dedicated" => m.dedicated += bytes as u64,
            "shared" => m.shared += bytes as u64,
            _ => {}
        }
    }
    out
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
            // SAFETY: a query and counter we own.
            if unsafe { PdhCollectQueryData(self.query) } != 0 {
                return HashMap::new();
            }
            let readings =
                instances(self.counter).into_iter().filter_map(|(name, v)| Some((super::engine_pid(&name)?, v)));
            super::busiest_engine(readings.collect::<Vec<_>>())
        }
    }

    /// Each instance of a wildcard counter, as `(instance name, value)`, from
    /// the query's last collection.
    fn instances(counter: *mut core::ffi::c_void) -> Vec<(String, f64)> {
        // SAFETY: a counter handle the caller owns; the buffer is sized by the
        // first PdhGetFormattedCounterArrayW call, and the names it holds are
        // read before it is dropped.
        unsafe {
            let (mut size, mut count) = (0u32, 0u32);
            let status =
                PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, std::ptr::null_mut());
            if status != PDH_MORE_DATA || size == 0 {
                return Vec::new();
            }
            let items = (size as usize).div_ceil(std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>());
            let mut buf: Vec<PDH_FMT_COUNTERVALUE_ITEM_W> = Vec::with_capacity(items);
            if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, buf.as_mut_ptr()) != 0 {
                return Vec::new();
            }
            buf.set_len(count as usize);
            buf.iter()
                .filter_map(|i| {
                    // PDH_CSTATUS_VALID_DATA (0) or PDH_CSTATUS_NEW_DATA (1).
                    if i.FmtValue.CStatus > 1 || i.szName.is_null() {
                        return None;
                    }
                    let mut len = 0;
                    while *i.szName.add(len) != 0 {
                        len += 1;
                    }
                    let name = String::from_utf16_lossy(std::slice::from_raw_parts(i.szName, len));
                    Some((name, i.FmtValue.Anonymous.doubleValue))
                })
                .collect()
        }
    }

    /// One read of `\GPU Process Memory(pid_<pid>_*)\Dedicated Usage` and
    /// `Shared Usage`. They are byte counts, not rates: one collection reads them.
    pub fn gpu_process_memory(pid: u32) -> Option<super::GpuProcessMemory> {
        let path = |counter: &str| -> Vec<u16> {
            format!("\\GPU Process Memory(pid_{pid}_*)\\{counter}\0").encode_utf16().collect()
        };
        let (dedicated, shared) = (path("Dedicated Usage"), path("Shared Usage"));
        // SAFETY: PDH calls on a query we open here and close before returning.
        unsafe {
            let mut query: *mut core::ffi::c_void = std::ptr::null_mut();
            if PdhOpenQueryW(std::ptr::null(), 0, &mut query) != 0 {
                return None;
            }
            let (mut d, mut s): (*mut core::ffi::c_void, *mut core::ffi::c_void) =
                (std::ptr::null_mut(), std::ptr::null_mut());
            let added = PdhAddEnglishCounterW(query, dedicated.as_ptr(), 0, &mut d) == 0
                && PdhAddEnglishCounterW(query, shared.as_ptr(), 0, &mut s) == 0;
            let read = (added && PdhCollectQueryData(query) == 0).then(|| (instances(d), instances(s)));
            PdhCloseQuery(query);
            let (d, s) = read?;
            let triples = d
                .iter()
                .map(|(n, v)| (n.as_str(), "dedicated", *v))
                .chain(s.iter().map(|(n, v)| (n.as_str(), "shared", *v)));
            super::sum_process_memory(pid, triples)
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::collections::{HashMap, HashSet};
    use std::time::Instant;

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

    /// Each process's GPU time so far, and when it was read.
    pub struct Gpu {
        last: Option<(Instant, HashMap<u32, u64>)>,
    }

    impl Gpu {
        pub fn open() -> Option<Self> {
            Some(Self { last: read() })
        }

        pub fn sample(&mut self) -> HashMap<u32, f32> {
            let now = read();
            let used = match (&self.last, &now) {
                (Some((t0, before)), Some((t1, after))) => super::gpu_share(before, after, t1.duration_since(*t0)),
                _ => HashMap::new(),
            };
            self.last = now;
            used
        }
    }

    fn read() -> Option<(Instant, HashMap<u32, u64>)> {
        let out = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-r", "-l", "-w", "0", "-c", "IOAccelerator"])
            .output()
            .ok()
            .filter(|o| o.status.success())?;
        Some((Instant::now(), super::gpu_times(&String::from_utf8_lossy(&out.stdout))))
    }

    pub fn gpu_process_memory(_: u32) -> Option<super::GpuProcessMemory> {
        None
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

    pub fn gpu_process_memory(_: u32) -> Option<super::GpuProcessMemory> {
        None
    }
}

/// `RssAnon:   12345 kB` from `/proc/<pid>/status`, in bytes.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
fn rss_anon(status: &str) -> Option<u64> {
    let line = status.lines().find(|l| l.starts_with("RssAnon:"))?;
    let kb: u64 = line.trim_start_matches("RssAnon:").trim().trim_end_matches("kB").trim().parse().ok()?;
    Some(kb * 1024)
}

/// GPU time each process has used, in nanoseconds, from `ioreg -l -c
/// IOAccelerator`: every client of the driver names its process and lists its
/// command queues' `accumulatedGPUTime`. A process may hold several clients.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn gpu_times(ioreg: &str) -> HashMap<u32, u64> {
    let digits = |s: &str| s.split(|c: char| !c.is_ascii_digit()).next().and_then(|n| n.parse::<u64>().ok());
    let mut out = HashMap::new();
    for client in ioreg.split("+-o ") {
        let Some(pid) = client
            .split_once("\"IOUserClientCreator\" = \"pid ")
            .and_then(|(_, rest)| digits(rest))
            .and_then(|pid| u32::try_from(pid).ok())
        else {
            continue;
        };
        let used: u64 = client.split("\"accumulatedGPUTime\"=").skip(1).filter_map(digits).sum();
        *out.entry(pid).or_insert(0) += used;
    }
    out
}

/// Percent of `elapsed` the GPU spent on each process between two readings. A
/// total that fell (the process closed a queue) reads as idle.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn gpu_share(before: &HashMap<u32, u64>, after: &HashMap<u32, u64>, elapsed: Duration) -> HashMap<u32, f32> {
    let ns = elapsed.as_nanos() as f64;
    busiest_engine(after.iter().map(|(pid, now)| {
        let used = now.saturating_sub(before.get(pid).copied().unwrap_or(0));
        (*pid, used as f64 / ns * 100.0)
    }))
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
    fn sums_one_process_graphics_memory_over_its_adapters() {
        let readings = [
            ("pid_57324_luid_0x00000000_0x000213c6_phys_0", "dedicated", 25_544_000_000.0),
            ("pid_57324_luid_0x00000000_0x000213c6_phys_0", "shared", 1_224_000_000.0),
            ("pid_57324_luid_0x00000000_0x0000d1a5_phys_0", "shared", 1_000.0),
            ("pid_99_luid_0x00000000_0x000213c6_phys_0", "shared", 8e9),
            ("pid_57324_luid_0x00000000_0x000213c6_phys_0", "shared", f64::NAN),
        ];
        let got = sum_process_memory(57324, readings).unwrap();
        assert_eq!(got, GpuProcessMemory { dedicated: 25_544_000_000, shared: 1_224_001_000 });
        assert_eq!(sum_process_memory(5, readings), None, "a process with no instance reads nothing");
    }

    #[test]
    fn reads_gpu_time_per_process_on_macos() {
        let ioreg = r#"+-o AGXAcceleratorG13X  <class AGXAcceleratorG13X>
  | "PerformanceStatistics" = {"Device Utilization %"=27}
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1>
  |   "AppUsage" = ({"API"="Metal","lastSubmittedTime"=9,"accumulatedGPUTime"=1000},{"API"="Metal","accumulatedGPUTime"=500})
  |   "IOUserClientCreator" = "pid 442, WindowServer"
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x2>
  |   "IOUserClientCreator" = "pid 442, WindowServer"
  |   "AppUsage" = ({"API"="Metal","accumulatedGPUTime"=20})
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x3>
      "IOUserClientCreator" = "pid 7, Finder"
"#;
        assert_eq!(gpu_times(ioreg), HashMap::from([(442, 1520), (7, 0)]));
    }

    #[test]
    fn gpu_share_is_the_time_used_between_readings() {
        let before = HashMap::from([(1, 1_000_000_000), (2, 5_000), (3, 900)]);
        let after = HashMap::from([(1, 1_500_000_000), (2, 5_000), (3, 100), (4, 200_000_000)]);
        let got = gpu_share(&before, &after, Duration::from_secs(2));
        assert_eq!(got, HashMap::from([(1, 25.0), (4, 10.0)]), "idle and closed queues are left out");
        assert!(gpu_share(&before, &before, Duration::ZERO).is_empty());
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
        // A process with no graphics memory, or no counter: nothing, never a panic.
        let _ = gpu_process_memory(me);
    }
}
