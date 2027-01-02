//! Every day of filming has one folder: the project file, and around it
//! `Footage` with a folder for each camera, `Exports`, `Reports` and `Cache`.
//! Projects from before that keep their previews in `<name>_previews`.
//!
//! Nothing here ever overwrites a file, and videos are only moved within a drive.
use crate::{
    ffmpeg,
    project::{Project, Source},
};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

pub const FOOTAGE: &str = "Footage";
pub const EXPORTS: &str = "Exports";
pub const REPORTS: &str = "Reports";
pub const CACHE: &str = "Cache";
pub const MAIN: &str = "Main";

pub fn dir_of(project: &Path) -> &Path {
    project.parent().unwrap_or(Path::new("."))
}
fn old_cache(project: &Path) -> PathBuf {
    let stem = project.file_stem().unwrap_or_default().to_string_lossy();
    project.with_file_name(format!("{stem}_previews"))
}
/// Does this project live in a day folder?
pub fn is_tidy(project: &Path) -> bool {
    !old_cache(project).is_dir() && [CACHE, FOOTAGE, EXPORTS].iter().any(|d| dir_of(project).join(d).is_dir())
}
/// Where previews and the results of searches are.
pub fn cache_dir(project: &Path) -> PathBuf {
    if is_tidy(project) { dir_of(project).join(CACHE) } else { old_cache(project) }
}

/// A name that Windows accepts for a file or folder.
pub fn safe_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '-' } else { c }).collect();
    let s = s.trim().trim_end_matches(['.', ' ']).to_string();
    let first = s.split('.').next().unwrap_or_default().to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&first.as_str())
        || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")) && first.ends_with(|c: char| c.is_ascii_digit()));
    if s.is_empty() { "Untitled".into() } else if reserved { format!("{s}_") } else { s }
}
/// The path itself, or with a number if something is there already.
fn free_path(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|i| path.with_file_name(format!("{stem} ({i}){ext}"))).find(|p| !p.exists()).unwrap()
}
fn name_of(p: &Path) -> String {
    p.file_name().unwrap_or_default().to_string_lossy().into_owned()
}
fn make(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Can't create {}: {e}", dir.display()))
}
/// The same file, however its path is written.
pub fn same_file(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}
/// Both on one drive, so that moving needs no copying.
pub fn same_drive(a: &Path, b: &Path) -> bool {
    let real = |p: &Path| p.ancestors().find_map(|p| p.canonicalize().ok());
    let (Some(a), Some(b)) = (real(a), real(b)) else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        matches!((a.metadata(), b.metadata()), (Ok(a), Ok(b)) if a.dev() == b.dev())
    }
    #[cfg(not(unix))]
    {
        a.components().next() == b.components().next()
    }
}

/// Makes the folder of a new day, and returns where its project file goes.
pub fn create(place: &Path, name: &str) -> Result<PathBuf, String> {
    let name = safe_name(name);
    let dir = place.join(&name);
    if fs::read_dir(&dir).is_ok_and(|mut d| d.next().is_some()) || dir.is_file() {
        return Err(format!("There's already a folder called {name} there. Choose another name."));
    }
    for d in [&format!("{FOOTAGE}/{MAIN}"), EXPORTS, REPORTS, CACHE] {
        make(&dir.join(d))?;
    }
    Ok(dir.join(format!("{name}.rallycut")))
}

/// Where a file to be saved should go: in its folder if the project has one.
pub fn suggest(project: &Path, folder: &str, name: &str) -> Result<PathBuf, String> {
    if !is_tidy(project) {
        return Ok(PathBuf::from(name));
    }
    let dir = dir_of(project).join(folder);
    make(&dir)?;
    Ok(dir.join(name))
}

fn camera_dir(project: &Path, camera: &str) -> PathBuf {
    dir_of(project).join(FOOTAGE).join(safe_name(camera))
}
pub fn inside(dir: &Path, file: &Path) -> bool {
    matches!((dir.canonicalize(), file.canonicalize()), (Ok(d), Ok(f)) if f.starts_with(&d))
}

