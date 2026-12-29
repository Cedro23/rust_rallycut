//! Finds the people in the picture twice a second with a small neural network.
//! Before a serve everyone stands still, which the ball alone can't tell.
use crate::{ffmpeg, project::Source};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, OnceLock},
};
use tract_onnx::prelude::*;

const N: usize = 416;
/// Pictures per second, and per stored chunk.
pub const RATE: f64 = 2.0;
const CHUNK: usize = 120;
const SURE: f32 = 0.2;

/// A person: left, top, width and height as fractions of the picture, and certainty.
pub type Person = [f32; 5];

type Model = std::sync::Arc<TypedRunnableModel>;

fn model() -> Result<&'static Model, String> {
    static MODEL: OnceLock<Result<Model, String>> = OnceLock::new();
    MODEL
        .get_or_init(|| {
            let bytes: &[u8] = include_bytes!("../models/people.onnx");
            (|| {
                tract_onnx::onnx()
                    .model_for_read(&mut &bytes[..])?
                    .with_input_fact(0, f32::fact([1, 3, N, N]).into())?
                    .into_optimized()?
                    .into_runnable()
            })()
            .map_err(|e: TractError| format!("Can't load the people model: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Part of the picture: left, top, width, height as fractions.
type Area = [f64; 4];

/// The far half of the court with the players on it. They look small, so they get a closer look.
pub fn far_area(corners: &[[f64; 2]; 4], aspect: f64) -> Area {
    let [_, _, r, l] = *corners;
    let wide = (r[0] - l[0]).abs().max(0.05);
    let y = l[1].min(r[1]);
    // 9 m across the far end line; heights are fractions of the picture's height.
    let (x0, x1) = ((l[0].min(r[0]) - 0.55 * wide).clamp(0.0, 0.9), (l[0].max(r[0]) + 0.55 * wide).clamp(0.1, 1.0));
    let (y0, y1) = ((y - 0.25 * wide * aspect).clamp(0.0, 0.9), (y + 0.45 * wide * aspect).clamp(0.1, 1.0));
    [x0, y0, (x1 - x0).max(0.05), (y1 - y0).max(0.05)]
}

fn path(preview: &Path, i: usize) -> PathBuf {
    preview.with_extension("people").join(format!("{i:05}.bin"))
}

pub fn chunks(s: &Source, from: f64, to: f64) -> std::ops::Range<usize> {
    let len = CHUNK as f64 / RATE;
    let last = (s.duration / len).ceil() as usize;
    ((from / len).max(0.0) as usize).min(last)..((to / len).ceil().max(0.0) as usize).min(last)
}

/// Time of the first picture of a chunk.
pub fn start(i: usize) -> f64 {
    (i * CHUNK) as f64 / RATE
}

pub fn load(preview: &Path, i: usize) -> Option<Vec<Vec<Person>>> {
    decode(&fs::read(path(preview, i)).ok()?)
}

fn decode(b: &[u8]) -> Option<Vec<Vec<Person>>> {
    let mut at = 0;
    let mut next = || {
        let v = u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?);
        at += 2;
        Some(v)
    };
    let n = next()?;
    (0..n)
        .map(|_| {
            let count = next()?;
            (0..count).map(|_| {
                let mut p = [0.0; 5];
                for v in &mut p {
                    *v = next()? as f32 / 65535.0;
                }
                Some(p)
            }).collect()
        })
        .collect()
}

pub fn encode(frames: &[Vec<Person>]) -> Vec<u8> {
    let mut b = (frames.len() as u16).to_le_bytes().to_vec();
    for f in frames {
        b.extend((f.len() as u16).to_le_bytes());
        for v in f.iter().flatten() {
            b.extend(((v.clamp(0.0, 1.0) * 65535.0).round() as u16).to_le_bytes());
        }
    }
    b
}

/// Reads one square of the picture that ffmpeg prepared, blue-green-red.
fn look(model: &Model, bytes: &[u8], scale: (f32, f32), area: Area, out: &mut Vec<Person>) -> TractResult<()> {
    let input = tract_ndarray::Array4::from_shape_fn((1, 3, N, N), |(_, c, y, x)| bytes[(y * N + x) * 3 + c] as f32);
    let result = model.run(tvec!(Tensor::from(input).into()))?;
    let result = result[0].to_plain_array_view::<f32>()?;
    let mut i = 0;
    for step in [8usize, 16, 32] {
        for y in 0..N / step {
            for x in 0..N / step {
                let v = |k: usize| result[[0, i, k]];
                let score = v(4) * v(5);
                if score >= SURE {
                    let s = step as f32;
                    let (cx, cy) = ((v(0) + x as f32) * s / scale.0, (v(1) + y as f32) * s / scale.1);
                    let (w, h) = (v(2).exp() * s / scale.0, v(3).exp() * s / scale.1);
                    let [ax, ay, aw, ah] = area.map(|v| v as f32);
                    let (x0, y0) = ((cx - w / 2.0).max(0.0), (cy - h / 2.0).max(0.0));
                    let (x1, y1) = ((cx + w / 2.0).min(1.0), (cy + h / 2.0).min(1.0));
                    if x1 > x0 && y1 > y0 {
                        out.push([ax + x0 * aw, ay + y0 * ah, (x1 - x0) * aw, (y1 - y0) * ah, score.min(1.0)]);
                    }
                }
                i += 1;
            }
        }
    }
    Ok(())
}

/// Keeps the best box of each person.
fn distinct(mut all: Vec<Person>) -> Vec<Person> {
    all.sort_by(|a, b| b[4].total_cmp(&a[4]));
    let mut out: Vec<Person> = Vec::new();
    for p in all {
        let same = |q: &Person| {
            let w = (p[0] + p[2]).min(q[0] + q[2]) - p[0].max(q[0]);
            let h = (p[1] + p[3]).min(q[1] + q[3]) - p[1].max(q[1]);
            let both = w.max(0.0) * h.max(0.0);
            both > 0.5 * (p[2] * p[3] + q[2] * q[3] - both)
        };
        if !out.iter().any(same) {
            out.push(p);
        }
    }
    out
}

/// Works through one chunk of a preview.
pub fn process(s: &Source, preview: &Path, i: usize, far: Area, cancel: &AtomicBool) -> Result<(), String> {
    let model = model()?;
    let aspect = s.width as f64 / s.height.max(1) as f64;
    // Both views are made to fit a square, keeping their shape.
    let fit = |aspect: f64| {
        let even = |v: f64| ((v / 2.0).round() as usize * 2).clamp(2, N);
        if aspect >= 1.0 { (N, even(N as f64 / aspect)) } else { (even(N as f64 * aspect), N) }
    };
    let [x, y, w, h] = far;
    let (a, b) = (fit(aspect), fit(aspect * w / h));
    let filter = format!(
        "[0:v]fps={RATE}:start_time=0,split[p][q];\
         [p]scale={}:{},pad={N}:{N}:0:0:color=0x727272[a];\
         [q]crop=iw*{w:.4}:ih*{h:.4}:iw*{x:.4}:ih*{y:.4},scale={}:{},pad={N}:{N}:0:0:color=0x727272[b];[a][b]vstack[o]",
        a.0, a.1, b.0, b.1
    );
    let args = [
        "-ss".into(), format!("{:.3}", start(i)), "-i".into(), preview.to_string_lossy().into_owned(),
        "-an".into(), "-filter_complex".into(), filter, "-map".into(), "[o]".into(),
        "-frames:v".into(), CHUNK.to_string(), "-pix_fmt".into(), "bgr24".into(), "-f".into(), "rawvideo".into(), "-".into(),
    ];
    let square = N * N * 3;
    let mut frames = Vec::with_capacity(CHUNK);
    ffmpeg::read_frames(&args, square * 2, &mut |bytes| {
        if cancel.load(Ordering::Relaxed) {
            return Err(ffmpeg::CANCELLED.into());
        }
        if bytes.len() < square * 2 {
            return Ok(());
        }
        let mut found = Vec::new();
        for (part, size, area) in [(&bytes[..square], a, [0.0, 0.0, 1.0, 1.0]), (&bytes[square..], b, far)] {
            look(model, part, (size.0 as f32, size.1 as f32), area, &mut found).map_err(|e| format!("People model failed: {e}"))?;
        }
        frames.push(distinct(found));
        Ok(())
    })?;
    let out = path(preview, i);
    fs::create_dir_all(out.parent().unwrap()).map_err(|e| e.to_string())?;
    let part = out.with_extension("part");
    fs::write(&part, encode(&frames)).and_then(|_| fs::rename(&part, &out)).map_err(|e| format!("Can't save the results: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_people_come_back() {
        let frames = vec![vec![[0.1, 0.2, 0.05, 0.3, 0.9]], vec![], vec![[0.0, 0.0, 1.0, 1.0, 0.2], [0.5, 0.5, 0.1, 0.1, 0.7]]];
        let back = decode(&encode(&frames)).unwrap();
        assert_eq!(back.iter().map(Vec::len).collect::<Vec<_>>(), [1, 0, 2]);
        assert!(back.iter().flatten().flatten().zip(frames.iter().flatten().flatten()).all(|(a, b)| (a - b).abs() < 1e-4));
        assert!(decode(&encode(&frames)[..7]).is_none());
    }

    #[test]
    fn one_box_per_person() {
        let all = vec![[0.1, 0.1, 0.1, 0.2, 0.5], [0.105, 0.1, 0.1, 0.2, 0.9], [0.4, 0.1, 0.1, 0.2, 0.3]];
        assert_eq!(distinct(all).iter().map(|p| p[4]).collect::<Vec<_>>(), [0.9, 0.3]);
    }
}
