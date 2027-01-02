//! A second look at what the search found, with everything at once: both ball
//! models, the players and the whistles. Small decision trees, learned from
//! matches corrected by hand, tell whether it was a rally at all and whether its
//! end came too late. `tools/train_judge.py` makes them.
use crate::{
    cues::{self, Cues},
    detect::{Camera, Play},
    ends::fall,
    people::{self, Person},
    sound::Whistle,
    trees::Trees,
    views::Sighting,
};
use serde::Serialize;
use std::sync::OnceLock;

/// Numbers about a rally, and about each flight in it.
pub const RALLY: usize = 45;
pub const FLIGHT: usize = 45;
/// Less likely than this to be a rally: the user decides.
pub const MAYBE: f64 = 0.25;
/// Less likely than this: worth a look.
const LIKELY: f64 = 0.6;
/// How sure it has to be (in log-odds) to end a rally earlier, and by how many seconds at least.
/// A late end costs some seconds of video, an early one cuts off the point.
const MUCH_BETTER: f64 = 4.0;
const MUCH_EARLIER: f64 = 1.0;
/// Stands for a number that isn't known.
const NONE: f64 = -9.0;

/// What the players do, twice a second.
#[derive(Clone, Debug)]
pub struct Moment {
    pub t: f64,
    /// How far most of them moved since the last picture, in body heights. Missing if too few were seen.
    pub moved: Option<f64>,
    /// How many there are and how many on the near half, how deep they stand, and how spread out across.
    pub placed: [Option<f64>; 4],
}

/// `frames` are twice a second, the first one at time 0.
pub fn moments<'a>(frames: &[Vec<Person>], aspect: f64, camera: &dyn Fn(f64) -> &'a Camera) -> Vec<Moment> {
    let mut last: Vec<[f64; 5]> = vec![];
    frames.iter().enumerate().map(|(i, f)| {
        let t = i as f64 / people::RATE;
        let cam = camera(t);
        // Feet in the picture, in units of its height, body height, and place on the floor.
        let now: Vec<[f64; 5]> = f.iter().filter(|p| p[4] > 0.3 && cues::on_court(cam, p)).filter_map(|p| {
            let (x, y) = ((p[0] + p[2] / 2.0) as f64, (p[1] + p[3]) as f64);
            cam.floor(x, y).map(|f| [x * aspect, y, (p[3] as f64).max(0.011), f[0], f[1]])
        }).collect();
        let moved = (now.len() >= 3 && last.len() >= 3).then(|| {
            let mut d: Vec<f64> = now.iter().map(|p| last.iter().map(|q| (p[0] - q[0]).hypot(p[1] - q[1])).fold(f64::INFINITY, f64::min) / p[2]).collect();
            d.sort_by(f64::total_cmp);
            d[d.len() / 2].min(1.0)
        });
        let n = now.len() as f64;
        let mean = |k: usize| (!now.is_empty()).then(|| now.iter().map(|p| p[k]).sum::<f64>() / n);
        let spread = mean(3).map(|m| (now.iter().map(|p| (p[3] - m).powi(2)).sum::<f64>() / n).sqrt());
        let placed = [Some(n), Some(now.iter().filter(|p| p[4] < 9.0).count() as f64), mean(4), spread];
        last = now;
        Moment { t, moved, placed }
    }).collect()
}

/// Everything known about the match, in one time.
#[derive(Default)]
pub struct Evidence {
    /// The flights on our court for each of the two ball models, in order.
    pub plays: [Vec<Play>; 2],
    /// What the search made of them: serve, dead ball and score.
    pub found: [Vec<[f64; 3]>; 2],
    pub cues: Cues,
    /// All whistles, also those of other courts.
    pub heard: Vec<Whistle>,
    pub moments: Vec<Moment>,
}

/// A whistle, and how much it's of the kind that ends rallies.
struct End {
    t: f64,
    quality: f64,
    often: f64,
}

/// A flight of a rally: start, end, height when last seen, and its numbers.
#[derive(Clone, Debug, Serialize)]
pub struct Step(pub f64, pub f64, pub f64, pub Vec<f32>);

