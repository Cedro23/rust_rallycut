//! Small decision trees, learned in Python and written as text by the scripts in `tools`.

struct Node {
    feature: usize,
    limit: f32,
    left: usize,
    right: usize,
    value: f64,
}

pub struct Trees {
    base: f64,
    trees: Vec<Vec<Node>>,
}

impl Trees {
    /// One tree per line: nodes separated by ";". A leaf is its value, a branch is
    /// "feature,limit,left,right". The first line is the starting value.
    pub fn read(text: &str) -> Option<Trees> {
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

    /// The log-odds: above 0 is more likely yes than no.
    pub fn value(&self, features: &[f32]) -> f64 {
        self.trees.iter().fold(self.base, |sum, tree| {
            let mut n = &tree[0];
            while n.feature != usize::MAX {
                n = &tree[if features[n.feature] <= n.limit { n.left } else { n.right }];
            }
            sum + n.value
        })
    }

    /// Do they only refer to nodes that exist, and to this many features?
    pub fn fits(&self, features: usize) -> bool {
        self.trees.iter().all(|t| t.iter().filter(|n| n.feature != usize::MAX).all(|n| n.feature < features && n.left < t.len() && n.right < t.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trees_are_read_and_followed() {
        let t = Trees::read("0.5\n1,2.5,1,2;-1.0;3,0,3,4;2.0;4.0\n0.25").unwrap();
        assert_eq!(t.value(&[0.0, 2.5, 0.0, 9.0]), 0.5 - 1.0 + 0.25);
        assert_eq!(t.value(&[0.0, 2.6, 0.0, 0.1]), 0.5 + 4.0 + 0.25);
        assert!(t.fits(4) && !t.fits(3));
        assert!(Trees::read("0.5\n1,2").is_none());
    }
}
