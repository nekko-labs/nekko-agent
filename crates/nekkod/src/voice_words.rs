//! Word times for Transcribe, and the ums and uhs Edit cuts with them.
//!
//! Whisper (the speech model Transcribe writes its text with) gives times for
//! a stretch of speech, not for its words, and it leaves "um" and "uh" out of
//! what it writes. So the words are timed by a second, small model that does
//! give the time of every word it hears and writes the filler sounds down: the
//! English NeMo Conformer CTC (`sherpa-onnx-nemo-ctc-en-conformer-small`, CC BY
//! 4.0), run on each stretch of speech Whisper read. Whisper's own words are
//! then lined up with the ones the timing model heard:
//!
//! * a word both heard takes the timing model's time (its end is refined from
//!   the sound itself, where the voice falls quiet);
//! * a filler only the timing model heard is added, marked `filler`;
//! * a word only Whisper wrote is spread between its neighbours in proportion
//!   to its letters and marked `approx`. This is also all a language other than
//!   English gets, since the timing model is English only.
//!
//! Edit cuts only fillers whose time was heard (never `approx`), and only in a
//! stretch where the two models agree on at least half the words, so speech in
//! another language is not mistaken for ums.

use crate::voice_transcribe::{Kit, Options, Segment, run_lines};
use crate::voice_turns::Pcm;
use serde_json::Value;
use std::path::Path;

/// One word with its time in seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Word {
    pub start: f64,
    pub end: f64,
    pub text: String,
    /// An "um", "uh" or the like.
    pub filler: bool,
    /// Spread between its neighbours rather than heard: not precise enough to cut.
    pub approx: bool,
}

const FILLERS: &[&str] =
    &["um", "umm", "uhm", "uh", "uhh", "er", "err", "erm", "ah", "ahh", "hmm", "hm", "mm", "mmm", "eh"];

/// The word as compared: lower case letters, digits and apostrophes only.
pub fn key(word: &str) -> String {
    word.chars().filter(|c| c.is_alphanumeric() || *c == '\'').flat_map(char::to_lowercase).collect()
}

pub fn is_filler(word: &str) -> bool {
    FILLERS.contains(&key(word).as_str())
}

fn distance(a: &[char], b: &[char]) -> usize {
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cur = row[j + 1];
            row[j + 1] = (prev + usize::from(ca != cb)).min(row[j] + 1).min(cur + 1);
            prev = cur;
        }
    }
    row[b.len()]
}

/// Whether two models' spellings are the same word: equal, both fillers, or
/// one letter apart in a word of four or more.
fn same(a: &str, b: &str) -> bool {
    if a == b {
        return !a.is_empty();
    }
    if FILLERS.contains(&a) && FILLERS.contains(&b) {
        return true;
    }
    let (ca, cb): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    ca.len() >= 4 && cb.len() >= 4 && distance(&ca, &cb) <= 1
}

// ------------------------------------------------------------ heard words

/// The words in one run of the timing model: its JSON has `tokens` (a word
/// starts at a token that begins with a space) and `timestamps` (when each
/// token was said), relative to the audio it was given. `offset` moves them
/// onto the recording's clock. Ends are provisional (the next word's start).
pub fn parse_heard(json: &Value, offset: f64) -> Vec<Word> {
    let tokens = json.get("tokens").and_then(Value::as_array);
    let times = json.get("timestamps").and_then(Value::as_array);
    let (Some(tokens), Some(times)) = (tokens, times) else { return Vec::new() };
    let mut words: Vec<Word> = Vec::new();
    for (tok, t) in tokens.iter().zip(times) {
        let (Some(tok), Some(t)) = (tok.as_str(), t.as_f64()) else { continue };
        let t = t + offset;
        if tok.starts_with(' ') || words.is_empty() {
            words.push(Word { start: t, end: t, text: tok.trim().to_string(), filler: false, approx: false });
        } else if let Some(w) = words.last_mut() {
            w.text.push_str(tok);
        }
    }
    words.retain(|w| !key(&w.text).is_empty());
    for w in &mut words {
        w.filler = is_filler(&w.text);
    }
    let starts: Vec<f64> = words.iter().skip(1).map(|w| w.start).collect();
    for (i, w) in words.iter_mut().enumerate() {
        w.end = starts.get(i).copied().unwrap_or(w.start + 0.4);
    }
    words
}

