//! What else tells that a serve is coming: everyone on the court stands still,
//! and the referee whistles.
use crate::{
    ball,
    detect::Camera,
    net,
    people::{self, Person},
    project::Source,
    sound::{self, Whistle},
};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex,
    },
};

/// A moment when the teams were in position and waiting.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ready {
    pub from: f64,
    /// When they start moving, about when the ball is served.
    pub to: f64,
    /// Long enough, with both teams on the court. Shorter moments also happen
    /// between rallies and in breaks.
    pub firm: bool,
}

#[derive(Default, Clone, Debug)]
pub struct Cues {
    pub ready: Vec<Ready>,
    /// Whistles that sound like the referee of this court.
    pub whistles: Vec<Whistle>,
    /// Twice a second: time, people behind the near end line, and people on the near half.
    pub near: Vec<[f64; 3]>,
}

/// How far people move in half a second, in body heights, when they count as standing.
const STILL: f64 = 0.1;
/// People that have to be on the court.
const PLAYERS: usize = 6;
const LONG_ENOUGH: f64 = 1.5;
const FIRM: f64 = 3.0;
/// Players on each side of the net in a firm moment.
const EACH_SIDE: usize = 3;
/// Seconds between the referee's whistle and the serve.
pub const WHISTLE_BEFORE: std::ops::Range<f64> = 0.8..8.0;

impl Ready {
    pub fn later(&self, by: f64) -> Ready {
        Ready { from: self.from + by, to: self.to + by, ..*self }
    }
}

impl Cues {
    /// The teams were clearly waiting for a serve: a firm moment, with a whistle if this referee uses one.
    pub fn sure(&self, r: &Ready) -> bool {
        r.firm && (self.whistles.is_empty() || self.whistled(r.to))
    }
    /// The waiting moment that a serve at this time ends.
    pub fn ready_for(&self, serve: f64) -> Option<&Ready> {
        self.ready.iter().filter(|r| (-2.0..2.5).contains(&(serve - r.to))).min_by(|a, b| (serve - a.to).abs().total_cmp(&(serve - b.to).abs()))
    }
    pub fn whistled(&self, serve: f64) -> bool {
        self.whistles.iter().any(|w| WHISTLE_BEFORE.contains(&(serve - w.from)))
    }
    /// A long wait without a whistle, but with sure serves shortly before and after:
    /// the whistle was missed. In a break nobody serves for longer than that.
    pub fn amid_play(&self, r: &Ready) -> bool {
        let served = |lo: f64, hi: f64| self.ready.iter().any(|q| self.sure(q) && (lo..hi).contains(&(q.to - r.to)));
        r.firm && r.to - r.from >= 4.0 && served(-45.0, -8.0) && served(8.0, 45.0)
    }
    /// Six players on the near half and nobody behind the line: the other team serves.
    pub fn near_receives(&self, serve: f64) -> bool {
        let before: Vec<_> = self.near.iter().filter(|n| (-2.6..0.1).contains(&(n[0] - serve))).collect();
        let mean = |k: usize| before.iter().map(|n| n[k]).sum::<f64>() / before.len() as f64;
        before.len() >= 3 && mean(1) < 0.1 && mean(2) > 5.7
    }
    /// The same cues with times counted from `t0`.
    pub fn since(&self, t0: f64) -> Cues {
        Cues {
            ready: self.ready.iter().map(|r| r.later(-t0)).collect(),
            near: self.near.iter().map(|n| [n[0] - t0, n[1], n[2]]).collect(),
            whistles: self.whistles.iter().map(|w| Whistle { from: w.from - t0, to: w.to - t0, ..*w }).collect(),
        }
    }
}

/// On or right next to our court.
pub fn on_court(cam: &Camera, p: &Person) -> bool {
    cam.floor((p[0] + p[2] / 2.0) as f64, (p[1] + p[3]) as f64).is_some_and(|[x, y]| (-1.0..10.0).contains(&x) && (-4.0..22.0).contains(&y))
}

/// For every picture, how many people are behind the near end line and on the near half.
pub fn near_half<'a>(frames: &[Vec<Person>], camera: &dyn Fn(f64) -> &'a Camera) -> Vec<[f64; 3]> {
    frames.iter().enumerate().map(|(i, f)| {
        let t = i as f64 / people::RATE;
        let cam = camera(t);
        let depth: Vec<f64> = f.iter().filter(|p| p[4] > 0.3 && on_court(cam, p))
            .filter_map(|p| cam.floor((p[0] + p[2] / 2.0) as f64, (p[1] + p[3]) as f64)).map(|q| q[1]).collect();
        let count = |range: std::ops::Range<f64>| depth.iter().filter(|y| range.contains(y)).count() as f64;
        [t, count(-4.0..-0.3), count(-0.3..9.0)]
    }).collect()
}

