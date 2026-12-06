//! Global shortcuts, configurable in the settings.
//!
//! Shortcuts are stored as accelerator strings, e.g. "CmdOrCtrl+Shift+2"
//! (CmdOrCtrl = Cmd on macOS, Ctrl on Windows); an empty string switches a
//! shortcut off. If another app already owns a shortcut, Pasta says so once
//! instead of at every start.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::{notice, settings};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Capture,
    FullScreen,
    LastRegion,
    Picker,
    History,
    Emoji,
}

impl Action {
    pub const ALL: [Action; 6] = [
        Action::Capture,
        Action::FullScreen,
        Action::LastRegion,
        Action::Picker,
        Action::History,
        Action::Emoji,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Action::Capture => "Bereich aufnehmen",
            Action::FullScreen => "Ganzen Bildschirm aufnehmen",
            Action::LastRegion => "Letzten Bereich erneut aufnehmen",
            Action::Picker => "Baustein einfügen",
            Action::History => "Zwischenablage-Verlauf",
            Action::Emoji => "Emoji einfügen",
        }
    }

    pub fn run(self, app: &AppHandle) {
        match self {
            Action::Capture => crate::overlay::start(app),
            Action::FullScreen => crate::overlay::capture_full_screen(app),
            Action::LastRegion => crate::overlay::capture_last_region(app),
            Action::Picker => crate::picker::show(app),
            Action::History => crate::picker::show_history(app),
            Action::Emoji => crate::picker::show_emoji(app),
        }
    }
}

/// The configured shortcuts (accelerator strings; empty = off).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shortcuts {
    pub capture: String,
    pub full_screen: String,
    pub last_region: String,
    pub picker: String,
    pub history: String,
    pub emoji: String,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            // Cmd+Shift+3/4/5 are taken by macOS.
            capture: "CmdOrCtrl+Shift+2".into(),
            full_screen: "CmdOrCtrl+Shift+1".into(),
            // The region shortcut plus Alt.
            last_region: "CmdOrCtrl+Alt+Shift+2".into(),
            // Ctrl+Shift+Space is Word's non-breaking space on Windows;
            // Ctrl+Alt (= AltGr) + Space types nothing on German layouts.
            picker: if cfg!(target_os = "macos") {
                "CmdOrCtrl+Shift+Space"
            } else {
                "Ctrl+Alt+Space"
            }
            .into(),
            // Off by default: reached with the picker shortcut's modifiers
            // plus V or E (picker.ts); Cmd/Ctrl+Shift+V is "paste as plain
            // text" in many apps, Cmd+Shift+. shows hidden files in Finder.
            history: String::new(),
            emoji: String::new(),
        }
    }
}

impl Shortcuts {
    pub fn get(&self, action: Action) -> &str {
        match action {
            Action::Capture => &self.capture,
            Action::FullScreen => &self.full_screen,
            Action::LastRegion => &self.last_region,
            Action::Picker => &self.picker,
            Action::History => &self.history,
            Action::Emoji => &self.emoji,
        }
    }

    /// Another action that already uses `shortcut` (compared as parsed
    /// shortcuts, so "Ctrl+Shift+A" equals "shift+ctrl+KeyA").
    fn used_by_other(&self, action: Action, shortcut: &Shortcut) -> Option<Action> {
        Action::ALL
            .into_iter()
            .filter(|a| *a != action)
            .find(|other| parse(self.get(*other)).is_ok_and(|s| s == *shortcut))
    }

    fn set(&mut self, action: Action, accelerator: String) {
        match action {
            Action::Capture => self.capture = accelerator,
            Action::FullScreen => self.full_screen = accelerator,
            Action::LastRegion => self.last_region = accelerator,
            Action::Picker => self.picker = accelerator,
            Action::History => self.history = accelerator,
            Action::Emoji => self.emoji = accelerator,
        }
    }
}

/// Registered shortcuts and what they do.
#[derive(Default)]
pub struct ShortcutState {
    active: Mutex<Vec<(Shortcut, Action)>>,
}

