//! Visible application windows, front to back, for window capture.
//!
//! Coordinates are native desktop coordinates, like [`crate::capture::MonitorBounds`]:
//! points on macOS, physical pixels on Windows. Both platforms enumerate
//! windows natively, so Pasta's own windows are included (marked `own`); its
//! overlays aren't open yet when the list is taken, and the hidden picker
//! isn't visible.

/// Captures a single window by id, without windows in front of it.
pub fn capture(id: u32) -> Result<image::RgbaImage, String> {
    let window = xcap::Window::all()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|w| w.id().ok() == Some(id))
        .ok_or("window no longer exists")?;
    window.capture_image().map_err(|e| e.to_string())
}

/// Windows smaller than this (in desktop units) are ignored.
const MIN_SIZE: f64 = 40.0;

#[derive(Debug, Clone)]
pub struct WindowInfo {
    /// System window id (CGWindowID on macOS, HWND on Windows).
    pub id: u32,
    pub app: String,
    pub title: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub own: bool,
}

#[cfg(target_os = "macos")]
pub fn visible_windows() -> Vec<WindowInfo> {
    macos::visible_windows()
}

#[cfg(target_os = "windows")]
pub fn visible_windows() -> Vec<WindowInfo> {
    windows::visible_windows()
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;

    use objc2_core_foundation::{CFDictionary, CFNumber, CFNumberType, CFString, CGRect};
    use objc2_core_graphics::{
        CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
    };

    use super::{MIN_SIZE, WindowInfo};

    /// Window layer of ordinary application windows; menus, the menu bar,
    /// the Dock and overlays use higher layers.
    const NORMAL_LAYER: i32 = 0;

    pub fn visible_windows() -> Vec<WindowInfo> {
        let own_pid = std::process::id() as i32;
        let options =
            CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
        // 0 = no relative window.
        let Some(list) = CGWindowListCopyWindowInfo(options, 0) else {
            return Vec::new();
        };

        // The list is ordered front to back.
        (0..list.count())
            .filter_map(|i| {
                // SAFETY: the array holds CFDictionary entries and outlives `dict`.
                let dict = unsafe { (list.value_at_index(i) as *const CFDictionary).as_ref()? };
                if number(dict, "kCGWindowLayer")? != NORMAL_LAYER {
                    return None;
                }
                let bounds = rect(dict, "kCGWindowBounds")?;
                Some(WindowInfo {
                    own: number(dict, "kCGWindowOwnerPID")? == own_pid,
                    id: number(dict, "kCGWindowNumber")? as u32,
                    app: string(dict, "kCGWindowOwnerName").unwrap_or_default(),
                    title: string(dict, "kCGWindowName").unwrap_or_default(),
                    x: bounds.origin.x,
                    y: bounds.origin.y,
                    width: bounds.size.width,
                    height: bounds.size.height,
                })
            })
            .filter(|w| w.width >= MIN_SIZE && w.height >= MIN_SIZE)
            .collect()
    }

    fn value(dict: &CFDictionary, key: &str) -> Option<*const c_void> {
        let key = CFString::from_str(key);
        // SAFETY: looking up a CFString key in a live dictionary.
        let value = unsafe { dict.value((&*key as *const CFString).cast()) };
        (!value.is_null()).then_some(value)
    }

    fn number(dict: &CFDictionary, key: &str) -> Option<i32> {
        let number = value(dict, key)? as *const CFNumber;
        let mut out: i32 = 0;
        // SAFETY: the value for these keys is a CFNumber.
        let ok = unsafe { (*number).value(CFNumberType::IntType, (&mut out as *mut i32).cast()) };
        ok.then_some(out)
    }

    fn string(dict: &CFDictionary, key: &str) -> Option<String> {
        let string = value(dict, key)? as *const CFString;
        // SAFETY: the value for these keys is a CFString.
        Some(unsafe { (*string).to_string() })
    }

    fn rect(dict: &CFDictionary, key: &str) -> Option<CGRect> {
        let bounds = value(dict, key)? as *const CFDictionary;
        let mut out = CGRect::default();
        // SAFETY: the bounds value is a CGRect dictionary representation.
        let ok = unsafe { CGRectMakeWithDictionaryRepresentation(Some(&*bounds), &mut out) };
        ok.then_some(out)
    }
}

#[cfg(target_os = "windows")]
mod windows {
    //! Top-level windows via `EnumWindows`. xcap's own list skips every window
    //! of the current process, which hid Pasta's editor from window capture.
    //! The filters follow xcap (and WebRTC, which it is based on).

