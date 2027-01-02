//! From ball positions to rallies.
//!
//! The court has a known size, so its corners in the picture tell where the
//! camera stands. Between two touches the ball only obeys gravity, which makes
//! it possible to rebuild its flight in 3D from a single camera. A rally then
//! starts with a serve: a ball struck from deep in one half that flies over the
//! net, usually right after being tossed. It lasts as long as flights follow.
//!
//! World axes, in metres: x 0..9 across, y 0..18 from the near to the far end
//! line, z up. The net is at y = 9.
use crate::{cues::Cues, ends};
use crate::ball::{self, Frame, THUMB_H, THUMB_W};
use crate::project::{Origin, Rally, Side};
use serde::Serialize;

const G: f64 = 9.81;
const BALL: f64 = 0.21;
const NET: f64 = 9.0;
/// Pictures are treated as this many pixels wide, whatever their real size.
const W: f64 = 1280.0;
/// Shortest pause between two rallies, in seconds.
const REST: f64 = 8.5;
const REST_SURE: f64 = 6.0;
/// Longest time the ball can be out of sight within a rally.
const GAP: f64 = 1.7;
const GAP_ABOVE: f64 = 3.2;
/// At the end of a rally, flights shorter than this that come after a pause
/// longer than `TAIL_GAP` are glimpses of a ball nobody is playing any more.
const TAIL: f64 = 0.45;
const TAIL_GAP: f64 = 1.2;
pub const DEFAULT_THRESHOLD: f64 = 1.0;
/// Rallies this far above the threshold need no checking.
const SURE: f64 = 0.6;
/// Score of a rally whose serve wasn't recognised, only that play started there.
const WEAK: f64 = 0.13;
/// A pause this long is a break or a timeout, when people practise serves
/// and play around with the ball.
const LONELY: f64 = 25.0;
const LONELY_EXTRA: f64 = 0.7;

type V3 = [f64; 3];

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
/// 0 below `lo`, 1 above `hi`, straight in between.
fn ramp(x: f64, lo: f64, hi: f64) -> f64 {
    ((x - lo) / (hi - lo)).clamp(0.0, 1.0)
}
fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    let n = v.len();
    if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 }
}

/// Least squares: adds rows one by one, then solves the normal equations.
struct Lsq<const N: usize> {
    a: [[f64; N]; N],
    b: [f64; N],
}
impl<const N: usize> Lsq<N> {
    fn new() -> Self {
        Lsq { a: [[0.0; N]; N], b: [0.0; N] }
    }
    fn row(&mut self, r: &[f64; N], y: f64) {
        for i in 0..N {
            for j in 0..N {
                self.a[i][j] += r[i] * r[j];
            }
            self.b[i] += r[i] * y;
        }
    }
    fn solve(mut self) -> Option<[f64; N]> {
        for c in 0..N {
            let p = (c..N).max_by(|i, j| self.a[*i][c].abs().total_cmp(&self.a[*j][c].abs()))?;
            if self.a[p][c].abs() < 1e-14 {
                return None;
            }
            self.a.swap(c, p);
            self.b.swap(c, p);
            for r in c + 1..N {
                let k = self.a[r][c] / self.a[c][c];
                for j in c..N {
                    self.a[r][j] -= k * self.a[c][j];
                }
                self.b[r] -= k * self.b[c];
            }
        }
        let mut x = [0.0; N];
        for i in (0..N).rev() {
            x[i] = (self.b[i] - (i + 1..N).map(|j| self.a[i][j] * x[j]).sum::<f64>()) / self.a[i][i];
        }
        Some(x)
    }
}

/// A camera whose position and zoom were worked out from the court corners.
#[derive(Clone)]
pub struct Camera {
    m: [[f64; 4]; 3],
    focal: f64,
    pub position: V3,
    height: f64,
}

impl Camera {
    fn build(p: &[f64; 7], height: f64) -> Camera {
        let [f, x, y, z, yaw, pitch, roll] = *p;
        let forward = [yaw.sin() * pitch.cos(), yaw.cos() * pitch.cos(), -pitch.sin()];
        let right = [yaw.cos(), -yaw.sin(), 0.0];
        let down = cross(forward, right);
        let (c, s) = (roll.cos(), roll.sin());
        let r: V3 = std::array::from_fn(|i| right[i] * c + down[i] * s);
        let d: V3 = std::array::from_fn(|i| -right[i] * s + down[i] * c);
        let position = [x, y, z];
        let ext = [r, d, forward].map(|a| [a[0], a[1], a[2], -dot(&a, &position)]);
        let m = [
            std::array::from_fn(|i| f * ext[0][i] + W / 2.0 * ext[2][i]),
            std::array::from_fn(|i| f * ext[1][i] + height / 2.0 * ext[2][i]),
            ext[2],
        ];
        Camera { m, focal: f, position, height }
    }

    fn project(&self, p: V3) -> ([f64; 2], f64) {
        let h = [p[0], p[1], p[2], 1.0];
        let z = dot(&self.m[2], &h);
        ([dot(&self.m[0], &h) / z, dot(&self.m[1], &h) / z], z)
    }

    /// Where the line of sight through a pixel reaches a given depth: (across, height).
    fn sight(&self, p: [f64; 2], y: f64) -> Option<(f64, f64)> {
        let mut l = Lsq::<2>::new();
        for (axis, uv) in p.iter().enumerate() {
            let r: [f64; 4] = std::array::from_fn(|i| self.m[axis][i] - uv * self.m[2][i]);
            l.row(&[r[0], r[2]], -(r[1] * y + r[3]));
        }
        l.solve().map(|[x, z]| (x, z))
    }

    /// Where on the floor a point of the picture is, in metres: across, and from the near end line.
    pub fn floor(&self, x: f64, y: f64) -> Option<[f64; 2]> {
        let mut l = Lsq::<2>::new();
        for (axis, uv) in [x * W, y * self.height].iter().enumerate() {
            let r: [f64; 4] = std::array::from_fn(|i| self.m[axis][i] - uv * self.m[2][i]);
            l.row(&[r[0], r[1]], -r[3]);
        }
        let p = l.solve()?;
        (self.project([p[0], p[1], 0.0]).1 > 0.3).then_some(p)
    }

    /// The net in the picture: top left, top right, bottom right, bottom left.
    pub fn net(&self) -> [[f64; 2]; 4] {
        [[0.0, 2.4], [9.0, 2.4], [9.0, 1.4], [0.0, 1.4]].map(|[x, z]| {
            let (p, _) = self.project([x, NET, z]);
            [p[0] / W, p[1] / self.height]
        })
    }