/// Pull each word's end back to where the voice falls quiet, so a word before a
/// pause does not claim the pause. `pcm` is mono and starts at `origin` seconds.
pub fn fit_ends(words: &mut [Word], pcm: &Pcm, origin: f64) {
    let rate = f64::from(pcm.rate.max(1));
    let window = (rate * 0.01) as usize;
    if window == 0 {
        return;
    }
    let at = |t: f64| (((t - origin) * rate).max(0.0) as usize).min(pcm.samples.len());
    for w in words.iter_mut() {
        let (from, to) = (at(w.start), at(w.end));
        if to <= from + window {
            continue;
        }
        let rms: Vec<f64> = pcm.samples[from..to]
            .chunks(window)
            .map(|c| (c.iter().map(|&s| f64::from(s).powi(2)).sum::<f64>() / c.len() as f64).sqrt())
            .collect();
        let peak = rms.iter().copied().fold(0.0, f64::max);
        let floor = (peak * 0.15).max(150.0);
        if let Some(last) = rms.iter().rposition(|&r| r >= floor) {
            let quiet_from = w.start + (last + 1) as f64 * 0.01 + 0.02;
            // Speech that runs on into the next word keeps the whole span.
            if last + 2 < rms.len() {
                w.end = quiet_from.min(w.end).max(w.start + 0.04);
            }
        }
    }
}

// ------------------------------------------------------------- alignment

/// Whisper's words for the stretch `[start, end]`, timed by what the timing
/// model `heard` there. See the module comment for the rules.
pub fn align(start: f64, end: f64, text: &str, heard: &[Word]) -> Vec<Word> {
    let written: Vec<&str> = text.split_whitespace().collect();
    let wk: Vec<String> = written.iter().map(|w| key(w)).collect();
    let hk: Vec<String> = heard.iter().map(|w| key(&w.text)).collect();
    let (n, m) = (written.len(), heard.len());
    // Longest common subsequence under `same`.
    let mut table = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            table[i][j] = if !wk[i].is_empty() && same(&wk[i], &hk[j]) {
                table[i + 1][j + 1] + 1
            } else {
                table[i + 1][j].max(table[i][j + 1])
            };
        }
    }
    let agree = table[0][0] as usize;
    // Both models must agree on at least half of Whisper's words before the
    // timing model is trusted for this stretch (it is English only).
    let trusted = n > 0 && agree * 2 >= n;
    enum Slot {
        Heard(Word),
        Missing(usize),
    }
    let mut out: Vec<Slot> = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n || j < m {
        if i < n && j < m && !wk[i].is_empty() && same(&wk[i], &hk[j]) && table[i][j] == table[i + 1][j + 1] + 1 {
            let h = &heard[j];
            out.push(Slot::Heard(Word {
                start: h.start,
                end: h.end,
                text: written[i].to_string(),
                filler: is_filler(written[i]) || h.filler,
                approx: false,
            }));
            i += 1;
            j += 1;
        } else if j < m && (i >= n || table[i][j + 1] >= table[i + 1][j]) {
            // Heard, not written: kept only when it is a filler.
            if trusted && heard[j].filler {
                out.push(Slot::Heard(heard[j].clone()));
            }
            j += 1;
        } else {
            out.push(Slot::Missing(i));
            i += 1;
        }
    }
    // Written words nobody heard: spread over the room between their neighbours.
    let mut result: Vec<Word> = Vec::with_capacity(out.len());
    let mut idx = 0;
    while idx < out.len() {
        if let Slot::Heard(w) = &out[idx] {
            result.push(w.clone());
            idx += 1;
            continue;
        }
        let run_end = (idx..out.len()).find(|&k| matches!(out[k], Slot::Heard(_))).unwrap_or(out.len());
        let lo = result.last().map_or(start, |w| w.end).max(start);
        let hi = out[run_end..]
            .iter()
            .find_map(|s| if let Slot::Heard(w) = s { Some(w.start) } else { None })
            .unwrap_or(end)
            .max(lo);
        let words: Vec<&str> = out[idx..run_end]
            .iter()
            .filter_map(|s| if let Slot::Missing(k) = s { Some(written[*k]) } else { None })
            .collect();
        let weight: f64 = words.iter().map(|w| w.chars().count().max(1) as f64 + 1.0).sum();
        let mut at = lo;
        for w in words {
            let span = (hi - lo) * (w.chars().count().max(1) as f64 + 1.0) / weight;
            result.push(Word { start: at, end: at + span, text: w.to_string(), filler: is_filler(w), approx: true });
            at += span;
        }
        idx = run_end;
    }
    result
}

