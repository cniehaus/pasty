//! Text snippets ("Textbausteine"), stored as espanso match files.
//!
//! Own snippets live in `match/` in the app's config directory: one YAML
//! file per folder (`Stempel.yml`, `Mails.yml` …), see [`crate::espanso`].
//! Shared snippets are read from the `.yml` files of a folder the user picks
//! (e.g. on a NAS); they are read-only in Pasta. The last copy read
//! successfully is cached, so they stay available offline.
//!

use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    espanso::{self, Snippet},
    settings::{self, CHANGED_EVENT, SETTINGS_FILE, Settings},
};

const MATCH_DIR: &str = "match";
/// The user's profile as espanso `global_vars` ({{name}}, {{funktion}} …).
/// espanso makes global variables of every loaded file available to all
/// matches, so shared snippets can use them. Never copied to the shared
/// folder, and other people's profiles there are not read.
const PROFILE_FILE: &str = "pasta-profil.yml";
const SHARED_CACHE_FILE: &str = "gemeinsame-bausteine.json";
/// Sent after espanso files were imported (the snippets window reloads).
const IMPORTED_EVENT: &str = "snippets-imported";
const WINDOW_LABEL: &str = "snippets";
static MATCH_WRITES: Mutex<()> = Mutex::new(());

/// One own folder = one match file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Folder {
    /// File name when loaded; only valid until the next load.
    pub id: String,
    pub name: String,
    /// Other top-level keys of the file (global_vars, imports …).
    #[serde(default)]
    pub extra: Map<String, Value>,
    /// Only present for a file Pasta successfully loaded or saved.
    pub source: Option<FolderSource>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSource {
    file_name: String,
    name: String,
    contents: String,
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

fn match_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(settings::config_dir(app)?.join(MATCH_DIR))
}

/// `.yml`/`.yaml` files in `dir` that espanso loads automatically (files
/// starting with `_` are only imported by others), sorted by name.
fn match_files(dir: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            let name = p.file_name().unwrap_or_default().to_string_lossy();
            let yaml = p.extension().is_some_and(|e| e == "yml" || e == "yaml");
            yaml && !name.starts_with('_') && name != PROFILE_FILE && p.is_file()
        })
        .collect();
    files.sort();
    Ok(files)
}

/// Deepest subfolder level read in the shared folder (guards against
/// links that loop back).
const SHARED_DEPTH: usize = 4;

/// Match files in the shared folder and its subfolders, as espanso loads
/// them, each with its folder name relative to `dir` ("Sekretariat/Mails").
/// Hidden and system folders of network drives (".snapshot", "@eaDir",
/// "#recycle") are skipped.
fn shared_files(dir: &Path) -> std::io::Result<Vec<(PathBuf, String)>> {
    fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<(PathBuf, String)>) {
        for path in match_files(dir).unwrap_or_default() {
            out.push((path.clone(), format!("{prefix}{}", stem(&path))));
        }
        if depth == SHARED_DEPTH {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut subdirs: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                let name = p.file_name().unwrap_or_default().to_string_lossy();
                p.is_dir() && !name.starts_with(['.', '@', '#'])
            })
            .collect();
        subdirs.sort();
        for sub in subdirs {
            let name = sub.file_name().unwrap_or_default().to_string_lossy();
            walk(&sub, &format!("{prefix}{name}/"), depth + 1, out);
        }
    }
    // An unreachable folder is an error, unlike unreadable subfolders.
    fs::read_dir(dir)?;
    let mut files = Vec::new();
    walk(dir, "", 0, &mut files);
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
    if safe.is_empty() {
        "Ordner.yml".into()
    } else if windows_device_name(safe) {
        // "Con.yml" can't be created on Windows.
        format!("{safe} Ordner.yml")
    } else {
        format!("{safe}.yml")
    }
}

/// Names Windows reserves for devices, also with an extension ("nul.txt").
fn windows_device_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit())
}