    /// Where a ball appears, and how wide, as fractions of the picture.
    pub fn see(&self, p: V3) -> Option<(f64, f64, f64)> {
        let (uv, z) = self.project(p);
        let (x, y) = (uv[0] / W, uv[1] / self.height);
        (z > 0.5 && (0.0..1.0).contains(&x) && (0.0..1.0).contains(&y)).then(|| (x, y, self.focal * BALL / z / W))
    }

    /// `corners` are fractions of the picture: near-left, near-right, far-right, far-left.
    pub fn from_court(corners: &[[f64; 2]; 4], aspect: f64) -> Result<Camera, String> {
        let height = W / aspect;
        let world = [[0.0, 0.0, 0.0], [9.0, 0.0, 0.0], [9.0, 18.0, 0.0], [0.0, 18.0, 0.0]];
        let errors = |p: &[f64; 7]| -> [f64; 8] {
            let cam = Camera::build(p, height);
            std::array::from_fn(|i| {
                let (uv, z) = cam.project(world[i / 2]);
                let want = [corners[i / 2][0] * W, corners[i / 2][1] * height][i % 2];
                if z <= 0.01 { 1e4 } else { (uv[i % 2] - want).clamp(-1e4, 1e4) }
            })
        };
        let step = [1.0, 1e-3, 1e-3, 1e-3, 1e-5, 1e-5, 1e-5];
        let mut best: Option<([f64; 7], f64)> = None;
        for x in [0.0, 4.5, 9.0] {
            for yaw in [-0.3, 0.0, 0.3] {
                let mut p = [800.0, x, -6.0, 3.0, yaw, 0.15, 0.0];
                let mut e = errors(&p);
                let mut cost = dot(&e, &e);
                let mut damping = 1e-3;
                for _ in 0..200 {
                    let jac: Vec<[f64; 8]> = (0..7)
                        .map(|k| {
                            let mut q = p;
                            q[k] += step[k];
                            let d = errors(&q);
                            std::array::from_fn(|i| (d[i] - e[i]) / step[k])
                        })
                        .collect();
                    let mut l = Lsq::<7>::new();
                    for i in 0..8 {
                        l.row(&std::array::from_fn(|k| jac[k][i]), -e[i]);
                    }
                    for k in 0..7 {
                        l.a[k][k] *= 1.0 + damping;
                        l.a[k][k] += 1e-12;
                    }
                    let Some(d) = l.solve() else { break };
                    let q: [f64; 7] = std::array::from_fn(|k| p[k] + d[k]);
                    let new = errors(&q);
                    let c = dot(&new, &new);
                    if c < cost {
                        let done = cost - c < 1e-9;
                        (p, e, cost) = (q, new, c);
                        damping = (damping / 5.0).max(1e-9);
                        if done {
                            break;
                        }
                    } else {
                        damping *= 4.0;
                        if damping > 1e9 {
                            break;
                        }
                    }
                }
                let sane = p[0] > 200.0 && p[0] < 6000.0 && p[3] > 0.3 && p[2] < 0.0;
                if sane && best.is_none_or(|(_, b)| cost < b) {
                    best = Some((p, cost));
                }
            }
        }
        match best {
            // Average error per corner under 2% of the picture's width.
            Some((p, cost)) if (cost / 4.0).sqrt() < 0.02 * W => Ok(Camera::build(&p, height)),
            _ => Err("The court corners don't form a real court seen from behind an end line. Adjust them so the lines match.".into()),
        }
    }
}

/// The ball in one frame, in pixels.
#[derive(Clone, Copy, Debug)]
struct Dot {
    frame: usize,
    x: f64,
    y: f64,
    score: f64,
    size: f64,
}

/// Links ball positions from frame to frame. Several balls can be followed at once.
fn tracks(frames: &[Frame], height: f64) -> Vec<Vec<Dot>> {
    let mut open: Vec<Vec<Dot>> = Vec::new();
    let mut done = Vec::new();
    for (f, frame) in frames.iter().enumerate() {
        let dots: Vec<Dot> = frame
            .iter()
            .filter(|c| c.score > 0.3)
            .map(|c| Dot { frame: f, x: c.x as f64 * W, y: c.y as f64 * height, score: c.score as f64, size: c.size as f64 * W })
            .collect();
        let mut pairs = Vec::new();
        for (i, t) in open.iter().enumerate() {
            let last = t[t.len() - 1];
            let dt = (f - last.frame) as f64;
            let (vx, vy) = match t.len() {
                1 => (0.0, 0.0),
                n => {
                    let p = t[n - 2];
                    let d = (last.frame - p.frame) as f64;
                    ((last.x - p.x) / d, (last.y - p.y) / d)
                }
            };
            let size = last.size.max(8.0);
            let gate = (if t.len() > 1 { 2.2 } else { 4.0 }) * size * (1.0 + 0.35 * (dt - 1.0)) + 6.0;
            for (j, p) in dots.iter().enumerate() {
                let ahead = (p.x - last.x - vx * dt).hypot(p.y - last.y - vy * dt);
                let still = 1.6 * (p.x - last.x).hypot(p.y - last.y) + 2.0;
                let d = ahead.min(still);
                if d < gate {
                    pairs.push((d / gate - 0.2 * p.score, i, j));
                }
            }
        }
        pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut used = (vec![false; open.len()], vec![false; dots.len()]);
        for (_, i, j) in pairs {
            if !used.0[i] && !used.1[j] {
                (used.0[i], used.1[j]) = (true, true);
                open[i].push(dots[j]);
            }
        }
        open.extend(dots.iter().zip(&used.1).filter(|(_, u)| !**u).map(|(d, _)| vec![*d]));
        let (keep, old): (Vec<_>, Vec<_>) = open.into_iter().partition(|t| f - t[t.len() - 1].frame < 6);
        open = keep;
        done.extend(old);
    }
    done.extend(open);
    done.retain(|t| t.len() >= 4);
    done
}

