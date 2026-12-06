//! Sharing the finished image through the system's share sheet: Mail,
//! Messages, AirDrop … on macOS; Outlook, WhatsApp, Teams, Nearby Sharing …
//! on Windows.
//!
//! Both share sheets take files, so the PNG is written to a temporary folder
//! first. Files there are removed after a day; until then mail drafts and
//! messengers can still read them.

use std::{
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use tauri::{WebviewWindow, ipc::Request};

use crate::export::{err, path_header, raw_body};

const SHARE_DIR_NAME: &str = "Pasta-Teilen";
const KEEP_FILES: Duration = Duration::from_secs(24 * 60 * 60);
/// Header with the share button's rectangle ("x,y,width,height" in CSS
/// pixels); the macOS share menu opens next to it.
const ANCHOR_HEADER: &str = "x-pasta-anchor";

/// Point rectangle in the web view (origin top left).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Anchor {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Writes the PNG (raw body) under the file name from the path header and
/// opens the share sheet for it.
#[tauri::command]
pub async fn share_png(window: WebviewWindow, request: Request<'_>) -> Result<(), String> {
    let file_name = PathBuf::from(path_header(&request)?);
    let file_name = file_name.file_name().ok_or("missing file name")?;
    let anchor = request
        .headers()
        .get(ANCHOR_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_anchor)
        .unwrap_or_default();

    let dir = std::env::temp_dir().join(SHARE_DIR_NAME);
    std::fs::create_dir_all(&dir).map_err(err)?;
    remove_old_files(&dir);
    let path = dir.join(file_name);
    std::fs::write(&path, raw_body(&request)?).map_err(err)?;
    log::info!("sharing {}", path.display());

    show(window, path, anchor)
}

fn parse_anchor(value: &str) -> Option<Anchor> {
    let parts: Vec<f64> = value
        .split(',')
        .map(|p| p.trim().parse().ok())
        .collect::<Option<_>>()?;
    match parts[..] {
        [x, y, width, height] if parts.iter().all(|v| v.is_finite()) => Some(Anchor {
            x,
            y,
            width,
            height,
        }),
        _ => None,
    }
}

fn remove_old_files(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > KEEP_FILES);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(target_os = "macos")]
fn show(window: WebviewWindow, path: PathBuf, anchor: Anchor) -> Result<(), String> {
    window
        .with_webview(move |webview| {
            // SAFETY: on macOS `inner()` is the page's WKWebView, an NSView;
            // `with_webview` runs this on the main thread.
            let view = unsafe { &*(webview.inner() as *const objc2_app_kit::NSView) };
            mac::show_picker(view, &path, anchor);
        })
        .map_err(err)
}

#[cfg(target_os = "windows")]
fn show(window: WebviewWindow, path: PathBuf, _anchor: Anchor) -> Result<(), String> {
    // Resolving the StorageFile blocks, so it happens here (worker thread)
    // and not on the UI thread.
    let file = win::storage_file(&path).map_err(err)?;
    let title = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Pasta".into());
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let result = target
                .hwnd()
                .map_err(err)
                .and_then(|hwnd| win::show_share_ui(hwnd.0, file, &title).map_err(err));
            if let Err(e) = result {
                log::error!("share sheet: {e}");
            }
        })
        .map_err(err)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn show(_window: WebviewWindow, _path: PathBuf, _anchor: Anchor) -> Result<(), String> {
    Err("Teilen wird auf diesem System nicht unterstützt".into())
}

#[cfg(target_os = "macos")]
mod mac {
    use std::{cell::RefCell, path::Path};

    use objc2::{MainThreadMarker, rc::Retained, runtime::AnyObject};
    use objc2_app_kit::{NSSharingServicePicker, NSView};
    use objc2_foundation::{NSArray, NSPoint, NSRect, NSRectEdge, NSSize, NSString, NSURL};

    use super::Anchor;

    thread_local! {
        /// The open picker; kept alive while its menu is shown.
        static PICKER: RefCell<Option<Retained<NSSharingServicePicker>>> = const { RefCell::new(None) };
    }

    pub fn show_picker(view: &NSView, path: &Path, anchor: Anchor) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        let item: Retained<AnyObject> = url.into();
        let items = NSArray::from_retained_slice(&[item]);
        // SAFETY: the items are file URLs, which the picker accepts.
        let picker = unsafe { NSSharingServicePicker::initWithItems(mtm.alloc(), &items) };
        // WKWebView is flipped, so the CSS rectangle can be used as is and
        // MaxY is the button's lower edge.
        let rect = NSRect::new(
            NSPoint::new(anchor.x, anchor.y),
            NSSize::new(anchor.width, anchor.height),
        );
        picker.showRelativeToRect_ofView_preferredEdge(rect, view, NSRectEdge::MaxY);
        PICKER.with(|p| *p.borrow_mut() = Some(picker));
    }
}

#[cfg(target_os = "windows")]
mod win {
    use std::{cell::RefCell, ffi::c_void, path::Path};

