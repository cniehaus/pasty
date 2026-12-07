//! Picker window: a global shortcut (Cmd+Shift+Space / Ctrl+Alt+Space by default)
//! opens a small search window over the current app; Enter inserts the
//! chosen snippet into that app (see [`crate::paste`]).

use std::sync::{
    Mutex,
    atomic::{AtomicU64, Ordering},
};

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::paste::{self, Fallback, Outcome, Target};

const LABEL: &str = "picker";
/// Tells the page to reload the snippets and clear the search.
const SHOWN_EVENT: &str = "picker-shown";

/// The app that was active when the picker opened.
#[derive(Default)]
pub struct PickerState {
    target: Mutex<Option<Target>>,
    expansion: Mutex<Option<Expansion>>,
    next_expansion: AtomicU64,
}

struct Expansion {
    id: u64,
    target: Target,
    presented: bool,
}

/// Keep expansion targets separate from the window chosen by the picker hotkey.
pub fn begin_expansion(app: &AppHandle, target: Target, count: usize) -> Option<u64> {
    let state = app.state::<PickerState>();
    let mut pending = state.expansion.lock().unwrap();
    if pending.is_some() || !paste::delete_trigger(target, count) {
        return None;
    }
    let id = state.next_expansion.fetch_add(1, Ordering::Relaxed);
    *pending = Some(Expansion {
        id,
        target,
        presented: false,
    });
    Some(id)
}

fn take_expansion(app: &AppHandle, id: u64) -> Option<Expansion> {
    let state = app.state::<PickerState>();
    let mut pending = state.expansion.lock().unwrap();
    if pending.as_ref().is_some_and(|expansion| expansion.id == id) {
        return pending.take();
    }
    None
}

pub fn discard_expansion(app: &AppHandle, id: u64) {
    take_expansion(app, id);
}

/// Creates the picker window hidden at start, so it can handle
/// expansions (its page inserts the snippets) before it was ever opened.
pub fn create_hidden(app: &AppHandle) {
    if let Err(e) = builder(app).visible(false).build() {
        log::error!("picker window: {e}");
    }
}

fn builder(app: &AppHandle) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("picker.html".into()))
        .title("Baustein einfügen")
        .inner_size(640.0, 460.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .center()
}

/// Opens the picker over the current app (or brings it to the front).
pub fn show(app: &AppHandle) {
    show_tab(app, "snippets");
}

/// Opens the picker on the clipboard history.
pub fn show_history(app: &AppHandle) {
    show_tab(app, "history");
}

/// Opens the picker on the emojis.
pub fn show_emoji(app: &AppHandle) {
    show_tab(app, "emoji");
}

fn show_tab(app: &AppHandle, tab: &str) {
    let state = app.state::<PickerState>();
    if let Some(target) = paste::frontmost() {
        *state.target.lock().unwrap() = Some(target);
    } else if !app
        .get_webview_window(LABEL)
        .is_some_and(|window| window.is_focused().unwrap_or(false))
    {
        *state.target.lock().unwrap() = None;
    }
    present(app);
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.emit(SHOWN_EVENT, tab);
    }
}

/// Shows the picker without changing the target app (for input fields of
/// an expanded trigger).
fn present(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.center();
        let _ = window.show();
        crate::notice::bring_to_front(app);
        let _ = window.set_focus();
        return;
    }
    match builder(app).build() {
        Ok(window) => {
            crate::notice::bring_to_front(app);
            let _ = window.set_focus();
        }
        Err(e) => log::error!("picker window: {e}"),
    }
}

/// Shows the picker for asking an expansion's input fields.
// Async on purpose: creating a window in a synchronous command deadlocks
// on Windows (Tauri runs those on the main thread).
#[tauri::command]
pub async fn present_expansion(app: AppHandle, id: u64) -> Result<(), String> {
    {
        let state = app.state::<PickerState>();
        let mut pending = state.expansion.lock().unwrap();
        let expansion = pending
            .as_mut()
            .filter(|e| e.id == id)
            .ok_or("Das Kürzel ist nicht mehr aktiv.")?;
        if paste::frontmost() != Some(expansion.target) {
            return Err("Das ursprüngliche Fenster ist nicht mehr aktiv.".into());
        }
        expansion.presented = true;
    }
    present(&app);
    Ok(())
}

fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
}

/// Closes the picker without inserting. With `restore` (Esc), the previous
/// app gets the focus back; not when the user clicked into another app.
#[tauri::command]
pub fn hide_picker(app: AppHandle, restore: bool) {
    let target = app.state::<PickerState>().target.lock().unwrap().take();
    hide(&app);
    if let (true, Some(target)) = (restore, target) {
        let _ = paste::activate(target);
    }
}

/// Inserts `text` into the app that was active before the picker opened,
/// then moves the cursor `back` characters to the left (`$|$`).
/// Returns "pasted", or "clipboard" when it could only be copied.
#[tauri::command]
pub async fn insert_text(
    app: AppHandle,
    text: String,
    back: Option<usize>,
) -> Result<&'static str, String> {
    let target = app.state::<PickerState>().target.lock().unwrap().take();
    hide(&app);
    insert_at(app, target, text, back.unwrap_or(0)).await
}

#[tauri::command]
pub async fn insert_expansion(
    app: AppHandle,
    id: u64,
    text: String,
    back: Option<usize>,
) -> Result<&'static str, String> {
    let expansion = take_expansion(&app, id).ok_or("Das Kürzel ist nicht mehr aktiv.")?;
    if expansion.presented {
        hide(&app);
    }
    insert_at(app, Some(expansion.target), text, back.unwrap_or(0)).await
}

async fn insert_at(
    app: AppHandle,
    target: Option<Target>,
    text: String,
    back: usize,
) -> Result<&'static str, String> {
    let result = tauri::async_runtime::spawn_blocking(move || paste::insert(text, target, back))
        .await
        .map_err(|e| e.to_string())?;
    report(&app, result)
}

/// Pastes a clipboard history entry into the app that was active before.
#[tauri::command]
pub async fn insert_history(app: AppHandle, id: u64) -> Result<&'static str, String> {
    let content = crate::history::content(&app, id).ok_or("Eintrag nicht gefunden.")?;
    let target = app.state::<PickerState>().target.lock().unwrap().take();
    hide(&app);
    let result =
        tauri::async_runtime::spawn_blocking(move || paste::insert_content(content, target))
            .await
            .map_err(|e| e.to_string())?;
    report(&app, result)
}

fn report(app: &AppHandle, outcome: Result<Outcome, String>) -> Result<&'static str, String> {
    let outcome =
        outcome.inspect_err(|e| crate::notice::error(app, "Einfügen fehlgeschlagen", e))?;
    match outcome {
        Outcome::Pasted => Ok("pasted"),
        Outcome::OnClipboard(reason) => {
            let shortcut = if cfg!(target_os = "macos") {
                "⌘V"
            } else {
                "Strg+V"
            };
            let reason = match reason {
                Fallback::Permission => {
                    "Erlaube Pasta in den Systemeinstellungen unter „Datenschutz & Sicherheit → Bedienungshilfen“, damit es selbst einfügen kann."
                }
                Fallback::Focus => {
                    "Das ursprüngliche Fenster konnte nicht sicher ausgewählt werden."
                }
                Fallback::InputRejected => "Das System hat die simulierten Tastendrücke abgelehnt.",
            };
            let message = format!(
                "{reason}\n\nDer Inhalt liegt in der Zwischenablage. Mit {shortcut} einfügen."
            );
            crate::notice::info(app, "In der Zwischenablage", &message);
            Ok("clipboard")
        }
        Outcome::Interrupted => {
            crate::notice::info(
                app,
                "Einfügen abgebrochen",
                "Das Fenster hat während des Einfügens gewechselt oder das System hat Tastendrücke abgelehnt. Ein Teil des Bausteins ist schon eingefügt.",
            );
            Ok("interrupted")
        }
        Outcome::ClipboardChanged => {
            crate::notice::info(
                app,
                "Einfügen abgebrochen",
                "Die Zwischenablage wurde während des Einfügens geändert. Die neuere Kopie bleibt erhalten.",
            );
            Ok("unchanged")
        }
    }
}