/// Everything the trees look at for one rally.
#[derive(Clone, Debug, Serialize)]
pub struct Look {
    pub rally: Vec<f32>,
    pub steps: Vec<Step>,
}

fn mean(v: impl Iterator<Item = f64>) -> f64 {
    let (n, sum) = v.fold((0, 0.0), |(n, s), x| (n + 1, s + x));
    if n > 0 { sum / n as f64 } else { NONE }
}
fn most(v: impl Iterator<Item = f64>) -> f64 {
    v.fold(0.0, f64::max)
}
fn least(v: impl Iterator<Item = f64>, or: f64) -> f64 {
    v.min_by(f64::total_cmp).unwrap_or(or)
}

impl Evidence {
    fn during(&self, from: f64, to: f64) -> &[Moment] {
        let at = |t: f64| self.moments.partition_point(|m| m.t < t);
        let (i, j) = (at(from), at(to));
        &self.moments[i..j.max(i)]
    }
    fn moved(&self, from: f64, to: f64) -> f64 {
        mean(self.during(from, to).iter().filter_map(|m| m.moved))
    }
    fn placed(&self, from: f64, to: f64) -> [f64; 4] {
        std::array::from_fn(|k| mean(self.during(from, to).iter().filter_map(|m| m.placed[k])))
    }

    /// Some referees whistle when the ball is dead. Their whistles are told by what
    /// whistles of the same pitch and loudness do: they come at ends, not during rallies.
    fn end_whistles(&self, list: &[[f64; 3]]) -> Vec<End> {
        let kind: Vec<(bool, bool)> = self.heard.iter().map(|w| {
            let at = |f: &dyn Fn(&[f64; 3]) -> bool| list.iter().any(f);
            (at(&|r| w.from - r[1] > -3.5 && w.from - r[1] < 2.0), at(&|r| r[0] + 1.5 < w.from && w.from < r[1] - 3.5))
        }).collect();
        let mut out: Vec<End> = self.heard.iter().map(|w| {
            let like = self.heard.iter().zip(&kind).filter(|(x, _)| (x.pitch - w.pitch).abs() < 130.0 && (x.level - w.level).abs() < 4.0);
            let (end, amid) = like.fold((0.0, 0.0), |(e, m), (_, k)| (e + k.0 as u8 as f64, m + k.1 as u8 as f64));
            End { t: w.from, quality: (end + 1.0) / (amid + 1.0), often: end / list.len().max(1) as f64 }
        }).collect();
        out.sort_by(|a, b| a.t.total_cmp(&b.t));
        out
    }

    fn rally(&self, list: &[[f64; 3]], i: usize, whistles: &[End]) -> Vec<f32> {
        let [s, e, score] = list[i];
        let before = if i > 0 { s - list[i - 1][1] } else { 60.0 };
        let after = list.get(i + 1).map_or(60.0, |n| n[0] - e);
        let mut x = vec![e - s, score, before.min(90.0), after.min(90.0)];
        for (plays, found) in self.plays.iter().zip(&self.found) {
            if plays.is_empty() {
                x.extend([NONE; 8]);
                continue;
            }
            let same: Vec<_> = found.iter().filter(|q| q[1].min(e) - q[0].max(s) > 0.3).collect();
            let during: Vec<&Play> = plays.iter().filter(|f| s - 0.2 <= f.from && f.from < e).collect();
            x.extend([
                most(same.iter().map(|q| q[2])),
                same.len() as f64,
                during.iter().map(|f| f.to - f.from).sum::<f64>() / (e - s),
                most(plays.iter().filter(|f| (f.from - s).abs() < 1.5).map(|f| f.serve)),
                during.iter().filter(|f| (f.a[1] > 9.0) != (f.b[1] > 9.0)).count() as f64,
                during.len() as f64,
                most(during.iter().map(|f| f.score)),
                if during.is_empty() { 0.0 } else { mean(during.iter().map(|f| f.score)) },
            ]);
        }
        let c = &self.cues;
        x.extend([
            least(c.whistles.iter().filter(|w| w.from < s).map(|w| s - w.from), 60.0),
            least(c.ready.iter().map(|r| (s - r.to).abs()), 60.0),
            most(c.ready.iter().filter(|r| (s - r.to).abs() < 2.5).map(|r| r.to - r.from)),
            least(c.ready.iter().filter(|r| r.firm && r.from > s + 1.0).map(|r| r.from - e), 60.0),
        ]);
        x.extend([(s - 6.0, s - 3.0), (s - 3.0, s - 0.5), (s, s + 2.0), (s + 0.3, e), (e, e + 3.0), (e + 3.0, e + 8.0)].map(|(a, b)| self.moved(a, b)));
        x.extend([(s - 3.0, s + 0.5), (s, e), (e + 2.0, e + 6.0)].into_iter().flat_map(|(a, b)| self.placed(a, b)));
        x.extend([
            mean(c.near.iter().filter(|n| n[0] > s - 3.0 && n[0] < s).map(|n| n[1])),
            most(whistles.iter().filter(|w| e - 3.0 < w.t && w.t < e + 2.5).map(|w| w.quality)),
            c.whistles.iter().filter(|w| s + 1.0 < w.from && w.from < e - 1.0).count() as f64,
        ]);
        x.into_iter().map(|v| v as f32).collect()
    }