    use windows::{
        ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager},
        Foundation::TypedEventHandler,
        Storage::{IStorageItem, StorageFile},
        Win32::{
            Foundation::HWND,
            System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize},
            UI::Shell::IDataTransferManagerInterop,
        },
        core::{AgileReference, HSTRING, Interface, Ref, Result, factory},
    };
    use windows_collections::IIterable;

    thread_local! {
        /// Manager and handler of the last share; the handler is replaced
        /// each time so it always hands over the current file.
        static HANDLER: RefCell<Option<(DataTransferManager, i64)>> = const { RefCell::new(None) };
    }

    /// The file as WinRT object, wrapped so it can cross threads.
    pub fn storage_file(path: &Path) -> Result<AgileReference<StorageFile>> {
        // Already initialised threads report S_FALSE or RPC_E_CHANGED_MODE;
        // either way WinRT is usable.
        let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?.join()?;
        AgileReference::new(&file)
    }

    pub fn show_share_ui(
        hwnd: *mut c_void,
        file: AgileReference<StorageFile>,
        title: &str,
    ) -> Result<()> {
        let hwnd = HWND(hwnd);
        let interop = factory::<DataTransferManager, IDataTransferManagerInterop>()?;
        let manager: DataTransferManager = unsafe { interop.GetForWindow(hwnd)? };

        HANDLER.with(|h| {
            if let Some((old, token)) = h.borrow_mut().take() {
                let _ = old.RemoveDataRequested(token);
            }
        });
        let title = HSTRING::from(title);
        let token = manager.DataRequested(&TypedEventHandler::new(
            move |_: Ref<DataTransferManager>, args: Ref<DataRequestedEventArgs>| {
                let Some(args) = args.as_ref() else {
                    return Ok(());
                };
                let data = args.Request()?.Data()?;
                data.Properties()?.SetTitle(&title)?;
                let items: IIterable<IStorageItem> = vec![Some(file.resolve()?.cast()?)].into();
                data.SetStorageItemsReadOnly(&items)
            },
        ))?;
        HANDLER.with(|h| *h.borrow_mut() = Some((manager, token)));

        unsafe { interop.ShowShareUIForWindow(hwnd) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchor_parsing() {
        assert_eq!(
            parse_anchor("10, 20.5,30,40"),
            Some(Anchor {
                x: 10.0,
                y: 20.5,
                width: 30.0,
                height: 40.0
            })
        );
        assert_eq!(parse_anchor("1,2,3"), None);
        assert_eq!(parse_anchor("a,2,3,4"), None);
        assert_eq!(parse_anchor("NaN,2,3,4"), None);
    }

    #[test]
    fn anchor_rejects_wrong_counts_and_infinite_values() {
        assert_eq!(parse_anchor(""), None);
        assert_eq!(parse_anchor("1,2,3,4,5"), None);
        assert_eq!(parse_anchor("1,2,,4"), None);
        assert_eq!(parse_anchor("inf,2,3,4"), None);
        assert_eq!(parse_anchor("1,2,3,-inf"), None);
    }

    #[test]
    fn anchor_accepts_negative_and_fractional_positions() {
        // A button can lie partly outside the visible area when scrolled.
        assert_eq!(
            parse_anchor("-5.5,0,1e2,0.25"),
            Some(Anchor {
                x: -5.5,
                y: 0.0,
                width: 100.0,
                height: 0.25
            })
        );
    }

    fn file_aged(dir: &Path, name: &str, age: Duration) -> PathBuf {
        let path = dir.join(name);
        let file = std::fs::File::create(&path).unwrap();
        file.set_modified(SystemTime::now() - age).unwrap();
        path
    }

    #[test]
    fn removes_only_files_older_than_a_day() {
        let dir = tempfile::tempdir().unwrap();
        let old = file_aged(dir.path(), "alt.png", KEEP_FILES + Duration::from_secs(60));
        let fresh = file_aged(dir.path(), "neu.png", Duration::from_secs(60));
        let almost = file_aged(dir.path(), "fast.png", KEEP_FILES - Duration::from_secs(60));
        remove_old_files(dir.path());
        assert!(!old.exists());
        assert!(fresh.exists());
        assert!(almost.exists());
    }

    #[test]
    fn files_from_the_future_are_kept() {
        // A clock set back must not delete what was just shared.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("zukunft.png");
        let file = std::fs::File::create(&path).unwrap();
        file.set_modified(SystemTime::now() + Duration::from_secs(3600))
            .unwrap();
        remove_old_files(dir.path());
        assert!(path.exists());
    }

    #[test]
    fn a_missing_folder_is_no_error() {
        let dir = tempfile::tempdir().unwrap();
        remove_old_files(&dir.path().join("gibt-es-nicht"));
    }

    #[test]
    fn old_subfolders_are_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("ordner");
        std::fs::create_dir(&sub).unwrap();
        std::fs::File::open(&sub)
            .and_then(|f| f.set_modified(SystemTime::now() - KEEP_FILES * 2))
            .ok();
        remove_old_files(dir.path());
        assert!(sub.exists());
    }
}