/// Called by the global shortcut plugin.
pub fn handle(app: &AppHandle, shortcut: &Shortcut) {
    let action = app
        .state::<ShortcutState>()
        .active
        .lock()
        .unwrap()
        .iter()
        .find(|(s, _)| s == shortcut)
        .map(|(_, a)| *a);
    if let Some(action) = action {
        log::debug!("shortcut: {}", action.title());
        action.run(app);
    }
}

fn parse(accelerator: &str) -> Result<Shortcut, String> {
    accelerator
        .parse::<Shortcut>()
        .map_err(|_| format!("„{accelerator}“ ist kein gültiges Tastenkürzel."))
}

/// Registers all configured shortcuts; returns those another app owns.
fn register_all(app: &AppHandle, shortcuts: &Shortcuts) -> Vec<Action> {
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let mut active = Vec::new();
    let mut taken = Vec::new();
    for action in Action::ALL {
        let accelerator = shortcuts.get(action);
        if accelerator.is_empty() {
            continue;
        }
        match parse(accelerator) {
            Ok(shortcut) => match manager.register(shortcut) {
                Ok(()) => active.push((shortcut, action)),
                Err(e) => {
                    log::warn!(
                        "shortcut {accelerator} for {} not available: {e}",
                        action.title()
                    );
                    taken.push(action);
                }
            },
            Err(e) => log::error!("{e}"),
        }
    }
    *app.state::<ShortcutState>().active.lock().unwrap() = active;
    taken
}

/// At start: registers the shortcuts and reports taken ones once, in a
/// single notice (the functions remain available in the tray menu).
pub fn register_at_start(app: &AppHandle) {
    let mut settings = settings::load(app);
    let taken: Vec<String> = register_all(app, &settings.shortcuts)
        .into_iter()
        .map(|a| format!("{} ({})", display(settings.shortcuts.get(a)), a.title()))
        .collect();
    let new: Vec<&String> = taken
        .iter()
        .filter(|t| !settings.taken_shortcuts.contains(t))
        .collect();
    if !new.is_empty() {
        let list = new
            .iter()
            .map(|t| format!("• {t}"))
            .collect::<Vec<_>>()
            .join("\n");
        notice::warning(
            app,
            "Tastenkürzel belegt",
            &format!(
                "Diese Tastenkürzel verwendet schon ein anderes Programm:\n\n{list}\n\n\
                 Andere Kürzel lassen sich unter Einstellungen → Tastenkürzel wählen. \
                 Die Funktionen gehen außerdem über das {}.\n\n\
                 Dieser Hinweis erscheint nur einmal.",
                notice::TRAY_PLACE
            ),
        );
    }
    settings.taken_shortcuts = taken;
    let _ = settings::save(app, &settings);
}

/// Changes one shortcut. Fails (and keeps the old one) if the new one is
/// invalid, used twice, or owned by another app.
#[tauri::command]
pub fn set_shortcut(app: AppHandle, action: Action, accelerator: String) -> Result<(), String> {
    let mut settings = settings::load(&app);
    let accelerator = accelerator.trim().to_string();
    if !accelerator.is_empty() {
        let new = parse(&accelerator)?;
        if let Some(other) = settings.shortcuts.used_by_other(action, &new) {
            return Err(format!(
                "Dieses Kürzel ist schon für „{}“ eingestellt.",
                other.title()
            ));
        }
    }
    let previous = settings.shortcuts.clone();
    settings.shortcuts.set(action, accelerator);
    if register_all(&app, &settings.shortcuts).contains(&action) {
        register_all(&app, &previous);
        return Err("Dieses Kürzel verwendet schon ein anderes Programm.".into());
    }
    settings.taken_shortcuts.clear();
    settings::save(&app, &settings)?;
    crate::refresh_tray_menu(&app);
    Ok(())
}

