//! One NVIDIA board-power meter across overlapping on-machine chat streams.
//! No prompts, account ids, GPU names or raw command output enter the log.
use crate::accounts::Accounts;
use nekko_engine::install::{InstallIo, SystemIo};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Meter(Mutex<Weak<Lease>>);

pub struct Lease(tokio::task::JoinHandle<()>);
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn watts(raw: &str) -> Option<f64> {
    let mut rows = raw.lines().map(|line| line.trim().parse::<f64>().ok().filter(|w| w.is_finite() && *w >= 0.0));
    let first = rows.next()??;
    rows.try_fold(first, |sum, row| Some(sum + row?))
}

fn kwh(previous: f64, current: f64, seconds: f64) -> Option<f64> {
    // Do not extrapolate across a sleeping computer or a stalled query.
    (seconds > 0.0 && seconds <= 5.0).then_some((previous + current) * 0.5 * seconds / 3_600_000.0)
}

impl Meter {
    pub fn start(&self, accounts: Arc<Accounts>) -> Arc<Lease> {
        let mut active = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(lease) = active.upgrade() {
            return lease;
        }
        let lease = Arc::new(Lease(tokio::spawn(async move {
            let io = SystemIo { client: reqwest::Client::new(), github_api: None };
            let mut previous = None;
            loop {
                let sample = io
                    .run(
                        "nvidia-smi".into(),
                        vec!["--query-gpu=power.draw".into(), "--format=csv,noheader,nounits".into()],
                        1500,
                    )
                    .await;
                let Some(power) = sample.as_deref().and_then(watts) else { break };
                let now = Instant::now();
                if let Some((last, t)) = previous
                    && let Some(energy) = kwh(last, power, now.duration_since(t).as_secs_f64())
                {
                    accounts.record_energy(energy);
                }
                previous = Some((power, now));
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        })));
        *active = Arc::downgrade(&lease);
        lease
    }
}

#[test]
fn power_requires_all_boards_and_contiguous_readings() {
    assert_eq!(watts("100.25\n99.75\n"), Some(200.0));
    for raw in ["", "1\nN/A", "-1", "NaN", "inf"] {
        assert_eq!(watts(raw), None);
    }
    assert_eq!(kwh(100.0, 260.0, 2.0), Some(0.0001));
    assert_eq!(kwh(100.0, 260.0, 60.0), None);
}
