//! Finds the ball in every frame with a small neural network.
//!
//! Results are kept in chunks next to the previews, so an interrupted run
//! carries on where it stopped and new settings don't need the video again.
use crate::{ffmpeg, net, project::Source};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex,
    },
};

const W: usize = 1024;
const H: usize = 576;
const CLIP: usize = 9;
/// The network answers for squares of 16 pixels: certainty, position in the square, and size.
const COLS: usize = W / 16;
const ROWS: usize = H / 16;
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

/// Two networks follow the ball. The second one learned from pictures that were clicked in
/// `teach`. They make different mistakes, so a rally that both see is rarely a false one.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Model {
    #[default]
    First,
    Second,
}
impl Model {
    /// Ending of the folder with its results.
    pub fn folder(self) -> &'static str {
        match self {
            Model::First => "ball",
            Model::Second => "newball",
        }
    }
    fn net(self) -> &'static net::Net {
        match self {
            Model::First => &net::BALL,
            Model::Second => &net::SECOND_BALL,
        }
    }
}

fn chunk_path(preview: &Path, model: Model, i: usize) -> PathBuf {
    preview.with_extension(model.folder()).join(format!("{i:05}.bin"))
}

/// Chunks covering `from..to` seconds of the file.
pub fn chunks(s: &Source, from: f64, to: f64) -> std::ops::Range<usize> {
    let len = CHUNK as f64 / fps(s);
    let last = (s.duration / len).ceil() as usize;
    ((from / len).max(0.0) as usize).min(last)..((to / len).ceil().max(0.0) as usize).min(last)
}

pub fn load(preview: &Path, i: usize) -> Option<Chunk> {
    load_from(preview, Model::First, i)
}
pub fn load_from(preview: &Path, model: Model, i: usize) -> Option<Chunk> {
    let b = fs::read(chunk_path(preview, model, i)).ok()?;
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
fn candidates(grid: &[f32]) -> Frame {
    let (rows, cols) = (ROWS, COLS);
    let at = |k: usize, r: usize, c: usize| grid[(k * rows + r) * cols + c];
    let mut conf = grid[..rows * cols].to_vec();
    let mut out = Frame::default();
    for slot in &mut out {
        let (best, score) = conf.iter().enumerate().fold((0, 0f32), |a, (i, v)| if *v > a.1 { (i, *v) } else { a });
        if score < 0.05 {
            break;
        }
        let (r, c) = (best / cols, best % cols);
        *slot = Candidate {
            x: (c as f32 + at(1, r, c)) / cols as f32,
            y: (r as f32 + at(2, r, c)) / rows as f32,
            score,
            size: 2.0 * at(3, r, c),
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

fn process(s: &Source, preview: &Path, model: Model, i: usize, cancel: &AtomicBool, tick: &dyn Fn()) -> Result<(), String> {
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
        let mut input: Vec<f32> = bytes[..n * W * H].iter().map(|v| *v as f32 / 255.0).collect();
        while input.len() < CLIP * W * H {
            input.extend_from_within((n - 1) * W * H..n * W * H);
        }
        let out = model.net().run(&input)?;
        for grid in out.chunks(4 * ROWS * COLS).take(n) {
            chunk.frames.push(candidates(grid));
        }
        tick();
        Ok(())
    })?;
    store(&chunk_path(preview, model, i), &chunk)
}

/// Looks for the ball in the given parts of the previews, several chunks at a time.
pub fn track(parts: &[(Source, PathBuf, f64, f64)], model: Model, cancel: &AtomicBool, progress: &(dyn Fn(f64) + Sync)) -> Result<(), String> {
    let mut todo = Vec::new();
    let mut total = 0;
    for (s, preview, from, to) in parts {
        fs::create_dir_all(preview.with_extension(model.folder())).map_err(|e| e.to_string())?;
        for i in chunks(s, *from, *to) {
            total += 1;
            if load_from(preview, model, i).is_none() {
                todo.push((s, preview, i));
            }
        }
    }
    if todo.is_empty() {
        return Ok(());
    }
    model.net().prepare()?;
    let next = AtomicUsize::new(0);
    let clips = AtomicUsize::new(0);
    let error = Mutex::new(None);
    let failed = AtomicBool::new(false);
    let per_chunk = CHUNK / CLIP;
    let ready = total - todo.len();
    let report = Mutex::new(progress);
    let threads = net::threads().min(todo.len());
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
                if let Err(e) = process(s, preview, model, *i, cancel, &tick) {
                    failed.store(true, Ordering::Relaxed);
                    error.lock().unwrap().get_or_insert(e);
                    return;
                }
            });
        }
    });
    error.into_inner().unwrap().map_or(Ok(()), Err)
}
