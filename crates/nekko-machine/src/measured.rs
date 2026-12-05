//! Decode speeds measured on this machine, kept in
//! `<data>/measured-speeds.json`: the median of a model file's recent replies
//! replaces the feed's figure for it, in the speed shown and in the speed
//! target a pick has to meet.
//!
//! A sample is one reply the engine served (`nekko-infer`'s meter reads the
//! `timings` llama-server ends it with). Only replies that had the model to
//! themselves and generated enough tokens to say something count. A file's
//! samples belong to the machine they were taken on (GPU and engine backend):
//! a new card or a CPU build starts the file's record over.
//!
//! Prefill (how fast a prompt is read) is kept beside decode, from the same
//! replies: only a reply that read at least [`MIN_PROMPT_TOKENS`] new prompt
//! tokens counts, since a short or cached prompt is all per-request overhead.
//!
//! Each counted reply is also kept against the configuration it ran with
//! ([`RunConfig`]: engine, drafter, context, sessions, KV cache, layers), with
//! how deep into the conversation it was and how many drafted tokens the model
//! kept, for the daily speed snapshot opt-in usage reports send (`configs`).
//! A record remembers how many of its replies were already reported, so a
//! snapshot carries only what changed.
//!
//! Pictures and clips are kept beside them, in seconds each: a sample is one
//! picture (or clip) the daemon asked a picture model for, timed from the
//! request to the result with the model already loaded, at whatever size and
//! steps it was asked at.

use crate::profile::HardwareProfile;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE: &str = "measured-speeds.json";
const FORMAT: u32 = 1;
/// The recent replies a median is taken over.
const KEEP: usize = 20;
/// Fewer than this and the feed's figure stands.
pub const MIN_SAMPLES: usize = 3;
/// Shorter replies are dominated by per-request overhead, not decode.
pub const MIN_TOKENS: f64 = 32.0;
/// Fewer new prompt tokens say more about request overhead than about prefill.
pub const MIN_PROMPT_TOKENS: f64 = 256.0;
/// Configuration records kept at most; the least recently used go first.
const CONFIGS_MAX: usize = 200;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// Which machine the samples are from ([`machine_key`]).
    pub machine: String,
    /// Tokens per second (seconds each, for a picture file), oldest first.
    pub samples: Vec<f64>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSpeeds {
    pub format: u32,
    /// By weights file name (the first shard of a split model), lower-cased.
    pub files: BTreeMap<String, Record>,
    /// Seconds a picture or clip, by the picture model's weights file name.
    #[serde(default)]
    pub pictures: BTreeMap<String, Record>,
    /// Prefill tokens per second, by weights file name, as `files`.
    #[serde(default)]
    pub prefill: BTreeMap<String, Record>,
    /// Replies by file and the configuration they ran with ([`config_key`]).
    #[serde(default)]
    pub configs: BTreeMap<String, ConfigRecord>,
    /// When the last speed snapshot was queued, in ms since the epoch.
    #[serde(default)]
    pub snapshot_at: u64,
}

/// What a model was started with, as the engine started it: the part of a
/// load that changes how fast it replies.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunConfig {
    /// `llama`, `flyx`, `mlx`, `mlx-dflash2`, `airllm`, `basalt`.
    pub runtime: String,
    /// `none`, `ngram`, `mtp`, `dflash2`, `dspine`, `draft`, `default`.
    pub drafter: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<f64>,
    /// Sessions served at once (`parallelSlots`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sessions: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_cache: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_layers: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_layers: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_moe_layers: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flash_attention: Option<String>,
    /// `gpu`, `cpu` or `split`, as the server placed it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<String>,
}

/// One file's replies under one configuration, on one machine.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigRecord {
    pub machine: String,
    /// The weights file's key ([`file_key`]); never reported.
    pub file: String,
    pub config: RunConfig,
    /// Decode tokens/s of the recent replies, oldest first.
    pub decode: Vec<f64>,
    /// Prefill tokens/s of the recent replies that read enough new prompt.
    #[serde(default)]
    pub prefill: Vec<f64>,
    /// Tokens of conversation before each recent reply (cached plus new prompt).
    #[serde(default)]
    pub depth: Vec<f64>,
    /// Drafted and accepted tokens, all replies counted.
    #[serde(default)]
    pub drafted: f64,
    #[serde(default)]
    pub accepted: f64,
    /// Replies counted, and how many of them a snapshot already carried.
    pub replies: u64,
    #[serde(default)]
    pub reported: u64,
    pub updated_at: u64,
}

