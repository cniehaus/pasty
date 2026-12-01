//! Inserting text into another app: remember which app was active, bring
//! it back to the front, put the text on the clipboard and simulate
//! Cmd+V / Ctrl+V. The previous clipboard content (text or image) is put
//! back afterwards.
//!
//! On macOS, simulating keys needs the "Accessibility" permission
//! (System Settings → Privacy & Security → Accessibility). Without it the
//! text stays on the clipboard and the user pastes it themselves.

use std::{thread, time::Duration};

/// Time for the target app to come to the front before pasting.
const ACTIVATE_DELAY: Duration = Duration::from_millis(180);
/// Time for the target app to read the clipboard before it is restored.
const RESTORE_DELAY: Duration = Duration::from_millis(900);
/// Time for the target app to insert the text before the cursor moves.
const CURSOR_DELAY: Duration = Duration::from_millis(150);

/// The app (macOS: process id) or window (Windows: HWND) to paste into.
#[derive(Debug, Clone, Copy)]
pub struct Target(isize);

/// What happened when inserting.
pub enum Outcome {
    Pasted,
    /// Text is on the clipboard, but keys couldn't be simulated.
    OnClipboard,
}

/// What to insert.
pub enum Content {
    Text(String),
    /// RGBA pixels.
    Image {
        width: usize,
        height: usize,
        bytes: Vec<u8>,
    },
}

/// Puts a snippet's text into `target`: clipboard, activate, paste, then
/// the previous clipboard comes back. Not recorded in the history. Blocks
/// for about a second; call it off the main thread.
///
/// `back`: afterwards move the cursor this many characters to the left
/// (espanso's `$|$` marks where the cursor should end up).
pub fn insert(text: &str, target: Option<Target>, back: usize) -> Result<Outcome, String> {
    crate::history::suppress(true);
    let result = paste(Content::Text(text.to_string()), target, true, back);
    // The restored clipboard must not count as a new copy either.
    thread::sleep(Duration::from_millis(600));
    crate::history::suppress(false);
    result
}

/// Pastes a history entry; it stays on the clipboard (and moves to the
/// top of the history), as one expects from a clipboard manager.
pub fn insert_content(content: Content, target: Option<Target>) -> Result<Outcome, String> {
    paste(content, target, false, 0)
}

fn paste(
    content: Content,
    target: Option<Target>,
    restore: bool,
    back: usize,
) -> Result<Outcome, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let previous = restore.then(|| Saved::take(&mut clipboard));
    match content {
        Content::Text(text) => clipboard.set_text(text),
        Content::Image {
            width,
            height,
            bytes,
        } => clipboard.set_image(arboard::ImageData {
            width,
            height,
            bytes: bytes.into(),
        }),
    }
    .map_err(|e| e.to_string())?;

    if !can_send_keys(true) {
        // Leave it on the clipboard; the user pastes it.
        log::debug!("paste: no permission to send keys, left on the clipboard");
        return Ok(Outcome::OnClipboard);
    }
    log::debug!("paste: into {target:?}, restore clipboard: {restore}");
    if let Some(target) = target {
        activate(target);
    }
    thread::sleep(ACTIVATE_DELAY);
    send_paste();
    if back > 0 {
        // Let the app insert the text before moving the cursor.
        thread::sleep(CURSOR_DELAY);
        platform::send_left(back);
    }
    if let Some(previous) = previous {
        thread::sleep(RESTORE_DELAY);
        previous.restore(&mut clipboard);
    }
    Ok(Outcome::Pasted)
}

/// Clipboard content saved before inserting (text and images only).
enum Saved {
    Text(String),
    Image(arboard::ImageData<'static>),
    Nothing,
}

impl Saved {
    fn take(clipboard: &mut arboard::Clipboard) -> Self {
        if let Ok(text) = clipboard.get_text() {
            Saved::Text(text)
        } else if let Ok(image) = clipboard.get_image() {
            Saved::Image(image.to_owned_img())
        } else {
            Saved::Nothing
        }
    }

    fn restore(self, clipboard: &mut arboard::Clipboard) {
        let result = match self {
            Saved::Text(text) => clipboard.set_text(text),
            Saved::Image(image) => clipboard.set_image(image),
            Saved::Nothing => clipboard.clear(),
        };
        if let Err(e) = result {
            log::warn!("clipboard not restored: {e}");
        }
    }
}

// ---------------------------------------------------------------- macOS ---

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::c_void;

    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
    use objc2_core_foundation::{CFBoolean, CFDictionary, CFString, kCFBooleanTrue};
    use objc2_core_graphics::{CGEvent, CGEventField, CGEventFlags, CGEventTapLocation};

