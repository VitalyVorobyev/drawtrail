//! EXIF capture date extraction from image originals (ADR 0009, amended 2026-12-19).
//!
//! Only the embedded capture metadata inside the image bytes is read (`DateTimeOriginal`,
//! falling back to `DateTimeDigitized` and then `DateTime`). File modification times and
//! import times are never used. Originals are only ever read, never modified.

use std::{fs::File, io::BufReader, path::Path};

use image::{ImageDecoder, ImageReader};
use serde::Serialize;

use crate::{
    dates::{DatePrecision, PartialDate},
    media::MIME_HEIC,
};

/// Maximum entries read per TIFF IFD to stay bounded on hostile files.
const MAX_IFD_ENTRIES: usize = 512;
/// Maximum ASCII timestamp length accepted from an EXIF tag.
const MAX_ASCII_LEN: usize = 64;

/// Capture metadata stored as JSON in `media_asset.capture_metadata`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CaptureMetadata {
    pub source: &'static str,
    /// Calendar day as `YYYY-MM-DD`, validated as a real date.
    pub date: String,
    /// Local capture timestamp as `YYYY-MM-DDTHH:MM:SS` when the time part is valid.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub taken_at: Option<String>,
}

impl CaptureMetadata {
    pub fn partial_date(&self) -> PartialDate {
        PartialDate {
            value: Some(self.date.clone()),
            precision: DatePrecision::Day,
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("capture metadata serialises")
    }
}

/// Reads EXIF capture metadata from an image file without decoding its pixels.
pub async fn read_capture_metadata(path: &Path, mime: &str) -> Option<CaptureMetadata> {
    let path = path.to_path_buf();
    let is_heic = mime == MIME_HEIC;
    tokio::task::spawn_blocking(move || read_capture_metadata_sync(&path, is_heic))
        .await
        .ok()
        .flatten()
}

/// Summary printed by `drawtrail-server backfill-dates` (counts only, never user content).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BackfillReport {
    pub ok: bool,
    pub assets_scanned: u64,
    pub assets_updated: u64,
    pub artworks_dated: u64,
}

