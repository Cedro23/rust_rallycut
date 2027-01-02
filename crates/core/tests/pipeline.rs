//! Runs the real ffmpeg on generated footage.
//! Every second of the test footage has its own grey level, so a wrong cut shows.
use rallycut_core::{export, ffmpeg, preview, project::*};
use std::{path::Path, process::Command, sync::atomic::AtomicBool};

fn footage(path: &Path, secs: u32, first: u32, audio: bool) {
    let mut c = Command::new("ffmpeg");
    c.args(["-v", "error", "-y", "-f", "lavfi", "-i"]).arg(format!(
        "color=black:s=320x180:r=100:d={secs},format=gray,geq=lum='20+10*({first}+floor(T))'"
    ));
    if audio {
        c.args(["-f", "lavfi", "-i", &format!("sine=440:r=48000:d={secs}")]);
    }
    c.args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "5", "-pix_fmt", "yuv420p", "-g", "300"]).arg(path);
    assert!(c.status().unwrap().success());
}

/// Average brightness of each output frame.
fn levels(path: &Path) -> Vec<f64> {
    let out = Command::new("ffmpeg")
        .args(["-v", "error", "-i"]).arg(path)
        .args(["-vf", "scale=1:1:flags=area,format=gray", "-f", "rawvideo", "-"])
        .output().unwrap();
    out.stdout.iter().map(|b| *b as f64).collect()
}

fn rally(serve: f64, dead: f64) -> Rally {
    Rally { id: format!("{serve}"), serve, dead, serving: None, origin: Origin::Manual, confidence: None, flagged: false, no_point: false, how: None, score_before: None }
}

fn project(dir: &Path) -> Project {
    let (a, b) = (dir.join("it's a.mp4"), dir.join("b.mp4"));
    footage(&a, 10, 0, true);
    footage(&b, 10, 10, false);
    Project {
        version: VERSION,
        name: "t".into(),
        sources: vec![ffmpeg::probe(&a, "a".into()).unwrap(), ffmpeg::probe(&b, "b".into()).unwrap()],
        matches: vec![Match {
            id: "m".into(), name: "M".into(), team_a: "AAA".into(), team_b: "BBB".into(),
            start: 0.0, end: 20.0,
            set_starts: vec![14.0],
            swapped_sets: vec![], ends_change_at: None, tie_break_at: None, exported: None, cover: None,
            // The second rally runs across the two files.
            rallies: vec![Rally { how: Some("ace".into()), ..rally(3.0, 4.0) }, rally(9.0, 11.0), rally(16.0, 17.0)],
            maybe: vec![], courts: vec![], view_courts: Default::default(),
        }],
        margins: Margins { before: 1.0, after: 1.0 },
        scoreboard: Default::default(),
        result: Default::default(),
        views: vec![],
    }
}

#[test]
fn export_contains_exactly_the_rallies() {
    let dir = tempfile::tempdir().unwrap();
    let p = project(dir.path());
    let out = dir.path().join("out.mp4");
    export::export(&p, "m", &out, false, &Default::default(), None, &AtomicBool::new(false), &|_| {}).unwrap();

    // Seconds 2-4, 8-11 and 15-17 of the day, at 50 frames per second.
    let expected: Vec<u32> = [2, 3, 4, 8, 9, 10, 11, 15, 16, 17].into();
    let got = levels(&out);
    assert_eq!(got.len(), expected.len() * 50);
    // Limited-range grey: compare each second's level with the untouched source.
    let mut source = levels(Path::new(&p.sources[0].path));
    source.extend(levels(Path::new(&p.sources[1].path)));
    for (i, level) in got.iter().enumerate() {
        let want = source[(expected[i / 50] * 100 + 50) as usize];
        assert!((level - want).abs() <= 3.0, "frame {i}: {level} instead of {want}");
    }
    let info = ffmpeg::probe(&out, "o".into()).unwrap();
    assert!(info.has_audio);
    assert!((info.duration - 10.0).abs() < 0.03, "{}", info.duration);
    assert_eq!(std::fs::read_to_string(dir.path().join("out.chapters.txt")).unwrap(), "0:00 Set 1\n0:07 Set 2");
    // Nothing left behind.
    assert!(!std::fs::read_dir(dir.path()).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("rallycut-")));
}

