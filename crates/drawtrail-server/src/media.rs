//! Content-addressed media store (ADR 0003).
//!
//! Layout inside the library directory:
//!
//! ```text
//! originals/ab/cd/<sha256>   imported files, immutable, read-only on disk
//! derived/<sha256>/<recipe>  cache, safe to delete
//! staging/                   uploads and derivatives in flight
//! ```
//!
//! A file is streamed to `staging/` while it is hashed, fsynced, and renamed into `originals/`.
//! Only then may a database row refer to it. A crash leaves at worst a stale staging file
//! (removed at next start) or an orphan original (harmless).

use std::{
    io,
    path::{Path, PathBuf},
};

use sha2::{Digest, Sha256};
use tokio::{fs, io::AsyncWriteExt};
use uuid::Uuid;

/// Bytes kept from the start of an upload to recognise its type.
const HEAD_LEN: usize = 64;

pub const MIME_HEIC: &str = "image/heic";

#[derive(Debug)]
pub struct MediaStore {
    originals: PathBuf,
    derived: PathBuf,
    staging: PathBuf,
}

/// An upload being written to `staging/`.
pub struct StagingWriter {
    file: fs::File,
    path: PathBuf,
    hasher: Sha256,
    size: u64,
    head: Vec<u8>,
}

/// A complete, fsynced upload in `staging/`, not yet part of the store.
/// Dropping it without committing removes the file.
#[derive(Debug)]
pub struct StagedFile {
    path: PathBuf,
    pub sha256: String,
    pub size: u64,
    /// The first bytes of the file, for type detection.
    pub head: Vec<u8>,
    committed: bool,
}

impl MediaStore {
    /// Creates the directory layout if needed and removes stale staging files.
    pub fn open(library_dir: &Path) -> io::Result<Self> {
        let store = Self {
            originals: library_dir.join("originals"),
            derived: library_dir.join("derived"),
            staging: library_dir.join("staging"),
        };
        for dir in [&store.originals, &store.derived, &store.staging] {
            std::fs::create_dir_all(dir)?;
        }
        store.clean_staging()?;
        Ok(store)
    }

    /// The store of a library that some other process may be serving: creates nothing and
    /// leaves `staging/` alone. For the command-line tools (export, verify).
    pub fn at(library_dir: &Path) -> Self {
        Self {
            originals: library_dir.join("originals"),
            derived: library_dir.join("derived"),
            staging: library_dir.join("staging"),
        }
    }

    /// The directory holding every original.
    pub fn originals_dir(&self) -> &Path {
        &self.originals
    }

    /// Anything left in `staging/` belongs to an upload that never completed.
    fn clean_staging(&self) -> io::Result<()> {
        for entry in std::fs::read_dir(&self.staging)? {
            let path = entry?.path();
            if path.is_dir() {
                std::fs::remove_dir_all(&path)?;
            } else {
                std::fs::remove_file(&path)?;
            }
        }
        Ok(())
    }

    /// Where the original with this hash lives. `sha256` must be validated with
    /// [`is_sha256`] first; it is the only caller-supplied value that becomes a path.
    pub fn original_path(&self, sha256: &str) -> PathBuf {
        debug_assert!(is_sha256(sha256));
        self.originals
            .join(&sha256[0..2])
            .join(&sha256[2..4])
            .join(sha256)
    }

    /// Cache directory for everything computed from one original.
    pub fn derived_dir(&self, sha256: &str) -> PathBuf {
        debug_assert!(is_sha256(sha256));
        self.derived.join(sha256)
    }

    /// A fresh path in `staging/` for a temporary file.
    pub fn staging_path(&self, suffix: &str) -> PathBuf {
        self.staging.join(format!("{}{suffix}", Uuid::now_v7()))
    }

    pub async fn begin(&self) -> io::Result<StagingWriter> {
        let path = self.staging_path(".part");
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await?;
        Ok(StagingWriter {
            file,
            path,
            hasher: Sha256::new(),
            size: 0,
            head: Vec::with_capacity(HEAD_LEN),
        })
    }

