//! Moments where the user shows where the ball is, to train the ball model with.
//! Mostly moments where the search lost it, and some where it didn't, so that
//! training can be checked against both.
use crate::{ball, detect::Seen, ffmpeg, project::Source};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
};
use zip::{write::SimpleFileOptions, ZipWriter};

/// Moments offered for a match, and how many of them the search did follow.
const MOMENTS: usize = 150;
const FOLLOWED: usize = 35;
/// Frames shown before and after the moment, and frames saved for training.
pub const SHOWN: usize = 4;
const SAVED: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    /// Middle of the ball, as fractions of the picture.
    At(f64, f64),
    /// Behind somebody, outside the picture, or impossible to tell.
    Hidden,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Moment {
    pub source: String,
    /// Counted at the speed the ball search uses.
    pub frame: usize,
    /// Seconds from the start of the day.
    pub time: f64,
    /// The search lost the ball here.
    pub lost: bool,
    #[serde(default)]
    pub answer: Option<Answer>,
}

/// Always the same order for the same frames, but without any pattern.
fn mix(n: usize) -> u64 {
    let mut x = (n as u64).wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// Stretches of a rally in which no flight on this court was followed.
fn gaps(flights: &[(f64, f64)], serve: f64, dead: f64) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let mut end = serve;
    for &(a, b) in flights.iter().filter(|f| f.1 > serve && f.0 < dead) {
        if a > end {
            out.push((end, a));
        }
        end = end.max(b);
    }
    // After the last flight the ball is often already on the floor, so only its beginning counts.
    if dead > end {
        out.push((end, dead.min(end + 0.6)));
    }
    out.retain(|(a, b)| b - a > 0.16);
    out
}

/// One stretch of a file with its flights and rallies. All times are seconds in the file.
pub struct Stretch<'a> {
    pub source: &'a Source,
    /// Where the file starts in the day.
    pub offset: f64,
    pub flights: Vec<Seen>,
    pub rallies: Vec<(f64, f64)>,
}

pub fn moments(stretches: &[Stretch]) -> Vec<Moment> {
    let (mut lost, mut followed) = (Vec::new(), Vec::new());
    for s in stretches {
        let fps = ball::fps(s.source);
        let last = ((s.source.duration * fps) as usize).saturating_sub(SAVED + 1);
        let mut flights: Vec<_> = s.flights.iter().filter(|f| f.ours).map(|f| (f.points[0][0], f.points[f.points.len() - 1][0])).collect();
        flights.sort_by(|a, b| a.0.total_cmp(&b.0));
        let add = |list: &mut Vec<(f64, Moment)>, a: f64, b: f64, is_lost: bool| {
            let part = 0.2 + 0.6 * (mix((a * 1000.0) as usize) % 1000) as f64 / 1000.0;
            let frame = ((a + (b - a) * part) * fps).round() as usize;
            if (SAVED..last).contains(&frame) {
                list.push((b - a, Moment { source: s.source.id.clone(), frame, time: frame as f64 / fps + s.offset, lost: is_lost, answer: None }));
            }
        };
        for &(serve, dead) in &s.rallies {
            for (a, b) in gaps(&flights, serve, dead) {
                add(&mut lost, a, b, true);
            }
            for &(a, b) in flights.iter().filter(|f| f.0 >= serve && f.1 <= dead && f.1 - f.0 > 0.2) {
                add(&mut followed, a, b, false);
            }
        }
    }
    let random = |m: &(f64, Moment)| mix(m.1.frame);
    // Half are the longest gaps, which matter most, the others are spread over all of them.
    let wanted = MOMENTS - FOLLOWED;
    lost.sort_by(|a, b| b.0.total_cmp(&a.0));
    let half = lost.len().min(wanted / 2);
    lost[half..].sort_by_key(random);
    followed.sort_by_key(random);
    let mut out: Vec<_> = lost.into_iter().take(wanted).chain(followed.into_iter().take(FOLLOWED)).collect();
    // Shuffled, so that stopping early still leaves a bit of everything.
    out.sort_by_key(random);
    out.into_iter().map(|(_, m)| m).collect()
}

/// The answers live next to the project file, by match.
pub fn answers_path(project: &Path) -> PathBuf {
    let stem = project.file_stem().unwrap_or_default().to_string_lossy();
    project.with_file_name(format!("{stem}_ball_answers.json"))
}
type Stored = BTreeMap<String, Vec<Moment>>;
fn read(project: &Path) -> Result<Stored, String> {
    match fs::read(answers_path(project)) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("The file with your answers is damaged: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Stored::new()),
        Err(e) => Err(format!("Can't read your answers: {e}")),
    }
}
pub fn load(project: &Path, match_id: &str) -> Result<Option<Vec<Moment>>, String> {
    Ok(read(project)?.remove(match_id))
}
pub fn store(project: &Path, match_id: &str, moments: Vec<Moment>) -> Result<(), String> {
    let mut all = read(project)?;
    all.insert(match_id.into(), moments);
    let path = answers_path(project);
    let part = path.with_extension("part");
    fs::write(&part, serde_json::to_vec(&all).map_err(|e| e.to_string())?)
        .and_then(|_| fs::rename(&part, &path))
        .map_err(|e| format!("Can't save your answers: {e}"))
}

