//! Finds out when an extra camera was recording, by comparing its sound with the
//! main camera's. Both hear the same whistles, hits and shouts, however different
//! their microphones are.
use crate::{
    ffmpeg,
    project::{Link, Source},
};
use rustfft::{num_complex::Complex, FftPlanner};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

const HZ: usize = 8000;
const WINDOW: usize = 256;
/// Steps a second in which the sound is compared.
const RATE: usize = 100;
const HOP: usize = HZ / RATE;
/// The main sound is matched in stretches this long: two clocks run apart a
/// little, which would blur the match over a whole day.
const STRETCH: usize = 240 * RATE;
const SHORTEST: usize = 20 * RATE;
/// How far a match has to stand out from chance. Chance alone reaches 5 to 6.
const CLEAR: f64 = 8.0;

/// When something begins to sound, for four ranges of pitch: how much louder
/// it got, compared with the seconds around it.
#[derive(Default)]
pub struct Listener {
    rest: Vec<f32>,
    last: Option<[f32; 4]>,
    raw: Vec<f32>,
}
impl Listener {
    pub fn hear(&mut self, samples: impl Iterator<Item = f32>) {
        self.rest.extend(samples);
        let fft = FftPlanner::new().plan_fft_forward(WINDOW);
        let mut at = 0;
        while at + WINDOW <= self.rest.len() {
            let mut b: Vec<Complex<f32>> = self.rest[at..at + WINDOW].iter().enumerate()
                .map(|(i, s)| Complex::new(s * (0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / WINDOW as f32).cos()), 0.0))
                .collect();
            fft.process(&mut b);
            // 300 to 700, 1400, 2500 and 3900 Hz.
            let level = [(10, 22), (22, 45), (45, 80), (80, 125)].map(|(lo, hi)| (b[lo..hi].iter().map(|c| c.norm_sqr()).sum::<f32>() / (hi - lo) as f32 + 1e-6).ln());
            let rise = self.last.map_or(0.0, |l| level.iter().zip(l).map(|(a, b)| (a - b).max(0.0)).sum());
            self.raw.push(rise);
            self.last = Some(level);
            at += HOP;
        }
        self.rest.drain(..at);
    }
    pub fn finish(self) -> Vec<f32> {
        // Each moment against the two seconds around it, without letting single bangs take over.
        let n = self.raw.len();
        let mut sum = vec![[0f64; 2]; n + 1];
        for (i, v) in self.raw.iter().enumerate() {
            let v = *v as f64;
            sum[i + 1] = [sum[i][0] + v, sum[i][1] + v * v];
        }
        (0..n).map(|i| {
            let (a, b) = (i.saturating_sub(RATE), (i + RATE).min(n));
            let k = (b - a) as f64;
            let mean = (sum[b][0] - sum[a][0]) / k;
            let spread = ((sum[b][1] - sum[a][1]) / k - mean * mean).max(1e-6).sqrt();
            ((self.raw[i] as f64 - mean) / spread).clamp(-3.0, 4.0) as f32
        }).collect()
    }
}

fn listen(preview: &PathBuf, cancel: &AtomicBool) -> Result<Vec<f32>, String> {
    let args = ["-i", &preview.to_string_lossy(), "-vn", "-ac", "1", "-ar", &HZ.to_string(), "-f", "s16le", "-"].map(String::from);
    let mut l = Listener::default();
    ffmpeg::read_frames(&args, HZ * 20, &mut |b| {
        if cancel.load(Ordering::Relaxed) {
            return Err(ffmpeg::CANCELLED.into());
        }
        l.hear(b.chunks_exact(2).map(|v| i16::from_le_bytes([v[0], v[1]]) as f32 / 32768.0));
        Ok(())
    })?;
    Ok(l.finish())
}

/// Where in `long` a piece fits best: its position (which can be outside), and how clearly.
fn place(piece: &[f32], long: &[f32]) -> Option<(f64, f64)> {
    let size = (piece.len() + long.len()).next_power_of_two();
    let mut plan = FftPlanner::new();
    let fft = plan.plan_fft_forward(size);
    let padded = |v: &[f32]| {
        let mut b: Vec<Complex<f32>> = v.iter().map(|x| Complex::new(*x, 0.0)).collect();
        b.resize(size, Complex::default());
        fft.process(&mut b);
        b
    };
    let (a, mut b) = (padded(piece), padded(long));
    b.iter_mut().zip(&a).for_each(|(b, a)| *b *= a.conj());
    plan.plan_fft_inverse(size).process(&mut b);
    // What both have in common, for the length they overlap.
    let value = |lag: i64| -> Option<f64> {
        let overlap = (piece.len() as i64 + lag.min(0)).min(long.len() as i64 - lag.max(0));
        (overlap >= SHORTEST as i64).then(|| b[lag.rem_euclid(size as i64) as usize].re as f64 / size as f64 / (overlap as f64).sqrt())
    };
    let lags = -(piece.len() as i64)..long.len() as i64;
    let all: Vec<(i64, f64)> = lags.filter_map(|l| Some((l, value(l)?))).collect();
    let (lag, top) = all.iter().copied().max_by(|a, b| a.1.total_cmp(&b.1))?;
    let chance = (all.iter().map(|(_, v)| v * v).sum::<f64>() / all.len() as f64).sqrt().max(1e-9);
    // Between two steps.
    let (l, r) = (value(lag - 1).unwrap_or(0.0), value(lag + 1).unwrap_or(0.0));
    let bend = l - 2.0 * top + r;
    let part = if bend.abs() < 1e-9 { 0.0 } else { (0.5 * (l - r) / bend).clamp(-0.5, 0.5) };
    Some((lag as f64 + part, top / chance))
}