    /// Moves a staged file into `originals/` and makes it read-only. Storing bytes that are
    /// already present is a no-op. Returns the final path.
    pub async fn commit(&self, mut staged: StagedFile) -> io::Result<PathBuf> {
        let target = self.original_path(&staged.sha256);
        let parent = target.parent().expect("original path has a parent");
        fs::create_dir_all(parent).await?;
        if fs::try_exists(&target).await? {
            fs::remove_file(&staged.path).await?;
        } else {
            let mut permissions = fs::metadata(&staged.path).await?.permissions();
            permissions.set_readonly(true);
            fs::set_permissions(&staged.path, permissions).await?;
            fs::rename(&staged.path, &target).await?;
            sync_dir(parent).await?;
        }
        staged.committed = true;
        Ok(target)
    }

    /// Removes an original from disk. Only for a file no asset row refers to any more.
    /// Returns whether a file was there.
    pub async fn remove(&self, sha256: &str) -> io::Result<bool> {
        match fs::remove_file(self.original_path(sha256)).await {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(err) => Err(err),
        }
    }
}

impl StagingWriter {
    pub async fn write(&mut self, chunk: &[u8]) -> io::Result<()> {
        self.file.write_all(chunk).await?;
        self.hasher.update(chunk);
        self.size += chunk.len() as u64;
        let wanted = HEAD_LEN - self.head.len();
        self.head
            .extend_from_slice(&chunk[..wanted.min(chunk.len())]);
        Ok(())
    }

    /// Flushes and fsyncs. The result is durable in `staging/` but not yet in the store.
    pub async fn finish(mut self) -> io::Result<StagedFile> {
        self.file.flush().await?;
        self.file.sync_all().await?;
        let sha256 = hex(&std::mem::take(&mut self.hasher).finalize());
        Ok(StagedFile {
            path: std::mem::take(&mut self.path),
            sha256,
            size: self.size,
            head: std::mem::take(&mut self.head),
            committed: false,
        })
    }
}

impl Drop for StagingWriter {
    fn drop(&mut self) {
        if !self.path.as_os_str().is_empty() {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

impl StagedFile {
    /// Where the file is in `staging/`, for reading it before it is committed.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        if !self.committed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Makes a rename durable by syncing the directory that holds the new entry.
async fn sync_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        fs::File::open(dir).await?.sync_all().await?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}

/// Copies everything from `reader` to `writer`, returning the SHA-256 and length of what
/// passed through. Blocking; for the export, restore and integrity-check paths.
pub fn copy_hashed(
    reader: &mut impl io::Read,
    writer: &mut impl io::Write,
) -> io::Result<(String, u64)> {
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        hasher.update(&buffer[..read]);
        writer.write_all(&buffer[..read])?;
        size += read as u64;
    }
    Ok((hex(&hasher.finalize()), size))
}

/// SHA-256 and length of a file. Blocking.
pub fn hash_file(path: &Path) -> io::Result<(String, u64)> {
    copy_hashed(&mut std::fs::File::open(path)?, &mut io::sink())
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// True for exactly 64 lowercase hexadecimal characters.
pub fn is_sha256(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Recognises an image from its first bytes. The uploaded name and content type are not trusted.
pub fn sniff_image_mime(head: &[u8]) -> Option<&'static str> {
    if is_heic(head) {
        return Some(MIME_HEIC);
    }
    image::guess_format(head)
        .ok()
        .map(|format| format.to_mime_type())
}

/// Content type for a file that is kept as opaque bytes.
pub const MIME_OCTET_STREAM: &str = "application/octet-stream";

/// MIME types that are safe to render inline on the app's own origin (never HTML, SVG, XML, JS).
pub fn is_safe_inline_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/jpeg"
            | "image/png"
            | "image/webp"
            | "image/gif"
            | "image/bmp"
            | "image/tiff"
            | "image/heic"
            | "image/avif"
            | "audio/webm"
            | "audio/mp4"
            | "audio/ogg"
            | "audio/flac"
            | "audio/x-caf"
            | "audio/wav"
            | "audio/mpeg"
            | "audio/aac"
            | "video/webm"
            | "video/quicktime"
            | "video/mp4"
    )
}

/// MIME types accepted for `media_asset.mime_type` (e.g., when validating a restored backup).
pub fn is_allowed_mime(mime: &str) -> bool {
    mime == MIME_OCTET_STREAM || is_safe_inline_mime(mime)
}

fn is_ebml(head: &[u8]) -> bool {
    head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
}

/// The major brand of an ISO base media file (MP4, M4A, QuickTime), if this is one.
fn iso_brand(head: &[u8]) -> Option<&[u8]> {
    (head.len() >= 12 && &head[4..8] == b"ftyp" && !is_heic(head)).then(|| &head[8..12])
}

/// Recognises a sound recording from its first bytes. WebM and MP4 containers are taken as
/// audio here: the caller knows the file was offered as a recording.
pub fn sniff_audio_mime(head: &[u8]) -> Option<&'static str> {
    if is_ebml(head) {
        return Some("audio/webm");
    }
    if iso_brand(head).is_some() {
        return Some("audio/mp4");
    }
    if head.starts_with(b"OggS") {
        return Some("audio/ogg");
    }
    if head.starts_with(b"fLaC") {
        return Some("audio/flac");
    }
    if head.starts_with(b"caff") {
        return Some("audio/x-caf");
    }
    if head.len() >= 12 && head.starts_with(b"RIFF") && &head[8..12] == b"WAVE" {
        return Some("audio/wav");
    }
    if head.starts_with(b"ID3") {
        return Some("audio/mpeg");
    }
    match head {
        // Frame sync, then the layer bits: 00 is AAC in ADTS, anything else MPEG audio.
        [0xff, second, ..] if second & 0xf6 == 0xf0 => Some("audio/aac"),
        [0xff, second, ..] if second & 0xe0 == 0xe0 && second & 0x06 != 0 => Some("audio/mpeg"),
        _ => None,
    }
}

