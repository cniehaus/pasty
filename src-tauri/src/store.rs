//! In-memory image store.
//!
//! Images never touch the disk until the user saves them. The webviews load
//! them through the custom `pasta://` protocol (see `lib.rs`), which looks
//! them up here by path, e.g. `frozen-0.png` or `capture-3.png`.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
};

use image::RgbaImage;

/// Captures kept for the editor's film strip; older ones are dropped.
pub const MAX_CAPTURES: usize = 20;

/// Full-monitor snapshot shown in a selection overlay (one per monitor).
pub struct FrozenScreen {
    pub image: RgbaImage,
    /// Where the monitor is, to capture the same region again later.
    pub bounds: crate::capture::MonitorBounds,
    /// When the screen was frozen (ms since 1970): the capture time of
    /// every region selected in it.
    pub time: i64,
    /// Windows visible when the screen was frozen, front to back.
    pub windows: Vec<WindowRegion>,
}

/// A window's area in the frozen image, in image pixels.
#[derive(Debug, Clone, serde::Serialize)]
pub struct WindowRegion {
    /// System window id, for capturing the window on its own.
    pub id: u32,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub label: String,
    /// One of Pasta's own windows (e.g. the editor): taken from the frozen
    /// screen, since capturing a webview window on its own can come out
    /// black on Windows.
    pub own: bool,
}

/// A capture in the editor's film strip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct CaptureInfo {
    pub id: u32,
    /// When the picture was taken (ms since 1970); `None` for images that
    /// weren't captured by Pasta just now (e.g. from the clipboard history).
    pub time: Option<i64>,
}

#[derive(Default)]
pub struct ImageStore {
    /// Frozen monitors of the running selection, by overlay index.
    frozen: Mutex<Vec<FrozenScreen>>,
    files: Mutex<HashMap<String, Arc<Vec<u8>>>>,
    next_capture_id: AtomicU32,
    /// Capture ids, oldest first.
    captures: Mutex<Vec<u32>>,
    /// Capture time per capture id, where known.
    times: Mutex<HashMap<u32, i64>>,
    /// Editor annotations per capture (JSON owned by the frontend), so they
    /// survive closing the editor window.
    annotations: Mutex<HashMap<u32, String>>,
}

impl ImageStore {
    /// Replaces the frozen monitors; `pngs[i]` is served as
    /// [`frozen_path`]`(i)`.
    pub fn set_frozen(&self, screens: Vec<FrozenScreen>, pngs: Vec<Vec<u8>>) {
        self.clear_frozen();
        for (index, png) in pngs.into_iter().enumerate() {
            self.insert(frozen_path(index), png);
        }
        *self.frozen.lock().expect("store poisoned") = screens;
    }

    /// Windows of a frozen monitor, front to back.
    pub fn frozen_windows(&self, index: usize) -> Vec<WindowRegion> {
        self.frozen
            .lock()
            .expect("store poisoned")
            .get(index)
            .map(|f| f.windows.clone())
            .unwrap_or_default()
    }

    /// Removes all frozen monitors and returns the one at `index`, if any.
    pub fn take_frozen(&self, index: usize) -> Option<FrozenScreen> {
        let screens = self.clear_frozen();
        screens.into_iter().nth(index)
    }

    /// Removes all frozen monitors and returns them.
    pub fn clear_frozen(&self) -> Vec<FrozenScreen> {
        let screens = std::mem::take(&mut *self.frozen.lock().expect("store poisoned"));
        self.files
            .lock()
            .expect("store poisoned")
            .retain(|path, _| !path.starts_with(FROZEN_PREFIX));
        screens
    }

    /// Stores a finished capture (at the end of the strip) and returns its
    /// id. Drops the oldest captures beyond [`MAX_CAPTURES`]; ids grow with
    /// time, so "oldest" holds also after the user reordered the strip.
    pub fn add_capture(&self, png: Vec<u8>, time: Option<i64>) -> u32 {
        let id = self.next_capture_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.insert(capture_path(id), png);
        if let Some(time) = time {
            self.times.lock().expect("store poisoned").insert(id, time);
        }
        let dropped: Vec<u32> = {
            let mut captures = self.captures.lock().expect("store poisoned");
            captures.push(id);
            let mut dropped = Vec::new();
            while captures.len() > MAX_CAPTURES {
                let oldest = *captures.iter().min().expect("not empty");
                captures.retain(|&c| c != oldest);
                dropped.push(oldest);
            }
            dropped
        };
        for old in dropped {
            self.forget(old);
        }
        id
    }

    pub fn remove_capture(&self, id: u32) {
        self.captures
            .lock()
            .expect("store poisoned")
            .retain(|&c| c != id);
        self.forget(id);
    }

    /// Puts the captures in the given order (the editor's film strip).
    /// Unknown ids are ignored; captures missing from `order` (e.g. one
    /// added meanwhile) keep their relative order at the end.
    pub fn reorder_captures(&self, order: &[u32]) {
        let mut captures = self.captures.lock().expect("store poisoned");
        let mut next: Vec<u32> = Vec::with_capacity(captures.len());
        for id in order {
            if captures.contains(id) && !next.contains(id) {
                next.push(*id);
            }
        }
        for id in captures.iter() {
            if !next.contains(id) {
                next.push(*id);
            }
        }
        *captures = next;
    }

