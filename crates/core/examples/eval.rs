//! Development only: scores the detection on projects whose rallies were marked by hand.
//! `cargo run --example eval -- project.rallycut [threshold]`
use rallycut_core::{detect, preview, project::Project};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let path = std::path::Path::new(&a[1]);
    let threshold = a.get(2).and_then(|t| t.parse().ok()).unwrap_or(detect::DEFAULT_THRESHOLD);
    let p = Project::load(path).unwrap();
    for m in &p.matches {
        let s = &p.sources[0];
        let (t0, frames, _) = detect::gather(s, &preview::path_for(path, s), m.start, m.end).unwrap();
        let aspect = s.width as f64 / s.height as f64;
        let cams: Vec<_> = m.courts.iter().map(|c| (c.from - t0, detect::Camera::from_court(&c.corners, aspect).unwrap())).collect();
        let fps = rallycut_core::ball::fps(s);
        let found: Vec<_> = detect::find(&frames, fps, &cams, threshold).iter().map(|f| f.rally(String::new(), t0, threshold)).collect();
        let st = detect::compare(&found, &m.rallies);
        println!("{} found {}/{} missed {:.1?} extra {:.1?} start {:.2}/{:.1} end {:.2}/{:.1}", m.name, st.found, st.compared, st.missed, st.extra, st.start_error, st.worst_start, st.end_error, st.worst_end);
        for r in &m.rallies {
            let d = found.iter().find(|d| d.serve < r.dead && d.dead > r.serve);
            println!("{:7.1} {:5.1}s  {}", r.serve, r.dead - r.serve, d.map_or("MISSED".into(), |d| format!("start {:+.2} end {:+.2} conf {:.2}{}", d.serve - r.serve, d.dead - r.dead, d.confidence.unwrap(), if d.flagged { " check" } else { "" })));
        }
    }
}
