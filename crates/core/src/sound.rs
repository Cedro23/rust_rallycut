//! Finds whistles in the sound: long, steady, high tones that stand out.
use crate::{ffmpeg, project::Source};
use rustfft::{num_complex::Complex, FftPlanner};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

const HZ: usize = 16000;
const WINDOW: usize = 512;
const HOP: usize = 160;
/// Seconds per stored piece.
const PIECE: f64 = 300.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Whistle {
    pub from: f64,
    pub to: f64,
    /// Pitch in Hz.
    pub pitch: f32,
    /// Loudness in dB, higher is louder.
    pub level: f32,
}

fn percentile(v: &mut [f32], p: f64) -> f32 {
    v.sort_by(f32::total_cmp);
    v[((v.len() - 1) as f64 * p).round() as usize]
}

/// `samples` at 16 kHz, between -1 and 1. Times count from the first sample.
pub fn whistles(samples: &[f32]) -> Vec<Whistle> {
    let fft = FftPlanner::new().plan_fft_forward(WINDOW);
    let window: Vec<f32> = (0..WINDOW).map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / WINDOW as f32).cos()).collect();
    let sum: f32 = window.iter().sum();
    let bins = (2000 * WINDOW / HZ + 1)..(5000 * WINDOW / HZ);
    let mut tones = Vec::new(); // pitch, level, clear
    let mut buf = vec![Complex::default(); WINDOW];
    let mut levels = vec![0f32; bins.len()];
    for part in samples.windows(WINDOW).step_by(HOP) {
        for ((b, s), w) in buf.iter_mut().zip(part).zip(&window) {
            *b = Complex::new(s * w / sum, 0.0);
        }
        fft.process(&mut buf);
        for (l, c) in levels.iter_mut().zip(&buf[bins.clone()]) {
            *l = 10.0 * (c.norm_sqr() + 1e-12).log10();
        }
        let (best, peak) = levels.iter().copied().enumerate().fold((0, f32::MIN), |a, (i, v)| if v > a.1 { (i, v) } else { a });
        let typical = percentile(&mut levels, 0.5);
        tones.push(((bins.start + best) as f32 * HZ as f32 / WINDOW as f32, peak, peak - typical > 20.0 && peak > -75.0));
    }
    // Single frames that differ from their surroundings don't count.
    let clear: Vec<bool> = (0..tones.len())
        .map(|i| tones[i.saturating_sub(2)..(i + 3).min(tones.len())].iter().filter(|t| t.2).count() >= 3)
        .collect();
    let time = |i: usize| (i * HOP + WINDOW / 2) as f64 / HZ as f64;
    let mut out = Vec::new();
    let mut i = 0;
    while i < clear.len() {
        if !clear[i] {
            i += 1;
            continue;
        }
        let mut j = i;
        while let Some(next) = (j + 1..(j + 7).min(clear.len())).find(|k| clear[*k]) {
            j = next;
        }
        let part: Vec<_> = (i..=j).filter(|k| clear[*k]).map(|k| tones[k]).collect();
        let mut pitch: Vec<f32> = part.iter().map(|t| t.0).collect();
        let steady = percentile(&mut pitch, 0.8) - percentile(&mut pitch, 0.2) < 350.0;
        if steady && time(j) - time(i) >= 0.12 {
            let mut level: Vec<f32> = part.iter().map(|t| t.1).collect();
            out.push(Whistle { from: time(i), to: time(j), pitch: percentile(&mut pitch, 0.5), level: percentile(&mut level, 0.8) });
        }
        i = j + 1;
    }
    out
}

fn path(preview: &Path, i: usize) -> PathBuf {
    preview.with_extension("sound").join(format!("{i:05}.json"))
}

pub fn pieces(s: &Source, from: f64, to: f64) -> std::ops::Range<usize> {
    let last = (s.duration / PIECE).ceil() as usize;
    ((from / PIECE).max(0.0) as usize).min(last)..((to / PIECE).ceil().max(0.0) as usize).min(last)
}

/// Whistles of a piece. Times count from the start of the file.
pub fn load(preview: &Path, i: usize) -> Option<Vec<Whistle>> {
    serde_json::from_slice(&fs::read(path(preview, i)).ok()?).ok()
}

pub fn process(s: &Source, preview: &Path, i: usize, cancel: &AtomicBool) -> Result<(), String> {
    let start = i as f64 * PIECE;
    let mut samples = Vec::new();
    if s.has_audio {
        let args = [
            "-ss", &format!("{start:.3}"), "-t", &format!("{PIECE:.3}"), "-i", &preview.to_string_lossy(),
            "-vn", "-ac", "1", "-ar", &HZ.to_string(), "-f", "s16le", "-",
        ].map(String::from);
        ffmpeg::read_frames(&args, HZ * 2, &mut |b| {
            if cancel.load(Ordering::Relaxed) {
                return Err(ffmpeg::CANCELLED.into());
            }
            samples.extend(b.chunks_exact(2).map(|v| i16::from_le_bytes([v[0], v[1]]) as f32 / 32768.0));
            Ok(())
        })?;
    }
    let mut found = whistles(&samples);
    for w in &mut found {
        w.from += start;
        w.to += start;
    }
    let out = path(preview, i);
    fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
    let part = out.with_extension("part");
    fs::write(&part, serde_json::to_vec(&found).unwrap()).and_then(|_| fs::rename(&part, &out)).map_err(|e| format!("Can't save the results: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_whistle_is_found_among_noise() {
        let mut seed = 1u32;
        let mut samples: Vec<f32> = (0..HZ * 4).map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 16) as f32 / 65536.0 * 0.02 - 0.01
        }).collect();
        for i in HZ..HZ * 2 {
            samples[i] += 0.2 * (std::f32::consts::TAU * 2900.0 * i as f32 / HZ as f32).sin();
        }
        let w = whistles(&samples);
        assert_eq!(w.len(), 1, "{w:?}");
        assert!((w[0].from - 1.0).abs() < 0.05 && (w[0].to - 2.0).abs() < 0.05 && (w[0].pitch - 2900.0).abs() < 40.0, "{w:?}");
    }
}
