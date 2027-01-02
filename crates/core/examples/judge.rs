//! Development only: writes what the second look sees of corrected matches for `tools/train_judge.py`.
//! `cargo run --release --example judge -- out.json match1.rallycut match2.rallycut ...`
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let all: Vec<serde_json::Value> = a[2..].iter().flat_map(|f| {
        let m = rallycut_core::service::examples(f.as_ref()).unwrap();
        println!("{f}");
        m.as_array().unwrap().clone()
    }).collect();
    std::fs::write(&a[1], serde_json::to_string(&all).unwrap()).unwrap();
}
