//! Text expansion while typing: Pasta watches the keyboard system-wide and
//! replaces a snippet's trigger (e.g. `@@gruss`) with its text.
//!
//! How it works:
//! 1. A keyboard listener (macOS: event tap, Windows: low-level keyboard
//!    hook) passes every typed character to the [`Matcher`].
//! 2. When the last typed characters are a trigger, Pasta deletes them
//!    (simulated Backspace) and asks the picker page to insert the snippet:
//!    it fills in variables, asks for input fields if there are any, and
//!    pastes the text (see [`crate::picker`], [`crate::paste`]).
//!
//! Only typed characters are kept, at most [`BUFFER_LEN`], and only in
//! memory. macOS sends no key events from password fields ("secure input").
//!
//! A trigger fires as soon as it is complete. If it is the start of a longer
//! trigger (`@@mfg` and `@@mfg2`), it waits for a space or punctuation.

use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// Typed characters kept for matching.
const BUFFER_LEN: usize = 64;
/// Marks key events Pasta sends itself, so the listener ignores them
/// (macOS; on Windows, simulated keys carry the "injected" flag instead).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const OWN_EVENT_MARK: i64 = 0x7061_7374; // "past"
/// Sent to the picker page, which inserts the snippet.
const EXPAND_EVENT: &str = "expand";

/// A complete trigger was typed.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Hit {
    pub trigger: String,
    /// Space or punctuation typed after an ambiguous trigger; it was
    /// deleted along with the trigger and is typed again after the text.
    pub separator: Option<String>,
}

/// What the keyboard listener reports.
#[derive(Debug)]
pub enum Key {
    /// Characters produced by a key press.
    Text(String),
    Backspace,
    /// Anything that moves the cursor or ends the input: arrows, Enter,
    /// Escape, shortcuts with Cmd/Ctrl, mouse clicks.
    Reset,
}

/// A trigger and espanso's word options for it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerSpec {
    pub trigger: String,
    /// Only after a space, punctuation or the start (`word`, `left_word`).
    #[serde(default)]
    pub left_word: bool,
    /// Only when a space or punctuation follows (`word`, `right_word`); that
    /// character is typed again after the text.
    #[serde(default)]
    pub right_word: bool,
}

/// Finds triggers at the end of what was typed.
#[derive(Debug, Default)]
pub struct Matcher {
    buffer: String,
    triggers: Vec<TriggerSpec>,
    /// Complete trigger waiting for a separator: it is the start of a
    /// longer one, or must end at a word boundary.
    pending: Option<String>,
}

/// Characters that end a word (like espanso's default word separators).
fn is_separator(c: char) -> bool {
    c.is_whitespace() || (c.is_ascii_punctuation() && c != '@' && c != '_')
}

impl Matcher {
    pub fn set_triggers(&mut self, mut triggers: Vec<TriggerSpec>) {
        triggers.retain(|t| !t.trigger.trim().is_empty());
        // Longest first, so "@@mfg2" wins over "@@mfg".
        triggers.sort_by_key(|t| std::cmp::Reverse(t.trigger.chars().count()));
        triggers.dedup_by(|a, b| a.trigger == b.trigger);
        self.triggers = triggers;
        self.reset();
    }

    pub fn reset(&mut self) {
        self.buffer.clear();
        self.pending = None;
    }

    pub fn feed(&mut self, key: Key) -> Option<Hit> {
        match key {
            Key::Reset => {
                self.reset();
                None
            }
            Key::Backspace => {
                self.buffer.pop();
                self.pending = self
                    .match_at_end()
                    .filter(|spec| self.waits_for_separator(spec))
                    .map(|spec| spec.trigger.clone());
                None
            }
            Key::Text(text) => {
                let mut hit = None;
                for c in text.chars() {
                    if let Some(h) = self.feed_char(c) {
                        hit = Some(h);
                    }
                }
                hit
            }
        }
    }

    /// Whether the text before the trigger at the end of the buffer is a
    /// word boundary (separator or start of what was typed).
    fn starts_word(&self, trigger: &str) -> bool {
        let before = &self.buffer[..self.buffer.len() - trigger.len()];
        before.chars().next_back().is_none_or(is_separator)
    }

