//! Checks the 3D reasoning on a simulated match: a known camera films balls
//! that follow known paths, so the right answer is exact.
use rallycut_core::{
    ball::{Candidate, Frame},
    cues::{Cues, Ready},
    detect::{find, Camera, DEFAULT_THRESHOLD},
    project::Side,
};

// Corners marked on real footage, from behind an end line.
const COURT: [[f64; 2]; 4] = [[0.0497, 0.7407], [0.8894, 0.7383], [0.5715, 0.4157], [0.3490, 0.4110]];
const FPS: f64 = 25.0;

/// Films a ball going from `a` to `b` between two times.
fn film(frames: &mut [Frame], cam: &Camera, t0: f64, t1: f64, a: [f64; 3], b: [f64; 3]) {
    let d = t1 - t0;
    let vz = (b[2] - a[2]) / d + 9.81 / 2.0 * d;
    for f in (t0 * FPS).ceil() as usize..(t1 * FPS) as usize {
        let t = f as f64 / FPS - t0;
        let p = [a[0] + (b[0] - a[0]) * t / d, a[1] + (b[1] - a[1]) * t / d, a[2] + vz * t - 9.81 / 2.0 * t * t];
        if let Some((x, y, size)) = cam.see(p) {
            frames[f][0] = Candidate { x: x as f32, y: y as f32, score: 0.8, size: size as f32 };
        }
    }
}

#[test]
fn camera_is_found_from_the_corners() {
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    assert!((cam.position[1] + 5.9).abs() < 0.5 && (cam.position[2] - 2.6).abs() < 0.4, "{:?}", cam.position);
    // Corners in the wrong order are refused rather than giving nonsense.
    let [a, b, c, d] = COURT;
    assert!(Camera::from_court(&[c, d, a, b], 16.0 / 9.0).is_err());
}

#[test]
fn finds_serves_from_both_sides_and_ignores_the_ball_going_back() {
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    let mut v = vec![Frame::default(); (70.0 * FPS) as usize];
    // Far serve, reception, set, attack that lands near.
    film(&mut v, &cam, 9.0, 10.0, [4.0, 18.5, 1.2], [4.0, 18.3, 2.5]);
    film(&mut v, &cam, 10.0, 11.2, [4.0, 18.3, 2.5], [5.0, 3.0, 0.8]);
    film(&mut v, &cam, 11.2, 12.6, [5.0, 3.0, 0.8], [4.0, 8.0, 2.3]);
    film(&mut v, &cam, 12.6, 13.8, [4.0, 8.0, 2.3], [2.0, 8.0, 2.8]);
    film(&mut v, &cam, 13.8, 14.5, [2.0, 8.0, 2.8], [3.0, 15.0, 0.1]);
    // Someone passes the ball to a team mate during the break.
    film(&mut v, &cam, 22.0, 23.0, [3.0, 2.0, 1.2], [6.0, 5.0, 1.2]);
    // Near serve straight to the floor.
    film(&mut v, &cam, 40.0, 41.3, [7.0, 0.0, 2.4], [3.0, 16.0, 0.1]);
    let found = find(&v, FPS, &[(0.0, cam)], DEFAULT_THRESHOLD, &Default::default());
    assert_eq!(found.len(), 2, "{found:#?}");
    assert!((found[0].serve - 10.0).abs() < 0.15 && (found[0].dead - 14.5).abs() < 0.6, "{found:#?}");
    assert!((found[1].serve - 40.0).abs() < 0.3 && (found[1].dead - 41.3).abs() < 0.6, "{found:#?}");
    assert_eq!((found[0].side, found[1].side), (Side::Far, Side::Near));
}

#[test]
fn a_serve_into_the_net_is_a_rally_but_a_ball_rolled_back_is_not() {
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    let mut v = vec![Frame::default(); (60.0 * FPS) as usize];
    film(&mut v, &cam, 10.0, 10.7, [6.0, 0.0, 2.4], [5.0, 8.9, 1.4]);
    film(&mut v, &cam, 35.0, 36.2, [6.0, 1.0, 0.8], [5.0, 9.5, 0.2]);
    let found = find(&v, FPS, &[(0.0, cam)], DEFAULT_THRESHOLD, &Default::default());
    assert_eq!(found.len(), 1, "{found:#?}");
    assert!((found[0].serve - 10.0).abs() < 0.3, "{found:#?}");
}

#[test]
fn notices_a_camera_that_moves_but_not_people_walking_by() {
    use rallycut_core::{ball::{THUMB_H, THUMB_W}, detect::moved};
    let picture = |shift: usize, person: usize| -> Vec<u8> {
        (0..THUMB_W * THUMB_H)
            .map(|i| {
                let (x, y) = (i % THUMB_W + shift, i / THUMB_W);
                if person > 0 && (person..person + 12).contains(&x) && y > 20 { return 30 }
                (128.0 + 50.0 * (x as f64 * 0.31).sin() + 40.0 * (y as f64 * 0.23 + x as f64 * 0.05).cos()) as u8
            })
            .collect()
    };
    let still: Vec<_> = (0..20).map(|i| (i as f64 * 10.0, picture(0, i * 5))).collect();
    assert_eq!(moved(&still, 0.0), None);
    let bumped: Vec<_> = (0..20).map(|i| (i as f64 * 10.0, picture(if i < 12 { 0 } else { 2 }, i * 5))).collect();
    assert_eq!(moved(&bumped, 0.0), Some(120.0));
}

