//! Picker window: a global shortcut (Cmd+Shift+Space / Ctrl+Alt+Space by default)
//! opens a small search window over the current app; Enter inserts the
//! chosen snippet into that app (see [`crate::paste`]).

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::paste::{self, Outcome, Target};

const LABEL: &str = "picker";
/// Tells the page to reload the snippets and clear the search.
const SHOWN_EVENT: &str = "picker-shown";

/// The app that was active when the picker opened.
#[derive(Default)]
pub struct PickerState {
    target: Mutex<Option<Target>>,
}

/// Remembers the active app as the one to insert into.
pub fn remember_target(app: &AppHandle) {
    *app.state::<PickerState>().target.lock().unwrap() = paste::frontmost();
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
    remember_target(app);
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

/// Shows the picker for asking input fields; see [`present`].
// Async on purpose: creating a window in a synchronous command deadlocks
// on Windows (Tauri runs those on the main thread).
#[tauri::command]
pub async fn present_picker(app: AppHandle) {
    present(&app);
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
    hide(&app);
    let target = app.state::<PickerState>().target.lock().unwrap().take();
    if let (true, Some(target)) = (restore, target) {
        paste::activate(target);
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
    hide(&app);
    let target = app.state::<PickerState>().target.lock().unwrap().take();
    let back = back.unwrap_or(0);
    let outcome = tauri::async_runtime::spawn_blocking(move || paste::insert(&text, target, back))
        .await
        .map_err(|e| e.to_string())??;
    report(&app, outcome)
}

/// Pastes a clipboard history entry into the app that was active before.
#[tauri::command]
pub async fn insert_history(app: AppHandle, id: u64) -> Result<&'static str, String> {
    let content = crate::history::content(&app, id).ok_or("Eintrag nicht gefunden.")?;
    hide(&app);
    let target = app.state::<PickerState>().target.lock().unwrap().take();
    let outcome =
        tauri::async_runtime::spawn_blocking(move || paste::insert_content(content, target))
            .await
            .map_err(|e| e.to_string())??;
    report(&app, outcome)
}

fn report(app: &AppHandle, outcome: Outcome) -> Result<&'static str, String> {
    match outcome {
        Outcome::Pasted => Ok("pasted"),
        Outcome::OnClipboard => {
            crate::notice::info(
                app,
                "In der Zwischenablage",
                "Der Text liegt in der Zwischenablage – mit ⌘V einfügen.\n\nDamit Pasta ihn selbst einfügen kann, Pasta in den Systemeinstellungen unter „Datenschutz & Sicherheit → Bedienungshilfen“ erlauben.",
            );
            Ok("clipboard")
        }
    }
}
