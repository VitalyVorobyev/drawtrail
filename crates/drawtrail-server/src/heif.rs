//! Just enough of the HEIF container (ISO/IEC 23008-12, on ISO BMFF boxes) to learn whether the
//! primary image is shown turned by a quarter: its `irot` property.
//!
//! macOS reports a HEIC's stored pixel size without the turn (`sips -g`), so the upload path
//! reads the turn here instead of converting the whole picture to find out. Only the `meta`
//! box is read; the picture data is skipped. Anything malformed counts as "not turned": the
//! cost is a width and height swapped in the grid, never a refused upload.

use std::{
    fs::File,
    io::{self, BufReader, Read},
    path::Path,
};

/// A `meta` box larger than this is not read. Real ones are a few kilobytes.
const MAX_META_BYTES: u64 = 4 * 1024 * 1024;

/// Top-level boxes looked at before giving up. Real files have three or four.
const MAX_TOP_LEVEL_BOXES: usize = 1024;

/// True when the primary image of the HEIF file at `path` is turned by 90 or 270 degrees, so
/// that its displayed width is its stored height.
pub fn quarter_turned(path: &Path) -> io::Result<bool> {
    let mut file = BufReader::new(File::open(path)?);
    Ok(read_meta(&mut file)?.is_some_and(|meta| primary_quarter_turned(&meta)))
}

/// Reads exactly `buffer.len()` bytes; `false` when the file ends first.
fn read_full(file: &mut impl Read, buffer: &mut [u8]) -> io::Result<bool> {
    match file.read_exact(buffer) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(err) => Err(err),
    }
}

/// The payload of the top-level `meta` box, if there is one of a sensible size. A file that
/// ends in the middle of a box header, or has too many boxes, has none.
fn read_meta(file: &mut BufReader<File>) -> io::Result<Option<Vec<u8>>> {
    for _ in 0..MAX_TOP_LEVEL_BOXES {
        let mut header = [0u8; 8];
        if !read_full(file, &mut header)? {
            return Ok(None);
        }
        let size = u64::from(u32::from_be_bytes([
            header[0], header[1], header[2], header[3],
        ]));
        let kind = [header[4], header[5], header[6], header[7]];
        let (size, header_len) = match size {
            // The box runs to the end of the file; nothing follows it.
            0 if &kind != b"meta" => return Ok(None),
            0 => (8 + MAX_META_BYTES, 8),
            1 => {
                let mut large = [0u8; 8];
                if !read_full(file, &mut large)? {
                    return Ok(None);
                }
                (u64::from_be_bytes(large), 16)
            }
            size => (size, 8),
        };
        let Some(payload_len) = size.checked_sub(header_len) else {
            return Ok(None);
        };
        if &kind == b"meta" {
            if payload_len > MAX_META_BYTES {
                return Ok(None);
            }
            let mut payload = Vec::new();
            file.take(payload_len).read_to_end(&mut payload)?;
            return Ok(Some(payload));
        }
        let Ok(skip) = i64::try_from(payload_len) else {
            return Ok(None);
        };
        file.seek_relative(skip)?;
    }
    Ok(None)
}

/// The boxes laid one after another in `data`: type and payload. Stops at the first box whose
/// size does not fit.
fn boxes(mut data: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    std::iter::from_fn(move || {
        let size = u32::from_be_bytes(data.get(0..4)?.try_into().ok()?);
        let kind: [u8; 4] = data.get(4..8)?.try_into().ok()?;
        let (size, header_len) = match size {
            0 => (data.len(), 8),
            1 => {
                let large = u64::from_be_bytes(data.get(8..16)?.try_into().ok()?);
                (usize::try_from(large).ok()?, 16)
            }
            size => (usize::try_from(size).ok()?, 8),
        };
        let payload = data.get(header_len..size)?;
        data = &data[size..];
        Some((kind, payload))
    })
}

/// Reads big-endian integers from the front of a slice.
struct Cursor<'a>(&'a [u8]);

impl Cursor<'_> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (head, rest) = self.0.split_first_chunk::<N>()?;
        self.0 = rest;
        Some(*head)
    }

    fn u8(&mut self) -> Option<u8> {
        self.take::<1>().map(|[byte]| byte)
    }

    fn u16(&mut self) -> Option<u16> {
        self.take().map(u16::from_be_bytes)
    }

    fn u32(&mut self) -> Option<u32> {
        self.take().map(u32::from_be_bytes)
    }

    /// Version and flags of a full box.
    fn full_box(&mut self) -> Option<(u8, u32)> {
        let [version, a, b, c] = self.take::<4>()?;
        Some((version, u32::from_be_bytes([0, a, b, c])))
    }
}