/// Recognises a video from its first bytes.
pub fn sniff_video_mime(head: &[u8]) -> Option<&'static str> {
    if is_ebml(head) {
        return Some("video/webm");
    }
    match iso_brand(head) {
        Some(b"qt  ") => Some("video/quicktime"),
        Some(_) => Some("video/mp4"),
        None => None,
    }
}

fn is_heic(head: &[u8]) -> bool {
    const BRANDS: [&[u8; 4]; 8] = [
        b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1",
    ];
    head.len() >= 12 && &head[4..8] == b"ftyp" && BRANDS.iter().any(|brand| &head[8..12] == *brand)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn stage(store: &MediaStore, bytes: &[u8]) -> StagedFile {
        let mut writer = store.begin().await.unwrap();
        for chunk in bytes.chunks(7) {
            writer.write(chunk).await.unwrap();
        }
        writer.finish().await.unwrap()
    }

    fn staging_entries(dir: &Path) -> usize {
        std::fs::read_dir(dir.join("staging")).unwrap().count()
    }

    // SHA-256 of "abc".
    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[tokio::test]
    async fn stored_bytes_equal_source_bytes_and_are_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let store = MediaStore::open(dir.path()).unwrap();

        let staged = stage(&store, b"abc").await;
        assert_eq!(staged.sha256, ABC);
        assert_eq!(staged.size, 3);
        assert_eq!(staged.head, b"abc");

        let path = store.commit(staged).await.unwrap();
        assert_eq!(
            path,
            dir.path().join("originals").join("ba").join("78").join(ABC)
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
        assert!(std::fs::metadata(&path).unwrap().permissions().readonly());
        assert_eq!(staging_entries(dir.path()), 0);
    }

    #[tokio::test]
    async fn storing_the_same_bytes_twice_is_a_no_op() {
        let dir = tempfile::tempdir().unwrap();
        let store = MediaStore::open(dir.path()).unwrap();

        let first = store.commit(stage(&store, b"abc").await).await.unwrap();
        let modified = std::fs::metadata(&first).unwrap().modified().unwrap();
        let second = store.commit(stage(&store, b"abc").await).await.unwrap();

        assert_eq!(first, second);
        assert_eq!(
            std::fs::metadata(&second).unwrap().modified().unwrap(),
            modified
        );
        assert_eq!(std::fs::read(&second).unwrap(), b"abc");
        assert_eq!(staging_entries(dir.path()), 0);
    }

    #[tokio::test]
    async fn abandoned_uploads_leave_nothing_behind() {
        let dir = tempfile::tempdir().unwrap();
        let store = MediaStore::open(dir.path()).unwrap();

        let mut writer = store.begin().await.unwrap();
        writer.write(b"partial").await.unwrap();
        assert_eq!(staging_entries(dir.path()), 1);
        drop(writer);
        assert_eq!(staging_entries(dir.path()), 0);

        drop(stage(&store, b"complete but never committed").await);
        assert_eq!(staging_entries(dir.path()), 0);
    }

    #[tokio::test]
    async fn stale_staging_files_are_removed_on_open() {
        let dir = tempfile::tempdir().unwrap();
        drop(MediaStore::open(dir.path()).unwrap());
        // A process killed mid-upload leaves its staging file behind.
        std::fs::write(dir.path().join("staging").join("dead.part"), b"half").unwrap();

        MediaStore::open(dir.path()).unwrap();
        assert_eq!(staging_entries(dir.path()), 0);
    }

    #[test]
    fn sha256_validation_rejects_anything_path_like() {
        assert!(is_sha256(ABC));
        assert!(!is_sha256(&ABC.to_uppercase()));
        assert!(!is_sha256(&ABC[1..]));
        assert!(!is_sha256(&format!("../{}", &ABC[3..])));
    }

    #[test]
    fn recognises_heic_and_common_images_by_content() {
        assert_eq!(
            sniff_image_mime(b"\0\0\0\x18ftypheic\0\0\0\0"),
            Some(MIME_HEIC)
        );
        assert_eq!(
            sniff_image_mime(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"),
            Some("image/png")
        );
        assert_eq!(
            sniff_image_mime(b"\xff\xd8\xff\xe0\0\x10JFIF"),
            Some("image/jpeg")
        );
        assert_eq!(sniff_image_mime(b"#!/bin/sh\necho hello\n"), None);
        assert_eq!(sniff_image_mime(b""), None);
    }

    #[test]
    fn recognises_recordings_and_videos_by_content() {
        let mp4 = b"\0\0\0\x18ftypisom\0\0\0\0";
        let webm = b"\x1a\x45\xdf\xa3\x01\0\0\0";
        assert_eq!(sniff_audio_mime(webm), Some("audio/webm"));
        assert_eq!(sniff_audio_mime(mp4), Some("audio/mp4"));
        assert_eq!(sniff_audio_mime(b"OggS\0\x02"), Some("audio/ogg"));
        assert_eq!(
            sniff_audio_mime(b"RIFF\x24\0\0\0WAVEfmt "),
            Some("audio/wav")
        );
        assert_eq!(sniff_audio_mime(b"ID3\x04\0"), Some("audio/mpeg"));
        assert_eq!(sniff_audio_mime(b"\xff\xfb\x90\0"), Some("audio/mpeg"));
        assert_eq!(sniff_audio_mime(b"\xff\xf1\x50\x80"), Some("audio/aac"));
        assert_eq!(sniff_audio_mime(b"\x89PNG\r\n\x1a\n"), None);
        assert_eq!(sniff_audio_mime(b"\0\0\0\x18ftypheic\0\0\0\0"), None);
        assert_eq!(sniff_audio_mime(b"plain text"), None);

        assert_eq!(sniff_video_mime(mp4), Some("video/mp4"));
        assert_eq!(sniff_video_mime(webm), Some("video/webm"));
        assert_eq!(
            sniff_video_mime(b"\0\0\0\x14ftypqt  \0\0\0\0"),
            Some("video/quicktime")
        );
        assert_eq!(sniff_video_mime(b"OggS\0\x02"), None);
    }
}
