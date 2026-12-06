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
    if !crate::settings::load(&app).stats_enabled {
        return Ok(());
    }
    let mut stats = load(&app);
    stats.record(day, key, title, folder, chars);
    let json = serde_json::to_string(&stats).map_err(|e| e.to_string())?;
    fs::write(path(&app)?, json).map_err(|e| e.to_string())
}

/// Totals per snippet from `since` (a day, inclusive; none = all), most
/// used first.
#[tauri::command]
pub fn get_stats(app: AppHandle, since: Option<String>) -> Vec<Entry> {
    load(&app).totals(since.as_deref())
}

impl Stats {
    fn record(&mut self, day: String, key: String, title: String, folder: String, chars: u64) {
        let usage = self.days.entry(day).or_default().entry(key).or_default();
        usage.title = title;
        usage.folder = folder;
        usage.count += 1;
        usage.chars += chars;
    }

    /// Totals per snippet from `since` (a day, inclusive; none = all), most
    /// used first.
    fn totals(&self, since: Option<&str>) -> Vec<Entry> {
        let stats = self;
        let mut totals: BTreeMap<String, Usage> = BTreeMap::new();
        let days = stats
            .days
            .iter()
            .filter(|(day, _)| since.is_none_or(|s| day.as_str() >= s));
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
}

#[tauri::command]
pub fn clear_stats(app: AppHandle) -> Result<(), String> {
    match fs::remove_file(path(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats(uses: &[(&str, &str, &str, u64)]) -> Stats {
        let mut stats = Stats::default();
        for (day, key, title, chars) in uses {
            stats.record(
                (*day).into(),
                (*key).into(),
                (*title).into(),
                "Ordner".into(),
                *chars,
            );
        }
        stats
    }

    fn summary(list: &[Entry]) -> Vec<(&str, u32, u64)> {
        list.iter()
            .map(|e| (e.key.as_str(), e.usage.count, e.usage.chars))
            .collect()
    }

    #[test]
    fn recording_counts_uses_and_saved_characters_per_day() {
        let s = stats(&[
            ("2026-12-01", "A/@@gr", "Gruß", 10),
            ("2026-12-01", "A/@@gr", "Gruß", 5),
            ("2026-12-02", "A/@@gr", "Gruß", 7),
        ]);
        let day = &s.days["2026-12-01"]["A/@@gr"];
        assert_eq!((day.count, day.chars), (2, 15));
        assert_eq!(s.days["2026-12-02"]["A/@@gr"].count, 1);
    }

    #[test]
    fn no_statistics_give_an_empty_list() {
        assert!(Stats::default().totals(None).is_empty());
        assert!(Stats::default().totals(Some("2026-01-01")).is_empty());
    }

    #[test]
    fn totals_add_up_all_days_without_a_start() {
        let s = stats(&[
            ("2026-11-30", "a", "A", 3),
            ("2026-12-01", "a", "A", 4),
            ("2026-12-01", "b", "B", 100),
        ]);
        assert_eq!(summary(&s.totals(None)), [("a", 2, 7), ("b", 1, 100)]);
    }

    #[test]
    fn the_start_day_is_included_and_earlier_days_are_not() {
        let s = stats(&[
            ("2026-11-30", "a", "A", 1),
            ("2026-12-01", "a", "A", 2),
            ("2026-12-02", "a", "A", 4),
        ]);
        assert_eq!(summary(&s.totals(Some("2026-12-01"))), [("a", 2, 6)]);
        assert!(s.totals(Some("2026-12-03")).is_empty());
    }

    #[test]
    fn most_used_first_then_most_characters_saved() {
        let s = stats(&[
            ("2026-12-01", "few", "", 1000),
            ("2026-12-01", "many", "", 1),
            ("2026-12-01", "many", "", 1),
            ("2026-12-01", "short", "", 1),
            ("2026-12-01", "long", "", 50),
        ]);
        let keys: Vec<_> = s.totals(None).into_iter().map(|e| e.key).collect();
        assert_eq!(keys, ["many", "few", "long", "short"]);
    }

    #[test]
    fn the_latest_title_and_folder_win() {
        let mut s = Stats::default();
        s.record(
            "2026-12-01".into(),
            "k".into(),
            "Alt".into(),
            "Ordner A".into(),
            1,
        );
        s.record(
            "2026-12-02".into(),
            "k".into(),
            "Neu".into(),
            "Ordner B".into(),
            1,
        );
        let list = s.totals(None);
        assert_eq!(list[0].usage.title, "Neu");
        assert_eq!(list[0].usage.folder, "Ordner B");
    }

    #[test]
    fn the_saved_file_format_round_trips() {
        let s = stats(&[("2026-12-01", "a", "A", 3)]);
        let json = serde_json::to_string(&s).unwrap();
        let back: Stats = serde_json::from_str(&json).unwrap();
        assert_eq!(summary(&back.totals(None)), [("a", 1, 3)]);
        // The frontend gets the usage flattened next to the key.
        let entry = serde_json::to_value(&back.totals(None)[0]).unwrap();
        assert_eq!(entry["key"], "a");
        assert_eq!(entry["count"], 1);
        assert_eq!(entry["title"], "A");
    }
}