fn load_library(app: &AppHandle) -> Result<Library, String> {
    let dir = match_dir(app)?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        migrate_old_settings(app, &dir);
    }
    let (mut folders, snippets) = load_folders(&dir)?;
    if folders.is_empty() {
        folders.push(Folder {
            id: "Allgemein.yml".into(),
            name: "Allgemein".into(),
            extra: Map::new(),
            source: None,
        });
    }
    Ok(Library {
        folders,
        snippets,
        settings: settings::load(app),
    })
}

fn load_folders(dir: &Path) -> Result<(Vec<Folder>, Vec<Snippet>), String> {
    let mut folders = Vec::new();
    let mut snippets = Vec::new();
    for path in match_files(dir).map_err(|e| e.to_string())? {
        let Some(id) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let result = read_own_file(&path).and_then(|contents| {
            let (list, extra) = espanso::parse(&contents, id)?;
            Ok((contents, list, extra))
        });
        match result {
            Ok((contents, list, extra)) => {
                snippets.extend(list);
                let name = stem(&path);
                folders.push(Folder {
                    id: id.into(),
                    name: name.clone(),
                    extra,
                    source: Some(FolderSource {
                        file_name: id.into(),
                        name,
                        contents,
                    }),
                });
            }
            Err(e) => log::error!("{}: {e}", path.display()),
        }
    }
    Ok((folders, snippets))
}

#[tauri::command]
pub fn get_library(app: AppHandle) -> Result<Library, String> {
    load_library(&app)
}

#[derive(Default, Serialize)]
pub struct SavedLibrary {
    saved: Vec<(String, FolderSource)>,
    deleted: Vec<String>,
    error: Option<String>,
}

/// Updates only changed folders and removes only explicitly deleted or renamed files.
#[tauri::command]
pub fn save_library(
    app: AppHandle,
    library: Library,
    deleted: Vec<Folder>,
) -> Result<SavedLibrary, String> {
    let dir = match_dir(&app)?;
    let result = {
        let _guard = MATCH_WRITES.lock().unwrap_or_else(|e| e.into_inner());
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        save_folders(&dir, &library, &deleted)?
    };
    if !result.saved.is_empty() || !result.deleted.is_empty() {
        let _ = app.emit(CHANGED_EVENT, ());
    }
    Ok(result)
}

struct FolderWrite<'a> {
    folder: &'a Folder,
    file_name: String,
    contents: String,
    temp: tempfile::NamedTempFile,
    removes_snippets: bool,
}

fn save_folders(dir: &Path, library: &Library, deleted: &[Folder]) -> Result<SavedLibrary, String> {
    let writes = stage_folders(dir, library)?;
    for folder in deleted {
        if let Some(source) = &folder.source {
            check_source(dir, source)?;
        }
    }
    Ok(apply_folder_changes(dir, writes, deleted))
}

fn stage_folders<'a>(dir: &Path, library: &'a Library) -> Result<Vec<FolderWrite<'a>>, String> {
    let mut reserved: HashSet<String> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().to_lowercase()))
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    reserved.insert(PROFILE_FILE.into());

    // Validate and stage every changed file before publishing any of them.
    let mut writes = Vec::new();
    for folder in &library.folders {
        let snippets: Vec<Snippet> = library
            .snippets
            .iter()
            .filter(|s| s.folder == folder.id)
            .cloned()
            .collect();
        let contents = espanso::write(&snippets, &folder.extra)?;
        let (name, removes_snippets) = if let Some(source) = &folder.source {
            let (old_snippets, extra) = espanso::parse(&source.contents, &folder.id)?;
            if source.name == folder.name && espanso::write(&old_snippets, &extra)? == contents {
                continue;
            }
            check_source(dir, source)?;
            let name = if source.name == folder.name {
                source.file_name.clone()
            } else {
                reserve_name(&folder.name, &mut reserved)
            };
            (name, snippets.len() < old_snippets.len())
        } else {
            (reserve_name(&folder.name, &mut reserved), false)
        };
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        temp.write_all(contents.as_bytes())
            .map_err(|e| e.to_string())?;
        writes.push(FolderWrite {
            folder,
            file_name: name,
            contents,
            temp,
            removes_snippets,
        });
    }
    // Saving a move publishes the destination before removing the snippet
    // from its old folder. That way a failed destination save keeps the source.
    writes.sort_by_key(|write| write.removes_snippets);
    Ok(writes)
}