    fn steps(&self, list: &[[f64; 3]], i: usize, whistles: &[End]) -> Vec<Step> {
        let [s, e, score] = list[i];
        let mut until = (e + 15.0).min(list.get(i + 1).map_or(f64::MAX, |n| n[0] - 1.5));
        until = until.min(least(self.cues.ready.iter().filter(|r| r.firm && r.from > s + 2.0).map(|r| r.from + 1.0), f64::MAX));
        let all = &self.plays[0];
        let at = |t: f64| all.partition_point(|f| f.from < t);
        let (i, j) = (at(s - 0.3), at(until));
        let flights = &all[i..j.max(i)];
        let (mut end, mut live, mut cross) = (s, 0.0, 0.0);
        flights.iter().enumerate().map(|(k, f)| {
            let last = if k > 0 { &flights[k - 1] } else { f };
            let long = (f.to - f.from).max(0.04);
            let speed = |dt: f64| (f.v[0].powi(2) + f.v[1].powi(2) + (f.v[2] - 9.81 * dt).powi(2)).sqrt();
            let (pause, then) = flights.get(k + 1).map_or((9.0, 0.0), |n| (n.from - f.to, n.to - n.from));
            let mut x = vec![
                f.from - end, long, f.seen as f64, f.a[2], f.b[2], f.a[1], f.b[1], f.a[0], f.b[0], speed(0.0), speed(long),
                f.p0[0], f.p0[1], f.p1[0], f.p1[1], f.size, (f.p0[0] - last.p1[0]).abs(), (f.p0[1] - last.p1[1]).abs(), last.b[2],
                f.serve, f.service as u8 as f64, f.from - s, live, f.top, pause, then, f.score, f.error, cross,
                f.from - e, e - s, score,
            ];
            let since: Vec<&End> = whistles.iter().filter(|w| s + 1.0 < w.t && w.t < f.from + 0.3).collect();
            // The first of the best ones.
            let best = since.iter().rev().max_by(|a, b| a.quality.total_cmp(&b.quality));
            let latest = since.last();
            x.extend([
                best.map_or(0.0, |w| w.quality), best.map_or(NONE, |w| f.from - w.t), best.map_or(0.0, |w| w.often),
                latest.map_or(NONE, |w| f.from - w.t), latest.map_or(0.0, |w| w.quality),
                most(whistles.iter().filter(|w| f.from + 0.3 <= w.t && w.t < f.to + 1.5).map(|w| w.quality)),
            ]);
            x.extend([self.moved(f.from - 1.0, f.from + 0.1), self.moved(f.from, f.from + 1.6), self.moved(f.to + 0.5, f.to + 3.0)]);
            x.extend(self.placed(f.from, f.from + 1.6));
            end = f.to.max(end);
            live += long;
            if k > 0 && (f.b[1] > 9.0) != (last.b[1] > 9.0) {
                cross += 1.0;
            }
            Step(f.from, f.to, f.b[2], x.into_iter().map(|v| v as f32).collect())
        }).collect()
    }

