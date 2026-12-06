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
    paste_with(
        &mut NativePaste,
        &PASTE_LOCK,
        content,
        target,
        restore,
        back,
    )
}

/// Native operations sit behind this boundary so timing and focus changes
/// can be tested without borrowing the user's clipboard or sending keys.
trait PasteBackend {
    type Target: Copy;
    type Temporary;

    fn revision(&self) -> isize;
    fn ready_target(&mut self, target: Option<Self::Target>) -> Result<Self::Target, Fallback>;
    fn put_temporary(
        &mut self,
        text: &str,
        expected: isize,
    ) -> Result<Option<(isize, Self::Temporary)>, String>;
    fn put_on_clipboard(&mut self, content: Content) -> Result<(), String>;
    fn is_frontmost(&self, target: Self::Target) -> bool;
    fn send_paste(&mut self, target: Self::Target) -> bool;
    fn send_left(&mut self, target: Self::Target, count: usize) -> bool;
    fn wait(&mut self, duration: Duration);
    fn restore(&mut self, temporary: Self::Temporary) -> Result<(), String>;
}

fn paste_with<B: PasteBackend>(
    backend: &mut B,
    lock: &Mutex<()>,
    content: Content,
    target: Option<B::Target>,
    restore: bool,
    back: usize,
) -> Result<Outcome, String> {
    let _operation = lock.lock().unwrap_or_else(|e| e.into_inner());
    let original = backend.revision();
    let target = backend.ready_target(target);
    if backend.revision() != original {
        return Ok(Outcome::ClipboardChanged);
    }
    let (revision, temporary) = match (&content, &target) {
        (Content::Text(text), Ok(_)) if restore => {
            let Some((revision, temporary)) = backend.put_temporary(text, original)? else {
                return Ok(Outcome::ClipboardChanged);
            };
            (revision, Some(temporary))
        }
        _ => {
            backend.put_on_clipboard(content)?;
            (backend.revision(), None)
        }
    };
    let target = match target {
        Ok(target) => target,
        Err(reason) => return Ok(Outcome::OnClipboard(reason)),
    };

    if backend.revision() != revision {
        return Ok(Outcome::ClipboardChanged);
    }
    if !backend.is_frontmost(target) {
        return Ok(Outcome::OnClipboard(Fallback::Focus));
    }
    if !backend.send_paste(target) {
        return Ok(Outcome::OnClipboard(Fallback::InputRejected));
    }
    if back > 0 {
        backend.wait(CURSOR_DELAY);
        if backend.is_frontmost(target) && backend.revision() == revision {
            let _ = backend.send_left(target, back);
        }
    }

    if let Some(temporary) = temporary {
        backend.wait(RESTORE_DELAY);
        // The native restore checks again at the actual write boundary.
        if backend.revision() == revision
            && let Err(e) = backend.restore(temporary)
        {
            log::warn!("clipboard not restored: {e}");
        }
    }
    Ok(Outcome::Pasted)
}

struct NativePaste;

impl PasteBackend for NativePaste {
    type Target = Target;
    type Temporary = clipboard::Temporary;

    fn revision(&self) -> isize {
        clipboard::revision()
    }

    fn ready_target(&mut self, target: Option<Target>) -> Result<Target, Fallback> {
        ready_target(target)
    }

    fn put_temporary(
        &mut self,
        text: &str,
        expected: isize,
    ) -> Result<Option<(isize, Self::Temporary)>, String> {
        Ok(clipboard::Temporary::put(text, expected)?
            .map(|temporary| (temporary.revision, temporary)))
    }

    fn put_on_clipboard(&mut self, content: Content) -> Result<(), String> {
        put_on_clipboard(content)
    }

    fn is_frontmost(&self, target: Target) -> bool {
        platform::is_frontmost(target)
    }

    fn send_paste(&mut self, target: Target) -> bool {
        platform::send_paste(target)
    }

    fn send_left(&mut self, target: Target, count: usize) -> bool {
        platform::send_left(target, count)
    }

    fn wait(&mut self, duration: Duration) {
        thread::sleep(duration);
    }

    fn restore(&mut self, temporary: Self::Temporary) -> Result<(), String> {
        temporary.restore()
    }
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

    struct MockPaste<'a> {
        lock: &'a Mutex<()>,
        text: String,
        revision: isize,
        frontmost: u8,
        keys: Vec<(&'static str, u8)>,
        deny_keys: bool,
        switch_on_write: bool,
        on_wait: fn(&mut Self, Duration),
        /// Accessibility permission missing.
        no_permission: bool,
        /// Someone copies while Pasta brings the target to the front.
        copy_while_activating: bool,
        /// The native write sees a newer clipboard and refuses.
        refuse_temporary: bool,
        /// Someone copies right after Pasta's own write.
        copy_after_write: bool,
        fail_restore: bool,
        waits: Vec<Duration>,
    }