/// Moves videos into the folder of a camera. All of them or none.
pub fn move_in(project: &Path, camera: &str, files: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    let dir = camera_dir(project, camera);
    make(&dir)?;
    let mut steps = Steps::default();
    files.iter().map(|f| if inside(dir_of(project), f) { Ok(f.clone()) } else { steps.rename(f, free_path(dir.join(name_of(f)))) }).collect::<Result<Vec<_>, _>>().inspect(|_| steps.keep())
}
/// Copies videos there. The originals stay as they are.
pub fn copy_in(project: &Path, camera: &str, files: &[PathBuf], cancel: &AtomicBool, progress: &dyn Fn(f64)) -> Result<Vec<PathBuf>, String> {
    let dir = camera_dir(project, camera);
    make(&dir)?;
    let size = |f: &PathBuf| fs::metadata(f).map(|m| m.len()).map_err(|e| format!("Can't read {}: {e}", f.display()));
    let total = files.iter().map(size).sum::<Result<u64, _>>()?.max(1);
    let (mut done, mut out) = (0u64, Vec::new());
    for f in files {
        if inside(dir_of(project), f) {
            done += size(f)?;
            out.push(f.clone());
            continue;
        }
        let to = free_path(dir.join(name_of(f)));
        let part = free_path(to.with_extension("copying"));
        let result = copy(f, &part, cancel, &mut |n| {
            done += n;
            progress(done as f64 / total as f64);
        });
        if let Err(e) = result.and_then(|_| fs::rename(&part, &to).map_err(|e| e.to_string())) {
            let _ = fs::remove_file(&part);
            return Err(if e == ffmpeg::CANCELLED { e } else { format!("Can't copy {}: {e}", name_of(f)) });
        }
        out.push(to);
    }
    Ok(out)
}
fn copy(from: &Path, to: &Path, cancel: &AtomicBool, tell: &mut dyn FnMut(u64)) -> Result<(), String> {
    let err = |e: std::io::Error| e.to_string();
    let (mut a, mut b) = (fs::File::open(from).map_err(err)?, fs::File::create(to).map_err(err)?);
    let mut buffer = vec![0; 8 << 20];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(ffmpeg::CANCELLED.into());
        }
        let n = a.read(&mut buffer).map_err(err)?;
        if n == 0 {
            break;
        }
        b.write_all(&buffer[..n]).map_err(err)?;
        tell(n as u64);
    }
    b.sync_all().map_err(err)
}

/// Moves that are taken back when one of them fails.
#[derive(Default)]
struct Steps {
    done: Vec<(PathBuf, PathBuf)>,
    keep: std::cell::Cell<bool>,
}
impl Steps {
    fn rename(&mut self, from: &Path, to: PathBuf) -> Result<PathBuf, String> {
        // `rename` would replace a file on some systems.
        if to.exists() {
            return Err(format!("{} is there already.", to.display()));
        }
        fs::rename(from, &to).map_err(|e| format!("Can't move {}: {e}", from.display()))?;
        self.done.push((from.into(), to.clone()));
        Ok(to)
    }
    fn keep(&self) {
        self.keep.set(true);
    }
}
impl Drop for Steps {
    fn drop(&mut self) {
        if !self.keep.get() {
            for (from, to) in self.done.iter().rev() {
                let _ = fs::rename(to, from);
            }
        }
    }
}

// --- videos that were moved -----------------------------------------------------