// ---------------------------------------------------------------- running

/// Stretches the timing model reads in one run.
const BATCH: usize = 16;
/// Sound kept either side of a stretch, so a word on its edge is whole.
const MARGIN: f64 = 0.15;

fn slice(pcm: &Pcm, from: f64, to: f64) -> Pcm {
    let rate = f64::from(pcm.rate);
    let a = ((from.max(0.0)) * rate) as usize;
    let b = ((to * rate) as usize).min(pcm.samples.len());
    Pcm { rate: pcm.rate, channels: 1, samples: pcm.samples[a.min(b)..b].to_vec() }
}

/// `sherpa-onnx-offline` arguments for the timing model on `wavs`.
pub fn timing_args(model: &Path, tokens: &Path, threads: usize, wavs: &[String]) -> Vec<String> {
    let mut a = vec![
        format!("--nemo-ctc-model={}", model.to_string_lossy()),
        format!("--tokens={}", tokens.to_string_lossy()),
        format!("--num-threads={threads}"),
    ];
    a.extend(wavs.iter().cloned());
    a
}

/// Time the words of every stretch of speech in `wav`. Never fails: when the
/// timing model is missing or errors, every word is spread (`approx`).
pub async fn time_words(
    kit: &Kit,
    wav: &Path,
    segments: &[Segment],
    opts: &Options,
    on_status: &(dyn Fn(String) + Send + Sync),
) -> Vec<Word> {
    let english = opts.language.as_deref().is_none_or(|l| l == "en");
    let bytes = wav.to_path_buf();
    let pcm = tokio::task::spawn_blocking(move || {
        std::fs::read(bytes).map_err(|e| e.to_string()).and_then(|b| crate::voice_turns::read_wav(&b))
    })
    .await
    .ok()
    .and_then(Result::ok);
    let mut heard: Vec<Vec<Word>> = vec![Vec::new(); segments.len()];
    if let (Some(timing), Some(pcm), true) = (&kit.timing, &pcm, english)
        && let Ok(dir) = tempfile::tempdir()
    {
        {
            for (b, batch) in segments.chunks(BATCH).enumerate() {
                on_status(format!("Timing the words… {} of {}", (b * BATCH).min(segments.len()), segments.len()));
                let mut files = Vec::new();
                let mut origins = Vec::new();
                for (k, s) in batch.iter().enumerate() {
                    let from = (s.start - MARGIN).max(0.0);
                    let path = dir.path().join(format!("w{}.wav", b * BATCH + k));
                    if std::fs::write(&path, crate::voice_turns::write_wav(&slice(pcm, from, s.end + MARGIN))).is_ok() {
                        files.push(path.to_string_lossy().into_owned());
                        origins.push(from);
                    }
                }
                if files.len() != batch.len() {
                    continue;
                }
                let mut results: Vec<Value> = Vec::new();
                let threads = std::thread::available_parallelism().map(|n| n.get().clamp(2, 8)).unwrap_or(4);
                let ran =
                    run_lines(&timing.offline, &timing_args(&timing.model, &timing.tokens, threads, &files), |line| {
                        if line.starts_with('{')
                            && let Ok(v) = serde_json::from_str::<Value>(line)
                        {
                            results.push(v);
                        }
                    })
                    .await;
                if ran.is_err() || results.len() != batch.len() {
                    continue;
                }
                for (k, (json, from)) in results.iter().zip(&origins).enumerate() {
                    let mut words = parse_heard(json, *from);
                    let part = slice(pcm, *from, batch[k].end + MARGIN);
                    fit_ends(&mut words, &part, *from);
                    heard[b * BATCH + k] = words;
                }
            }
        }
    }
    let mut all = Vec::new();
    for (s, h) in segments.iter().zip(&heard) {
        all.extend(align(s.start, s.end, &s.text, h));
    }
    all
}

// ------------------------------------------------------------------ cuts