/// Reads EXIF capture dates from untouched originals for assets missing `capture_metadata`,
/// then sets `created_date` (`day` precision) on artworks still marked `unknown`.
pub async fn backfill_dates(library_dir: &Path) -> Result<BackfillReport, &'static str> {
    let database = library_dir.join(crate::state::DATABASE_FILE);
    if !database.is_file() {
        return Err("library_not_found");
    }
    let media = crate::media::MediaStore::open(library_dir).map_err(|err| {
        eprintln!("backfill-dates: media: {err}");
        "io"
    })?;
    let pool = crate::db::open(&database).await.map_err(|err| {
        eprintln!("backfill-dates: database: {err}");
        "database"
    })?;

    let assets: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, sha256, mime_type FROM media_asset \
         WHERE role IN ('original', 'render') AND capture_metadata IS NULL",
    )
    .fetch_all(&pool)
    .await
    .map_err(|err| {
        eprintln!("backfill-dates: query assets: {err}");
        "database"
    })?;
    let assets_scanned = assets.len() as u64;

    let mut found: Vec<(String, String)> = Vec::new();
    for (asset_id, sha256, mime_type) in assets {
        let path = media.original_path(&sha256);
        if let Some(meta) = read_capture_metadata(&path, &mime_type).await {
            found.push((asset_id, meta.to_json()));
        }
    }

    let result = async {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        let mut assets_updated = 0u64;
        for (asset_id, json) in found {
            let done = sqlx::query(
                "UPDATE media_asset SET capture_metadata = ?1 \
                 WHERE id = ?2 AND capture_metadata IS NULL",
            )
            .bind(&json)
            .bind(&asset_id)
            .execute(&mut *tx)
            .await?;
            assets_updated += done.rows_affected();
        }

        let undated: Vec<(String, String)> = sqlx::query_as(
            "SELECT a.id, \
                    (SELECT m.capture_metadata \
                     FROM page p \
                     JOIN media_asset m ON m.page_id = p.id \
                     WHERE p.artwork_id = a.id \
                       AND m.role IN ('original', 'render') \
                       AND m.capture_metadata IS NOT NULL \
                     ORDER BY (p.id = a.cover_page_id) DESC, p.position ASC \
                     LIMIT 1) AS meta \
             FROM artwork a \
             WHERE a.created_date_precision = 'unknown' \
               AND EXISTS ( \
                 SELECT 1 FROM page p \
                 JOIN media_asset m ON m.page_id = p.id \
                 WHERE p.artwork_id = a.id \
                   AND m.role IN ('original', 'render') \
                   AND m.capture_metadata IS NOT NULL \
               )",
        )
        .fetch_all(&mut *tx)
        .await?;

        let mut artworks_dated = 0u64;
        for (artwork_id, meta_json) in undated {
            let Some(date) = serde_json::from_str::<serde_json::Value>(&meta_json)
                .ok()
                .and_then(|v| {
                    v.get("date")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_owned)
                })
                .filter(|d| PartialDate::new(Some(d), DatePrecision::Day).is_ok())
            else {
                continue;
            };
            let done = sqlx::query(
                "UPDATE artwork \
                 SET created_date = ?1, created_date_precision = 'day', \
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
                 WHERE id = ?2 AND created_date_precision = 'unknown'",
            )
            .bind(&date)
            .bind(&artwork_id)
            .execute(&mut *tx)
            .await?;
            artworks_dated += done.rows_affected();
        }
        tx.commit().await?;
        Ok::<BackfillReport, sqlx::Error>(BackfillReport {
            ok: true,
            assets_scanned,
            assets_updated,
            artworks_dated,
        })
    }
    .await;
    pool.close().await;
    result.map_err(|err| {
        eprintln!("backfill-dates: write: {err}");
        "database"
    })
}

fn read_capture_metadata_sync(path: &Path, is_heic: bool) -> Option<CaptureMetadata> {
    if is_heic {
        let tiff = crate::heif::exif_bytes(path).ok()??;
        return parse_tiff_capture_metadata(&tiff);
    }
    let reader = ImageReader::new(BufReader::new(File::open(path).ok()?))
        .with_guessed_format()
        .ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let raw = decoder.exif_metadata().ok()??;
    parse_tiff_capture_metadata(&raw)
}

/// Parses capture date from raw TIFF/EXIF bytes (optionally prefixed with `Exif\0\0`).
pub fn parse_tiff_capture_metadata(bytes: &[u8]) -> Option<CaptureMetadata> {
    let tiff = bytes.strip_prefix(b"Exif\0\0").unwrap_or(bytes);
    let le = match tiff.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let magic = read_u16(tiff, 2, le)?;
    if magic != 42 {
        return None;
    }
    let ifd0_offset = read_u32(tiff, 4, le)? as usize;
    let ifd0 = read_ifd(tiff, ifd0_offset, le);

    let exif_dates = ifd0
        .exif_ifd_offset
        .map(|offset| read_ifd(tiff, offset, le));
    let raw = exif_dates
        .as_ref()
        .and_then(|ifd| ifd.date_time_original.as_deref())
        .or_else(|| {
            exif_dates
                .as_ref()
                .and_then(|ifd| ifd.date_time_digitized.as_deref())
        })
        .or(ifd0.date_time.as_deref())?;
    parse_exif_datetime(raw)
}

#[derive(Default)]
struct IfdDates {
    exif_ifd_offset: Option<usize>,
    date_time: Option<String>,
    date_time_original: Option<String>,
    date_time_digitized: Option<String>,
}

