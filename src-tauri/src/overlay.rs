//! Region selection: freezes the screen and shows a fullscreen overlay on
//! top of it, in which the user drags the region to capture.
//!
//! Flow:
//! 1. `start` captures every monitor and opens a hidden overlay window
//!    covering each (`overlay-0`, `overlay-1`, …).
//! 2. Each overlay page loads its frozen image and calls `overlay_ready`,
//!    which shows the window (avoids flashing an empty window). The
//!    overlay under the mouse cursor gets the keyboard focus.
//! 3. A page calls `finish_selection` or `cancel_selection`, which closes
//!    all overlays.

use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::{
    capture::{self, MonitorBounds, Region, Snapshot},
    editor, notice,
    store::{FrozenScreen, ImageStore, WindowRegion},
    window_list::{self, WindowInfo},
};

/// Overlay windows are labelled `overlay-<monitor index>`.
const LABEL_PREFIX: &str = "overlay-";
/// If the overlay page hasn't reported ready by then, give up and reset.
const READY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct OverlayState {
    /// Set while a capture is in progress, so that repeated shortcut
    /// presses don't start a second one.
    busy: AtomicBool,
    /// Counts captures, so a late watchdog can't close a newer overlay.
    generation: AtomicU64,
    /// Index of the overlay that gets the keyboard focus.
    focused: AtomicUsize,
    /// Monitor and region of the last selection, for "capture again".
    last: Mutex<Option<(MonitorBounds, Region)>>,
}

impl OverlayState {
    fn remember(&self, bounds: MonitorBounds, region: Region) {
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Some((bounds, region));
    }
}

/// Checks the permission and claims the capture slot; false if a capture
/// can't start now.
fn begin(app: &AppHandle) -> bool {
    if !notice::screen_capture_allowed() {
        notice::request_screen_capture(app);
        return false;
    }
    if app
        .state::<OverlayState>()
        .busy
        .swap(true, Ordering::AcqRel)
    {
        log::info!("capture already in progress");
        return false;
    }
    true
}

/// Captures the whole monitor under the cursor straight into the editor.
pub fn capture_full_screen(app: &AppHandle) {
    if !begin(app) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = capture::snapshot_monitor_under_cursor(&app)
            .and_then(|snapshot| editor::open_capture(&app, &snapshot.image));
        app.state::<OverlayState>()
            .busy
            .store(false, Ordering::Release);
        if let Err(e) = result {
            notice::error(&app, "Aufnahme fehlgeschlagen", &e);
        }
    });
}

/// Captures the region selected last time again, without the overlay.
/// Without one (nothing selected since the start) it starts a normal
/// selection.
pub fn capture_last_region(app: &AppHandle) {
    let last = *app
        .state::<OverlayState>()
        .last
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let Some((bounds, region)) = last else {
        start(app);
        return;
    };
    if !begin(app) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = capture::snapshot_monitor_at(bounds).and_then(|snapshot| {
            let snapshot = snapshot.ok_or(
                "Der Bildschirm der letzten Aufnahme ist nicht mehr da oder hat eine andere Auflösung. \
                 Bitte den Bereich neu auswählen.",
            )?;
            let image = capture::crop(&snapshot.image, region)?;
            editor::open_capture(&app, &image)
        });
        app.state::<OverlayState>()
            .busy
            .store(false, Ordering::Release);
        if let Err(e) = result {
            notice::error(&app, "Aufnahme fehlgeschlagen", &e);
        }
    });
}

/// Freezes the screen and lets the user select a region.
pub fn start(app: &AppHandle) {
    start_after(app, 0);
}

/// Like [`start`], but freezes the screen only after a countdown, so that
/// menus or tooltips can be opened first. The countdown is shown next to
/// the menu bar icon (tooltip on Windows) instead of in a window, which
/// would take the focus and close an open menu.
pub fn start_after(app: &AppHandle, seconds: u64) {
    if !begin(app) {
        return;
    }
    let state = app.state::<OverlayState>();
    let generation = state.generation.fetch_add(1, Ordering::AcqRel) + 1;

    let app = app.clone();
    std::thread::spawn(move || {
        for remaining in (1..=seconds).rev() {
            show_countdown(&app, Some(remaining));
            std::thread::sleep(Duration::from_secs(1));
        }
        if seconds > 0 {
            show_countdown(&app, None);
        }

        if let Err(e) = freeze_and_open(&app) {
            close(&app);
            notice::error(&app, "Aufnahme fehlgeschlagen", &e);
            return;
        }
        std::thread::sleep(READY_TIMEOUT);
        watchdog(&app, generation);
    });
}

