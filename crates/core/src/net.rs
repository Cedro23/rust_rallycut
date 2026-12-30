//! Runs the neural networks: on the graphics card if that works, or else on the
//! processor. All ways use the same models and give the same answers.
//!
//! The card needs two libraries next to the app, ONNX Runtime and DirectML. The first
//! is also the faster way on the processor. Without them, the slower built-in way remains.
use ort::{ep, environment::Environment, session::Session, value::TensorRef};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex, OnceLock,
    },
    time::Instant,
};
use tract_onnx::prelude::*;

type BuiltIn = std::sync::Arc<TypedRunnableModel>;
/// DirectML can only be used by one thread at a time. On the processor, one run uses all cores.
type Shared = Mutex<Session>;

pub struct Net {
    name: &'static str,
    bytes: &'static [u8],
    shape: [usize; 4],
    built_in: OnceLock<Result<BuiltIn, String>>,
    processor: OnceLock<Result<Shared, String>>,
    card: OnceLock<Result<Shared, String>>,
}

pub static BALL: Net = Net::new("ball", include_bytes!("../models/ball.onnx"), [1, 9, 576, 1024]);
pub static PEOPLE: Net = Net::new("people", include_bytes!("../models/people.onnx"), [1, 3, 416, 416]);

/// The user's choice. The card is still only used if it works.
static WANTED: AtomicBool = AtomicBool::new(true);
/// Something went wrong with the card during a search.
static BROKEN: OnceLock<String> = OnceLock::new();

pub fn use_card(on: bool) {
    WANTED.store(on, Ordering::Relaxed);
}

/// Where the libraries are: next to the program, or where the tests say.
fn library() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("RALLYCUT_ONNXRUNTIME") {
        return Some(p.into());
    }
    let p = std::env::current_exe().ok()?.with_file_name("onnxruntime.dll");
    p.is_file().then_some(p)
}

/// Always by its full path: Windows has an older version of its own that doesn't fit.
fn runtime() -> Result<&'static Environment, String> {
    static RUNTIME: OnceLock<Result<Environment, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            let path = library().ok_or("The files for the graphics card are missing.")?;
            ort::init_from(&path)
                .map_err(|e| format!("The files for the graphics card can't be used: {e}"))?
                .with_name("rallycut")
                .with_telemetry(false)
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// How far apart two answers are at most.
fn difference(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return f32::INFINITY;
    }
    a.iter().zip(b).map(|(a, b)| (a - b).abs()).fold(0.0, |m, d| if d.is_nan() { f32::INFINITY } else { m.max(d) })
}

impl Net {
    const fn new(name: &'static str, bytes: &'static [u8], shape: [usize; 4]) -> Net {
        Net { name, bytes, shape, built_in: OnceLock::new(), processor: OnceLock::new(), card: OnceLock::new() }
    }

    fn built_in(&self) -> Result<&BuiltIn, String> {
        self.built_in
            .get_or_init(|| {
                (|| {
                    tract_onnx::onnx()
                        .model_for_read(&mut &self.bytes[..])?
                        .with_input_fact(0, f32::fact(self.shape).into())?
                        .into_optimized()?
                        .into_runnable()
                })()
                .map_err(|e: TractError| format!("Can't load the {} model: {e}", self.name))
            })
            .as_ref()
            .map_err(Clone::clone)
    }

    fn on_built_in(&self, input: &[f32]) -> Result<Vec<f32>, String> {
        let go = || -> TractResult<Vec<f32>> {
            let out = self.built_in().map_err(TractError::msg)?.run(tvec!(Tensor::from_shape(&self.shape, input)?.into()))?;
            Ok(out[0].to_plain_array_view::<f32>()?.iter().copied().collect())
        };
        go().map_err(|e| format!("The {} model failed: {e}", self.name))
    }

