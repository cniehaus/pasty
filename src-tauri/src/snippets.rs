//! Text snippets ("Textbausteine"), stored as espanso match files.
//!
//! Own snippets live in `match/` in the app's config directory: one YAML
//! file per folder (`Stempel.yml`, `Mails.yml` …), see [`crate::espanso`].
//! Shared snippets are read from the `.yml` files of a folder the user picks
//! (e.g. on a NAS); they are read-only in Pasta. The last copy read
//! successfully is cached, so they stay available offline.
//!
//! `settings.json` holds the remaining settings (shared folder, statistics).

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::espanso::{self, Snippet};

const MATCH_DIR: &str = "match";
const SETTINGS_FILE: &str = "settings.json";
const SHARED_CACHE_FILE: &str = "gemeinsame-bausteine.json";
/// Sent to all windows after snippets or settings changed.
pub const CHANGED_EVENT: &str = "settings-changed";
/// Asks an open snippets window to show the settings section.
const SHOW_SETTINGS_EVENT: &str = "show-settings";
const WINDOW_LABEL: &str = "snippets";

/// One own folder = one match file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Folder {
    /// File name when loaded; only valid until the next load.
    pub id: String,
    pub name: String,
    /// Other top-level keys of the file (global_vars, imports …).
    #[serde(default)]
    pub extra: Map<String, Value>,
}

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
            welcome_shown: false,
        }
    }
}

/// What the snippets window edits.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub folders: Vec<Folder>,
    pub snippets: Vec<Snippet>,
    pub settings: Settings,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SharedSnippets {
    snippets: Vec<Snippet>,
    /// Message for the settings section; empty when no folder is set.
    status: String,
    /// False when the folder or files couldn't be read.
    ok: bool,
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn match_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join(MATCH_DIR))
}

pub fn load_settings(app: &AppHandle) -> Settings {
    config_dir(app)
        .ok()
        .and_then(|dir| fs::read_to_string(dir.join(SETTINGS_FILE)).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn save_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(config_dir(app)?.join(SETTINGS_FILE), json).map_err(|e| e.to_string())
}

/// `.yml`/`.yaml` files in `dir` that espanso loads automatically (files
/// starting with `_` are only imported by others), sorted by name.
fn match_files(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            let name = p.file_name().unwrap_or_default().to_string_lossy();
            let yaml = p.extension().is_some_and(|e| e == "yml" || e == "yaml");
            yaml && !name.starts_with('_') && p.is_file()
        })
        .collect();
    files.sort();
    Ok(files)
}