/// `frames` are twice a second, the first one at time 0.
pub fn ready<'a>(frames: &[Vec<Person>], aspect: f64, camera: &dyn Fn(f64) -> &'a Camera) -> Vec<Ready> {
    // Feet in the picture, in units of its height, body height, and metres from the near end line.
    let players: Vec<Vec<[f64; 4]>> = frames.iter().enumerate().map(|(i, f)| {
        let cam = camera(i as f64 / people::RATE);
        f.iter().filter(|p| p[4] > 0.3 && on_court(cam, p))
            .map(|p| {
                let (x, y) = ((p[0] + p[2] / 2.0) as f64, (p[1] + p[3]) as f64);
                [x * aspect, y, (p[3] as f64).max(0.011), cam.floor(x, y).map_or(0.0, |f| f[1])]
            })
            .collect()
    }).collect();
    let moved: Vec<f64> = (0..players.len()).map(|i| {
        if i == 0 || players[i].len() < 3 || players[i - 1].len() < 3 {
            return 1.0;
        }
        let mut d: Vec<f64> = players[i].iter().map(|p| {
            players[i - 1].iter().map(|q| (p[0] - q[0]).hypot(p[1] - q[1])).fold(f64::INFINITY, f64::min) / p[2]
        }).collect();
        d.sort_by(f64::total_cmp);
        ((d[(d.len() - 1) / 2] + d[d.len() / 2]) / 2.0).min(1.0)
    }).collect();
    let still: Vec<bool> = (0..moved.len()).map(|i| {
        let near = |k: usize| moved.get(k).copied().unwrap_or(1.0);
        0.25 * if i > 0 { near(i - 1) } else { 1.0 } + 0.5 * near(i) + 0.25 * near(i + 1) < STILL && players[i].len() >= PLAYERS
    }).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < still.len() {
        if !still[i] {
            i += 1;
            continue;
        }
        let mut j = i;
        while let Some(next) = (j + 1..(j + 3).min(still.len())).find(|k| still[*k]) {
            j = next;
        }
        let (from, to) = (i as f64 / people::RATE, j as f64 / people::RATE);
        if to - from >= LONG_ENOUGH {
            let mut fewest: Vec<usize> = players[i..=j].iter().map(|p| {
                let near = p.iter().filter(|q| q[3] < 9.0).count();
                near.min(p.len() - near)
            }).collect();
            fewest.sort();
            out.push(Ready { from, to, firm: to - from >= FIRM && fewest[fewest.len() / 2] >= EACH_SIDE });
        }
        i = j + 1;
    }
    out
}

/// Picks out the whistle of our referee. Other courts have others, but only
/// ours fits the moments when our teams are waiting.
pub fn ours(all: &[Whistle], ready: &[Ready]) -> Vec<Whistle> {
    let before = |w: &Whistle, r: &Ready| WHISTLE_BEFORE.contains(&(r.to - w.from));
    // Short waits also happen between rallies, so only the firm ones have to have a whistle.
    let firm: Vec<&Ready> = ready.iter().filter(|r| r.firm).collect();
    let mut best: (f64, Vec<Whistle>) = (0.0, vec![]);
    for seed in all.iter().filter(|w| ready.iter().any(|r| before(w, r))) {
        for quieter in [2.0, 4.0, 6.0] {
            let like: Vec<Whistle> = all.iter().filter(|w| (w.pitch - seed.pitch).abs() < 130.0 && w.level > seed.level - quieter && w.level < seed.level + 8.0).copied().collect();
            let served = ready.iter().filter(|r| like.iter().any(|w| before(w, r))).count() as f64;
            let other = like.iter().filter(|w| !ready.iter().any(|r| before(w, r))).count() as f64;
            let firm_served = firm.iter().filter(|r| like.iter().any(|w| before(w, r))).count() as f64;
            let value = served - 0.7 * other;
            if value > best.0 && served >= 5.0 && firm_served >= 0.6 * firm.len() as f64 {
                best = (value, like);
            }
        }
    }
    best.1
}

/// Everything stored about people and sound between two times of a file, or None if the search hasn't covered it.
pub fn load(s: &Source, preview: &Path, from: f64, to: f64) -> Option<(f64, Vec<Vec<Person>>, Vec<Whistle>)> {
    let range = people::chunks(s, from, to);
    let start = people::start(range.start);
    let mut frames = Vec::new();
    for i in range {
        // A chunk can come out a picture short; the next one still starts on time.
        frames.resize(((people::start(i) - start) * people::RATE) as usize, vec![]);
        frames.extend(people::load(preview, i)?);
    }
    let mut whistles = Vec::new();
    for i in sound::pieces(s, from, to) {
        whistles.extend(sound::load(preview, i)?.into_iter().filter(|w| w.to > from && w.from < to));
    }
    Some((start, frames, whistles))
}

/// Source, preview, start and end of a part of the match, and the court to look at.
pub type Part = (Source, PathBuf, f64, f64, [[f64; 2]; 4]);

