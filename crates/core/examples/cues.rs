//! Development only: runs the people and sound search on a project and prints what it finds.
//! `cargo run --release --example cues -- project.rallycut`
use rallycut_core::{cues, detect, preview, project::Project};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let path = std::path::Path::new(&a[1]);
    let p = Project::load(path).unwrap();
    for m in &p.matches {
        let s = &p.sources[0];
        let v = preview::path_for(path, s);
        let began = std::time::Instant::now();
        cues::search(&[(s.clone(), v.clone(), m.start, m.end, m.courts[0].corners)], &Default::default(), &|_| ()).unwrap();
        println!("{} {:.1} s of work for {:.0} s of video", m.name, began.elapsed().as_secs_f64(), m.end - m.start);
        let aspect = s.width as f64 / s.height as f64;
        let cam = detect::Camera::from_court(&m.courts[0].corners, aspect).unwrap();
        let (t0, frames, whistles) = cues::load(s, &v, m.start, m.end).unwrap();
        let ready: Vec<_> = cues::ready(&frames, aspect, &|_| &cam).into_iter().map(|r| cues::Ready { from: r.from + t0, to: r.to + t0 }).collect();
        println!("people per picture {:.1}", frames.iter().map(Vec::len).sum::<usize>() as f64 / frames.len() as f64);
        println!("ready {:?}", ready.iter().map(|r| (r.from, r.to)).collect::<Vec<_>>());
        println!("{} whistles, ours {:?}", whistles.len(), cues::ours(&whistles, &ready).iter().map(|w| (w.from * 10.0).round() / 10.0).collect::<Vec<_>>());
    }
}