/// How much either side of a filler goes with it.
const PAD: f64 = 0.03;
/// A filler shorter than this in all is not cut (the model's blip, not a sound).
const SHORTEST: f64 = 0.1;
/// How far a cut edge may move to land where the sound is quiet.
const SNAP: f64 = 0.01;

/// Seconds to cut for each filler heard in `words` (sorted by time): the word
/// with a little padding, never into its neighbours, edges moved to a quiet
/// sample when `pcm` is given, overlapping or touching ranges merged.
#[cfg(test)]
pub fn filler_cuts(words: &[Word], pcm: Option<&Pcm>) -> Vec<(f64, f64)> {
    filler_cuts_counted(words, pcm).0
}

/// `filler_cuts`, and how many fillers they remove.
pub fn filler_cuts_counted(words: &[Word], pcm: Option<&Pcm>) -> (Vec<(f64, f64)>, usize) {
    let mut cuts: Vec<(f64, f64)> = Vec::new();
    let mut count = 0;
    for (i, w) in words.iter().enumerate() {
        if !w.filler || w.approx {
            continue;
        }
        let lo = i.checked_sub(1).map_or(0.0, |p| words[p].end.min(w.start));
        let hi = words.get(i + 1).map_or(f64::MAX, |n| n.start.max(w.end));
        let (mut a, mut b) = ((w.start - PAD).max(lo), (w.end + PAD).min(hi));
        if let Some(pcm) = pcm {
            a = quiet_near(pcm, a, lo, a + SNAP);
            b = quiet_near(pcm, b, b - SNAP, hi);
        }
        if b - a >= SHORTEST {
            cuts.push((a, b));
            count += 1;
        }
    }
    (merge(cuts, 0.05), count)
}

/// Sorted ranges with those closer than `gap` joined.
pub fn merge(mut cuts: Vec<(f64, f64)>, gap: f64) -> Vec<(f64, f64)> {
    cuts.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut out: Vec<(f64, f64)> = Vec::new();
    for c in cuts {
        match out.last_mut() {
            Some(last) if c.0 <= last.1 + gap => last.1 = last.1.max(c.1),
            _ => out.push(c),
        }
    }
    out
}

/// The time within ±`SNAP` of `t` (and within `[min, max]`) where the sound is
/// closest to zero, so a join there does not click.
fn quiet_near(pcm: &Pcm, t: f64, min: f64, max: f64) -> f64 {
    let rate = f64::from(pcm.rate.max(1));
    let from = (((t - SNAP).max(min)) * rate).max(0.0) as usize;
    let to = (((t + SNAP).min(max)) * rate) as usize;
    let to = to.min(pcm.samples.len());
    if from >= to {
        return t;
    }
    let best = (from..to).min_by_key(|&i| {
        let near = |k: usize| pcm.samples.get(k).map_or(0, |s| i32::from(*s).abs());
        near(i) * 2 + near(i + 1) + near(i.saturating_sub(1))
    });
    best.map_or(t, |i| i as f64 / rate)
}