fn apply_folder_changes(
    dir: &Path,
    writes: Vec<FolderWrite<'_>>,
    deleted: &[Folder],
) -> SavedLibrary {
    let mut result = SavedLibrary::default();
    for write in writes {
        let id = write.folder.id.clone();
        match publish_folder(dir, write) {
            Ok(source) => result.saved.push((id, source)),
            Err(e) => {
                result.error = Some(e);
                return result;
            }
        }
    }
    for folder in deleted {
        if let Some(source) = &folder.source
            && let Err(e) = remove_source(dir, source)
        {
            result.error = Some(e);
            return result;
        }
        result.deleted.push(folder.id.clone());
    }
    result
}

fn reserve_name(name: &str, reserved: &mut HashSet<String>) -> String {
    let mut candidate = file_name(name);
    let mut suffix = 2;
    while !reserved.insert(candidate.to_lowercase()) {
        candidate = file_name(&format!("{name} {suffix}"));
        suffix += 1;
    }
    candidate
}

fn publish_folder(dir: &Path, write: FolderWrite<'_>) -> Result<FolderSource, String> {
    let FolderWrite {
        folder,
        file_name,
        contents,
        temp,
        ..
    } = write;
    let destination = dir.join(&file_name);
    if let Some(source) = &folder.source {
        check_source(dir, source)?;
    }
    let source = FolderSource {
        file_name,
        name: folder.name.clone(),
        contents,
    };
    if folder
        .source
        .as_ref()
        .is_some_and(|old| old.file_name == source.file_name)
    {
        temp.persist(&destination)
            .map_err(|e| e.error.to_string())?;
    } else {
        temp.persist_noclobber(&destination)
            .map_err(|e| e.error.to_string())?;
        if let Some(old) = &folder.source
            && let Err(error) = remove_source(dir, old)
        {
            // If the original cannot be removed, undo the rename. Also
            // protect the new file if someone already changed it.
            if let Err(rollback) = remove_source(dir, &source) {
                return Err(format!("{error} Die neue Datei blieb erhalten: {rollback}"));
            }
            return Err(error);
        }
    }
    Ok(source)
}

fn read_own_file(path: &Path) -> Result<String, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err("Keine reguläre YAML-Datei.".into());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

fn check_source(dir: &Path, source: &FolderSource) -> Result<PathBuf, String> {
    let file = Path::new(&source.file_name);
    if file.file_name() != Some(file.as_os_str())
        || source.file_name.starts_with(['.', '_'])
        || source.file_name.contains(['\\', ':'])
        || source.file_name.eq_ignore_ascii_case(PROFILE_FILE)
        || !file
            .extension()
            .is_some_and(|ext| ext == "yml" || ext == "yaml")
    {
        return Err("Ungültiger Name einer Bausteindatei.".into());
    }
    let path = dir.join(file);
    match read_own_file(&path) {
        Ok(contents) if contents == source.contents => Ok(path),
        _ => Err(format!(
            "„{}“ wurde seit dem Laden geändert oder entfernt.",
            source.file_name
        )),
    }
}

fn remove_source(dir: &Path, source: &FolderSource) -> Result<(), String> {
    let path = check_source(dir, source)?;
    fs::remove_file(path)
        .map_err(|e| format!("„{}“ konnte nicht entfernt werden: {e}", source.file_name))
}