fn show_countdown(app: &AppHandle, remaining: Option<u64>) {
    let Some(tray) = app.tray_by_id(crate::TRAY_ID) else {
        return;
    };
    let _ = tray.set_title(remaining.map(|s| s.to_string()));
    let _ = tray.set_tooltip(Some(match remaining {
        Some(s) => format!("Pasta – Aufnahme in {s} s"),
        None => "Pasta".to_owned(),
    }));
}

/// Resets a capture whose overlay never became visible, so that Pasta
/// doesn't stay blocked.
fn watchdog(app: &AppHandle, generation: u64) {
    let current = app
        .state::<OverlayState>()
        .generation
        .load(Ordering::Acquire);
    let stuck = current == generation
        && overlays(app)
            .iter()
            .any(|w| !w.is_visible().unwrap_or(false));
    if stuck {
        close(app);
        notice::error(
            app,
            "Auswahl konnte nicht angezeigt werden",
            "Das Auswahlfenster ist nicht erschienen. Bitte noch einmal versuchen.",
        );
    }
}

fn freeze_and_open(app: &AppHandle) -> Result<(), String> {
    let started = Instant::now();
    let (snapshots, focused) = capture::snapshot_all_monitors(app)?;
    let captured = started.elapsed();
    // Encoding is the slow part; one thread per monitor.
    let pngs = std::thread::scope(|scope| {
        let jobs: Vec<_> = snapshots
            .iter()
            .map(|s| scope.spawn(|| capture::encode_png(&s.image)))
            .collect();
        jobs.into_iter()
            .map(|job| job.join().unwrap_or_else(|_| Err("encoding failed".into())))
            .collect::<Result<Vec<_>, _>>()
    })?;
    let sizes: Vec<String> = snapshots
        .iter()
        .map(|s| format!("{}x{}", s.image.width(), s.image.height()))
        .collect();
    log::info!(
        "frozen {} px (capture {captured:?}, encode {:?})",
        sizes.join(" + "),
        started.elapsed() - captured
    );

    let windows = window_list::visible_windows();
    let bounds: Vec<MonitorBounds> = snapshots.iter().map(|s| s.bounds).collect();
    let screens = snapshots
        .into_iter()
        .map(|snapshot| FrozenScreen {
            windows: window_regions(&snapshot, &windows),
            bounds: snapshot.bounds,
            image: snapshot.image,
        })
        .collect();
    app.state::<ImageStore>().set_frozen(screens, pngs);
    app.state::<OverlayState>()
        .focused
        .store(focused, Ordering::Release);
    for (index, b) in bounds.into_iter().enumerate() {
        open_window(app, index, b).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Visible windows on the captured monitor, as rectangles in the image.
fn window_regions(snapshot: &Snapshot, windows: &[WindowInfo]) -> Vec<WindowRegion> {
    let b = snapshot.bounds;
    let (img_w, img_h) = (
        f64::from(snapshot.image.width()),
        f64::from(snapshot.image.height()),
    );
    // Desktop units (points on macOS) to image pixels.
    let scale = img_w / f64::from(b.width);
    windows
        .iter()
        .filter_map(|w| {
            let x0 = ((w.x - f64::from(b.x)) * scale).clamp(0.0, img_w).round();
            let y0 = ((w.y - f64::from(b.y)) * scale).clamp(0.0, img_h).round();
            let x1 = ((w.x + w.width - f64::from(b.x)) * scale)
                .clamp(0.0, img_w)
                .round();
            let y1 = ((w.y + w.height - f64::from(b.y)) * scale)
                .clamp(0.0, img_h)
                .round();
            if x1 - x0 < 1.0 || y1 - y0 < 1.0 {
                return None; // on another monitor
            }
            let label = if w.title.is_empty() {
                w.app.clone()
            } else {
                format!("{} – {}", w.app, w.title)
            };
            Some(WindowRegion {
                id: w.id,
                x: x0 as u32,
                y: y0 as u32,
                width: (x1 - x0) as u32,
                height: (y1 - y0) as u32,
                label,
                own: w.own,
            })
        })
        .collect()
}

fn open_window(app: &AppHandle, index: usize, bounds: MonitorBounds) -> tauri::Result<()> {
    let label = format!("{LABEL_PREFIX}{index}");
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("overlay.html".into()))
        .title("Pasta")
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .visible(false)
        .build()?;

    // Raise first so AppKit doesn't constrain the frame below the menu bar.
    #[cfg(target_os = "macos")]
    raise_above_menu_bar(&window)?;

    place_over_monitor(&window, bounds)
}

#[cfg(target_os = "macos")]
fn place_over_monitor(window: &WebviewWindow, b: MonitorBounds) -> tauri::Result<()> {
    use tauri::{LogicalPosition, LogicalSize};
    // Size first: AppKit keeps the bottom-left corner fixed on resize, so
    // resizing after positioning would push the window off the top edge.
    window.set_size(LogicalSize::new(b.width, b.height))?;
    window.set_position(LogicalPosition::new(b.x, b.y))
}

#[cfg(not(target_os = "macos"))]
fn place_over_monitor(window: &WebviewWindow, b: MonitorBounds) -> tauri::Result<()> {
    use tauri::{PhysicalPosition, PhysicalSize};
    // Position first: moving to a monitor with another scaling makes
    // Windows rescale the window, which would spoil an earlier size.
    window.set_position(PhysicalPosition::new(b.x, b.y))?;
    window.set_size(PhysicalSize::new(b.width, b.height))
}

/// Regular always-on-top windows stay below the menu bar and the Dock.
#[cfg(target_os = "macos")]
fn raise_above_menu_bar(window: &WebviewWindow) -> tauri::Result<()> {
    use objc2_app_kit::{NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior};

    // Raw pointers are not `Send`; pass the address to the main thread.
    let ns_window = window.ns_window()? as usize;
    window.run_on_main_thread(move || {
        // SAFETY: the pointer comes from the live overlay window and AppKit
        // objects are only touched on the main thread.
        let ns_window = unsafe { &*(ns_window as *const NSWindow) };
        ns_window.setLevel(NSScreenSaverWindowLevel);
        ns_window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
    })
}

/// All overlay windows of the running selection.
fn overlays(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(LABEL_PREFIX))
        .map(|(_, window)| window)
        .collect()
}

