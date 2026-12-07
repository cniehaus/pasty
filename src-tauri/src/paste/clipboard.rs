//! Temporary clipboard writes carry the revision that owns the pending restore.

#[cfg(target_os = "macos")]
mod native {
    use objc2::{rc::Retained, runtime::ProtocolObject};
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting,
    };
    use objc2_foundation::{NSArray, NSString};

    type Item = Retained<ProtocolObject<dyn NSPasteboardWriting>>;

    pub struct Temporary {
        pub revision: isize,
        previous: Vec<Item>,
    }

    impl Temporary {
        pub fn put(text: &str, expected: isize) -> Result<Option<Self>, String> {
            Self::put_on(&NSPasteboard::generalPasteboard(), text, expected)
        }

        fn put_on(
            board: &NSPasteboard,
            text: &str,
            expected: isize,
        ) -> Result<Option<Self>, String> {
            if board.changeCount() != expected {
                return Ok(None);
            }
            // Pasteboard items belong to their original pasteboard. Copy the
            // data into new items, including format and privacy metadata.
            let mut previous = Vec::new();
            if let Some(items) = board.pasteboardItems() {
                for original in items.iter() {
                    let item = NSPasteboardItem::new();
                    for kind in original.types().iter() {
                        let data = original.dataForType(&kind).ok_or(
                            "Das bisherige Zwischenablageformat konnte nicht gelesen werden.",
                        )?;
                        if !item.setData_forType(&data, &kind) {
                            return Err(
                                "Die bisherige Zwischenablage konnte nicht gesichert werden."
                                    .into(),
                            );
                        }
                    }
                    previous.push(ProtocolObject::from_retained(item));
                }
            }

            let items = text_items(text)?;
            let Some(revision) = replace(board, expected, &items)? else {
                return Ok(None);
            };
            Ok(Some(Self { revision, previous }))
        }

        /// The next piece of a snippet, unless someone copied meanwhile.
        pub fn replace(&mut self, text: &str) -> Result<Option<isize>, String> {
            self.replace_on(&NSPasteboard::generalPasteboard(), text)
        }

        fn replace_on(
            &mut self,
            board: &NSPasteboard,
            text: &str,
        ) -> Result<Option<isize>, String> {
            let items = text_items(text)?;
            let written = replace(board, self.revision, &items)?;
            if let Some(revision) = written {
                self.revision = revision;
            }
            Ok(written)
        }

        pub fn restore(self) -> Result<(), String> {
            if let Some(revision) = self.restore_on(&NSPasteboard::generalPasteboard())? {
                crate::history::ignore_revision(revision);
            }
            Ok(())
        }

        fn restore_on(self, board: &NSPasteboard) -> Result<Option<isize>, String> {
            replace(
                board,
                self.revision,
                &NSArray::from_retained_slice(&self.previous),
            )
        }
    }

    /// Pasta's text, marked as transient so clipboard histories skip it.
    fn text_items(
        text: &str,
    ) -> Result<Retained<NSArray<ProtocolObject<dyn NSPasteboardWriting>>>, String> {
        let item = NSPasteboardItem::new();
        let transient = NSString::from_str("org.nspasteboard.TransientType");
        if !item.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString })
            || !item.setString_forType(&NSString::from_str("Pasta"), &transient)
        {
            return Err("Der Baustein konnte nicht vorbereitet werden.".into());
        }
        Ok(NSArray::from_retained_slice(&[
            ProtocolObject::from_retained(item),
        ]))
    }

    fn replace(
        board: &NSPasteboard,
        expected: isize,
        items: &NSArray<ProtocolObject<dyn NSPasteboardWriting>>,
    ) -> Result<Option<isize>, String> {
        // AppKit has no conditional clipboard write. Compare as close as
        // possible to the clear, and use the generation returned by AppKit.
        if board.changeCount() != expected {
            return Ok(None);
        }
        let revision = board.clearContents();
        if board.changeCount() != revision {
            return Ok(None);
        }
        if !items.is_empty() && !board.writeObjects(items) {
            return Err("Die Zwischenablage konnte nicht geschrieben werden.".into());
        }
        Ok(Some(revision))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn write_text(board: &NSPasteboard, text: &str) {
            board.clearContents();
            assert!(
                board.setString_forType(&NSString::from_str(text), unsafe {
                    NSPasteboardTypeString
                })
            );
        }

        #[test]
        #[ignore = "requires an accessible macOS pasteboard server"]
        fn restores_only_if_the_temporary_write_still_owns_the_pasteboard() {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let kind = unsafe { NSPasteboardTypeString };
            write_text(&board, "original");
            let temporary = Temporary::put_on(&board, "snippet", board.changeCount())
                .unwrap()
                .unwrap();
            assert_eq!(board.changeCount(), temporary.revision);
            assert_eq!(board.stringForType(kind).unwrap().to_string(), "snippet");
            assert!(temporary.restore_on(&board).unwrap().is_some());
            assert_eq!(board.stringForType(kind).unwrap().to_string(), "original");

            let temporary = Temporary::put_on(&board, "snippet", board.changeCount())
                .unwrap()
                .unwrap();
            write_text(&board, "snippet"); // Same text, but a new copy.
            assert!(temporary.restore_on(&board).unwrap().is_none());
            assert_eq!(board.stringForType(kind).unwrap().to_string(), "snippet");
        }

        #[test]
        #[ignore = "requires an accessible macOS pasteboard server"]
        fn later_pieces_replace_the_temporary_text_and_the_original_comes_back() {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let kind = unsafe { NSPasteboardTypeString };
            let text = |board: &NSPasteboard| board.stringForType(kind).unwrap().to_string();
            write_text(&board, "original");
            let mut temporary = Temporary::put_on(&board, "an@x.de", board.changeCount())
                .unwrap()
                .unwrap();
            let revision = temporary.replace_on(&board, "Betreff").unwrap().unwrap();
            assert_eq!(revision, board.changeCount());
            assert_eq!(temporary.revision, revision);
            assert_eq!(text(&board), "Betreff");
            assert!(temporary.restore_on(&board).unwrap().is_some());
            assert_eq!(text(&board), "original");

            // A copy between two pieces is never overwritten.
            let mut temporary = Temporary::put_on(&board, "an@x.de", board.changeCount())
                .unwrap()
                .unwrap();
            write_text(&board, "new copy");
            assert!(temporary.replace_on(&board, "Betreff").unwrap().is_none());
            assert_eq!(text(&board), "new copy");
        }

        #[test]
        #[ignore = "requires an accessible macOS pasteboard server"]
        fn leaves_a_copy_made_while_preparing_to_paste_in_place() {
            let board = NSPasteboard::pasteboardWithUniqueName();
            write_text(&board, "original");
            let stale = board.changeCount();
            write_text(&board, "new copy");
            assert!(
                Temporary::put_on(&board, "snippet", stale)
                    .unwrap()
                    .is_none()
            );
            assert_eq!(
                board
                    .stringForType(unsafe { NSPasteboardTypeString })
                    .unwrap()
                    .to_string(),
                "new copy"
            );
        }
    }
}

