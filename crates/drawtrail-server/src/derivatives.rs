//! Derivatives: thumbnails and previews computed from an original (ADR 0003).
//!
//! They are a cache under `derived/<sha256>/<recipe>`: generated after upload or on first
//! request, safe to delete, never exported. Originals are only ever read.

use std::{
    collections::HashMap,
    fs::File,
    io::{self, BufReader, BufWriter, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use image::{
    DynamicImage, ImageDecoder, ImageReader, RgbImage, codecs::jpeg::JpegEncoder,
    imageops::FilterType, metadata::Orientation,
};
use tokio::sync::Semaphore;
use tokio_util::task::TaskTracker;

use crate::{
    correction::Correction,
    media::{MIME_HEIC, MediaStore},
};

/// Bump when the way derivatives are made changes; the cache then rebuilds under new names.
pub const RECIPE_VERSION: u32 = 1;

/// Content type of every derivative.
pub const DERIVATIVE_MIME: &str = "image/jpeg";

/// Cache files of corrected images start with this, followed by the recipe key.
const CORRECTED_PREFIX: &str = "corrected-";

/// How many images are decoded at once.
const CONCURRENCY: usize = 2;

/// How many `sips -g` measure a HEIC at once, and for how long at most.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SIPS_AT_ONCE: usize = 2;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SIPS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    /// Grid thumbnail.
    Thumb,
    /// Screen-size preview.
    Preview,
}

impl Variant {
    const ALL: [Self; 2] = [Self::Preview, Self::Thumb];

    /// Longest edge in pixels. Smaller originals are not enlarged.
    pub const fn long_edge(self) -> u32 {
        match self {
            Self::Thumb => 400,
            Self::Preview => 2000,
        }
    }

    const fn quality(self) -> u8 {
        match self {
            Self::Thumb => 80,
            Self::Preview => 85,
        }
    }

    /// Cache file name: the recipe.
    pub fn file_name(self) -> String {
        let name = match self {
            Self::Thumb => "thumb",
            Self::Preview => "preview",
        };
        format!("{name}-{}-v{RECIPE_VERSION}.jpg", self.long_edge())
    }

    /// Cache file name of this variant of a corrected image.
    fn corrected_file_name(self, correction: &Correction) -> String {
        format!(
            "{CORRECTED_PREFIX}{}-{}",
            correction.key(),
            self.file_name()
        )
    }
}

#[derive(Debug)]
pub enum DerivativeError {
    /// HEIC cannot be decoded on this platform.
    HeicUnsupported,
    /// The original is not an image this server can decode.
    Undecodable,
    Io(io::Error),
}

impl From<io::Error> for DerivativeError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

impl From<image::ImageError> for DerivativeError {
    fn from(err: image::ImageError) -> Self {
        match err {
            // A truncated file is a bad image, not a failing disk.
            image::ImageError::IoError(err) if err.kind() != io::ErrorKind::UnexpectedEof => {
                Self::Io(err)
            }
            _ => Self::Undecodable,
        }
    }
}

/// Generates derivatives with bounded concurrency. Shared by the upload path (which queues a
/// background job) and media requests (which wait for the result).
#[derive(Debug)]
pub struct Derivatives {
    media: Arc<MediaStore>,
    /// Bounds how many images are decoded at once.
    permits: Semaphore,
    /// One lock per original being worked on, so the same image is never generated twice at once.
    in_flight: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Background jobs queued after uploads.
    jobs: TaskTracker,
}

impl Derivatives {
    pub fn new(media: Arc<MediaStore>) -> Self {
        Self {
            media,
            permits: Semaphore::new(CONCURRENCY),
            in_flight: Mutex::new(HashMap::new()),
            jobs: TaskTracker::new(),
        }
    }

    /// Queues generation of all derivatives of an original. Returns at once; a failure is
    /// retried when a derivative is first requested.
    pub fn queue(self: &Arc<Self>, sha256: String, mime: String) {
        let this = Arc::clone(self);
        self.jobs.spawn(async move {
            let _ = this.ensure(&sha256, &mime, Variant::Thumb).await;
        });
    }

    /// Waits until every queued job has finished.
    pub async fn idle(&self) {
        self.jobs.close();
        self.jobs.wait().await;
        self.jobs.reopen();
    }

    /// Returns the cached derivative, generating it (and its siblings) if it is missing.
    pub async fn ensure(
        &self,
        sha256: &str,
        mime: &str,
        variant: Variant,
    ) -> Result<PathBuf, DerivativeError> {
        self.ensure_any(sha256, mime, None, variant).await
    }

    /// The same for the image corrected by a recipe: straightened, cropped and turned.
    pub async fn ensure_corrected(
        &self,
        sha256: &str,
        mime: &str,
        correction: &Correction,
        variant: Variant,
    ) -> Result<PathBuf, DerivativeError> {
        self.ensure_any(sha256, mime, Some(correction.clone()), variant)
            .await
    }

    async fn ensure_any(
        &self,
        sha256: &str,
        mime: &str,
        correction: Option<Correction>,
        variant: Variant,
    ) -> Result<PathBuf, DerivativeError> {
        let name = match &correction {
            Some(correction) => variant.corrected_file_name(correction),
            None => variant.file_name(),
        };
        let path = self.media.derived_dir(sha256).join(name);
        if tokio::fs::try_exists(&path).await? {
            return Ok(path);
        }
        let lock = {
            let mut in_flight = self.in_flight.lock().expect("lock is not poisoned");
            Arc::clone(in_flight.entry(sha256.to_owned()).or_default())
        };
        let result = {
            let _guard = lock.lock().await;
            self.generate(sha256, mime, correction, &path).await
        };
        let mut in_flight = self.in_flight.lock().expect("lock is not poisoned");
        // Two references left (the map's and this one) means nobody else is waiting.
        if Arc::strong_count(&lock) == 2 {
            in_flight.remove(sha256);
        }
        result.map(|()| path)
    }

    async fn generate(
        &self,
        sha256: &str,
        mime: &str,
        correction: Option<Correction>,
        path: &Path,
    ) -> Result<(), DerivativeError> {
        // Another task may have produced it while this one waited.
        if tokio::fs::try_exists(path).await? {
            return Ok(());
        }
        let _permit = self.permits.acquire().await.expect("semaphore is open");
        let media = Arc::clone(&self.media);
        let (sha256, mime) = (sha256.to_owned(), mime.to_owned());
        run_blocking(move || generate_all(&media, &sha256, &mime, correction.as_ref())).await
    }

    /// Removes cached corrected images of an original, except those of the recipe to keep.
    /// Best effort: the cache is rebuilt on demand, so a failure here costs only disk space.
    pub async fn forget_corrected(&self, sha256: &str, keep: Option<&Correction>) {
        let dir = self.media.derived_dir(sha256);
        let keep = keep.map(|correction| format!("{CORRECTED_PREFIX}{}-", correction.key()));
        let _ = tokio::task::spawn_blocking(move || {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                return;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                let stale = name.starts_with(CORRECTED_PREFIX)
                    && keep.as_deref().is_none_or(|keep| !name.starts_with(keep));
                if stale {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        })
        .await;
    }

    /// Removes everything cached for an original whose file is being deleted.
    pub async fn forget(&self, sha256: &str) {
        let _ = tokio::fs::remove_dir_all(self.media.derived_dir(sha256)).await;
    }
}

/// Pixel size of an image file as displayed, that is after applying its stored orientation.
///
/// Only headers are read, never pixels, so this takes no decode slot: an upload does not wait
/// behind the derivatives being made. A HEIC is measured by `sips -g` (no conversion) and its
/// orientation read from the file's own `irot` transform; see [`heic_dimensions`].
pub async fn dimensions(path: &Path, mime: &str) -> Result<(u32, u32), DerivativeError> {
    if mime == MIME_HEIC {
        return heic_dimensions(path).await;
    }
    let path = path.to_path_buf();
    run_blocking(move || {
        let mut decoder = decoder(&path)?;
        let (width, height) = decoder.dimensions();
        Ok(oriented(
            (width, height),
            swaps_axes(decoder.orientation()?),
        ))
    })
    .await
}

const fn oriented((width, height): (u32, u32), swap: bool) -> (u32, u32) {
    if swap {
        (height, width)
    } else {
        (width, height)
    }
}

/// `sips -g pixelWidth -g pixelHeight` reports the stored pixels, not turned (checked against
/// a HEIC whose `irot` says a quarter turn: sips answers 80×40 where the picture shows 40×80,
/// and its JPEG conversion keeps 80×40 pixels with the turn as EXIF orientation). So the turn
/// is read from the file's `irot` box, the transform HEIF makes mandatory and the one macOS
/// applies, and a quarter or three-quarter turn swaps the axes, as for any other image.
///
/// At most [`SIPS_AT_ONCE`] of these run at a time, each for at most [`SIPS_TIMEOUT`]; one
/// that takes longer is killed and the picture is kept unmeasured, like any image that cannot
/// be measured.
#[cfg(target_os = "macos")]
async fn heic_dimensions(path: &Path) -> Result<(u32, u32), DerivativeError> {
    static SIPS: Semaphore = Semaphore::const_new(SIPS_AT_ONCE);
    let _slot = SIPS.acquire().await.expect("semaphore is open");
    let run = tokio::process::Command::new("/usr/bin/sips")
        .args(["-g", "pixelWidth", "-g", "pixelHeight"])
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        // Dropping the future on timeout kills the process.
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(SIPS_TIMEOUT, run)
        .await
        .map_err(|_| DerivativeError::Undecodable)??;
    if !output.status.success() {
        return Err(DerivativeError::Undecodable);
    }
    let size = parse_sips_size(&String::from_utf8_lossy(&output.stdout))
        .ok_or(DerivativeError::Undecodable)?;
    let path = path.to_path_buf();
    let swap = run_blocking(move || Ok(crate::heif::quarter_turned(&path)?)).await?;
    Ok(oriented(size, swap))
}

#[cfg(not(target_os = "macos"))]
async fn heic_dimensions(_path: &Path) -> Result<(u32, u32), DerivativeError> {
    Err(DerivativeError::HeicUnsupported)
}

/// Width and height from the output of `sips -g pixelWidth -g pixelHeight`: the file's path on
/// the first line, then `  pixelWidth: 4032` and `  pixelHeight: 3024`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_sips_size(output: &str) -> Option<(u32, u32)> {
    let value = |key: &str| {
        output.lines().skip(1).find_map(|line| {
            let (name, value) = line.trim().split_once(':')?;
            (name == key).then(|| value.trim().parse::<u32>().ok())?
        })
    };
    let size = (value("pixelWidth")?, value("pixelHeight")?);
    (size.0 > 0 && size.1 > 0).then_some(size)
}

async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, DerivativeError> + Send + 'static,
) -> Result<T, DerivativeError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| DerivativeError::Io(io::Error::other(err)))?
}