fn videos_in(dir: &Path, deep: u32, out: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if p.is_dir() {
            if deep > 0 && ![CACHE, EXPORTS, REPORTS].contains(&name_of(&p).as_str()) {
                videos_in(&p, deep - 1, out);
            }
        } else {
            out.push(p);
        }
    }
}
/// The same recording, by its length and size of picture.
fn is_it(s: &Source, p: &Path) -> bool {
    ffmpeg::probe(p, String::new()).is_ok_and(|f| (f.duration - s.duration).abs() < 0.5 && (f.width, f.height) == (s.width, s.height))
}
fn file_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or_default().to_lowercase()
}
/// Looks for missing videos among these files, by name.
fn among(missing: &[&Source], files: &[PathBuf]) -> BTreeMap<String, PathBuf> {
    missing.iter().filter_map(|s| {
        let p = files.iter().filter(|p| name_of(p).to_lowercase() == file_name(&s.path)).find(|p| is_it(s, p))?;
        Some((s.id.clone(), p.clone()))
    }).collect()
}
pub fn missing(sources: &[Source]) -> Vec<&Source> {
    sources.iter().filter(|s| !Path::new(&s.path).is_file()).collect()
}
/// Videos that aren't where they were, but somewhere in the folder of the project.
pub fn look_around(p: &mut Project, project: &Path) {
    let all: Vec<Source> = p.all_sources().cloned().collect();
    let lost = missing(&all);
    if lost.is_empty() {
        return;
    }
    let mut files = Vec::new();
    videos_in(dir_of(project), 2, &mut files);
    p.set_paths(&among(&lost, &files));
}
/// The user showed where some missing videos are. Others are often next to them.
pub fn relink(sources: &[Source], picked: &[PathBuf]) -> BTreeMap<String, PathBuf> {
    let lost = missing(sources);
    let mut files = picked.to_vec();
    let mut dirs: Vec<&Path> = picked.iter().filter_map(|p| p.parent()).collect();
    dirs.dedup();
    dirs.iter().for_each(|d| videos_in(d, 0, &mut files));
    let mut found = among(&lost, &files);
    // Renamed ones have only their length to go by, so it has to fit one alone.
    for p in picked.iter().filter(|p| !found.values().any(|f| f == *p)).cloned().collect::<Vec<_>>() {
        let fits: Vec<_> = lost.iter().filter(|s| !found.contains_key(&s.id) && is_it(s, &p)).collect();
        if let [s] = fits[..] {
            found.insert(s.id.clone(), p);
        }
    }
    found
}

// --- free up space ----------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub path: String,
    pub camera: String,
    pub bytes: u64,
    /// Another project needs it too, so it stays.
    pub used_by: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub footage: Vec<Video>,
    /// Videos of the project that are already gone.
    pub lost: usize,
    pub previews: u64,
    pub search: u64,
    /// Everything in its `Exports` folder.
    pub exports: u64,
    /// Matches whose exported video is still where it was saved.
    pub exported: Vec<String>,
}
fn size_of(p: &Path) -> u64 {
    if p.is_dir() {
        fs::read_dir(p).into_iter().flatten().flatten().map(|e| size_of(&e.path())).sum()
    } else {
        fs::metadata(p).map_or(0, |m| m.len())
    }
}
fn footage(p: &Project, project: &Path, others: &[PathBuf]) -> Vec<Video> {
    let others: Vec<Project> = others.iter().filter(|o| !same_file(o, project)).filter_map(|o| Project::load(o).ok()).collect();
    let cameras = std::iter::once(("Main camera", &p.sources)).chain(p.views.iter().map(|v| (v.name.as_str(), &v.sources)));
    cameras.flat_map(|(name, list)| list.iter().map(move |s| (name, s))).filter(|(_, s)| Path::new(&s.path).is_file()).map(|(camera, s)| Video {
        path: s.path.clone(),
        camera: camera.into(),
        bytes: size_of(Path::new(&s.path)),
        used_by: others.iter().find(|o| o.all_sources().any(|x| same_file(Path::new(&x.path), Path::new(&s.path)))).map(|o| o.name.clone()),
    }).collect()
}
fn previews(p: &Project, project: &Path) -> Vec<PathBuf> {
    let dir = cache_dir(project);
    p.all_sources().flat_map(|s| [dir.join(format!("{}.mp4", s.id)), dir.join(format!("{}.part.mp4", s.id))]).filter(|f| f.is_file()).collect()
}
pub fn space(p: &Project, project: &Path, others: &[PathBuf]) -> Space {
    let dir = cache_dir(project);
    let shown: u64 = previews(p, project).iter().map(|f| size_of(f)).sum();
    let all = p.all_sources().collect::<Vec<_>>();
    let data: u64 = all.iter().flat_map(|s| ["ball", "newball", "people", "sound"].map(|k| size_of(&dir.join(format!("{}.{k}", s.id))))).sum();
    Space {
        lost: all.iter().filter(|s| !Path::new(&s.path).is_file()).count(),
        footage: footage(p, project, others),
        previews: shown,
        search: data,
        exports: if is_tidy(project) { size_of(&dir_of(project).join(EXPORTS)) } else { 0 },
        exported: p.matches.iter().filter(|m| m.exported.as_ref().is_some_and(|e| Path::new(&e.path).is_file())).map(|m| m.id.clone()).collect(),
    }
}