/// Round cut edges onto a picture's frame grid, so a video's picture and sound
/// lose exactly the same time. Cuts that collapse are dropped.
pub fn on_frames(cuts: &[(f64, f64)], fps: f64) -> Vec<(f64, f64)> {
    if fps <= 0.0 {
        return cuts.to_vec();
    }
    let snap = |t: f64| (t * fps).round() / fps;
    merge(cuts.iter().map(|&(a, b)| (snap(a), snap(b))).filter(|(a, b)| b > a).collect(), 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn heard(items: &[(&str, f64)]) -> Vec<Word> {
        let json = json!({
            "tokens": items.iter().map(|(t, _)| format!(" {t}")).collect::<Vec<_>>(),
            "timestamps": items.iter().map(|(_, t)| *t).collect::<Vec<_>>(),
        });
        parse_heard(&json, 0.0)
    }

    #[test]
    fn the_timing_models_tokens_become_words_with_the_time_of_their_first_piece() {
        let v = json!({ "tokens": [" so", " um", " t", "est"], "timestamps": [0.12, 0.64, 1.2, 1.4] });
        let w = parse_heard(&v, 10.0);
        assert_eq!(w.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(), ["so", "um", "test"]);
        assert_eq!((w[0].start, w[1].start, w[2].start), (10.12, 10.64, 11.2));
        assert!(!w[0].filler && w[1].filler);
        assert_eq!(w[0].end, w[1].start, "an end waits for the sound to refine it");
        assert!(parse_heard(&json!({}), 0.0).is_empty());
    }

    #[test]
    fn fillers_are_the_vocalized_ones_only() {
        for w in ["um", "Uh,", "erm", "Hmm", "ah", "er"] {
            assert!(is_filler(w), "{w}");
        }
        for w in ["like", "you", "know", "so", "umbrella", "a"] {
            assert!(!is_filler(w), "{w}");
        }
    }

    #[test]
    fn a_word_both_models_heard_takes_the_heard_time_and_a_heard_filler_is_added() {
        let h =
            heard(&[("so", 0.12), ("um", 0.64), ("this", 1.16), ("is", 1.4), ("ah", 1.88), ("a", 2.36), ("test", 2.5)]);
        let w = align(0.1, 3.0, "So, this is a test.", &h);
        let texts: Vec<&str> = w.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(texts, ["So,", "um", "this", "is", "ah", "a", "test."]);
        let fillers: Vec<&str> = w.iter().filter(|w| w.filler).map(|w| w.text.as_str()).collect();
        assert_eq!(fillers, ["um", "ah"]);
        assert!(w.iter().all(|w| !w.approx));
        assert_eq!(w[2].start, 1.16);
    }

    #[test]
    fn a_word_only_whisper_wrote_is_spread_between_its_neighbours() {
        let mut h = heard(&[("hello", 1.0), ("world", 3.0)]);
        h[0].end = 1.4;
        let w = align(0.0, 4.0, "hello big strong world", &h);
        let mid: Vec<&Word> = w.iter().filter(|w| w.approx).collect();
        assert_eq!(mid.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(), ["big", "strong"]);
        assert!(mid[0].start >= w[0].end && mid[1].end <= 3.0 + 1e-9);
        assert!((mid[0].end - mid[1].start).abs() < 1e-9, "they follow each other");
        assert!(mid[1].end - mid[1].start > mid[0].end - mid[0].start, "longer word, more room");
    }

    #[test]
    fn with_nothing_heard_every_word_is_spread_over_the_stretch() {
        let w = align(2.0, 6.0, "one two three four", &[]);
        assert_eq!(w.len(), 4);
        assert!(w.iter().all(|w| w.approx));
        assert_eq!(w[0].start, 2.0);
        assert!((w[3].end - 6.0).abs() < 1e-9);
        assert!(w.windows(2).all(|p| (p[0].end - p[1].start).abs() < 1e-9));
        assert!(align(0.0, 1.0, "", &[]).is_empty());
    }

    #[test]
    fn a_stretch_the_models_disagree_on_gets_no_added_fillers() {
        // The timing model is English only: other speech gives it noise that can look like "ah".
        let h = heard(&[("ah", 0.5), ("eh", 1.0), ("mm", 1.5)]);
        let w = align(0.0, 3.0, "Guten Tag meine Damen und Herren", &h);
        assert_eq!(w.len(), 6);
        assert!(w.iter().all(|w| w.approx && !w.filler));
    }

    #[test]
    fn a_one_letter_misspelling_still_lines_up() {
        let h = heard(&[("the", 0.0), ("quik", 0.5), ("fox", 1.0)]);
        let w = align(0.0, 2.0, "the quick fox", &h);
        assert!(w.iter().all(|w| !w.approx), "{w:?}");
        assert_eq!(w[1].start, 0.5);
    }

    fn tone(rate: u32, spans: &[(f64, f64)], total: f64) -> Pcm {
        let n = (total * f64::from(rate)) as usize;
        let samples = (0..n)
            .map(|i| {
                let t = i as f64 / f64::from(rate);
                if spans.iter().any(|(a, b)| t >= *a && t < *b) {
                    ((t * 220.0 * std::f64::consts::TAU).sin() * 8000.0) as i16
                } else {
                    0
                }
            })
            .collect();
        Pcm { rate, channels: 1, samples }
    }

    #[test]
    fn a_word_before_a_pause_ends_where_the_voice_does() {
        let pcm = tone(16_000, &[(0.0, 0.3), (1.0, 1.3)], 1.6);
        let mut w = vec![
            Word { start: 0.0, end: 1.0, text: "um".into(), filler: true, approx: false },
            Word { start: 1.0, end: 1.4, text: "so".into(), filler: false, approx: false },
        ];
        fit_ends(&mut w, &pcm, 0.0);
        assert!((w[0].end - 0.33).abs() < 0.06, "{}", w[0].end);
        assert!(w[0].end < 0.5);
        assert!(w[1].end < 1.4 && w[1].end > 1.25, "{}", w[1].end);
        // Speech that runs on into the next word keeps its whole span.
        let pcm = tone(16_000, &[(0.0, 1.0)], 1.0);
        let mut run = vec![Word { start: 0.0, end: 1.0, text: "a".into(), filler: false, approx: false }];
        fit_ends(&mut run, &pcm, 0.0);
        assert_eq!(run[0].end, 1.0);
    }

    fn w(start: f64, end: f64, text: &str) -> Word {
        Word { start, end, text: text.into(), filler: is_filler(text), approx: false }
    }

    #[test]
    fn each_filler_becomes_a_padded_cut_that_stays_off_its_neighbours() {
        let words = [w(0.0, 0.4, "so"), w(0.6, 0.9, "um"), w(1.5, 1.8, "this"), w(2.0, 2.2, "uh"), w(2.21, 2.5, "is")];
        let cuts = filler_cuts(&words, None);
        assert_eq!(cuts.len(), 2);
        assert!((cuts[0].0 - 0.57).abs() < 1e-9 && (cuts[0].1 - 0.93).abs() < 1e-9, "{cuts:?}");
        // "uh" is nearly touching "is": the pad stops at the neighbour.
        assert!((cuts[1].0 - 1.97).abs() < 1e-9 && (cuts[1].1 - 2.21).abs() < 1e-9, "{cuts:?}");
    }

    #[test]
    fn a_guessed_filler_a_blip_and_non_fillers_are_not_cut() {
        let guessed = Word { approx: true, ..w(1.0, 1.4, "um") };
        let blip = w(3.0, 3.01, "uh");
        let words = [guessed, w(2.0, 2.4, "like"), blip];
        // The blip padded is still under the shortest cut only without its pads: it is 0.07 s.
        assert!(filler_cuts(&words, None).is_empty());
    }

    #[test]
    fn neighbouring_fillers_and_overlapping_ranges_merge() {
        assert_eq!(merge(vec![(2.0, 3.0), (0.0, 1.0), (0.98, 1.5), (1.52, 1.7)], 0.05), vec![(0.0, 1.7), (2.0, 3.0)]);
        let words = [w(1.0, 1.3, "um"), w(1.31, 1.6, "uh"), w(3.0, 3.2, "dog")];
        assert_eq!(filler_cuts(&words, None).len(), 1);
    }

    #[test]
    fn cut_edges_move_to_the_quietest_sample_nearby() {
        // Loud everywhere except one dip at 0.505 s.
        let rate = 16_000u32;
        let mut pcm = tone(rate, &[(0.0, 1.0)], 1.0);
        let dip = (0.505 * f64::from(rate)) as usize;
        for s in &mut pcm.samples[dip - 2..dip + 3] {
            *s = 0;
        }
        let words = [w(0.0, 0.1, "so"), w(0.54, 0.7, "um"), w(0.9, 1.0, "ok")];
        let cuts = filler_cuts(&words, Some(&pcm));
        assert!((cuts[0].0 - 0.505).abs() < 0.002, "{cuts:?}");
    }

    #[test]
    fn a_picture_loses_whole_frames_exactly_as_the_sound_does() {
        let cuts = on_frames(&[(1.012, 1.49), (3.0, 3.001)], 25.0);
        assert_eq!(cuts, vec![(1.0, 1.48)]);
        assert_eq!(on_frames(&[(1.0, 2.0)], 0.0), vec![(1.0, 2.0)]);
    }

    #[test]
    fn the_timing_run_names_its_model_and_files() {
        let a = timing_args(Path::new("/m/model.int8.onnx"), Path::new("/m/tokens.txt"), 4, &["/t/a.wav".into()]);
        assert_eq!(a[0], "--nemo-ctc-model=/m/model.int8.onnx");
        assert_eq!(a[2], "--num-threads=4");
        assert_eq!(a.last().unwrap(), "/t/a.wav");
    }
}