#[test]
fn glimpses_of_a_ball_after_the_point_dont_stretch_the_rally() {
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    let mut v = vec![Frame::default(); (40.0 * FPS) as usize];
    film(&mut v, &cam, 9.0, 10.0, [4.0, 18.5, 1.2], [4.0, 18.3, 2.5]);
    film(&mut v, &cam, 10.0, 11.2, [4.0, 18.3, 2.5], [5.0, 3.0, 0.8]);
    film(&mut v, &cam, 11.2, 12.6, [5.0, 3.0, 0.8], [4.0, 8.0, 2.3]);
    film(&mut v, &cam, 12.6, 13.4, [4.0, 8.0, 2.3], [3.0, 14.0, 0.6]);
    // Handed around afterwards, seen for a moment only.
    film(&mut v, &cam, 14.9, 15.2, [8.0, 2.0, 1.5], [8.5, 3.0, 1.8]);
    film(&mut v, &cam, 16.6, 16.9, [8.0, 3.0, 1.5], [7.5, 2.0, 1.8]);
    let found = find(&v, FPS, &[(0.0, cam)], DEFAULT_THRESHOLD, &Default::default());
    assert_eq!(found.len(), 1, "{found:#?}");
    assert!((found[0].dead - 13.5).abs() < 0.6, "{found:#?}");
}

#[test]
fn a_serve_hidden_from_view_is_found_when_the_teams_were_waiting() {
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    let mut v = vec![Frame::default(); (40.0 * FPS) as usize];
    // The serve at 10 s isn't seen, only what follows on the near side.
    film(&mut v, &cam, 11.4, 12.6, [5.0, 3.0, 0.8], [4.0, 7.0, 2.3]);
    film(&mut v, &cam, 12.6, 13.4, [4.0, 7.0, 2.3], [3.0, 5.0, 0.6]);
    let search = |cues: &Cues| find(&v, FPS, &[(0.0, cam.clone())], DEFAULT_THRESHOLD, cues);
    assert!(search(&Cues::default()).is_empty());
    let found = search(&Cues { ready: vec![Ready { from: 5.0, to: 10.5, firm: true }], ..Default::default() });
    assert_eq!(found.len(), 1, "{found:#?}");
    assert!((found[0].serve - 10.0).abs() < 0.8, "{found:#?}");
}

#[test]
fn players_standing_in_a_break_dont_make_a_rally() {
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    let mut v = vec![Frame::default(); (40.0 * FPS) as usize];
    film(&mut v, &cam, 11.4, 12.6, [5.0, 3.0, 0.8], [4.0, 7.0, 2.3]);
    film(&mut v, &cam, 12.6, 13.4, [4.0, 7.0, 2.3], [3.0, 5.0, 0.6]);
    let short = Cues { ready: vec![Ready { from: 9.0, to: 10.5, firm: false }], ..Default::default() };
    assert!(find(&v, FPS, &[(0.0, cam)], DEFAULT_THRESHOLD, &short).is_empty());
}

#[test]
fn a_camera_at_the_other_end_adds_what_the_main_one_missed() {
    use rallycut_core::views::{join, opposite, Sighting};
    let cam = Camera::from_court(&COURT, 16.0 / 9.0).unwrap();
    let empty = || vec![Frame::default(); (130.0 * FPS) as usize];
    let (mut main, mut extra) = (empty(), empty());
    // Both cameras see the same flights, each from behind its own end line.
    let turned = |p: [f64; 3]| [9.0 - p[0], 18.0 - p[1], p[2]];
    let mut play = |t: f64, seen_by_main: bool, far: bool| {
        let end = |p| if far { p } else { turned(p) };
        for (a, b, from, to) in [
            (-1.0, 0.0, [4.0, 18.5, 1.2], [4.0, 18.3, 2.5]), (0.0, 1.2, [4.0, 18.3, 2.5], [5.0, 3.0, 0.8]),
            (1.2, 2.6, [5.0, 3.0, 0.8], [4.0, 8.0, 2.3]), (2.6, 3.8, [4.0, 8.0, 2.3], [2.0, 8.0, 2.8]), (3.8, 4.5, [2.0, 8.0, 2.8], [3.0, 15.0, 0.1]),
        ] {
            if seen_by_main {
                film(&mut main, &cam, t + a, t + b, end(from), end(to));
            }
            film(&mut extra, &cam, t + a, t + b, turned(end(from)), turned(end(to)));
        }
    };
    play(10.0, true, true);
    play(40.0, true, false);
    // Somebody stood in front of the main camera.
    play(70.0, false, true);
    play(100.0, true, true);
    let look = |v: &[Frame]| -> Vec<Sighting> {
        find(v, FPS, &[(0.0, cam.clone())], DEFAULT_THRESHOLD, &Default::default()).iter()
            .map(|f| Sighting { rally: f.rally(format!("a{}", f.serve), 0.0, DEFAULT_THRESHOLD), score: f.score, alone: f.alone, real: 1.0 }).collect()
    };
    let (a, b) = (look(&main), look(&extra));
    assert_eq!((a.len(), b.len()), (3, 4), "{a:#?} {b:#?}");
    assert!(opposite(&a, &b));
    let all = join(&a, &b, true, &|_| true, DEFAULT_THRESHOLD);
    let serves: Vec<_> = all.iter().map(|s| (s.rally.serve.round(), s.rally.serving.unwrap())).collect();
    assert_eq!(serves, [(10.0, Side::Far), (40.0, Side::Near), (70.0, Side::Far), (100.0, Side::Far)]);
    assert!(all[2].rally.flagged);
}