/// Splits a track where the ball was touched: the cheapest way to cover it with parabolas.
fn split(t: &[Dot]) -> Vec<(usize, usize)> {
    const PENALTY: f64 = 60.0;
    const LONGEST: usize = 90;
    let n = t.len();
    let mut best = vec![f64::INFINITY; n + 1];
    let mut from = vec![0; n + 1];
    best[0] = 0.0;
    for e in 3..=n {
        for s in e.saturating_sub(LONGEST)..e - 2 {
            if best[s].is_infinite() {
                continue;
            }
            let seg = &t[s..e];
            let mut cost = 0.0;
            if seg.len() > 3 {
                let mean = seg.iter().map(|d| d.frame as f64).sum::<f64>() / seg.len() as f64;
                let row = |d: &Dot| {
                    let x = (d.frame as f64 - mean) / 10.0;
                    [1.0, x, x * x]
                };
                let (mut lx, mut ly) = (Lsq::<3>::new(), Lsq::<3>::new());
                for d in seg {
                    lx.row(&row(d), d.x);
                    ly.row(&row(d), d.y);
                }
                let (Some(cx), Some(cy)) = (lx.solve(), ly.solve()) else { continue };
                cost = seg.iter().map(|d| {
                    let r = row(d);
                    ((dot(&r, &cx) - d.x).powi(2) + (dot(&r, &cy) - d.y).powi(2)).min(80.0)
                }).sum();
            }
            let v = best[s] + cost + PENALTY;
            if v < best[e] {
                (best[e], from[e]) = (v, s);
            }
        }
    }
    let mut out = Vec::new();
    let mut e = n;
    while e > 0 && best[n].is_finite() {
        out.push((from[e], e));
        e = from[e];
    }
    out.reverse();
    out
}

/// The ball between two touches.
#[derive(Clone, Debug)]
struct Flight {
    dots: Vec<Dot>,
    t0: f64,
    t1: f64,
    a: V3,
    b: V3,
    v: V3,
    error: f64,
    /// Rough distance from the camera, from the size of the ball.
    distance: f64,
    score: f64,
    p0: [f64; 2],
    p1: [f64; 2],
    /// Highest point in the picture.
    top: f64,
}

impl Flight {
    fn at(&self, dt: f64) -> V3 {
        [self.a[0] + self.v[0] * dt, self.a[1] + self.v[1] * dt, self.a[2] + self.v[2] * dt - G / 2.0 * dt * dt]
    }
    fn length(&self) -> f64 {
        self.t1 - self.t0
    }
    fn final_vz(&self) -> f64 {
        self.v[2] - G * self.length()
    }
}

/// The path under gravity that best explains what the camera saw.
fn fly(cam: &Camera, t: &[Dot], fps: f64) -> Option<Flight> {
    const PIXELS: f64 = 1.5;
    let time = |d: &Dot| (d.frame - t[0].frame) as f64 / fps;
    let raw = cam.focal * BALL / median(t.iter().map(|d| d.size).collect()).max(1.0);
    // The network sees far balls larger than they are; measured on long, clean flights.
    let distance = if raw < 9.0 { raw } else { 9.0 + (raw - 9.0) * 1.9 };
    let mid = time(&t[t.len() - 1]) / 2.0;
    let mut weight = vec![1.0 / distance; t.len()];
    let m = &cam.m;
    let mut p = [0.0; 6];
    for _ in 0..5 {
        let mut l = Lsq::<6>::new();
        let mut add = |r: [f64; 4], s: f64, k: f64, y: f64| {
            let row = std::array::from_fn(|i| if i < 3 { r[i] * k } else { r[i - 3] * s * k });
            l.row(&row, (y - r[3] + r[2] * G / 2.0 * s * s) * k);
        };
        for (d, k) in t.iter().zip(&weight) {
            for (axis, uv) in [(0, d.x), (1, d.y)] {
                add(std::array::from_fn(|i| m[axis][i] - uv * m[2][i]), time(d), *k, 0.0);
            }
        }
        add(m[2], mid, PIXELS / (0.3 * distance), distance);
        for i in 3..6 {
            let mut r = [0.0; 6];
            r[i] = PIXELS / 12.0; // speeds are around 12 m/s at most
            l.row(&r, 0.0);
        }
        p = l.solve()?;
        for (w, d) in weight.iter_mut().zip(t) {
            let s = time(d);
            let q = [p[0] + p[3] * s, p[1] + p[4] * s, p[2] + p[5] * s - G / 2.0 * s * s];
            *w = 1.0 / cam.project(q).1.max(1.0);
        }
    }
    let mut f = Flight {
        dots: t.to_vec(),
        top: t.iter().map(|d| d.y).fold(f64::INFINITY, f64::min),
        t0: t[0].frame as f64 / fps,
        t1: t[t.len() - 1].frame as f64 / fps,
        a: [p[0], p[1], p[2]],
        b: [0.0; 3],
        v: [p[3], p[4], p[5]],
        error: 0.0,
        distance,
        score: t.iter().map(|d| d.score).sum::<f64>() / t.len() as f64,
        p0: [t[0].x, t[0].y],
        p1: [t[t.len() - 1].x, t[t.len() - 1].y],
    };
    f.b = f.at(f.length());
    let squares: f64 = t.iter().map(|d| {
        let (uv, _) = cam.project(f.at(time(d)));
        (uv[0] - d.x).powi(2) + (uv[1] - d.y).powi(2)
    }).sum();
    f.error = (squares / t.len() as f64).sqrt();
    Some(f)
}

/// All flights of a stretch of video. `camera` gives the setup for a frame.
fn flights<'a>(frames: &[Frame], fps: f64, height: f64, camera: &dyn Fn(usize) -> &'a Camera) -> Vec<Flight> {
    let mut out = Vec::new();
    for t in tracks(frames, height) {
        let cam = camera(t[0].frame);
        let mut parts = split(&t);
        // Seen in perspective, one flight isn't quite a parabola and may have
        // been split in two. Join neighbours that a single 3D path explains.
        loop {
            let error = |(a, b): (usize, usize)| if b - a >= 5 { fly(cam, &t[a..b], fps).map_or(f64::INFINITY, |f| f.error) } else { 0.0 };
            let best = (0..parts.len().saturating_sub(1))
                .filter_map(|i| {
                    let (l, r) = (parts[i], parts[i + 1]);
                    let seg = &t[l.0..r.1];
                    if seg[seg.len() - 1].frame - seg[0].frame > 90 {
                        return None;
                    }
                    let e = fly(cam, seg, fps)?.error;
                    let size = median(seg.iter().map(|d| d.size).collect());
                    let limit = (1.3 + 0.02 * size).max(1.25 * error(l).max(error(r)));
                    (e < limit && e < 3.5).then_some((e, i))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0));
            let Some((_, i)) = best else { break };
            parts[i].1 = parts[i + 1].1;
            parts.remove(i + 1);
        }
        out.extend(parts.into_iter().filter(|(a, b)| b - a >= 5).filter_map(|(a, b)| fly(cam, &t[a..b], fps)).filter(|f| f.error <= 7.0));
    }
    out.sort_by(|a, b| a.t0.total_cmp(&b.t0));
    join(out, fps, camera)
}

