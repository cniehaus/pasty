//! Screen capture and image helpers.

use image::{
    ExtendedColorType, ImageEncoder, RgbaImage,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde::Deserialize;
use tauri::AppHandle;
use xcap::Monitor;

/// Monitor bounds in native desktop coordinates: points on macOS,
/// physical pixels on Windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub struct Snapshot {
    pub image: RgbaImage,
    pub bounds: MonitorBounds,
}

/// Selected region in image pixels.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Region {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Captures the full monitor the mouse cursor is on (primary as fallback).
pub fn snapshot_monitor_under_cursor(app: &AppHandle) -> Result<Snapshot, String> {
    let monitor = cursor_position(app)
        .and_then(|(x, y)| Monitor::from_point(x, y).ok())
        .or_else(primary_monitor)
        .ok_or("no monitor found")?;
    snapshot(&monitor)
}

/// Captures every monitor. Also returns the index of the one under the
/// mouse cursor (else the primary one), which gets the keyboard focus.
pub fn snapshot_all_monitors(app: &AppHandle) -> Result<(Vec<Snapshot>, usize), String> {
    let monitors = Monitor::all().map_err(err)?;
    if monitors.is_empty() {
        return Err("no monitor found".into());
    }
    let snapshots = monitors
        .iter()
        .map(snapshot)
        .collect::<Result<Vec<_>, _>>()?;
    let under_cursor = cursor_position(app).and_then(|(x, y)| {
        snapshots.iter().position(|s| {
            let b = s.bounds;
            x >= b.x
                && y >= b.y
                && i64::from(x) < i64::from(b.x) + i64::from(b.width)
                && i64::from(y) < i64::from(b.y) + i64::from(b.height)
        })
    });
    let focused = under_cursor
        .or_else(|| {
            monitors
                .iter()
                .position(|m| m.is_primary().unwrap_or(false))
        })
        .unwrap_or(0);
    Ok((snapshots, focused))
}

/// Captures the monitor at exactly these bounds; None if there is none
/// (disconnected, or its resolution changed).
pub fn snapshot_monitor_at(bounds: MonitorBounds) -> Result<Option<Snapshot>, String> {
    for monitor in Monitor::all().map_err(err)? {
        let same = monitor.x().ok() == Some(bounds.x)
            && monitor.y().ok() == Some(bounds.y)
            && monitor.width().ok() == Some(bounds.width)
            && monitor.height().ok() == Some(bounds.height);
        if same {
            return snapshot(&monitor).map(Some);
        }
    }
    Ok(None)
}

fn snapshot(monitor: &Monitor) -> Result<Snapshot, String> {
    let bounds = MonitorBounds {
        x: monitor.x().map_err(err)?,
        y: monitor.y().map_err(err)?,
        width: monitor.width().map_err(err)?,
        height: monitor.height().map_err(err)?,
    };
    let image = monitor.capture_image().map_err(err)?;
    Ok(Snapshot { image, bounds })
}

/// Returns a copy of `region`, which must lie fully inside `image`.
pub fn crop(image: &RgbaImage, region: Region) -> Result<RgbaImage, String> {
    let fits = region.width > 0
        && region.height > 0
        && region
            .x
            .checked_add(region.width)
            .is_some_and(|r| r <= image.width())
        && region
            .y
            .checked_add(region.height)
            .is_some_and(|b| b <= image.height());
    if !fits {
        return Err(format!(
            "region {region:?} outside of {}x{} image",
            image.width(),
            image.height()
        ));
    }
    Ok(
        image::imageops::crop_imm(image, region.x, region.y, region.width, region.height)
            .to_image(),
    )
}

/// The current time in ms since 1970, as stored for a capture.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// Encodes as PNG, favouring speed over file size.
pub fn encode_png(image: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut png = Vec::new();
    PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub)
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            ExtendedColorType::Rgba8,
        )
        .map_err(err)?;
    Ok(png)
}

fn primary_monitor() -> Option<Monitor> {
    Monitor::all()
        .ok()?
        .into_iter()
        .find(|m| m.is_primary().unwrap_or(false))
}