/// Reads the shared snippets; async because a network drive may be slow.
#[tauri::command]
pub async fn shared_snippets(app: AppHandle) -> SharedSnippets {
    let folder = settings::load(&app).shared_folder;
    let folder = folder.trim();
    if folder.is_empty() {
        return SharedSnippets {
            snippets: vec![],
            status: String::new(),
            ok: true,
        };
    }
    let dir = PathBuf::from(folder);
    let cache = settings::config_dir(&app).map(|d| d.join(SHARED_CACHE_FILE));

    let problem = match shared_files(&dir) {
        Ok(files) if files.is_empty() => "Im Ordner liegen keine .yml-Dateien.".to_string(),
        Ok(files) => {
            let mut snippets = Vec::new();
            let mut errors = Vec::new();
            for (path, folder) in &files {
                let id = format!("shared:{folder}");
                match fs::read_to_string(path)
                    .map_err(|e| e.to_string())
                    .and_then(|t| espanso::parse(&t, &id))
                {
                    Ok((list, _)) => snippets.extend(list.into_iter().map(|mut s| {
                        s.id = format!("shared:{}", s.id);
                        s.folder = folder.clone();
                        s
                    })),
                    Err(e) => errors.push(format!(
                        "{}: {e}",
                        path.strip_prefix(&dir).unwrap_or(path).display()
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
    let target = PathBuf::from(settings::load(&app).shared_folder.trim());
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
    let guard = MATCH_WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let mut names = Vec::new();
    for path in paths.iter().map(PathBuf::from) {
        let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        // Check before copying: a broken file would be skipped on load.
        espanso::parse(&text, "").map_err(|e| format!("{}: {e}", path.display()))?;
        let base = import_name(&path);
        let mut name = base.clone();
        let mut n = 2;
        while dir.join(file_name(&name)).exists() {
            name = format!("{base} {n}");
            n += 1;
        }
        fs::write(dir.join(file_name(&name)), text).map_err(|e| e.to_string())?;
        names.push(name);
    }
    drop(guard);
    let _ = app.emit(CHANGED_EVENT, ());
    let _ = app.emit(IMPORTED_EVENT, ());
    Ok(names)
}

/// Folder name for an imported file. espanso packages (e.g. from the
/// espanso-mega-pack) all call their file `package.yml`; then the name of
/// the package folder is used ("greek-letters-improved").
fn import_name(path: &Path) -> String {
    let name = stem(path);
    if name == "package"
        && let Some(parent) = path.parent().and_then(|p| p.file_name())
    {
        return parent.to_string_lossy().into_owned();
    }
    name
}

/// The profile variables (espanso `global_vars`, usually `type: echo`).
#[tauri::command]
pub fn get_profile(app: AppHandle) -> Result<Vec<Value>, String> {
    let path = match_dir(&app)?.join(PROFILE_FILE);
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(Vec::new());
    };
    let (_, rest) = espanso::parse(&text, "")?;
    Ok(rest
        .get("global_vars")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default())
}

#[tauri::command]
pub fn save_profile(app: AppHandle, vars: Vec<Value>) -> Result<(), String> {
    let dir = match_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut rest = Map::new();
    rest.insert("global_vars".into(), Value::Array(vars));
    let yaml = espanso::write(&[], &rest)?;
    fs::write(dir.join(PROFILE_FILE), yaml).map_err(|e| e.to_string())?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// Text on the clipboard, for the `{{clipboard}}` variable.
#[tauri::command]
pub fn clipboard_text() -> String {
    arboard::Clipboard::new()
        .and_then(|mut c| c.get_text())
        .unwrap_or_default()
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

    let Ok(path) = settings::config_dir(app).map(|d| d.join(SETTINGS_FILE)) else {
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
                    aliases: vec![],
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
    let _ = settings::save(
        app,
        &Settings {
            shared_folder: old.shared_folder,
            ..Settings::default()
        },
    );
    log::info!("migrated {} snippet(s) to match files", snippets.len());
}

// --------------------------------------------------------------- window ---

/// Opens (or focuses) the snippets window.
pub fn show(app: &AppHandle) {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let built =
        WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App("snippets.html".into()))
            .title("Textbausteine")
            .inner_size(1080.0, 700.0)
            .min_inner_size(820.0, 480.0)
            .center()
            .build();
    match built {
        Ok(window) => {
            crate::dock::update(app, None);
            crate::notice::bring_to_front(app);
            let _ = window.set_focus();
        }
        Err(e) => log::error!("snippets window: {e}"),
    }
}

// Async on purpose: creating a window in a synchronous command deadlocks
// on Windows (Tauri runs those on the main thread).
#[tauri::command]
pub async fn show_snippets(app: AppHandle) {
    show(&app);
}

/// Text waiting to become a new snippet in the snippets window.
#[derive(Default)]
pub struct NewSnippet(std::sync::Mutex<Option<String>>);

/// Opens the snippets window with a new snippet holding `text` (e.g. from
/// the clipboard history). The page takes it with [`take_new_snippet`] at
/// start, or when told so by the event if it is open already.
#[tauri::command]
pub async fn new_snippet_from_text(app: AppHandle, text: String) {
    *app.state::<NewSnippet>().0.lock().unwrap() = Some(text);
    show(&app);
    let _ = app.emit_to(WINDOW_LABEL, "new-snippet", ());
}

#[tauri::command]
pub fn take_new_snippet(app: AppHandle) -> Option<String> {
    app.state::<NewSnippet>().0.lock().unwrap().take()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library_at(dir: &Path) -> Library {
        let (folders, snippets) = load_folders(dir).unwrap();
        Library {
            folders,
            snippets,
            settings: Settings::default(),
        }
    }

    #[test]
    fn a_failed_destination_save_keeps_a_moved_snippet_in_its_source_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let original = "matches:\n- trigger: ':hello'\n  replace: Hallo\n";
        fs::write(path.join("A.yml"), original).unwrap();
        fs::write(path.join("Z.yml"), "matches: []\n").unwrap();
        let mut library = library_at(path);
        library.snippets[0].folder = "Z.yml".into();

        let writes = stage_folders(path, &library).unwrap();
        let external = "# changed after staging\nmatches: []\n";
        fs::write(path.join("Z.yml"), external).unwrap();
        let result = apply_folder_changes(path, writes, &[]);
        assert!(result.error.is_some());
        assert!(result.saved.is_empty());
        assert_eq!(fs::read_to_string(path.join("A.yml")).unwrap(), original);
        assert_eq!(fs::read_to_string(path.join("Z.yml")).unwrap(), external);
    }

    #[test]
    fn retry_after_partial_publication_keeps_the_successful_rename() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        fs::write(path.join("Alt.yml"), "matches: []\n").unwrap();
        let mut library = library_at(path);
        library.folders[0].name = "Neu".into();
        library.folders.push(Folder {
            id: "created".into(),
            name: "Ziel".into(),
            extra: Map::new(),
            source: None,
        });

        let writes = stage_folders(path, &library).unwrap();
        let external = "# appeared after staging\nmatches: []\n";
        fs::write(path.join("Ziel.yml"), external).unwrap();
        let mut result = apply_folder_changes(path, writes, &[]);
        assert!(result.error.is_some());
        assert_eq!(result.saved.len(), 1);
        library.folders[0].source = Some(result.saved.remove(0).1);

        let result = save_folders(path, &library, &[]).unwrap();
        assert!(result.error.is_none());
        assert_eq!(result.saved.len(), 1);
        assert_eq!(result.saved[0].1.file_name, "Ziel 2.yml");
        assert!(!path.join("Alt.yml").exists());
        assert!(path.join("Neu.yml").exists());
        assert_eq!(fs::read_to_string(path.join("Ziel.yml")).unwrap(), external);
    }

    #[test]
    fn saving_preserves_unreadable_and_unloaded_yaml_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let broken = "matches: [";
        fs::write(path.join("Defekt.yml"), broken).unwrap();
        fs::write(path.join("Nicht-UTF8.yaml"), [0xff]).unwrap();
        fs::write(
            path.join("Mails.yaml"),
            "matches:\n- trigger: ':h'\n  replace: Hallo\n",
        )
        .unwrap();
        let mut library = library_at(path);
        assert_eq!(library.folders.len(), 1);
        fs::write(path.join("Später.yml"), "# after load\nmatches: []\n").unwrap();

        library.snippets[0].text = "Guten Tag".into();
        let saved = save_folders(path, &library, &[]).unwrap();
        assert!(saved.error.is_none());
        assert_eq!(saved.saved.len(), 1);
        assert_eq!(saved.saved[0].1.file_name, "Mails.yaml");
        assert_eq!(fs::read_to_string(path.join("Defekt.yml")).unwrap(), broken);
        assert_eq!(fs::read(path.join("Nicht-UTF8.yaml")).unwrap(), [0xff]);
        assert_eq!(
            fs::read_to_string(path.join("Später.yml")).unwrap(),
            "# after load\nmatches: []\n"
        );
        assert_eq!(library_at(path).snippets[0].text, "Guten Tag");
    }

    #[test]
    fn explicit_rename_and_delete_use_the_actual_file_without_clobbering() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let broken = "matches: [";
        fs::write(path.join("Defekt.yml"), broken).unwrap();
        fs::write(path.join("Alt.yaml"), "matches: []\n").unwrap();
        fs::write(
            path.join("Behalten.yml"),
            "# keep formatting\nmatches: []\n",
        )
        .unwrap();
        let mut library = library_at(path);
        let renamed = library
            .folders
            .iter_mut()
            .find(|f| f.name == "Alt")
            .unwrap();
        renamed.name = "defekt".into();

        let result = save_folders(path, &library, &[]).unwrap();
        assert!(result.error.is_none());
        assert_eq!(result.saved.len(), 1);
        assert_eq!(result.saved[0].1.file_name, "defekt 2.yml");
        assert!(!path.join("Alt.yaml").exists());
        assert_eq!(fs::read_to_string(path.join("Defekt.yml")).unwrap(), broken);
        assert_eq!(
            fs::read_to_string(path.join("Behalten.yml")).unwrap(),
            "# keep formatting\nmatches: []\n"
        );

        let index = library
            .folders
            .iter()
            .position(|f| f.name == "defekt")
            .unwrap();
        let mut deleted = library.folders.remove(index);
        deleted.source = Some(result.saved[0].1.clone());
        assert_eq!(
            save_folders(path, &library, &[deleted])
                .unwrap()
                .deleted
                .len(),
            1
        );
        assert!(!path.join("defekt 2.yml").exists());
        assert!(path.join("Defekt.yml").exists());
    }

    #[test]
    fn an_external_change_blocks_an_update_or_deletion_of_that_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        fs::write(path.join("Mails.yml"), "matches: []\n").unwrap();
        let mut library = library_at(path);
        let before = library.folders[0].clone();
        let outside_edit = "# edited externally\nmatches: []\n";
        fs::write(path.join("Mails.yml"), outside_edit).unwrap();

        library.folders[0].name = "Anderer Name".into();
        assert!(save_folders(path, &library, &[]).is_err());
        assert!(!path.join("Anderer Name.yml").exists());
        library.folders.clear();
        assert!(save_folders(path, &library, &[before]).is_err());
        assert_eq!(
            fs::read_to_string(path.join("Mails.yml")).unwrap(),
            outside_edit
        );
    }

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

    #[test]
    fn package_names() {
        assert_eq!(
            import_name(Path::new("/x/greek-letters-improved/package.yml")),
            "greek-letters-improved"
        );
        assert_eq!(import_name(Path::new("/x/Mails.yml")), "Mails");
    }

    #[test]
    fn profile_is_not_a_folder() {
        // match_files decides what is shown, saved over, deleted and copied
        // to the shared folder; the profile must never be part of that.
        let dir = std::env::temp_dir().join(format!("pasta-profile-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for name in [PROFILE_FILE, "Mails.yml", "_import.yml", "notes.txt"] {
            fs::write(dir.join(name), "matches: []\n").unwrap();
        }
        let names: Vec<String> = match_files(&dir)
            .unwrap()
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(names, vec!["Mails.yml".to_string()]);
    }

    #[test]
    fn shared_subfolders() {
        let dir = std::env::temp_dir().join(format!("pasta-shared-test-{}", std::process::id()));
        for sub in ["Sekretariat/Eltern", ".snapshot", "@eaDir", "_intern"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        for file in [
            "Allgemein.yml",
            "Sekretariat/Mails.yml",
            "Sekretariat/_import.yml",
            "Sekretariat/Eltern/Briefe.yaml",
            ".snapshot/Alt.yml",
            "@eaDir/Index.yml",
            "_intern/Notizen.yml",
        ] {
            fs::write(dir.join(file), "matches: []\n").unwrap();
        }
        let folders: Vec<String> = shared_files(&dir)
            .unwrap()
            .into_iter()
            .map(|(_, folder)| folder)
            .collect();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            folders,
            vec![
                "Allgemein",
                "Sekretariat/Mails",
                "Sekretariat/Eltern/Briefe",
                "_intern/Notizen",
            ]
        );
        assert!(shared_files(&dir).is_err());
    }
    #[test]
    fn old_placeholders_become_one_variable_each() {
        let (text, vars) = convert_old_text("{datum} {Datum} {DATUM} {uhrzeit}");
        assert_eq!(text, "{{datum}} {{datum}} {{datum}} {{uhrzeit}}");
        assert_eq!(vars.len(), 2);
        assert_eq!(vars[0]["name"], "datum");
        assert_eq!(vars[0]["params"]["format"], "%d.%m.%Y");
        assert_eq!(vars[1]["params"]["format"], "%H:%M");
    }

    #[test]
    fn all_old_date_placeholders_are_known() {
        let (text, vars) = convert_old_text("{datum-lang} {wochentag} {jahr}");
        assert_eq!(text, "{{datum_lang}} {{wochentag}} {{jahr}}");
        let names: Vec<_> = vars.iter().map(|v| v["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["datum_lang", "wochentag", "jahr"]);
        assert!(vars.iter().all(|v| v["params"]["locale"] == "de-DE"));
    }

    #[test]
    fn old_free_placeholders_become_input_fields() {
        let (text, vars) = convert_old_text("{ Straße und Nr. } {Name}");
        assert_eq!(text, "[[Straße_und_Nr_]] [[Name]]");
        assert!(vars.is_empty());
    }

    #[test]
    fn braces_that_are_no_placeholder_stay() {
        for text in ["{}", "a { b", "{zeile\numbruch}", "Preis: 5 }", "", "ohne"] {
            assert_eq!(
                convert_old_text(text),
                (text.to_string(), vec![]),
                "{text:?}"
            );
        }
    }

    #[test]
    fn old_text_with_emoji_and_umlauts_around_placeholders() {
        let (text, _) = convert_old_text("🍝 {datum} – Grüße {Ihr Name}!");
        assert_eq!(text, "🍝 {{datum}} – Grüße [[Ihr_Name]]!");
    }

    #[test]
    fn file_names_replace_characters_windows_forbids() {
        assert_eq!(file_name(r#"a\b:c*d?e"f<g>h|i"#), "a-b-c-d-e-f-g-h-i.yml");
        assert_eq!(file_name("Zeile\tTab"), "Zeile-Tab.yml");
        assert_eq!(file_name("  Elternbriefe  "), "Elternbriefe.yml");
        assert_eq!(file_name(".versteckt"), "versteckt.yml");
        assert_eq!(file_name("._. "), "Ordner.yml");
        assert_eq!(file_name("Grüße & Co."), "Grüße & Co..yml");
        assert_eq!(file_name("Sekretariat/Mails"), "Sekretariat-Mails.yml");
    }

    #[test]
    fn file_names_avoid_windows_device_names() {
        for name in ["CON", "nul", "Aux", "PRN", "COM1", "lpt1"] {
            let file = file_name(name);
            assert!(!file.eq_ignore_ascii_case(&format!("{name}.yml")), "{file}");
        }
        assert_eq!(file_name("Con"), "Con Ordner.yml");
        assert_eq!(file_name("nul.alt"), "nul.alt Ordner.yml");
        // Only the exact device names.
        assert_eq!(file_name("Console"), "Console.yml");
        assert_eq!(file_name("COM10"), "COM10.yml");
        assert_eq!(file_name("Auxiliar"), "Auxiliar.yml");
    }

    #[test]
    fn reserved_names_get_a_number_regardless_of_case() {
        let mut reserved = HashSet::new();
        assert_eq!(reserve_name("Mails", &mut reserved), "Mails.yml");
        assert_eq!(reserve_name("mails", &mut reserved), "mails 2.yml");
        assert_eq!(reserve_name("MAILS", &mut reserved), "MAILS 3.yml");
        assert_eq!(reserve_name("Eltern", &mut reserved), "Eltern.yml");
        // Different names that end up as the same file name collide too.
        assert_eq!(reserve_name("A/B", &mut reserved), "A-B.yml");
        assert_eq!(reserve_name("A:B", &mut reserved), "A-B 2.yml");
    }

    #[test]
    fn a_numbered_name_that_is_already_taken_is_skipped() {
        let mut reserved: HashSet<String> = ["x.yml", "x 2.yml"].map(String::from).into();
        assert_eq!(reserve_name("x", &mut reserved), "x 3.yml");
    }

    #[test]
    fn package_names_also_for_yaml_and_without_a_parent() {
        assert_eq!(import_name(Path::new("/x/emoji/package.yaml")), "emoji");
        assert_eq!(import_name(Path::new("package.yml")), "package");
        assert_eq!(import_name(Path::new("/x/y/Package.yml")), "Package");
        assert_eq!(import_name(Path::new("/x/base.yaml")), "base");
    }

    #[test]
    fn match_files_are_sorted_and_only_yaml() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["b.yaml", "a.yml", "c.YML", "d.yml.bak", "e.json", "ohne"] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        fs::create_dir(dir.path().join("ordner.yml")).unwrap();
        let names: Vec<_> = match_files(dir.path())
            .unwrap()
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["a.yml", "b.yaml"]);
    }

    #[test]
    fn shared_folders_are_read_four_levels_deep() {
        let dir = tempfile::tempdir().unwrap();
        let mut path = dir.path().to_path_buf();
        for level in ["1", "2", "3", "4", "5"] {
            path.push(level);
            fs::create_dir(&path).unwrap();
            fs::write(path.join(format!("Ebene{level}.yml")), "matches: []\n").unwrap();
        }
        let folders: Vec<String> = shared_files(dir.path())
            .unwrap()
            .into_iter()
            .map(|(_, folder)| folder)
            .collect();
        assert_eq!(
            folders,
            ["1/Ebene1", "1/2/Ebene2", "1/2/3/Ebene3", "1/2/3/4/Ebene4"]
        );
    }

    #[test]
    fn shared_folders_skip_recycle_bins_and_the_profile() {
        let dir = tempfile::tempdir().unwrap();
        for sub in ["#recycle", "Team"] {
            fs::create_dir(dir.path().join(sub)).unwrap();
        }
        for file in [
            "#recycle/Weg.yml",
            "Team/pasta-profil.yml",
            "Team/Mails.yml",
            "pasta-profil.yml",
        ] {
            fs::write(dir.path().join(file), "matches: []\n").unwrap();
        }
        let shared = shared_files(dir.path()).unwrap();
        let folders: Vec<_> = shared.iter().map(|(_, f)| f.as_str()).collect();
        assert_eq!(folders, ["Team/Mails"]);
        assert_eq!(shared[0].0, dir.path().join("Team/Mails.yml"));
    }

    #[test]
    fn an_empty_shared_folder_has_no_files() {
        let dir = tempfile::tempdir().unwrap();
        assert!(shared_files(dir.path()).unwrap().is_empty());
    }

    #[test]
    fn loading_folders_reads_snippets_and_skips_broken_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("A.yml"),
            "matches:\n- trigger: ':a'\n  replace: A\n",
        )
        .unwrap();
        fs::write(dir.path().join("B.yml"), "matches: [kaputt\n").unwrap();
        fs::write(dir.path().join(PROFILE_FILE), "global_vars: []\n").unwrap();
        let (folders, snippets) = load_folders(dir.path()).unwrap();
        let names: Vec<_> = folders.iter().map(|f| f.name.as_str()).collect();
        // The broken file is left out (and left alone when saving, see
        // saving_preserves_unreadable_and_unloaded_yaml_files).
        assert_eq!(names, ["A"]);
        assert_eq!(folders[0].id, "A.yml");
        assert!(folders[0].source.is_some());
        assert_eq!(snippets.len(), 1);
        assert_eq!(snippets[0].folder, "A.yml");
        assert_eq!(snippets[0].trigger, ":a");
    }
}