/// Puts back together flights that were lost for a moment, for example behind the net.
fn join<'a>(mut all: Vec<Flight>, fps: f64, camera: &dyn Fn(usize) -> &'a Camera) -> Vec<Flight> {
    let mut i = 0;
    while i < all.len() {
        let mut j = i + 1;
        let mut joined = false;
        while j < all.len() && all[j].t0 <= all[i].t1 + 0.5 {
            let (f, g) = (&all[i], &all[j]);
            let dt = g.t0 - f.t1;
            let cam = camera(f.dots[0].frame);
            let apart = (g.p0[0] - f.p1[0]).hypot(g.p0[1] - f.p1[1]);
            let sizes = f.distance.max(g.distance) / f.distance.min(g.distance);
            if dt > 0.0 && dt <= 0.45 && g.t1 - f.t0 <= 3.0 && sizes <= 1.6 && apart <= ball_pixels(f, cam.focal) * (3.0 + 40.0 * dt) {
                let dots: Vec<Dot> = f.dots.iter().chain(&g.dots).copied().collect();
                let limit = (1.3 * f.error.max(g.error)).max(1.6).min(3.2);
                if let Some(whole) = fly(cam, &dots, fps).filter(|w| w.error < limit) {
                    all[i] = whole;
                    all.remove(j);
                    joined = true;
                    break;
                }
            }
            j += 1;
        }
        // An earlier flight may now fit the longer one, so look back a little.
        i = if joined { i.saturating_sub(4) } else { i + 1 };
    }
    all
}

fn ball_pixels(f: &Flight, focal: f64) -> f64 {
    focal * BALL / if f.distance < 9.0 { f.distance.max(1.0) } else { 9.0 + (f.distance - 9.0) / 1.9 }
}

/// What happened to the ball just before a flight.
struct Toss {
    /// How clearly it went up and down on one spot, 0 to 1.
    strength: f64,
    end: Option<f64>,
    distance: f64,
}

const TOSS_WINDOW: f64 = 2.4;

fn toss(all: &[Flight], f: &Flight, focal: f64) -> Toss {
    let size = ball_pixels(f, focal);
    let (mut top, mut first, mut end) = (f64::INFINITY, f.t0, None);
    let mut distances = Vec::new();
    let mut before: Vec<&Flight> = all.iter().filter(|g| is_before(g, f)).collect();
    before.sort_by(|a, b| b.t1.total_cmp(&a.t1));
    for g in before {
        // The top of a toss is often lost against bright windows.
        let rising = g.p1[1] < g.p0[1];
        if first - g.t1 > if end.is_some() && rising { 1.0 } else { 0.55 } || !same_column(g, f, size) {
            continue;
        }
        end.get_or_insert(g.t1);
        first = g.t0;
        top = top.min(g.top);
        distances.push(g.distance);
    }
    if end.is_none() {
        return Toss { strength: 0.0, end, distance: 0.0 };
    }
    let strength = ramp((f.p0[1] - top) / size, 1.0, 4.0) * ramp(f.t0 - first, 0.2, 0.6);
    Toss { strength, end, distance: median(distances) }
}
fn is_before(g: &Flight, f: &Flight) -> bool {
    g.t1 <= f.t0 + 0.05 && g.t0 > f.t0 - TOSS_WINDOW && g.t0 < f.t0
}
fn same_column(g: &Flight, f: &Flight, size: f64) -> bool {
    (g.p0[0] - f.p0[0]).abs().max((g.p1[0] - f.p0[0]).abs()) <= 5.0 * size + 6.0
}

/// A ball thrown nearly straight up behind an end line by someone who was
/// holding it. Hardly anything else in a match looks like this.
fn service_toss(all: &[Flight], g: &Flight, focal: f64) -> bool {
    let (lo, hi) = (g.a[1].min(g.b[1]), g.a[1].max(g.b[1]));
    let placed = (lo > 15.0 && hi < 23.0) || (hi < 1.5 && lo > -4.5);
    if g.length() < 0.75 || g.score < 0.45 || g.error > 3.0 || !placed || g.v[0].hypot(g.v[1]) > 3.5 || !(-2.5..11.5).contains(&g.a[0]) {
        return false;
    }
    // A ball that was already flying towards that spot is being played, not served.
    !all.iter().any(|h| {
        (0.0..0.3).contains(&(g.t0 - h.t1))
            && h.dots.len() >= 8
            && h.length() > 0.45
            && h.p1[1] > g.p0[1] - 25.0
            && (h.p1[0] - g.p0[0]).hypot(h.p1[1] - g.p0[1]) < 8.0 * ball_pixels(g, focal)
    })
}

#[derive(Clone, Copy)]
struct Serve {
    score: f64,
    toss: f64,
    /// Seconds between the contact and the first time the ball was seen.
    back: f64,
    far: bool,
}

/// Inside or around our court, not on the one next to it. Deep behind the far
/// end line still counts, because that's where long serves go.
fn near_court(p: V3) -> bool {
    (-3.5..12.5).contains(&p[0]) && (-6.0..30.0).contains(&p[1])
}

