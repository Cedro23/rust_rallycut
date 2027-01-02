//! The project file and the maths on it.
//!
//! All times are seconds on the "day timeline": every source file placed one
//! after the other, in order. A match or a rally can therefore span two files.
use crate::folder;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io::Write, path::{Path, PathBuf}};

pub const VERSION: u32 = 1;

/// How the exported video shows the score. On unless switched off.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Scoreboard {
    pub off: bool,
    /// Which corner: "tl", "tr", "bl" or "br". Only the interface uses it.
    pub corner: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: u32,
    pub name: String,
    pub sources: Vec<Source>,
    pub matches: Vec<Match>,
    pub margins: Margins,
    #[serde(default)]
    pub scoreboard: Scoreboard,
    #[serde(default)]
    pub result: ResultOptions,
    /// Extra cameras. `sources` are from the main one, which gives the time and the exported video.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub views: Vec<View>,
}

/// Another camera that filmed the same day from somewhere else.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct View {
    pub id: String,
    pub name: String,
    pub sources: Vec<Source>,
    #[serde(default)]
    pub links: Vec<Link>,
    /// The links were set by hand, not by comparing the sound.
    #[serde(default)]
    pub manual: bool,
}

/// How the time of an extra file relates to that of a main one:
/// main = at + extra * (1 + drift), both counted from the start of their file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Link {
    pub main: String,
    pub extra: String,
    pub at: f64,
    /// No two cameras count seconds exactly the same.
    #[serde(default)]
    pub drift: f64,
}

/// The final score at the end of the exported video.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(default)]
pub struct ResultOptions {
    pub off: bool,
    pub seconds: f64,
}
impl Default for ResultOptions {
    fn default() -> Self {
        ResultOptions { off: false, seconds: 5.0 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub path: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps_num: u32,
    pub fps_den: u32,
    pub has_audio: bool,
    pub created: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Margins {
    /// Seconds kept before the serve contact.
    pub before: f64,
    /// Seconds kept after the ball is dead.
    pub after: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    pub id: String,
    pub name: String,
    pub team_a: String,
    pub team_b: String,
    pub start: f64,
    pub end: f64,
    /// Where sets 2, 3, ... begin. Set 1 begins with the match.
    pub set_starts: Vec<f64>,
    /// Sets where the teams are on the other ends than worked out: they change
    /// ends after every set, but sides are drawn again for a deciding one.
    #[serde(default)]
    pub swapped_sets: Vec<usize>,
    /// A time in the set marked as a tie-break by hand. 0 if there is none.
    #[serde(default)]
    pub tie_break_at: Option<f64>,
    /// When the teams changed ends in the deciding set, if it was set by hand. 0 if they didn't.
    #[serde(default)]
    pub ends_change_at: Option<f64>,
    /// The moment behind the final score, in day time. Missing means the longest rally.
    #[serde(default)]
    pub cover: Option<f64>,
    /// The last video made of this match.
    #[serde(default)]
    pub exported: Option<Exported>,
    pub rallies: Vec<Rally>,
    /// Found by the search but probably not rallies. They aren't in the video until someone says yes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub maybe: Vec<Rally>,
    pub courts: Vec<Court>,
    /// The court in the picture of each extra camera, by its id.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub view_courts: BTreeMap<String, Vec<Court>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    pub path: String,
    /// When, as an ISO date.
    pub at: String,
    /// What the match looked like then, to notice later changes.
    pub key: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Near,
    Far,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Manual,
    Auto,
}

/// The real serve and dead-ball moments. Margins are only added on export.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rally {
    pub id: String,
    pub serve: f64,
    pub dead: f64,
    pub serving: Option<Side>,
    pub origin: Origin,
    pub confidence: Option<f64>,
    pub flagged: bool,
    /// Replayed, or for another reason nobody scored.
    #[serde(default)]
    pub no_point: bool,
    /// How the point was won, once decided: "ace" or "serveError", or "none" for a
    /// suggestion that was turned down.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub how: Option<String>,
    /// On the first rally of a set whose beginning wasn't filmed: the score
    /// before this rally, near side first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score_before: Option<[u32; 2]>,
}

/// Court corners, valid from a given time until the next setup.
/// Order: near-left, near-right, far-right, far-left. Coordinates are a
/// fraction of the picture and may fall outside 0..1 when a corner is off screen.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Court {
    pub from: f64,
    pub corners: [[f64; 2]; 4],
}

/// A stretch of the day that ends up in the exported video.
#[derive(Debug, Clone, PartialEq)]
pub struct Clip {
    pub start: f64,
    pub end: f64,
    pub set: usize,
}

/// The part of a clip that lies in one source file.
#[derive(Debug, Clone, PartialEq)]
pub struct Piece {
    pub source: usize,
    pub start: f64,
    pub end: f64,
    pub set: usize,
}

impl Match {
    pub fn set_of(&self, t: f64) -> usize {
        1 + self.set_starts.iter().filter(|s| **s <= t + 1e-6).count()
    }