    impl<'a> MockPaste<'a> {
        fn new(lock: &'a Mutex<()>) -> Self {
            Self {
                lock,
                text: "original".into(),
                revision: 1,
                frontmost: 1,
                keys: Vec::new(),
                deny_keys: false,
                switch_on_write: false,
                on_wait: |_, _| {},
                no_permission: false,
                copy_while_activating: false,
                refuse_temporary: false,
                copy_after_write: false,
                fail_restore: false,
                waits: Vec::new(),
            }
        }

        fn copy(&mut self, text: &str) {
            self.text = text.into();
            self.revision += 1;
        }

        fn insert(&mut self, text: &str, back: usize) -> Outcome {
            paste_with(
                self,
                self.lock,
                Content::Text(text.into()),
                Some(1),
                true,
                back,
            )
            .unwrap()
        }
    }

    impl PasteBackend for MockPaste<'_> {
        type Target = u8;
        type Temporary = String;

        fn revision(&self) -> isize {
            self.revision
        }
        fn ready_target(&mut self, target: Option<u8>) -> Result<u8, Fallback> {
            if self.copy_while_activating {
                self.copy("copied meanwhile");
            }
            if self.no_permission {
                return Err(Fallback::Permission);
            }
            target
                .filter(|&target| self.is_frontmost(target))
                .ok_or(Fallback::Focus)
        }
        fn put_temporary(
            &mut self,
            text: &str,
            expected: isize,
        ) -> Result<Option<(isize, String)>, String> {
            assert_eq!(expected, self.revision);
            if self.refuse_temporary {
                return Ok(None);
            }
            let previous = self.text.clone();
            self.copy(text);
            let revision = self.revision;
            if self.switch_on_write {
                self.frontmost = 2;
            }
            if self.copy_after_write {
                self.copy("copied meanwhile");
            }
            Ok(Some((revision, previous)))
        }
        fn put_on_clipboard(&mut self, content: Content) -> Result<(), String> {
            match content {
                Content::Text(text) => self.copy(&text),
                Content::Image { width, height, .. } => {
                    self.copy(&format!("image {width}x{height}"))
                }
            }
            Ok(())
        }
        fn is_frontmost(&self, target: u8) -> bool {
            self.frontmost == target
        }
        fn send_paste(&mut self, target: u8) -> bool {
            if self.deny_keys {
                return false;
            }
            self.keys.push(("paste", target));
            true
        }
        fn send_left(&mut self, target: u8, count: usize) -> bool {
            self.keys
                .extend(std::iter::repeat_n(("left", target), count));
            true
        }
        fn wait(&mut self, duration: Duration) {
            assert!(
                self.lock.try_lock().is_err(),
                "another paste could enter during a delay"
            );
            self.waits.push(duration);
            (self.on_wait)(self, duration);
        }
        fn restore(&mut self, temporary: String) -> Result<(), String> {
            if self.fail_restore {
                return Err("pasteboard busy".into());
            }
            self.copy(&temporary);
            Ok(())
        }
    }

    #[test]
    fn restores_after_paste_and_keeps_operations_serialized_during_the_delay() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        assert!(matches!(backend.insert("one", 2), Outcome::Pasted));
        assert_eq!(backend.text, "original");
        assert!(matches!(backend.insert("two", 0), Outcome::Pasted));
        assert_eq!(backend.text, "original");
        assert_eq!(
            backend.keys,
            [("paste", 1), ("left", 1), ("left", 1), ("paste", 1)]
        );
    }

    #[test]
    fn protects_a_newer_clipboard_revision_even_when_text_is_identical() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.on_wait = |backend, duration| {
            assert_eq!(duration, RESTORE_DELAY);
            backend.copy("same text");
        };
        assert!(matches!(backend.insert("same text", 0), Outcome::Pasted));
        assert_eq!(backend.text, "same text");
        assert_eq!(backend.revision, 3);
    }

    #[test]
    fn submits_no_keys_if_focus_changes_after_the_clipboard_write() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.switch_on_write = true;
        assert!(matches!(
            backend.insert("snippet", 0),
            Outcome::OnClipboard(Fallback::Focus)
        ));
        assert!(backend.keys.is_empty());
        assert_eq!(backend.text, "snippet");
    }

    #[test]
    fn explicitly_pasting_a_history_entry_leaves_it_on_the_clipboard() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.on_wait = |_, _| unreachable!("history paste must not wait to restore");
        let result = paste_with(
            &mut backend,
            &lock,
            Content::Text("history entry".into()),
            Some(1),
            false,
            0,
        )
        .unwrap();
        assert!(matches!(result, Outcome::Pasted));
        assert_eq!(backend.keys, [("paste", 1)]);
        assert_eq!(backend.text, "history entry");
    }

    #[test]
    fn does_not_move_the_cursor_in_a_different_window_or_after_rejected_input() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.on_wait = |backend, duration| {
            if duration == CURSOR_DELAY {
                backend.frontmost = 2;
            }
        };
        assert!(matches!(backend.insert("snippet", 2), Outcome::Pasted));
        assert_eq!(backend.keys, [("paste", 1)]);

        backend.frontmost = 1;
        backend.deny_keys = true;
        backend.keys.clear();
        assert!(matches!(
            backend.insert("next", 2),
            Outcome::OnClipboard(Fallback::InputRejected)
        ));
        assert!(backend.keys.is_empty());
        assert_eq!(backend.text, "next");
    }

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
    #[test]
    fn without_permission_the_text_stays_on_the_clipboard() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.no_permission = true;
        assert!(matches!(
            backend.insert("snippet", 3),
            Outcome::OnClipboard(Fallback::Permission)
        ));
        assert!(backend.keys.is_empty());
        assert!(backend.waits.is_empty(), "nothing to restore later");
        assert_eq!(backend.text, "snippet");
    }

    #[test]
    fn without_a_target_the_text_stays_on_the_clipboard() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        let result = paste_with(
            &mut backend,
            &lock,
            Content::Text("snippet".into()),
            None,
            true,
            0,
        )
        .unwrap();
        assert!(matches!(result, Outcome::OnClipboard(Fallback::Focus)));
        assert!(backend.keys.is_empty());
        assert_eq!(backend.text, "snippet");
    }

    #[test]
    fn a_copy_while_activating_the_target_is_never_overwritten() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.copy_while_activating = true;
        assert!(matches!(
            backend.insert("snippet", 0),
            Outcome::ClipboardChanged
        ));
        assert!(backend.keys.is_empty());
        assert_eq!(backend.text, "copied meanwhile");
    }

    #[test]
    fn a_refused_temporary_write_sends_no_keys() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.refuse_temporary = true;
        assert!(matches!(
            backend.insert("snippet", 0),
            Outcome::ClipboardChanged
        ));
        assert!(backend.keys.is_empty());
        assert_eq!(backend.text, "original");
    }

    #[test]
    fn a_copy_right_after_the_write_is_not_pasted_or_restored_over() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.copy_after_write = true;
        assert!(matches!(
            backend.insert("snippet", 0),
            Outcome::ClipboardChanged
        ));
        assert!(backend.keys.is_empty());
        assert_eq!(backend.text, "copied meanwhile");
    }

    #[test]
    fn the_cursor_stays_if_the_clipboard_changed_after_pasting() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.on_wait = |backend, duration| {
            if duration == CURSOR_DELAY {
                backend.copy("new copy");
            }
        };
        assert!(matches!(backend.insert("snippet", 4), Outcome::Pasted));
        assert_eq!(backend.keys, [("paste", 1)]);
        // The newer copy is kept, not replaced by the original.
        assert_eq!(backend.text, "new copy");
    }

    #[test]
    fn waits_for_the_cursor_only_when_it_has_to_move() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.insert("snippet", 0);
        assert_eq!(backend.waits, [RESTORE_DELAY]);
        backend.waits.clear();
        backend.insert("snippet", 1);
        assert_eq!(backend.waits, [CURSOR_DELAY, RESTORE_DELAY]);
    }

    #[test]
    fn a_failed_restore_still_counts_as_pasted() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.fail_restore = true;
        assert!(matches!(backend.insert("snippet", 0), Outcome::Pasted));
        assert_eq!(backend.keys, [("paste", 1)]);
        assert_eq!(backend.text, "snippet");
    }

    #[test]
    fn images_from_the_history_are_pasted_and_stay() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.on_wait = |_, _| unreachable!("images are never restored");
        let image = Content::Image {
            width: 2,
            height: 1,
            bytes: vec![0; 8],
        };
        let result = paste_with(&mut backend, &lock, image, Some(1), false, 0).unwrap();
        assert!(matches!(result, Outcome::Pasted));
        assert_eq!(backend.keys, [("paste", 1)]);
        assert_eq!(backend.text, "image 2x1");
    }

    #[test]
    fn an_image_without_permission_stays_on_the_clipboard() {
        let lock = Mutex::new(());
        let mut backend = MockPaste::new(&lock);
        backend.no_permission = true;
        let image = Content::Image {
            width: 1,
            height: 1,
            bytes: vec![0; 4],
        };
        let result = paste_with(&mut backend, &lock, image, Some(1), false, 0).unwrap();
        assert!(matches!(result, Outcome::OnClipboard(Fallback::Permission)));
        assert_eq!(backend.text, "image 1x1");
    }

    #[test]
    fn a_poisoned_lock_does_not_block_pasting() {
        let lock = Mutex::new(());
        let _ = std::panic::catch_unwind(|| {
            let _guard = lock.lock().unwrap();
            panic!("earlier paste panicked");
        });
        assert!(lock.is_poisoned());
        let mut backend = MockPaste::new(&lock);
        assert!(matches!(backend.insert("snippet", 0), Outcome::Pasted));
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
