//! Says whether the graphics card can be used, and how fast it is.
//! With a video, also looks for the ball in its first minute both ways and compares.
use rallycut_core::{ball, net, project::Source};
use std::{path::Path, sync::atomic::AtomicBool};

fn main() {
    println!("{:?}", net::status());
    println!("{:?}", net::compare(3.0));
    let Some(video) = std::env::args().nth(1) else { return };
    let s: Source = rallycut_core::ffmpeg::probe(Path::new(&video), "s".into()).unwrap();
    let mut found = Vec::new();
    for card in [false, true] {
        net::use_card(card);
        let dir = std::env::temp_dir().join(format!("rallycut-card-{card}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Results go next to the preview, so each way gets its own folder.
        let preview = dir.join("v.mp4");
        std::fs::copy(&video, &preview).unwrap();
        let start = std::time::Instant::now();
        ball::track(&[(s.clone(), preview.clone(), 0.0, 1.0)], ball::Model::Current, &AtomicBool::new(false), &|_| {}).unwrap();
        println!("card {card}: {:.1} s", start.elapsed().as_secs_f64());
        found.push(ball::load(&preview, 0).unwrap());
    }
    let (mut same, mut all, mut off) = (0, 0, 0f32);
    for (a, b) in found[0].frames.iter().zip(&found[1].frames) {
        for (p, q) in a.iter().zip(b).filter(|(p, _)| p.score > 0.1) {
            all += 1;
            let d = (p.x - q.x).abs().max((p.y - q.y).abs()).max((p.score - q.score).abs());
            same += (d < 0.005) as usize;
            off = off.max(d);
        }
    }
    println!("{same} of {all} possible balls are the same, largest difference {off:.5}");
}
