//! The editor window: one window for all recent captures, with a film strip.
//!
//! New captures are added to the store and announced to an open editor via
//! the `capture-added` event; otherwise the editor window is created and
//! loads all captures itself (`list_captures`).

use image::RgbaImage;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::{
    capture, notice, overlay,
    store::{CaptureInfo, ImageStore},
};

const LABEL: &str = "editor";
const MIN_SIZE: (f64, f64) = (960.0, 600.0);
const DEFAULT_SIZE: (f64, f64) = (1240.0, 800.0);

/// Adds an image and shows it in the editor. `time` is when it was
/// captured, if known; stamps can show it instead of the current time.
pub fn open(app: &AppHandle, image: &RgbaImage, time: Option<i64>) -> Result<(), String> {
    let png = capture::encode_png(image)?;
    let id = app.state::<ImageStore>().add_capture(png, time);
    log::info!("capture {id}: {}x{} px", image.width(), image.height());

    match app.get_webview_window(LABEL) {
        Some(window) => {
            window
                .emit("capture-added", id)
                .map_err(|e| e.to_string())?;
            focus(&window);
            Ok(())
        }
        None => create(app),
    }
}

/// A new capture, taken at `time` (ms since 1970): shows it in the editor
/// and adds it to the clipboard history (in the background, so the editor
/// isn't kept waiting).
pub fn open_capture(app: &AppHandle, image: &RgbaImage, time: i64) -> Result<(), String> {
    open(app, image, Some(time))?;
    let (app, image) = (app.clone(), image.clone());
    std::thread::spawn(move || crate::history::add_capture(&app, &image));
    Ok(())
}

/// Opens (or focuses) the editor with the recent captures.
pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        focus(&window);
    } else if app.state::<ImageStore>().captures().is_empty() {
        notice::info(
            app,
            "Noch keine Aufnahmen",
            &format!(
                "Mit „Bereich aufnehmen“ ({}) entsteht die erste Aufnahme.",
                crate::shortcuts::display(&crate::shortcuts::current(
                    app,
                    crate::shortcuts::Action::Capture
                ))
            ),
        );
    } else if let Err(e) = create(app) {
        notice::error(app, "Editor konnte nicht geöffnet werden", &e);
    }
}

fn create(app: &AppHandle) -> Result<(), String> {
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("editor.html".into()))
        .title(format!("Pasta {}", app.package_info().version))
        .inner_size(DEFAULT_SIZE.0, DEFAULT_SIZE.1)
        .min_inner_size(MIN_SIZE.0, MIN_SIZE.1)
        .center()
        .build()
        .map_err(|e| e.to_string())?;
    crate::dock::update(app, None);
    focus(&window);
    Ok(())
}

fn focus(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

// Commands used by the editor page.

/// Opens the system print dialog for the editor page, whose print styles
/// show only the annotated image.
#[tauri::command]
pub async fn print_editor(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}

/// Captures in strip order, with their capture times.
#[tauri::command]
pub fn list_captures(app: AppHandle) -> Vec<CaptureInfo> {
    app.state::<ImageStore>().capture_infos()
}

/// New order of the film strip (drag and drop in the editor).
#[tauri::command]
pub fn reorder_captures(app: AppHandle, ids: Vec<u32>) {
    app.state::<ImageStore>().reorder_captures(&ids);
}

#[tauri::command]
pub fn remove_capture(app: AppHandle, id: u32) {
    app.state::<ImageStore>().remove_capture(id);
}

#[tauri::command]
pub fn save_annotations(app: AppHandle, id: u32, json: String) {
    app.state::<ImageStore>().set_annotations(id, json);
}

#[tauri::command]
pub fn load_annotations(app: AppHandle, id: u32) -> Option<String> {
    app.state::<ImageStore>().annotations(id)
}

/// "New capture" from the editor's film strip.
#[tauri::command]
pub fn start_capture(app: AppHandle) {
    overlay::start(&app);
}