/// One reply's timings, as the router read them.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct ReplyTimings {
    pub predicted_n: f64,
    pub predicted_ms: f64,
    pub prompt_n: f64,
    pub prompt_ms: f64,
    pub cache_n: f64,
    pub draft_n: f64,
    pub draft_accepted: f64,
}

/// The key a configuration record is kept under: the file and every setting.
pub fn config_key(file: &str, c: &RunConfig) -> String {
    let n = |v: Option<f64>| v.map_or(String::new(), |x| x.to_string());
    let t = |v: &Option<String>| v.clone().unwrap_or_default();
    [
        file_key(file),
        c.runtime.clone(),
        c.drafter.clone(),
        n(c.context_tokens),
        n(c.sessions),
        t(&c.kv_cache),
        n(c.gpu_layers),
        n(c.cpu_moe_layers),
        t(&c.flash_attention),
        t(&c.placement),
    ]
    .join("|")
}

/// The median of `v`, `None` when empty.
pub fn median_of(v: &[f64]) -> Option<f64> {
    (!v.is_empty()).then(|| median(v))
}

/// The `q` quantile (0 to 1) of `v`, nearest rank; `None` when empty.
pub fn quantile_of(v: &[f64], q: f64) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    let mut s = v.to_vec();
    s.sort_by(f64::total_cmp);
    let i = ((s.len() - 1) as f64 * q).round() as usize;
    Some(s[i.min(s.len() - 1)])
}

/// A local figure for one picture file: the median seconds and how many pictures it is from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalSeconds {
    pub seconds: f64,
    pub samples: usize,
}

/// A local figure for one file: the median and how many replies it is from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LocalSpeed {
    pub tokens_per_second: f64,
    pub samples: usize,
}

/// The file name a record is kept under.
pub fn file_key(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_lowercase()
}

/// What makes samples comparable: the roomiest GPU (or none) and the engine backend.
pub fn machine_key(profile: &HardwareProfile) -> String {
    let gpu = profile.gpus.iter().max_by(|a, b| a.vram_bytes.total_cmp(&b.vram_bytes));
    let backend = profile.engine.as_ref().map_or("none", |e| e.backend.as_str());
    format!("{}|{backend}", gpu.map_or("cpu", |g| g.name.as_str()))
}

fn median(v: &[f64]) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(f64::total_cmp);
    let m = s.len() / 2;
    if s.len().is_multiple_of(2) { (s[m - 1] + s[m]) / 2.0 } else { s[m] }
}

impl LocalSpeeds {
    /// The median for `file` on `machine`, once there are enough samples.
    pub fn speed(&self, file: &str, machine: &str) -> Option<LocalSpeed> {
        let r = self.files.get(&file_key(file)).filter(|r| r.machine == machine)?;
        (r.samples.len() >= MIN_SAMPLES).then(|| LocalSpeed {
            tokens_per_second: (median(&r.samples) * 10.0).round() / 10.0,
            samples: r.samples.len(),
        })
    }

    /// The median prefill speed for `file` on `machine`, once there are enough replies.
    pub fn prefill_speed(&self, file: &str, machine: &str) -> Option<LocalSpeed> {
        let r = self.prefill.get(&file_key(file)).filter(|r| r.machine == machine)?;
        (r.samples.len() >= MIN_SAMPLES)
            .then(|| LocalSpeed { tokens_per_second: median(&r.samples).round(), samples: r.samples.len() })
    }

    /// The median seconds a picture for `file` on `machine`, once there are enough of them.
    pub fn picture_seconds(&self, file: &str, machine: &str) -> Option<LocalSeconds> {
        let r = self.pictures.get(&file_key(file)).filter(|r| r.machine == machine)?;
        (r.samples.len() >= MIN_SAMPLES)
            .then(|| LocalSeconds { seconds: (median(&r.samples) * 10.0).round() / 10.0, samples: r.samples.len() })
    }

