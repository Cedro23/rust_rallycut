//! Long work, done one job at a time in the background.
use crate::ffmpeg::CANCELLED;
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{channel, Sender},
    Arc, Mutex,
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub id: u64,
    pub kind: String,
    /// What the job is about: a source id or a match id.
    pub target: String,
    pub label: String,
    pub status: Status,
    pub progress: f64,
    pub error: Option<String>,
    pub output: Option<String>,
    /// How it went, such as how long it took and on what.
    pub note: Option<String>,
    #[serde(skip)]
    cancel: Arc<AtomicBool>,
}

/// What a finished job leaves: its output, and a note on how it went.
pub struct Done(pub String, pub Option<String>);
impl From<String> for Done {
    fn from(output: String) -> Self {
        Done(output, None)
    }
}

type Work = Box<dyn FnOnce(&AtomicBool, &(dyn Fn(f64) + Sync)) -> Result<Done, String> + Send>;

pub struct Jobs {
    list: Arc<Mutex<Vec<Job>>>,
    queue: Mutex<Sender<(u64, Work)>>,
}

impl Default for Jobs {
    fn default() -> Self {
        let list: Arc<Mutex<Vec<Job>>> = Arc::default();
        let (tx, rx) = channel::<(u64, Work)>();
        let jobs = list.clone();
        std::thread::spawn(move || {
            let update = |id: u64, f: &dyn Fn(&mut Job)| {
                if let Some(j) = jobs.lock().unwrap().iter_mut().find(|j| j.id == id) {
                    f(j)
                }
            };
            for (id, work) in rx {
                let Some(cancel) = jobs.lock().unwrap().iter().find(|j| j.id == id).map(|j| j.cancel.clone()) else {
                    continue;
                };
                let result = if cancel.load(Ordering::Relaxed) {
                    Err(CANCELLED.to_string())
                } else {
                    update(id, &|j| j.status = Status::Running);
                    let progress = |p: f64| update(id, &|j| j.progress = p);
                    // A bug in one job must not stop the ones behind it.
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&cancel, &progress)))
                        .unwrap_or_else(|_| Err("Internal error".into()))
                };
                update(id, &|j| match &result {
                    Ok(Done(out, note)) => {
                        j.status = Status::Done;
                        j.progress = 1.0;
                        j.output = Some(out.clone());
                        j.note = note.clone();
                    }
                    Err(e) if e == CANCELLED => j.status = Status::Cancelled,
                    Err(e) => {
                        j.status = Status::Failed;
                        j.error = Some(e.clone());
                    }
                });
            }
        });
        Jobs { list, queue: Mutex::new(tx) }
    }
}

impl Jobs {
    pub fn add<D: Into<Done>>(
        &self,
        kind: &str,
        target: &str,
        label: String,
        work: impl FnOnce(&AtomicBool, &(dyn Fn(f64) + Sync)) -> Result<D, String> + Send + 'static,
    ) -> u64 {
        let mut list = self.list.lock().unwrap();
        // The same job asked for twice is only done once.
        if let Some(j) = list.iter().find(|j| {
            j.kind == kind && j.target == target && matches!(j.status, Status::Queued | Status::Running)
        }) {
            return j.id;
        }
        let id = list.last().map_or(1, |j| j.id + 1);
        list.push(Job {
            id,
            kind: kind.into(),
            target: target.into(),
            label,
            status: Status::Queued,
            progress: 0.0,
            error: None,
            output: None,
            note: None,
            cancel: Arc::default(),
        });
        let _ = self.queue.lock().unwrap().send((id, Box::new(move |c, p| work(c, p).map(Into::into))));
        id
    }

    pub fn list(&self) -> Vec<Job> {
        self.list.lock().unwrap().clone()
    }

    /// Is anything running or waiting?
    pub fn busy(&self) -> bool {
        self.list.lock().unwrap().iter().any(|j| matches!(j.status, Status::Queued | Status::Running))
    }

    pub fn cancel(&self, id: u64) {
        if let Some(j) = self.list.lock().unwrap().iter_mut().find(|j| j.id == id) {
            j.cancel.store(true, Ordering::Relaxed);
            if j.status == Status::Queued {
                j.status = Status::Cancelled;
            }
        }
    }

    /// Stops everything and waits a moment for ffmpeg to end and clean up.
    pub fn shut_down(&self) {
        for j in self.list.lock().unwrap().iter() {
            j.cancel.store(true, Ordering::Relaxed);
        }
        for _ in 0..30 {
            if !self.list().iter().any(|j| j.status == Status::Running) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
}
