//! Checks where a rally ends with what was learned from matches corrected by hand.
//!
//! After the point the ball is often picked up or passed back, which looks a lot
//! like play. A set of small decision trees rates every flight as play or not.
//! It only steps in when it puts the end much earlier than the rules do, because
//! on its own it cuts too many rallies short. `tools/train_ends.py` makes the trees.
use crate::trees::Trees;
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

fn trees() -> &'static Trees {
    static TREES: OnceLock<Trees> = OnceLock::new();
    TREES.get_or_init(|| Trees::read(include_str!("../models/ends.txt")).expect("the file with the trees is part of the app"))
}

/// Above 0: this flight looks like play.
pub fn play(features: &[f32; FEATURES]) -> f64 {
    trees().value(features)
}

/// Seconds from when the ball was last seen, at this height, until it's dead.
pub fn fall(height: f64) -> f64 {
    0.6 * ((height - 0.1).max(0.0) / 4.9).sqrt().min(0.9) + 0.2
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
            end = Some(seen + fall(s.height));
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
    fn the_trees_fit() {
        assert!(trees().fits(FEATURES));
    }

    #[test]
    fn small_disagreements_change_nothing() {
        assert_eq!(check(20.0, &[]), 20.0);
        let step = Step { start: 18.0, end: 18.5, height: 1.0, features: [0.0; FEATURES] };
        assert_eq!(check(19.0, &[step]), 19.0);
    }
}