    use std::collections::HashMap;
    use std::ffi::c_void;

    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GWL_EXSTYLE, GetClassNameW, GetWindowLongPtrW, GetWindowThreadProcessId,
        InternalGetWindowText, IsIconic, IsWindowVisible, WS_EX_TOOLWINDOW,
    };
    use windows_sys::core::BOOL;

    use super::{MIN_SIZE, WindowInfo};

    pub fn visible_windows() -> Vec<WindowInfo> {
        let own_pid = std::process::id();
        // App names (the executable's file description) for foreign windows,
        // as xcap reads them; xcap has no entries for our own windows.
        let app_names: HashMap<u32, String> = xcap::Window::all()
            .unwrap_or_default()
            .iter()
            .filter_map(|w| Some((w.id().ok()?, w.app_name().unwrap_or_default())))
            .collect();

        // EnumWindows walks the top-level windows front to back.
        top_level_windows()
            .into_iter()
            .filter_map(|hwnd| {
                let pid = window_pid(hwnd);
                let own = pid == own_pid;
                let title = window_title(hwnd);
                if !is_candidate(hwnd, own, &title) {
                    return None;
                }
                let bounds = frame_bounds(hwnd)?;
                let id = hwnd as usize as u32;
                let app = if own {
                    "Pasta".to_owned()
                } else {
                    app_names.get(&id).cloned().unwrap_or_default()
                };
                Some(WindowInfo {
                    id,
                    app,
                    title,
                    x: f64::from(bounds.left),
                    y: f64::from(bounds.top),
                    width: f64::from(bounds.right - bounds.left),
                    height: f64::from(bounds.bottom - bounds.top),
                    own,
                })
            })
            .filter(|w| w.width >= MIN_SIZE && w.height >= MIN_SIZE)
            .collect()
    }

    fn top_level_windows() -> Vec<HWND> {
        unsafe extern "system" fn collect(hwnd: HWND, state: LPARAM) -> BOOL {
            // SAFETY: `state` is the `&mut Vec<HWND>` passed below, alive for
            // the whole (synchronous) EnumWindows call.
            let list = unsafe { &mut *(state as *mut Vec<HWND>) };
            list.push(hwnd);
            1
        }
        let mut list: Vec<HWND> = Vec::new();
        // SAFETY: the callback only touches `list`, which outlives the call.
        unsafe { EnumWindows(Some(collect), &mut list as *mut Vec<HWND> as LPARAM) };
        list
    }

    /// Visible, not minimized, not cloaked, and not a shell or helper window.
    fn is_candidate(hwnd: HWND, own: bool, title: &str) -> bool {
        // SAFETY: plain queries on a window handle; a stale handle just fails.
        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return false;
            }
            let class = class_name(hwnd);
            if class.is_empty() || class == "Progman" || class == "Button" {
                return false;
            }
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            // Tool windows without a title are helpers, except the taskbar.
            // Pasta's own windows are always kept.
            if !own
                && ex_style & WS_EX_TOOLWINDOW != 0
                && class != "Shell_TrayWnd"
                && title.is_empty()
            {
                return false;
            }
        }
        !is_cloaked(hwnd)
    }

    fn window_pid(hwnd: HWND) -> u32 {
        let mut pid = 0;
        // SAFETY: writes the process id into `pid`.
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        pid
    }

    fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        // SAFETY: the buffer length is passed along.
        let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..len.max(0) as usize])
    }

    /// The title, read without sending WM_GETTEXT: safe for our own windows,
    /// whose message loop may be busy, and for hung foreign windows.
    fn window_title(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        // SAFETY: the buffer length is passed along.
        let len = unsafe { InternalGetWindowText(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..len.max(0) as usize])
    }

    fn is_cloaked(hwnd: HWND) -> bool {
        let mut cloaked = 0u32;
        // SAFETY: DWMWA_CLOAKED fills a u32.
        let hr = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED as u32,
                (&mut cloaked as *mut u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            )
        };
        hr >= 0 && cloaked != 0
    }

    /// The visible frame, without the invisible resize borders.
    fn frame_bounds(hwnd: HWND) -> Option<RECT> {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        // SAFETY: DWMWA_EXTENDED_FRAME_BOUNDS fills a RECT.
        let hr = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                (&mut rect as *mut RECT).cast::<c_void>(),
                size_of::<RECT>() as u32,
            )
        };
        (hr >= 0 && rect.right > rect.left && rect.bottom > rect.top).then_some(rect)
    }
}

#[cfg(test)]
mod tests {
    /// Manual check: `cargo test list_windows -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn list_windows() {
        for w in super::visible_windows() {
            println!(
                "{:<24} {:>5.0} × {:<5.0} at {:.0},{:.0}",
                w.app, w.width, w.height, w.x, w.y
            );
        }
    }
}
