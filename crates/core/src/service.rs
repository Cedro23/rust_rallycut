//! The commands the interface can call. The desktop app and the development
//! server share this, so both behave the same.
use crate::{
    backup, ball,
    cues::{self, Cues},
    detect, export, ffmpeg, folder,
    jobs::{Done, Jobs},
    judge,
    people, preview,
    project::{Court, Project, Rally, Source, View},
    net,
    report, sound, sync, teach,
    views::{self, Compared, Sighting},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
pub struct Service {
    pub jobs: Jobs,
}

fn parse<T: DeserializeOwned>(v: Value) -> Result<T, String> {
    serde_json::from_value(v).map_err(|e| format!("Bad request: {e}"))
}
fn reply(v: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct PathArg {
    path: PathBuf,
}
#[derive(Deserialize)]
struct SaveArg {
    path: PathBuf,
    project: Project,
}
#[derive(Deserialize)]
struct ProbeArg {
    paths: Vec<PathBuf>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewArg {
    project_path: PathBuf,
    sources: Vec<Source>,
    /// Just because the project was opened. Leaves out what can't or shouldn't be made.
    #[serde(default)]
    auto: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateArg {
    place: PathBuf,
    project: Project,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SuggestArg {
    project_path: PathBuf,
    folder: String,
    name: String,
}
#[derive(Deserialize)]
struct FilesArg {
    /// The folder they would go to, or the project.
    near: PathBuf,
    paths: Vec<PathBuf>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BringInArg {
    project_path: PathBuf,
    camera: String,
    paths: Vec<PathBuf>,
    copy: bool,
}
#[derive(Deserialize)]
struct RelinkArg {
    sources: Vec<Source>,
    paths: Vec<PathBuf>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpaceArg {
    project_path: PathBuf,
    /// The other projects that the user has, which may need the same videos.
    #[serde(default)]
    others: Vec<PathBuf>,
    #[serde(default)]
    what: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VersionArg {
    project_path: PathBuf,
    key: String,
    file: String,
    /// Bring it back in a new day folder there, because its own is gone.
    #[serde(default)]
    place: Option<PathBuf>,
}
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}
/// Saves a project, and a version of it somewhere else.
fn save(path: &Path, p: &Project, keep: bool) -> Result<(), String> {
    p.save(path)?;
    if let Some(root) = backup::root() {
        backup::store(&root, path, p, now(), keep);
    }
    Ok(())
}
#[derive(Deserialize)]
struct IdArg {
    id: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportArg {
    project: Project,
    match_id: String,
    #[serde(default)]
    out: PathBuf,
    keep_rate: bool,
    #[serde(default)]
    overlay: export::Overlay,
    /// Shown at the end.
    result: Option<export::ResultScreen>,
}
#[derive(Deserialize)]
struct SavePictureArg {
    /// In base64.
    image: String,
    out: PathBuf,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetectArg {
    project_path: PathBuf,
    project: Project,
    match_id: String,
    #[serde(default)]
    threshold: Option<f64>,
    /// Look from this extra camera instead of the main one.
    #[serde(default)]
    view: Option<String>,
    /// Put together what all cameras see.
    #[serde(default)]
    together: bool,
}
impl DetectArg {
    fn seen_from(&self, view: Option<&View>) -> DetectArg {
        DetectArg { view: view.map(|v| v.id.clone()), together: false, ..self.clone() }
    }
    fn view(&self) -> Result<Option<&View>, String> {
        self.view.as_ref().map(|id| self.project.views.iter().find(|v| v.id == *id).ok_or_else(|| "This camera is no longer in the project.".to_string())).transpose()
    }
    fn courts(&self) -> Result<&[Court], String> {
        let m = self.project.find_match(&self.match_id)?;
        Ok(match &self.view {
            None => &m.courts,
            Some(id) => m.view_courts.get(id).map_or(&[], Vec::as_slice),
        })
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncArg {
    project_path: PathBuf,
    project: Project,
    view: String,
}

#[derive(Deserialize)]
struct ReportArg {
    out: PathBuf,
    text: String,
    #[serde(flatten)]
    detect: DetectArg,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StillArg {
    project_path: PathBuf,
    source: Source,
    time: f64,
    /// Full size, from the original.
    #[serde(default)]
    full: bool,
}
#[derive(Deserialize)]
struct EngineArg {
    card: bool,
}
#[derive(Deserialize)]
struct PictureArg {
    source: String,
    frame: usize,
    #[serde(flatten)]
    detect: DetectArg,
}
#[derive(Deserialize)]
struct AnswersArg {
    moments: Vec<teach::Moment>,
    #[serde(default)]
    out: PathBuf,
    #[serde(flatten)]
    detect: DetectArg,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Detected {
    rallies: Vec<Rally>,
    /// Probably not rallies, so the user decides.
    maybe: Vec<Rally>,
    /// Compared with the rallies already in the match, if there are any.
    stats: Option<detect::Stats>,
    /// Moments when the camera seems to have moved without a new court setup.
    camera_moved: Vec<f64>,
    /// People and whistles were used too. False for matches searched by an older version.
    cues: bool,
    /// Both ball models were used. False for matches searched by an older version.
    both_models: bool,
    /// The teams were ready to play, but no rally was found.
    waiting: Vec<f64>,
    /// The main camera alone, each extra one alone, and all together. Empty with one camera.
    compared: Vec<Compared>,
    /// What is wrong with an extra camera: its name and why it can't help, or not fully.
    missing: Vec<(String, String)>,
}

#[derive(Deserialize)]
struct SightArg {
    from: f64,
    to: f64,
    #[serde(flatten)]
    detect: DetectArg,
}

/// What the search sees during a short part of a match. Times count from the start of the day.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sight {
    /// Every place that looked like a ball: time, then x, y, certainty and width for each.
    spots: Vec<(f64, Vec<[f32; 4]>)>,
    flights: Vec<detect::Seen>,
    nets: Vec<(f64, [[f64; 2]; 4])>,
    /// Twice a second: time, then left, top, width, height, certainty, and 1 when on our court.
    people: Vec<(f64, Vec<[f32; 6]>)>,
    /// When the teams stood waiting.
    ready: Vec<[f64; 2]>,
    /// When the referee whistled.
    whistles: Vec<[f64; 2]>,
}

fn sight(a: &SightArg) -> Result<Sight, String> {
    let cams = cameras(&a.detect)?;
    let mut out = Sight { spots: vec![], flights: vec![], nets: cams.iter().map(|(t, c)| (*t, c.net())).collect(), people: vec![], ready: vec![], whistles: vec![] };
    if let Some(Watched { cues: c, .. }) = match_cues(&a.detect, &cams)? {
        let near = |from: f64, to: f64| to > a.from - 5.0 && from < a.to + 5.0;
        out.ready = c.ready.iter().filter(|r| near(r.from, r.to)).map(|r| [r.from, r.to]).collect();
        out.whistles = c.whistles.iter().filter(|w| near(w.from, w.to)).map(|w| [w.from, w.to]).collect();
    }
    for (s, preview, from, to, offset) in parts(&a.detect)? {
        // Some extra on both sides, so that flights aren't cut off.
        let (lo, hi) = ((a.from - offset - 5.0).max(from), (a.to - offset + 5.0).min(to));
        if hi <= lo {
            continue;
        }
        let (t0, frames, _) = detect::gather(&s, &preview, lo, hi).ok_or("The search hasn't finished for this match.")?;
        let fps = ball::fps(&s);
        let wanted = a.from..a.to;
        for (i, f) in frames.iter().enumerate() {
            let t = t0 + offset + i as f64 / fps;
            if wanted.contains(&t) {
                out.spots.push((t, f.iter().filter(|c| c.score > 0.0).map(|c| [c.x, c.y, c.score, c.size]).collect()));
            }
        }
        if let Some((p0, people, _)) = cues::load(&s, &preview, lo, hi) {
            for (i, f) in people.iter().enumerate() {
                let t = p0 + offset + i as f64 / people::RATE;
                if wanted.contains(&t) {
                    let cam = cams.iter().rev().find(|(c, _)| *c <= t).map_or(&cams[0].1, |(_, c)| c);
                    out.people.push((t, f.iter().filter(|p| p[4] > 0.3).map(|p| [p[0], p[1], p[2], p[3], p[4], cues::on_court(cam, p) as u8 as f32]).collect()));
                }
            }
        }
        let local: Vec<_> = cams.iter().map(|(t, c)| (t - offset - t0, c.clone())).collect();
        for mut f in detect::seen(&frames, fps, &local) {
            f.points.iter_mut().for_each(|p| p[0] += t0 + offset);
            // Each flight belongs to the part it starts in.
            if f.points.first().is_some_and(|p| wanted.contains(&p[0])) {
                out.flights.push(f);
            }
        }
    }
    Ok(out)
}

/// The parts of each file that a match covers: file, its preview, times in the file, and its offset in the day.
fn parts(a: &DetectArg) -> Result<Vec<(Source, PathBuf, f64, f64, f64)>, String> {
    let m = a.project.find_match(&a.match_id)?;
    if let Some(v) = a.view()? {
        return view_parts(a, v);
    }
    let mut offset = 0.0;
    let mut out = Vec::new();
    for s in &a.project.sources {
        let (from, to) = ((m.start - offset).max(0.0), (m.end - offset).min(s.duration));
        if to > from {
            let p = preview::path_for(&a.project_path, s);
            if !p.is_file() {
                return Err("Wait until the previews of this match are ready.".into());
            }
            out.push((s.clone(), p, from, to, offset));
        }
        offset += s.duration;
    }
    Ok(out)
}

/// The same for an extra camera. Its own offset in the day is right for the middle of the
/// match, where a clock that runs a little off makes the least difference.
fn view_parts(a: &DetectArg, v: &View) -> Result<Vec<(Source, PathBuf, f64, f64, f64)>, String> {
    let m = a.project.find_match(&a.match_id)?;
    let mut day = 0.0;
    let mut out = Vec::new();
    for main in &a.project.sources {
        let (lo, hi) = (m.start.max(day), m.end.min(day + main.duration));
        for l in v.links.iter().filter(|l| l.main == main.id && hi > lo) {
            let Some(s) = v.sources.iter().find(|s| s.id == l.extra) else { continue };
            let local = |t: f64| ((t - day - l.at) / (1.0 + l.drift)).clamp(0.0, s.duration);
            let (from, to) = (local(lo), local(hi));
            if to - from < 1.0 {
                continue;
            }
            let p = preview::path_for(&a.project_path, s);
            if !p.is_file() {
                return Err("Its previews aren't ready yet.".into());
            }
            out.push((s.clone(), p, from, to, day + l.at + l.drift * (from + to) / 2.0));
        }
        day += main.duration;
    }
    out.sort_by(|a, b| (a.2 + a.4).total_cmp(&(b.2 + b.4)));
    if out.is_empty() {
        return Err(if v.links.is_empty() { "It isn't matched with the main camera yet." } else { "It didn't film this match." }.into());
    }
    Ok(out)
}

fn cameras(a: &DetectArg) -> Result<Vec<(f64, detect::Camera)>, String> {
    let courts = a.courts()?;
    if courts.is_empty() {
        return Err(if a.view.is_some() { "The court isn't marked in its picture." } else { "Mark the court first." }.into());
    }
    let s = a.view()?.map_or(&a.project.sources, |v| &v.sources).first().ok_or("There are no videos.")?;
    let aspect = s.width as f64 / s.height.max(1) as f64;
    courts.iter().map(|c| Ok((c.from, detect::Camera::from_court(&c.corners, aspect)?))).collect()
}

/// Waiting players and the referee's whistles, in day time. None if the search hasn't looked at them yet.
fn match_cues(a: &DetectArg, cams: &[(f64, detect::Camera)]) -> Result<Option<Watched>, String> {
    let (mut ready, mut near, mut out) = (Vec::new(), Vec::new(), Watched::default());
    for (s, preview, from, to, offset) in parts(a)? {
        let Some((t0, frames, heard)) = cues::load(&s, &preview, from, to) else { return Ok(None) };
        let camera = |t: f64| cams.iter().rev().find(|(c, _)| *c <= t + t0 + offset).map_or(&cams[0].1, |(_, c)| c);
        let aspect = s.width as f64 / s.height.max(1) as f64;
        let inside = |r: &cues::Ready| r.to > from && r.to < to;
        ready.extend(cues::ready(&frames, aspect, &camera).into_iter().map(|r| r.later(t0)).filter(inside).map(|r| r.later(offset)));
        near.extend(cues::near_half(&frames, &camera).into_iter().map(|n| [n[0] + t0 + offset, n[1], n[2]]));
        out.moments.extend(judge::moments(&frames, aspect, &camera).into_iter().map(|m| judge::Moment { t: m.t + t0 + offset, ..m }));
        out.heard.extend(heard.into_iter().map(|w| sound::Whistle { from: w.from + offset, to: w.to + offset, ..w }));
    }
    let whistles = cues::ours(&out.heard, &ready);
    out.cues = Cues { ready, whistles, near };
    Ok(Some(out))
}

/// The pictures of a match in which the user shows the ball. Once chosen, they stay the same.
fn teach_moments(a: &DetectArg) -> Result<Vec<teach::Moment>, String> {
    if let Some(m) = teach::load(&a.project_path, &a.match_id)? {
        return Ok(m);
    }
    let cams = cameras(a)?;
    let rallies = &a.project.find_match(&a.match_id)?.rallies;
    if rallies.is_empty() {
        return Err("Find the rallies of this match first.".into());
    }
    let parts = parts(a)?;
    let mut stretches = Vec::new();
    for (s, preview, from, to, offset) in &parts {
        let (t0, frames, _) = detect::gather(s, preview, *from, *to).ok_or("Find the rallies of this match first.")?;
        let local: Vec<_> = cams.iter().map(|(t, c)| (t - offset - t0, c.clone())).collect();
        let mut flights = detect::seen(&frames, ball::fps(s), &local);
        flights.iter_mut().flat_map(|f| &mut f.points).for_each(|p| p[0] += t0);
        let rallies = rallies.iter().map(|r| (r.serve - offset, r.dead - offset)).filter(|r| r.0 >= *from && r.1 <= *to).collect();
        stretches.push(teach::Stretch { source: s, offset: *offset, flights, rallies });
    }
    Ok(teach::moments(&stretches))
}

/// What one camera found on its own.
struct One {
    rallies: Vec<Sighting>,
    /// The teams were clearly waiting until here.
    ready: Vec<f64>,
    cues: bool,
    thumbs: Vec<(f64, Vec<u8>)>,
    /// The stretches of the day that it filmed.
    covers: Vec<[f64; 2]>,
}
/// What people and sound tell about a match.
#[derive(Default)]
struct Watched {
    cues: Cues,
    /// All whistles, also those of other courts.
    heard: Vec<sound::Whistle>,
    moments: Vec<judge::Moment>,
}

/// What one camera makes of the match, with everything it has.
fn one(a: &DetectArg, threshold: f64) -> Result<One, String> {
    let (mut out, evidence) = look(a, threshold)?;
    if out.cues {
        judge::check(&mut out.rallies, &evidence);
    }
    Ok(out)
}
/// The same before the second look, with what that needs.
fn look(a: &DetectArg, threshold: f64) -> Result<(One, judge::Evidence), String> {
    let watched = match_cues(a, &cameras(a)?)?;
    let searched = watched.is_some();
    let Watched { cues, heard, moments } = watched.unwrap_or_default();
    let (mut out, plays) = one_with(a, threshold, ball::Model::First, &cues)?;
    let brief = |o: &One| o.rallies.iter().map(|s| [s.rally.serve, s.rally.dead, s.score]).collect::<Vec<_>>();
    let mut evidence = judge::Evidence { plays: [plays, vec![]], found: [brief(&out), vec![]], heard, moments, cues };
    if both_models(a)? {
        let (second, plays) = one_with(a, threshold, ball::Model::Second, &evidence.cues)?;
        out.rallies = views::agree(&out.rallies, &second.rallies, threshold, &evidence.cues.ready);
        (evidence.plays[1], evidence.found[1]) = (plays, brief(&second));
    }
    out.cues = searched;
    Ok((out, evidence))
}
/// Was the match searched with the second ball model too? Older versions only had one.
fn both_models(a: &DetectArg) -> Result<bool, String> {
    Ok(parts(a)?.iter().all(|(s, p, from, to, _)| ball::chunks(s, *from, *to).all(|i| ball::load_from(p, ball::Model::Second, i).is_some())))
}
/// What the search finds with one ball model, and the flights it's made of.
fn one_with(a: &DetectArg, threshold: f64, model: ball::Model, with: &Cues) -> Result<(One, Vec<detect::Play>), String> {
    let m = a.project.find_match(&a.match_id)?;
    let cams = cameras(a)?;
    let mut out = One { rallies: vec![], ready: with.ready.iter().filter(|r| with.sure(r)).map(|r| r.to).collect(), cues: false, thumbs: vec![], covers: vec![] };
    let mut plays = Vec::new();
    for (s, preview, from, to, offset) in parts(a)? {
        let (t0, frames, pictures) = detect::gather_from(&s, &preview, model, from, to).ok_or("The search hasn't finished for this match.")?;
        out.covers.push([from + offset, to + offset]);
        out.thumbs.extend(pictures.into_iter().map(|(t, p)| (t + offset, p)).filter(|(t, _)| (m.start - 15.0..m.end).contains(t)));
        let local: Vec<_> = cams.iter().map(|(t, c)| (t - offset - t0, c.clone())).collect();
        let (found, seen) = detect::search(&frames, ball::fps(&s), &local, threshold, &with.since(t0 + offset));
        plays.extend(seen.into_iter().map(|f| detect::Play { from: f.from + t0 + offset, to: f.to + t0 + offset, ..f }));
        for f in found {
            let mut r = f.rally(format!("a{:x}", ((f.serve + t0 + offset) * 1000.0) as u64), t0 + offset, threshold);
            r.serve = r.serve.max(m.start);
            r.dead = r.dead.min(m.end);
            if r.dead - r.serve > 0.3 {
                out.rallies.push(Sighting { rally: r, score: f.score, alone: f.alone, real: 1.0 });
            }
        }
    }
    // Usually the teams wait or the referee whistles before a serve. Where that
    // holds for this match, a rally without either is worth a look.
    let backed = out.rallies.iter().filter(|r| !r.alone).count();
    if backed >= 8 && backed * 10 >= out.rallies.len() * 7 {
        for r in &mut out.rallies {
            r.rally.flagged |= r.alone;
        }
    }
    Ok((out, plays))
}

/// For training the second look: what it sees of every match, next to the rallies
/// that the user corrected.
pub fn examples(path: &Path) -> Result<Value, String> {
    let project = Project::load(path)?;
    let mut out = Vec::new();
    for m in &project.matches {
        let a = DetectArg { project_path: path.into(), project: project.clone(), match_id: m.id.clone(), threshold: None, view: None, together: false };
        let (one, evidence) = look(&a, detect::DEFAULT_THRESHOLD)?;
        let rallies: Vec<_> = one.rallies.iter().zip(evidence.look(&one.rallies)).map(|(s, l)| {
            let marked = m.rallies.iter().find(|r| r.dead.min(s.rally.dead) - r.serve.max(s.rally.serve) > 0.3);
            json!({
                "serve": s.rally.serve, "dead": s.rally.dead, "marked": marked.map(|r| [r.serve, r.dead]), "flagged": s.rally.flagged,
                "p": judge::real(&l), "shorter": judge::shorter(s.rally.dead, &l), "look": l,
            })
        }).collect();
        out.push(json!({ "name": m.name, "start": m.start, "marked": m.rallies.iter().map(|r| [r.serve, r.dead]).collect::<Vec<_>>(), "rallies": rallies }));
    }
    Ok(Value::from(out))
}
fn detected(a: &DetectArg) -> Result<Detected, String> {
    let m = a.project.find_match(&a.match_id)?;
    let threshold = a.threshold.unwrap_or(detect::DEFAULT_THRESHOLD);
    let main = one(&a.seen_from(None), threshold)?;
    let mut all = main.rallies.clone();
    let mut ready = main.ready.clone();
    let list = |s: &[Sighting]| s.iter().filter(|s| s.real >= judge::MAYBE).map(|s| s.rally.clone()).collect::<Vec<Rally>>();
    let stats = |r: &[Rally]| (!m.rallies.is_empty()).then(|| detect::compare(r, &m.rallies));
    let (mut compared, mut missing) = (Vec::new(), Vec::new());
    if a.together {
        for v in &a.project.views {
            match one(&a.seen_from(Some(v)), threshold) {
                Ok(extra) => {
                    for t in moved(&extra.thumbs, a.seen_from(Some(v)).courts()?, m.end) {
                        let t = (t - m.start) as u64;
                        missing.push((v.name.clone(), format!("It seems to have moved around {}:{:02}. Mark its court again from there.", t / 60, t % 60)));
                    }
                    let covers = |t: f64| extra.covers.iter().any(|c| (c[0]..c[1]).contains(&t));
                    let opposite = views::opposite(&main.rallies, &extra.rallies);
                    all = views::join(&all, &extra.rallies, opposite, &covers, threshold);
                    ready.extend(extra.ready.iter().filter(|t| !main.ready.iter().any(|u| (*t - u).abs() < 4.0)));
                    let r = list(&extra.rallies);
                    compared.push(Compared { name: v.name.clone(), rallies: r.len(), stats: stats(&r) });
                }
                Err(e) => missing.push((v.name.clone(), e)),
            }
        }
        if !compared.is_empty() {
            let r = list(&main.rallies);
            compared.insert(0, Compared { name: "Main camera".into(), rallies: r.len(), stats: stats(&r) });
            let r = list(&all);
            compared.push(Compared { name: "Together".into(), rallies: r.len(), stats: stats(&r) });
        }
    }
    let rallies = list(&all);
    let maybe: Vec<Rally> = all.iter().filter(|s| s.real < judge::MAYBE).map(|s| s.rally.clone()).collect();
    ready.sort_by(f64::total_cmp);
    let waiting = ready.into_iter().filter(|t| !rallies.iter().chain(&maybe).any(|r| r.serve - 4.0 < *t && *t < r.dead + 2.0)).collect();
    let camera_moved = moved(&main.thumbs, &m.courts, m.end);
    Ok(Detected { stats: stats(&rallies), rallies, maybe, camera_moved, cues: main.cues, both_models: both_models(&a.seen_from(None))?, waiting, compared, missing })
}

/// When the camera no longer stood as it did when the court was marked.
fn moved(thumbs: &[(f64, Vec<u8>)], courts: &[Court], end: f64) -> Vec<f64> {
    courts.iter().enumerate().filter_map(|(i, c)| {
        let until = courts.get(i + 1).map_or(end, |n| n.from);
        let part: Vec<_> = thumbs.iter().filter(|(t, _)| *t < until).cloned().collect();
        detect::moved(&part, c.from)
    }).collect()
}

/// Every camera that can be searched for this match, the main one first: its files with their court.
fn work(a: &DetectArg) -> Result<Vec<cues::Part>, String> {
    let of = |a: &DetectArg| -> Result<Vec<cues::Part>, String> {
        cameras(a)?;
        let courts = a.courts()?;
        let court = |t: f64| courts.iter().rev().find(|c| c.from <= t + 1e-6).unwrap_or(&courts[0]).corners;
        Ok(parts(a)?.into_iter().map(|(s, p, from, to, offset)| (s, p, from, to, court(from + offset))).collect())
    };
    let mut out = of(&a.seen_from(None))?;
    if a.together {
        out.extend(a.project.views.iter().filter_map(|v| of(&a.seen_from(Some(v))).ok()).flatten());
    }
    Ok(out)
}

impl Service {
    /// Files are only moved or deleted while nothing uses them.
    fn idle(&self) -> Result<(), String> {
        if self.jobs.busy() { Err("RallyCut is still working on something. Wait for it to finish, or stop it in the project.".into()) } else { Ok(()) }
    }

    pub fn call(&self, cmd: &str, args: Value) -> Result<Value, String> {
        match cmd {
            "check" => reply(json!({ "ffmpeg": ffmpeg::available() })),
            "encoder" => reply(ffmpeg::best_encoder().name()),
            "open" => {
                let path = parse::<PathArg>(args)?.path;
                let p = Project::load(&path)?;
                if let Some(root) = backup::root() {
                    backup::first(&root, &path, &p, now());
                }
                reply(p)
            }
            "still" => {
                let a: StillArg = parse(args)?;
                let preview = preview::path_for(&a.project_path, &a.source);
                reply(preview::still(if a.full { Path::new(&a.source.path) } else { &preview }, a.time, a.full)?)
            }
            "save" => {
                let a: SaveArg = parse(args)?;
                reply(save(&a.path, &a.project, false)?)
            }
            // A new day, with its folders. Returns where its project file is.
            "create" => {
                let a: CreateArg = parse(args)?;
                let path = folder::create(&a.place, &a.project.name)?;
                a.project.save(&path)?;
                reply(path)
            }
            "isTidy" => reply(folder::is_tidy(&parse::<PathArg>(args)?.path)),
            "suggest" => {
                let a: SuggestArg = parse(args)?;
                reply(folder::suggest(&a.project_path, &a.folder, &a.name)?)
            }
            // How large videos are, and whether moving them is possible without copying.
            "files" => {
                let a: FilesArg = parse(args)?;
                let bytes: u64 = a.paths.iter().filter_map(|p| p.metadata().ok()).map(|m| m.len()).sum();
                reply(json!({ "bytes": bytes, "sameDrive": a.paths.iter().all(|p| folder::same_drive(p, &a.near)),
                    "inside": a.near.is_file() && a.paths.iter().all(|p| folder::inside(folder::dir_of(&a.near), p)) }))
            }
            // Moving is done at once and returns the new paths. Copying is a job, with them as its output.
            "bringIn" => {
                let a: BringInArg = parse(args)?;
                if !a.copy {
                    return reply(json!({ "paths": folder::move_in(&a.project_path, &a.camera, &a.paths)? }));
                }
                let n = a.paths.len();
                let target = a.project_path.to_string_lossy().into_owned();
                reply(json!({ "job": self.jobs.add("files", &target, format!("Copying {n} {}", if n == 1 { "video" } else { "videos" }), move |cancel, progress| {
                    let to = folder::copy_in(&a.project_path, &a.camera, &a.paths, cancel, progress)?;
                    serde_json::to_string(&to).map_err(|e| e.to_string())
                }) }))
            }
            // Ids of the videos that aren't where they should be.
            "missing" => {
                let sources = parse::<RelinkArg>(args)?.sources;
                reply(folder::missing(&sources).iter().map(|s| s.id.clone()).collect::<Vec<_>>())
            }
            "relink" => {
                let a: RelinkArg = parse(args)?;
                reply(folder::relink(&a.sources, &a.paths))
            }
            "space" => {
                let a: SpaceArg = parse(args)?;
                reply(folder::space(&Project::load(&a.project_path)?, &a.project_path, &a.others))
            }
            "free" => {
                let a: SpaceArg = parse(args)?;
                self.idle()?;
                reply(folder::free(&Project::load(&a.project_path)?, &a.project_path, &a.others, &a.what, &folder::to_bin)?)
            }
            "tidyPlan" => {
                let a: SpaceArg = parse(args)?;
                reply(folder::plan(&Project::load(&a.project_path)?, &a.project_path, &a.others)?)
            }
            "tidy" => {
                let a: SpaceArg = parse(args)?;
                self.idle()?;
                let path = folder::tidy(&a.project_path, &a.others)?;
                if let (Some(root), Ok(p)) = (backup::root(), Project::load(&path)) {
                    backup::store(&root, &path, &p, now(), false);
                }
                reply(path)
            }
            // Earlier versions of a project, also of one whose file is gone.
            "versions" => {
                let path = parse::<PathArg>(args)?.path;
                let p = Project::read(&path).ok();
                reply(backup::root().and_then(|root| backup::versions(&root, &path, p.as_ref())))
            }
            "restore" => {
                let a: VersionArg = parse(args)?;
                let root = backup::root().ok_or("There are no earlier versions.")?;
                let mut p = backup::load(&root, &a.key, &a.file)?;
                let path = match &a.place {
                    Some(place) => folder::create(place, &p.name)?,
                    None => a.project_path,
                };
                folder::look_around(&mut p, &path);
                save(&path, &p, true)?;
                reply(path)
            }
            "probe" => {
                let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
                let mut sources = parse::<ProbeArg>(args)?
                    .paths
                    .iter()
                    .enumerate()
                    .map(|(i, p)| ffmpeg::probe(p, format!("{stamp:x}-{i}")))
                    .collect::<Result<Vec<_>, _>>()?;
                sort_sources(&mut sources);
                reply(sources)
            }
            // Paths of the previews that are ready, by source id.
            "previews" => {
                let a: PreviewArg = parse(args)?;
                let ready: serde_json::Map<String, Value> = a
                    .sources
                    .iter()
                    .map(|s| (s.id.clone(), preview::path_for(&a.project_path, s)))
                    .filter(|(_, p)| p.is_file())
                    .map(|(id, p)| (id, json!(p)))
                    .collect();
                reply(ready)
            }
            "buildPreviews" => {
                let a: PreviewArg = parse(args)?;
                for s in a.sources {
                    let out = preview::path_for(&a.project_path, &s);
                    if out.is_file() || a.auto && (folder::gone_mark(&out).exists() || !Path::new(&s.path).is_file()) {
                        continue;
                    }
                    let _ = std::fs::remove_file(folder::gone_mark(&out));
                    let name = Path::new(&s.path).file_name().unwrap_or_default().to_string_lossy().into_owned();
                    let id = s.id.clone();
                    self.jobs.add("preview", &id, format!("Preview of {name}"), move |cancel, progress| {
                        preview::build(&s, &out, cancel, progress)?;
                        Ok(out.to_string_lossy().into_owned())
                    });
                }
                reply(())
            }
            "chapters" => {
                let a: ExportArg = parse(args)?;
                reply(export::chapters(&a.project, &a.match_id, a.keep_rate)?)
            }
            "export" => {
                let a: ExportArg = parse(args)?;
                let name = a.project.find_match(&a.match_id)?.name.clone();
                let target = a.match_id.clone();
                reply(self.jobs.add("export", &target, format!("Export of {name}"), move |cancel, progress| {
                    let start = std::time::Instant::now();
                    let used = export::export(&a.project, &a.match_id, &a.out, a.keep_rate, &a.overlay, a.result.as_ref(), cancel, progress)?;
                    let secs = start.elapsed().as_secs();
                    let place = if used == ffmpeg::Encoder::X264 { "processor" } else { "graphics card" };
                    Ok(Done(a.out.to_string_lossy().into_owned(), Some(format!("{}:{:02} on the {place}", secs / 60, secs % 60))))
                }))
            }
            "savePicture" => {
                let a: SavePictureArg = parse(args)?;
                reply(export::save_picture(&a.image, &a.out)?)
            }
            "detect" => {
                let a: DetectArg = parse(args)?;
                let work = work(&a)?;
                let name = a.project.find_match(&a.match_id)?.name.clone();
                reply(self.jobs.add("detect", &a.match_id, format!("Finding rallies in {name}"), move |cancel, progress| {
                    let start = std::time::Instant::now();
                    cues::search(&work, cancel, progress)?;
                    let secs = start.elapsed().as_secs();
                    let place = net::status().card.unwrap_or("processor".into());
                    // Nothing was left to do when everything had been searched before.
                    Ok(if secs < 2 { String::new() } else { format!("{}:{:02} on the {place}", secs / 60, secs % 60) })
                }))
            }
            "detected" => reply(detected(&parse(args)?)?),
            "sight" => reply(sight(&parse(args)?)?),
            // How each ball model does alone, and both together. Nothing without the second one.
            "ballModels" => {
                let a: DetectArg = parse::<DetectArg>(args)?.seen_from(None);
                let marked = &a.project.find_match(&a.match_id)?.rallies;
                let threshold = a.threshold.unwrap_or(detect::DEFAULT_THRESHOLD);
                let row = |name: &str, o: One| {
                    let r: Vec<Rally> = o.rallies.into_iter().filter(|s| s.real >= judge::MAYBE).map(|s| s.rally).collect();
                    Compared { name: name.into(), rallies: r.len(), stats: (!marked.is_empty()).then(|| detect::compare(&r, marked)) }
                };
                let cues = match_cues(&a, &cameras(&a)?)?.unwrap_or_default().cues;
                reply(if both_models(&a)? {
                    vec![
                        row("First model", one_with(&a, threshold, ball::Model::First, &cues)?.0),
                        row("Second model", one_with(&a, threshold, ball::Model::Second, &cues)?.0),
                        row("Both together", one(&a, threshold)?),
                    ]
                } else {
                    vec![]
                })
            }
            // The links come back as the output of the job.
            "sync" => {
                let a: SyncArg = parse(args)?;
                let v = a.project.views.iter().find(|v| v.id == a.view).ok_or("This camera is no longer in the project.")?;
                let with = |s: &[Source]| s.iter().map(|s| (s.clone(), preview::path_for(&a.project_path, s))).collect::<Vec<_>>();
                let (main, extra) = (with(&a.project.sources), with(&v.sources));
                reply(self.jobs.add("sync", &v.id, format!("Matching the sound of {}", v.name), move |cancel, progress| {
                    if let Some((s, _)) = main.iter().chain(&extra).find(|(_, p)| !p.is_file()) {
                        return Err(format!("The preview of {} is missing.", s.path.rsplit(['/', '\\']).next().unwrap_or_default()));
                    }
                    let links = sync::links(&main, &extra, cancel, progress)?;
                    serde_json::to_string(&links).map_err(|e| e.to_string())
                }))
            }
            "engine" => {
                net::use_card(parse::<EngineArg>(args)?.card);
                reply(net::status())
            }
            "speed" => reply(net::compare(3.0)?),
            "report" => {
                let a: ReportArg = parse(args)?;
                let mut covered = parts(&a.detect.seen_from(None))?;
                // Extra cameras come along if they have been searched.
                for v in &a.detect.project.views {
                    let from = a.detect.seen_from(Some(v));
                    if let (Ok(p), Ok(_)) = (parts(&from), one(&from, detect::DEFAULT_THRESHOLD)) {
                        covered.extend(p);
                    }
                }
                let covered: Vec<_> = covered.into_iter().map(|(s, p, from, to, _)| (s, p, from, to)).collect();
                reply(report::save(&a.out, &a.text, &a.detect.project, &a.detect.match_id, &covered)?)
            }
            "teach" => reply(teach_moments(&parse(args)?)?),
            "teachPicture" => {
                let a: PictureArg = parse(args)?;
                let parts = parts(&a.detect)?;
                let (s, preview, ..) = parts.iter().find(|(s, ..)| s.id == a.source).ok_or("This video is no longer in the project.")?;
                reply(teach::picture(s, preview, a.frame)?)
            }
            "teachStore" => {
                let a: AnswersArg = parse(args)?;
                reply(teach::store(&a.detect.project_path, &a.detect.match_id, a.moments)?)
            }
            "teachSave" => {
                let a: AnswersArg = parse(args)?;
                let sources: Vec<_> = parts(&a.detect)?.into_iter().map(|(s, p, ..)| (s, p)).collect();
                reply(teach::save(&a.out, &a.moments, &sources)?)
            }
            "jobs" => reply(self.jobs.list()),
            "cancel" => {
                self.jobs.cancel(parse::<IdArg>(args)?.id);
                reply(())
            }
            _ => Err(format!("Unknown command {cmd}")),
        }
    }
}

/// Recording order: by date when every file has a distinct one, otherwise by name.
fn sort_sources(s: &mut [Source]) {
    let mut dates: Vec<_> = s.iter().filter_map(|x| x.created.clone()).collect();
    dates.sort();
    dates.dedup();
    if dates.len() == s.len() {
        s.sort_by(|a, b| a.created.cmp(&b.created));
    } else {
        s.sort_by_key(|x| natural_key(&x.path));
    }
}

/// Makes "clip2" come before "clip10".
fn natural_key(path: &str) -> Vec<(u64, String)> {
    let name = Path::new(path).file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    let mut out = Vec::new();
    let (mut text, mut digits) = (String::new(), String::new());
    for c in name.chars() {
        if c.is_ascii_digit() {
            if digits.is_empty() && !text.is_empty() {
                out.push((0, std::mem::take(&mut text)));
            }
            digits.push(c);
        } else {
            if !digits.is_empty() {
                out.push((digits.parse().unwrap_or(u64::MAX), String::new()));
                digits.clear();
            }
            text.push(c);
        }
    }
    if !digits.is_empty() {
        out.push((digits.parse().unwrap_or(u64::MAX), String::new()));
    }
    if !text.is_empty() {
        out.push((0, text));
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn numbers_sort_naturally() {
        let mut v = vec!["C10.mp4", "C2.mp4", "C1.mp4"];
        v.sort_by_key(|p| super::natural_key(p));
        assert_eq!(v, ["C1.mp4", "C2.mp4", "C10.mp4"]);
    }
}
