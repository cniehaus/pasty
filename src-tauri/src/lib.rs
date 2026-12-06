//! Pasta core.
//!
//! Wires up the application: tray icon, global shortcut and, later on,
//! screen capture, editor windows and text snippets.
//!
//! Pasta has no main window. It lives in the menu bar (macOS) or the
//! notification area of the taskbar (Windows).

mod apps;
mod capture;
mod dock;
mod editor;
mod espanso;
mod expander;
mod export;
mod history;
mod notice;
mod overlay;
mod paste;
mod picker;
mod settings;
mod share;
mod shortcuts;
mod snippets;
mod stats;
mod store;
mod window_list;

use std::borrow::Cow;

use tauri::{
    AppHandle, Manager, RunEvent,
    http::{Response, StatusCode, header},
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
};
use tauri_plugin_global_shortcut::ShortcutState;

use crate::shortcuts::Action;

pub(crate) const TRAY_ID: &str = "pasta-tray";

/// Triggered by the tray menu.
fn start_capture(app: &AppHandle) {
    overlay::start(app);
}

/// Windows hides new tray icons behind the ^ arrow; at the first start,
/// say where Pasta is (macOS shows it in the menu bar).
fn welcome(app: &AppHandle) {
    let mut settings = settings::load(app);
    if settings.welcome_shown {
        return;
    }
    #[cfg(not(target_os = "macos"))]
    notice::info(
        app,
        "Pasta läuft",
        &format!(
            "Pasta findest du unten rechts in der Taskleiste – Windows zeigt neue Symbole oft erst nach einem Klick auf den Pfeil ^ neben der Uhr.\n\n\
             Tipp: Das Symbol lässt sich mit der Maus aus diesem Bereich direkt in die Taskleiste ziehen, dann bleibt es sichtbar.\n\n\
             Bereich aufnehmen: {} · Baustein einfügen: {}",
            shortcuts::display(&shortcuts::current(app, Action::Capture)),
            shortcuts::display(&shortcuts::current(app, Action::Picker)),
        ),
    );
    settings.welcome_shown = true;
    let _ = settings::save(app, &settings);
}

