//! User settings: own stamp templates and the shared templates folder.
//!
//! Own settings live in `settings.json` in the app's config directory.
//! Shared templates are read from `Pasta-Vorlagen.json` in a folder the user
//! picks (e.g. on a NAS). The last copy read successfully is cached, so the
//! templates stay available when the folder can't be reached.

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// File name looked up in the shared folder.
pub const SHARED_FILE: &str = "Pasta-Vorlagen.json";
const SETTINGS_FILE: &str = "settings.json";
const SHARED_CACHE_FILE: &str = "gemeinsame-vorlagen.json";
/// Sent to all windows after the settings changed.
pub const CHANGED_EVENT: &str = "settings-changed";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Template {
    #[serde(default)]
    pub name: String,
    pub text: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub templates: Vec<Template>,
    /// Folder holding `Pasta-Vorlagen.json`; empty = none.
    #[serde(default)]
    pub shared_folder: String,
}

/// Format of `Pasta-Vorlagen.json`; German keys because people edit it by hand.
#[derive(Debug, Serialize, Deserialize)]
struct TemplateFile {
    #[serde(rename = "vorlagen")]
    templates: Vec<Template>,
}

#[derive(Debug, Serialize)]
pub struct SharedTemplates {
    templates: Vec<Template>,
    /// Message for the settings window; empty when no folder is set.
    status: String,
    /// False when the folder or file couldn't be read.
    ok: bool,
}

fn config_path(app: &AppHandle, file: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(file))
}

fn read_template_file(path: &PathBuf) -> Result<Vec<Template>, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let file: TemplateFile = serde_json::from_str(&text).map_err(|e| format!("Datei fehlerhaft: {e}"))?;
    Ok(file.templates)
}

fn write_template_file(path: &PathBuf, templates: Vec<Template>) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&TemplateFile { templates }).map_err(|e| e.to_string())?;
    fs::write(path, json + "\n").map_err(|e| e.to_string())
}

pub fn load(app: &AppHandle) -> Settings {
    let Ok(path) = config_path(app, SETTINGS_FILE) else {
        return Settings::default();
    };
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            log::error!("settings unreadable, using defaults: {e}");
            Settings::default()
        }),
        Err(_) => Settings::default(),
    }
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Settings {
    load(&app)
}

#[tauri::command]
pub fn set_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let path = config_path(&app, SETTINGS_FILE)?;
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// Reads the shared templates; async because a network drive may be slow.
#[tauri::command]
pub async fn shared_templates(app: AppHandle) -> SharedTemplates {
    let folder = load(&app).shared_folder;
    if folder.trim().is_empty() {
        return SharedTemplates { templates: vec![], status: String::new(), ok: true };
    }
    let path = PathBuf::from(folder.trim()).join(SHARED_FILE);
    let cache = config_path(&app, SHARED_CACHE_FILE);

    let problem = match read_template_file(&path) {
        Ok(templates) => {
            if let Ok(cache) = &cache {
                let _ = write_template_file(cache, templates.clone());
            }
            let status = format!("{} Vorlage(n) aus {SHARED_FILE} geladen.", templates.len());
            return SharedTemplates { templates, status, ok: true };
        }
        Err(e) if !path.parent().is_some_and(|p| p.is_dir()) => {
            log::warn!("shared folder unreachable: {e}");
            "Der Ordner ist nicht erreichbar.".to_string()
        }
        Err(_) if !path.exists() => format!("Im Ordner liegt keine Datei {SHARED_FILE}."),
        Err(e) => {
            log::warn!("shared templates unreadable: {e}");
            e
        }
    };

    // Fall back to the last copy read successfully.
    match cache.and_then(|c| read_template_file(&c)) {
        Ok(templates) if !templates.is_empty() => SharedTemplates {
            status: format!("{problem} Es werden die zuletzt gelesenen Vorlagen verwendet."),
            templates,
            ok: false,
        },
        _ => SharedTemplates { templates: vec![], status: problem, ok: false },
    }
}

/// Saves templates as a `Pasta-Vorlagen.json` for sharing.
#[tauri::command]
pub fn export_templates(path: String, templates: Vec<Template>) -> Result<(), String> {
    write_template_file(&PathBuf::from(path), templates)
}

/// Opens (or focuses) the settings window.
pub fn show(app: &AppHandle) {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Einstellungen")
        .inner_size(560.0, 680.0)
        .min_inner_size(440.0, 400.0)
        .minimizable(false)
        .center()
        .build();
    match built {
        Ok(window) => {
            crate::notice::bring_to_front(app);
            let _ = window.set_focus();
        }
        Err(e) => log::error!("settings window: {e}"),
    }
}

#[tauri::command]
pub fn show_settings(app: AppHandle) {
    show(&app);
}