/// ffmpeg arguments for `2 * around + 1` frames, exactly the ones the ball search looks at.
fn frames(s: &Source, preview: &Path, frame: usize, around: usize, filter: &str) -> Vec<String> {
    let (num, den) = ball::rate(s);
    let start = frame.saturating_sub(around) as f64 / ball::fps(s);
    ["-ss", &format!("{start:.6}"), "-i", &preview.to_string_lossy(), "-an", "-vf", &format!("fps={num}/{den}:start_time=0,{filter}")].map(String::from).into()
}
fn output(args: &[String]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    ffmpeg::read_frames(args, 1 << 20, &mut |b| {
        out.extend(b);
        Ok(())
    })?;
    if out.is_empty() { Err("This moment can't be read from the preview.".into()) } else { Ok(out) }
}

/// The nine frames around a moment as one picture, three by three, for the interface.
pub fn picture(s: &Source, preview: &Path, frame: usize) -> Result<String, String> {
    let mut a = frames(s, preview, frame, SHOWN, "tile=3x3");
    a.extend(["-frames:v", "1", "-q:v", "3", "-f", "mjpeg", "-"].map(String::from));
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(output(&a)?)))
}

#[derive(Serialize)]
struct Example<'a> {
    clip: String,
    #[serde(flatten)]
    moment: &'a Moment,
    /// What the ball search found in the saved frames.
    found: Vec<Vec<[f32; 4]>>,
}

/// Everything training needs in one file: the answers, and a short piece of grey video for each.
pub fn save(out: &Path, moments: &[Moment], sources: &[(Source, PathBuf)]) -> Result<(), String> {
    let done: Vec<_> = moments.iter().filter(|m| m.answer.is_some()).collect();
    if done.is_empty() {
        return Err("Show the ball in at least one picture first.".into());
    }
    let next = AtomicUsize::new(0);
    let clips = Mutex::new(vec![Vec::new(); done.len()]);
    let error = Mutex::new(None);
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let source = |m: &Moment| sources.iter().find(|(s, _)| s.id == m.source).ok_or("A video of this match is no longer in the project.");
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(m) = done.get(i) else { return };
                let clip = source(m).map_err(String::from).and_then(|(s, preview)| {
                    let mut a = frames(s, preview, m.frame, SAVED, "scale=1024:576,hue=s=0");
                    a.extend(["-frames:v", &(2 * SAVED + 1).to_string(), "-c:v", "libx264", "-crf", "22", "-preset", "medium", "-pix_fmt", "yuv420p", "-f", "h264", "-"].map(String::from));
                    output(&a)
                });
                match clip {
                    Ok(c) => clips.lock().unwrap()[i] = c,
                    Err(e) => {
                        error.lock().unwrap().get_or_insert(e);
                        return;
                    }
                }
            });
        }
    });
    if let Some(e) = error.into_inner().unwrap() {
        return Err(e);
    }
    let part = out.with_extension("part");
    let write = || -> Result<(), Box<dyn std::error::Error>> {
        let mut zip = ZipWriter::new(File::create(&part)?);
        let options = SimpleFileOptions::default();
        let mut examples = Vec::new();
        for (i, (m, clip)) in done.iter().zip(clips.into_inner().unwrap()).enumerate() {
            let (_, preview) = source(m)?;
            let chunk = |f: usize| ball::load(preview, f / ball::CHUNK).and_then(|c| c.frames.get(f % ball::CHUNK).copied());
            let found = (m.frame - SAVED..=m.frame + SAVED)
                .map(|f| chunk(f).unwrap_or_default().iter().filter(|c| c.score > 0.0).map(|c| [c.x, c.y, c.score, c.size]).collect())
                .collect();
            let name = format!("{i:03}.h264");
            zip.start_file(&name, options.compression_method(zip::CompressionMethod::Stored))?;
            zip.write_all(&clip)?;
            examples.push(Example { clip: name, moment: m, found });
        }
        zip.start_file("answers.json", options)?;
        zip.write_all(&serde_json::to_vec_pretty(&examples)?)?;
        zip.finish()?.sync_all()?;
        Ok(())
    };
    let result = write().map_err(|e| format!("Can't save the file: {e}"));
    if result.is_err() {
        let _ = fs::remove_file(&part);
        return result;
    }
    fs::rename(&part, out).map_err(|e| format!("Can't save the file: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gaps_are_what_no_flight_covers() {
        let found = gaps(&[(0.5, 2.0), (1.5, 1.8), (2.1, 3.0), (3.4, 4.0)], 0.0, 9.0);
        // 2.0 to 2.1 is only a touch, and the long wait at the end counts for its beginning.
        assert_eq!(found, [(0.0, 0.5), (3.0, 3.4), (4.0, 4.6)]);
        assert!(gaps(&[(0.0, 5.0)], 1.0, 4.0).is_empty());
    }

    #[test]
    fn answers_are_kept_per_match() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("day.rallycut");
        assert_eq!(load(&project, "a").unwrap(), None);
        let m = |answer| Moment { source: "s".into(), frame: 40, time: 1.6, lost: true, answer };
        store(&project, "a", vec![m(Some(Answer::At(0.25, 0.5))), m(Some(Answer::Hidden)), m(None)]).unwrap();
        store(&project, "b", vec![m(None)]).unwrap();
        assert_eq!(load(&project, "a").unwrap().unwrap(), [m(Some(Answer::At(0.25, 0.5))), m(Some(Answer::Hidden)), m(None)]);
        assert_eq!(load(&project, "b").unwrap().unwrap().len(), 1);
    }
}