/// A file the `image` crate can decode: the original itself, or a temporary conversion of it.
struct Source {
    path: PathBuf,
    temporary: bool,
}

impl Source {
    fn open(media: &MediaStore, sha256: &str, mime: &str) -> Result<Self, DerivativeError> {
        let original = media.original_path(sha256);
        if mime == MIME_HEIC {
            let converted = media.staging_path(".heic.jpg");
            let source = Self {
                path: converted,
                temporary: true,
            };
            heic_to_jpeg(&original, &source.path)?;
            Ok(source)
        } else {
            Ok(Self {
                path: original,
                temporary: false,
            })
        }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        if self.temporary {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// The `image` crate has no HEIC decoder. On macOS the system `sips` tool converts a copy to
/// JPEG for derivative generation only; the original is never touched. See ADR 0003.
#[cfg(target_os = "macos")]
fn heic_to_jpeg(original: &Path, target: &Path) -> Result<(), DerivativeError> {
    let status = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "jpeg", "-s", "formatOptions", "90"])
        .arg(original)
        .arg("--out")
        .arg(target)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    if status.success() && target.is_file() {
        Ok(())
    } else {
        Err(DerivativeError::Undecodable)
    }
}

#[cfg(not(target_os = "macos"))]
fn heic_to_jpeg(_original: &Path, _target: &Path) -> Result<(), DerivativeError> {
    Err(DerivativeError::HeicUnsupported)
}

fn decoder(path: &Path) -> Result<impl ImageDecoder, DerivativeError> {
    // Stored files have no extension; the format comes from the content.
    Ok(ImageReader::new(BufReader::new(File::open(path)?))
        .with_guessed_format()?
        .into_decoder()?)
}

const fn swaps_axes(orientation: Orientation) -> bool {
    matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    )
}