/// Keeps a deleted preview from being made again by itself.
pub fn gone_mark(preview: &Path) -> PathBuf {
    preview.with_extension("gone")
}
/// Sends the previews or the footage of a project to the Recycle Bin. Returns how much that was.
pub fn free(p: &Project, project: &Path, others: &[PathBuf], what: &str, bin: &dyn Fn(&[PathBuf]) -> Result<(), String>) -> Result<u64, String> {
    let files: Vec<PathBuf> = match what {
        "previews" => previews(p, project),
        "footage" => footage(p, project, others).into_iter().filter(|v| v.used_by.is_none()).map(|v| v.path.into()).collect(),
        _ => return Err("Nothing to delete.".into()),
    };
    let sizes: Vec<u64> = files.iter().map(|f| size_of(f)).collect();
    if !files.is_empty() {
        bin(&files)?;
    }
    if what == "previews" {
        for f in files.iter().filter(|f| !f.exists()) {
            let _ = fs::write(gone_mark(f), "");
        }
    }
    // Windows asks before it deletes what is too large for the bin, and the user can say no.
    Ok(files.iter().zip(sizes).filter(|(f, _)| !f.exists()).map(|(_, s)| s).sum())
}
pub fn to_bin(files: &[PathBuf]) -> Result<(), String> {
    trash::delete_all(files).map_err(|e| format!("Not everything could be moved to the Recycle Bin: {e}"))
}