/// How much a flight looks like a serve. `all` is what happened shortly before it.
fn serve(all: &[Flight], f: &Flight, cam: &Camera) -> Serve {
    let toss = toss(all, f, cam.focal);
    let mut best = Serve { score: 0.0, toss: toss.strength, back: 0.0, far: f.a[1] > NET };
    let speed = dot(&f.v, &f.v).sqrt();
    let clear = ramp(f.score, 0.35, 0.65);
    let quality = clear * (0.5 + 0.5 * ramp(f.length(), 0.25, 0.6));
    // Tossed behind the far end line and struck at the height of a serve,
    // which rules out the server bouncing the ball.
    let far_service = toss.strength >= 0.5
        && toss.distance.max(f.distance) > 13.0
        && cam.sight(f.p0, 18.3).is_some_and(|(x, z)| (-2.0..11.0).contains(&x) && (1.7..4.0).contains(&z));
    for far in [true, false] {
        if (far_service && !far) || !(-3.0..12.0).contains(&f.a[0]) {
            continue;
        }
        let depth = if far { f.a[1] - NET } else { NET - f.a[1] };
        let forward = if far { -f.v[1] } else { f.v[1] };
        let crosses = forward > 3.5 && depth > 0.5 && {
            let dt = depth / forward;
            let net = f.at(dt);
            // Serves into the net count too, but only when clearly struck like one:
            // balls handed back between rallies are also low.
            let struck = depth > 7.0 && f.a[2] > 1.8 && speed > 11.0;
            let lowest = if struck { 0.3 } else { 1.5 };
            dt <= f.length() + 0.9 && (lowest..9.0).contains(&net[2]) && (-2.0..11.0).contains(&net[0])
        };
        let score = if crosses {
            quality * (0.35 * ramp(depth, 1.0, 8.0) + 0.3 * toss.strength + 0.2 * ramp(speed, 5.0, 11.0) + 0.15 * ramp(f.a[2], 0.8, 2.0))
        } else if far && far_service {
            clear * (0.1 + 0.45 * toss.strength)
        } else {
            continue;
        };
        if score > best.score {
            let back = if toss.strength > 0.4 {
                toss.end.map_or(0.0, |e| (f.t0 - e).max(0.0))
            } else if !far {
                // A near server is often hidden or out of frame at the contact.
                (0.6 * (f.a[1] + 0.5).max(0.0) / f.v[1].max(3.5)).min(0.6)
            } else {
                0.0
            };
            best = Serve { score, back, far, ..best };
        }
    }
    for g in all.iter().filter(|g| g.t0 < f.t0) {
        let wait = f.t0 - g.t1;
        // Tossed right in front of the camera, next seen flying away beyond it.
        let near_service = f.v[1] > 3.0 && f.b[1] > 5.0 && f.distance > 8.5
            && g.distance < 7.0 && wait > 0.0 && wait < 1.1 && g.length() > 0.15
            && g.b[1] < 2.5 && g.b[2] > 1.6 && g.score > 0.5 && (g.b[0] - f.a[0]).abs() < 5.0;
        if near_service && 0.55 * clear > best.score {
            best = Serve { score: 0.55 * clear, toss: 1.0, back: wait, far: false };
        }
        if (-0.05..0.6).contains(&wait) && best.score < 0.75 && service_toss(all, g, cam.focal) {
            best = Serve { score: 0.75, toss: 1.0, back: wait.max(0.0), far: g.a[1] > NET };
        }
    }
    // How the ball moves in the picture says a lot when it's close to the camera.
    let time = f.length().max(0.04);
    let (dx, dy) = ((f.p1[0] - f.p0[0]).abs() / time, (f.p1[1] - f.p0[1]).abs() / time);
    let path = dx.hypot(dy);
    if dx > 330.0 && f.distance < 13.0 && f.v[1] > 5.0 && f.a[2] > 2.1 && f.score > 0.5 && f.length() >= 0.12 {
        // A near serve hit hard streaks across, whatever its height at the net.
        let score = 0.4 + 0.35 * ramp(dx, 330.0, 560.0);
        if score > best.score {
            best = Serve { score, back: if best.far { 0.0 } else { best.back }, far: false, ..best };
        }
    }
    if !best.far && dx < 60.0 && path < 200.0 && f.length() < 0.45 {
        // Dropped, bounced or thrown at the near basket: it goes nowhere.
        best.score *= 0.45;
    }
    if best.score == 0.0 && path > 110.0 && f.score > 0.5 && f.distance < 14.0 && (-1.0..9.0).contains(&f.a[0]) {
        let playing = all.iter().any(|g| {
            let wait = f.t0 - g.t1;
            wait > -0.1 && wait < 1.5 && g.t0 < f.t0 && g.dots.len() >= 7 && near_court(g.a) && near_court(g.b)
                && (g.p1[0] - g.p0[0]).hypot(g.p1[1] - g.p0[1]) > 25.0
        });
        if !playing {
            best.score = WEAK;
        }
    }
    best
}

/// After losing sight of the ball: is the same rally clearly still going on?
fn resumes(play: &[&Flight], next: usize, end: f64, service: &[bool]) -> bool {
    if play[next].t0 - end > 3.6 {
        return false;
    }
    let (mut live, mut last, mut count) = (0.0, play[next].t0, 0);
    for (f, toss) in play[next..].iter().zip(&service[next..]) {
        if f.t0 < last - 0.12 {
            continue;
        }
        if f.t0 - last > 0.8 {
            break;
        }
        if *toss {
            return false;
        }
        live += f.length();
        last = f.t1;
        count += 1;
    }
    live > 3.0 && count >= 3
}

#[derive(Debug, Clone)]
pub struct Found {
    pub serve: f64,
    pub dead: f64,
    pub score: f64,
    pub side: Side,
    /// Neither waiting players nor a whistle came before it.
    pub alone: bool,
    /// The teams were clearly waiting for it.
    pub sure: bool,
}

