//! Pasta core.
//!
//! Wires up the application: tray icon, global shortcut and, later on,
//! screen capture, editor windows and text snippets.
//!
//! Pasta has no main window. It lives in the menu bar (macOS) or the
//! notification area of the taskbar (Windows).

mod capture;
mod editor;
mod espanso;
mod expander;
mod export;
mod notice;
mod overlay;
mod paste;
mod picker;
mod snippets;
mod stats;
mod store;
mod window_list;

use std::borrow::Cow;

use tauri::{
    AppHandle, Manager, RunEvent,
    http::{Response, StatusCode, header},
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub(crate) const TRAY_ID: &str = "pasta-tray";

/// Primary modifier key: Cmd on macOS, Ctrl elsewhere.
#[cfg(target_os = "macos")]
const PRIMARY: Modifiers = Modifiers::SUPER;
#[cfg(not(target_os = "macos"))]
const PRIMARY: Modifiers = Modifiers::CONTROL;

/// Shortcut for "capture region": Cmd+Shift+2 / Ctrl+Shift+2.
/// (Cmd+Shift+3/4/5 are already taken by macOS.)
fn capture_shortcut() -> Shortcut {
    Shortcut::new(Some(PRIMARY | Modifiers::SHIFT), Code::Digit2)
}

/// Shortcut for "capture full screen": Cmd+Shift+1 / Ctrl+Shift+1.
fn full_screen_shortcut() -> Shortcut {
    Shortcut::new(Some(PRIMARY | Modifiers::SHIFT), Code::Digit1)
}

/// Shortcut for the snippet picker: Cmd+Shift+Space / Ctrl+Shift+Space.
fn picker_shortcut() -> Shortcut {
    Shortcut::new(Some(PRIMARY | Modifiers::SHIFT), Code::Space)
}

/// Triggered by the global shortcut or the tray menu.
fn start_capture(app: &AppHandle) {
    overlay::start(app);
}

/// Shortcut as shown to the user, e.g. "Strg+Umschalt+1".
#[cfg(target_os = "macos")]
const SHORTCUT_PREFIX: &str = "⌘⇧";
#[cfg(not(target_os = "macos"))]
const SHORTCUT_PREFIX: &str = "Strg+Umschalt+";

/// Registers the global shortcuts. Shortcuts another app already owns are
/// reported once in a single notice (not at every start); the functions
/// remain available in the tray menu.
fn register_shortcuts(app: &AppHandle) {
    let shortcuts = [
        (capture_shortcut(), "2", "Bereich aufnehmen"),
        (full_screen_shortcut(), "1", "Ganzen Bildschirm aufnehmen"),
        (picker_shortcut(), "Leertaste", "Baustein einfügen"),
    ];
    let mut taken = Vec::new();
    for (shortcut, key, action) in shortcuts {
        if let Err(e) = app.global_shortcut().register(shortcut) {
            log::warn!("shortcut for {action} not available: {e}");
            taken.push(format!("{SHORTCUT_PREFIX}{key} ({action})"));
        }
    }

    let mut settings = snippets::load_settings(app);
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
                 Die Funktionen gehen weiterhin über das {}.\n\n\
                 Dieser Hinweis erscheint nur einmal.",
                notice::TRAY_PLACE
            ),
        );
    }
    settings.taken_shortcuts = taken;
    let _ = snippets::save_settings(app, &settings);
}

/// Windows hides new tray icons behind the ^ arrow; at the first start,
/// say where Pasta is (macOS shows it in the menu bar).
fn welcome(app: &AppHandle) {
    let mut settings = snippets::load_settings(app);
    if settings.welcome_shown {
        return;
    }
    #[cfg(not(target_os = "macos"))]
    notice::info(
        app,
        "Pasta läuft",
        "Pasta findest du unten rechts in der Taskleiste – Windows zeigt neue Symbole oft erst nach einem Klick auf den Pfeil ^ neben der Uhr.\n\n\
         Tipp: Das Symbol lässt sich mit der Maus aus diesem Bereich direkt in die Taskleiste ziehen, dann bleibt es sichtbar.\n\n\
         Bereich aufnehmen: Strg+Umschalt+2 · Baustein einfügen: Strg+Umschalt+Leertaste",
    );
    settings.welcome_shown = true;
    let _ = snippets::save_settings(app, &settings);
}