/// The whole search: the ball, then people and sound. What is already stored is skipped.
pub fn search(parts: &[Part], cancel: &AtomicBool, progress: &(dyn Fn(f64) + Sync)) -> Result<(), String> {
    enum Work { People(usize), Sound(usize) }
    let mut todo = Vec::new();
    for (k, (s, preview, from, to, _)) in parts.iter().enumerate() {
        todo.extend(sound::pieces(s, *from, *to).filter(|i| sound::load(preview, *i).is_none()).map(|i| (k, Work::Sound(i))));
        todo.extend(people::chunks(s, *from, *to).filter(|i| people::load(preview, *i).is_none()).map(|i| (k, Work::People(i))));
    }
    let work: Vec<_> = parts.iter().map(|(s, p, from, to, _)| (s.clone(), p.clone(), *from, *to)).collect();
    // Following the ball takes about twice as long as the rest.
    const MODELS: [ball::Model; 2] = [ball::Model::First, ball::Model::Second];
    let balls = MODELS.iter().flat_map(|model| work.iter().map(|(s, p, from, to)| ball::chunks(s, *from, *to).filter(|i| ball::load_from(p, *model, *i).is_none()).count())).sum::<usize>() as f64;
    let share = 2.0 * balls / (2.0 * balls + todo.len().max(1) as f64);
    for (k, model) in MODELS.into_iter().enumerate() {
        ball::track(&work, model, cancel, &|p| progress((k as f64 + p) / 2.0 * share))?;
    }

    let (next, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let failed = Mutex::new(None);
    let report = Mutex::new(progress);
    let threads = net::threads().min(todo.len());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                while let Some((k, work)) = todo.get(next.fetch_add(1, Ordering::Relaxed)) {
                    if failed.lock().unwrap().is_some() {
                        return;
                    }
                    let (s, preview, _, _, corners) = &parts[*k];
                    let aspect = s.width as f64 / s.height.max(1) as f64;
                    let result = match work {
                        Work::Sound(i) => sound::process(s, preview, *i, cancel),
                        Work::People(i) => people::process(s, preview, *i, people::far_area(corners, aspect), cancel),
                    };
                    if let Err(e) = result {
                        failed.lock().unwrap().get_or_insert(e);
                        return;
                    }
                    let n = done.fetch_add(1, Ordering::Relaxed) + 1;
                    report.lock().unwrap()(share + (1.0 - share) * n as f64 / todo.len() as f64);
                }
            });
        }
    });
    failed.into_inner().unwrap().map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn our_whistle_is_the_one_before_our_serves() {
        let ready: Vec<Ready> = (1..11).map(|i| Ready { from: i as f64 * 20.0 - 5.0, to: i as f64 * 20.0, firm: true }).collect();
        let whistle = |t: f64, pitch: f32| Whistle { from: t, to: t + 0.8, pitch, level: -18.0 };
        let mut all: Vec<Whistle> = ready.iter().map(|r| whistle(r.to - 3.0, 2900.0)).collect();
        all.extend((0..12).map(|i| whistle(i as f64 * 17.3, 3300.0)));
        let found = ours(&all, &ready);
        assert_eq!(found.len(), 10);
        assert!(found.iter().all(|w| w.pitch == 2900.0));
        // Whistles that have nothing to do with our serves aren't used.
        assert!(ours(&all[10..], &ready).is_empty());
    }

    #[test]
    fn six_players_on_the_near_half_receive() {
        let at = |behind: f64, on: f64| Cues { near: (0..20).map(|i| [i as f64 / 2.0, behind, on]).collect(), ..Default::default() };
        assert!(at(0.0, 6.0).near_receives(8.0));
        // Somebody serves from behind the line, or outside the picture.
        assert!(!at(1.0, 6.0).near_receives(8.0) && !at(0.0, 5.0).near_receives(8.0));
        assert!(!Cues::default().near_receives(8.0));
    }

    #[test]
    fn a_missed_whistle_only_counts_amid_play() {
        let wait = |to: f64| Ready { from: to - 5.0, to, firm: true };
        let whistles = [100.0, 130.0].map(|t| Whistle { from: t - 3.0, to: t - 2.2, pitch: 2900.0, level: -18.0 }).to_vec();
        let c = Cues { ready: vec![wait(100.0), wait(115.0), wait(130.0), wait(150.0)], whistles, ..Default::default() };
        assert!(c.amid_play(&c.ready[1]));
        // Nothing sure comes after this one.
        assert!(!c.amid_play(&c.ready[3]));
    }

    #[test]
    fn short_waits_between_rallies_dont_hide_the_whistle() {
        let wait = |to: f64, firm: bool| Ready { from: to - if firm { 5.0 } else { 1.5 }, to, firm };
        let mut ready: Vec<Ready> = (1..11).map(|i| wait(i as f64 * 20.0, true)).collect();
        // Seven whistles for ten serves, and many short waits without one.
        let all: Vec<Whistle> = ready[..7].iter().map(|r| Whistle { from: r.to - 3.0, to: r.to - 2.0, pitch: 2750.0, level: -20.0 }).collect();
        ready.extend((1..11).map(|i| wait(i as f64 * 20.0 + 9.0, false)));
        assert_eq!(ours(&all, &ready).len(), 7);
    }
}
