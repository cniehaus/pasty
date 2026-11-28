//! Usage statistics: how often each snippet was used and how many
//! characters that saved. Kept locally in `stats.json`, grouped by day, so
//! it stays small and can be filtered by period. Can be switched off in the
//! settings.

use std::{collections::BTreeMap, fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const STATS_FILE: &str = "stats.json";

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Usage {
    pub title: String,
    pub folder: String,
    pub count: u32,
    /// Characters inserted minus characters typed (the trigger).
    pub chars: u64,
}

/// Day ("2026-11-28", local time) → snippet key → usage.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Stats {
    days: BTreeMap<String, BTreeMap<String, Usage>>,
}

#[derive(Debug, Serialize)]
pub struct Entry {
    key: String,
    #[serde(flatten)]
    usage: Usage,
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(STATS_FILE))
}

fn load(app: &AppHandle) -> Stats {
    path(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// Counts one use. `day` comes from the frontend, which knows the local
/// date; `key` identifies the snippet (folder and trigger or title).
#[tauri::command]
pub fn record_use(
    app: AppHandle,
    day: String,
    key: String,
    title: String,
    folder: String,
    chars: u64,
) -> Result<(), String> {
    if !crate::snippets::load_settings(&app).stats_enabled {
        return Ok(());
    }
    let mut stats = load(&app);
    let usage = stats.days.entry(day).or_default().entry(key).or_default();
    usage.title = title;
    usage.folder = folder;
    usage.count += 1;
    usage.chars += chars;
    let json = serde_json::to_string(&stats).map_err(|e| e.to_string())?;
    fs::write(path(&app)?, json).map_err(|e| e.to_string())
}

/// Totals per snippet from `since` (a day, inclusive; none = all), most
/// used first.
#[tauri::command]
pub fn get_stats(app: AppHandle, since: Option<String>) -> Vec<Entry> {
    let stats = load(&app);
    let mut totals: BTreeMap<String, Usage> = BTreeMap::new();
    let days = stats
        .days
        .iter()
        .filter(|(day, _)| since.as_ref().is_none_or(|s| *day >= s));
    for (_, entries) in days {
        for (key, usage) in entries {
            let total = totals.entry(key.clone()).or_default();
            // The latest title and folder win (days are sorted).
            total.title = usage.title.clone();
            total.folder = usage.folder.clone();
            total.count += usage.count;
            total.chars += usage.chars;
        }
    }
    let mut list: Vec<Entry> = totals
        .into_iter()
        .map(|(key, usage)| Entry { key, usage })
        .collect();
    list.sort_by(|a, b| {
        b.usage
            .count
            .cmp(&a.usage.count)
            .then(b.usage.chars.cmp(&a.usage.chars))
    });
    list
}

#[tauri::command]
pub fn clear_stats(app: AppHandle) -> Result<(), String> {
    match fs::remove_file(path(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}
