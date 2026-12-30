//! Light copies of the footage that the editor can scrub through smoothly.
use crate::{
    ffmpeg::{self, Quality},
    project::Source,
};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

/// Previews live in a folder next to the project file.
pub fn path_for(project_path: &Path, source: &Source) -> PathBuf {
    let stem = project_path.file_stem().unwrap_or_default().to_string_lossy();
    project_path.with_file_name(format!("{stem}_previews")).join(format!("{}.mp4", source.id))
}

/// One picture of a video as a data URL. From its preview, or full size from the original.
pub fn still(video: &Path, time: f64, full: bool) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if !video.exists() {
        return Err(if full { "The original video wasn't found." } else { "This video has no preview yet." }.into());
    }
    let args = ["-ss", &format!("{time:.3}"), "-i", &video.to_string_lossy(), "-an", "-vf", if full { "null" } else { "scale=960:-2" }, "-frames:v", "1", "-q:v", if full { "2" } else { "4" }, "-pix_fmt", "yuvj420p", "-f", "mjpeg", "-"].map(String::from);
    let mut out = Vec::new();
    ffmpeg::read_frames(&args, 1 << 20, &mut |b| {
        out.extend(b);
        Ok(())
    })?;
    if out.is_empty() { Err("There's no picture at this time.".into()) } else { Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(out))) }
}

pub fn build(source: &Source, out: &Path, cancel: &AtomicBool, progress: &dyn Fn(f64)) -> Result<(), String> {
    fs::create_dir_all(out.parent().unwrap()).map_err(|e| format!("Can't create the previews folder: {e}"))?;
    let part = out.with_extension("part.mp4");
    let (num, den) = ffmpeg::halved_rate(source.fps_num, source.fps_den);
    let result = ffmpeg::with_fallback(|enc| {
        let mut a = ffmpeg::decode_args();
        a.extend(["-i".into(), source.path.clone()]);
        a.extend(["-map", "0:v:0", "-map", "0:a:0?", "-vf"].map(String::from));
        a.push(format!("fps={num}/{den}:start_time=0,scale=-2:'min(720,ih)'"));
        a.extend(enc.args(Quality::Preview));
        // A full picture every 10 frames keeps seeking fast.
        a.extend(["-g", "10", "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart"].map(String::from));
        a.push(part.to_string_lossy().into_owned());
        ffmpeg::run(&a, source.duration, cancel, progress)
    });
    if let Err(e) = result {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    fs::rename(&part, out).map_err(|e| e.to_string())
}