    /// Add one reply's speed; a record from another machine starts over.
    pub fn add(&mut self, file: &str, machine: &str, tokens_per_second: f64, now: u64) {
        Self::push(self.files.entry(file_key(file)).or_default(), machine, tokens_per_second, now);
    }

    /// Add one reply's prefill speed; a record from another machine starts over.
    pub fn add_prefill(&mut self, file: &str, machine: &str, tokens_per_second: f64, now: u64) {
        Self::push(self.prefill.entry(file_key(file)).or_default(), machine, tokens_per_second, now);
    }

    /// Add one reply to the record for `file` under `config`. Only a reply
    /// that counts as decode is added ([`MIN_TOKENS`]); its prefill counts
    /// when it read [`MIN_PROMPT_TOKENS`] new prompt tokens.
    pub fn add_reply(&mut self, file: &str, machine: &str, config: &RunConfig, t: &ReplyTimings, now: u64) {
        let key = config_key(file, config);
        let r = self.configs.entry(key).or_insert_with(|| ConfigRecord {
            machine: machine.to_string(),
            file: file_key(file),
            config: config.clone(),
            ..ConfigRecord::default()
        });
        if r.machine != machine {
            *r = ConfigRecord {
                machine: machine.to_string(),
                file: file_key(file),
                config: config.clone(),
                ..ConfigRecord::default()
            };
        }
        let keep = |v: &mut Vec<f64>, x: f64| {
            v.push(x);
            if v.len() > KEEP {
                v.remove(0);
            }
        };
        keep(&mut r.decode, t.predicted_n / t.predicted_ms * 1000.0);
        keep(&mut r.depth, t.cache_n + t.prompt_n);
        if t.prompt_n >= MIN_PROMPT_TOKENS && t.prompt_ms > 0.0 {
            keep(&mut r.prefill, t.prompt_n / t.prompt_ms * 1000.0);
        }
        if t.draft_n > 0.0 {
            r.drafted += t.draft_n;
            r.accepted += t.draft_accepted.min(t.draft_n);
        }
        r.replies += 1;
        r.updated_at = now;
        if self.configs.len() > CONFIGS_MAX
            && let Some(oldest) = self.configs.iter().min_by_key(|(_, r)| r.updated_at).map(|(k, _)| k.clone())
        {
            self.configs.remove(&oldest);
        }
    }

    /// The records on `machine` with replies no snapshot has carried yet,
    /// the busiest first, at most `max`.
    pub fn unreported(&self, machine: &str, max: usize) -> Vec<(String, ConfigRecord)> {
        let mut out: Vec<(String, ConfigRecord)> = self
            .configs
            .iter()
            .filter(|(_, r)| r.machine == machine && r.replies > r.reported)
            .map(|(k, r)| (k.clone(), r.clone()))
            .collect();
        out.sort_by_key(|(_, r)| std::cmp::Reverse(r.replies - r.reported));
        out.truncate(max);
        out
    }

    /// Mark `keys` as carried by the snapshot queued at `now`.
    pub fn mark_reported(&mut self, keys: &[String], now: u64) {
        for k in keys {
            if let Some(r) = self.configs.get_mut(k) {
                r.reported = r.replies;
            }
        }
        self.snapshot_at = now;
    }

    /// Add one picture's seconds; a record from another machine starts over.
    pub fn add_picture(&mut self, file: &str, machine: &str, seconds: f64, now: u64) {
        Self::push(self.pictures.entry(file_key(file)).or_default(), machine, seconds, now);
    }

    fn push(r: &mut Record, machine: &str, sample: f64, now: u64) {
        if r.machine != machine {
            *r = Record { machine: machine.to_string(), ..Record::default() };
        }
        r.samples.push(sample);
        if r.samples.len() > KEEP {
            r.samples.remove(0);
        }
        r.updated_at = now;
    }
}

/// The record on disk, read once and written after every sample.
pub struct MeasuredSpeeds {
    path: Option<PathBuf>,
    speeds: Mutex<Option<LocalSpeeds>>,
}