    /// Prepares the model with ONNX Runtime, and checks once that it gives the right answers.
    fn session(&self, on_card: bool) -> Result<Shared, String> {
        let place = if on_card { "graphics card" } else { "processor" };
        let e = |e: &dyn std::fmt::Display| format!("The {place} can't run the {} model: {e}", self.name);
        let mut b = Session::builder(runtime()?).map_err(|x| e(&x))?
            .with_dimension_override("B", 1).map_err(|x| e(&x))?;
        if on_card {
            // Many PCs also have a small one inside the processor.
            let fast = ep::DirectML::default().with_performance_preference(ep::directml::PerformancePreference::HighPerformance);
            let which = std::env::var("RALLYCUT_CARD").ok().and_then(|v| v.parse().ok());
            let card = which.map_or(fast, |id| ep::DirectML::default().with_device_id(id));
            // DirectML requires the first two.
            b = b.with_memory_pattern(false).map_err(|x| e(&x))?
                .with_parallel_execution(false).map_err(|x| e(&x))?
                .with_execution_providers([card.build().error_on_failure()]).map_err(|x| e(&x))?;
        } else {
            b = b.with_intra_threads(threads()).map_err(|x| e(&x))?;
        }
        let session = Mutex::new(b.commit_from_memory(self.bytes).map_err(|x| e(&x))?);
        let test = self.example(1);
        let off = difference(&self.on(&session, &test)?, &self.on_built_in(&test)?);
        if off > 0.02 {
            return Err(format!("The {place} gives other answers for the {} model (off by {off:.3}).", self.name));
        }
        Ok(session)
    }
    fn card(&self) -> Result<&Shared, String> {
        self.card
            .get_or_init(|| {
                if !cfg!(windows) {
                    return Err("Only on Windows.".into());
                }
                self.session(true).map_err(|e| if e.contains("No devices detected") { "No graphics card was found that can do it.".into() } else { e })
            })
            .as_ref()
            .map_err(Clone::clone)
    }
    fn processor(&self) -> Result<&Shared, String> {
        self.processor.get_or_init(|| self.session(false)).as_ref().map_err(Clone::clone)
    }