    fn feed_char(&mut self, c: char) -> Option<Hit> {
        if let Some(trigger) = self.pending.take()
            && is_separator(c)
            && self.buffer.ends_with(&trigger)
            && !self.triggers.iter().any(|t| {
                t.trigger
                    .strip_prefix(&trigger)
                    .is_some_and(|suffix| suffix.starts_with(c))
            })
        {
            self.buffer.clear();
            return Some(Hit {
                trigger,
                separator: Some(c.to_string()),
            });
        }
        self.buffer.push(c);
        if self.buffer.chars().count() > BUFFER_LEN {
            let cut = self.buffer.char_indices().nth(1).map_or(0, |(i, _)| i);
            self.buffer.drain(..cut);
        }
        let spec = self.match_at_end()?;
        let trigger = spec.trigger.clone();
        if self.waits_for_separator(spec) {
            self.pending = Some(trigger);
            None
        } else {
            self.buffer.clear();
            Some(Hit {
                trigger,
                separator: None,
            })
        }
    }

    fn match_at_end(&self) -> Option<&TriggerSpec> {
        self.triggers.iter().find(|t| {
            self.buffer.ends_with(t.trigger.as_str())
                && (!t.left_word || self.starts_word(&t.trigger))
        })
    }

    fn waits_for_separator(&self, spec: &TriggerSpec) -> bool {
        spec.right_word
            || self.triggers.iter().any(|t| {
                t.trigger.len() > spec.trigger.len() && t.trigger.starts_with(&spec.trigger)
            })
    }
}

/// Shared between the listener thread and the commands.
#[derive(Default)]
pub struct ExpanderState {
    matcher: Mutex<Matcher>,
    enabled: AtomicBool,
    /// Set while Pasta deletes and pastes; keys are ignored meanwhile.
    busy: AtomicBool,
}

/// Starts the keyboard listener on its own thread (runs for the app's life).
pub fn start(app: &AppHandle) {
    let app = app.clone();
    thread::Builder::new()
        .name("pasta-expander".into())
        .spawn(move || platform::listen(app))
        .expect("expander thread");
}

/// Called by the listener for every key press.
fn on_key(app: &AppHandle, key: Key) {
    let state = app.state::<ExpanderState>();
    if !state.enabled.load(Ordering::Relaxed) || state.busy.load(Ordering::Relaxed) {
        return;
    }
    let Some(hit) = state.matcher.lock().unwrap().feed(key) else {
        return;
    };
    let Some(target) = crate::paste::frontmost() else {
        return;
    };
    state.busy.store(true, Ordering::Relaxed);
    let app = app.clone();
    // Never block the listener: macOS disables slow event taps.
    thread::spawn(move || {
        let count = hit.trigger.chars().count() + usize::from(hit.separator.is_some());
        if let Some(id) = crate::picker::begin_expansion(&app, target, count) {
            log::debug!("trigger typed ({} chars)", hit.trigger.chars().count());
            thread::sleep(Duration::from_millis(40));
            #[derive(Serialize)]
            struct ExpansionEvent {
                id: u64,
                #[serde(flatten)]
                hit: Hit,
            }
            if app
                .emit_to("picker", EXPAND_EVENT, &ExpansionEvent { id, hit })
                .is_err()
            {
                crate::picker::discard_expansion(&app, id);
            }
        }
        app.state::<ExpanderState>()
            .busy
            .store(false, Ordering::Relaxed);
    });
}

/// The picker page sends the triggers of all usable snippets after loading
/// them, and whether expansion is switched on.
#[tauri::command]
pub fn set_triggers(app: AppHandle, triggers: Vec<TriggerSpec>, enabled: bool) {
    // Sync commands run on the main thread: a good moment to re-read the
    // keyboard layout (it may have been switched).
    #[cfg(target_os = "macos")]
    platform::dead_keys::refresh();
    let state = app.state::<ExpanderState>();
    state.matcher.lock().unwrap().set_triggers(triggers);
    state.enabled.store(enabled, Ordering::Relaxed);
}

// ---------------------------------------------------------------- macOS ---

#[cfg(target_os = "macos")]
mod platform {
    use std::{
        ffi::c_void,
        ptr::NonNull,
        sync::{Mutex, OnceLock},
        thread,
        time::Duration,
    };