/// One extra recording against one main recording: when it began, in the time of the
/// main one, and by how much its clock is off. None if they don't share enough sound.
pub fn compare(main: &[f32], extra: &[f32]) -> Option<(f64, f64)> {
    // Time in the main recording, and how much later than the extra one's it is.
    let mut found: Vec<(f64, f64)> = Vec::new();
    for start in (0..main.len()).step_by(STRETCH) {
        let piece = &main[start..(start + STRETCH).min(main.len())];
        if let Some((at, clear)) = place(piece, extra) {
            if clear >= CLEAR {
                found.push(((start + piece.len() / 2) as f64 / RATE as f64, (start as f64 - at) / RATE as f64));
            }
        }
    }
    // The largest group that agrees. The clocks of cameras are off by less than 0.2 in 1000.
    let agrees = |a: &(f64, f64), b: &(f64, f64)| (a.1 - b.1).abs() < 0.08 + 0.0002 * (a.0 - b.0).abs();
    let best = found.iter().max_by_key(|a| found.iter().filter(|b| agrees(a, b)).count())?;
    let group: Vec<_> = found.iter().filter(|b| agrees(best, b)).copied().collect();
    let n = group.len() as f64;
    let (mt, md) = (group.iter().map(|g| g.0).sum::<f64>() / n, group.iter().map(|g| g.1).sum::<f64>() / n);
    let spread = group.iter().map(|g| (g.0 - mt).powi(2)).sum::<f64>();
    // Over a short time, the difference is too small to measure.
    let slope = if group.len() >= 4 { group.iter().map(|g| (g.0 - mt) * (g.1 - md)).sum::<f64>() / spread } else { 0.0 };
    // main = extra + md + slope * (main - mt), so main = at + extra * (1 + drift)
    let drift = 1.0 / (1.0 - slope) - 1.0;
    Some(((md - slope * mt) * (1.0 + drift), drift))
}

/// Matches every file of an extra camera with the main files. Both come with their previews.
pub fn links(main: &[(Source, PathBuf)], extra: &[(Source, PathBuf)], cancel: &AtomicBool, progress: &dyn Fn(f64)) -> Result<Vec<Link>, String> {
    let total = (main.len() + extra.len()) as f64;
    let mut heard = Vec::new();
    for (i, (s, p)) in main.iter().chain(extra).enumerate() {
        heard.push(if s.has_audio { listen(p, cancel)? } else { vec![] });
        progress((i + 1) as f64 / total * 0.8);
    }
    let (m, e) = heard.split_at(main.len());
    let mut out = Vec::new();
    for (i, a) in m.iter().enumerate() {
        for (j, b) in e.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Err(ffmpeg::CANCELLED.into());
            }
            if let Some((at, drift)) = compare(a, b) {
                out.push(Link { main: main[i].0.id.clone(), extra: extra[j].0.id.clone(), at, drift });
            }
            progress(0.8 + 0.2 * ((i * e.len() + j + 1) as f64 / (m.len() * e.len()) as f64));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Noise that is the same for the same seed.
    fn noise(seed: u32) -> impl FnMut() -> f32 {
        let mut s = seed;
        move || {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (s >> 16) as f32 / 32768.0 - 1.0
        }
    }
    /// Bangs at random moments, heard by a microphone with its own noise from `from` on.
    fn hall(from: f64, seconds: f64, clock: f64, own: u32) -> Vec<f32> {
        let mut when = noise(7);
        let mut bangs = Vec::new();
        let mut t = -50.0;
        while t < 1500.0 {
            t += 0.6 + 1.5 * (when() as f64 + 1.0);
            bangs.push((t, 0.1 + 0.2 * (when() + 1.0), 500.0 + 1200.0 * (when() + 1.0)));
        }
        let mut hiss = noise(own);
        let mut out: Vec<f32> = (0..(seconds * HZ as f64) as usize).map(|_| 0.03 * hiss()).collect();
        for (t, loud, pitch) in bangs {
            let start = (t - from) / clock;
            for i in 0..800 {
                let at = (start * HZ as f64) as i64 + i;
                if at >= 0 && (at as usize) < out.len() {
                    out[at as usize] += loud * (-(i as f32) / 200.0).exp() * (std::f32::consts::TAU * pitch * i as f32 / HZ as f32).sin();
                }
            }
        }
        out
    }
    fn onsets(v: Vec<f32>) -> Vec<f32> {
        let mut l = Listener::default();
        v.chunks(HZ * 7).for_each(|c| l.hear(c.iter().copied()));
        l.finish()
    }

    #[test]
    fn a_later_start_and_a_wrong_clock_are_found() {
        let main = onsets(hall(0.0, 1400.0, 1.0, 11));
        let (at, drift) = compare(&main, &onsets(hall(37.25, 1300.0, 1.0001, 12))).unwrap();
        assert!((at - 37.25).abs() < 0.03 && (drift - 0.0001).abs() < 0.00004, "{at} {drift}");
        // Begun before the main camera.
        let (at, _) = compare(&main, &onsets(hall(-12.5, 300.0, 1.0, 13))).unwrap();
        assert!((at + 12.5).abs() < 0.03, "{at}");
    }

    #[test]
    fn other_sounds_dont_match() {
        let main = onsets(hall(0.0, 300.0, 1.0, 11));
        assert_eq!(compare(&main, &onsets(hall(600.0, 300.0, 1.0, 12))), None);
        let mut own = noise(99);
        assert_eq!(compare(&main, &onsets((0..HZ * 300).map(|_| 0.1 * own()).collect())), None);
    }
}