    /// Describes every rally of the list. Training uses the same numbers.
    pub fn look(&self, list: &[Sighting]) -> Vec<Look> {
        let list: Vec<[f64; 3]> = list.iter().map(|s| [s.rally.serve, s.rally.dead, s.score]).collect();
        let whistles = self.end_whistles(&list);
        (0..list.len()).map(|i| Look { rally: self.rally(&list, i, &whistles), steps: self.steps(&list, i, &whistles) }).collect()
    }
}

fn trees() -> &'static [Trees; 2] {
    static TREES: OnceLock<[Trees; 2]> = OnceLock::new();
    TREES.get_or_init(|| [include_str!("../models/rally.txt"), include_str!("../models/shorter.txt")].map(|t| Trees::read(t).expect("the trees are part of the app")))
}

/// How likely it was a rally, 0 to 1.
pub fn real(look: &Look) -> f64 {
    1.0 / (1.0 + (-trees()[0].value(&look.rally)).exp())
}

/// An earlier end, if that's much more likely than this one.
pub fn shorter(dead: f64, look: &Look) -> Option<f64> {
    earlier(dead, look.steps.iter().map(|s| (s, trees()[1].value(&s.3))))
}

/// Play adds up and everything after it takes away, so the sum is highest at the end of the rally.
fn earlier<'a>(dead: f64, steps: impl Iterator<Item = (&'a Step, f64)>) -> Option<f64> {
    let (mut sum, mut seen) = (0.0, f64::MIN);
    let mut best: Option<(f64, f64)> = None;
    for (s, play) in steps.take_while(|(s, _)| s.0 < dead - 0.1) {
        sum += play.clamp(-4.6, 4.6);
        seen = s.1.max(seen);
        if best.is_none_or(|b| sum > b.0) {
            best = Some((sum, seen + fall(s.2)));
        }
    }
    best.filter(|b| b.0 - sum > MUCH_BETTER && dead - b.1 > MUCH_EARLIER).map(|b| b.1)
}

