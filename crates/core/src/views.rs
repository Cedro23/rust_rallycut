//! Puts together what several cameras found. The main camera leads: the others
//! confirm its rallies, correct them where they saw more, and add what it missed.
use crate::{detect, project::{Rally, Side}};
use serde::Serialize;

/// A rally as one camera found it.
#[derive(Clone, Debug)]
pub struct Sighting {
    pub rally: Rally,
    /// How sure the search was, to compare with the threshold.
    pub score: f64,
    /// Neither waiting players nor a whistle came before it.
    pub alone: bool,
}

/// How many rallies of the match each way finds.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Compared {
    pub name: String,
    pub rallies: usize,
    /// Against the rallies in the match, if there are any.
    pub stats: Option<detect::Stats>,
}

/// Serves closer together than this are the same to the eye.
const CLOSE: f64 = 0.6;
/// Cameras further apart than this about a moment need a look.
const START_APART: f64 = 1.0;
const END_APART: f64 = 2.0;
/// This far above the threshold, a rally that only an extra camera saw is added.
const SURE: f64 = 0.6;

fn overlap(a: &Rally, b: &Rally) -> f64 {
    a.dead.min(b.dead) - a.serve.max(b.serve)
}
fn other(s: Side) -> Side {
    if s == Side::Near { Side::Far } else { Side::Near }
}

/// For every rally of the main camera, the one of the other camera that overlaps it most.
/// Each is used once.
fn pairs(main: &[Sighting], extra: &[Sighting]) -> Vec<Option<usize>> {
    let mut all: Vec<(f64, usize, usize)> = Vec::new();
    for (i, a) in main.iter().enumerate() {
        for (j, b) in extra.iter().enumerate() {
            let o = overlap(&a.rally, &b.rally);
            if o > 0.3 {
                all.push((o, i, j));
            }
        }
    }
    all.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (mut out, mut used) = (vec![None; main.len()], vec![false; extra.len()]);
    for (_, i, j) in all {
        if out[i].is_none() && !used[j] {
            (out[i], used[j]) = (Some(j), true);
        }
    }
    out
}

/// Is the other camera behind the other end line? Then near for one is far for the other.
/// Told by who serves in the rallies that both saw. The other end if there's nothing to go by.
pub fn opposite(main: &[Sighting], extra: &[Sighting]) -> bool {
    let (mut same, mut all) = (0, 0);
    for (a, p) in main.iter().zip(pairs(main, extra)) {
        let Some(b) = p.map(|j| &extra[j]) else { continue };
        if (a.rally.serve - b.rally.serve).abs() < 1.0 {
            all += 1;
            same += (a.rally.serving == b.rally.serving) as usize;
        }
    }
    2 * same <= all
}

/// Adds what one more camera saw. `covers` tells whether it was filming at a time.
pub fn join(main: &[Sighting], extra: &[Sighting], opposite: bool, covers: &dyn Fn(f64) -> bool, threshold: f64) -> Vec<Sighting> {
    let extra: Vec<Sighting> = extra.iter().cloned().map(|mut s| {
        if opposite {
            s.rally.serving = s.rally.serving.map(other);
        }
        s
    }).collect();
    let mut out = Vec::new();
    for (a, p) in main.iter().zip(pairs(main, &extra)) {
        let mut a = a.clone();
        let Some(b) = p.map(|j| &extra[j]) else {
            // The other camera was looking and saw nothing. Only a clear rally stands on its own.
            a.rally.flagged |= covers(a.rally.serve) && a.score < threshold + 2.0 * SURE;
            out.push(a);
            continue;
        };
        let (r, q) = (&mut a.rally, &b.rally);
        let better = b.score > a.score;
        let (starts, ends) = ((r.serve - q.serve).abs(), (r.dead - q.dead).abs());
        let sides = r.serving == q.serving;
        if better {
            r.serving = q.serving;
        }
        if starts > CLOSE && better {
            r.serve = q.serve;
        }
        // A camera that lost the ball ends the rally too early.
        r.dead = r.dead.max(q.dead);
        r.flagged = (r.flagged && q.flagged) || !sides || starts > START_APART || ends > END_APART;
        a.score = a.score.max(b.score);
        r.confidence = Some((a.score / 3.0).min(1.0));
        a.alone &= b.alone;
        out.push(a);
    }
    for b in &extra {
        if b.score >= threshold + SURE && !main.iter().any(|a| overlap(&a.rally, &b.rally) > -1.0) {
            let mut b = b.clone();
            b.rally.id.insert(0, 'x');
            b.rally.flagged = true;
            out.push(b);
        }
    }
    out.sort_by(|a, b| a.rally.serve.total_cmp(&b.rally.serve));
    // A later end or an earlier serve must not run into the neighbour.
    for i in 1..out.len() {
        let next = out[i].rally.serve;
        let before = &mut out[i - 1].rally;
        if before.dead > next - 0.5 {
            before.dead = (next - 0.5).max(before.serve + 0.3);
            before.flagged = true;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Origin;

    fn seen(serve: f64, dead: f64, side: Side, score: f64) -> Sighting {
        let rally = Rally { id: format!("a{serve}"), serve, dead, serving: Some(side), origin: Origin::Auto, confidence: Some(score / 3.0), flagged: score < 1.6, no_point: false, how: None, score_before: None };
        Sighting { rally, score, alone: false }
    }
    use Side::{Far, Near};

    #[test]
    fn the_cameras_help_each_other() {
        let main = vec![seen(10.0, 18.0, Far, 2.5), seen(43.0, 50.0, Far, 1.4), seen(70.0, 74.0, Near, 2.5), seen(100.0, 103.0, Near, 1.2)];
        // The second serve came late for the main camera, and it lost the third ball early.
        let extra = vec![seen(10.2, 17.5, Near, 2.6), seen(40.0, 50.3, Near, 2.8), seen(70.1, 79.0, Far, 2.2), seen(130.0, 138.0, Near, 2.4), seen(160.0, 163.0, Near, 1.2)];
        assert!(opposite(&main, &extra));
        let out = join(&main, &extra, true, &|_| true, 1.0);
        let r: Vec<_> = out.iter().map(|s| (s.rally.serve, s.rally.dead, s.rally.serving.unwrap(), s.rally.flagged)).collect();
        assert_eq!(r, vec![
            (10.0, 18.0, Far, false), (40.0, 50.3, Far, true), (70.0, 79.0, Near, true), (100.0, 103.0, Near, true),
            // Only the other camera saw this one. The unsure one after it is left out.
            (130.0, 138.0, Far, true),
        ]);
    }

    #[test]
    fn a_camera_at_the_same_end_is_noticed() {
        let main = vec![seen(10.0, 18.0, Far, 2.5), seen(40.0, 50.0, Near, 2.4)];
        assert!(!opposite(&main, &main));
        let out = join(&main, &main, false, &|_| true, 1.0);
        assert!(out.iter().zip(&main).all(|(a, b)| a.rally.serving == b.rally.serving && !a.rally.flagged));
    }

    #[test]
    fn rallies_never_run_into_each_other() {
        let main = vec![seen(10.0, 14.0, Far, 2.5), seen(24.0, 30.0, Near, 2.5)];
        let extra = vec![seen(10.0, 24.4, Near, 2.5)];
        let out = join(&main, &extra, true, &|_| true, 1.0);
        assert!(out[0].rally.dead < out[1].rally.serve && out[0].rally.flagged);
    }
}