    use super::Target;
    use crate::expander::OWN_EVENT_MARK;

    /// Virtual key codes (kVK_…); the same on all keyboard layouts.
    const KEY_V: u16 = 9;
    const KEY_DELETE: u16 = 51;
    const KEY_LEFT: u16 = 123;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    }

    pub fn frontmost() -> Option<Target> {
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        let pid = app.processIdentifier();
        // Pasta itself (e.g. the editor) is not a target.
        (pid > 0 && pid as u32 != std::process::id()).then_some(Target(pid as isize))
    }

    pub fn activate(target: Target) {
        if let Some(app) =
            NSRunningApplication::runningApplicationWithProcessIdentifier(target.0 as i32)
        {
            app.activateWithOptions(NSApplicationActivationOptions::empty());
        }
    }

    /// With `prompt`, macOS shows its dialog leading to the settings (and
    /// lists Pasta there) when the permission is missing.
    pub fn can_send_keys(prompt: bool) -> bool {
        if unsafe { AXIsProcessTrusted() } {
            return true;
        }
        if prompt {
            // The key's value is the name of kAXTrustedCheckOptionPrompt.
            let key = CFString::from_static_str("AXTrustedCheckOptionPrompt");
            if let Some(yes) = unsafe { kCFBooleanTrue } {
                let options = CFDictionary::<CFString, CFBoolean>::from_slices(&[&*key], &[yes]);
                unsafe { AXIsProcessTrustedWithOptions(&*options as *const _ as *const c_void) };
            }
        }
        false
    }

    /// Presses and releases a key; marked so the expander ignores it.
    fn tap_key(code: u16, flags: CGEventFlags) {
        for down in [true, false] {
            if let Some(event) = CGEvent::new_keyboard_event(None, code, down) {
                CGEvent::set_flags(Some(&event), flags);
                CGEvent::set_integer_value_field(
                    Some(&event),
                    CGEventField::EventSourceUserData,
                    OWN_EVENT_MARK,
                );
                CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
            }
        }
    }

    pub fn send_paste() {
        tap_key(KEY_V, CGEventFlags::MaskCommand);
    }

    pub fn send_backspaces(count: usize) {
        for _ in 0..count {
            tap_key(KEY_DELETE, CGEventFlags::empty());
        }
    }

    pub fn send_left(count: usize) {
        for _ in 0..count {
            tap_key(KEY_LEFT, CGEventFlags::empty());
        }
    }
}

// -------------------------------------------------------------- Windows ---

#[cfg(target_os = "windows")]
mod platform {
    use std::mem::size_of;

    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{
            INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
            SendInput, VIRTUAL_KEY, VK_BACK, VK_CONTROL, VK_LEFT, VK_V,
        },
        WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow},
    };

    use super::Target;

    pub fn frontmost() -> Option<Target> {
        let hwnd = unsafe { GetForegroundWindow() };
        (!hwnd.is_null()).then_some(Target(hwnd as isize))
    }

    pub fn activate(target: Target) {
        unsafe { SetForegroundWindow(target.0 as _) };
    }

    /// Windows needs no permission for simulated keys.
    pub fn can_send_keys(_prompt: bool) -> bool {
        true
    }

    fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn send(inputs: &[INPUT]) {
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<INPUT>() as i32,
            )
        };
    }

    pub fn send_backspaces(count: usize) {
        for _ in 0..count {
            send(&[key(VK_BACK, false), key(VK_BACK, true)]);
        }
    }

    pub fn send_left(count: usize) {
        // Arrow keys are extended keys; without the flag some apps see the
        // numpad's 4.
        let arrow = |up: bool| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VK_LEFT,
                    wScan: 0,
                    dwFlags: KEYEVENTF_EXTENDEDKEY | if up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        for _ in 0..count {
            send(&[arrow(false), arrow(true)]);
        }
    }

    pub fn send_paste() {
        send(&[
            key(VK_CONTROL, false),
            key(VK_V, false),
            key(VK_V, true),
            key(VK_CONTROL, true),
        ]);
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::Target;
    pub fn frontmost() -> Option<Target> {
        None
    }
    pub fn activate(_target: Target) {}
    pub fn can_send_keys(_prompt: bool) -> bool {
        false
    }
    pub fn send_paste() {}
    pub fn send_backspaces(_count: usize) {}
    pub fn send_left(_count: usize) {}
}

use platform::send_paste;
pub use platform::{activate, can_send_keys, frontmost, send_backspaces};
