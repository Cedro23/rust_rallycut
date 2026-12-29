//! Development only: writes the flights of corrected matches for `tools/train_ends.py`.
//! `cargo run --release --example ends -- out.json match1.rallycut match2.rallycut ...`
use rallycut_core::{ball, cues, detect, preview, project::Project};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let mut all = Vec::new();
    for f in &a[2..] {
        let path = std::path::Path::new(f);
        let p = Project::load(path).unwrap();
        let (m, s) = (&p.matches[0], &p.sources[0]);
        let v = preview::path_for(path, s);
        let aspect = s.width as f64 / s.height as f64;
        let cams: Vec<_> = m.courts.iter().map(|c| (c.from, detect::Camera::from_court(&c.corners, aspect).unwrap())).collect();
        let (t0, frames, _) = detect::gather(s, &v, m.start, m.end).unwrap();
        let local: Vec<_> = cams.iter().map(|(t, c)| (t - t0, c.clone())).collect();
        let (c0, people, heard) = cues::load(s, &v, m.start, m.end).unwrap();
        let cam = |t: f64| cams.iter().rev().find(|(c, _)| *c <= t + c0).map_or(&cams[0].1, |(_, c)| c);
        let ready: Vec<_> = cues::ready(&people, aspect, &cam).into_iter().map(|r| r.later(c0)).filter(|r| r.to > m.start && r.to < m.end).collect();
        let whistles = cues::ours(&heard, &ready);
        let near = cues::near_half(&people, &cam).into_iter().map(|n| [n[0] + c0, n[1], n[2]]).collect();
        let c = cues::Cues { ready, whistles, near }.since(t0);
        let checked = detect::find(&frames, ball::fps(s), &local, detect::DEFAULT_THRESHOLD, &c);
        let rallies: Vec<_> = detect::followed(&frames, ball::fps(s), &local, detect::DEFAULT_THRESHOLD, &c).into_iter().zip(checked)
            .filter_map(|((serve, dead, steps), now)| {
                let real = m.rallies.iter().find(|r| (r.serve - serve - t0).abs() < 2.0)?;
                Some(serde_json::json!({ "real": real.dead - t0, "rules": dead, "checked": now.dead,
                    "steps": steps.iter().map(|s| (s.start, s.end, s.height, s.features.to_vec())).collect::<Vec<_>>() }))
            }).collect();
        println!("{} {} rallies", m.name, rallies.len());
        all.push(serde_json::json!({ "name": m.name, "rallies": rallies }));
    }
    std::fs::write(&a[1], serde_json::to_string(&all).unwrap()).unwrap();
}