fn read_ifd(tiff: &[u8], offset: usize, le: bool) -> IfdDates {
    let mut out = IfdDates::default();
    let Some(count) = read_u16(tiff, offset, le) else {
        return out;
    };
    let count = usize::from(count).min(MAX_IFD_ENTRIES);
    let Some(entries_start) = offset.checked_add(2) else {
        return out;
    };
    for index in 0..count {
        let Some(entry_off) = index
            .checked_mul(12)
            .and_then(|d| entries_start.checked_add(d))
        else {
            break;
        };
        let Some(entry) = tiff.get(entry_off..entry_off + 12) else {
            break;
        };
        let tag = read_u16(entry, 0, le).unwrap_or(0);
        let field_type = read_u16(entry, 2, le).unwrap_or(0);
        let val_count = read_u32(entry, 4, le).unwrap_or(0);
        let val_bytes = &entry[8..12];
        match tag {
            // ExifIFD pointer (LONG, count 1).
            0x8769 if field_type == 4 && val_count == 1 => {
                out.exif_ifd_offset = read_u32(val_bytes, 0, le).map(|v| v as usize);
            }
            0x0132 if field_type == 2 => {
                out.date_time = read_ascii(tiff, val_count, val_bytes, le);
            }
            0x9003 if field_type == 2 => {
                out.date_time_original = read_ascii(tiff, val_count, val_bytes, le);
            }
            0x9004 if field_type == 2 => {
                out.date_time_digitized = read_ascii(tiff, val_count, val_bytes, le);
            }
            _ => {}
        }
    }
    out
}

fn read_ascii(tiff: &[u8], count: u32, inline: &[u8], le: bool) -> Option<String> {
    let count = usize::try_from(count).ok()?;
    if count == 0 || count > MAX_ASCII_LEN {
        return None;
    }
    let raw = if count <= 4 {
        inline.get(..count)?
    } else {
        let offset = read_u32(inline, 0, le)? as usize;
        let end = offset.checked_add(count)?;
        tiff.get(offset..end)?
    };
    let trimmed = raw
        .iter()
        .copied()
        .take_while(|b| *b != 0)
        .collect::<Vec<u8>>();
    let text = std::str::from_utf8(&trimmed).ok()?.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

fn read_u16(bytes: &[u8], offset: usize, le: bool) -> Option<u16> {
    let slice: [u8; 2] = bytes.get(offset..offset + 2)?.try_into().ok()?;
    Some(if le {
        u16::from_le_bytes(slice)
    } else {
        u16::from_be_bytes(slice)
    })
}

fn read_u32(bytes: &[u8], offset: usize, le: bool) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset + 4)?.try_into().ok()?;
    Some(if le {
        u32::from_le_bytes(slice)
    } else {
        u32::from_be_bytes(slice)
    })
}