fn stem(path: &Path) -> String {
    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// Folder name → safe file name ("Mails/Eltern" → "Mails-Eltern.yml").
fn file_name(name: &str) -> String {
    let safe: String = name
        .trim()
        .chars()
        .map(|c| {
            if "/\\:*?\"<>|".contains(c) || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    let safe = safe.trim_start_matches(['.', '_']).trim();
    format!("{}.yml", if safe.is_empty() { "Ordner" } else { safe })
}

fn load_library(app: &AppHandle) -> Result<Library, String> {
    let dir = match_dir(app)?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        migrate_old_settings(app, &dir);
    }
    let mut folders = Vec::new();
    let mut snippets = Vec::new();
    for path in match_files(&dir).map_err(|e| e.to_string())? {
        let id = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        match espanso::parse(&text, &id) {
            Ok((list, extra)) => {
                snippets.extend(list);
                folders.push(Folder {
                    id,
                    name: stem(&path),
                    extra,
                });
            }
            // Don't lose a file Pasta can't read: leave it alone, say so.
            Err(e) => log::error!("{}: {e}", path.display()),
        }
    }
    if folders.is_empty() {
        folders.push(Folder {
            id: "Allgemein.yml".into(),
            name: "Allgemein".into(),
            extra: Map::new(),
        });
    }
    Ok(Library {
        folders,
        snippets,
        settings: load_settings(app),
    })
}

#[tauri::command]
pub fn get_library(app: AppHandle) -> Result<Library, String> {
    load_library(&app)
}

/// Writes all own folders as match files and removes files of deleted or
/// renamed folders.
#[tauri::command]
pub fn save_library(app: AppHandle, library: Library) -> Result<(), String> {
    let dir = match_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut written = Vec::new();
    for folder in &library.folders {
        let mut name = file_name(&folder.name);
        // Two folders with the same name: number the second one.
        let mut n = 2;
        while written.contains(&name) {
            name = file_name(&format!("{} {n}", folder.name));
            n += 1;
        }
        let snippets: Vec<Snippet> = library
            .snippets
            .iter()
            .filter(|s| s.folder == folder.id)
            .cloned()
            .collect();
        let yaml = espanso::write(&snippets, &folder.extra)?;
        fs::write(dir.join(&name), yaml).map_err(|e| e.to_string())?;
        written.push(name);
    }
    for path in match_files(&dir).map_err(|e| e.to_string())? {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        if !written.contains(&name) {
            let _ = fs::remove_file(path);
        }
    }
    save_settings(&app, &library.settings)?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// Reads the shared snippets; async because a network drive may be slow.
#[tauri::command]
pub async fn shared_snippets(app: AppHandle) -> SharedSnippets {
    let folder = load_settings(&app).shared_folder;
    let folder = folder.trim();
    if folder.is_empty() {
        return SharedSnippets {
            snippets: vec![],
            status: String::new(),
            ok: true,
        };
    }
    let dir = PathBuf::from(folder);
    let cache = config_dir(&app).map(|d| d.join(SHARED_CACHE_FILE));

    let problem = match match_files(&dir) {
        Ok(files) if files.is_empty() => "Im Ordner liegen keine .yml-Dateien.".to_string(),
        Ok(files) => {
            let mut snippets = Vec::new();
            let mut errors = Vec::new();
            for path in &files {
                let id = format!("shared:{}", stem(path));
                match fs::read_to_string(path)
                    .map_err(|e| e.to_string())
                    .and_then(|t| espanso::parse(&t, &id))
                {
                    Ok((list, _)) => snippets.extend(list.into_iter().map(|mut s| {
                        s.id = format!("shared:{}", s.id);
                        s.folder = stem(path);
                        s
                    })),
                    Err(e) => errors.push(format!(
                        "{}: {e}",
                        path.file_name().unwrap_or_default().to_string_lossy()
                    )),
                }
            }
            if let Ok(cache) = &cache
                && let Ok(json) = serde_json::to_string(&snippets)
            {
                let _ = fs::write(cache, json);
            }
            let mut status = format!(
                "{} Baustein(e) aus {} Datei(en) geladen.",
                snippets.len(),
                files.len()
            );
            for e in &errors {
                status.push_str(&format!("\n{e}"));
            }
            return SharedSnippets {
                snippets,
                status,
                ok: errors.is_empty(),
            };
        }
        Err(e) => {
            log::warn!("shared folder unreachable: {e}");
            "Der Ordner ist nicht erreichbar.".to_string()
        }
    };

    // Fall back to the last copy read successfully.
    let cached: Vec<Snippet> = cache
        .ok()
        .and_then(|c| fs::read_to_string(c).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if cached.is_empty() {
        SharedSnippets {
            snippets: vec![],
            status: problem,
            ok: false,
        }
    } else {
        SharedSnippets {
            status: format!("{problem} Es gelten die zuletzt gelesenen Bausteine."),
            snippets: cached,
            ok: false,
        }
    }
}

/// Copies all own match files into the shared folder (same names are
/// overwritten). Returns how many files were copied.
#[tauri::command]
pub fn copy_to_shared(app: AppHandle) -> Result<usize, String> {
    let target = PathBuf::from(load_settings(&app).shared_folder.trim());
    if !target.is_dir() {
        return Err("Der gemeinsame Ordner ist nicht erreichbar.".into());
    }
    let files = match_files(&match_dir(&app)?).map_err(|e| e.to_string())?;
    for path in &files {
        fs::copy(path, target.join(path.file_name().unwrap_or_default()))
            .map_err(|e| e.to_string())?;
    }
    Ok(files.len())
}

/// Copies espanso match files (e.g. from espanso's own `match/` folder)
/// into Pasta's folder; each becomes a folder. Returns the folder names.
#[tauri::command]
pub fn import_files(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    let dir = match_dir(&app)?;
    let mut names = Vec::new();
    for path in paths.iter().map(PathBuf::from) {
        let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        // Check before copying: a broken file would be skipped on load.
        espanso::parse(&text, "").map_err(|e| format!("{}: {e}", path.display()))?;
        let mut name = stem(&path);
        let mut n = 2;
        while dir.join(file_name(&name)).exists() {
            name = format!("{} {n}", stem(&path));
            n += 1;
        }
        fs::write(dir.join(file_name(&name)), text).map_err(|e| e.to_string())?;
        names.push(name);
    }
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(names)
}

/// Shows Pasta's match folder in Finder / Explorer.
#[tauri::command]
pub fn open_match_folder(app: AppHandle) -> Result<(), String> {
    let dir = match_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::notice::open_url(&dir.to_string_lossy());
    Ok(())
}

// ------------------------------------------------------------ migration ---

/// Placeholders of Pasta 0.1.10 (`{datum}` …) as espanso date variables.
fn builtin_var(name: &str) -> Option<(&'static str, Value)> {
    let date = |var: &str, format: &str| json!({ "name": var, "type": "date", "params": { "format": format, "locale": "de-DE" } });
    Some(match name {
        "datum" => ("datum", date("datum", "%d.%m.%Y")),
        "uhrzeit" => ("uhrzeit", date("uhrzeit", "%H:%M")),
        "datum-lang" => ("datum_lang", date("datum_lang", "%A, %-d. %B %Y")),
        "wochentag" => ("wochentag", date("wochentag", "%A")),
        "jahr" => ("jahr", date("jahr", "%Y")),
        _ => return None,
    })
}

/// `{datum}` → `{{datum}}` (+ variable), `{Ihr Name}` → `[[Ihr_Name]]`.
fn convert_old_text(text: &str) -> (String, Vec<Value>) {
    let mut out = String::new();
    let mut vars: Vec<Value> = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find(['}', '\n']) {
            Some(end) if after.as_bytes()[end] == b'}' && end > 0 => {
                let name = after[..end].trim();
                if let Some((var, def)) = builtin_var(&name.to_lowercase()) {
                    out.push_str(&format!("{{{{{var}}}}}"));
                    if !vars.iter().any(|v| v["name"] == var) {
                        vars.push(def);
                    }
                } else {
                    let field: String = name
                        .chars()
                        .map(|c| if c.is_alphanumeric() { c } else { '_' })
                        .collect();
                    out.push_str(&format!("[[{field}]]"));
                }
                rest = &after[end + 1..];
            }
            _ => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    (out, vars)
}

/// Moves snippets from `settings.json` (stamp templates of 0.1.10, or
/// snippets of the unreleased JSON format) into match files.
fn migrate_old_settings(app: &AppHandle, dir: &Path) {
    #[derive(Deserialize)]
    struct Old {
        #[serde(default)]
        templates: Vec<OldSnippet>,
        #[serde(default)]
        folders: Vec<OldFolder>,
        #[serde(default)]
        snippets: Vec<OldSnippet>,
        #[serde(default, rename = "sharedFolder")]
        shared_folder: String,
    }
    #[derive(Deserialize)]
    struct OldFolder {
        id: String,
        name: String,
    }
    #[derive(Deserialize)]
    struct OldSnippet {
        #[serde(default, alias = "name")]
        title: String,
        #[serde(default)]
        abbreviation: String,
        text: String,
        #[serde(default)]
        folder: String,
    }

    let Ok(path) = config_dir(app).map(|d| d.join(SETTINGS_FILE)) else {
        return;
    };
    let Some(old) = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<Old>(&t).ok())
    else {
        return;
    };
    let mut folders = old.folders;
    let mut snippets = old.snippets;
    if !old.templates.is_empty() {
        folders.push(OldFolder {
            id: "stempel".into(),
            name: "Stempel".into(),
        });
        snippets.extend(old.templates.into_iter().map(|t| OldSnippet {
            folder: "stempel".into(),
            ..t
        }));
    }
    for folder in &folders {
        let converted: Vec<Snippet> = snippets
            .iter()
            .filter(|s| s.folder == folder.id)
            .map(|s| {
                let (text, vars) = convert_old_text(&s.text);
                Snippet {
                    id: String::new(),
                    title: s.title.clone(),
                    trigger: if s.abbreviation.trim().is_empty() {
                        String::new()
                    } else {
                        format!("@@{}", s.abbreviation.trim())
                    },
                    text,
                    vars,
                    form_fields: None,
                    extra: Map::new(),
                    folder: String::new(),
                    unsupported: String::new(),
                }
            })
            .collect();
        match espanso::write(&converted, &Map::new()) {
            Ok(yaml) => {
                let _ = fs::write(dir.join(file_name(&folder.name)), yaml);
            }
            Err(e) => log::error!("migrating {}: {e}", folder.name),
        }
    }
    // Keep only the settings that remain in settings.json.
    let _ = save_settings(
        app,
        &Settings {
            shared_folder: old.shared_folder,
            ..Settings::default()
        },
    );
    log::info!("migrated {} snippet(s) to match files", snippets.len());
}

// --------------------------------------------------------------- window ---

/// Opens (or focuses) the snippets window; with `settings`, on the settings
/// section.
pub fn show(app: &AppHandle, settings: bool) {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        if settings {
            let _ = window.emit(SHOW_SETTINGS_EVENT, ());
        }
        return;
    }
    let page = if settings {
        "snippets.html#einstellungen"
    } else {
        "snippets.html"
    };
    let built = WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App(page.into()))
        .title("Textbausteine")
        .inner_size(1080.0, 700.0)
        .min_inner_size(820.0, 480.0)
        .center()
        .build();
    match built {
        Ok(window) => {
            crate::notice::bring_to_front(app);
            let _ = window.set_focus();
        }
        Err(e) => log::error!("snippets window: {e}"),
    }
}

#[tauri::command]
pub fn show_snippets(app: AppHandle, settings: bool) {
    show(&app, settings);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_placeholders() {
        let (text, vars) = convert_old_text("Am {Datum} für {Ihr Name}: {datum-lang} {x");
        assert_eq!(text, "Am {{datum}} für [[Ihr_Name]]: {{datum_lang}} {x");
        assert_eq!(vars.len(), 2);
    }

    #[test]
    fn safe_file_names() {
        assert_eq!(file_name("Mails/Eltern"), "Mails-Eltern.yml");
        assert_eq!(file_name("_intern"), "intern.yml");
        assert_eq!(file_name("  "), "Ordner.yml");
    }
}