    fn on(&self, session: &Shared, input: &[f32]) -> Result<Vec<f32>, String> {
        let shape = self.shape.map(|n| n as i64);
        let input = TensorRef::from_array_view((shape, input)).map_err(|e| e.to_string())?;
        // A panic elsewhere doesn't make the session unusable.
        let mut session = session.lock().unwrap_or_else(|e| e.into_inner());
        let out = session.run(ort::inputs![input]).map_err(|e| e.to_string())?;
        let (_, values) = out[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
        Ok(values.to_vec())
    }

    /// Loads what is needed, so that a problem shows before the work starts.
    pub fn prepare(&self) -> Result<(), String> {
        if self.usable().is_ok() || self.processor().is_ok() { Ok(()) } else { self.built_in().map(|_| ()) }
    }

    fn usable(&self) -> Result<&Shared, String> {
        if !WANTED.load(Ordering::Relaxed) {
            return Err("Turned off.".into());
        }
        match BROKEN.get() {
            Some(e) => Err(e.clone()),
            None => self.card(),
        }
    }

    pub fn run(&self, input: &[f32]) -> Result<Vec<f32>, String> {
        if let Ok(session) = self.usable() {
            match self.on(session, input) {
                Ok(out) => return Ok(out),
                // For example a driver that was restarted. The processor carries on from here.
                Err(e) => drop(BROKEN.set(format!("The graphics card stopped during a search: {e}"))),
            }
        }
        self.on_processor(input)
    }
    fn on_processor(&self, input: &[f32]) -> Result<Vec<f32>, String> {
        if let Ok(session) = self.processor() {
            if let Ok(out) = self.on(session, input) {
                return Ok(out);
            }
        }
        self.on_built_in(input)
    }

    /// Something like a picture, always the same for the same number.
    fn example(&self, seed: usize) -> Vec<f32> {
        let [_, n, h, w] = self.shape;
        let top = if self.name == "people" { 255.0 } else { 1.0 };
        let mut out = Vec::with_capacity(n * h * w);
        for f in 0..n {
            // A bright spot that moves over a pattern of soft waves.
            let (cx, cy) = (w as f32 * (0.2 + 0.05 * f as f32), h as f32 * (0.3 + 0.03 * ((f + seed) % 9) as f32));
            for y in 0..h {
                for x in 0..w {
                    let (fx, fy) = (x as f32, y as f32);
                    let waves = 0.45 + 0.2 * (fx * 0.031 + seed as f32).sin() * (fy * 0.047).cos() + 0.05 * (fx * 0.9 + fy * 0.7).sin();
                    let ball = (-((fx - cx).powi(2) + (fy - cy).powi(2)) / 40.0).exp() * 0.5;
                    out.push((waves + ball).clamp(0.0, 1.0) * top);
                }
            }
        }
        out
    }
}

/// How many threads a search uses. One is left free so that the PC stays usable.
pub fn threads() -> usize {
    std::thread::available_parallelism().map_or(4, |n| n.get()).saturating_sub(1).clamp(1, 16)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Searches run on the graphics card.
    pub card: bool,
    /// Why not.
    pub reason: Option<String>,
}
pub fn status() -> Status {
    let reason = BALL.usable().and(PEOPLE.usable()).err();
    Status { card: reason.is_none(), reason }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speed {
    /// Video frames a second in which the ball is looked for.
    pub card: Option<f64>,
    pub processor: f64,
    /// Largest difference between the answers of both.
    pub difference: Option<f32>,
}
/// Measures both as a search uses them, a few seconds each.
pub fn compare(seconds: f64) -> Result<Speed, String> {
    let inputs: Vec<_> = (0..4).map(|i| BALL.example(i)).collect();
    let measure = |one: &(dyn Fn(&[f32]) -> Result<Vec<f32>, String> + Sync)| -> Result<f64, String> {
        one(&inputs[0])?;
        let done = AtomicUsize::new(0);
        let failed = Mutex::new(None);
        let start = Instant::now();
        std::thread::scope(|s| {
            for _ in 0..threads() {
                s.spawn(|| {
                    while start.elapsed().as_secs_f64() < seconds && failed.lock().unwrap().is_none() {
                        let i = done.fetch_add(1, Ordering::Relaxed);
                        if let Err(e) = one(&inputs[i % inputs.len()]) {
                            failed.lock().unwrap().get_or_insert(e);
                        }
                    }
                });
            }
        });
        let took = start.elapsed().as_secs_f64();
        failed.into_inner().unwrap().map_or(Ok(()), Err)?;
        Ok((done.load(Ordering::Relaxed) * BALL.shape[1]) as f64 / took)
    };
    let mut out = Speed { card: None, processor: measure(&|x| BALL.on_processor(x))?, difference: None };
    let (Ok(ball), Ok(_)) = (BALL.card(), PEOPLE.card()) else { return Ok(out) };
    out.card = Some(measure(&|x| BALL.on(ball, x))?);
    let mut off = 0f32;
    for net in [&BALL, &PEOPLE] {
        for i in 0..4 {
            let x = net.example(i);
            off = off.max(difference(&net.on(net.card()?, &x)?, &net.on_built_in(&x)?));
        }
    }
    out.difference = Some(off);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn different_answers_are_noticed() {
        assert_eq!(difference(&[1.0, 2.0], &[1.0, 2.5]), 0.5);
        assert_eq!(difference(&[1.0], &[f32::NAN]), f32::INFINITY);
        assert_eq!(difference(&[1.0], &[1.0, 2.0]), f32::INFINITY);
    }

    #[test]
    fn works_without_the_libraries() {
        // The tests have no libraries next to them, unless told where they are.
        if std::env::var_os("RALLYCUT_ONNXRUNTIME").is_none() {
            assert!(!status().card);
            assert!(PEOPLE.processor().is_err_and(|e| e.contains("missing")));
        } else {
            assert_eq!(PEOPLE.processor().err(), None);
            assert_eq!(BALL.processor().err(), None);
        }
        assert_eq!(PEOPLE.run(&PEOPLE.example(0)).unwrap().len(), 3549 * 85);
    }
}
