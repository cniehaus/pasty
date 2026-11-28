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

/// The app (macOS: process id) or window (Windows: HWND) to paste into.
#[derive(Debug, Clone, Copy)]
pub struct Target(isize);

/// What happened when inserting.
pub enum Outcome {
    Pasted,
    /// Text is on the clipboard, but keys couldn't be simulated.
    OnClipboard,
}

/// Puts `text` into `target`: clipboard, activate, paste, restore. Blocks
/// for about a second; call it off the main thread.
pub fn insert(text: &str, target: Option<Target>) -> Result<Outcome, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let previous = Saved::take(&mut clipboard);
    clipboard.set_text(text).map_err(|e| e.to_string())?;

    if !can_send_keys(true) {
        // Leave the text on the clipboard; the user pastes it.
        return Ok(Outcome::OnClipboard);
    }
    if let Some(target) = target {
        activate(target);
    }
    thread::sleep(ACTIVATE_DELAY);
    send_paste();
    thread::sleep(RESTORE_DELAY);
    previous.restore(&mut clipboard);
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
    use objc2_core_graphics::{CGEvent, CGEventFlags, CGEventTapLocation};

    use super::Target;

    /// Virtual key code of "V" (kVK_ANSI_V); the same on all layouts.
    const KEY_V: u16 = 9;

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

    pub fn send_paste() {
        for down in [true, false] {
            if let Some(event) = CGEvent::new_keyboard_event(None, KEY_V, down) {
                CGEvent::set_flags(Some(&event), CGEventFlags::MaskCommand);
                CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
            }
        }
    }
}

// -------------------------------------------------------------- Windows ---

#[cfg(target_os = "windows")]
mod platform {
    use std::mem::size_of;

    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{
            INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, SendInput, VK_CONTROL,
            VK_V,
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

    pub fn send_paste() {
        let key = |vk, up: bool| INPUT {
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
        };
        let inputs = [
            key(VK_CONTROL, false),
            key(VK_V, false),
            key(VK_V, true),
            key(VK_CONTROL, true),
        ];
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<INPUT>() as i32,
            )
        };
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
}

use platform::send_paste;
pub use platform::{activate, can_send_keys, frontmost};