/// While a shortcut is being recorded in the settings, the current ones
/// must not fire.
#[tauri::command]
pub fn pause_shortcuts(app: AppHandle, paused: bool) {
    if paused {
        let _ = app.global_shortcut().unregister_all();
        app.state::<ShortcutState>().active.lock().unwrap().clear();
    } else {
        register_all(&app, &settings::load(&app).shortcuts);
    }
}

/// Accelerator as shown to the user: "⌘⇧2" on macOS, "Strg+Umschalt+2"
/// on Windows; "–" when off.
pub fn display(accelerator: &str) -> String {
    if accelerator.is_empty() {
        return "–".into();
    }
    let parts: Vec<String> = accelerator
        .split('+')
        .map(|token| {
            let upper = token.trim().to_uppercase();
            let modifier = match upper.as_str() {
                "CMDORCTRL" | "COMMANDORCONTROL" | "COMMANDORCTRL" | "CMDORCONTROL" => {
                    Some(if cfg!(target_os = "macos") {
                        "⌘"
                    } else {
                        "Strg"
                    })
                }
                "CMD" | "COMMAND" | "SUPER" => Some(if cfg!(target_os = "macos") {
                    "⌘"
                } else {
                    "Win"
                }),
                "CTRL" | "CONTROL" => Some(if cfg!(target_os = "macos") {
                    "⌃"
                } else {
                    "Strg"
                }),
                "ALT" | "OPTION" => Some(if cfg!(target_os = "macos") {
                    "⌥"
                } else {
                    "Alt"
                }),
                "SHIFT" => Some(if cfg!(target_os = "macos") {
                    "⇧"
                } else {
                    "Umschalt"
                }),
                _ => None,
            };
            match modifier {
                Some(m) => m.to_string(),
                None if upper == "SPACE" => "Leertaste".into(),
                None => match upper.as_str() {
                    "PERIOD" => ".".into(),
                    "COMMA" => ",".into(),
                    "MINUS" => "-".into(),
                    "SLASH" => "/".into(),
                    "SEMICOLON" => ";".into(),
                    _ => upper
                        .trim_start_matches("DIGIT")
                        .trim_start_matches("KEY")
                        .to_string(),
                },
            }
        })
        .collect();
    if cfg!(target_os = "macos") {
        parts.concat()
    } else {
        parts.join("+")
    }
}