#[test]
fn ends_with_the_final_score() {
    let dir = tempfile::tempdir().unwrap();
    let p = project(dir.path());
    let picture = dir.path().join("white.jpg");
    ffmpeg::run(&["-f", "lavfi", "-i", "color=white:s=320x180:d=1", "-frames:v", "1", &picture.to_string_lossy()].map(String::from), 1.0, &AtomicBool::new(false), &|_| {}).unwrap();
    let image = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, std::fs::read(&picture).unwrap());
    let result = export::ResultScreen { image: image.clone(), thumbnail: image, seconds: 3.0 };
    let out = dir.path().join("out.mp4");
    export::export(&p, "m", &out, false, &Default::default(), Some(&result), &AtomicBool::new(false), &|_| {}).unwrap();
    let got = levels(&out);
    // The ten seconds of rallies, then three seconds of the picture that fades in and out.
    assert_eq!(got.len(), 13 * 50);
    assert!(got[500] < 40.0 && got[575] > 220.0 && got[649] < 40.0, "{} {} {}", got[500], got[575], got[649]);
    let info = ffmpeg::probe(&out, "o".into()).unwrap();
    assert!((info.duration - 13.0).abs() < 0.03, "{}", info.duration);
    assert!(dir.path().join("out thumbnail.jpg").is_file());
}

#[test]
fn never_overwrites_the_original() {
    let dir = tempfile::tempdir().unwrap();
    let p = project(dir.path());
    let src = Path::new(&p.sources[0].path);
    assert!(export::export(&p, "m", src, false, &Default::default(), None, &AtomicBool::new(false), &|_| {}).is_err());
    assert!(ffmpeg::probe(src, "x".into()).is_ok());
}

#[test]
fn preview_keeps_time() {
    let dir = tempfile::tempdir().unwrap();
    let p = project(dir.path());
    let out = preview::path_for(&dir.path().join("day.rallycut"), &p.sources[0]);
    preview::build(&p.sources[0], &out, &AtomicBool::new(false), &|_| {}).unwrap();
    let info = ffmpeg::probe(&out, "o".into()).unwrap();
    assert!((info.duration - 10.0).abs() < 0.03);
    assert_eq!(info.fps_num / info.fps_den, 50);
}

#[test]
fn close_rallies_are_joined_and_sets_are_kept_apart() {
    let mut m = Match {
        id: "m".into(), name: "".into(), team_a: "".into(), team_b: "".into(), start: 0.0, end: 100.0,
        set_starts: vec![], swapped_sets: vec![], ends_change_at: None, tie_break_at: None, exported: None, cover: None, rallies: vec![rally(10.0, 12.0), rally(14.0, 16.0)], maybe: vec![], courts: vec![], view_courts: Default::default(),
    };
    let margins = Margins { before: 2.0, after: 1.5 };
    assert_eq!(m.clips(margins, false), [Clip { start: 8.0, end: 17.5, set: 1 }]);
    m.set_starts = vec![13.0];
    assert_eq!(m.clips(margins, false), [Clip { start: 8.0, end: 13.5, set: 1 }, Clip { start: 13.5, end: 17.5, set: 2 }]);
    m.rallies[1].no_point = true;
    assert_eq!(m.clips(margins, true).len(), 2);
    assert_eq!(m.clips(margins, false), [Clip { start: 8.0, end: 13.5, set: 1 }]);
}

#[test]
fn project_survives_saving() {
    let dir = tempfile::tempdir().unwrap();
    let p = project(dir.path());
    let path = dir.path().join("day.rallycut");
    p.save(&path).unwrap();
    p.save(&path).unwrap();
    let q = Project::load(&path).unwrap();
    assert_eq!(serde_json::to_string(&p).unwrap(), serde_json::to_string(&q).unwrap());
}

#[test]
fn pictures_are_laid_over_the_right_moments() {
    let dir = tempfile::tempdir().unwrap();
    let p = project(dir.path());
    // A white picture as large as the video, so that its frames are all white.
    let png = dir.path().join("white.png");
    assert!(Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", "color=white:s=320x180", "-frames:v", "1"]).arg(&png).status().unwrap().success());
    let image = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, std::fs::read(&png).unwrap());
    // In the first clip (day 2-5), and across the two files (day 9.5-10.5).
    let overlay = export::Overlay { images: vec![image], x: 0, y: 0, shown: vec![(3.0, 3.5, 0), (9.5, 10.5, 0)] };
    let out = dir.path().join("out.mp4");
    export::export(&p, "m", &out, false, &overlay, None, &AtomicBool::new(false), &|_| {}).unwrap();
    let white: Vec<usize> = levels(&out).iter().enumerate().filter(|(_, l)| **l > 240.0).map(|(i, _)| i).collect();
    let expected: Vec<usize> = (50..75).chain(225..275).collect();
    assert_eq!(white, expected);
}
