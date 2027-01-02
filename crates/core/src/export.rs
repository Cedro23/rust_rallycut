//! The finished video of a match, and its YouTube chapters.
use crate::{
    ffmpeg::{self, Quality},
    folder,
    project::{Piece, Project},
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex,
    },
};

const AUDIO_RATE: f64 = 48_000.0;
/// Clips made at the same time. One alone leaves most of the graphics card and the
/// processor waiting. The processor's own encoder already uses all its cores.
const AT_ONCE: usize = 4;
const AT_ONCE_PROCESSOR: usize = 2;

/// Runs all of them, a few at a time, each with the length of its video. The first failure stops the others.
fn run_all(work: &[(Vec<String>, f64)], at_once: usize, cancel: &AtomicBool, progress: &(dyn Fn(f64) + Sync)) -> Result<(), String> {
    let total = work.iter().map(|w| w.1).sum::<f64>().max(1e-6);
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let failed: Mutex<Option<String>> = Mutex::new(None);
    let done = Mutex::new(vec![0.0; work.len()]);
    std::thread::scope(|s| {
        for _ in 0..at_once.min(work.len()) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= work.len() || stop.load(Ordering::Relaxed) {
                    return;
                }
                let (args, secs) = &work[i];
                let tell = |x: f64| {
                    if cancel.load(Ordering::Relaxed) {
                        stop.store(true, Ordering::Relaxed);
                    }
                    let mut d = done.lock().unwrap();
                    d[i] = x * secs;
                    progress(d.iter().sum::<f64>() / total);
                };
                tell(0.0);
                match ffmpeg::run(args, *secs, &stop, &tell) {
                    Ok(()) => tell(1.0),
                    Err(e) => {
                        stop.store(true, Ordering::Relaxed);
                        failed.lock().unwrap().get_or_insert(e);
                        return;
                    }
                }
            });
        }
    });
    if cancel.load(Ordering::Relaxed) {
        return Err(ffmpeg::CANCELLED.into());
    }
    failed.into_inner().unwrap().map_or(Ok(()), Err)
}

#[derive(Debug, Serialize)]
pub struct Chapters {
    pub text: String,
    pub warning: Option<String>,
    pub duration: f64,
}

/// Pictures laid over the video, such as the scoreboard. The interface draws them.
#[derive(Debug, Default, Deserialize)]
pub struct Overlay {
    /// PNG files in base64.
    pub images: Vec<String>,
    /// Position of the pictures in the video.
    pub x: u32,
    pub y: u32,
    /// From and until when, in day time, and which picture.
    pub shown: Vec<(f64, f64, usize)>,
}

/// The final score, shown after the last rally. Also saved next to the video, as its thumbnail.
#[derive(Debug, Deserialize)]
pub struct ResultScreen {
    /// JPEG files in base64: one as large as the video, one for the thumbnail.
    pub image: String,
    pub thumbnail: String,
    pub seconds: f64,
}

fn decode(image: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD.decode(image).map_err(|e| format!("Bad picture: {e}"))
}
pub fn save_picture(image: &str, out: &Path) -> Result<(), String> {
    fs::write(out, decode(image)?).map_err(|e| format!("Can't write {}: {e}", out.display()))
}

struct Plan {
    pieces: Vec<(Piece, u64)>, // with their length in output frames
    num: u32,
    den: u32,
    width: u32,
    height: u32,
}

impl Plan {
    fn new(p: &Project, match_id: &str, keep_rate: bool) -> Result<Plan, String> {
        let m = p.find_match(match_id)?;
        let pieces = p.pieces(&m.clips(p.margins, !p.scoreboard.off));
        let first = pieces.first().ok_or("This match has no rallies yet.")?;
        let s = &p.sources[first.source];
        let (num, den) = if keep_rate { (s.fps_num, s.fps_den) } else { ffmpeg::halved_rate(s.fps_num, s.fps_den) };
        let fps = num as f64 / den as f64;
        let (width, height) = (s.width / 2 * 2, s.height / 2 * 2);
        let pieces = pieces
            .into_iter()
            .map(|c| {
                let frames = ((c.end - c.start) * fps).round() as u64;
                (c, frames)
            })
            .filter(|(_, n)| *n > 0)
            .collect();
        Ok(Plan { pieces, num, den, width, height })
    }

    fn seconds(&self, frames: u64) -> f64 {
        frames as f64 * self.den as f64 / self.num as f64
    }

    fn total(&self) -> u64 {
        self.pieces.iter().map(|(_, n)| n).sum()
    }
}