    /// Capture ids in strip order (oldest first unless reordered).
    pub fn captures(&self) -> Vec<u32> {
        self.captures.lock().expect("store poisoned").clone()
    }

    /// Like [`Self::captures`], with each capture's time.
    pub fn capture_infos(&self) -> Vec<CaptureInfo> {
        let ids = self.captures();
        let times = self.times.lock().expect("store poisoned");
        ids.into_iter()
            .map(|id| CaptureInfo {
                id,
                time: times.get(&id).copied(),
            })
            .collect()
    }

    pub fn set_annotations(&self, id: u32, json: String) {
        // A debounced save can arrive after this capture was evicted or removed.
        let captures = self.captures.lock().expect("store poisoned");
        if captures.contains(&id) {
            self.annotations
                .lock()
                .expect("store poisoned")
                .insert(id, json);
        }
    }

    pub fn annotations(&self, id: u32) -> Option<String> {
        self.annotations
            .lock()
            .expect("store poisoned")
            .get(&id)
            .cloned()
    }

    fn forget(&self, id: u32) {
        self.remove(&capture_path(id));
        self.annotations.lock().expect("store poisoned").remove(&id);
        self.times.lock().expect("store poisoned").remove(&id);
    }

    pub fn get(&self, path: &str) -> Option<Arc<Vec<u8>>> {
        self.files
            .lock()
            .expect("store poisoned")
            .get(path)
            .cloned()
    }

    fn insert(&self, path: String, png: Vec<u8>) {
        self.files
            .lock()
            .expect("store poisoned")
            .insert(path, Arc::new(png));
    }

    fn remove(&self, path: &str) {
        self.files.lock().expect("store poisoned").remove(path);
    }
}

const FROZEN_PREFIX: &str = "frozen-";

/// Path of a frozen monitor's image for the overlay page.
pub fn frozen_path(index: usize) -> String {
    format!("{FROZEN_PREFIX}{index}.png")
}