/// Decodes once and writes every missing variant, of the image as imported or as corrected.
fn generate_all(
    media: &MediaStore,
    sha256: &str,
    mime: &str,
    correction: Option<&Correction>,
) -> Result<(), DerivativeError> {
    let dir = media.derived_dir(sha256);
    let name = |variant: Variant| match correction {
        Some(correction) => variant.corrected_file_name(correction),
        None => variant.file_name(),
    };
    let missing: Vec<Variant> = Variant::ALL
        .into_iter()
        .filter(|variant| !dir.join(name(*variant)).exists())
        .collect();
    if missing.is_empty() {
        return Ok(());
    }

    let source = Source::open(media, sha256, mime)?;
    let mut decoder = decoder(source.path())?;
    let orientation = decoder.orientation()?;
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    drop(source);
    if let Some(correction) = correction {
        // The recipe is in pixels of the oriented original, so the warp happens at full size.
        image = DynamicImage::ImageRgb8(correction.apply(&flatten(&image)));
    }

    std::fs::create_dir_all(&dir)?;
    // Largest first: each smaller variant is scaled from the previous result.
    for variant in missing {
        image = fit(image, variant.long_edge());
        let temporary = media.staging_path(".derived");
        let result = write_jpeg(&flatten(&image), &temporary, variant.quality())
            .and_then(|()| Ok(std::fs::rename(&temporary, dir.join(name(variant)))?));
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        result?;
    }
    Ok(())
}