impl MeasuredSpeeds {
    pub fn new(data_dir: Option<&Path>) -> Self {
        Self { path: data_dir.map(|d| d.join(FILE)), speeds: Mutex::new(None) }
    }

    fn with<T>(&self, f: impl FnOnce(&mut LocalSpeeds) -> T) -> T {
        let mut guard = self.speeds.lock().unwrap();
        let speeds = guard.get_or_insert_with(|| {
            self.path
                .as_ref()
                .and_then(|p| std::fs::read(p).ok())
                .and_then(|b| serde_json::from_slice::<LocalSpeeds>(&b).ok())
                .filter(|s| s.format == FORMAT)
                .unwrap_or(LocalSpeeds { format: FORMAT, ..LocalSpeeds::default() })
        });
        f(speeds)
    }

    pub fn snapshot(&self) -> LocalSpeeds {
        self.with(|s| s.clone())
    }

    /// Record one reply: `predicted_n` tokens in `predicted_ms`, with the model to itself or not.
    /// `false` when the reply does not count.
    pub fn record(
        &self,
        file: &str,
        machine: &str,
        predicted_n: f64,
        predicted_ms: f64,
        alone: bool,
        now: u64,
    ) -> bool {
        if !alone || predicted_n < MIN_TOKENS || predicted_ms <= 0.0 {
            return false;
        }
        let tps = predicted_n / predicted_ms * 1000.0;
        self.save(|s| s.add(file, machine, tps, now));
        true
    }

    /// Record one reply's prefill: `prompt_n` new prompt tokens read in
    /// `prompt_ms`, with the model to itself or not. `false` when it does not count.
    pub fn record_prefill(
        &self,
        file: &str,
        machine: &str,
        prompt_n: f64,
        prompt_ms: f64,
        alone: bool,
        now: u64,
    ) -> bool {
        if !alone || prompt_n < MIN_PROMPT_TOKENS || !prompt_ms.is_finite() || prompt_ms <= 0.0 {
            return false;
        }
        let tps = prompt_n / prompt_ms * 1000.0;
        self.save(|s| s.add_prefill(file, machine, tps, now));
        true
    }

    /// Record one reply against the configuration it ran with. `false` when
    /// it does not count (shared the model, or too short to say anything).
    pub fn record_reply(
        &self,
        file: &str,
        machine: &str,
        config: &RunConfig,
        t: &ReplyTimings,
        alone: bool,
        now: u64,
    ) -> bool {
        if !alone || t.predicted_n < MIN_TOKENS || t.predicted_ms.is_nan() || t.predicted_ms <= 0.0 {
            return false;
        }
        self.save(|s| s.add_reply(file, machine, config, t, now));
        true
    }

    /// What a snapshot at `now` would carry, when one is due: a day since the
    /// last, and replies no snapshot has carried yet.
    pub fn snapshot_due(&self, machine: &str, now: u64, every_ms: u64, max: usize) -> Vec<(String, ConfigRecord)> {
        self.with(|s| {
            if now.saturating_sub(s.snapshot_at) < every_ms {
                return Vec::new();
            }
            s.unreported(machine, max)
        })
    }

    /// Mark `keys` as reported, and the snapshot as taken at `now`.
    pub fn mark_reported(&self, keys: &[String], now: u64) {
        self.save(|s| s.mark_reported(keys, now));
    }

    /// Record one picture or clip that took `ms`. `false` when it does not count.
    pub fn record_picture(&self, file: &str, machine: &str, ms: f64, now: u64) -> bool {
        if !ms.is_finite() || ms <= 0.0 {
            return false;
        }
        self.save(|s| s.add_picture(file, machine, ms / 1000.0, now));
        true
    }