/// Picks the rallies out of the flights.
fn rallies<'a>(all: &[Flight], camera: &dyn Fn(f64) -> &'a Camera, threshold: f64, cues: &Cues, mut keep: Option<&mut Vec<Followed>>) -> Vec<Found> {
    let play: Vec<&Flight> = all.iter().filter(|f| near_court(f.a) && near_court(f.b)).collect();
    // `all` is sorted by time, so only the neighbourhood matters.
    let around = |f: &Flight, before: f64| {
        let lo = all.partition_point(|g| g.t0 < f.t0 - before);
        let hi = all.partition_point(|g| g.t0 <= f.t0);
        &all[lo..hi]
    };
    let mut serves: Vec<Serve> = play.iter().map(|f| serve(around(f, 3.0), f, camera(f.t0))).collect();
    let service: Vec<bool> = play.iter().map(|f| service_toss(around(f, 4.0), f, camera(f.t0).focal)).collect();
    // A toss isn't a serve itself, unless it looks more like one than what follows.
    let mut is_toss = service.clone();
    for (i, f) in play.iter().enumerate() {
        if serves[i].score >= 0.25 && serves[i].toss > 0.6 {
            let size = ball_pixels(f, camera(f.t0).focal);
            for k in (0..i).rev().take_while(|k| play[*k].t0 > f.t0 - TOSS_WINDOW) {
                is_toss[k] |= is_before(play[k], f) && same_column(play[k], f, size) && serves[k].score < serves[i].score;
            }
        }
    }
    // Past the side lines, where the next court is.
    let beside = |p: V3| !(-1.0..11.0).contains(&p[0]);
    // The ball is often lost behind the net at a far serve. When everyone was
    // waiting, the first flight that follows is taken as a serve anyway.
    for r in cues.ready.iter().filter(|r| cues.sure(r) || cues.amid_play(r)) {
        let near = |f: &Flight| (-1.0..2.5).contains(&(f.t0 - r.to));
        if play.iter().zip(&serves).any(|(f, s)| near(f) && s.score >= 0.25) {
            continue;
        }
        let after = |f: &Flight| (-2.2..4.0).contains(&(f.t0 - r.to));
        if let Some(i) = play.iter().position(|f| after(f) && f.score > 0.45 && !beside(f.a) && !service_toss(around(f, 4.0), f, camera(f.t0).focal)) {
            // They start moving about when the ball is hit.
            serves[i] = Serve { score: 0.3, toss: 0.0, back: (play[i].t0 - (r.to - 0.3)).max(0.0), far: play[i].a[1] > NET };
            is_toss[i] = false;
        }
    }
    // Something in the picture that is mistaken for a ball, always on the same spot.
    let hovers = |f: &Flight| (f.p1[0] - f.p0[0]).hypot(f.p1[1] - f.p0[1]) < 26.0;
    let spots: Vec<[f64; 2]> = play.iter().filter(|f| hovers(f)).map(|f| f.p0).collect();
    let fixed = |f: &Flight| hovers(f) && spots.iter().filter(|s| (s[0] - f.p0[0]).hypot(s[1] - f.p0[1]) < 20.0).count() >= 12;
    let mut found = Vec::new();
    for (i, f) in play.iter().enumerate() {
        let s = serves[i];
        if s.score < 0.12 || is_toss[i] {
            continue;
        }
        let (mut last, mut end) = (*f, f.t1);
        let mut side = f.b[1] > NET;
        let (mut crossings, mut live) = (0, f.length());
        let mut history = vec![(*f, crossings, live)];
        for (k, g) in play.iter().enumerate().skip(i + 1) {
            if g.t0 < end - 0.12 {
                continue;
            }
            // The teams are already waiting for the next serve.
            if cues.ready.iter().any(|r| r.firm && r.from > f.t0 + 2.0 && r.from < g.t0 - 0.5) {
                break;
            }
            if last.b[2] < 0.25 && last.error < 3.0 {
                break; // on the floor
            }
            let gap = g.t0 - end;
            let left_above = last.final_vz() > 0.0 && last.p1[1] < 60.0;
            if gap > if left_above { GAP_ABOVE } else { GAP } && !resumes(&play, k, end, &service) {
                break;
            }
            if service[k] && gap > 0.3 {
                break; // that's the next serve
            }
            if g.score < 0.45 || fixed(g) {
                continue;
            }
            // A glimpse after a pause is often a ball on the next court.
            if gap > 0.8 && g.length() < TAIL && (beside(g.a) || beside(g.b)) {
                continue;
            }
            if (g.b[1] > NET) != side && (g.b[1] - NET).abs() > 1.0 {
                side = !side;
                crossings += 1;
            }
            live += g.length();
            (last, end) = (*g, g.t1);
            history.push((*g, crossings, live));
        }
        // Drop scattered glimpses from the end, one run of close flights at a time.
        while history.len() > 1 {
            let mut k = history.len() - 1;
            while k > 0 && history[k].0.t0 - history[k - 1].0.t1 <= TAIL_GAP {
                k -= 1;
            }
            if k == 0 || history[k..].iter().any(|h| h.0.length() >= TAIL) {
                break;
            }
            history.truncate(k);
        }
        (last, crossings, live) = history[history.len() - 1];
        end = last.t1;
        // Let the ball finish falling after it was last seen.
        let vz = last.final_vz();
        let fall = (vz + (vz * vz + 2.0 * G * (last.b[2] - 0.1).max(0.0)).sqrt()) / G;
        // Longer play always adds something, so that starting late never pays.
        let score = 2.0 * s.score - if s.score == WEAK { 0.5 } else { 0.0 } + live.min(2.0) / 3.0 + 0.22 * (live - 2.0).max(0.0) + 0.3 * crossings.min(3) as f64;
        // First seen well into the rally: it began when the players started moving.
        let mut s = s;
        if let Some(r) = cues.ready_for(f.t0 - s.back).filter(|r| r.firm && s.toss < 0.4 && f.t0 - s.back - r.to > 1.3) {
            s.back = f.t0 - (r.to - 0.3);
        }
        let ready = cues.ready_for(f.t0 - s.back);
        let whistled = cues.whistled(f.t0 - s.back);
        let score = score + ready.map_or(0.0, |r| if r.firm { 0.5 } else { 0.2 }) + if whistled { 0.25 } else { 0.0 };
        found.push(Found {
            serve: f.t0 - s.back,
            dead: end + fall.clamp(0.0, 0.9) + 0.25,
            score,
            side: if s.far || cues.near_receives(f.t0 - s.back) { Side::Far } else { Side::Near },
            alone: ready.is_none() && !whistled,
            sure: ready.is_some_and(|r| cues.sure(r)),
        });
    }
    // The best set of rallies with a real pause between them.
    found.sort_by(|a, b| a.dead.total_cmp(&b.dead));
    let mut best = vec![0.0; found.len() + 1];
    let mut take = vec![None; found.len() + 1];
    for (i, c) in found.iter().enumerate() {
        // The end of the rally before may come out late, so a sure serve can be closer to it.
        let rest = if c.sure { REST_SURE } else { REST };
        let before = found[..i].partition_point(|p| p.dead + rest <= c.serve);
        let value = best[before] + c.score - threshold;
        best[i + 1] = best[i];
        if value > best[i] {
            (best[i + 1], take[i + 1]) = (value, Some(before));
        }
    }
    let mut out = Vec::new();
    let mut i = found.len();
    while i > 0 {
        match take[i] {
            Some(before) => {
                out.push(found[i - 1].clone());
                i = before;
            }
            None => i -= 1,
        }
    }
    out.reverse();
    let mut out = drop_lonely(out, threshold);
    for i in 0..out.len() {
        let steps = steps(&play, &serves, &service, &out[i], out.get(i + 1).map(|n| n.serve), cues);
        if let Some(debug) = keep.as_deref_mut() {
            debug.push((out[i].serve, out[i].dead, steps));
        } else {
            out[i].dead = ends::check(out[i].dead, &steps);
        }
    }
    out
}

/// Describes the flights from a serve until well after the end, for the check in `ends`.
fn steps(play: &[&Flight], serves: &[Serve], service: &[bool], r: &Found, next: Option<f64>, cues: &Cues) -> Vec<ends::Step> {
    let mut until = (r.dead + 15.0).min(next.map_or(f64::MAX, |n| n - 1.5));
    if let Some(q) = cues.ready.iter().filter(|q| q.firm && q.from > r.serve + 2.0).map(|q| q.from).min_by(f64::total_cmp) {
        until = until.min(q + 1.0);
    }
    let range: Vec<usize> = (0..play.len()).filter(|i| (r.serve - 0.3..until).contains(&play[*i].t0)).collect();
    let (mut end, mut live) = (r.serve, 0.0);
    let mut out = Vec::new();
    for (k, i) in range.iter().enumerate() {
        let f = play[*i];
        let last = if k > 0 { play[range[k - 1]] } else { f };
        let from = if k > 0 { last.p1 } else { f.p0 };
        let (first, final_) = (f.dots[0], f.dots[f.dots.len() - 1]);
        let before = if k > 0 { last.dots[last.dots.len() - 1].size } else { first.size };
        let speed = |dt: f64| { let v = [f.v[0], f.v[1], f.v[2] - G * dt]; dot(&v, &v).sqrt() };
        let per_frame = f.length() / (final_.frame - first.frame).max(1) as f64;
        let highest = f.dots.iter().map(|d| f.at((d.frame - first.frame) as f64 * per_frame)[2]).fold(f64::MIN, f64::max);
        let (pause, then) = range.get(k + 1).map_or((9.0, 0.0), |n| (play[*n].t0 - f.t1, play[*n].length()));
        let features = [
            f.t0 - end, f.length(), f.dots.len() as f64, f.a[2], f.b[2], highest, speed(0.0), speed(f.length()),
            f.p0[0], f.p0[1], f.p1[0], f.p1[1], first.size, (f.p0[0] - from[0]).abs(), (f.p0[1] - from[1]).abs(),
            if k > 0 { last.b[2] } else { f.a[2] }, first.size / before.max(0.1), serves[*i].score, service[*i] as u8 as f64,
            f.t0 - r.serve, live, (f.p1[0] - f.p0[0]).hypot(f.p1[1] - f.p0[1]) / f.length().max(0.04), f.top, pause, then,
        ];
        out.push(ends::Step { start: f.t0, end: f.t1, height: f.b[2], features: features.map(|v| v as f32) });
        end = f.t1.max(end);
        live += f.length();
    }
    out
}

