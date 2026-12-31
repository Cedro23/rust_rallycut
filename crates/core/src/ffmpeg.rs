//! Running ffmpeg and ffprobe.
use crate::project::Source;
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
};

pub const CANCELLED: &str = "Cancelled";

/// Uses a copy placed next to the app if there is one, otherwise the PATH.
fn tool(name: &str) -> PathBuf {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::current_exe()
        .ok()
        .and_then(|p| Some(p.parent()?.join(&file)))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from(file))
}

fn command(name: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(tool(name));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // no console window
    }
    c
}

pub fn available() -> bool {
    ["ffmpeg", "ffprobe"].iter().all(|t| {
        command(t).arg("-version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    })
}

/// Runs ffmpeg. `total` is the expected output length in seconds and
/// `progress` receives 0..1.
pub fn run(args: &[String], total: f64, cancel: &AtomicBool, progress: &dyn Fn(f64)) -> Result<(), String> {
    let mut child = command("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-stats_period", "0.25"])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Can't start ffmpeg: {e}"))?;

    // stderr needs its own thread, or a full pipe would block ffmpeg.
    let mut stderr = child.stderr.take().unwrap();
    let errors = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            break;
        }
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) {
            if total > 0.0 {
                progress((us / 1e6 / total).clamp(0.0, 1.0));
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let log = errors.join().unwrap_or_default();
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    if !status.success() {
        let tail: Vec<&str> = log.lines().rev().take(6).collect();
        return Err(format!("ffmpeg failed: {}", tail.into_iter().rev().collect::<Vec<_>>().join("\n")));
    }
    Ok(())
}

/// Runs ffmpeg and hands over its raw output in blocks of `size` bytes (the last may be shorter).
pub fn read_frames(args: &[String], size: usize, f: &mut dyn FnMut(&[u8]) -> Result<(), String>) -> Result<(), String> {
    let mut child = command("ffmpeg")
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-threads", "2"])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Can't start ffmpeg: {e}"))?;
    let mut out = child.stdout.take().unwrap();
    let mut buf = Vec::with_capacity(size);
    let result = loop {
        buf.clear();
        match out.by_ref().take(size as u64).read_to_end(&mut buf) {
            Err(e) => break Err(e.to_string()),
            Ok(0) => break Ok(()),
            Ok(_) => {
                if let Err(e) = f(&buf) {
                    break Err(e);
                }
            }
        }
    };
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    result?;
    if status.success() { Ok(()) } else { Err("ffmpeg couldn't read the preview. Delete it and let the app make it again.".into()) }
}

fn rate(v: &Value) -> Option<(u32, u32)> {
    let (n, d) = v.as_str()?.split_once('/')?;
    let (n, d) = (n.parse().ok()?, d.parse().ok()?);
    (n > 0 && d > 0).then_some((n, d))
}

pub fn probe(path: &Path, id: String) -> Result<Source, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let out = command("ffprobe")
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .output()
        .map_err(|e| format!("Can't start ffprobe: {e}"))?;
    if !out.status.success() {
        return Err(format!("{name}: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let streams = v["streams"].as_array().cloned().unwrap_or_default();
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1)
        .ok_or_else(|| format!("{name} has no video"))?;
    let secs = |v: &Value| v.as_str().and_then(|s| s.parse::<f64>().ok()).filter(|d| *d > 0.0);
    let duration = secs(&video["duration"])
        .or_else(|| secs(&v["format"]["duration"]))
        .ok_or_else(|| format!("{name}: unknown duration (incomplete file?)"))?;
    let (fps_num, fps_den) = rate(&video["avg_frame_rate"])
        .or_else(|| rate(&video["r_frame_rate"]))
        .ok_or_else(|| format!("{name}: unknown frame rate"))?;
    Ok(Source {
        id,
        path: path.to_string_lossy().into_owned(),
        duration,
        width: video["width"].as_u64().unwrap_or(0) as u32,
        height: video["height"].as_u64().unwrap_or(0) as u32,
        fps_num,
        fps_den,
        has_audio: streams.iter().any(|s| s["codec_type"] == "audio"),
        created: v["format"]["tags"]["creation_time"].as_str().map(str::to_owned),
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Encoder {
    Amf,
    Nvenc,
    Qsv,
    X264,
}

#[derive(Clone, Copy)]
pub enum Quality {
    Preview,
    Export,
}

impl Encoder {
    pub fn name(self) -> &'static str {
        match self {
            Encoder::Amf => "h264_amf",
            Encoder::Nvenc => "h264_nvenc",
            Encoder::Qsv => "h264_qsv",
            Encoder::X264 => "libx264",
        }
    }

    pub fn args(self, q: Quality) -> Vec<String> {
        let preview = matches!(q, Quality::Preview);
        let level = if preview { "26" } else { "19" };
        let mut a = vec!["-c:v", self.name()];
        match self {
            Encoder::Amf => a.extend([
                "-quality", if preview { "speed" } else { "quality" },
                "-rc", "cqp", "-qp_i", level, "-qp_p", level,
            ]),
            Encoder::Nvenc => a.extend(["-preset", if preview { "p1" } else { "p5" }, "-rc", "constqp", "-qp", level]),
            Encoder::Qsv => a.extend(["-global_quality", level]),
            Encoder::X264 => a.extend(["-preset", if preview { "ultrafast" } else { "veryfast" }, "-crf", level]),
        }
        // No B-frames: joining the clips and seeking both stay exact.
        a.extend(["-bf", "0", "-pix_fmt", "yuv420p"]);
        a.into_iter().map(String::from).collect()
    }
}

/// The best encoder that really works here. Being listed by ffmpeg is not
/// enough, so each one encodes a short test picture. The answer is remembered.
pub fn best_encoder() -> Encoder {
    static BEST: OnceLock<Encoder> = OnceLock::new();
    *BEST.get_or_init(|| {
        [Encoder::Amf, Encoder::Nvenc, Encoder::Qsv]
            .into_iter()
            .find(|e| {
                command("ffmpeg")
                    .args(["-v", "error", "-nostdin", "-f", "lavfi", "-i", "color=black:s=640x360:r=25:d=0.2"])
                    .args(e.args(Quality::Export))
                    .args(["-f", "null", "-"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok_and(|s| s.success())
            })
            .unwrap_or(Encoder::X264)
    })
}

/// Hardware decoding; ffmpeg falls back to the processor when a format isn't supported.
pub fn decode_args() -> Vec<String> {
    if cfg!(windows) { vec!["-hwaccel".into(), "d3d11va".into()] } else { vec![] }
}

/// Tries the graphics card, then the processor if the card refuses the job. Tells which did it.
pub fn with_fallback(mut f: impl FnMut(Encoder) -> Result<(), String>) -> Result<Encoder, String> {
    let best = best_encoder();
    match f(best) {
        Err(e) if e != CANCELLED && best != Encoder::X264 => f(Encoder::X264).map(|_| Encoder::X264),
        r => r.map(|_| best),
    }
}

/// Halves high frame rates until they are 60 or less (100 -> 50, 120 -> 60).
pub fn halved_rate(num: u32, den: u32) -> (u32, u32) {
    let mut d = den;
    while num as f64 / d as f64 > 60.5 {
        d *= 2;
    }
    (num, d)
}