/// Cursor position in the same coordinate space as `Monitor::from_point`.
#[cfg(target_os = "macos")]
fn cursor_position(_app: &AppHandle) -> Option<(i32, i32)> {
    use objc2_core_graphics::CGEvent;

    // Global display coordinates in points, origin top-left.
    let event = CGEvent::new(None)?;
    let point = CGEvent::location(Some(&event));
    Some((point.x as i32, point.y as i32))
}

#[cfg(not(target_os = "macos"))]
fn cursor_position(app: &AppHandle) -> Option<(i32, i32)> {
    let position = app.cursor_position().ok()?;
    Some((position.x as i32, position.y as i32))
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn region(x: u32, y: u32, width: u32, height: u32) -> Region {
        Region {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn crop_returns_requested_size() {
        let image = RgbaImage::new(100, 50);
        let cropped = crop(&image, region(10, 5, 30, 20)).unwrap();
        assert_eq!(cropped.dimensions(), (30, 20));
    }

    #[test]
    fn crop_rejects_regions_outside_or_empty() {
        let image = RgbaImage::new(100, 50);
        assert!(crop(&image, region(90, 0, 20, 10)).is_err());
        assert!(crop(&image, region(0, 0, 0, 10)).is_err());
        assert!(crop(&image, region(u32::MAX, 0, 2, 2)).is_err());
    }

    #[test]
    fn encoded_png_has_signature() {
        let png = encode_png(&RgbaImage::new(4, 4)).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }
    #[test]
    fn crop_accepts_the_whole_image_and_regions_touching_the_edges() {
        let image = RgbaImage::new(100, 50);
        assert_eq!(
            crop(&image, region(0, 0, 100, 50)).unwrap().dimensions(),
            (100, 50)
        );
        assert_eq!(
            crop(&image, region(99, 49, 1, 1)).unwrap().dimensions(),
            (1, 1)
        );
        assert_eq!(
            crop(&image, region(60, 0, 40, 50)).unwrap().dimensions(),
            (40, 50)
        );
    }

    #[test]
    fn crop_rejects_one_pixel_too_far() {
        let image = RgbaImage::new(100, 50);
        assert!(crop(&image, region(0, 0, 101, 50)).is_err());
        assert!(crop(&image, region(0, 0, 100, 51)).is_err());
        assert!(crop(&image, region(100, 0, 1, 1)).is_err());
        assert!(crop(&image, region(0, 50, 1, 1)).is_err());
        assert!(crop(&image, region(0, 0, 10, 0)).is_err());
        assert!(crop(&image, region(0, u32::MAX, 1, 2)).is_err());
        assert!(crop(&RgbaImage::new(0, 0), region(0, 0, 1, 1)).is_err());
    }

    #[test]
    fn crop_copies_the_right_pixels() {
        let image = RgbaImage::from_fn(4, 3, |x, y| image::Rgba([x as u8, y as u8, 0, 255]));
        let cropped = crop(&image, region(1, 1, 2, 2)).unwrap();
        assert_eq!(cropped.get_pixel(0, 0).0, [1, 1, 0, 255]);
        assert_eq!(cropped.get_pixel(1, 1).0, [2, 2, 0, 255]);
    }

    #[test]
    fn encoded_png_decodes_to_the_same_pixels() {
        let image = RgbaImage::from_fn(5, 3, |x, y| {
            image::Rgba([x as u8 * 40, y as u8 * 80, 7, (x + y) as u8 * 30])
        });
        let png = encode_png(&image).unwrap();
        let decoded = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!(decoded, image);
    }

    #[test]
    fn regions_come_from_the_overlay_as_json() {
        let r: Region = serde_json::from_str(r#"{"x":1,"y":2,"width":3,"height":4}"#).unwrap();
        assert_eq!((r.x, r.y, r.width, r.height), (1, 2, 3, 4));
        assert!(serde_json::from_str::<Region>(r#"{"x":-1,"y":0,"width":1,"height":1}"#).is_err());
    }
}