/// The configured shortcut for `action`, for menus and texts.
pub fn current(app: &AppHandle, action: Action) -> String {
    settings::load(app).shortcuts.get(action).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_keys() {
        let space = display("CmdOrCtrl+Shift+Space");
        assert!(space.ends_with("Leertaste"));
        assert!(display("Alt+KeyK").ends_with('K'));
        assert!(display("CmdOrCtrl+Shift+Digit1").ends_with('1'));
        assert_eq!(display(""), "–");
        assert!(display("CmdOrCtrl+Shift+Period").ends_with('.'));
    }

    #[test]
    fn defaults_parse() {
        let d = Shortcuts::default();
        for action in Action::ALL {
            let accelerator = d.get(action);
            // Empty = off by default.
            assert!(accelerator.is_empty() || parse(accelerator).is_ok());
        }
        assert!(parse("Ctrl+Alt+Space").is_ok());
    }

    #[test]
    fn enabled_defaults_are_distinct() {
        let d = Shortcuts::default();
        let parsed: Vec<_> = Action::ALL
            .into_iter()
            .map(|a| d.get(a))
            .filter(|a| !a.is_empty())
            .map(|a| parse(a).unwrap())
            .collect();
        for (i, a) in parsed.iter().enumerate() {
            assert!(!parsed[i + 1..].contains(a), "{a:?} used twice");
        }
        // Capture, full screen, last region and picker are on by default.
        assert_eq!(parsed.len(), 4);
    }

    #[test]
    fn parse_accepts_common_accelerators() {
        for accelerator in [
            "CmdOrCtrl+Shift+2",
            "CmdOrCtrl+Alt+Shift+2",
            "Ctrl+Alt+Space",
            "Alt+KeyK",
            "Shift+F5",
            "CmdOrCtrl+Shift+Period",
            "Super+Digit1",
        ] {
            assert!(parse(accelerator).is_ok(), "{accelerator}");
        }
    }

    #[test]
    fn parse_rejects_garbage_with_a_german_message() {
        for accelerator in ["", "+", "Ctrl+", "Ctrl+Shift+NoSuchKey", "Hyper+Q+Q"] {
            let error = parse(accelerator).unwrap_err();
            assert!(
                error.contains("kein gültiges Tastenkürzel"),
                "{accelerator}"
            );
        }
    }

    #[test]
    fn same_shortcut_with_different_spelling_is_one_shortcut() {
        assert_eq!(
            parse("Ctrl+Shift+KeyA").unwrap(),
            parse("shift+ctrl+a").unwrap()
        );
    }

    #[test]
    fn a_shortcut_used_by_another_action_is_found() {
        let d = Shortcuts::default();
        let capture = parse(&d.capture).unwrap();
        assert_eq!(
            d.used_by_other(Action::FullScreen, &capture),
            Some(Action::Capture)
        );
        // Keeping the action's own shortcut is no conflict.
        assert_eq!(d.used_by_other(Action::Capture, &capture), None);
        assert_eq!(
            d.used_by_other(Action::History, &parse("Alt+KeyQ").unwrap()),
            None
        );
        // Switched-off shortcuts never conflict.
        let mut all_off = Shortcuts::default();
        for action in Action::ALL {
            all_off.set(action, String::new());
        }
        assert_eq!(all_off.used_by_other(Action::Emoji, &capture), None);
    }

    #[test]
    fn set_and_get_address_the_same_field() {
        let mut s = Shortcuts::default();
        for (i, action) in Action::ALL.into_iter().enumerate() {
            s.set(action, format!("Alt+F{}", i + 1));
        }
        for (i, action) in Action::ALL.into_iter().enumerate() {
            assert_eq!(s.get(action), format!("Alt+F{}", i + 1));
        }
    }

    #[test]
    fn missing_shortcuts_in_settings_get_their_defaults() {
        let s: Shortcuts = serde_json::from_str(r#"{"capture":"Alt+KeyC"}"#).unwrap();
        assert_eq!(s.capture, "Alt+KeyC");
        assert_eq!(s.full_screen, Shortcuts::default().full_screen);
        assert_eq!(s.history, "");
        let action: Action = serde_json::from_str(r#""lastRegion""#).unwrap();
        assert_eq!(action, Action::LastRegion);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn display_on_macos_uses_symbols_without_separators() {
        assert_eq!(display("CmdOrCtrl+Shift+Digit2"), "⌘⇧2");
        assert_eq!(display("CmdOrCtrl+Alt+Shift+2"), "⌘⌥⇧2");
        assert_eq!(display("Ctrl+Alt+Space"), "⌃⌥Leertaste");
        assert_eq!(display("Super+KeyK"), "⌘K");
        assert_eq!(display("Option+Comma"), "⌥,");
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn display_elsewhere_uses_german_names_joined_by_plus() {
        assert_eq!(display("CmdOrCtrl+Shift+Digit2"), "Strg+Umschalt+2");
        assert_eq!(display("CmdOrCtrl+Alt+Shift+2"), "Strg+Alt+Umschalt+2");
        assert_eq!(display("Ctrl+Alt+Space"), "Strg+Alt+Leertaste");
        assert_eq!(display("Super+KeyK"), "Win+K");
        assert_eq!(display("Alt+Comma"), "Alt+,");
    }

    #[test]
    fn display_keys_are_upper_case_and_function_keys_stay() {
        assert!(display("alt+keyk").ends_with('K'));
        assert!(display("Shift+F12").ends_with("F12"));
        assert!(display("Ctrl+Minus").ends_with('-'));
        assert!(display("Ctrl+Slash").ends_with('/'));
        assert!(display("Ctrl+Semicolon").ends_with(';'));
        assert!(display(" CmdOrCtrl + Shift + Digit3 ").ends_with('3'));
    }
}