/// Parses `"YYYY:MM:DD HH:MM:SS"` (or `"YYYY-MM-DD..."` / date-only) into validated metadata.
pub fn parse_exif_datetime(raw: &str) -> Option<CaptureMetadata> {
    let text = raw.trim();
    if text.len() < 10 {
        return None;
    }
    let date_bytes = text.as_bytes();
    let sep1 = date_bytes[4];
    let sep2 = date_bytes[7];
    if !matches!(sep1, b':' | b'-') || sep1 != sep2 {
        return None;
    }
    let year = text.get(0..4)?;
    let month = text.get(5..7)?;
    let day_str = text.get(8..10)?;
    let day = format!("{year}-{month}-{day_str}");
    PartialDate::new(Some(&day), DatePrecision::Day).ok()?;

    let taken_at = text
        .get(10..)
        .and_then(|rest| rest.strip_prefix(' ').or_else(|| rest.strip_prefix('T')))
        .and_then(|time| time.get(0..8))
        .and_then(|hms| {
            let b = hms.as_bytes();
            if b[2] != b':' || b[5] != b':' {
                return None;
            }
            let hh: u8 = hms.get(0..2)?.parse().ok()?;
            let mm: u8 = hms.get(3..5)?.parse().ok()?;
            let ss: u8 = hms.get(6..8)?.parse().ok()?;
            (hh < 24 && mm < 60 && ss < 60).then(|| format!("{day}T{hh:02}:{mm:02}:{ss:02}"))
        });

    Some(CaptureMetadata {
        source: "exif",
        date: day,
        taken_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_u16(out: &mut Vec<u8>, value: u16, le: bool) {
        out.extend_from_slice(&if le {
            value.to_le_bytes()
        } else {
            value.to_be_bytes()
        });
    }

    fn push_u32(out: &mut Vec<u8>, value: u32, le: bool) {
        out.extend_from_slice(&if le {
            value.to_le_bytes()
        } else {
            value.to_be_bytes()
        });
    }

    /// Builds a valid TIFF buffer containing optional DateTime, DateTimeOriginal, and DateTimeDigitized.
    fn build_tiff(
        le: bool,
        date_time: Option<&str>,
        original: Option<&str>,
        digitized: Option<&str>,
    ) -> Vec<u8> {
        let mut tiff = Vec::new();
        tiff.extend_from_slice(if le { b"II" } else { b"MM" });
        push_u16(&mut tiff, 42, le);
        push_u32(&mut tiff, 8, le);

        let has_exif = original.is_some() || digitized.is_some();
        let ifd0_count = u16::from(date_time.is_some()) + u16::from(has_exif);
        let exif_ifd_offset = 8 + 2 + usize::from(ifd0_count) * 12 + 4;
        let exif_count = u16::from(original.is_some()) + u16::from(digitized.is_some());
        let mut data_offset = if has_exif {
            exif_ifd_offset + 2 + usize::from(exif_count) * 12 + 4
        } else {
            exif_ifd_offset
        };
        let mut strings = Vec::new();
        let mut add_str = |s: &str| {
            let mut b = s.as_bytes().to_vec();
            b.push(0);
            let off = data_offset as u32;
            let len = b.len() as u32;
            data_offset += b.len();
            strings.extend_from_slice(&b);
            (off, len)
        };

        push_u16(&mut tiff, ifd0_count, le);
        if let Some(dt) = date_time {
            let (off, len) = add_str(dt);
            push_u16(&mut tiff, 0x0132, le);
            push_u16(&mut tiff, 2, le);
            push_u32(&mut tiff, len, le);
            push_u32(&mut tiff, off, le);
        }
        if has_exif {
            push_u16(&mut tiff, 0x8769, le);
            push_u16(&mut tiff, 4, le);
            push_u32(&mut tiff, 1, le);
            push_u32(&mut tiff, exif_ifd_offset as u32, le);
        }
        push_u32(&mut tiff, 0, le);

        if has_exif {
            push_u16(&mut tiff, exif_count, le);
            if let Some(orig) = original {
                let (off, len) = add_str(orig);
                push_u16(&mut tiff, 0x9003, le);
                push_u16(&mut tiff, 2, le);
                push_u32(&mut tiff, len, le);
                push_u32(&mut tiff, off, le);
            }
            if let Some(dig) = digitized {
                let (off, len) = add_str(dig);
                push_u16(&mut tiff, 0x9004, le);
                push_u16(&mut tiff, 2, le);
                push_u32(&mut tiff, len, le);
                push_u32(&mut tiff, off, le);
            }
            push_u32(&mut tiff, 0, le);
        }
        tiff.extend_from_slice(&strings);
        tiff
    }

    fn jpeg_with_exif(tiff: Option<&[u8]>) -> Vec<u8> {
        let mut raw = Vec::new();
        let img = image::RgbImage::from_pixel(2, 2, image::Rgb([100, 150, 200]));
        img.write_to(
            &mut std::io::Cursor::new(&mut raw),
            image::ImageFormat::Jpeg,
        )
        .unwrap();
        let Some(tiff) = tiff else {
            return raw;
        };
        let mut payload = b"Exif\0\0".to_vec();
        payload.extend_from_slice(tiff);
        let seg_len = u16::try_from(payload.len() + 2).unwrap();
        let mut out = raw[..2].to_vec();
        out.extend_from_slice(&[0xff, 0xe1]);
        out.extend_from_slice(&seg_len.to_be_bytes());
        out.extend_from_slice(&payload);
        out.extend_from_slice(&raw[2..]);
        out
    }

    #[test]
    fn parses_little_and_big_endian_tiff_with_tag_priority() {
        for le in [true, false] {
            let tiff = build_tiff(
                le,
                Some("2025:01:02 03:04:05"),
                Some("2024:07:15 14:30:22"),
                Some("2024:08:01 09:00:00"),
            );
            let meta = parse_tiff_capture_metadata(&tiff).expect("parsed");
            assert_eq!(meta.date, "2024-07-15");
            assert_eq!(meta.taken_at.as_deref(), Some("2024-07-15T14:30:22"));
            assert_eq!(meta.partial_date().precision, DatePrecision::Day);

            let dig_only = build_tiff(
                le,
                Some("2025:01:02 03:04:05"),
                None,
                Some("2023:11:09 08:15:00"),
            );
            assert_eq!(
                parse_tiff_capture_metadata(&dig_only).unwrap().date,
                "2023-11-09"
            );

            let dt_only = build_tiff(le, Some("2022:05:20 10:00:00"), None, None);
            assert_eq!(
                parse_tiff_capture_metadata(&dt_only).unwrap().date,
                "2022-05-20"
            );

            // Handles optional Exif\0\0 prefix defensively.
            let prefixed = [b"Exif\0\0".as_slice(), &tiff].concat();
            assert_eq!(
                parse_tiff_capture_metadata(&prefixed).unwrap().date,
                "2024-07-15"
            );
        }
    }

    #[test]
    fn rejects_invalid_zero_and_malformed_dates() {
        for bad in [
            "0000:00:00 00:00:00",
            "2023:02:29 12:00:00",
            "2024:13:01 00:00:00",
            "not-a-date",
            "",
        ] {
            assert_eq!(parse_exif_datetime(bad), None, "{bad:?}");
        }
        assert_eq!(parse_tiff_capture_metadata(b""), None);
        assert_eq!(parse_tiff_capture_metadata(b"XX*\0\x08\0\0\0"), None);
        assert_eq!(
            parse_tiff_capture_metadata(b"II\x2a\0\xff\xff\xff\xff"),
            None
        );
    }

    #[tokio::test]
    async fn reads_exif_from_jpeg_and_returns_none_without_exif() {
        let dir = tempfile::tempdir().unwrap();
        for le in [true, false] {
            let path = dir.path().join(if le { "le.jpg" } else { "be.jpg" });
            let tiff = build_tiff(le, None, Some("2024:09:03 18:05:09"), None);
            std::fs::write(&path, jpeg_with_exif(Some(&tiff))).unwrap();
            let meta = read_capture_metadata(&path, "image/jpeg")
                .await
                .expect("exif read from jpeg");
            assert_eq!(meta.date, "2024-09-03");
            assert_eq!(meta.taken_at.as_deref(), Some("2024-09-03T18:05:09"));
        }

        let no_exif = dir.path().join("plain.jpg");
        std::fs::write(&no_exif, jpeg_with_exif(None)).unwrap();
        assert_eq!(read_capture_metadata(&no_exif, "image/jpeg").await, None);

        let png_path = dir.path().join("plain.png");
        let mut png = Vec::new();
        image::RgbImage::from_pixel(2, 2, image::Rgb([1, 2, 3]))
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        std::fs::write(&png_path, png).unwrap();
        assert_eq!(read_capture_metadata(&png_path, "image/png").await, None);
    }
}