    /// Clips with margins applied. Overlapping ones are joined so that no
    /// footage is ever shown twice.
    /// Rallies without a point are only kept with a scoreboard, which explains them.
    pub fn clips(&self, m: Margins, no_point: bool) -> Vec<Clip> {
        let mut rallies: Vec<&Rally> = self.rallies.iter().filter(|r| r.dead > r.serve && (no_point || !r.no_point)).collect();
        rallies.sort_by(|a, b| a.serve.total_cmp(&b.serve));
        let mut out: Vec<Clip> = Vec::new();
        for r in rallies {
            let mut start = (r.serve - m.before).max(self.start);
            let end = (r.dead + m.after).min(self.end);
            let set = self.set_of(r.serve);
            if let Some(prev) = out.last_mut() {
                if start <= prev.end {
                    if set == prev.set {
                        prev.end = prev.end.max(end);
                        continue;
                    }
                    start = prev.end;
                }
            }
            if end > start {
                out.push(Clip { start, end, set });
            }
        }
        out
    }
}

/// A complete path, of Windows or of another system.
fn is_whole(path: &str) -> bool {
    let b = path.as_bytes();
    path.starts_with(['/', '\\']) || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':')
}

impl Project {
    /// Opens a project. Its paths are complete afterwards, and videos that moved within its folder are found.
    pub fn load(path: &Path) -> Result<Self, String> {
        let mut p = Self::read(path)?;
        let dir = folder::dir_of(path);
        let whole = |s: &mut String| {
            if !is_whole(s) {
                *s = s.split('/').fold(dir.to_path_buf(), |d, part| d.join(part)).to_string_lossy().into_owned();
            }
        };
        p.each_path(whole);
        folder::look_around(&mut p, path);
        Ok(p)
    }

    /// Only what the file says.
    pub fn read(path: &Path) -> Result<Self, String> {
        let text = fs::read_to_string(path).map_err(|e| format!("Can't open {}: {e}", path.display()))?;
        let p: Project = serde_json::from_str(&text)
            .map_err(|e| format!("{} is not a valid RallyCut project: {e}", path.display()))?;
        if p.version > VERSION {
            return Err("This project was made with a newer version of RallyCut.".into());
        }
        Ok(p)
    }

    fn each_path(&mut self, f: impl Fn(&mut String)) {
        self.sources.iter_mut().chain(self.views.iter_mut().flat_map(|v| &mut v.sources)).for_each(|s| f(&mut s.path));
        self.matches.iter_mut().filter_map(|m| m.exported.as_mut()).for_each(|e| f(&mut e.path));
    }
    /// The videos of all cameras.
    pub fn all_sources(&self) -> impl Iterator<Item = &Source> {
        self.sources.iter().chain(self.views.iter().flat_map(|v| &v.sources))
    }
    /// New places for videos, by the id of the source.
    pub fn set_paths(&mut self, to: &BTreeMap<String, PathBuf>) {
        for s in self.sources.iter_mut().chain(self.views.iter_mut().flat_map(|v| &mut v.sources)) {
            if let Some(p) = to.get(&s.id) {
                s.path = p.to_string_lossy().into_owned();
            }
        }
    }

    /// Writes to a temporary file first, so a crash can't destroy the project.
    /// Paths inside its folder are written from there, so that the folder can be moved.
    pub fn save(&self, path: &Path) -> Result<(), String> {
        let dir = folder::dir_of(path);
        let mut p = self.clone();
        p.each_path(|s| {
            if let Some(inside) = Path::new(s.as_str()).strip_prefix(dir).ok().filter(|r| r.components().count() > 0) {
                *s = inside.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            }
        });
        let err = |e: std::io::Error| format!("Can't save {}: {e}", path.display());
        let tmp = path.with_extension("tmp");
        let mut f = fs::File::create(&tmp).map_err(err)?;
        f.write_all(serde_json::to_string_pretty(&p).map_err(|e| e.to_string())?.as_bytes()).map_err(err)?;
        f.sync_all().map_err(err)?;
        drop(f);
        fs::rename(&tmp, path).map_err(err)
    }

    pub fn find_match(&self, id: &str) -> Result<&Match, String> {
        self.matches.iter().find(|m| m.id == id).ok_or_else(|| "Match not found".into())
    }

    /// Cuts clips at file boundaries and converts them to times within each file.
    pub fn pieces(&self, clips: &[Clip]) -> Vec<Piece> {
        let mut out = Vec::new();
        for c in clips {
            let mut offset = 0.0;
            for (i, s) in self.sources.iter().enumerate() {
                let a = c.start.max(offset);
                let b = c.end.min(offset + s.duration);
                if b > a {
                    out.push(Piece { source: i, start: a - offset, end: b - offset, set: c.set });
                }
                offset += s.duration;
            }
        }
        out
    }
}
