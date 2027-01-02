//! Earlier versions of every project, away from its own folder. They hold all the
//! corrections, so those survive when a whole day is deleted.
use crate::project::Project;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Versions are at least this far apart, in seconds.
const EVERY: u64 = 10 * 60;
const KEEP: usize = 10;
/// The last version of this many more days.
const DAYS: usize = 14;
const LATEST: &str = "latest.rallycut";

pub fn root() -> Option<PathBuf> {
    let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    var("RALLYCUT_BACKUPS")
        .or_else(|| var("APPDATA").map(|d| d.join("RallyCut Backups")))
        .or_else(|| var("HOME").map(|d| d.join(".local/share/rallycut-backups")))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub file: String,
    /// Seconds since 1970.
    pub at: u64,
    pub matches: usize,
    pub rallies: usize,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Versions {
    pub key: String,
    pub name: String,
    /// Newest first.
    pub list: Vec<Version>,
}

/// The first video tells projects apart, wherever they are. Without one there's nothing to lose.
fn key(p: &Project) -> Option<String> {
    let id: String = p.sources.first()?.id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    (!id.is_empty()).then_some(id)
}
fn times(dir: &Path) -> Vec<u64> {
    let mut t: Vec<u64> = fs::read_dir(dir).into_iter().flatten().flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".rallycut")?.parse().ok()).collect();
    t.sort_unstable_by(|a, b| b.cmp(a));
    t
}

/// Called after every save. Problems here must never get in the way of saving.
/// With `keep`, what was there before becomes a version however new the last one is.
pub fn store(root: &Path, project: &Path, p: &Project, now: u64, keep: bool) -> Option<()> {
    let dir = root.join(key(p)?);
    fs::create_dir_all(&dir).ok()?;
    let latest = dir.join(LATEST);
    // What was there before becomes a version of its own from time to time.
    if latest.is_file() && (keep || times(&dir).first().is_none_or(|t| now.saturating_sub(*t) >= EVERY)) {
        let _ = fs::rename(&latest, dir.join(format!("{now}.rallycut")));
    }
    let part = dir.join("latest.tmp");
    fs::write(&part, serde_json::to_vec(p).ok()?).and_then(|_| fs::rename(&part, &latest)).ok()?;
    let _ = fs::write(dir.join("where.txt"), project.to_string_lossy().as_bytes());
    let mut days = Vec::new();
    for t in times(&dir).into_iter().skip(KEEP) {
        let day = t / 86400;
        if days.contains(&day) || days.len() >= DAYS {
            let _ = fs::remove_file(dir.join(format!("{t}.rallycut")));
        } else {
            days.push(day);
        }
    }
    Some(())
}

/// Projects from before there were versions get their first one when they are opened.
pub fn first(root: &Path, project: &Path, p: &Project, now: u64) {
    if key(p).is_some_and(|k| !root.join(k).join(LATEST).is_file()) {
        store(root, project, p, now, false);
    }
}

fn versions_in(dir: &Path) -> Option<Versions> {
    let mut name = String::new();
    let mut files: Vec<(String, u64)> = times(dir).into_iter().map(|t| (format!("{t}.rallycut"), t)).collect();
    let written = fs::metadata(dir.join(LATEST)).ok().and_then(|m| m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok());
    if let Some(at) = written {
        files.insert(0, (LATEST.into(), at.as_secs()));
    }
    let list: Vec<Version> = files.into_iter().filter_map(|(file, at)| {
        let p = Project::read(&dir.join(&file)).ok()?;
        if name.is_empty() {
            name = p.name.clone();
        }
        Some(Version { file, at, matches: p.matches.len(), rallies: p.matches.iter().map(|m| m.rallies.len()).sum() })
    }).collect();
    let key = dir.file_name()?.to_string_lossy().into_owned();
    (!list.is_empty()).then_some(Versions { key, name, list })
}
/// The versions of an open project, or of one that is gone and was last saved at this path.
pub fn versions(root: &Path, project: &Path, p: Option<&Project>) -> Option<Versions> {
    if let Some(p) = p {
        return versions_in(&root.join(key(p)?));
    }
    fs::read_dir(root).ok()?.flatten().map(|e| e.path())
        .filter(|d| fs::read_to_string(d.join("where.txt")).is_ok_and(|w| Path::new(&w) == project))
        .max_by_key(|d| fs::metadata(d.join(LATEST)).and_then(|m| m.modified()).ok())
        .and_then(|d| versions_in(&d))
}
pub fn load(root: &Path, key: &str, file: &str) -> Result<Project, String> {
    let plain = |s: &str| !s.is_empty() && s != ".." && !s.contains(['/', '\\', ':']);
    if !plain(key) || !plain(file) {
        return Err("This version isn't there any more.".into());
    }
    Project::read(&root.join(key).join(file))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(name: &str) -> Project {
        serde_json::from_value(serde_json::json!({ "version": 1, "name": name, "matches": [], "margins": { "before": 1, "after": 1 },
            "sources": [{ "id": "a-0", "path": "/videos/a.mp4", "duration": 1, "width": 1, "height": 1, "fpsNum": 1, "fpsDen": 1, "hasAudio": false, "created": null }] })).unwrap()
    }

    #[test]
    fn versions_are_kept_apart_from_the_project() {
        let t = tempfile::tempdir().unwrap();
        let file = t.path().join("gone/day.rallycut");
        let start = 1_800_000_000 / 86400 * 86400;
        for i in 0..400 {
            // Saved every 5 minutes, for a day and a half.
            store(t.path(), &file, &day(&format!("save {i}")), start + i * 300, false).unwrap();
        }
        first(t.path(), Path::new("/elsewhere"), &day("other"), start);
        let v = versions(t.path(), &file, None).unwrap();
        assert_eq!(v.name, "save 399");
        assert_eq!(v.list.len(), 1 + KEEP + 2);
        assert!(v.list[1].at > v.list[2].at);
        let back = load(t.path(), &v.key, &v.list[1].file).unwrap();
        assert!(back.name != "save 399" && back.sources[0].path == "/videos/a.mp4");
        assert_eq!(versions(t.path(), Path::new("/other"), Some(&day("x"))).unwrap().key, v.key);
        assert!(versions(t.path(), Path::new("/other"), None).is_none());
        assert!(load(t.path(), "..", "x").is_err() && load(t.path(), &v.key, "../x").is_err());
    }
}