    use objc2_core_foundation::{CFMachPort, CFRetained, CFRunLoop, kCFRunLoopCommonModes};
    use objc2_core_graphics::{
        CGEvent, CGEventField, CGEventFlags, CGEventTapLocation, CGEventTapOptions,
        CGEventTapPlacement, CGEventTapProxy, CGEventType, CGPreflightListenEventAccess,
        CGRequestListenEventAccess,
    };
    use tauri::AppHandle;

    use super::{Key, OWN_EVENT_MARK, on_key};

    /// Key codes (kVK_…) that end the current word or move the cursor.
    const RESET_KEYS: [i64; 11] = [36, 48, 53, 76, 115, 116, 119, 121, 123, 124, 125];
    const KEY_DELETE: i64 = 51;
    const KEY_UP: i64 = 126;

    struct Tap {
        app: AppHandle,
        port: OnceLock<CFRetained<CFMachPort>>,
    }
    // The tap is only used on the listener thread.
    unsafe impl Send for Tap {}
    unsafe impl Sync for Tap {}

    pub fn listen(app: AppHandle) {
        // Listening needs "Input Monitoring"; ask once, then wait for it.
        if !CGPreflightListenEventAccess() {
            CGRequestListenEventAccess();
        }
        loop {
            if CGPreflightListenEventAccess() && run_tap(&app) {
                return;
            }
            thread::sleep(Duration::from_secs(5));
        }
    }