/// Removes doubtful rallies that stand alone between two long pauses. An ace
/// just before a timeout stays, because it follows other rallies.
fn drop_lonely(all: Vec<Found>, threshold: f64) -> Vec<Found> {
    let mut groups: Vec<Vec<Found>> = Vec::new();
    for f in all {
        match groups.last_mut() {
            Some(g) if f.serve - g[g.len() - 1].dead <= LONELY => g.push(f),
            _ => groups.push(vec![f]),
        }
    }
    let last = groups.len().saturating_sub(1);
    let doubtful = |g: &[Found]| g.len() < 4 && g.iter().all(|f| f.score < threshold + LONELY_EXTRA);
    groups.into_iter().enumerate().filter(|(i, g)| *i == 0 || *i == last || !doubtful(g)).flat_map(|(_, g)| g).collect()
}

/// A flight of our ball, for the check in `judge`.
#[derive(Clone, Debug)]
pub struct Play {
    pub from: f64,
    pub to: f64,
    /// Pictures with the ball.
    pub seen: usize,
    /// Where it starts and ends, in metres.
    pub a: [f64; 3],
    pub b: [f64; 3],
    /// Speed at the start, in m/s.
    pub v: [f64; 3],
    /// The same in the picture.
    pub p0: [f64; 2],
    pub p1: [f64; 2],
    pub top: f64,
    pub size: f64,
    /// How well it fits a flight, and by how many pixels it's off.
    pub score: f64,
    pub error: f64,
    /// How much it looks like a serve.
    pub serve: f64,
    /// Thrown up for a serve.
    pub service: bool,
}

/// Rallies in a continuous stretch of one file, and the flights of the ball on our
/// court. Times are seconds from its first frame. `cameras` are the court setups
/// with the time they start.
pub fn search(frames: &[Frame], fps: f64, cameras: &[(f64, Camera)], threshold: f64, cues: &Cues) -> (Vec<Found>, Vec<Play>) {
    let Some((_, first)) = cameras.first() else { return (vec![], vec![]) };
    let camera = |t: f64| cameras.iter().rev().find(|(from, _)| *from <= t).map_or(first, |(_, c)| c);
    let all = flights(frames, fps, first.height, &|f| camera(f as f64 / fps));
    let plays = all.iter().enumerate().filter(|(_, f)| near_court(f.a) && near_court(f.b)).map(|(i, f)| {
        let (cam, before) = (camera(f.t0), &all[all.partition_point(|g| g.t0 < f.t0 - 4.0)..=i]);
        Play {
            from: f.t0, to: f.t1, seen: f.dots.len(), a: f.a, b: f.b, v: f.v, p0: f.p0, p1: f.p1, top: f.top, size: f.dots[0].size, score: f.score, error: f.error,
            serve: serve(before, f, cam).score, service: service_toss(before, f, cam.focal),
        }
    }).collect();
    (rallies(&all, &camera, threshold, cues, None), plays)
}
pub fn find(frames: &[Frame], fps: f64, cameras: &[(f64, Camera)], threshold: f64, cues: &Cues) -> Vec<Found> {
    search(frames, fps, cameras, threshold, cues).0
}

/// A rally with its flights as the rules leave it: serve, end, and what the check looks at.
pub type Followed = (f64, f64, Vec<ends::Step>);

/// The same search without the check of the endings, for training that check.
pub fn followed(frames: &[Frame], fps: f64, cameras: &[(f64, Camera)], threshold: f64, cues: &Cues) -> Vec<Followed> {
    let Some((_, first)) = cameras.first() else { return vec![] };
    let camera = |t: f64| cameras.iter().rev().find(|(from, _)| *from <= t).map_or(first, |(_, c)| c);
    let mut out = Vec::new();
    rallies(&flights(frames, fps, first.height, &|f| camera(f as f64 / fps)), &camera, threshold, cues, Some(&mut out));
    out
}

/// One followed ball flight, for showing on the video. Positions are fractions of the picture.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    /// Time, x, y, width of the ball, height above the floor in metres, speed in km/h.
    pub points: Vec<[f64; 6]>,
    /// On or around this court, so that it counts as play.
    pub ours: bool,
    /// 0 to 1: how much it looks like a serve.
    pub serve: f64,
    /// A ball thrown up for a serve.
    pub toss: bool,
}

/// What the search follows in these frames, before it decides on rallies.
pub fn seen(frames: &[Frame], fps: f64, cameras: &[(f64, Camera)]) -> Vec<Seen> {
    let Some((_, first)) = cameras.first() else { return vec![] };
    let camera = |t: f64| cameras.iter().rev().find(|(from, _)| *from <= t).map_or(first, |(_, c)| c);
    let all = flights(frames, fps, first.height, &|f| camera(f as f64 / fps));
    all.iter()
        .enumerate()
        .map(|(i, f)| {
            let cam = camera(f.t0);
            let from = all.partition_point(|g| g.t0 < f.t0 - 4.0);
            let ours = near_court(f.a) && near_court(f.b);
            Seen {
                points: f.dots.iter().map(|d| {
                    let t = d.frame as f64 / fps;
                    let dt = t - f.t0;
                    let v = [f.v[0], f.v[1], f.v[2] - G * dt];
                    [t, d.x / W, d.y / cam.height, d.size / W, f.at(dt)[2].max(0.0), dot(&v, &v).sqrt() * 3.6]
                }).collect(),
                ours,
                serve: if ours { serve(&all[from..=i], f, cam).score.min(1.0) } else { 0.0 },
                toss: ours && service_toss(&all[from..=i], f, cam.focal),
            }
        })
        .collect()
}