fn stamp(t: f64) -> String {
    let t = t as u64;
    let (h, m, s) = (t / 3600, t / 60 % 60, t % 60);
    if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
}

fn chapters_of(plan: &Plan) -> Chapters {
    let mut starts: Vec<(usize, f64)> = Vec::new();
    let mut frames = 0;
    for (piece, n) in &plan.pieces {
        if starts.last().is_none_or(|(set, _)| *set != piece.set) {
            starts.push((piece.set, plan.seconds(frames)));
        }
        frames += n;
    }
    let duration = plan.seconds(frames);
    let too_short = starts
        .iter()
        .enumerate()
        .any(|(i, (_, t))| starts.get(i + 1).map_or(duration, |n| n.1) - t < 10.0);
    let warning = if starts.len() < 3 {
        Some("YouTube only shows chapters when there are at least 3. Add one by hand, such as the last rallies.".into())
    } else if too_short {
        Some("YouTube needs every chapter to last at least 10 seconds.".into())
    } else {
        None
    };
    let text = starts.iter().map(|(set, t)| format!("{} Set {set}", stamp(*t))).collect::<Vec<_>>().join("\n");
    Chapters { text, warning, duration }
}

pub fn chapters(p: &Project, match_id: &str, keep_rate: bool) -> Result<Chapters, String> {
    Ok(chapters_of(&Plan::new(p, match_id, keep_rate)?))
}

