//! Finds the ball in every frame with a small neural network, on the processor.
//!
//! Results are kept in chunks next to the previews, so an interrupted run
//! carries on where it stopped and new settings don't need the video again.
use crate::{ffmpeg, project::Source};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex, OnceLock,
    },
};
use tract_onnx::prelude::*;

const W: usize = 1024;
const H: usize = 576;
const CLIP: usize = 9;
/// Frames per chunk: a whole number of clips.
pub const CHUNK: usize = 1512;
pub const CANDIDATES: usize = 6;
/// Tiny pictures kept to notice when the camera moves.
pub const THUMB_EVERY: usize = 252;
pub const THUMB_W: usize = 128;
pub const THUMB_H: usize = 72;

/// One possible ball: position and width as fractions of the picture, and certainty.
#[derive(Clone, Copy, Default, Debug)]
pub struct Candidate {
    pub x: f32,
    pub y: f32,
    pub score: f32,
    pub size: f32,
}
pub type Frame = [Candidate; CANDIDATES];

pub struct Chunk {
    pub frames: Vec<Frame>,
    pub thumbs: Vec<Vec<u8>>,
}

type Model = std::sync::Arc<TypedRunnableModel>;

fn model() -> Result<&'static Model, String> {
    static MODEL: OnceLock<Result<Model, String>> = OnceLock::new();
    MODEL
        .get_or_init(|| {
            let bytes: &[u8] = include_bytes!("../models/ball.onnx");
            (|| {
                tract_onnx::onnx()
                    .model_for_read(&mut &bytes[..])?
                    .with_input_fact(0, f32::fact([1, CLIP, H, W]).into())?
                    .into_optimized()?
                    .into_runnable()
            })()
            .map_err(|e: TractError| format!("Can't load the ball model: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Around 25 to 30 frames a second, always an exact fraction of the original rate.
pub fn rate(s: &Source) -> (u32, u32) {
    let mut den = s.fps_den;
    while s.fps_num as f64 / den as f64 > 31.0 {
        den *= 2;
    }
    (s.fps_num, den)
}
pub fn fps(s: &Source) -> f64 {
    let (n, d) = rate(s);
    n as f64 / d as f64
}

fn chunk_path(preview: &Path, i: usize) -> PathBuf {
    preview.with_extension("ball").join(format!("{i:05}.bin"))
}

/// Chunks covering `from..to` seconds of the file.
pub fn chunks(s: &Source, from: f64, to: f64) -> std::ops::Range<usize> {
    let len = CHUNK as f64 / fps(s);
    let last = (s.duration / len).ceil() as usize;
    ((from / len).max(0.0) as usize).min(last)..((to / len).ceil().max(0.0) as usize).min(last)
}

pub fn load(preview: &Path, i: usize) -> Option<Chunk> {
    let b = fs::read(chunk_path(preview, i)).ok()?;
    let count = |at: usize| Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize);
    let (n, t) = (count(0)?, count(4)?);
    let (size, thumb) = (CANDIDATES * 16, THUMB_W * THUMB_H);
    if b.len() != 8 + n * size + t * thumb {
        return None;
    }
    let float = |at: usize| f32::from_le_bytes(b[at..at + 4].try_into().unwrap());
    let frames = (0..n)
        .map(|f| {
            std::array::from_fn(|c| {
                let at = 8 + f * size + c * 16;
                Candidate { x: float(at), y: float(at + 4), score: float(at + 8), size: float(at + 12) }
            })
        })
        .collect();
    let thumbs = b[8 + n * size..].chunks(thumb).map(<[u8]>::to_vec).collect();
    Some(Chunk { frames, thumbs })
}

/// The stored form of a chunk.
pub fn encode(c: &Chunk) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend((c.frames.len() as u32).to_le_bytes());
    b.extend((c.thumbs.len() as u32).to_le_bytes());
    for p in c.frames.iter().flatten() {
        for v in [p.x, p.y, p.score, p.size] {
            b.extend(v.to_le_bytes());
        }
    }
    c.thumbs.iter().for_each(|t| b.extend(t));
    b
}

fn store(path: &Path, c: &Chunk) -> Result<(), String> {
    let b = encode(c);
    let part = path.with_extension("part");
    fs::write(&part, b).and_then(|_| fs::rename(&part, path)).map_err(|e| format!("Can't save the results: {e}"))
}

/// The strongest cells of the network's output grid, skipping direct neighbours.
fn candidates(grid: tract_ndarray::ArrayView3<f32>) -> Frame {
    let (_, rows, cols) = grid.dim();
    let mut conf: Vec<f32> = grid.index_axis(tract_ndarray::Axis(0), 0).iter().copied().collect();
    let mut out = Frame::default();
    for slot in &mut out {
        let (best, score) = conf.iter().enumerate().fold((0, 0f32), |a, (i, v)| if *v > a.1 { (i, *v) } else { a });
        if score < 0.05 {
            break;
        }
        let (r, c) = (best / cols, best % cols);
        *slot = Candidate {
            x: (c as f32 + grid[[1, r, c]]) / cols as f32,
            y: (r as f32 + grid[[2, r, c]]) / rows as f32,
            score,
            size: 2.0 * grid[[3, r, c]],
        };
        for y in r.saturating_sub(1)..(r + 2).min(rows) {
            for x in c.saturating_sub(1)..(c + 2).min(cols) {
                conf[y * cols + x] = 0.0;
            }
        }
    }
    out
}

fn thumbnail(frame: &[u8]) -> Vec<u8> {
    let (sx, sy) = (W / THUMB_W, H / THUMB_H);
    let mut out = Vec::with_capacity(THUMB_W * THUMB_H);
    for y in 0..THUMB_H {
        for x in 0..THUMB_W {
            let sum: u32 = (0..sy).map(|j| {
                let at = (y * sy + j) * W + x * sx;
                frame[at..at + sx].iter().map(|v| *v as u32).sum::<u32>()
            }).sum();
            out.push((sum / (sx * sy) as u32) as u8);
        }
    }
    out
}

fn process(s: &Source, preview: &Path, i: usize, cancel: &AtomicBool, tick: &dyn Fn()) -> Result<(), String> {
    let model = model()?;
    let (num, den) = rate(s);
    let start = (i * CHUNK) as f64 / fps(s);
    let args = [
        "-ss".into(), format!("{start:.6}"), "-i".into(), preview.to_string_lossy().into_owned(),
        "-an".into(), "-vf".into(), format!("fps={num}/{den}:start_time=0,scale={W}:{H}"),
        "-frames:v".into(), CHUNK.to_string(), "-pix_fmt".into(), "gray".into(), "-f".into(), "rawvideo".into(), "-".into(),
    ];
    let mut chunk = Chunk { frames: Vec::with_capacity(CHUNK), thumbs: Vec::new() };
    ffmpeg::read_frames(&args, W * H * CLIP, &mut |bytes| {
        if cancel.load(Ordering::Relaxed) {
            return Err(ffmpeg::CANCELLED.into());
        }
        let n = bytes.len() / (W * H);
        if n == 0 {
            return Ok(());
        }
        for f in 0..n {
            if chunk.frames.len().wrapping_add(f) % THUMB_EVERY == 0 {
                chunk.thumbs.push(thumbnail(&bytes[f * W * H..]));
            }
        }
        // The last clip of a file is filled up by repeating its last frame.
        let input = tract_ndarray::Array4::from_shape_fn((1, CLIP, H, W), |(_, f, y, x)| {
            bytes[(f.min(n - 1) * H + y) * W + x] as f32 / 255.0
        });
        let out = model.run(tvec!(Tensor::from(input).into())).map_err(|e| format!("Ball model failed: {e}"))?;
        let out = out[0].to_plain_array_view::<f32>().map_err(|e| e.to_string())?;
        for f in 0..n {
            let grid = out.slice(tract_ndarray::s![0, f * 4..f * 4 + 4, .., ..]);
            chunk.frames.push(candidates(grid));
        }
        tick();
        Ok(())
    })?;
    store(&chunk_path(preview, i), &chunk)
}

/// Looks for the ball in the given parts of the previews, several chunks at a time.
pub fn track(parts: &[(Source, PathBuf, f64, f64)], cancel: &AtomicBool, progress: &(dyn Fn(f64) + Sync)) -> Result<(), String> {
    let mut todo = Vec::new();
    let mut total = 0;
    for (s, preview, from, to) in parts {
        fs::create_dir_all(preview.with_extension("ball")).map_err(|e| e.to_string())?;
        for i in chunks(s, *from, *to) {
            total += 1;
            if load(preview, i).is_none() {
                todo.push((s, preview, i));
            }
        }
    }
    if todo.is_empty() {
        return Ok(());
    }
    model()?;
    let next = AtomicUsize::new(0);
    let clips = AtomicUsize::new(0);
    let error = Mutex::new(None);
    let failed = AtomicBool::new(false);
    let per_chunk = CHUNK / CLIP;
    let ready = total - todo.len();
    let report = Mutex::new(progress);
    // One thread is left free so that the PC stays usable.
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).saturating_sub(1).clamp(1, 16).min(todo.len());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| loop {
                let Some((s, preview, i)) = todo.get(next.fetch_add(1, Ordering::Relaxed)) else { return };
                if failed.load(Ordering::Relaxed) {
                    return;
                }
                let tick = || {
                    let done = ready as f64 + clips.fetch_add(1, Ordering::Relaxed) as f64 / per_chunk as f64;
                    report.lock().unwrap()((done / total as f64).min(1.0));
                };
                if let Err(e) = process(s, preview, *i, cancel, &tick) {
                    failed.store(true, Ordering::Relaxed);
                    error.lock().unwrap().get_or_insert(e);
                    return;
                }
            });
        }
    });
    error.into_inner().unwrap().map_or(Ok(()), Err)
}
