#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rallycut_core::service::Service;
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager, RunEvent, State};

#[tauri::command]
async fn call(app: AppHandle, service: State<'_, Arc<Service>>, cmd: String, args: Value) -> Result<Value, String> {
    let service = service.inner().clone();
    let previews = cmd == "previews";
    let result = tauri::async_runtime::spawn_blocking(move || service.call(&cmd, args))
        .await
        .map_err(|e| e.to_string())??;
    // The window may only read preview files, and only once they exist.
    if previews {
        for path in result.as_object().into_iter().flat_map(|o| o.values()).filter_map(Value::as_str) {
            app.asset_protocol_scope().allow_file(path).map_err(|e| e.to_string())?;
        }
    }
    Ok(result)
}

fn main() {
    let service = Arc::new(Service::default());
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(service.clone())
        .invoke_handler(tauri::generate_handler![call])
        .build(tauri::generate_context!())
        .expect("RallyCut could not start")
        .run(move |_, event| {
            // Don't leave ffmpeg running after the window is closed.
            if let RunEvent::Exit = event {
                service.jobs.shut_down();
            }
        });
}
