//! Development only: lets the interface run in a normal browser with the real
//! video code behind it. Listens on this computer only. Not part of the app.
use rallycut_core::service::Service;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    sync::Arc,
};
use tiny_http::{Header, Method, Request, Response, Server};

fn header(k: &str, v: &str) -> Header {
    Header::from_bytes(k, v).unwrap()
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        match (b[i], s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(v)) => {
                out.push(v);
                i += 3;
            }
            (c, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn media(req: Request, path: &str) -> std::io::Result<()> {
    if !(path.contains("_previews") || path.contains("/Cache/")) || path.contains("..") {
        return req.respond(Response::empty(403));
    }
    let mut f = File::open(path)?;
    let len = f.metadata()?.len();
    let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.to_string());
    let (from, to) = range
        .and_then(|r| {
            let (a, b) = r.strip_prefix("bytes=")?.split_once('-')?;
            Some((a.parse().ok()?, b.parse().unwrap_or(len - 1)))
        })
        .unwrap_or((0u64, len - 1));
    let to = to.min(len - 1);
    if from > to {
        return req.respond(Response::empty(416));
    }
    f.seek(SeekFrom::Start(from))?;
    let n = to - from + 1;
    let headers = vec![
        header("Content-Type", "video/mp4"),
        header("Accept-Ranges", "bytes"),
        header("Content-Range", &format!("bytes {from}-{to}/{len}")),
    ];
    req.respond(Response::new(206.into(), headers, f.take(n), Some(n as usize), None))
}

fn main() {
    let server = Server::http("127.0.0.1:1421").expect("port 1421 is taken");
    let service = Arc::new(Service::default());
    println!("RallyCut development server ready on port 1421");
    for mut req in server.incoming_requests() {
        let service = service.clone();
        std::thread::spawn(move || {
            let url = req.url().to_owned();
            if let Some(p) = url.strip_prefix("/media/") {
                let _ = media(req, &decode(p));
            } else if let (Method::Post, Some(cmd)) = (req.method().clone(), url.strip_prefix("/api/")) {
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                let args = serde_json::from_str(&body).unwrap_or_default();
                let (code, text) = match service.call(cmd, args) {
                    Ok(v) => (200, v.to_string()),
                    Err(e) => (400, e),
                };
                let _ = req.respond(Response::from_string(text).with_status_code(code));
            } else {
                let _ = req.respond(Response::empty(404));
            }
        });
    }
}