/// Serves images from the [`store::ImageStore`] to the webviews.
///
/// URLs look like `pasta://localhost/frozen-0.png` (macOS) or
/// `http://pasta.localhost/frozen-0.png` (Windows); the frontend builds them
/// with `convertFileSrc(path, "pasta")`.
fn serve_image(app: &AppHandle, path: &str) -> Response<Cow<'static, [u8]>> {
    let path = path.trim_start_matches('/');
    let builder = Response::builder()
        .header(header::CACHE_CONTROL, "no-store")
        // The page origin differs from pasta://; without CORS the editor
        // canvas becomes tainted and cannot be exported.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    // Images of the clipboard history live on disk, the rest in memory.
    let png = if path.starts_with(history::IMAGE_PREFIX) {
        history::image_bytes(app, path)
    } else {
        app.state::<store::ImageStore>()
            .get(path)
            .map(|p| p.to_vec())
    };
    let response = match png {
        Some(png) => builder
            .header(header::CONTENT_TYPE, "image/png")
            .body(Cow::Owned(png)),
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

/// Menu item showing the configured shortcut of `action` (display only;
/// the global shortcut does the work).
fn shortcut_item(
    app: &AppHandle,
    id: &str,
    text: &str,
    action: Action,
) -> tauri::Result<MenuItem<tauri::Wry>> {
    let accelerator = shortcuts::current(app, action);
    if !accelerator.is_empty()
        && let Ok(item) = MenuItem::with_id(app, id, text, true, Some(accelerator.as_str()))
    {
        return Ok(item);
    }
    MenuItem::with_id(app, id, text, true, None::<&str>)
}

/// Greyed-out entry that titles the entries below it.
fn heading(app: &AppHandle, text: &str) -> tauri::Result<MenuItem<tauri::Wry>> {
    MenuItem::new(app, text, false, None::<&str>)
}

fn item(app: &AppHandle, id: &str, text: &str) -> tauri::Result<MenuItem<tauri::Wry>> {
    MenuItem::with_id(app, id, text, true, None::<&str>)
}

/// The tray menu, in sections. The debug mode (settings) adds the
/// troubleshooting entries.
fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let separator = || PredefinedMenuItem::separator(app);

    menu.append(&heading(app, "Bildschirmfotos")?)?;
    menu.append(&shortcut_item(
        app,
        "capture",
        "Bereich aufnehmen",
        Action::Capture,
    )?)?;
    menu.append(&shortcut_item(
        app,
        "full-screen",
        "Ganzen Bildschirm aufnehmen",
        Action::FullScreen,
    )?)?;
    menu.append(&shortcut_item(
        app,
        "last-region",
        "Letzten Bereich erneut",
        Action::LastRegion,
    )?)?;
    let delayed = Submenu::with_items(
        app,
        "Mit Verzögerung",
        true,
        &[
            &item(app, "capture-3s", "In 3 Sekunden")?,
            &item(app, "capture-10s", "In 10 Sekunden")?,
        ],
    )?;
    menu.append(&delayed)?;
    menu.append(&item(app, "editor", "Editor öffnen")?)?;

    menu.append(&separator()?)?;
    menu.append(&heading(app, "Einfügen")?)?;
    menu.append(&shortcut_item(app, "picker", "Baustein …", Action::Picker)?)?;
    menu.append(&shortcut_item(
        app,
        "history",
        "Aus dem Verlauf …",
        Action::History,
    )?)?;
    menu.append(&shortcut_item(app, "emoji", "Emoji …", Action::Emoji)?)?;
    menu.append(&item(app, "snippets", "Textbausteine verwalten …")?)?;

    menu.append(&separator()?)?;
    menu.append(&item(app, "settings", "Einstellungen …")?)?;
    menu.append(&item(app, "about", "Über Pasta …")?)?;

    if settings::load(app).debug_mode {
        menu.append(&separator()?)?;
        menu.append(&heading(app, "Fehlersuche")?)?;
        menu.append(&item(app, "logs", "Protokoll öffnen")?)?;
        menu.append(&item(app, "restart", "Pasta neu starten")?)?;
    }

    menu.append(&separator()?)?;
    menu.append(&item(app, "quit", "Pasta beenden")?)?;
    Ok(menu)
}