/// `meta` is the payload of the `meta` box (a full box: version and flags first).
fn primary_quarter_turned(meta: &[u8]) -> bool {
    let Some(children) = meta.get(4..) else {
        return false;
    };
    let mut primary = None;
    let mut properties: Vec<([u8; 4], &[u8])> = Vec::new();
    let mut associations: Option<&[u8]> = None;
    for (kind, payload) in boxes(children) {
        match &kind {
            b"pitm" => primary = primary_item(payload),
            b"iprp" => {
                for (kind, payload) in boxes(payload) {
                    match &kind {
                        b"ipco" => properties = boxes(payload).collect(),
                        b"ipma" => associations = Some(payload),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    let (Some(primary), Some(associations)) = (primary, associations) else {
        return false;
    };
    property_indices(associations, primary)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|index| properties.get(usize::from(index).checked_sub(1)?))
        .any(|(kind, payload)| {
            // Anticlockwise turn in quarters, in the two low bits.
            kind == b"irot"
                && payload
                    .first()
                    .is_some_and(|angle| matches!(angle & 0x03, 1 | 3))
        })
}

fn primary_item(pitm: &[u8]) -> Option<u32> {
    let mut cursor = Cursor(pitm);
    let (version, _) = cursor.full_box()?;
    if version == 0 {
        cursor.u16().map(u32::from)
    } else {
        cursor.u32()
    }
}

/// The 1-based `ipco` indices of the properties associated with `item` in an `ipma` box.
fn property_indices(ipma: &[u8], item: u32) -> Option<Vec<u16>> {
    let mut cursor = Cursor(ipma);
    let (version, flags) = cursor.full_box()?;
    let entries = cursor.u32()?;
    for _ in 0..entries {
        let id = if version < 1 {
            u32::from(cursor.u16()?)
        } else {
            cursor.u32()?
        };
        let count = cursor.u8()?;
        let mut indices = Vec::with_capacity(usize::from(count));
        for _ in 0..count {
            // The top bit marks an essential property; the rest is the index.
            let index = if flags & 1 == 1 {
                cursor.u16()? & 0x7fff
            } else {
                u16::from(cursor.u8()? & 0x7f)
            };
            indices.push(index);
        }
        if id == item {
            return Some(indices);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = u32::try_from(payload.len() + 8)
            .unwrap()
            .to_be_bytes()
            .to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    /// A HEIF file: `ftyp`, picture data, then the `meta` box of [`meta_box`].
    fn heif(primary: u16, irot: u8, associated: &[(u16, &[u8])]) -> Vec<u8> {
        [
            boxed(b"ftyp", b"heic\0\0\0\0mif1heic"),
            boxed(b"mdat", &[9; 100]),
            meta_box(primary, irot, associated),
        ]
        .concat()
    }

    /// A `meta` box: primary item `primary`; `ipco` holds `ispe` (index 1) and `irot` (index
    /// 2); `associated` gives each item's property indices as `ipma` stores them.
    fn meta_box(primary: u16, irot: u8, associated: &[(u16, &[u8])]) -> Vec<u8> {
        let pitm = boxed(
            b"pitm",
            &[&[0, 0, 0, 0][..], &primary.to_be_bytes()].concat(),
        );
        let ipco = boxed(
            b"ipco",
            &[boxed(b"ispe", &[0; 12]), boxed(b"irot", &[irot])].concat(),
        );
        let mut ipma = vec![0, 0, 0, 0];
        ipma.extend_from_slice(&u32::try_from(associated.len()).unwrap().to_be_bytes());
        for (item, indices) in associated {
            ipma.extend_from_slice(&item.to_be_bytes());
            ipma.push(u8::try_from(indices.len()).unwrap());
            ipma.extend_from_slice(indices);
        }
        let iprp = boxed(b"iprp", &[ipco, boxed(b"ipma", &ipma)].concat());
        boxed(b"meta", &[&[0, 0, 0, 0][..], &pitm, &iprp].concat())
    }

    fn turned(bytes: &[u8]) -> bool {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("image");
        std::fs::write(&path, bytes).unwrap();
        quarter_turned(&path).unwrap()
    }

    #[test]
    fn a_quarter_turn_of_the_primary_image_is_found() {
        // Item 1 has `ispe` (index 1) and `irot` (index 2, essential).
        for (angle, expected) in [(0, false), (1, true), (2, false), (3, true)] {
            assert_eq!(
                turned(&heif(1, angle, &[(1, &[0x01, 0x82])])),
                expected,
                "{angle}"
            );
        }
    }

    #[test]
    fn a_turn_of_another_item_does_not_count() {
        assert!(!turned(&heif(1, 1, &[(1, &[0x01]), (2, &[0x02])])));
        assert!(turned(&heif(2, 1, &[(1, &[0x01]), (2, &[0x02])])));
    }

    #[test]
    fn a_file_cut_off_in_a_large_box_header_is_not_turned() {
        // `size` 1 announces a 64-bit size that never comes.
        let mut cut = boxed(b"ftyp", b"heic\0\0\0\0mif1heic");
        cut.extend_from_slice(&[0, 0, 0, 1]);
        cut.extend_from_slice(b"mdat");
        cut.extend_from_slice(&[0, 0, 0]);
        assert!(!turned(&cut));
        // A large-size box that is whole is skipped like any other.
        let mut large = boxed(b"ftyp", b"heic\0\0\0\0mif1heic");
        large.extend_from_slice(&[0, 0, 0, 1]);
        large.extend_from_slice(b"mdat");
        large.extend_from_slice(&(16u64 + 10).to_be_bytes());
        large.extend_from_slice(&[7; 10]);
        large.extend_from_slice(&meta_box(1, 1, &[(1, &[0x82])]));
        assert!(turned(&large));
    }

    #[test]
    fn only_so_many_top_level_boxes_are_walked() {
        let meta = meta_box(1, 1, &[(1, &[0x82])]);
        let filler = boxed(b"free", &[]);
        let near = [filler.repeat(MAX_TOP_LEVEL_BOXES - 1), meta.clone()].concat();
        assert!(turned(&near));
        let far = [filler.repeat(MAX_TOP_LEVEL_BOXES * 2), meta].concat();
        assert!(!turned(&far));
    }

    #[test]
    fn anything_malformed_counts_as_not_turned() {
        assert!(!turned(b""));
        assert!(!turned(b"\0\0\0\x18ftypheic\0\0\0\0"));
        let whole = heif(1, 1, &[(1, &[0x82])]);
        assert!(turned(&whole));
        assert!(!turned(&whole[..whole.len() - 3]));
        assert!(!turned(&boxed(b"meta", &[0, 0])));
    }
}