/// Monitor index of an overlay window.
fn index_of(window: &WebviewWindow) -> Result<usize, String> {
    window
        .label()
        .strip_prefix(LABEL_PREFIX)
        .and_then(|i| i.parse().ok())
        .ok_or_else(|| format!("not an overlay: {}", window.label()))
}

fn close(app: &AppHandle) {
    for window in overlays(app) {
        let _ = window.destroy();
    }
    app.state::<ImageStore>().clear_frozen();
    app.state::<OverlayState>()
        .busy
        .store(false, Ordering::Release);
}

// Commands are `async` so they run off the main thread; creating windows
// from a synchronous command can deadlock on Windows.

/// Shows an overlay once its page is ready. The overlay under the mouse
/// cursor keeps the keyboard focus, whichever page is ready first.
#[tauri::command]
pub async fn overlay_ready(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    log::info!("{} ready", window.label());
    window.show().map_err(|e| e.to_string())?;
    let focused = app.state::<OverlayState>().focused.load(Ordering::Acquire);
    let target = app
        .get_webview_window(&format!("{LABEL_PREFIX}{focused}"))
        .filter(|w| w.is_visible().unwrap_or(false))
        .unwrap_or(window);
    target.set_focus().map_err(|e| e.to_string())
}

/// Windows under the frozen screen, for click-to-capture in the overlay.
#[tauri::command]
pub fn frozen_windows(app: AppHandle, window: WebviewWindow) -> Result<Vec<WindowRegion>, String> {
    Ok(app.state::<ImageStore>().frozen_windows(index_of(&window)?))
}

#[tauri::command]
pub async fn cancel_selection(app: AppHandle) {
    close(&app);
}

/// Takes a single window on its own (without windows in front of it).
/// Falls back to cutting `region` out of the frozen screen.
#[tauri::command]
pub async fn finish_window(
    app: AppHandle,
    window: WebviewWindow,
    id: u32,
    region: Region,
) -> Result<(), String> {
    let frozen = app
        .state::<ImageStore>()
        .take_frozen(index_of(&window)?)
        .ok_or("no frozen screen")?;
    close(&app);

    // Pasta's own windows (webviews) may come out black when captured on
    // their own; the frozen screen shows them as they were.
    app.state::<OverlayState>().remember(frozen.bounds, region);
    let own = frozen.windows.iter().any(|w| w.id == id && w.own);
    let image = if own {
        capture::crop(&frozen.image, region)?
    } else {
        match window_list::capture(id) {
            Ok(image) => image,
            Err(e) => {
                log::warn!("window capture failed ({e}); using the frozen screen");
                capture::crop(&frozen.image, region)?
            }
        }
    };
    editor::open_capture(&app, &image)
}

#[tauri::command]
pub async fn finish_selection(
    app: AppHandle,
    window: WebviewWindow,
    region: Region,
) -> Result<(), String> {
    let frozen = app
        .state::<ImageStore>()
        .take_frozen(index_of(&window)?)
        .ok_or("no frozen screen")?;
    close(&app);

    app.state::<OverlayState>().remember(frozen.bounds, region);
    let image = capture::crop(&frozen.image, region)?;
    editor::open_capture(&app, &image)
}