/// Shows changed shortcuts in the tray menu.
pub(crate) fn refresh_tray_menu(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY_ID), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app)?;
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
            "last-region" => overlay::capture_last_region(app),
            "capture-3s" => overlay::start_after(app, 3),
            "capture-10s" => overlay::start_after(app, 10),
            "editor" => editor::show(app),
            "picker" => picker::show(app),
            "history" => picker::show_history(app),
            "emoji" => picker::show_emoji(app),
            "snippets" => snippets::show(app),
            "settings" => settings::show(app),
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
/// menus plus "Einstellungen …" (⌘,) in the app menu. ⌘Q only closes the
/// Pasta windows (shortcuts and history keep running); quitting is a menu
/// item without a shortcut, as in the menu bar icon.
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
        // Replace the standard "Quit" (the last item, which quits at once).
        let items = app_menu.items()?;
        if let Some(quit) = items.last() {
            app_menu.remove(quit)?;
        }
        app_menu.append(&MenuItem::with_id(
            app,
            "app-close-windows",
            "Fenster schließen",
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
        app_menu.append(&MenuItem::with_id(
            app,
            "app-quit",
            "Pasta beenden",
            true,
            None::<&str>,
        )?)?;
    }
    if let Some(edit_menu) = menu
        .items()?
        .into_iter()
        .filter_map(|item| item.as_submenu().cloned())
        .find(|submenu| submenu.text().is_ok_and(|text| text == "Edit"))
    {
        // AppKit would consume ⌘A before the editor can select annotations.
        if let Some(select_all) = edit_menu.items()?.last() {
            edit_menu.remove(select_all)?;
            edit_menu.append(&MenuItem::with_id(
                app,
                "app-select-all",
                "Alles auswählen",
                true,
                Some("CmdOrCtrl+A"),
            )?)?;
        }
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "app-settings" => settings::show(app),
        "app-select-all" => select_all(app),
        "app-close-windows" => dock::close_windows(app),
        "app-quit" => app.exit(0),
        _ => {}
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn select_all(app: &AppHandle) {
    if let Some(editor) = app.get_webview_window("editor")
        && editor.is_focused().unwrap_or(false)
    {
        // Use the same handler as on Windows and leave text selection to
        // WebKit when the editor does not consume the shortcut.
        let _ = editor.eval(
            r#"if ((document.activeElement ?? document).dispatchEvent(new KeyboardEvent("keydown", {
                key: "a", metaKey: true, bubbles: true, cancelable: true
            }))) document.execCommand("selectAll");"#,
        );
        return;
    }
    let _ = app.run_on_main_thread(|| {
        let mtm = objc2::MainThreadMarker::new().expect("running on the main thread");
        let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
        // SAFETY: selectAll: is the standard responder-chain action.
        unsafe { app.sendAction_to_from(objc2::sel!(selectAll:), None, None) };
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(store::ImageStore::default())
        .manage(overlay::OverlayState::default())
        .manage(picker::PickerState::default())
        .manage(expander::ExpanderState::default())
        .manage(shortcuts::ShortcutState::default())
        .manage(history::HistoryState::default())
        .manage(snippets::NewSnippet::default())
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
            export::existing_files,
            share::share_png,
            editor::print_editor,
            editor::list_captures,
            editor::remove_capture,
            editor::reorder_captures,
            editor::save_annotations,
            editor::load_annotations,
            editor::start_capture,
            picker::hide_picker,
            picker::present_expansion,
            expander::set_triggers,
            shortcuts::set_shortcut,
            shortcuts::pause_shortcuts,
            picker::insert_text,
            picker::insert_expansion,
            picker::insert_history,
            history::history_list,
            history::history_pin,
            history::history_delete,
            history::history_open_editor,
            apps::running_apps,
            history::history_clear,
            snippets::get_library,
            snippets::save_library,
            snippets::shared_snippets,
            snippets::copy_to_shared,
            snippets::import_files,
            snippets::open_match_folder,
            snippets::show_snippets,
            snippets::new_snippet_from_text,
            snippets::take_new_snippet,
            snippets::get_profile,
            snippets::save_profile,
            snippets::clipboard_text,
            settings::get_settings,
            settings::update_settings,
            settings::show_settings,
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
                // Pasta's own debug messages only in debug mode (see
                // settings::apply_debug_mode); other crates stay at Info.
                .level(log::LevelFilter::Info)
                .level_for("pasta_lib", log::LevelFilter::Debug)
                // Local time in the log (the default is UTC).
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                // Harmless: names of elevated processes can't be read.
                .level_for("xcap::platform::impl_window", log::LevelFilter::Off)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    shortcuts::handle(app, shortcut);
                })
                .build(),
        )
        .setup(|app| {
            // No Dock icon; Pasta lives in the menu bar only.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            log::info!("Pasta {} started", app.package_info().version);
            build_tray(app.handle())?;
            if settings::load(app.handle()).debug_mode {
                settings::apply_debug_mode(app.handle(), true);
            } else {
                log::set_max_level(log::LevelFilter::Info);
            }
            #[cfg(target_os = "macos")]
            build_app_menu(app.handle())?;
            welcome(app.handle());
            shortcuts::register_at_start(app.handle());
            picker::create_hidden(app.handle());
            expander::start(app.handle());
            history::start(app.handle());
            if !notice::screen_capture_allowed() {
                notice::request_screen_capture(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build Pasta");

    // `_app` is used on macOS only (Reopen, Dock icon).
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
            &format!(
                "Pasta findest du oben rechts in der Menüleiste (Ravioli-Symbol).\n\nBereich aufnehmen: {}",
                shortcuts::display(&shortcuts::current(_app, Action::Capture))
            ),
        ),
        // Last regular window closed: back to the menu bar only.
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => dock::update(_app, Some(&label)),
        _ => {}
    });
}