/// Removes the temporary clips whatever happens.
struct TempDir(PathBuf);
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn export(
    p: &Project,
    match_id: &str,
    out: &Path,
    keep_rate: bool,
    overlay: &Overlay,
    result: Option<&ResultScreen>,
    cancel: &AtomicBool,
    progress: &(dyn Fn(f64) + Sync),
) -> Result<ffmpeg::Encoder, String> {
    if p.all_sources().any(|s| folder::same_file(Path::new(&s.path), out)) {
        return Err("That would overwrite your original footage. Pick another name.".into());
    }
    let plan = Plan::new(p, match_id, keep_rate)?;
    for (piece, _) in &plan.pieces {
        let path = &p.sources[piece.source].path;
        if !Path::new(path).is_file() {
            return Err(format!("Original footage not found: {path}"));
        }
    }
    let stem = out.file_stem().unwrap_or_default().to_string_lossy();
    let tmp = TempDir(out.with_file_name(format!(".{stem}.rallycut-{}", std::process::id())));
    fs::create_dir_all(&tmp.0).map_err(|e| format!("Can't write next to {}: {e}", out.display()))?;

    let picture = |i: usize| tmp.0.join(format!("over{i:04}.png"));
    for (i, image) in overlay.images.iter().enumerate() {
        save_picture(image, &picture(i))?;
    }
    let result_picture = tmp.0.join("result.jpg");
    // In output frames, like the clips.
    let result_frames = result.map_or(0, |r| (r.seconds.clamp(1.0, 60.0) * plan.num as f64 / plan.den as f64).round() as u64);
    if let Some(r) = result {
        save_picture(&r.image, &result_picture)?;
    }
    let offsets: Vec<f64> = p.sources.iter().scan(0.0, |at, s| { let o = *at; *at += s.duration; Some(o) }).collect();

    // The graphics card is tried first; if it refuses, every clip is redone on
    // the processor, because clips can only be joined when encoded the same way.
    let used = ffmpeg::with_fallback(|enc| {
        let mut work = Vec::new();
        let mut list = String::new();
        for (i, (piece, frames)) in plan.pieces.iter().enumerate() {
            let s = &p.sources[piece.source];
            let secs = plan.seconds(*frames);
            let samples = (secs * AUDIO_RATE).round() as u64;
            let (w, h, num, den) = (plan.width, plan.height, plan.num, plan.den);
            let name = format!("{i:05}.mov");

            let mut a = ffmpeg::decode_args();
            a.extend(["-ss".into(), format!("{:.6}", piece.start), "-t".into(), format!("{:.6}", secs + 0.5)]);
            a.extend(["-i".into(), s.path.clone()]);
            if !s.has_audio {
                a.extend(["-f", "lavfi", "-i", &format!("anullsrc=r=48000:cl=stereo:d={secs:.6}")].map(String::from));
            }
            let audio = if s.has_audio { "0:a:0" } else { "1:a:0" };
            // Pictures shown during this clip, with times from its start.
            let start = offsets[piece.source] + piece.start;
            let shown: Vec<_> = overlay.shown.iter()
                .map(|(from, to, i)| (from - start, to - start, *i))
                .filter(|(from, to, i)| *to > 0.0 && *from < secs && *i < overlay.images.len())
                .collect();
            let first = if s.has_audio { 1 } else { 2 };
            let mut over = String::new();
            for (k, (from, to, image)) in shown.iter().enumerate() {
                a.extend(["-i".into(), picture(*image).to_string_lossy().into_owned()]);
                // The end is left out, so that one picture follows the other without both showing.
                over.push_str(&format!("[v{k}];[v{k}][{}:v]overlay={}:{}:enable='gte(t,{from:.4})*lt(t,{to:.4})'", first + k, overlay.x, overlay.y));
            }
            a.push("-filter_complex".into());
            a.push(format!(
                "[0:v:0]fps={num}/{den}:start_time=0,scale={w}:{h}:force_original_aspect_ratio=decrease,\
                 pad={w}:{h}:-1:-1,setsar=1,tpad=stop={frames}:stop_mode=clone,trim=end_frame={frames}{over}[v];\
                 [{audio}]aresample=48000:async=1:first_pts=0,aformat=sample_fmts=s16:channel_layouts=stereo,\
                 apad=whole_len={samples},atrim=end_sample={samples}[a]"
            ));
            a.extend(["-map", "[v]", "-map", "[a]"].map(String::from));
            a.extend(enc.args(Quality::Export));
            // Sound stays uncompressed here, so joining adds no clicks or drift.
            a.extend(["-c:a", "pcm_s16le", "-video_track_timescale"].map(String::from));
            a.push(if num < 1000 { num * 1000 } else { num }.to_string());
            a.push(tmp.0.join(&name).to_string_lossy().into_owned());
            work.push((a, secs));
            list.push_str(&format!("file '{name}'\n"));
        }
        if result.is_some() {
            let secs = plan.seconds(result_frames);
            let (w, h, num, den) = (plan.width, plan.height, plan.num, plan.den);
            let mut a: Vec<String> = ["-loop", "1", "-framerate", &format!("{num}/{den}"), "-t", &format!("{:.6}", secs + 0.5), "-i"].map(String::from).into();
            a.push(result_picture.to_string_lossy().into_owned());
            a.extend(["-f", "lavfi", "-i", &format!("anullsrc=r=48000:cl=stereo:d={secs:.6}")].map(String::from));
            a.push("-filter_complex".into());
            a.push(format!(
                "[0:v:0]scale={w}:{h}:out_color_matrix=bt709:out_range=tv,setsar=1,format=yuv420p,trim=end_frame={result_frames},\
                 fade=t=in:st=0:d=0.4,fade=t=out:st={:.3}:d=0.5[v];[1:a:0]aformat=sample_fmts=s16:channel_layouts=stereo[a]",
                (secs - 0.5).max(0.0)
            ));
            a.extend(["-map", "[v]", "-map", "[a]"].map(String::from));
            a.extend(enc.args(Quality::Export));
            a.extend(["-c:a", "pcm_s16le", "-video_track_timescale"].map(String::from));
            a.push(if num < 1000 { num * 1000 } else { num }.to_string());
            a.push(tmp.0.join("result.mov").to_string_lossy().into_owned());
            work.push((a, secs));
            list.push_str("file 'result.mov'\n");
        }
        run_all(&work, if enc == ffmpeg::Encoder::X264 { AT_ONCE_PROCESSOR } else { AT_ONCE }, cancel, &|x| progress(x * 0.97))?;
        let list_path = tmp.0.join("list.txt");
        fs::write(&list_path, list).map_err(|e| e.to_string())?;
        let joined = tmp.0.join("joined.mp4");
        let mut a: Vec<String> = ["-f", "concat", "-safe", "0", "-i"].map(String::from).into();
        a.push(list_path.to_string_lossy().into_owned());
        a.extend(["-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"].map(String::from));
        a.push(joined.to_string_lossy().into_owned());
        ffmpeg::run(&a, plan.seconds(plan.total() + result_frames), cancel, &|x| progress(0.97 + x * 0.03))
    })?;
    fs::rename(tmp.0.join("joined.mp4"), out).map_err(|e| format!("Can't write {}: {e}", out.display()))?;
    if let Some(r) = result {
        save_picture(&r.thumbnail, &out.with_file_name(format!("{stem} thumbnail.jpg")))?;
    }
    fs::write(out.with_extension("chapters.txt"), chapters_of(&plan).text).map_err(|e| e.to_string())?;
    Ok(used)
}