#[cfg(target_os = "windows")]
mod native {
    use clipboard_win::{Clipboard, formats, raw};

    pub struct Temporary {
        pub revision: isize,
        previous: Vec<(u32, Vec<u8>)>,
    }

    impl Temporary {
        pub fn put(text: &str, expected: isize) -> Result<Option<Self>, String> {
            let _guard = Clipboard::new_attempts(5).map_err(err)?;
            if super::revision() != expected {
                return Ok(None);
            }
            // Read and replace under the same Windows clipboard lock, so the
            // revision we return belongs to our write, even on a busy system.
            let previous = snapshot()?;
            write_text(text)?;
            Ok(Some(Self {
                revision: super::revision(),
                previous,
            }))
        }

        /// The next piece of a snippet, unless someone copied meanwhile.
        pub fn replace(&mut self, text: &str) -> Result<Option<isize>, String> {
            let _guard = Clipboard::new_attempts(5).map_err(err)?;
            if super::revision() != self.revision {
                return Ok(None);
            }
            write_text(text)?;
            self.revision = super::revision();
            Ok(Some(self.revision))
        }

        pub fn restore(self) -> Result<(), String> {
            let _guard = Clipboard::new_attempts(5).map_err(err)?;
            if super::revision() == self.revision {
                raw::empty().map_err(err)?;
                for (format, bytes) in self.previous {
                    raw::set_without_clear(format, &bytes).map_err(err)?;
                }
                crate::history::ignore_revision(super::revision());
            }
            Ok(())
        }
    }

    /// Pasta's text, marked so clipboard monitors skip it. Needs the
    /// clipboard to be open.
    fn write_text(text: &str) -> Result<(), String> {
        let transient = raw::register_format("ExcludeClipboardContentFromMonitorProcessing")
            .ok_or("Das Zwischenablageformat konnte nicht registriert werden.")?;
        raw::set_string(text).map_err(err)?;
        raw::set_without_clear(transient.get(), &[0; 4]).map_err(err)
    }

    fn snapshot() -> Result<Vec<(u32, Vec<u8>)>, String> {
        // Include common HGLOBAL formats and privacy flags. Formats backed
        // by GDI handles cannot be copied as raw bytes. Windows can provide
        // a DIB for bitmap data.
        let mut supported = vec![
            formats::CF_UNICODETEXT,
            formats::CF_DIB,
            formats::CF_DIBV5,
            formats::CF_HDROP,
        ];
        for name in [
            "PNG",
            "HTML Format",
            "Rich Text Format",
            "ExcludeClipboardContentFromMonitorProcessing",
            "Clipboard Viewer Ignore",
            "CanIncludeInClipboardHistory",
            "CanUploadToCloudClipboard",
        ] {
            if let Some(format) = raw::register_format(name) {
                supported.push(format.get());
            }
        }

        let mut previous = Vec::new();
        for format in supported.into_iter().filter(|&f| raw::is_format_avail(f)) {
            let mut bytes = Vec::new();
            raw::get_vec(format, &mut bytes).map_err(err)?;
            previous.push((format, bytes));
        }
        if previous.is_empty() && raw::count_formats().is_some_and(|count| count > 0) {
            return Err("Das bisherige Zwischenablageformat kann nicht automatisch wiederhergestellt werden.".into());
        }
        Ok(previous)
    }

    fn err(e: impl std::fmt::Display) -> String {
        e.to_string()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod native {
    pub struct Temporary {
        pub revision: isize,
    }

    impl Temporary {
        pub fn put(_: &str, _: isize) -> Result<Option<Self>, String> {
            Ok(None)
        }

        pub fn replace(&mut self, _: &str) -> Result<Option<isize>, String> {
            Ok(None)
        }

        pub fn restore(self) -> Result<(), String> {
            Ok(())
        }
    }
}

pub use crate::history::clipboard_revision as revision;
pub use native::Temporary;
