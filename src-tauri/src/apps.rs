//! Running applications: the frontmost one (to leave its copies out of the
//! clipboard history) and a list for choosing which ones to leave out.
//!
//! An app is identified by its bundle id on macOS ("com.apple.Notes") and
//! by its program description on Windows ("Microsoft Outlook").

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppInfo {
    pub id: String,
    pub name: String,
}

/// Apps with windows, sorted by name, without Pasta itself.
#[tauri::command]
pub fn running_apps() -> Vec<AppInfo> {
    let mut apps = platform::running();
    apps.sort_by_key(|a| a.name.to_lowercase());
    apps.dedup_by(|a, b| a.id == b.id);
    apps
}

pub use platform::frontmost;

#[cfg(target_os = "macos")]
mod platform {
    use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};

    use super::AppInfo;

    fn info(app: &NSRunningApplication) -> Option<AppInfo> {
        let id = app.bundleIdentifier()?.to_string();
        let name = app
            .localizedName()
            .map(|n| n.to_string())
            .unwrap_or_else(|| id.clone());
        Some(AppInfo { id, name })
    }

    pub fn frontmost() -> Option<AppInfo> {
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        info(&app)
    }

    pub fn running() -> Vec<AppInfo> {
        let own = std::process::id() as i32;
        NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|a| {
                a.activationPolicy() == NSApplicationActivationPolicy::Regular
                    && a.processIdentifier() != own
            })
            .filter_map(|a| info(&a))
            .collect()
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::AppInfo;

    fn info(window: &xcap::Window) -> Option<AppInfo> {
        let name = window.app_name().ok().filter(|n| !n.trim().is_empty())?;
        Some(AppInfo {
            id: name.clone(),
            name,
        })
    }

    pub fn frontmost() -> Option<AppInfo> {
        xcap::Window::all()
            .ok()?
            .iter()
            .find(|w| w.is_focused().unwrap_or(false))
            .and_then(info)
    }

    pub fn running() -> Vec<AppInfo> {
        let own = std::process::id();
        xcap::Window::all()
            .unwrap_or_default()
            .iter()
            .filter(|w| w.pid().ok() != Some(own) && !w.title().unwrap_or_default().is_empty())
            .filter_map(info)
            .collect()
    }
}
