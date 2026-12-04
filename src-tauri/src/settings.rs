//! Pasta's settings (`settings.json` in the app's config directory) and
//! the settings window: shortcuts, text snippets (typing, shared folder),
//! statistics.

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

pub const SETTINGS_FILE: &str = "settings.json";
/// Sent to all windows after snippets or settings changed.
pub const CHANGED_EVENT: &str = "settings-changed";
const WINDOW_LABEL: &str = "settings";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Folder with shared `.yml` files; empty = none.
    #[serde(default)]
    pub shared_folder: String,
    #[serde(default = "yes")]
    pub stats_enabled: bool,
    /// Replace triggers (`@@…`) while typing.
    #[serde(default = "yes")]
    pub expand_enabled: bool,
    /// Shortcuts already reported as taken, so the notice isn't repeated
    /// at every start.
    #[serde(default)]
    pub taken_shortcuts: Vec<String>,
    /// The first-start hint (where to find the tray icon) was shown.
    #[serde(default)]
    pub welcome_shown: bool,
    #[serde(default)]
    pub shortcuts: crate::shortcuts::Shortcuts,
    /// Keep a clipboard history (see history.rs).
    #[serde(default = "yes")]
    pub history_enabled: bool,
    /// Entries older than this are deleted (pinned ones stay).
    #[serde(default = "history_days")]
    pub history_days: u32,
    /// At most this many entries (pinned ones don't count).
    #[serde(default = "history_max")]
    pub history_max: u32,
    /// Apps whose copies are not recorded in the history.
    #[serde(default)]
    pub history_excluded: Vec<crate::apps::AppInfo>,
    /// Troubleshooting: detailed log, "Protokoll öffnen" and "Pasta neu
    /// starten" in the menus.
    #[serde(default)]
    pub debug_mode: bool,
    /// Size of copied and shared images: 0 = as captured, -1 = screen
    /// size (Retina captures halved), else the longer side at most.
    #[serde(default)]
    pub copy_max_size: i32,
}

fn history_days() -> u32 {
    7
}

fn history_max() -> u32 {
    200
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            shared_folder: String::new(),
            stats_enabled: true,
            expand_enabled: true,
            taken_shortcuts: Vec::new(),
            history_enabled: true,
            history_days: history_days(),
            history_max: history_max(),
            debug_mode: false,
            copy_max_size: 0,
            history_excluded: Vec::new(),
            welcome_shown: false,
            shortcuts: Default::default(),
        }
    }
}

pub fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn load(app: &AppHandle) -> Settings {
    config_dir(app)
        .ok()
        .and_then(|dir| fs::read_to_string(dir.join(SETTINGS_FILE)).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(config_dir(app)?.join(SETTINGS_FILE), json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Settings {
    load(&app)
}

/// Saves the settings window's changes. Shortcuts are changed with
/// [`crate::shortcuts::set_shortcut`] and kept as they are here.
#[tauri::command]
pub fn update_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let current = load(&app);
    let settings = Settings {
        shortcuts: current.shortcuts,
        taken_shortcuts: current.taken_shortcuts,
        welcome_shown: current.welcome_shown,
        ..settings
    };
    let debug_changed = settings.debug_mode != current.debug_mode;
    save(&app, &settings)?;
    if settings.history_days != current.history_days || settings.history_max != current.history_max
    {
        crate::history::cleanup(&app);
    }
    if debug_changed {
        apply_debug_mode(&app, settings.debug_mode);
    }
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// Sets the log detail and shows or hides the troubleshooting entries.
pub fn apply_debug_mode(app: &AppHandle, on: bool) {
    log::set_max_level(if on {
        log::LevelFilter::Debug
    } else {
        log::LevelFilter::Info
    });
    log::info!("debug mode {}", if on { "on" } else { "off" });
    crate::refresh_tray_menu(app);
}

/// Opens (or focuses) the settings window.
pub fn show(app: &AppHandle) {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let built =
        WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App("settings.html".into()))
            .title("Einstellungen")
            .inner_size(720.0, 680.0)
            .min_inner_size(560.0, 420.0)
            .center()
            .build();
    match built {
        Ok(window) => {
            crate::dock::update(app, None);
            crate::notice::bring_to_front(app);
            let _ = window.set_focus();
        }
        Err(e) => log::error!("settings window: {e}"),
    }
}

// Async on purpose: creating a window in a synchronous command deadlocks
// on Windows (Tauri runs those on the main thread).
#[tauri::command]
pub async fn show_settings(app: AppHandle) {
    show(&app);
}
