//! Clipboard history: everything copied (texts and images, also screenshots
//! from Pasta) is kept for a while, so it can be pasted again from the
//! picker window.
//!
//! - A background thread checks a change counter of the system clipboard
//!   twice a second (macOS `changeCount`, Windows `GetClipboardSequenceNumber`)
//!   and only reads the content when it changed.
//! - Content that password managers mark as confidential is skipped
//!   (macOS `org.nspasteboard.ConcealedType`, Windows
//!   `ExcludeClipboardContentFromMonitorProcessing`), as is what Pasta puts
//!   on the clipboard itself to insert a snippet.
//! - Entries live on disk (`history/` in the app data directory: texts in
//!   `history.json`, images as PNG files) and are removed after the
//!   configured number of days or beyond the maximum count; pinned ones stay.

use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const DIR: &str = "history";
const INDEX_FILE: &str = "history.json";
const INDEX_TEMP_FILE: &str = "history.json.tmp";
/// Image files are served to the picker as `pasta://…/history-<id>.png`.
pub const IMAGE_PREFIX: &str = "history-";
const POLL: Duration = Duration::from_millis(500);
const CLEANUP_INTERVAL: Duration = Duration::from_secs(60);
/// Larger images (e.g. whole 5K screens as raw pixels) are not kept.
const MAX_IMAGE_PIXELS: usize = 40_000_000;
/// Sent to the picker after the history changed.
const CHANGED_EVENT: &str = "history-changed";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    Image,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: u64,
    pub kind: Kind,
    /// The text (kind text).
    #[serde(default)]
    pub text: String,
    /// Size of the image (kind image); the file is `history-<id>.png`.
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    /// When it was copied (last time), ms since 1970.
    pub time: i64,
    #[serde(default)]
    pub pinned: bool,
    /// Recognises the same image copied again.
    #[serde(default)]
    hash: u64,
}

#[derive(Default)]
pub struct HistoryState {
    entries: Mutex<Vec<Entry>>,
}

pub use platform::change_count as clipboard_revision;