fn capture_path(id: u32) -> String {
    format!("capture-{id}.png")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_get_unique_ids_and_can_be_removed() {
        let store = ImageStore::default();
        let a = store.add_capture(vec![1], None);
        let b = store.add_capture(vec![2], None);
        assert_ne!(a, b);
        assert_eq!(store.get(&capture_path(b)).as_deref(), Some(&vec![2]));

        store.remove_capture(a);
        assert!(store.get(&capture_path(a)).is_none());
    }

    #[test]
    fn keeps_only_the_newest_captures() {
        let store = ImageStore::default();
        let first = store.add_capture(vec![0], None);
        store.set_annotations(first, "[]".into());
        let rest: Vec<u32> = (0..MAX_CAPTURES + 1)
            .map(|i| store.add_capture(vec![i as u8], None))
            .collect();

        let kept = store.captures();
        assert_eq!(kept.len(), MAX_CAPTURES);
        assert_eq!(kept.first(), Some(&rest[1]));
        assert!(store.get(&capture_path(first)).is_none());
        store.set_annotations(first, "[]".into());
        assert!(store.annotations(first).is_none());
    }

    #[test]
    fn reorder_keeps_unknown_out_and_missing_at_the_end() {
        let store = ImageStore::default();
        let [a, b, c] = [1, 2, 3].map(|i| store.add_capture(vec![i], None));
        store.reorder_captures(&[c, 999, a, c]);
        assert_eq!(store.captures(), vec![c, a, b]);
    }

    #[test]
    fn eviction_drops_the_oldest_capture_even_after_reordering() {
        let store = ImageStore::default();
        let ids: Vec<u32> = (0..MAX_CAPTURES)
            .map(|i| store.add_capture(vec![i as u8], None))
            .collect();
        // Oldest capture moved to the end, the second oldest to the front.
        let mut order = ids[1..].to_vec();
        order.push(ids[0]);
        store.reorder_captures(&order);

        let newest = store.add_capture(vec![0], None);
        let kept = store.captures();
        assert_eq!(kept.len(), MAX_CAPTURES);
        assert!(!kept.contains(&ids[0]));
        assert!(store.get(&capture_path(ids[0])).is_none());
        assert_eq!(kept.first(), Some(&ids[1]));
        assert_eq!(kept.last(), Some(&newest));
    }

    #[test]
    fn take_frozen_clears_all_served_pngs() {
        let store = ImageStore::default();
        let screen = |w| FrozenScreen {
            image: RgbaImage::new(w, 2),
            bounds: crate::capture::MonitorBounds {
                x: 0,
                y: 0,
                width: w,
                height: 2,
            },
            time: 0,
            windows: Vec::new(),
        };
        store.set_frozen(vec![screen(2), screen(3)], vec![vec![0], vec![1]]);
        assert!(store.get(&frozen_path(0)).is_some());
        assert!(store.get(&frozen_path(1)).is_some());

        let taken = store.take_frozen(1).expect("second monitor");
        assert_eq!(taken.image.width(), 3);
        assert!(store.get(&frozen_path(0)).is_none());
        assert!(store.get(&frozen_path(1)).is_none());
        assert!(store.take_frozen(0).is_none());
    }
    fn screen(windows: Vec<WindowRegion>) -> FrozenScreen {
        FrozenScreen {
            image: RgbaImage::new(1, 1),
            bounds: crate::capture::MonitorBounds {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            },
            time: 0,
            windows,
        }
    }

    fn region(id: u32) -> WindowRegion {
        WindowRegion {
            id,
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            label: format!("Fenster {id}"),
            own: false,
        }
    }

    #[test]
    fn frozen_windows_are_per_monitor_and_empty_for_unknown_ones() {
        let store = ImageStore::default();
        store.set_frozen(
            vec![screen(vec![region(1), region(2)]), screen(vec![])],
            vec![vec![0], vec![1]],
        );
        let ids: Vec<u32> = store.frozen_windows(0).iter().map(|w| w.id).collect();
        assert_eq!(ids, [1, 2]);
        assert!(store.frozen_windows(1).is_empty());
        assert!(store.frozen_windows(7).is_empty());
    }

    #[test]
    fn a_new_selection_replaces_the_frozen_monitors_of_the_last_one() {
        let store = ImageStore::default();
        store.set_frozen(
            vec![screen(vec![region(1)]), screen(vec![])],
            vec![vec![0], vec![1]],
        );
        store.set_frozen(vec![screen(vec![region(9)])], vec![vec![5]]);
        assert_eq!(store.get(&frozen_path(0)).as_deref(), Some(&vec![5]));
        assert!(store.get(&frozen_path(1)).is_none());
        assert_eq!(store.frozen_windows(0)[0].id, 9);
    }

    #[test]
    fn clearing_frozen_monitors_keeps_captures() {
        let store = ImageStore::default();
        let id = store.add_capture(vec![7], None);
        store.set_frozen(vec![screen(vec![])], vec![vec![0]]);
        assert_eq!(store.clear_frozen().len(), 1);
        assert!(store.get(&frozen_path(0)).is_none());
        assert_eq!(store.get(&capture_path(id)).as_deref(), Some(&vec![7]));
        assert!(store.clear_frozen().is_empty());
    }

    #[test]
    fn annotations_are_kept_per_capture_and_removed_with_it() {
        let store = ImageStore::default();
        let a = store.add_capture(vec![1], None);
        let b = store.add_capture(vec![2], None);
        store.set_annotations(a, "[1]".into());
        store.set_annotations(b, "[2]".into());
        store.set_annotations(a, "[1,1]".into());
        assert_eq!(store.annotations(a).as_deref(), Some("[1,1]"));
        assert_eq!(store.annotations(b).as_deref(), Some("[2]"));

        store.remove_capture(a);
        assert!(store.annotations(a).is_none());
        assert_eq!(store.captures(), [b]);
        // A late save for the removed capture is dropped.
        store.set_annotations(a, "[late]".into());
        assert!(store.annotations(a).is_none());
    }

    #[test]
    fn removing_an_unknown_capture_changes_nothing() {
        let store = ImageStore::default();
        let a = store.add_capture(vec![1], None);
        store.remove_capture(a + 100);
        assert_eq!(store.captures(), [a]);
        assert!(store.get(&capture_path(a)).is_some());
    }

    #[test]
    fn ids_are_not_reused_after_removal() {
        let store = ImageStore::default();
        let a = store.add_capture(vec![1], None);
        store.remove_capture(a);
        let b = store.add_capture(vec![2], None);
        assert!(b > a);
    }

    #[test]
    fn an_empty_order_keeps_the_strip() {
        let store = ImageStore::default();
        let ids: Vec<u32> = (0..3).map(|i| store.add_capture(vec![i], None)).collect();
        store.reorder_captures(&[]);
        assert_eq!(store.captures(), ids);
    }

    #[test]
    fn capture_times_follow_the_strip_and_go_with_the_capture() {
        let store = ImageStore::default();
        let a = store.add_capture(vec![1], Some(1_000));
        let b = store.add_capture(vec![2], None);
        let c = store.add_capture(vec![3], Some(2_000));
        store.reorder_captures(&[c, a, b]);
        let info = |id, time| CaptureInfo { id, time };
        assert_eq!(
            store.capture_infos(),
            [info(c, Some(2_000)), info(a, Some(1_000)), info(b, None)]
        );

        store.remove_capture(a);
        assert!(store.times.lock().unwrap().get(&a).is_none());
        assert_eq!(store.capture_infos(), [info(c, Some(2_000)), info(b, None)]);
    }

    #[test]
    fn served_paths() {
        assert_eq!(frozen_path(0), "frozen-0.png");
        assert_eq!(capture_path(12), "capture-12.png");
        assert!(ImageStore::default().get(&capture_path(1)).is_none());
    }
}
