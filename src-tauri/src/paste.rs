//! Inserting text into another app: remember which app was active, bring
//! it back to the front, put the text on the clipboard and simulate
//! Cmd+V / Ctrl+V. The previous clipboard content (text or image) is put
//! back afterwards.
//!
//! On macOS, simulating keys needs the "Accessibility" permission
//! (System Settings → Privacy & Security → Accessibility). Without it the
//! text stays on the clipboard and the user pastes it themselves.

mod clipboard;

use std::{sync::Mutex, thread, time::Duration};

/// Time for the target app to come to the front before pasting.
const ACTIVATE_DELAY: Duration = Duration::from_millis(180);
/// Time for the target app to read the clipboard before it is restored.
const RESTORE_DELAY: Duration = Duration::from_millis(900);
/// Time for the target app to insert the text before the cursor moves.
const CURSOR_DELAY: Duration = Duration::from_millis(150);

/// Serializes Pasta's own paste operations, including their delayed restores.
static PASTE_LOCK: Mutex<()> = Mutex::new(());

pub enum Fallback {
    Permission,
    Focus,
    InputRejected,
}

pub enum Outcome {
    Pasted,
    OnClipboard(Fallback),
    ClipboardChanged,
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

/// Inserts text, restoring the original clipboard if it still belongs to us.
pub fn insert(text: String, target: Option<Target>, back: usize) -> Result<Outcome, String> {
    paste(Content::Text(text), target, true, back)
}

/// History entries stay on the clipboard, ready to be pasted again.
pub fn insert_content(content: Content, target: Option<Target>) -> Result<Outcome, String> {
    paste(content, target, false, 0)
}

fn paste(
    content: Content,
    target: Option<Target>,
    restore: bool,
    back: usize,
) -> Result<Outcome, String> {
    let _operation = PASTE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let original = clipboard::revision();
    let target = ready_target(target);
    if clipboard::revision() != original {
        return Ok(Outcome::ClipboardChanged);
    }
    let temporary = match (&content, &target) {
        (Content::Text(text), Ok(_)) if restore => {
            let Some(temporary) = clipboard::Temporary::put(text, original)? else {
                return Ok(Outcome::ClipboardChanged);
            };
            Some(temporary)
        }
        _ => {
            put_on_clipboard(content)?;
            None
        }
    };
    let revision = temporary
        .as_ref()
        .map_or_else(clipboard::revision, |t| t.revision);
    let target = match target {
        Ok(target) => target,
        Err(reason) => return Ok(Outcome::OnClipboard(reason)),
    };

    if clipboard::revision() != revision {
        return Ok(Outcome::ClipboardChanged);
    }
    if !platform::is_frontmost(target) {
        return Ok(Outcome::OnClipboard(Fallback::Focus));
    }
    if !platform::send_paste(target) {
        return Ok(Outcome::OnClipboard(Fallback::InputRejected));
    }
    if back > 0 {
        thread::sleep(CURSOR_DELAY);
        if platform::is_frontmost(target) && clipboard::revision() == revision {
            let _ = platform::send_left(target, back);
        }
    }

    if let Some(temporary) = temporary {
        thread::sleep(RESTORE_DELAY);
        if let Err(e) = temporary.restore() {
            log::warn!("clipboard not restored: {e}");
        }
    }
    Ok(Outcome::Pasted)
}

fn ready_target(target: Option<Target>) -> Result<Target, Fallback> {
    if !can_send_keys(true) {
        return Err(Fallback::Permission);
    }
    let target = target.ok_or(Fallback::Focus)?;
    confirm_focus(
        || platform::is_frontmost(target),
        platform::pasta_is_frontmost,
        || {
            if !activate(target) {
                return false;
            }
            thread::sleep(ACTIVATE_DELAY);
            true
        },
    )
    .then_some(target)
    .ok_or(Fallback::Focus)
}

/// Only reactivate while Pasta owns the foreground, then verify the result.
fn confirm_focus(
    target_is_frontmost: impl Fn() -> bool,
    pasta_is_frontmost: impl FnOnce() -> bool,
    activate_target: impl FnOnce() -> bool,
) -> bool {
    target_is_frontmost() || (pasta_is_frontmost() && activate_target() && target_is_frontmost())
}

fn put_on_clipboard(content: Content) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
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
    .map_err(|e| e.to_string())
}

