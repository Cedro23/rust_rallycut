//! Puts together what several cameras found. The main camera leads: the others
//! confirm its rallies, correct them where they saw more, and add what it missed.
use crate::{cues::Ready, detect, judge::MAYBE, project::{Rally, Side}};
use serde::Serialize;

/// A rally as one camera found it.
#[derive(Clone, Debug)]
pub struct Sighting {
    pub rally: Rally,
    /// How sure the search was, to compare with the threshold.
    pub score: f64,
    /// Neither waiting players nor a whistle came before it.
    pub alone: bool,
    /// How likely it was a rally at all, 0 to 1.
    pub real: f64,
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
        // What both saw is no longer doubtful just because one of them had a poor view.
        a.real = a.real.max(b.real);
        out.push(a);
    }
    for b in &extra {
        if b.score >= threshold + SURE && b.real >= MAYBE && !main.iter().any(|a| overlap(&a.rally, &b.rally) > -1.0) {
            let mut b = b.clone();
            b.rally.id.insert(0, 'x');
            b.rally.flagged = true;
            out.push(b);
        }
    }
    out.sort_by(|a, b| a.rally.serve.total_cmp(&b.rally.serve));
    // A later end or an earlier serve must not run into the neighbour.
    for i in 1..out.len() {
        if out[i].real < MAYBE {
            continue;
        }
        let next = out[i].rally.serve;
        let before = &mut out[i - 1].rally;
        if before.dead > next - 0.5 {
            before.dead = (next - 0.5).max(before.serve + 0.3);
            before.flagged = true;
        }
    }
    out
}

/// Above this, a rally counts even if only the first ball model saw it, times the threshold.
const ALONE_FIRST: f64 = 2.7;
/// The same for the second model.
const ALONE_SECOND: f64 = 2.25;
/// How much earlier the other model may have seen the serve.
const LATE: f64 = 4.0;
/// The players start moving about when the ball is hit, not this long after it.
const STOOD: f64 = 0.9;

/// Puts together what one camera found with each of the two ball models.
pub fn agree(first: &[Sighting], second: &[Sighting], threshold: f64, ready: &[Ready]) -> Vec<Sighting> {
    let meets = |a: &Rally, b: &Rally| overlap(a, b) > 0.3;
    let mut out: Vec<Sighting> = Vec::new();
    for (i, a) in first.iter().enumerate() {
        let mut a = a.clone();
        let best = second.iter().filter(|b| meets(&a.rally, &b.rally)).max_by(|x, y| overlap(&a.rally, &x.rally).total_cmp(&overlap(&a.rally, &y.rally)));
        let Some(b) = best else {
            if a.score >= ALONE_FIRST * threshold.min(1.1) {
                a.rally.flagged = true;
                out.push(a);
            }
            continue;
        };
        // One of them often misses the serve and only sees the ball after it.
        let early = a.rally.serve - b.rally.serve;
        let free = i == 0 || first[i - 1].rally.dead < b.rally.serve;
        // Unless the teams were still waiting then: that was the server bouncing the ball.
        let waited = ready.iter().filter(|r| r.firm && r.from < b.rally.serve).any(|r| r.to > b.rally.serve + STOOD && (a.rally.serve - r.to).abs() < r.to - b.rally.serve);
        if (CLOSE..LATE).contains(&early) && free && !waited {
            (a.rally.serve, a.rally.serving) = (b.rally.serve, b.rally.serving);
        }
        // The first lost the ball in the middle of a rally, and the second didn't.
        if let Some(last) = out.last_mut() {
            let whole = second.iter().any(|b| b.score >= ALONE_FIRST && b.rally.serve < last.rally.serve + 1.0 && meets(&b.rally, &last.rally) && meets(&b.rally, &a.rally));
            if whole {
                last.rally.dead = a.rally.dead;
                last.rally.flagged = true;
                continue;
            }
        }
        out.push(a);
    }
    for b in second {
        if b.score >= ALONE_SECOND * threshold.min(1.1) && !first.iter().any(|a| overlap(&a.rally, &b.rally) > -1.0) {
            let mut b = b.clone();
            b.rally.id.insert(0, 'b');
            b.rally.flagged = true;
            out.push(b);
        }
    }
    out.sort_by(|a, b| a.rally.serve.total_cmp(&b.rally.serve));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Origin;

    fn seen(serve: f64, dead: f64, side: Side, score: f64) -> Sighting {
        let rally = Rally { id: format!("a{serve}"), serve, dead, serving: Some(side), origin: Origin::Auto, confidence: Some(score / 3.0), flagged: score < 1.6, no_point: false, how: None, score_before: None };
        Sighting { rally, score, alone: false, real: 1.0 }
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
    fn a_serve_is_not_moved_into_the_time_the_teams_waited() {
        let first = [seen(33.0, 40.0, Near, 2.5), seen(63.0, 70.0, Near, 2.5)];
        let second = [seen(31.0, 40.0, Far, 2.5), seen(61.0, 70.0, Far, 2.5)];
        // They stood until the later serve in the first one, and until the earlier one in the second.
        let ready = [Ready { from: 26.0, to: 33.0, firm: true }, Ready { from: 55.0, to: 61.3, firm: true }];
        let out: Vec<_> = agree(&first, &second, 1.0, &ready).iter().map(|s| (s.rally.serve, s.rally.serving.unwrap())).collect();
        assert_eq!(out, [(33.0, Near), (61.0, Far)]);
    }

    #[test]
    fn a_second_camera_answers_a_question() {
        let doubtful = |mut s: Sighting| { s.real = 0.1; s };
        let main = [doubtful(seen(10.0, 14.0, Far, 1.2)), doubtful(seen(40.0, 42.0, Far, 1.2)), seen(60.0, 66.0, Near, 2.5)];
        let extra = [seen(10.1, 14.5, Far, 2.4), seen(60.0, 66.0, Near, 2.4), doubtful(seen(90.0, 93.0, Near, 2.4))];
        let out: Vec<_> = join(&main, &extra, false, &|_| true, 1.0).iter().map(|s| (s.rally.serve, s.real >= MAYBE)).collect();
        assert_eq!(out, [(10.0, true), (40.0, false), (60.0, true)]);
    }

    #[test]
    fn both_ball_models_correct_each_other() {
        let first = [seen(10.0, 18.0, Far, 2.5), seen(33.0, 40.0, Near, 2.5), seen(50.0, 52.0, Far, 1.5), seen(70.0, 78.0, Far, 3.0), seen(100.0, 104.0, Near, 2.9), seen(108.0, 115.0, Far, 2.9)];
        let second = [seen(10.1, 18.5, Far, 2.4), seen(30.0, 40.0, Far, 2.5), seen(85.0, 90.0, Near, 2.4), seen(93.0, 95.0, Near, 1.3), seen(100.0, 115.2, Near, 3.0)];
        let out: Vec<_> = agree(&first, &second, 1.0, &[]).iter().map(|s| (s.rally.serve, s.rally.dead, s.rally.serving.unwrap(), s.rally.flagged)).collect();
        assert_eq!(out, [
            (10.0, 18.0, Far, false),
            // Seen from the serve on by the second only.
            (30.0, 40.0, Far, false),
            // The doubtful one at 50 is gone. A clear one stays, whoever saw it.
            (70.0, 78.0, Far, true), (85.0, 90.0, Near, true),
            // One rally, which the first had cut in two.
            (100.0, 115.0, Near, true),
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