/// Serves images from the [`store::ImageStore`] to the webviews.
///
/// URLs look like `pasta://localhost/frozen.png` (macOS) or
/// `http://pasta.localhost/frozen.png` (Windows); the frontend builds them
/// with `convertFileSrc(path, "pasta")`.
fn serve_image(app: &AppHandle, path: &str) -> Response<Cow<'static, [u8]>> {
    let path = path.trim_start_matches('/');
    let builder = Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        // The page origin differs from pasta://; without CORS the editor
        // canvas becomes tainted and cannot be exported.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    let response = match app.state::<store::ImageStore>().get(path) {
        Some(png) => builder
            .header(header::CONTENT_TYPE, "image/png")
            .body(Cow::Owned(png.to_vec())),
        None => builder
            .status(StatusCode::NOT_FOUND)
            .body(Cow::Borrowed(&[][..])),
    };
    response.expect("valid static response")
}

/// Menu bar icon: a black template image that macOS tints for light and
/// dark menu bars (source: `assets/icon/tray-icon.svg`).
#[cfg(target_os = "macos")]
fn tray_icon(_app: &AppHandle) -> tauri::Result<(Image<'static>, bool)> {
    Ok((
        Image::from_bytes(include_bytes!("../icons/tray-icon.png"))?,
        true,
    ))
}

/// Elsewhere the coloured app icon; a black glyph would vanish on a dark
/// taskbar.
#[cfg(not(target_os = "macos"))]
fn tray_icon(app: &AppHandle) -> tauri::Result<(Image<'static>, bool)> {
    let icon = app
        .default_window_icon()
        .cloned()
        .expect("app icon missing")
        .to_owned();
    Ok((icon, false))
}

#[tauri::command]
fn open_logs(app: AppHandle) {
    open_log_dir(&app);
}

fn open_log_dir(app: &AppHandle) {
    match app.path().app_log_dir() {
        Ok(dir) => notice::open_url(&dir.to_string_lossy()),
        Err(e) => log::error!("no log dir: {e}"),
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let capture = MenuItem::with_id(
        app,
        "capture",
        "Bereich aufnehmen",
        true,
        Some("CmdOrCtrl+Shift+2"), // display hint only
    )?;
    let full_screen = MenuItem::with_id(
        app,
        "full-screen",
        "Ganzen Bildschirm aufnehmen",
        true,
        Some("CmdOrCtrl+Shift+1"),
    )?;
    let window_item = MenuItem::with_id(app, "window", "Fenster aufnehmen", true, None::<&str>)?;
    let delay_3 = MenuItem::with_id(
        app,
        "capture-3s",
        "Bereich aufnehmen in 3 s",
        true,
        None::<&str>,
    )?;
    let delay_10 = MenuItem::with_id(
        app,
        "capture-10s",
        "Bereich aufnehmen in 10 s",
        true,
        None::<&str>,
    )?;
    let editor_item = MenuItem::with_id(app, "editor", "Editor öffnen", true, None::<&str>)?;
    let picker_item = MenuItem::with_id(
        app,
        "picker",
        "Baustein einfügen …",
        true,
        Some("CmdOrCtrl+Shift+Space"),
    )?;
    let snippets_item = MenuItem::with_id(app, "snippets", "Textbausteine …", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "Einstellungen …", true, None::<&str>)?;
    let about = MenuItem::with_id(app, "about", "Über Pasta …", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "Protokoll öffnen", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart", "Pasta neu starten", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Pasta beenden", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let separator2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &capture,
            &full_screen,
            &window_item,
            &delay_3,
            &delay_10,
            &editor_item,
            &separator,
            &picker_item,
            &snippets_item,
            &settings_item,
            &about,
            &logs,
            &restart,
            &separator2,
            &quit,
        ],
    )?;

    let (icon, is_template) = tray_icon(app)?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(is_template)
        .tooltip("Pasta")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "capture" => start_capture(app),
            "full-screen" => overlay::capture_full_screen(app),
            // Same overlay: hovering highlights a window, a click takes it.
            "window" => start_capture(app),
            "capture-3s" => overlay::start_after(app, 3),
            "capture-10s" => overlay::start_after(app, 10),
            "editor" => editor::show(app),
            "picker" => picker::show(app),
            "snippets" => snippets::show(app, false),
            "settings" => snippets::show(app, true),
            "about" => notice::about(app),
            "logs" => open_log_dir(app),
            "restart" => app.restart(),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;

    Ok(())
}