    /// Creates the event tap and runs it; returns false if that failed.
    fn run_tap(app: &AppHandle) -> bool {
        let tap: &'static Tap = Box::leak(Box::new(Tap {
            app: app.clone(),
            port: OnceLock::new(),
        }));
        let mask = (1u64 << CGEventType::KeyDown.0)
            | (1u64 << CGEventType::LeftMouseDown.0)
            | (1u64 << CGEventType::RightMouseDown.0);
        let port = unsafe {
            CGEvent::tap_create(
                CGEventTapLocation::SessionEventTap,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::ListenOnly,
                mask,
                Some(callback),
                tap as *const Tap as *mut c_void,
            )
        };
        let Some(port) = port else {
            log::warn!("expander: event tap not available");
            return false;
        };
        let Some(source) = CFMachPort::new_run_loop_source(None, Some(&port), 0) else {
            return false;
        };
        let Some(run_loop) = CFRunLoop::current() else {
            return false;
        };
        run_loop.add_source(Some(&source), unsafe { kCFRunLoopCommonModes });
        CGEvent::tap_enable(&port, true);
        let _ = tap.port.set(port);
        log::info!("expander: listening");
        CFRunLoop::run();
        true
    }

    unsafe extern "C-unwind" fn callback(
        _proxy: CGEventTapProxy,
        kind: CGEventType,
        event: NonNull<CGEvent>,
        user_info: *mut c_void,
    ) -> *mut CGEvent {
        let tap = unsafe { &*(user_info as *const Tap) };
        let event_ref = unsafe { event.as_ref() };
        match kind {
            // macOS switches off taps that are too slow; switch it on again.
            CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput => {
                if let Some(port) = tap.port.get() {
                    CGEvent::tap_enable(port, true);
                }
            }
            CGEventType::LeftMouseDown | CGEventType::RightMouseDown => {
                on_key(&tap.app, Key::Reset)
            }
            CGEventType::KeyDown => {
                let own = CGEvent::integer_value_field(
                    Some(event_ref),
                    CGEventField::EventSourceUserData,
                );
                if own != OWN_EVENT_MARK {
                    on_key(&tap.app, key_of(event_ref));
                }
            }
            _ => {}
        }
        event.as_ptr()
    }

    fn key_of(event: &CGEvent) -> Key {
        let code = CGEvent::integer_value_field(Some(event), CGEventField::KeyboardEventKeycode);
        let flags = CGEvent::flags(Some(event));
        if flags.intersects(CGEventFlags::MaskCommand | CGEventFlags::MaskControl) {
            return Key::Reset;
        }
        if code == KEY_DELETE {
            return Key::Backspace;
        }
        if code == KEY_UP || RESET_KEYS.contains(&code) {
            return Key::Reset;
        }
        let mut buffer = [0u16; 8];
        let mut length = 0;
        unsafe {
            CGEvent::keyboard_get_unicode_string(
                Some(event),
                buffer.len() as _,
                &mut length,
                buffer.as_mut_ptr(),
            )
        };
        let text = String::from_utf16_lossy(&buffer[..(length as usize).min(buffer.len())]);
        if text.chars().any(char::is_control) {
            return Key::Reset;
        }
        // A dead key (^, ´, ` on German keyboards) gives no text, and the
        // next key only its own character: the app composes "ê" or "^"
        // itself. So Pasta remembers the accent: Space after it gives the
        // accent; a letter after it counts as that letter.
        if text.is_empty() {
            let modifiers = carbon_modifiers(flags);
            *DEAD_PENDING.lock().unwrap() = dead_keys::accent(code as u16, modifiers);
            return Key::Text(String::new());
        }
        if let Some(accent) = DEAD_PENDING.lock().unwrap().take()
            && text == " "
        {
            return Key::Text(accent);
        }
        Key::Text(text)
    }

    /// Accent of a dead key waiting for the next key.
    static DEAD_PENDING: Mutex<Option<String>> = Mutex::new(None);

    /// Shift and Option as Carbon modifier bits (shifted by 8), as
    /// UCKeyTranslate expects them.
    fn carbon_modifiers(flags: CGEventFlags) -> u8 {
        let mut m = 0;
        if flags.contains(CGEventFlags::MaskShift) {
            m |= 0x02;
        }
        if flags.contains(CGEventFlags::MaskAlternate) {
            m |= 0x08;
        }
        m
    }

    /// Which keys of the current keyboard layout are dead keys, and their
    /// accent. Built on the main thread (the input source functions must
    /// run there) and read by the listener thread.
    pub mod dead_keys {
        use std::{collections::HashMap, ffi::c_void, sync::Mutex};

        static TABLE: Mutex<Option<HashMap<(u16, u8), String>>> = Mutex::new(None);

        const KEY_ACTION_DOWN: u16 = 0;
        const NO_DEAD_KEYS: u32 = 1;
        const MODIFIERS: [u8; 4] = [0x00, 0x02, 0x08, 0x0A];

        #[link(name = "Carbon", kind = "framework")]
        unsafe extern "C" {
            fn TISCopyCurrentKeyboardLayoutInputSource() -> *mut c_void;
            fn TISGetInputSourceProperty(source: *mut c_void, key: *const c_void) -> *const c_void;
            static kTISPropertyUnicodeKeyLayoutData: *const c_void;
            fn LMGetKbdType() -> u8;
            #[allow(clippy::too_many_arguments)]
            fn UCKeyTranslate(
                layout: *const c_void,
                key_code: u16,
                key_action: u16,
                modifier_key_state: u32,
                keyboard_type: u32,
                options: u32,
                dead_key_state: *mut u32,
                max_length: usize,
                actual_length: *mut usize,
                chars: *mut u16,
            ) -> i32;
        }

        #[link(name = "CoreFoundation", kind = "framework")]
        unsafe extern "C" {
            fn CFDataGetBytePtr(data: *const c_void) -> *const u8;
            fn CFRelease(cf: *const c_void);
        }

        /// Re-reads the dead keys of the current layout. Main thread only.
        pub fn refresh() {
            let table = unsafe { read_layout() };
            let mut current = TABLE.lock().unwrap();
            // Logged only when it changes (start, other layout), not at
            // every reload of the snippets.
            if table != *current
                && let Some(t) = &table
            {
                log::info!("expander: {} dead key(s) in the keyboard layout", t.len());
            }
            *current = table;
        }

        pub fn accent(code: u16, modifiers: u8) -> Option<String> {
            TABLE
                .lock()
                .unwrap()
                .as_ref()?
                .get(&(code, modifiers))
                .cloned()
        }

        unsafe fn read_layout() -> Option<HashMap<(u16, u8), String>> {
            unsafe {
                let source = TISCopyCurrentKeyboardLayoutInputSource();
                if source.is_null() {
                    return None;
                }
                let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
                let mut table = HashMap::new();
                if !data.is_null() {
                    let layout = CFDataGetBytePtr(data) as *const c_void;
                    let keyboard = u32::from(LMGetKbdType());
                    for code in 0..128u16 {
                        for modifiers in MODIFIERS {
                            let translate = |options: u32, state: &mut u32| {
                                let mut chars = [0u16; 4];
                                let mut length = 0usize;
                                UCKeyTranslate(
                                    layout,
                                    code,
                                    KEY_ACTION_DOWN,
                                    u32::from(modifiers),
                                    keyboard,
                                    options,
                                    state,
                                    chars.len(),
                                    &mut length,
                                    chars.as_mut_ptr(),
                                );
                                String::from_utf16_lossy(&chars[..length.min(chars.len())])
                            };
                            // A dead key gives no text but leaves a state.
                            let mut state = 0;
                            let text = translate(0, &mut state);
                            if text.is_empty() && state != 0 {
                                let accent = translate(NO_DEAD_KEYS, &mut 0);
                                if !accent.is_empty() {
                                    table.insert((code, modifiers), accent);
                                }
                            }
                        }
                    }
                }
                CFRelease(source);
                Some(table)
            }
        }
    }
}