/// Adds to every rally how likely it is one, and corrects ends that came late.
pub fn check(list: &mut [Sighting], evidence: &Evidence) {
    let looks = evidence.look(list);
    for (s, look) in list.iter_mut().zip(looks) {
        s.real = real(&look);
        s.rally.flagged |= s.real < LIKELY;
        if let Some(t) = shorter(s.rally.dead, &look) {
            s.rally.dead = t.max(s.rally.serve + 0.5);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        cues::Ready,
        project::{Origin, Rally, Side},
    };

    fn seen(serve: f64, dead: f64, score: f64) -> Sighting {
        let rally = Rally { id: format!("a{serve}"), serve, dead, serving: Some(Side::Far), origin: Origin::Auto, confidence: None, flagged: false, no_point: false, how: None, score_before: None };
        Sighting { rally, score, alone: false, real: 1.0 }
    }
    /// Over the net and back, `n` times a second apart.
    fn volley(from: f64, n: usize) -> Vec<Play> {
        (0..n).map(|i| {
            let (a, b) = if i % 2 == 0 { (17.0, 4.0) } else { (4.0, 15.0) };
            let t = from + i as f64;
            Play { from: t, to: t + 0.9, seen: 22, a: [4.0, a, 2.4], b: [5.0, b, 1.5], v: [1.0, (b - a) / 0.9, 3.5], p0: [600.0, 230.0], p1: [560.0, 260.0], top: 150.0, size: 11.0, score: 0.8, error: 1.5, serve: if i == 0 { 0.9 } else { 0.0 }, service: false }
        }).collect()
    }
    /// Three rallies with everything that belongs to them, and the server hitting the
    /// ball on the floor while the others are getting ready.
    fn evidence() -> (Vec<Sighting>, Evidence) {
        let serves = [(30.0, 8), (60.0, 7), (90.0, 9)];
        let mut plays: Vec<Play> = serves.iter().flat_map(|s| volley(s.0, s.1)).collect();
        plays.push(Play { from: 82.0, to: 82.5, seen: 8, serve: 0.1, score: 0.5, a: [4.0, 17.0, 1.0], b: [4.0, 17.5, 0.5], ..volley(82.0, 1)[0].clone() });
        plays.sort_by(|a, b| a.from.total_cmp(&b.from));
        let list = vec![seen(30.0, 38.2, 4.0), seen(60.0, 67.2, 3.8), seen(82.0, 83.4, 1.1), seen(90.0, 99.2, 4.2)];
        let real = |s: &Sighting| s.score > 2.0;
        let whistles: Vec<Whistle> = serves.iter().map(|s| Whistle { from: s.0 - 4.0, to: s.0 - 3.6, pitch: 2900.0, level: -20.0 }).collect();
        let moments = (0..260).map(|i| {
            let t = i as f64 / 2.0;
            let waiting = serves.iter().any(|s| (s.0 - 8.5..s.0 + 0.3).contains(&t));
            let playing = serves.iter().any(|s| (s.0 + 0.3..s.0 + s.1 as f64).contains(&t));
            Moment { t, moved: Some(if waiting { 0.03 } else if playing { 0.35 } else { 0.18 }), placed: if waiting || playing { [Some(12.0), Some(6.0), Some(8.5), Some(2.5)] } else { [Some(8.0), Some(5.0), Some(7.0), Some(3.5)] } }
        }).collect();
        let found: Vec<[f64; 3]> = list.iter().map(|s| [s.rally.serve, s.rally.dead, s.score]).collect();
        let cues = Cues {
            ready: serves.iter().map(|s| Ready { from: s.0 - 8.5, to: s.0 + 0.3, firm: true }).collect(),
            whistles: whistles.clone(),
            near: (0..260).map(|i| [i as f64 / 2.0, 0.0, 6.0]).collect(),
        };
        // Only the first model saw the ball that was bounced.
        let second = (plays.iter().filter(|p| p.from != 82.0).cloned().collect(), found.iter().zip(&list).filter(|(_, s)| real(s)).map(|(f, _)| *f).collect());
        (list, Evidence { plays: [plays, second.0], found: [found, second.1], cues, heard: whistles, moments })
    }

    #[test]
    fn the_trees_fit() {
        assert!(trees()[0].fits(RALLY) && trees()[1].fits(FLIGHT));
        let (list, evidence) = evidence();
        for look in evidence.look(&list) {
            assert_eq!(look.rally.len(), RALLY);
            assert!(look.steps.iter().all(|s| s.3.len() == FLIGHT && s.3.iter().all(|v| v.is_finite())) && look.rally.iter().all(|v| v.is_finite()));
        }
        // Nothing known at all still gives numbers.
        let look = &Evidence::default().look(&list)[0];
        assert!(look.rally.iter().all(|v| v.is_finite()) && look.steps.is_empty());
    }

    #[test]
    fn a_ball_bounced_before_the_serve_is_only_a_question() {
        let (mut list, evidence) = evidence();
        check(&mut list, &evidence);
        let real: Vec<bool> = list.iter().map(|s| s.real >= MAYBE).collect();
        assert_eq!(real, [true, true, false, true], "{:?}", list.iter().map(|s| s.real).collect::<Vec<_>>());
    }

    #[test]
    fn ends_only_move_when_it_is_clear() {
        let steps: Vec<Step> = (0..6).map(|i| Step(i as f64 * 2.0, i as f64 * 2.0 + 1.0, 0.1, vec![])).collect();
        let to = |dead: f64, play: [f64; 6]| earlier(dead, steps.iter().zip(play));
        // Three flights of play, then clearly not: it ended after the third.
        assert_eq!(to(12.0, [3.0, 3.0, 3.0, -3.0, -3.0, -3.0]), Some(5.2));
        // Not sure enough, or hardly earlier.
        assert_eq!(to(12.0, [3.0, 3.0, 3.0, -1.0, -1.0, -1.0]), None);
        assert_eq!(to(6.1, [3.0, 3.0, 3.0, -9.0, -9.0, -9.0]), None);
        // It never gets longer.
        assert_eq!(to(5.5, [3.0; 6]), None);
        assert_eq!(to(12.0, [3.0; 6]), None);
    }
}
