//! macOS: Pasta normally lives in the menu bar only. While one of its
//! regular windows is open, it also gets a Dock icon and its menu bar, so
//! the window can be reached with Cmd+Tab and doesn't get lost behind
//! other apps. Nothing to do on Windows (windows show in the taskbar).

use tauri::AppHandle;

/// Windows that bring the Dock icon (not the picker, overlay or notices).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const DOCK_WINDOWS: [&str; 3] = ["editor", "snippets", "settings"];

/// Shows or hides the Dock icon; `closing` is a window being destroyed,
/// which may still be listed.
#[cfg(target_os = "macos")]
pub fn update(app: &AppHandle, closing: Option<&str>) {
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;
    use tauri::{ActivationPolicy, Manager};

    let open = DOCK_WINDOWS
        .iter()
        .any(|label| Some(*label) != closing && app.get_webview_window(label).is_some());
    let policy = if open {
        ActivationPolicy::Regular
    } else {
        ActivationPolicy::Accessory
    };
    let handle = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        if let Err(e) = handle.set_activation_policy(policy) {
            log::warn!("dock activation policy: {e}");
            return;
        }
        if !open {
            return;
        }

        // Apply the icon when Pasta enters the Dock, including when launched
        // directly as an executable without an app bundle.
        let mtm = MainThreadMarker::new().expect("running on the main thread");
        let data = NSData::with_bytes(include_bytes!("../icons/icon.icns"));
        let Some(icon) = NSImage::initWithData(NSImage::alloc(), &data) else {
            log::warn!("could not decode the Pasta Dock icon");
            return;
        };
        // SAFETY: AppKit is called on the main thread with a valid NSImage.
        unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&icon)) };
    }) {
        log::warn!("could not update the Dock: {e}");
    }
}

/// Closes all Pasta windows that bring the Dock icon (⌘Q); Pasta keeps
/// running in the menu bar.
#[cfg(target_os = "macos")]
pub fn close_windows(app: &AppHandle) {
    use tauri::Manager;

    for label in DOCK_WINDOWS.iter().chain(&["about"]) {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.close();
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn update(_app: &AppHandle, _closing: Option<&str>) {}