// -------------------------------------------------------------- Windows ---

#[cfg(target_os = "windows")]
mod platform {
    use std::{
        ptr::null,
        sync::{Mutex, OnceLock},
    };

    use tauri::AppHandle;
    use windows_sys::Win32::{
        Foundation::{LPARAM, LRESULT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, GetKeyboardLayout, ToUnicodeEx, VK_BACK, VK_CAPITAL, VK_CONTROL,
                VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT,
                VK_PRIOR, VK_RETURN, VK_RIGHT, VK_RWIN, VK_SHIFT, VK_TAB, VK_UP,
            },
            WindowsAndMessaging::{
                CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId,
                KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, SetWindowsHookExW, WH_KEYBOARD_LL,
                WH_MOUSE_LL, WM_KEYDOWN, WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
            },
        },
    };

    use super::{Key, on_key};

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// Accent of a dead key (^, `, ´) waiting for the next key. Pasta
    /// doesn't let Windows combine it (that would disturb typing), so it
    /// keeps track itself: Space after a dead key gives the accent.
    static DEAD_KEY: Mutex<Option<String>> = Mutex::new(None);

    pub fn listen(app: AppHandle) {
        let _ = APP.set(app);
        unsafe {
            let module = GetModuleHandleW(null());
            let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), module, 0);
            let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0);
            if keyboard.is_null() || mouse.is_null() {
                log::error!("expander: keyboard hook not available");
                return;
            }
            log::info!("expander: listening");
            // Hooks are called through this thread's message loop.
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {}
        }
    }

    fn pressed(vk: u16) -> bool {
        unsafe { GetAsyncKeyState(vk as i32) as u16 & 0x8000 != 0 }
    }

    unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        let message = wparam as u32;
        if code >= 0 && (message == WM_KEYDOWN || message == WM_SYSKEYDOWN) {
            let info = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
            // Ignore simulated keys (Pasta's own and other tools').
            if info.flags & LLKHF_INJECTED == 0
                && let Some(app) = APP.get()
            {
                on_key(app, key_of(info));
            }
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
    }

    unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        let message = wparam as u32;
        if code >= 0
            && (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN)
            && let Some(app) = APP.get()
        {
            on_key(app, Key::Reset);
        }
        unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
    }

    fn key_of(info: &KBDLLHOOKSTRUCT) -> Key {
        let vk = info.vkCode as u16;
        if vk == VK_BACK {
            return Key::Backspace;
        }
        let resets = [
            VK_RETURN, VK_TAB, VK_ESCAPE, VK_LEFT, VK_RIGHT, VK_UP, VK_DOWN, VK_HOME, VK_END,
            VK_PRIOR, VK_NEXT, VK_DELETE, VK_LWIN, VK_RWIN,
        ];
        if resets.contains(&vk) {
            return Key::Reset;
        }
        let ctrl = pressed(VK_CONTROL);
        let alt = pressed(VK_MENU);
        // Ctrl without Alt is a shortcut. Ctrl+Alt is AltGr (e.g. @ on
        // German keyboards) and produces characters.
        if ctrl && !alt {
            return Key::Reset;
        }
        let mut state = [0u8; 256];
        for key in [VK_SHIFT, VK_CONTROL, VK_MENU] {
            if pressed(key) {
                state[key as usize] = 0x80;
            }
        }
        if unsafe { GetAsyncKeyState(VK_CAPITAL as i32) } & 1 != 0 {
            state[VK_CAPITAL as usize] = 0x01;
        }
        let layout = unsafe {
            GetKeyboardLayout(GetWindowThreadProcessId(
                GetForegroundWindow(),
                std::ptr::null_mut(),
            ))
        };
        let mut buffer = [0u16; 8];
        // Flag 4: don't change the keyboard state, so dead keys (^, ´)
        // keep working in the app.
        let n = unsafe {
            ToUnicodeEx(
                info.vkCode,
                info.scanCode,
                state.as_ptr(),
                buffer.as_mut_ptr(),
                buffer.len() as i32,
                4,
                layout,
            )
        };
        if n < 0 {
            // Dead key: the buffer holds its accent.
            *DEAD_KEY.lock().unwrap() = Some(String::from_utf16_lossy(&buffer[..1]));
            return Key::Text(String::new());
        }
        if n == 0 {
            // No character (Shift alone, F-keys …): no change.
            return Key::Text(String::new());
        }
        let text = String::from_utf16_lossy(&buffer[..n as usize]);
        if let Some(accent) = DEAD_KEY.lock().unwrap().take() {
            // Space after a dead key types the accent itself. Other keys
            // give an accented letter (ê), counted as the plain letter.
            if text == " " {
                return Key::Text(accent);
            }
        }
        if text.chars().any(char::is_control) {
            Key::Reset
        } else {
            Key::Text(text)
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    pub fn listen(_app: tauri::AppHandle) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matcher(triggers: &[&str]) -> Matcher {
        let mut m = Matcher::default();
        m.set_triggers(
            triggers
                .iter()
                .map(|t| TriggerSpec {
                    trigger: t.to_string(),
                    left_word: false,
                    right_word: false,
                })
                .collect(),
        );
        m
    }

    fn word_matcher(trigger: &str, left_word: bool, right_word: bool) -> Matcher {
        let mut m = Matcher::default();
        m.set_triggers(vec![TriggerSpec {
            trigger: trigger.into(),
            left_word,
            right_word,
        }]);
        m
    }

    fn typed(m: &mut Matcher, text: &str) -> Option<Hit> {
        let mut hit = None;
        for c in text.chars() {
            if let Some(h) = m.feed(Key::Text(c.to_string())) {
                hit = Some(h);
            }
        }
        hit
    }

    #[test]
    fn fires_when_complete() {
        let mut m = matcher(&["@@gruss"]);
        assert_eq!(typed(&mut m, "Hallo @@grus"), None);
        assert_eq!(
            typed(&mut m, "s"),
            Some(Hit {
                trigger: "@@gruss".into(),
                separator: None
            })
        );
        // Buffer is cleared: typing on doesn't fire again.
        assert_eq!(typed(&mut m, " x"), None);
    }

    #[test]
    fn backspace_and_reset() {
        let mut m = matcher(&["@@ab"]);
        typed(&mut m, "@@ax");
        m.feed(Key::Backspace);
        assert!(typed(&mut m, "b").is_some());
        typed(&mut m, "@@a");
        m.feed(Key::Reset);
        assert_eq!(typed(&mut m, "b"), None);
    }

    #[test]
    fn ambiguous_waits_for_separator() {
        let mut m = matcher(&["@@mfg", "@@mfg2"]);
        assert_eq!(typed(&mut m, "@@mfg"), None);
        assert_eq!(
            typed(&mut m, " "),
            Some(Hit {
                trigger: "@@mfg".into(),
                separator: Some(" ".into())
            })
        );
        assert_eq!(
            typed(&mut m, "@@mfg2"),
            Some(Hit {
                trigger: "@@mfg2".into(),
                separator: None
            })
        );
    }

    #[test]
    fn punctuation_can_continue_a_longer_trigger() {
        for (input, trigger, separator) in [
            ("ab-c", "ab-c", None),
            ("ab.", "ab", Some(".")),
            ("ab ", "ab", Some(" ")),
            ("ab:c", "ab:c", None),
        ] {
            let mut m = matcher(&["ab", "ab-c", "ab:c"]);
            assert_eq!(
                typed(&mut m, input),
                Some(Hit {
                    trigger: trigger.into(),
                    separator: separator.map(str::to_string),
                }),
                "{input:?}"
            );
        }
    }

    #[test]
    fn backspace_restores_a_pending_word_or_prefix() {
        for mut m in [matcher(&["ab", "abc"]), word_matcher("ab", true, true)] {
            assert_eq!(typed(&mut m, "abx"), None);
            assert_eq!(m.feed(Key::Backspace), None);
            assert_eq!(
                typed(&mut m, " "),
                Some(Hit {
                    trigger: "ab".into(),
                    separator: Some(" ".into()),
                })
            );
        }
    }

    #[test]
    fn long_input_is_trimmed() {
        let mut m = matcher(&["@@x"]);
        typed(&mut m, &"ä".repeat(200));
        assert!(typed(&mut m, "@@x").is_some());
    }

    #[test]
    fn dead_key_does_not_reset() {
        // ";e^" on a German keyboard: ^ is a dead key (no text), the
        // following Space delivers "^".
        let mut m = matcher(&[";e^"]);
        typed(&mut m, ";e");
        assert_eq!(m.feed(Key::Text(String::new())), None);
        assert!(m.feed(Key::Text("^".into())).is_some());
    }

    #[test]
    fn whole_words_only() {
        // word: true, like espanso's "alh" → "although".
        let mut m = word_matcher("alh", true, true);
        assert_eq!(typed(&mut m, "Walhalla "), None);
        assert_eq!(typed(&mut m, "x alh"), None);
        assert_eq!(
            typed(&mut m, " "),
            Some(Hit {
                trigger: "alh".into(),
                separator: Some(" ".into())
            })
        );
        // At the very start and before punctuation.
        let mut m = word_matcher("alh", true, true);
        assert!(typed(&mut m, "alh,").is_some());
    }

    #[test]
    fn left_and_right_word() {
        // left_word: not inside a word, but fires right away.
        let mut m = word_matcher("ing", true, false);
        assert_eq!(typed(&mut m, "sing"), None);
        assert!(typed(&mut m, " ing").is_some());
        // right_word: anywhere, but only when the word ends.
        let mut m = word_matcher("ing", false, true);
        assert_eq!(typed(&mut m, "sing"), None);
        assert!(typed(&mut m, ".").is_some());
    }
    fn hit(trigger: &str, separator: Option<&str>) -> Option<Hit> {
        Some(Hit {
            trigger: trigger.into(),
            separator: separator.map(str::to_string),
        })
    }

    #[test]
    fn aliases_fire_like_the_main_trigger() {
        let mut m = matcher(&["@@mfg", ";mfg"]);
        assert_eq!(typed(&mut m, "x;mfg"), hit(";mfg", None));
        assert_eq!(typed(&mut m, "@@mfg"), hit("@@mfg", None));
    }

    #[test]
    fn triggers_are_case_sensitive() {
        let mut m = matcher(&["@@Gruss"]);
        assert_eq!(typed(&mut m, "@@gruss @@GRUSS"), None);
        assert_eq!(typed(&mut m, "@@Gruss"), hit("@@Gruss", None));
    }

    #[test]
    fn the_longest_trigger_ending_here_wins() {
        // "abc" and its suffix "bc": typing "abc" must pick "abc".
        let mut m = matcher(&["bc", "abc"]);
        assert_eq!(typed(&mut m, "abc"), hit("abc", None));
        assert_eq!(typed(&mut m, "xbc"), hit("bc", None));
    }

    #[test]
    fn unicode_and_emoji_triggers() {
        let mut m = matcher(&["ßß", "🍝!", "@@grüße"]);
        assert_eq!(typed(&mut m, "Straßß"), hit("ßß", None));
        assert_eq!(typed(&mut m, "🍝!"), hit("🍝!", None));
        assert_eq!(typed(&mut m, "@@grüße"), hit("@@grüße", None));
    }

    #[test]
    fn a_unicode_trigger_after_a_word_boundary() {
        let mut m = word_matcher("äh", true, true);
        assert_eq!(typed(&mut m, "Mäh "), None);
        assert_eq!(typed(&mut m, "äh!"), hit("äh", Some("!")));
    }

    #[test]
    fn at_sign_and_underscore_belong_to_words() {
        assert!(!is_separator('@'));
        assert!(!is_separator('_'));
        assert!(!is_separator('a'));
        assert!(!is_separator('ä'));
        for c in [
            ' ', '\t', '\n', '.', ',', ';', ':', '!', '?', '-', '(', ')', '"', '/',
        ] {
            assert!(is_separator(c), "{c:?}");
        }
        // A word trigger is not complete before "_" or "@".
        let mut m = word_matcher("mfg", true, true);
        assert_eq!(typed(&mut m, "mfg_"), None);
        assert_eq!(typed(&mut m, " mfg@"), None);
    }

    #[test]
    fn a_word_trigger_after_at_or_underscore_is_inside_a_word() {
        let mut m = word_matcher("mfg", true, false);
        assert_eq!(typed(&mut m, "@mfg"), None);
        assert_eq!(typed(&mut m, " _mfg"), None);
        assert_eq!(typed(&mut m, "(mfg"), hit("mfg", None));
    }

    #[test]
    fn a_pending_trigger_is_dropped_by_another_letter() {
        let mut m = matcher(&["@@mfg", "@@mfg2"]);
        assert_eq!(typed(&mut m, "@@mfgx "), None);
        assert_eq!(typed(&mut m, "@@mfg3."), None);
    }

    #[test]
    fn reset_drops_a_pending_trigger() {
        let mut m = matcher(&["ab", "abc"]);
        assert_eq!(typed(&mut m, "ab"), None);
        m.feed(Key::Reset);
        assert_eq!(typed(&mut m, " "), None);
        assert_eq!(typed(&mut m, "c"), None);
    }

    #[test]
    fn only_the_last_separator_char_after_a_pending_trigger_counts() {
        // Two separators: the first one fires, the second is typed normally.
        let mut m = matcher(&["ab", "abc"]);
        assert_eq!(typed(&mut m, "ab"), None);
        assert_eq!(m.feed(Key::Text(", ".into())), hit("ab", Some(",")));
        assert_eq!(typed(&mut m, "x"), None);
    }

    #[test]
    fn a_trigger_inside_a_multi_character_key_text_fires() {
        // E.g. an input method delivering several characters at once.
        let mut m = matcher(&["@@ok"]);
        assert_eq!(m.feed(Key::Text("x@@ok".into())), hit("@@ok", None));
    }

    #[test]
    fn backspace_in_an_empty_buffer_is_harmless() {
        let mut m = matcher(&["ab"]);
        for _ in 0..3 {
            assert_eq!(m.feed(Key::Backspace), None);
        }
        assert_eq!(typed(&mut m, "ab"), hit("ab", None));
    }

    #[test]
    fn backspace_after_a_hit_does_not_bring_it_back() {
        let mut m = matcher(&["ab"]);
        assert!(typed(&mut m, "ab").is_some());
        m.feed(Key::Backspace);
        assert_eq!(typed(&mut m, "b"), None);
    }

    #[test]
    fn empty_and_blank_triggers_are_ignored() {
        let mut m = matcher(&["", "   ", "x"]);
        assert_eq!(typed(&mut m, "   "), None);
        assert_eq!(typed(&mut m, "x"), hit("x", None));
    }

    #[test]
    fn duplicate_triggers_are_kept_once() {
        let mut m = matcher(&["ab", "ab", "ab"]);
        assert_eq!(m.triggers.len(), 1);
        assert_eq!(typed(&mut m, "ab"), hit("ab", None));
    }

    #[test]
    fn new_triggers_clear_what_was_typed() {
        let mut m = matcher(&["abc"]);
        typed(&mut m, "ab");
        m.set_triggers(vec![TriggerSpec {
            trigger: "abc".into(),
            left_word: false,
            right_word: false,
        }]);
        assert_eq!(typed(&mut m, "c"), None);
    }

    #[test]
    fn no_triggers_never_fire() {
        let mut m = matcher(&[]);
        assert_eq!(typed(&mut m, "@@gruss "), None);
    }

    #[test]
    fn a_trigger_of_exactly_the_buffer_length_still_fires() {
        let long: String = "x".repeat(BUFFER_LEN);
        let mut m = matcher(&[&long]);
        assert_eq!(typed(&mut m, &format!("abc{long}")), hit(&long, None));
    }

    #[test]
    fn trigger_specs_read_espanso_word_options_from_json() {
        let spec: TriggerSpec =
            serde_json::from_str(r#"{"trigger":"alh","leftWord":true}"#).unwrap();
        assert_eq!(
            spec,
            TriggerSpec {
                trigger: "alh".into(),
                left_word: true,
                right_word: false
            }
        );
    }
}