/// macOS menu bar (shown while a Pasta window is active): the standard
/// menus plus "Einstellungen …" (⌘,) in the app menu.
#[cfg(target_os = "macos")]
fn build_app_menu(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    if let Some(app_menu) = menu
        .items()?
        .first()
        .and_then(|item| item.as_submenu().cloned())
    {
        let settings_item = MenuItem::with_id(
            app,
            "app-settings",
            "Einstellungen …",
            true,
            Some("CmdOrCtrl+,"),
        )?;
        // After "About Pasta" and its separator.
        app_menu.insert(&settings_item, 2)?;
        app_menu.insert(&PredefinedMenuItem::separator(app)?, 3)?;
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id() == "app-settings" {
            snippets::show(app, true);
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(store::ImageStore::default())
        .manage(overlay::OverlayState::default())
        .manage(picker::PickerState::default())
        .manage(expander::ExpanderState::default())
        .register_uri_scheme_protocol("pasta", |ctx, request| {
            serve_image(ctx.app_handle(), request.uri().path())
        })
        .invoke_handler(tauri::generate_handler![
            overlay::overlay_ready,
            overlay::frozen_windows,
            overlay::cancel_selection,
            overlay::finish_selection,
            overlay::finish_window,
            export::copy_png,
            export::save_png,
            editor::list_captures,
            editor::remove_capture,
            editor::save_annotations,
            editor::load_annotations,
            editor::start_capture,
            picker::hide_picker,
            picker::present_picker,
            expander::set_triggers,
            picker::insert_text,
            snippets::get_library,
            snippets::save_library,
            snippets::shared_snippets,
            snippets::copy_to_shared,
            snippets::import_files,
            snippets::open_match_folder,
            snippets::show_snippets,
            stats::record_use,
            stats::get_stats,
            stats::clear_stats,
            notice::open_project_page,
            notice::open_help,
            notice::show_about,
            open_logs,
        ])
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if *shortcut == capture_shortcut() {
                        start_capture(app);
                    } else if *shortcut == full_screen_shortcut() {
                        overlay::capture_full_screen(app);
                    } else if *shortcut == picker_shortcut() {
                        picker::show(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            // No Dock icon; Pasta lives in the menu bar only.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            log::info!("Pasta {} started", app.package_info().version);
            build_tray(app.handle())?;
            #[cfg(target_os = "macos")]
            build_app_menu(app.handle())?;
            welcome(app.handle());
            register_shortcuts(app.handle());
            picker::create_hidden(app.handle());
            expander::start(app.handle());
            if !notice::screen_capture_allowed() {
                notice::request_screen_capture(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Pasta");

    // `_app` is only used on macOS (Reopen).
    app.run(|_app, event| match event {
        // Keep running in the background when the last window (e.g. the
        // editor) is closed. Only an explicit exit (tray "quit") ends the app.
        RunEvent::ExitRequested {
            api, code: None, ..
        } => api.prevent_exit(),
        // Opening Pasta again while it runs: point to the menu bar icon.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => notice::info(
            _app,
            "Pasta läuft bereits",
            "Pasta findest du oben rechts in der Menüleiste (Ravioli-Symbol).\n\nBereich aufnehmen: ⌘⇧2",
        ),
        _ => {}
    });
}