    fn save(&self, change: impl FnOnce(&mut LocalSpeeds)) {
        let text = self.with(|s| {
            change(s);
            serde_json::to_string(s).ok()
        });
        if let (Some(p), Some(text)) = (&self.path, text) {
            // Best-effort: a sample that cannot be saved still counts until restart.
            let _ = nekko_js::fs::atomic_write(p, text.as_bytes(), Default::default());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_median_needs_three_replies_from_this_machine() {
        let mut s = LocalSpeeds::default();
        s.add("/m/Qwen3.5-4B-Q4_K_M.gguf", "M5|metal", 120.0, 1);
        s.add("D:\\models\\qwen3.5-4b-q4_k_m.gguf", "M5|metal", 130.0, 2);
        assert_eq!(s.speed("Qwen3.5-4B-Q4_K_M.gguf", "M5|metal"), None, "two replies");
        s.add("Qwen3.5-4B-Q4_K_M.gguf", "M5|metal", 10.0, 3);
        assert_eq!(
            s.speed("Qwen3.5-4B-Q4_K_M.gguf", "M5|metal"),
            Some(LocalSpeed { tokens_per_second: 120.0, samples: 3 })
        );
        assert_eq!(s.speed("Qwen3.5-4B-Q4_K_M.gguf", "RTX 4060|cuda"), None, "another machine");
        // A new GPU starts the record over.
        s.add("Qwen3.5-4B-Q4_K_M.gguf", "RTX 4060|cuda", 50.0, 4);
        assert_eq!(s.files["qwen3.5-4b-q4_k_m.gguf"].samples, vec![50.0]);
    }

    #[test]
    fn keeps_the_last_twenty() {
        let mut s = LocalSpeeds::default();
        for i in 0..25 {
            s.add("a.gguf", "x", i as f64, i);
        }
        assert_eq!(s.files["a.gguf"].samples.first(), Some(&5.0));
        assert_eq!(s.speed("a.gguf", "x").unwrap(), LocalSpeed { tokens_per_second: 14.5, samples: 20 });
    }

    #[test]
    fn only_long_replies_alone_on_the_model_count_and_they_are_saved() {
        let dir = std::env::temp_dir().join(format!("nekko-measured-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = MeasuredSpeeds::new(Some(&dir));
        assert!(!store.record("a.gguf", "x", 16.0, 100.0, true, 1), "too short");
        assert!(!store.record("a.gguf", "x", 64.0, 500.0, false, 1), "shared the model");
        assert!(store.record("a.gguf", "x", 64.0, 500.0, true, 1));
        let again = MeasuredSpeeds::new(Some(&dir));
        assert_eq!(again.snapshot().files["a.gguf"].samples, vec![128.0]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn prefill_counts_only_long_prompts_read_alone_and_keeps_its_own_median() {
        let dir = std::env::temp_dir().join(format!("nekko-measured-prefill-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // A file written before prefill was kept has no `prefill`.
        std::fs::write(dir.join(FILE), r#"{"format":1,"files":{}}"#).unwrap();
        let m = MeasuredSpeeds::new(Some(&dir));
        assert!(!m.record_prefill("/m/a.gguf", "x", 100.0, 10.0, true, 1), "a short or cached prompt");
        assert!(!m.record_prefill("/m/a.gguf", "x", 4096.0, 500.0, false, 1), "shared the model");
        for ms in [500.0, 400.0, 512.0] {
            assert!(m.record_prefill("/m/a.gguf", "x", 4096.0, ms, true, 1));
        }
        let again = MeasuredSpeeds::new(Some(&dir)).snapshot();
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(again.prefill_speed("A.gguf", "x"), Some(LocalSpeed { tokens_per_second: 8192.0, samples: 3 }));
        assert_eq!(again.prefill_speed("a.gguf", "y"), None, "another machine");
        assert_eq!(again.speed("a.gguf", "x"), None, "prefill is not decode");
    }

    fn timings(tps: f64) -> ReplyTimings {
        ReplyTimings {
            predicted_n: 100.0,
            predicted_ms: 100.0 / tps * 1000.0,
            prompt_n: 1000.0,
            prompt_ms: 250.0,
            cache_n: 7000.0,
            draft_n: 50.0,
            draft_accepted: 40.0,
        }
    }

    #[test]
    fn replies_are_kept_by_configuration_and_a_snapshot_carries_only_what_changed() {
        let dir = std::env::temp_dir().join(format!("nekko-measured-configs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let m = MeasuredSpeeds::new(Some(&dir));
        let plain = RunConfig {
            runtime: "llama".into(),
            drafter: "ngram".into(),
            context_tokens: Some(32768.0),
            ..RunConfig::default()
        };
        let mtp = RunConfig { drafter: "mtp".into(), ..plain.clone() };
        assert!(
            !m.record_reply("/m/A.gguf", "x", &plain, &ReplyTimings { predicted_n: 8.0, ..timings(50.0) }, true, 1),
            "too short"
        );
        assert!(!m.record_reply("/m/A.gguf", "x", &plain, &timings(50.0), false, 1), "shared the model");
        for tps in [50.0, 60.0, 55.0] {
            assert!(m.record_reply("/m/A.gguf", "x", &plain, &timings(tps), true, 2));
        }
        assert!(m.record_reply("/m/a.gguf", "x", &mtp, &timings(90.0), true, 3));
        let day = 24 * 3600 * 1000;
        // Two configurations of one file, the busier first.
        let due = m.snapshot_due("x", day, day, 20);
        assert_eq!(due.len(), 2);
        let (_, r) = &due[0];
        assert_eq!((r.replies, r.config.drafter.as_str(), r.file.as_str()), (3, "ngram", "a.gguf"));
        assert_eq!(median_of(&r.decode).map(f64::round), Some(55.0));
        assert_eq!((median_of(&r.prefill), median_of(&r.depth)), (Some(4000.0), Some(8000.0)));
        assert_eq!((r.drafted, r.accepted), (150.0, 120.0));
        m.mark_reported(&due.iter().map(|(k, _)| k.clone()).collect::<Vec<_>>(), day);
        // Not a day later: nothing. A day later, only the configuration with new replies.
        assert!(m.snapshot_due("x", day + 1, day, 20).is_empty());
        assert!(m.record_reply("/m/a.gguf", "x", &mtp, &timings(95.0), true, 4));
        let again = MeasuredSpeeds::new(Some(&dir)).snapshot_due("x", 2 * day, day, 20);
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(again.len(), 1);
        assert_eq!((again[0].1.config.drafter.as_str(), again[0].1.replies - again[0].1.reported), ("mtp", 1));
        // Another machine's records are not this one's.
        assert!(MeasuredSpeeds::new(None).snapshot_due("y", 2 * day, day, 20).is_empty());
    }

    #[test]
    fn quantiles_take_the_nearest_rank() {
        let v = [10.0, 20.0, 30.0, 40.0, 50.0];
        assert_eq!(
            (quantile_of(&v, 0.1), quantile_of(&v, 0.5), quantile_of(&v, 0.9)),
            (Some(10.0), Some(30.0), Some(50.0))
        );
        assert_eq!(quantile_of(&[], 0.5), None);
    }

    #[test]
    fn pictures_keep_their_own_median_in_seconds_and_old_files_still_load() {
        let dir = std::env::temp_dir().join(format!("nekko-measured-pictures-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // A file written before pictures were timed has no `pictures`.
        std::fs::write(dir.join(FILE), r#"{"format":1,"files":{}}"#).unwrap();
        let m = MeasuredSpeeds::new(Some(&dir));
        assert!(!m.record_picture("/m/z_image_turbo-Q4_K.gguf", "RTX 4060|vulkan", 0.0, 1));
        for ms in [31_000.0, 24_000.0] {
            assert!(m.record_picture("/m/z_image_turbo-Q4_K.gguf", "RTX 4060|vulkan", ms, 1));
        }
        assert_eq!(m.snapshot().picture_seconds("z_image_turbo-Q4_K.gguf", "RTX 4060|vulkan"), None);
        m.record_picture("/m/z_image_turbo-Q4_K.gguf", "RTX 4060|vulkan", 25_500.0, 2);
        let again = MeasuredSpeeds::new(Some(&dir)).snapshot();
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(
            again.picture_seconds("Z_Image_Turbo-Q4_K.gguf", "RTX 4060|vulkan"),
            Some(LocalSeconds { seconds: 25.5, samples: 3 })
        );
        // Another card's pictures say nothing about this one, and a picture is not a reply.
        assert_eq!(again.picture_seconds("z_image_turbo-Q4_K.gguf", "RTX 5090|cuda"), None);
        assert_eq!(again.speed("z_image_turbo-Q4_K.gguf", "RTX 4060|vulkan"), None);
    }
}