impl Found {
    pub fn rally(&self, id: String, offset: f64, threshold: f64) -> Rally {
        Rally {
            id,
            serve: self.serve + offset,
            dead: self.dead + offset,
            serving: Some(self.side),
            origin: Origin::Auto,
            confidence: Some((self.score / 3.0).min(1.0)),
            flagged: self.score < threshold + SURE,
            no_point: false, how: None, score_before: None,
        }
    }
}

/// How detected rallies compare with ones that were checked by hand.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub compared: usize,
    pub found: usize,
    pub missed: Vec<f64>,
    pub extra: Vec<f64>,
    /// Typical (median) distance between the detected and the marked moments, in seconds.
    pub start_error: f64,
    pub end_error: f64,
    pub worst_start: f64,
    pub worst_end: f64,
}

pub fn compare(detected: &[Rally], marked: &[Rally]) -> Stats {
    let mut free = vec![true; detected.len()];
    let (mut starts, mut ends, mut missed) = (vec![], vec![], vec![]);
    for m in marked {
        let hit = detected.iter().enumerate().find(|(i, d)| {
            let overlap = d.dead.min(m.dead) - d.serve.max(m.serve);
            free[*i] && overlap > 0.4 * (m.dead - m.serve) && (d.serve - m.serve).abs() < 2.0
        });
        match hit {
            Some((i, d)) => {
                free[i] = false;
                starts.push((d.serve - m.serve).abs());
                ends.push((d.dead - m.dead).abs());
            }
            None => missed.push(m.serve),
        }
    }
    let worst = |v: &[f64]| v.iter().copied().fold(0.0, f64::max);
    let typical = |v: &[f64]| if v.is_empty() { 0.0 } else { median(v.to_vec()) };
    Stats {
        compared: marked.len(),
        found: starts.len(),
        missed,
        extra: detected.iter().zip(&free).filter(|(_, f)| **f).map(|(d, _)| d.serve).collect(),
        start_error: typical(&starts),
        end_error: typical(&ends),
        worst_start: worst(&starts),
        worst_end: worst(&ends),
    }
}

/// How far the picture has shifted between two thumbnails, in thumbnail pixels.
/// None when they don't look alike at all.
fn shift(a: &[u8], b: &[u8]) -> Option<f64> {
    const R: i32 = 8;
    let score = |dx: i32, dy: i32| {
        let (mut n, mut sa, mut sb, mut aa, mut bb, mut ab) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        for y in R..THUMB_H as i32 - R {
            for x in R..THUMB_W as i32 - R {
                let p = a[(y * THUMB_W as i32 + x) as usize] as f64;
                let q = b[((y + dy) * THUMB_W as i32 + x + dx) as usize] as f64;
                n += 1.0;
                sa += p;
                sb += q;
                aa += p * p;
                bb += q * q;
                ab += p * q;
            }
        }
        (ab - sa * sb / n) / ((aa - sa * sa / n) * (bb - sb * sb / n)).sqrt().max(1e-9)
    };
    let (mut best, mut at) = (f64::MIN, (0, 0));
    for dy in -R..=R {
        for dx in -R..=R {
            let s = score(dx, dy);
            if s > best {
                (best, at) = (s, (dx, dy));
            }
        }
    }
    if best < 0.6 {
        return None;
    }
    let (dx, dy) = at;
    let refine = |l: f64, r: f64| {
        let d = l - 2.0 * best + r;
        if d.abs() < 1e-9 { 0.0 } else { (0.5 * (l - r) / d).clamp(-0.5, 0.5) }
    };
    let fx = if dx.abs() < R { refine(score(dx - 1, dy), score(dx + 1, dy)) } else { 0.0 };
    let fy = if dy.abs() < R { refine(score(dx, dy - 1), score(dx, dy + 1)) } else { 0.0 };
    Some((dx as f64 + fx).hypot(dy as f64 + fy))
}

/// First time the camera is no longer where it was when the court was marked.
/// It must stay moved for three pictures (about 30 s), so people walking by don't count.
pub fn moved(thumbs: &[(f64, Vec<u8>)], court_from: f64) -> Option<f64> {
    let start = thumbs.iter().rposition(|(t, _)| *t <= court_from).unwrap_or(0);
    let reference = &thumbs.get(start)?.1;
    let off: Vec<bool> = thumbs[start..].iter().map(|(_, b)| shift(reference, b).is_none_or(|d| d > 0.8)).collect();
    off.windows(3).position(|w| w.iter().all(|m| *m)).map(|i| thumbs[start + i].0)
}

/// Frames and thumbnails of a stretch of a file, from the stored chunks.
/// Returns the time of the first frame too.
pub fn gather(source: &crate::project::Source, preview: &std::path::Path, from: f64, to: f64) -> Option<(f64, Vec<Frame>, Vec<(f64, Vec<u8>)>)> {
    gather_from(source, preview, ball::Model::First, from, to)
}
pub fn gather_from(source: &crate::project::Source, preview: &std::path::Path, model: ball::Model, from: f64, to: f64) -> Option<(f64, Vec<Frame>, Vec<(f64, Vec<u8>)>)> {
    let fps = ball::fps(source);
    let (first, last) = ((from.max(0.0) * fps) as usize, (to * fps).ceil() as usize);
    let (mut frames, mut thumbs) = (Vec::new(), Vec::new());
    for i in ball::chunks(source, from, to) {
        let c = ball::load_from(preview, model, i)?;
        let base = i * ball::CHUNK;
        frames.extend(c.frames.into_iter().enumerate().filter(|(f, _)| (first..last).contains(&(base + f))).map(|(_, f)| f));
        thumbs.extend(c.thumbs.into_iter().enumerate().map(|(k, t)| ((base + k * ball::THUMB_EVERY) as f64 / fps, t)));
    }
    Some((first as f64 / fps, frames, thumbs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_doubtful_rallies_alone_between_long_pauses_are_dropped() {
        let f = |serve: f64, score: f64| Found { serve, dead: serve + 5.0, score, side: Side::Far, alone: false, sure: false };
        let kept: Vec<f64> = drop_lonely(
            // An ace before a break, practice in the break, one long rally alone, then the next set.
            vec![f(0.0, 3.0), f(20.0, 1.1), f(80.0, 1.3), f(95.0, 1.2), f(150.0, 3.0), f(220.0, 1.1), f(240.0, 3.0)],
            1.0,
        ).iter().map(|f| f.serve).collect();
        assert_eq!(kept, [0.0, 20.0, 150.0, 220.0, 240.0]);
    }
}
