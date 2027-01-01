//! One file with what is needed to study a detection result elsewhere: the
//! results as text, the marked rallies, where the ball and the people were, and
//! when it whistled. No pictures and no sound.
use crate::{
    ball, people,
    project::{Project, Source},
    sound,
};
use std::{
    fs::File,
    io::Write,
    path::{Path, PathBuf},
};
use zip::{write::SimpleFileOptions, ZipWriter};

/// `parts`: each file the match covers, its preview, and the stretch of it.
/// Unpacked, the report is a project that `examples/eval.rs` can score.
pub fn save(out: &Path, text: &str, project: &Project, match_id: &str, parts: &[(Source, PathBuf, f64, f64)]) -> Result<(), String> {
    let mut p = project.clone();
    p.matches.retain(|m| m.id == match_id);
    for s in p.sources.iter_mut().chain(p.views.iter_mut().flat_map(|v| &mut v.sources)) {
        // Only the file name: folder names are nobody else's business.
        s.path = s.path.rsplit(['/', '\\']).next().unwrap_or_default().to_owned();
    }
    let part = out.with_extension("part");
    let write = || -> Result<(), Box<dyn std::error::Error>> {
        let mut zip = ZipWriter::new(File::create(&part)?);
        let options = SimpleFileOptions::default();
        zip.start_file("results.txt", options)?;
        zip.write_all(text.as_bytes())?;
        zip.start_file("match.rallycut", options)?;
        zip.write_all(serde_json::to_string_pretty(&p)?.as_bytes())?;
        for (s, preview, from, to) in parts {
            for i in ball::chunks(s, *from, *to) {
                let mut chunk = ball::load(preview, i).ok_or("The search hasn't finished for this match.")?;
                chunk.thumbs.clear();
                zip.start_file(format!("match_previews/{}.ball/{i:05}.bin", s.id), options)?;
                zip.write_all(&ball::encode(&chunk))?;
                if let Some(mut chunk) = ball::load_from(preview, ball::Model::Second, i) {
                    chunk.thumbs.clear();
                    zip.start_file(format!("match_previews/{}.newball/{i:05}.bin", s.id), options)?;
                    zip.write_all(&ball::encode(&chunk))?;
                }
            }
            // Where people stood and when it whistled. Missing for matches searched by an older version.
            for i in people::chunks(s, *from, *to) {
                if let Some(frames) = people::load(preview, i) {
                    zip.start_file(format!("match_previews/{}.people/{i:05}.bin", s.id), options)?;
                    zip.write_all(&people::encode(&frames))?;
                }
            }
            for i in sound::pieces(s, *from, *to) {
                if let Some(found) = sound::load(preview, i) {
                    zip.start_file(format!("match_previews/{}.sound/{i:05}.json", s.id), options)?;
                    zip.write_all(&serde_json::to_vec(&found)?)?;
                }
            }
        }
        zip.finish()?.sync_all()?;
        Ok(())
    };
    let result = write().map_err(|e| format!("Can't save the report: {e}"));
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
        return result;
    }
    std::fs::rename(&part, out).map_err(|e| format!("Can't save the report: {e}"))
}