/// Scales down so the longest edge is at most `long_edge`. Never enlarges.
fn fit(image: DynamicImage, long_edge: u32) -> DynamicImage {
    if image.width().max(image.height()) <= long_edge {
        image
    } else {
        image.resize(long_edge, long_edge, FilterType::Lanczos3)
    }
}

/// JPEG has no transparency: composite onto white, like paper.
fn flatten(image: &DynamicImage) -> RgbImage {
    if !image.color().has_alpha() {
        return image.to_rgb8();
    }
    let rgba = image.to_rgba8();
    let mut rgb = RgbImage::new(rgba.width(), rgba.height());
    for (out, pixel) in rgb.pixels_mut().zip(rgba.pixels()) {
        let alpha = u32::from(pixel[3]);
        for channel in 0..3 {
            let value = u32::from(pixel[channel]) * alpha + 255 * (255 - alpha);
            out[channel] = ((value + 127) / 255) as u8;
        }
    }
    rgb
}

fn write_jpeg(image: &RgbImage, path: &Path, quality: u8) -> Result<(), DerivativeError> {
    let mut writer = BufWriter::new(File::create(path)?);
    image.write_with_encoder(JpegEncoder::new_with_quality(&mut writer, quality))?;
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use image::Rgba;

    use super::*;

    #[test]
    fn variants_have_distinct_recipe_names() {
        assert_eq!(Variant::Thumb.file_name(), "thumb-400-v1.jpg");
        assert_eq!(Variant::Preview.file_name(), "preview-2000-v1.jpg");
    }

    #[test]
    fn fit_scales_down_keeping_aspect_and_never_enlarges() {
        let wide = fit(DynamicImage::new_rgb8(1000, 500), 400);
        assert_eq!((wide.width(), wide.height()), (400, 200));
        let small = fit(DynamicImage::new_rgb8(30, 20), 400);
        assert_eq!((small.width(), small.height()), (30, 20));
    }

    #[test]
    fn transparency_becomes_white() {
        let mut image = image::RgbaImage::new(2, 1);
        image.put_pixel(0, 0, Rgba([10, 20, 30, 0]));
        image.put_pixel(1, 0, Rgba([10, 20, 30, 255]));
        let flat = flatten(&DynamicImage::ImageRgba8(image));
        assert_eq!(flat.get_pixel(0, 0).0, [255, 255, 255]);
        assert_eq!(flat.get_pixel(1, 0).0, [10, 20, 30]);
    }
}
