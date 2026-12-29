//! Checks where a rally ends with what was learned from matches corrected by hand.
//!
//! After the point the ball is often picked up or passed back, which looks a lot
//! like play. A set of small decision trees rates every flight as play or not.
//! It only steps in when it puts the end much earlier than the rules do, because
//! on its own it cuts too many rallies short. `tools/train_ends.py` makes the trees.
use std::sync::OnceLock;

pub const FEATURES: usize = 25;
/// Seconds the learned end has to be earlier before it counts.
const MUCH_EARLIER: f64 = 3.0;

/// One flight of the ball after a serve, described for the trees.
#[derive(Debug, Clone)]
pub struct Step {
    pub start: f64,
    pub end: f64,
    /// Height when last seen, in metres.
    pub height: f64,
    pub features: [f32; FEATURES],
}

struct Node {
    feature: usize,
    limit: f32,
    left: usize,
    right: usize,
    value: f64,
}
struct Trees {
    base: f64,
    trees: Vec<Vec<Node>>,
}

/// One tree per line: nodes separated by ";". A leaf is its value, a branch is
/// "feature,limit,left,right". The first line is the starting value.
fn read(text: &str) -> Option<Trees> {
    let mut lines = text.lines();
    let base = lines.next()?.parse().ok()?;
    let trees = lines.map(|l| l.split(';').map(|n| {
        let v: Vec<&str> = n.split(',').collect();
        Some(match v[..] {
            [value] => Node { feature: usize::MAX, limit: 0.0, left: 0, right: 0, value: value.parse().ok()? },
            [f, limit, left, right] => Node { feature: f.parse().ok()?, limit: limit.parse().ok()?, left: left.parse().ok()?, right: right.parse().ok()?, value: 0.0 },
            _ => return None,
        })
    }).collect()).collect::<Option<Vec<Vec<Node>>>>()?;
    Some(Trees { base, trees })
}

fn trees() -> &'static Trees {
    static TREES: OnceLock<Trees> = OnceLock::new();
    TREES.get_or_init(|| read(include_str!("../models/ends.txt")).expect("the file with the trees is part of the app"))
}

/// Above 0: this flight looks like play.
pub fn play(features: &[f32; FEATURES]) -> f64 {
    let t = trees();
    t.trees.iter().fold(t.base, |sum, tree| {
        let mut n = &tree[0];
        while n.feature != usize::MAX {
            n = &tree[if features[n.feature] <= n.limit { n.left } else { n.right }];
        }
        sum + n.value
    })
}

/// Where the trees put the end: after the flight up to which the most looks like play.
pub fn learned(steps: &[Step]) -> Option<f64> {
    let (mut sum, mut best) = (0.0, f64::MIN);
    let (mut seen, mut end) = (f64::MIN, None);
    for s in steps {
        sum += play(&s.features).clamp(-4.6, 4.6);
        seen = s.end.max(seen);
        if sum > best {
            best = sum;
            // Let the ball finish falling.
            end = Some(seen + 0.6 * ((s.height - 0.1).max(0.0) / 4.9).sqrt().min(0.9) + 0.2);
        }
    }
    end
}

/// The end from the rules, unless the learned one is much earlier.
pub fn check(rules: f64, steps: &[Step]) -> f64 {
    learned(steps).filter(|e| rules - e > MUCH_EARLIER).unwrap_or(rules)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trees_are_read_and_followed() {
        let t = read("0.5\n1,2.5,1,2;-1.0;3,0,3,4;2.0;4.0\n0.25").unwrap();
        assert_eq!((t.base, t.trees.len(), t.trees[0].len()), (0.5, 2, 5));
        assert!(read("0.5\n1,2").is_none());
        // The real ones only refer to features and nodes that exist.
        for tree in &trees().trees {
            for n in tree.iter().filter(|n| n.feature != usize::MAX) {
                assert!(n.feature < FEATURES && n.left < tree.len() && n.right < tree.len());
            }
        }
    }

    #[test]
    fn small_disagreements_change_nothing() {
        assert_eq!(check(20.0, &[]), 20.0);
        let step = Step { start: 18.0, end: 18.5, height: 1.0, features: [0.0; FEATURES] };
        assert_eq!(check(19.0, &[step]), 19.0);
    }
}