// --- tidy up an older project --------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub folder: String,
    /// The folder is made for it. Otherwise it's the one the project is in.
    pub new: bool,
    pub moves: Vec<Move>,
    /// Videos that stay where they are, and why.
    pub stay: Vec<(String, String)>,
}
#[derive(Debug, Clone, Serialize)]
pub struct Move {
    pub from: PathBuf,
    /// Folder in the day folder, empty for the day folder itself.
    pub into: String,
    /// What it is called there.
    pub name: String,
}
pub fn plan(p: &Project, project: &Path, others: &[PathBuf]) -> Result<Plan, String> {
    if is_tidy(project) {
        return Err("This project is already tidy.".into());
    }
    let here = dir_of(project);
    let projects = fs::read_dir(here).map_err(|e| format!("Can't read {}: {e}", here.display()))?.flatten().filter(|e| e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("rallycut"))).count();
    // Its folder is already the one of the day if nothing else is in it and its videos are.
    let own = projects == 1 && here.parent().is_some() && p.sources.iter().any(|s| Path::new(&s.path).is_file() && inside(here, Path::new(&s.path)));
    let stem = project.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let folder = if own { here.to_path_buf() } else { here.join(safe_name(&stem)) };
    if !own && folder.exists() {
        return Err(format!("There's already something called {} next to the project.", name_of(&folder)));
    }
    let mut moves = Vec::new();
    let mut stay = Vec::new();
    let mut add = |from: PathBuf, into: &str, name: String| moves.push(Move { from, into: into.into(), name });
    for v in footage(p, project, others) {
        let from = PathBuf::from(&v.path);
        let camera = if v.camera == "Main camera" { MAIN.into() } else { safe_name(&v.camera) };
        if let Some(other) = v.used_by {
            stay.push((v.path, format!("also used by {other}")));
        } else if !same_drive(&from, here) {
            stay.push((v.path, "on another drive".into()));
        } else {
            let name = name_of(&from);
            add(from, &format!("{FOOTAGE}/{camera}"), name);
        }
    }
    for m in &p.matches {
        let Some(out) = m.exported.as_ref().map(|e| PathBuf::from(&e.path)).filter(|o| o.is_file() && same_drive(o, here)) else { continue };
        let stem = out.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        for f in [out.clone(), out.with_file_name(format!("{stem} thumbnail.jpg")), out.with_extension("chapters.txt")] {
            if f.is_file() {
                let name = name_of(&f);
                add(f, EXPORTS, name);
            }
        }
    }
    let old = old_cache(project);
    if old.is_dir() {
        add(old, "", CACHE.into());
    }
    if !own {
        add(project.into(), "", name_of(project));
        let answers = crate::teach::answers_path(project);
        if answers.is_file() {
            let name = name_of(&answers);
            add(answers, "", name);
        }
    }
    Ok(Plan { folder: folder.to_string_lossy().into_owned(), new: !own, moves, stay })
}
/// Carries out the plan. If anything can't be moved, everything goes back.
pub fn tidy(project: &Path, others: &[PathBuf]) -> Result<PathBuf, String> {
    let mut p = Project::load(project)?;
    let plan = plan(&p, project, others)?;
    let folder = PathBuf::from(&plan.folder);
    let mut steps = Steps::default();
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for m in &plan.moves {
        let dir = if m.into.is_empty() { folder.clone() } else { folder.join(&m.into) };
        make(&dir)?;
        if m.from.parent() == Some(dir.as_path()) && name_of(&m.from) == m.name {
            continue;
        }
        // A Cache folder has to have that name. Videos get a number if the name is taken.
        let to = dir.join(&m.name);
        let to = if m.into.is_empty() { to } else { free_path(to) };
        moved.push((m.from.clone(), steps.rename(&m.from, to)?));
    }
    for d in [&format!("{FOOTAGE}/{MAIN}"), EXPORTS, REPORTS, CACHE] {
        make(&folder.join(d))?;
    }
    let place = |path: &str| moved.iter().find(|(from, _)| from == Path::new(path)).map(|(_, to)| to.to_string_lossy().into_owned());
    for s in p.sources.iter_mut().chain(p.views.iter_mut().flat_map(|v| &mut v.sources)) {
        if let Some(to) = place(&s.path) {
            s.path = to;
        }
    }
    for e in p.matches.iter_mut().filter_map(|m| m.exported.as_mut()) {
        if let Some(to) = place(&e.path) {
            e.path = to;
        }
    }
    let file = folder.join(name_of(project));
    p.save(&file)?;
    steps.keep();
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{Exported, Margins, Match, View};

    fn source(id: &str, path: &Path) -> Source {
        Source { id: id.into(), path: path.to_string_lossy().into(), duration: 1.0, width: 64, height: 36, fps_num: 25, fps_den: 1, has_audio: false, created: None }
    }
    fn project(sources: Vec<Source>) -> Project {
        Project { version: 1, name: "Day".into(), sources, matches: vec![], margins: Margins { before: 1.0, after: 1.0 }, scoreboard: Default::default(), result: Default::default(), views: vec![] }
    }
    fn played(exported: &Path) -> Match {
        serde_json::from_value(serde_json::json!({ "id": "m", "name": "M", "teamA": "", "teamB": "", "start": 0, "end": 1, "setStarts": [], "rallies": [], "courts": [],
            "exported": Exported { path: exported.to_string_lossy().into(), at: String::new(), key: String::new() } })).unwrap()
    }
    fn write(p: &Path, text: &str) -> PathBuf {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
        p.into()
    }
    fn read(p: impl AsRef<Path>) -> String {
        fs::read_to_string(p).unwrap()
    }

    #[test]
    fn names_that_windows_accepts() {
        assert_eq!(safe_name("AVL: day 3/4. "), "AVL- day 3-4");
        assert_eq!(safe_name("con"), "con_");
        assert_eq!(safe_name(" .. "), "Untitled");
    }

    #[test]
    fn a_new_day_never_takes_over_a_folder() {
        let t = tempfile::tempdir().unwrap();
        let p = create(t.path(), "AVL Day 4").unwrap();
        assert!(is_tidy(&p) && dir_of(&p).join("Footage/Main").is_dir());
        assert_eq!(cache_dir(&p), t.path().join("AVL Day 4/Cache"));
        assert!(create(t.path(), "AVL Day 4").is_err());
    }

    #[test]
    fn videos_come_in_without_replacing_any() {
        let t = tempfile::tempdir().unwrap();
        let p = create(t.path(), "Day").unwrap();
        let (a, b) = (write(&t.path().join("one/c.mp4"), "one"), write(&t.path().join("two/c.mp4"), "two"));
        let out = move_in(&p, "Main", &[a.clone(), b.clone()]).unwrap();
        assert!(!a.exists() && read(&out[0]) == "one" && read(&out[1]) == "two");
        // One that is already there stays.
        assert_eq!(move_in(&p, "Main", &out[..1]).unwrap(), out[..1]);
        let c = write(&t.path().join("c.mp4"), "three");
        let copied = copy_in(&p, "Camera 2", &[c.clone()], &AtomicBool::new(false), &|_| {}).unwrap();
        assert!(read(&c) == "three" && read(&copied[0]) == "three");
        assert!(copy_in(&p, "Camera 2", &[c], &AtomicBool::new(true), &|_| {}).is_err());
        assert_eq!(fs::read_dir(dir_of(&p).join("Footage/Camera 2")).unwrap().count(), 1);
        // If one can't be moved, the others go back.
        let d = write(&t.path().join("d.mp4"), "four");
        assert!(move_in(&p, "Main", &[d.clone(), t.path().join("nothing.mp4")]).is_err());
        assert_eq!(read(&d), "four");
    }

    #[test]
    fn a_folder_can_be_moved() {
        let t = tempfile::tempdir().unwrap();
        let p = create(t.path(), "Day").unwrap();
        let video = write(&dir_of(&p).join("Footage/Main/a.mp4"), "a");
        let elsewhere = write(&t.path().join("b.mp4"), "b");
        let mut day = project(vec![source("a", &video), source("b", &elsewhere)]);
        day.matches.push(played(&write(&dir_of(&p).join("Exports/M.mp4"), "m")));
        day.save(&p).unwrap();
        assert!(read(&p).contains("\"Footage/Main/a.mp4\"") && read(&p).contains("\"Exports/M.mp4\""));
        fs::rename(t.path().join("Day"), t.path().join("Renamed")).unwrap();
        let moved = Project::load(&t.path().join("Renamed/Day.rallycut")).unwrap();
        assert_eq!(read(&moved.sources[0].path), "a");
        assert_eq!(Path::new(&moved.sources[1].path), elsewhere);
        assert_eq!(read(&moved.matches[0].exported.as_ref().unwrap().path), "m");
    }

    #[test]
    fn tidying_moves_everything_or_nothing() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        let p = d.join("day.rallycut");
        let (a, b, out) = (write(&d.join("raw/a.mp4"), "a"), write(&d.join("raw/b.mp4"), "b"), write(&d.join("done/M.mp4"), "m"));
        write(&d.join("done/M.chapters.txt"), "c");
        write(&d.join("day_previews/a.mp4"), "preview");
        write(&d.join("day_ball_answers.json"), "{}");
        write(&d.join("note.txt"), "mine");
        let mut day = project(vec![source("a", &a)]);
        day.views.push(View { id: "v".into(), name: "Camera 2".into(), sources: vec![source("b", &b)], links: vec![], manual: false });
        day.matches.push(played(&out));
        day.save(&p).unwrap();
        // Another project in the same folder, which needs one of the videos.
        let other = d.join("other.rallycut");
        project(vec![source("b", &b)]).save(&other).unwrap();
        let q = plan(&day, &p, &[p.clone(), other.clone()]).unwrap();
        assert!(q.new && q.stay.len() == 1 && q.stay[0].1.contains("also used"));

        // Something is in the way, so nothing may change.
        fs::create_dir(d.join("day")).unwrap();
        assert!(tidy(&p, &[]).is_err());
        assert!(a.exists() && p.exists());
        fs::remove_dir(d.join("day")).unwrap();

        let to = tidy(&p, std::slice::from_ref(&other)).unwrap();
        assert_eq!(to, d.join("day/day.rallycut"));
        assert!(!p.exists() && !a.exists() && b.exists() && is_tidy(&to));
        let now = Project::load(&to).unwrap();
        assert_eq!(read(&now.sources[0].path), "a");
        assert_eq!(Path::new(&now.sources[0].path), d.join("day/Footage/Main/a.mp4"));
        assert_eq!(Path::new(&now.views[0].sources[0].path), b);
        assert_eq!(read(d.join("day/Exports/M.chapters.txt")), "c");
        assert_eq!(read(cache_dir(&to).join("a.mp4")), "preview");
        assert!(d.join("day/day_ball_answers.json").exists() && read(d.join("note.txt")) == "mine");
        assert!(plan(&now, &to, &[]).is_err());
    }

    #[test]
    fn a_folder_that_holds_only_this_day_is_kept() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("day.rallycut");
        let a = write(&t.path().join("a.mp4"), "a");
        project(vec![source("a", &a)]).save(&p).unwrap();
        assert_eq!(tidy(&p, &[]).unwrap(), p);
        assert_eq!(read(t.path().join("Footage/Main/a.mp4")), "a");
        assert_eq!(read(&Project::load(&p).unwrap().sources[0].path), "a");
    }

    #[test]
    fn only_what_was_asked_for_is_deleted() {
        let t = tempfile::tempdir().unwrap();
        let p = create(t.path(), "Day").unwrap();
        let (a, b) = (write(&dir_of(&p).join("Footage/Main/a.mp4"), "aaaa"), write(&t.path().join("b.mp4"), "bb"));
        let day = project(vec![source("a", &a), source("b", &b)]);
        day.save(&p).unwrap();
        let other = t.path().join("other.rallycut");
        project(vec![source("x", &b)]).save(&other).unwrap();
        let cache = cache_dir(&p);
        let (preview, data) = (write(&cache.join("a.mp4"), "ppp"), write(&cache.join("a.ball/00000.bin"), "d"));
        let strange = write(&cache.join("else.mp4"), "?");
        let others = [p.clone(), other];
        let s = space(&day, &p, &others);
        assert_eq!((s.footage.len(), s.previews, s.search, s.lost), (2, 3, 1, 0));
        assert!(s.footage[0].used_by.is_none() && s.footage[1].used_by.is_some());
        let delete = |f: &[PathBuf]| -> Result<(), String> { f.iter().for_each(|f| fs::remove_file(f).unwrap()); Ok(()) };
        assert_eq!(free(&day, &p, &others, "previews", &delete), Ok(3));
        assert!(!preview.exists() && gone_mark(&preview).exists() && data.exists() && strange.exists() && a.exists());
        assert_eq!(free(&day, &p, &others, "footage", &delete), Ok(4));
        // The other project still needs that one.
        assert!(!a.exists() && b.exists());
        assert!(free(&day, &p, &others, "everything", &delete).is_err());
    }

    #[test]
    fn the_recycle_bin_works() {
        let t = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
        let f = write(&t.path().join("rallycut test.txt"), "x");
        to_bin(std::slice::from_ref(&f)).unwrap();
        assert!(!f.exists());
    }
}