/// Delete the trigger only in the target captured when it was recognized.
pub fn delete_trigger(target: Target, count: usize) -> bool {
    let Ok(_operation) = PASTE_LOCK.try_lock() else {
        return false;
    };
    can_send_keys(false)
        && platform::is_frontmost(target)
        && platform::send_backspaces(target, count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn focus_transferred_only_from_pasta_to_the_confirmed_target() {
        assert!(confirm_focus(|| true, || unreachable!(), || unreachable!()));
        assert!(!confirm_focus(|| false, || false, || unreachable!()));
        assert!(!confirm_focus(|| false, || true, || false));
        assert!(!confirm_focus(|| false, || true, || true));

        let target = Cell::new(false);
        assert!(confirm_focus(
            || target.get(),
            || true,
            || {
                target.set(true);
                true
            }
        ));
    }
}

// ---------------------------------------------------------------- macOS ---

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::c_void;

    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
    use objc2_core_foundation::{CFBoolean, CFDictionary, CFString, kCFBooleanTrue};
    use objc2_core_graphics::{CGEvent, CGEventField, CGEventFlags};

    use crate::expander::OWN_EVENT_MARK;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Target(i32);

    /// Virtual key codes (kVK_…); the same on all keyboard layouts.
    const KEY_V: u16 = 9;
    const KEY_DELETE: u16 = 51;
    const KEY_LEFT: u16 = 123;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    }

    fn foreground_pid() -> Option<i32> {
        Some(
            NSWorkspace::sharedWorkspace()
                .frontmostApplication()?
                .processIdentifier(),
        )
    }

    pub fn frontmost() -> Option<Target> {
        let pid = foreground_pid()?;
        (pid > 0 && pid as u32 != std::process::id()).then_some(Target(pid))
    }

    pub fn is_frontmost(target: Target) -> bool {
        frontmost() == Some(target)
    }

    pub fn pasta_is_frontmost() -> bool {
        foreground_pid().is_some_and(|pid| pid as u32 == std::process::id())
    }

    pub fn activate(target: Target) -> bool {
        NSRunningApplication::runningApplicationWithProcessIdentifier(target.0)
            .is_some_and(|app| app.activateWithOptions(NSApplicationActivationOptions::empty()))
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
    fn tap_key(target: Target, code: u16, flags: CGEventFlags) -> bool {
        let (Some(down), Some(up)) = (
            CGEvent::new_keyboard_event(None, code, true),
            CGEvent::new_keyboard_event(None, code, false),
        ) else {
            return false;
        };
        for event in [&down, &up] {
            CGEvent::set_flags(Some(event), flags);
            CGEvent::set_integer_value_field(
                Some(event),
                CGEventField::EventSourceUserData,
                OWN_EVENT_MARK,
            );
            CGEvent::post_to_pid(target.0, Some(event));
        }
        true
    }

    pub fn send_paste(target: Target) -> bool {
        is_frontmost(target) && tap_key(target, KEY_V, CGEventFlags::MaskCommand)
    }

    pub fn send_backspaces(target: Target, count: usize) -> bool {
        (0..count)
            .all(|_| is_frontmost(target) && tap_key(target, KEY_DELETE, CGEventFlags::empty()))
    }

    pub fn send_left(target: Target, count: usize) -> bool {
        (0..count).all(|_| is_frontmost(target) && tap_key(target, KEY_LEFT, CGEventFlags::empty()))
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
        WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow},
    };

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Target {
        hwnd: isize,
        pid: u32,
    }

    fn foreground() -> Option<Target> {
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0;
        let thread = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        (thread != 0 && pid != 0).then_some(Target {
            hwnd: hwnd as isize,
            pid,
        })
    }

    pub fn frontmost() -> Option<Target> {
        foreground().filter(|target| target.pid != std::process::id())
    }

    pub fn is_frontmost(target: Target) -> bool {
        frontmost() == Some(target)
    }

    pub fn pasta_is_frontmost() -> bool {
        foreground().is_some_and(|target| target.pid == std::process::id())
    }

    pub fn activate(target: Target) -> bool {
        if is_frontmost(target) {
            return true;
        }
        let mut pid = 0;
        let hwnd = target.hwnd as _;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid) != 0
                && pid == target.pid
                && SetForegroundWindow(hwnd) != 0
        }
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

    fn send(inputs: &[INPUT]) -> u32 {
        unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<INPUT>() as i32,
            )
        }
    }

    pub fn send_backspaces(target: Target, count: usize) -> bool {
        let inputs = [key(VK_BACK, false), key(VK_BACK, true)].repeat(count);
        is_frontmost(target) && send(&inputs) as usize == inputs.len()
    }

    pub fn send_left(target: Target, count: usize) -> bool {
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
        let inputs = [arrow(false), arrow(true)].repeat(count);
        is_frontmost(target) && send(&inputs) as usize == inputs.len()
    }

    pub fn send_paste(target: Target) -> bool {
        if !is_frontmost(target) {
            return false;
        }
        let inputs = [
            key(VK_CONTROL, false),
            key(VK_V, false),
            key(VK_V, true),
            key(VK_CONTROL, true),
        ];
        let sent = send(&inputs) as usize;
        if sent > 0 && sent < inputs.len() {
            // Release keys whose key-up event was rejected with the suffix.
            if sent == 2 {
                let _ = send(&[inputs[2]]);
            }
            let _ = send(&[inputs[3]]);
        }
        sent == inputs.len()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Target;
    pub fn frontmost() -> Option<Target> {
        None
    }
    pub fn activate(_target: Target) -> bool {
        false
    }
    pub fn is_frontmost(_target: Target) -> bool {
        false
    }
    pub fn pasta_is_frontmost() -> bool {
        false
    }
    pub fn can_send_keys(_prompt: bool) -> bool {
        false
    }
    pub fn send_paste(_target: Target) -> bool {
        false
    }
    pub fn send_backspaces(_target: Target, _count: usize) -> bool {
        false
    }
    pub fn send_left(_target: Target, _count: usize) -> bool {
        false
    }
}

pub use platform::{Target, activate, can_send_keys, frontmost};