/// Ignore only Pasta's restore, so a newer user copy still gets recorded.
static IGNORED_REVISION: Mutex<Option<isize>> = Mutex::new(None);

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn ignore_revision(revision: isize) {
    *IGNORED_REVISION.lock().unwrap() = Some(revision);
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn image_file(id: u64) -> String {
    format!("{IMAGE_PREFIX}{id}.png")
}

fn write_index(dir: &Path, entries: &[Entry]) -> Result<(), String> {
    let json = serde_json::to_vec(entries).map_err(|e| e.to_string())?;
    let temp = dir.join(INDEX_TEMP_FILE);
    fs::write(&temp, json).map_err(|e| e.to_string())?;
    fs::rename(&temp, dir.join(INDEX_FILE)).map_err(|e| e.to_string())
}

fn save(app: &AppHandle, entries: &mut Vec<Entry>) {
    if let Err(e) = prune_and_save(app, entries, true) {
        log::error!("history not saved: {e}");
    }
    let _ = app.emit(CHANGED_EVENT, ());
}

/// Applies the age and count limits in newest-first order.
fn prune(entries: &mut Vec<Entry>, oldest: i64, max: usize, dir: &Path) {
    let mut kept_unpinned = 0;
    entries.retain(|e| {
        if e.pinned {
            return true;
        }
        if e.time >= oldest && kept_unpinned < max {
            kept_unpinned += 1;
            return true;
        }
        if e.kind == Kind::Image
            && let Err(e) = fs::remove_file(dir.join(image_file(e.id)))
            && e.kind() != std::io::ErrorKind::NotFound
        {
            // Keep the index entry so a later cleanup can retry the deletion.
            log::warn!("expired history image not removed: {e}");
            return true;
        }
        false
    });
}

fn prune_and_save(
    app: &AppHandle,
    entries: &mut Vec<Entry>,
    save_unchanged: bool,
) -> Result<bool, String> {
    let settings = crate::settings::load(app);
    let oldest = now() - i64::from(settings.history_days) * 24 * 60 * 60 * 1000;
    prune_index(
        &dir(app)?,
        entries,
        oldest,
        settings.history_max as usize,
        save_unchanged,
    )
}

fn prune_index(
    dir: &Path,
    entries: &mut Vec<Entry>,
    oldest: i64,
    max: usize,
    save_unchanged: bool,
) -> Result<bool, String> {
    let mut retained = entries.clone();
    prune(&mut retained, oldest, max, dir);
    let changed = retained.len() != entries.len();
    if changed || save_unchanged {
        write_index(dir, &retained)?;
        *entries = retained;
    }
    Ok(changed)
}

/// Reapplies retention, including when clipboard monitoring is disabled.
pub fn cleanup(app: &AppHandle) {
    let state = app.state::<HistoryState>();
    let result = prune_and_save(app, &mut state.entries.lock().unwrap(), false);
    match result {
        Ok(true) => {
            let _ = app.emit(CHANGED_EVENT, ());
        }
        Ok(false) => {}
        Err(e) => log::error!("history cleanup not saved: {e}"),
    }
}

/// Loads the saved history and starts watching the clipboard.
pub fn start(app: &AppHandle) {
    let entries: Vec<Entry> = dir(app)
        .ok()
        .and_then(|d| fs::read_to_string(d.join(INDEX_FILE)).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    *app.state::<HistoryState>().entries.lock().unwrap() = entries;
    cleanup(app);

    let app = app.clone();
    thread::Builder::new()
        .name("pasta-history".into())
        .spawn(move || watch(app))
        .expect("history thread");
}

fn watch(app: AppHandle) {
    let mut last = platform::change_count();
    let mut last_cleanup = Instant::now();
    loop {
        thread::sleep(POLL);
        if last_cleanup.elapsed() >= CLEANUP_INTERVAL {
            cleanup(&app);
            last_cleanup = Instant::now();
        }
        let count = platform::change_count();
        if count == last {
            continue;
        }
        last = count;
        if *IGNORED_REVISION.lock().unwrap() == Some(count) || platform::is_concealed() {
            continue;
        }
        let settings = crate::settings::load(&app);
        if !settings.history_enabled {
            continue;
        }
        // Copied in an excluded app (the one in front when it changed).
        if !settings.history_excluded.is_empty()
            && let Some(source) = crate::apps::frontmost()
            && settings.history_excluded.iter().any(|a| a.id == source.id)
        {
            log::debug!("history: copy in excluded app {}", source.name);
            continue;
        }
        record(&app, count);
    }
}

/// Reads the clipboard and adds it to the history.
fn record(app: &AppHandle, revision: isize) {
    let Ok(mut clipboard) = arboard::Clipboard::new() else {
        return;
    };
    if let Ok(text) = clipboard.get_text()
        && !text.trim().is_empty()
    {
        if clipboard_revision() == revision {
            add(app, new_entry(Kind::Text, text), None);
        }
    } else if let Ok(image) = clipboard.get_image()
        && image.width * image.height <= MAX_IMAGE_PIXELS
        && let Some(rgba) =
            image::RgbaImage::from_raw(image.width as u32, image.height as u32, image.bytes.into())
        && clipboard_revision() == revision
    {
        add_image(app, rgba);
    }
}

/// Adds a new capture to the history, as if it had been copied (unless the
/// history is switched off).
pub fn add_capture(app: &AppHandle, image: &image::RgbaImage) {
    if crate::settings::load(app).history_enabled {
        add_image(app, image.clone());
    }
}

fn new_entry(kind: Kind, text: String) -> Entry {
    Entry {
        id: now() as u64,
        kind,
        text,
        width: 0,
        height: 0,
        time: now(),
        pinned: false,
        hash: 0,
    }
}

fn add_image(app: &AppHandle, image: image::RgbaImage) {
    let mut entry = new_entry(Kind::Image, String::new());
    let mut hasher = DefaultHasher::new();
    // Same hash as the clipboard bytes of the same image.
    image.as_raw().as_slice().hash(&mut hasher);
    entry.hash = hasher.finish();
    entry.width = image.width();
    entry.height = image.height();
    add(app, entry, Some(image));
}

/// Adds an entry, or moves the same content copied before to the top
/// (keeping its pin and image file).
fn add(app: &AppHandle, entry: Entry, image: Option<image::RgbaImage>) {
    let state = app.state::<HistoryState>();
    let mut entries = state.entries.lock().unwrap();
    if let Some(i) = entries.iter().position(|e| {
        e.kind == entry.kind
            && match e.kind {
                Kind::Text => e.text == entry.text,
                Kind::Image => e.hash == entry.hash,
            }
    }) {
        let mut existing = entries.remove(i);
        existing.time = entry.time;
        entries.insert(0, existing);
    } else {
        if let Some(image) = image {
            let path = match dir(app) {
                Ok(d) => d.join(image_file(entry.id)),
                Err(_) => return,
            };
            if let Err(e) = image.save_with_format(&path, image::ImageFormat::Png) {
                log::error!("history image not saved: {e}");
                return;
            }
        }
        entries.insert(0, entry);
    }
    log::debug!("history: {:?} entry recorded", entries[0].kind);
    save(app, &mut entries);
}

/// PNG of an image entry, for the `pasta://` protocol.
pub fn image_bytes(app: &AppHandle, file: &str) -> Option<Vec<u8>> {
    // Only plain file names: "history-123.png".
    if file.contains(['/', '\\']) || !file.starts_with(IMAGE_PREFIX) {
        return None;
    }
    fs::read(dir(app).ok()?.join(file)).ok()
}

/// What to put on the clipboard to paste an entry.
pub fn content(app: &AppHandle, id: u64) -> Option<crate::paste::Content> {
    let entry = app
        .state::<HistoryState>()
        .entries
        .lock()
        .unwrap()
        .iter()
        .find(|e| e.id == id)
        .cloned()?;
    match entry.kind {
        Kind::Text => Some(crate::paste::Content::Text(entry.text)),
        Kind::Image => {
            let image = image::open(dir(app).ok()?.join(image_file(id)))
                .ok()?
                .to_rgba8();
            Some(crate::paste::Content::Image {
                width: image.width() as usize,
                height: image.height() as usize,
                bytes: image.into_raw(),
            })
        }
    }
}

/// Opens an image entry in the editor, to annotate it.
#[tauri::command]
pub async fn history_open_editor(app: AppHandle, id: u64) -> Result<(), String> {
    let Some(crate::paste::Content::Image {
        width,
        height,
        bytes,
    }) = content(&app, id)
    else {
        return Err("Der Eintrag ist kein Bild.".into());
    };
    let image = image::RgbaImage::from_raw(width as u32, height as u32, bytes)
        .ok_or("Das Bild konnte nicht gelesen werden.")?;
    crate::editor::open(&app, &image)
}

#[tauri::command]
pub fn history_list(app: AppHandle) -> Vec<Entry> {
    app.state::<HistoryState>().entries.lock().unwrap().clone()
}

#[tauri::command]
pub fn history_pin(app: AppHandle, id: u64, pinned: bool) {
    let state = app.state::<HistoryState>();
    let mut entries = state.entries.lock().unwrap();
    if let Some(e) = entries.iter_mut().find(|e| e.id == id) {
        e.pinned = pinned;
    }
    save(&app, &mut entries);
}

#[tauri::command]
pub fn history_delete(app: AppHandle, id: u64) {
    let state = app.state::<HistoryState>();
    let mut entries = state.entries.lock().unwrap();
    if let Some(i) = entries.iter().position(|e| e.id == id) {
        let e = entries.remove(i);
        if e.kind == Kind::Image
            && let Ok(d) = dir(&app)
        {
            let _ = fs::remove_file(d.join(image_file(e.id)));
        }
    }
    save(&app, &mut entries);
}

/// Deletes all entries that aren't pinned.
#[tauri::command]
pub fn history_clear(app: AppHandle) {
    let state = app.state::<HistoryState>();
    let mut entries = state.entries.lock().unwrap();
    let dir = dir(&app).ok();
    entries.retain(|e| {
        if !e.pinned
            && e.kind == Kind::Image
            && let Some(dir) = &dir
        {
            let _ = fs::remove_file(dir.join(image_file(e.id)));
        }
        e.pinned
    });
    save(&app, &mut entries);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_updates_the_saved_index_and_removes_expired_images() {
        let dir =
            std::env::temp_dir().join(format!("pasta-history-{}-{}", std::process::id(), now()));
        fs::create_dir(&dir).unwrap();
        let entry = |id, time, kind, pinned| Entry {
            id,
            time,
            pinned,
            ..new_entry(kind, format!("entry {id}"))
        };
        let mut entries = vec![
            entry(1, 200, Kind::Text, false),
            entry(2, 150, Kind::Text, false),
            entry(3, 80, Kind::Text, false),
            entry(4, 70, Kind::Image, false),
            entry(5, 60, Kind::Image, true),
        ];
        write_index(&dir, &entries).unwrap();
        for id in [4, 5] {
            fs::write(dir.join(image_file(id)), b"image").unwrap();
        }

        assert!(prune_index(&dir, &mut entries, 100, 1, false).unwrap());
        assert_eq!(entries.iter().map(|e| e.id).collect::<Vec<_>>(), [1, 5]);
        let saved: Vec<Entry> =
            serde_json::from_slice(&fs::read(dir.join(INDEX_FILE)).unwrap()).unwrap();
        assert_eq!(saved.iter().map(|e| e.id).collect::<Vec<_>>(), [1, 5]);
        assert!(!dir.join(image_file(4)).exists());
        assert!(dir.join(image_file(5)).exists());
        assert!(!prune_index(&dir, &mut entries, 100, 1, false).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shortening_retention_reapplies_the_cutoff_without_any_new_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let mut entries: Vec<_> = [(1, 200, false), (2, 150, false), (3, 10, true)]
            .into_iter()
            .map(|(id, time, pinned)| Entry {
                id,
                time,
                pinned,
                ..new_entry(Kind::Image, String::new())
            })
            .collect();
        write_index(path, &entries).unwrap();
        for id in 1..=3 {
            fs::write(path.join(image_file(id)), b"image").unwrap();
        }

        assert!(!prune_index(path, &mut entries, 150, 200, false).unwrap());
        assert!(prune_index(path, &mut entries, 151, 200, false).unwrap());
        assert_eq!(entries.iter().map(|e| e.id).collect::<Vec<_>>(), [1, 3]);
        assert!(path.join(image_file(1)).exists());
        assert!(!path.join(image_file(2)).exists());
        assert!(path.join(image_file(3)).exists());
    }

    #[test]
    fn failed_image_removal_leaves_an_entry_for_the_next_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let mut entries = vec![Entry {
            id: 1,
            time: 0,
            ..new_entry(Kind::Image, String::new())
        }];
        write_index(path, &entries).unwrap();
        let image = path.join(image_file(1));
        fs::create_dir(&image).unwrap();
        assert!(!prune_index(path, &mut entries, 1, 200, false).unwrap());
        assert_eq!(entries.len(), 1);
        fs::remove_dir(&image).unwrap();
        assert!(prune_index(path, &mut entries, 1, 200, false).unwrap());
        assert!(entries.is_empty());
        assert_eq!(fs::read_to_string(path.join(INDEX_FILE)).unwrap(), "[]");
    }
}

// ---------------------------------------------------------------- macOS ---

#[cfg(target_os = "macos")]
mod platform {
    use objc2_app_kit::NSPasteboard;

    /// Types password managers and similar tools set on secret content
    /// (see nspasteboard.org).
    const SECRET_TYPES: [&str; 3] = [
        "org.nspasteboard.ConcealedType",
        "org.nspasteboard.TransientType",
        "org.nspasteboard.AutoGeneratedType",
    ];

    pub fn change_count() -> isize {
        NSPasteboard::generalPasteboard().changeCount()
    }

    pub fn is_concealed() -> bool {
        let Some(types) = NSPasteboard::generalPasteboard().types() else {
            return false;
        };
        types
            .iter()
            .any(|t| SECRET_TYPES.contains(&t.to_string().as_str()))
    }
}

// -------------------------------------------------------------- Windows ---

#[cfg(target_os = "windows")]
mod platform {
    use windows_sys::Win32::System::DataExchange::{
        GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
    };

    pub fn change_count() -> isize {
        unsafe { GetClipboardSequenceNumber() as isize }
    }

    fn format(name: &str) -> u32 {
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
    }

    /// Formats Windows' own clipboard history respects for secret content
    /// (password managers set them).
    pub fn is_concealed() -> bool {
        [
            "ExcludeClipboardContentFromMonitorProcessing",
            "Clipboard Viewer Ignore",
        ]
        .iter()
        .any(|name| unsafe { IsClipboardFormatAvailable(format(name)) != 0 })
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    pub fn change_count() -> isize {
        0
    }
    pub fn is_concealed() -> bool {
        false
    }
}
